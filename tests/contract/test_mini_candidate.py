"""Exercise the trusted Mini candidate handoff and the actual workflow gates."""

import hashlib
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import tarfile
from unittest.mock import Mock

import pytest
import yaml

pytest.importorskip("fcntl")

from scripts.mini_ios import candidate, capacity_retry, controller

JOBS = yaml.safe_load(Path(".github/workflows/ci.yml").read_text(encoding="utf-8"))[
    "jobs"
]
SHA = "a" * 40


def test_job_is_distinct_from_wire_and_keeps_windows_parallel():
    jobs = JOBS
    assert jobs["desktop-candidate"]["needs"] == "changes"
    assert (
        "mini_candidate != 'true'" in jobs["desktop-candidate"]["with"]["package_mac"]
    )
    assert (
        jobs["candidate-mini"]["if"] == "needs.changes.outputs.mini_candidate == 'true'"
    )
    for field in [
        "actor_id",
        "triggering_actor",
        "pull_request.user.id",
        "head.repo.id",
        "repository_id",
        "mini_safe",
        "package_mac",
        "MINI_CANDIDATE_ENABLED",
    ]:
        assert field in jobs["changes"]["outputs"]["mini_candidate"]
    for name in ["candidate-host", "fallback-candidate"]:
        job = jobs[name]
        assert job["uses"] == jobs["desktop-candidate"]["uses"]
        assert job["with"]["package_mac"] and not job["with"]["package_win"]
        assert job["with"]["commit"] == "${{ github.sha }}"
        assert capacity_retry.MACS[f"{name} / macos-arm64"] == "macos-26"
    assert set(jobs["mini-results"]["permissions"].values()) == {"read"}
    run = Path("scripts/mini_ios/run.sh").read_text()
    assert "distribution.py verify dist/desktop-macos-release" in run
    assert '--mode "$MACOS_CHANNEL" --lifecycle || exit 1' in run
    for phase in ["build", "package"]:
        assert f'bash "$script" {phase} || exit 1' in run


@pytest.mark.parametrize(
    "kind",
    [
        "ok",
        "bad-sha",
        "bad-hash",
        "missing-dmg",
        "wrong-dmg",
        "no-asset",
        "failed",
        "offline",
        "stale",
        "cloud",
        "link",
    ],
)
def test_receive_package(tmp_path, kind):
    archive = tmp_path / "proof.tar"
    with tarfile.open(archive, "w") as tar:
        payload = json.dumps(
            dict(
                source_commit="c" * 40 if kind == "bad-sha" else SHA,
                macos_distribution="unsigned-test",
                installer=dict(size=3, sha256=hashlib.sha256(b"dmg").hexdigest()),
            )
        ).encode()
        info = tarfile.TarInfo("./manifest.desktop-darwin-arm64.json")
        info.size = len(payload)
        tar.addfile(info, io.BytesIO(payload))
        if kind != "missing-dmg":
            image = tarfile.TarInfo("./Crewden-Desktop-arm64.dmg")
            image.size = 3
            tar.addfile(image, io.BytesIO(b"bad" if kind == "wrong-dmg" else b"dmg"))
        if kind == "link":
            link = tarfile.TarInfo("escape")
            link.type = tarfile.SYMTYPE
            link.linkname = "/etc/passwd"
            tar.addfile(link)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if kind == "bad-hash":
        digest = "0" * 64
    result = {"no-asset": "pass", "failed": "fail", "cloud": "cloud:disk"}.get(
        kind, "asset:42:" + digest
    )
    context = f"Mini dispatch 23/2/{SHA}/candidate"
    env = dict(
        os.environ,
        GITHUB_JOB="mini-results",
        GITHUB_OUTPUT=str(tmp_path / "output"),
        GITHUB_SHA=SHA,
        HEAD_SHA=SHA,
        GITHUB_RUN_ID="23",
        GITHUB_RUN_ATTEMPT="2",
        GITHUB_REPOSITORY="repo/pr",
        CANDIDATE_ROUTE="deferred",
        CANDIDATE_ATTEMPT="1" if kind == "stale" else "2",
        IOS_ROUTE="",
        ARCHIVE_ROUTE="",
        DESKTOP_ROUTE="",
        IOS_ATTEMPT="",
        DESKTOP_ATTEMPT="",
        ARCHIVE_ATTEMPT="",
        kind=kind,
        statuses=json.dumps(
            [
                dict(creator=dict(id=4), context=context, description="pass"),
                dict(creator=dict(id=45305047), context=context, description=result),
            ]
        ),
    )
    script = """timeout(){
      case "$*" in
        */statuses*) echo "$statuses";;
        */assets/42) [[ $kind != offline ]] || return 1; cat proof.tar;;
        *) exit 2;;
      esac
    }
    sleep(){ exit 4; }
    """
    p = subprocess.run(
        ["bash", "-e", "-c", script + JOBS["mini-results"]["steps"][0]["run"]],
        cwd=tmp_path,
        env=env,
        timeout=8,
    )
    if kind in ("ok", "cloud", "offline", "stale"):
        assert p.returncode == 0
        assert (tmp_path / "output").read_text().strip() == (
            "candidate=mini" if kind == "ok" else "candidate=hosted"
        )
    else:
        assert p.returncode != 0


@pytest.mark.parametrize(
    "route,host,late,asset,expected",
    [
        ("mini", "skipped", "skipped", "42", True),
        ("mini", "skipped", "skipped", "", False),
        ("hosted", "skipped", "success", "", True),
        ("hosted", "skipped", "skipped", "", False),
        ("", "success", "skipped", "", True),
        ("", "failure", "skipped", "", False),
    ],
)
def test_mac_coverage_requires_package(route, host, late, asset, expected):
    needs = {
        "changes": dict(
            result="success",
            outputs=dict(
                mini_candidate="true",
                desktop="false",
                ios_test="false",
                ios_archive="false",
                mac15="false",
                mac26="false",
            ),
        ),
        "candidate-mini": dict(
            result="success", outputs=dict(route="deferred" if route else "hosted")
        ),
        "candidate-host": dict(result=host),
        "fallback-candidate": dict(result=late),
        "mini-results": dict(
            result="success", outputs=dict(candidate=route, artifact=asset)
        ),
    }
    p = subprocess.run(
        ["bash", "-e", "-c", JOBS["mac-coverage"]["steps"][-1]["run"]],
        env=dict(os.environ, RESULTS=json.dumps(needs)),
    )
    assert (p.returncode == 0) == expected


def test_archive_receipt_rejects_wrong_nonce(tmp_path):
    left, right = socket.socketpair()
    with right:
        server = Mock()
        server.accept.return_value = (left, None)
        right.sendall(b"b" * 32)
        with pytest.raises(ValueError):
            candidate.receive(server, "a" * 32, tmp_path / "out")
        assert not (tmp_path / "out").exists()


def test_dispatch_prefers_warm_slot_and_respects_archive(tmp_path, monkeypatch):
    monkeypatch.setattr(controller, "ROOT", tmp_path)
    (tmp_path / "candidate-enabled").touch()
    d = controller.Dispatcher(Mock())
    d.slots["desktop2"] = controller.Slot()
    d.guard.roots["desktop2"] = tmp_path
    run = dict(event="pull_request", id=1, run_attempt=1)
    job = dict(name=f"Mini candidate #9 {SHA} false")
    for key in ("ready", "current", "safe_files"):
        monkeypatch.setattr(controller, key, lambda *_: True)
    monkeypatch.setattr(controller, "age", lambda _: 1)
    monkeypatch.setattr(d, "remember", Mock())
    monkeypatch.setattr(d, "start", Mock())
    notify = Mock()
    monkeypatch.setattr(controller, "notify", notify)
    d.route(run, job)
    d.start.assert_called_once_with(run, job, 35, "desktop2")
    monkeypatch.setattr(d, "running", lambda: ["archive"])
    d.route(run, job)
    notify.assert_called_once_with(run, job, "cloud:unavailable")


def test_candidate_transfer_over_real_unix_socket(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    import tempfile
    from scripts.mini_ios import worker

    with tempfile.TemporaryDirectory(dir="/tmp") as directory:
        root = Path(directory)
        monkeypatch.setattr(worker, "ROOT", root)
        archive = tmp_path / "candidate.tar"
        archive.write_bytes(b"test package" * 65536)
        dest = tmp_path / "delivered.tar"
        with socket.socket(socket.AF_UNIX) as sock, ThreadPoolExecutor(1) as pool:
            sock.bind(str(root / "candidate.sock"))
            sock.listen(1)
            sock.settimeout(4)
            nonce = "d" * 32
            future = pool.submit(worker.send_candidate, tmp_path, {"nonce": nonce})
            candidate.receive(sock, nonce, dest)
            future.result()
        assert dest.read_bytes() == archive.read_bytes()


def test_clean_only_own_recorded_draft_after_completion(tmp_path, monkeypatch):
    tag = "pr-mac-23-2-staging"
    marker = tmp_path / (tag + ".pending")
    marker.write_text(SHA)
    monkeypatch.setattr(capacity_retry, "STATE", tmp_path / "capacity.json")
    run = {"status": "in_progress", "run_attempt": 2}
    release = dict(
        draft=True,
        author=dict(id=capacity_retry.OWNER),
        name=tag,
        tag_name=tag,
        target_commitish=SHA,
        id=5,
    )
    monkeypatch.setattr(
        capacity_retry, "api", lambda p: [release] if p.startswith("releases") else run
    )
    delete = Mock()
    monkeypatch.setattr(capacity_retry, "gh", delete)
    capacity_retry.clean_candidates()
    delete.assert_not_called()
    run["status"] = "completed"
    release["draft"] = False
    capacity_retry.clean_candidates()
    delete.assert_not_called()
    release["draft"] = True
    capacity_retry.clean_candidates()
    delete.assert_called_once_with("releases/5", "--method", "DELETE", "--silent")
    assert not marker.exists()


def test_guard_recovery_needs_confirmed_stop_and_no_real_verdict(tmp_path, monkeypatch):
    from scripts.mini_ios import worker

    for key in ("ROOT", "STATE", "OUT"):
        monkeypatch.setattr(worker, key, tmp_path)
    job = {"nonce": "a" * 32}
    nonce = job["nonce"]
    (tmp_path / (nonce + ".reason")).write_text("policy")
    assert not worker.interrupted_by_guard(job)
    (tmp_path / ("stop-" + nonce)).touch()
    assert worker.interrupted_by_guard(job)
    (tmp_path / "group").touch()
    assert not worker.interrupted_by_guard(job)
    (tmp_path / "group").unlink()
    (tmp_path / nonce).write_text("fail")
    assert not worker.interrupted_by_guard(job)


def test_cpu_interval_uses_idle_ticks_and_handles_counter_wrap():
    from scripts.mini_ios import budget

    assert budget.idle_percent((0, 0, 0, 0), (1, 2, 6, 1)) == 60
    assert budget.idle_percent((2**32 - 2, 0, 0, 0), (0, 0, 8, 0)) == 80
    with pytest.raises(ValueError):
        budget.idle_percent((5, 5, 5, 5), (5, 5, 5, 5))
