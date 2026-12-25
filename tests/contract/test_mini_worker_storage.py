import os
import plistlib
import signal
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import Mock

import pytest

from scripts.mini_ios import worker

JOB = dict(nonce="b" * 32, sha="d" * 40, journey=False)
UUID = "01234567-89AB-CDEF-0123-456789ABCDEF"


@pytest.fixture
def slot(tmp_path, monkeypatch):
    for name in ("ROOT", "OUT", "HOME", "STATE"):
        monkeypatch.setattr(worker, name, tmp_path)
    monkeypatch.setattr(worker, "MOUNT", tmp_path / "NanoCI")
    monkeypatch.setattr(worker, "BASE", worker.MOUNT / "ios")
    monkeypatch.setattr(worker, "request", lambda: JOB)
    (tmp_path / "volume-uuid").write_text(UUID)
    return tmp_path


@pytest.mark.parametrize(
    "override,free,idle,active",
    [
        ({}, 51, "", ""),
        ({}, 50, "volume", ""),
        ({}, 25, "volume", "volume"),
        ({"VolumeUUID": "wrong"}, 80, "volume", "volume"),
        ({"WritableVolume": False}, 80, "volume", "volume"),
        ({"GlobalPermissionsEnabled": False}, 80, "volume", "volume"),
        ({"MountPoint": "/"}, 80, "volume", "volume"),
    ],
)
def test_volume_identity_and_limits(slot, monkeypatch, override, free, idle, active):
    worker.BASE.mkdir(parents=True, mode=0o700)
    meta = dict(
        VolumeUUID=UUID,
        MountPoint=str(worker.MOUNT),
        GlobalPermissionsEnabled=True,
        WritableVolume=True,
        Internal=False,
        FilesystemType="apfs",
    )
    monkeypatch.setattr(
        worker.subprocess,
        "check_output",
        lambda *a, **kw: plistlib.dumps({**meta, **override}),
    )
    monkeypatch.setattr(worker.shutil, "disk_usage", lambda p: Mock(free=free * 2**30))
    assert worker.volume_reason(slot, "ios") == idle
    assert worker.volume_reason(slot, "ios", active=True) == active


def test_no_fallback_directory_on_absent_mount(slot, monkeypatch):
    (slot / ("lease-" + JOB["nonce"])).write_text(str(time.time()))
    monkeypatch.setattr(worker.subprocess, "check_output", lambda *a, **kw: b"1")
    monkeypatch.setattr(worker.shutil, "disk_usage", lambda p: Mock(free=90 * 2**30))
    assert worker.execute(JOB) == "cloud"
    assert not worker.MOUNT.exists()


def test_lost_lease_stops_group_even_during_slow_sampling(slot, monkeypatch):
    lease = slot / ("lease-" + JOB["nonce"])
    assert not worker.leased(JOB)
    for stamp in ("nan", "bad", str(time.time() + 40), str(time.time() - 16)):
        lease.write_text(stamp)
        assert not worker.leased(JOB)
    lease.write_text(str(time.time()))
    assert worker.leased(JOB)

    def sample(active):
        lease.write_text(str(time.time() - 16))
        assert proc.wait(timeout=4) == -signal.SIGTERM
        return ""

    monkeypatch.setattr(worker, "pressure_reason", sample)
    monkeypatch.setattr(worker, "cpu_busy", lambda: False)
    with subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(6)"], start_new_session=True
    ) as proc:
        assert worker.monitor(proc, JOB) == "fail"
        assert worker.group_gone(proc.pid)


def test_worker_services_are_distinct():
    for task, user in (
        ("ios", "nanoci"),
        ("desktop", "nanodesktop"),
        ("archive", "nanoarchive"),
    ):
        service = plistlib.loads(
            (worker.ROOT / f"io.nano.{task}-worker.plist").read_bytes()
        )
        assert service["UserName"] == user
        assert (
            service["WorkingDirectory"]
            == service["EnvironmentVariables"]["HOME"]
            == f"/Users/{user}"
        )
        assert (
            service["ProgramArguments"][-1]
            == f"/Users/Shared/nano-{task}-live/worker.py"
        )
        assert service["Nice"] == 12


@pytest.mark.skipif(sys.platform != "darwin", reason="Darwin sandbox")
def test_sandbox_separates_control_and_work(tmp_path):
    home = tmp_path.resolve()
    state = home / "state"
    slot = state / "build"
    slot.mkdir(parents=True)
    tools = home / "tools"
    tools.mkdir()
    (tools / "run.sh").write_text("true")
    (tools / "request.json").touch()
    (state / "group").touch()
    temp = state / "folders.502" / "TemporaryItems"
    temp.mkdir(parents=True)
    (state / "folders.503" / "TemporaryItems").mkdir(parents=True)
    subprocess.run(
        [
            "/usr/bin/sandbox-exec",
            "-D",
            f"HOME={home}",
            "-D",
            f"TOOLS={tools}",
            "-D",
            f"STATE={state}",
            "-D",
            f"SLOT={slot}",
            "-D",
            f"TEMP_USER={temp.parent}",
            "-f",
            worker.ROOT / "worker.sb",
            "/bin/bash",
            "-ec",
            'cd "$1"; touch state/build/output; bash tools/run.sh; '
            "touch state/folders.502/TemporaryItems/info; "
            "mv state/folders.502/TemporaryItems/info state/build/info.plist; "
            "if touch state/folders.503/TemporaryItems/info; then exit 1; fi; "
            "for f in state/group tools/request.json; do "
            'if cat "$f" || touch "$f"; then exit 1; fi; done',
            "check",
            home,
        ],
        check=True,
    )


@pytest.mark.parametrize(
    "task,flag,code",
    [
        ("desktop", "true", 0),
        ("desktop", "false", 0),
        ("desktop", "true", 75),
        ("archive", "false", 0),
        ("archive", "false", 75),
    ],
)
def test_real_entrypoints_with_local_toolchain_doubles(tmp_path, task, flag, code):
    import shutil

    script = tmp_path / "run.sh"
    shutil.copy(worker.ROOT / "run.sh", script)
    work = tmp_path / "work"
    work.mkdir()
    source = tmp_path / "fixture"
    shared = source / ".github/scripts/mac-wire.sh"
    shared.parent.mkdir(parents=True)
    shutil.copy(worker.ROOT.parents[1] / ".github/scripts/mac-wire.sh", shared)
    archive = source / "src/IM/ios/scripts/build.sh"
    archive.parent.mkdir(parents=True)
    archive.write_text('#!/bin/bash\necho "build $*" >> "$TRACE"; exit "$CODE"')
    archive.chmod(0o700)
    tools = tmp_path / "node/bin"
    tools.mkdir(parents=True)
    for name, cmd in {
        "node": "echo v24.22.1",
        "pnpm": "if [[ $1 == -v ]]; then echo 11.7.0; fi",
        "sw_vers": "echo 26.5.2",
        "xcodebuild": "echo Xcode 26.4.1",
        "xcrun": "echo 26.4",
        "curl": 'tar czf - -C "$NANO_SLOT" fixture',
        "rustc": "echo 'rustc 1.95.0 (stub)'",
        "cargo": 'if [[ $1 == test ]]; then echo "$CARGO_BUILD_JOBS $RUST_TEST_THREADS" >> "$TRACE"; exit "$CODE"; fi',
        "npm": "true",
    }.items():
        tool = tools / name
        tool.write_text(f'#!/bin/bash\necho "{name} $*" >> "$TRACE"\n{cmd}\n')
        tool.chmod(0o700)
    trace = tmp_path / "trace"
    result = subprocess.run(
        ["/bin/bash", script, JOB["sha"], flag],
        cwd=work,
        env=dict(
            os.environ,
            TRACE=str(trace),
            CODE=str(code),
            NANO_TASK=task,
            NANO_SLOT=str(tmp_path),
        ),
    )
    assert result.returncode == (1 if code else 0)
    commands = trace.read_text()
    assert JOB["sha"] in commands
    assert "pnpm install --frozen-lockfile" in commands
    assert "npm --prefix src/IM/frontend ci" in commands
    if task == "desktop":
        assert ("platform-conformance" in commands) == (flag == "true")
        assert commands.count("2 2\n") == (1 if code else 3)
    else:
        assert "build archive" in commands


def test_volume_loss_during_build_kills_group_before_cloud(slot):
    (slot / ("lease-" + JOB["nonce"])).write_text(str(time.time()))
    with subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(8)"], start_new_session=True
    ) as proc:
        assert not worker.group_gone(proc.pid)
        assert worker.monitor(proc, JOB) == "cloud"
        assert worker.group_gone(proc.pid)
        assert (slot / (JOB["nonce"] + ".reason")).read_text() == "volume"
        assert not worker.MOUNT.exists()


def test_external_slot_permissions_and_config_loss(slot, monkeypatch):
    worker.BASE.mkdir(mode=0o755, parents=True)
    worker.BASE.chmod(0o755)
    monkeypatch.setattr(worker, "volume_reason", lambda *args: "")
    assert worker.storage_reason() == "volume"
    worker.BASE.chmod(0o700)
    assert worker.storage_reason() == ""
    (slot / "volume-uuid").unlink()
    assert worker.storage_reason() == "volume"


@pytest.mark.skipif(sys.platform != "darwin", reason="Darwin sandbox")
def test_sandbox_allows_path_metadata_without_directory_listing(tmp_path):
    home = tmp_path.resolve()
    tools = home / "tools"
    tools.mkdir()
    (tools / "request.json").touch()
    subprocess.run(
        [
            "/usr/bin/sandbox-exec",
            "-D",
            f"HOME={home}",
            "-D",
            f"TOOLS={tools}",
            "-D",
            f"STATE={home}/state",
            "-D",
            "SLOT=/Volumes/NanoCI/ios",
            "-D",
            "TEMP_USER=/Volumes/NanoCI/.TemporaryItems/folders.502",
            "-f",
            worker.ROOT / "worker.sb",
            "/bin/bash",
            "-ec",
            'for d in /Users /Users/Shared /Volumes "$1"; do '
            'stat -f %i "$d"; if ls "$d"; then exit 1; fi; done; '
            'if cat "$1/request.json"; then exit 1; fi',
            "check",
            tools,
        ],
        cwd=home,
        check=True,
    )
