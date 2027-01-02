import pytest


def test_release_and_cloud_use_all_shared_mac_checks():
    from pathlib import Path
    import yaml

    root = Path(__file__).resolve().parents[2] / ".github"
    jobs = yaml.safe_load((root / "workflows/desktop-candidate.yml").read_text())[
        "jobs"
    ]
    body = (root.parent / "packaging/desktop/macos/mac-candidate.sh").read_text()
    import re

    for inline in re.findall(r"python3 -c '([^']+)'", body):
        compile(inline, "mac-candidate.sh", "exec")
    steps = [s.get("run", "") for s in jobs["macos-arm64"]["steps"]]
    for phase in ("build", "package", "verify", "lifecycle"):
        assert f'bash "$RUNNER_TEMP/mac-candidate.sh" {phase}' in steps
    for command in (
        "pnpm install --frozen-lockfile",
        "pnpm build",
        "apps/node/tests/platform-conformance.test.ts",
        "npm --prefix src/IM/frontend ci",
        "npm --prefix src/IM/frontend run build",
        "cargo test --manifest-path apps/desktop/Cargo.toml",
        "cargo build --manifest-path apps/desktop/Cargo.toml --release",
        "scripts/package-macos-desktop.py",
        "packaging/desktop/verify-usage.py",
        "distribution.py verify",
        "apps/desktop/tests/node-lifecycle.mjs",
        "solo_startup_state",
        "v24.22.3",
    ):
        assert command in body


def test_script_alone_triggers_mac_candidate():
    from scripts.ci_change_scope import candidate_packages

    assert candidate_packages(["packaging/desktop/macos/mac-candidate.sh"])[
        "package_mac"
    ]


def test_mac_id_chain():
    from pathlib import Path
    import yaml

    root = Path(__file__).resolve().parents[2] / ".github/workflows"
    desktop = yaml.load(
        (root / "desktop-candidate.yml").read_text(), Loader=yaml.BaseLoader
    )
    assert (
        desktop["on"]["workflow_call"]["outputs"]["mac_id"]["value"]
        == "${{ jobs.macos-arm64.outputs.mac_id }}"
    )
    jobs = yaml.safe_load((root / "node-release.yml").read_text())["jobs"]
    for job, source in [
        ("sign-macos", "desktop"),
        ("verify-macos", "sign-macos"),
        ("publish", "desktop"),
    ]:
        steps = jobs[job]["steps"]
        download = next(
            s
            for s in steps
            if s.get("with", {}).get("path")
            in ("candidate", "signed", "dist/node-release/desktop-darwin-arm64")
            and "download-artifact" in s.get("uses", "")
        )
        assert download["with"]["merge-multiple"] is True
        assert download["with"]["artifact-ids"] == "${{ steps.mac_id.outputs.id }}"
        gate = next(s for s in steps if s.get("id") == "mac_id")
        assert steps.index(gate) < steps.index(download)
        assert source in jobs[job]["needs"]
        assert f"needs.{source}.outputs.mac_id" in str(gate["env"])
        if job == "publish":
            assert "needs.verify-macos.outputs.mac_id" in str(gate["env"])
        else:
            assert (
                jobs[job]["outputs"]["mac_id"]
                == "${{ steps.mac_upload.outputs.artifact-id }}"
            )


def test_publish_requires_exact_selected_id(tmp_path):
    from pathlib import Path
    import subprocess
    import yaml

    workflow = (
        Path(__file__).resolve().parents[2] / ".github/workflows/node-release.yml"
    )
    steps = yaml.safe_load(workflow.read_text())["jobs"]["publish"]["steps"]
    body = next(s["run"] for s in steps if s.get("id") == "mac_id")
    out = tmp_path / "output"
    for mode, signed, candidate, expected in [
        ("unnotarized", "", "22", "22"),
        ("developer-id-notarized", "77", "22", "77"),
        ("developer-id-notarized", "", "22", None),
        ("unnotarized", "77", "0", None),
        ("unnotarized", "77", "name", None),
    ]:
        out.write_text("")
        result = subprocess.run(
            ["bash", "-e", "-c", body],
            env=dict(
                MODE=mode, SIGNED=signed, CANDIDATE=candidate, GITHUB_OUTPUT=str(out)
            ),
        )
        assert (result.returncode == 0) == (expected is not None)
        assert out.read_text() == (f"id={expected}\n" if expected else "")


def test_offline_rehearsal_with_dirty_source(tmp_path):
    import subprocess
    import os
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    script = root / "scripts/mini_ios/rehearse-release.sh"
    source = tmp_path / "source"
    output = tmp_path / "empty drive"
    binaries = tmp_path / "bin"
    for folder in (source, output, binaries):
        folder.mkdir()

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=source, text=True).strip()

    git("init", "-q")
    (source / "content").write_text("committed")
    git("add", "content")
    git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "fixture",
    )
    sha = git("rev-parse", "HEAD")
    (source / "content").write_text("dirty")
    for name, body in {
        "node": "echo v24.22.3",
        "pnpm": "echo 11.7.0",
        "rustc": "echo stable",
        "python3": "echo 'Python 3.12.1'",
        "jq": "echo 15.0",
        "npm": "exit 0",
        "cargo": "exit 0",
    }.items():
        tool = binaries / name
        tool.write_text("#!/bin/bash\n" + body + "\n")
        tool.chmod(0o755)
    shared = tmp_path / "packaging/desktop/macos/mac-candidate.sh"
    shared.parent.mkdir(parents=True)
    shared.write_text("""set -eu
test "$(cat content)" = committed
test -z "${GITHUB_TOKEN:-}"
test "$HOME" != /Users/example
test -d "$TMPDIR"
test "$CARGO_HOME" != /stale
echo "$1" >> phases
mkdir -p dist/desktop-macos-release
cp phases dist/desktop-macos-release/test.dmg
""")
    copy = tmp_path / "scripts/mini_ios/rehearse-release.sh"
    copy.parent.mkdir(parents=True)
    copy.write_bytes(script.read_bytes())
    args = [
        "bash",
        copy,
        sha,
        "1.2.3",
        "ghcr.io/mrchen116/crewden-im@sha256:" + "1" * 64,
        output,
    ]
    env = dict(
        PATH=str(binaries) + ":" + os.environ["PATH"],
        HOME="/Users/example",
        CARGO_HOME="/stale",
        GITHUB_TOKEN="fixture",
    )
    subprocess.run(args, env=env, cwd=source, check=True)
    packages = list(output.rglob("test.dmg"))
    assert len(packages) == 1
    assert packages[0].read_text().splitlines() == [
        "build",
        "package",
        "verify",
        "lifecycle",
    ]
    subprocess.run([*args, "--build-only"], env=env, cwd=source, check=True)
    staged = list(output.glob("*-unchecked/test.dmg"))
    assert len(staged) == 1
    assert staged[0].read_text().splitlines() == ["build", "package"]
    shared.write_text("exit 7\n")
    assert subprocess.run(args, cwd=source, env=env).returncode == 7
    assert len(list(output.iterdir())) == 2
    assert (source / "content").read_text() == "dirty"


@pytest.mark.parametrize("historical", [True, False])
def test_mini_release_priority_and_handoff(tmp_path, monkeypatch, historical):
    from unittest.mock import Mock
    from scripts.mini_ios import controller as c, release
    import pytest

    monkeypatch.setattr(c, "ROOT", tmp_path)
    (tmp_path / "release-enabled").touch()
    sha = "b" * 40
    image = "ghcr.io/mrchen116/crewden-im@sha256:" + "a" * 64
    run = dict(
        id=42,
        workflow_id=release.WORKFLOW,
        event="workflow_dispatch",
        head_branch="develop",
        head_sha="c" * 40 if historical else sha,
        run_attempt=1,
        status="in_progress",
        path=".github/workflows/node-release.yml",
        actor={"id": c.OWNER},
        triggering_actor={"id": c.OWNER},
        repository={"id": c.REPO_ID},
        head_repository={"id": c.REPO_ID},
    )
    assert not release.eligible(dict(run, event="pull_request"))
    assert not release.eligible(dict(run, triggering_actor={"id": 1}))
    assert not release.eligible(dict(run, head_branch="other"))
    job = dict(
        id=5,
        status="in_progress",
        name=f"MiniMac {sha} 2.15.0 enabled {image}",
        steps=[dict(name="Wait for Mini", status="in_progress")],
    )
    results = [dict(workflow_runs=[run]), dict(jobs=[job])]
    if historical:
        for status, base in [("diverged", sha), ("ahead", "d" * 40)]:
            reject = Mock(
                side_effect=[
                    *results,
                    dict(status=status, merge_base_commit={"sha": base}),
                ]
            )
            assert release.find(reject, {}) is None
        results.append(dict(status="ahead", merge_base_commit={"sha": sha}))
    api = Mock(side_effect=results)
    monkeypatch.setattr(c, "api", api)
    monkeypatch.setattr(c, "age", lambda _: 2)
    monkeypatch.setattr(c, "ready", lambda _: True)
    d = c.Dispatcher(Mock())
    d.poll_release(["archive"])
    d.pool.submit.assert_not_called()
    assert not d.available("ios", [])
    d.poll_release([])
    if historical:
        api.assert_called_with(f"compare/{sha}...{run['head_sha']}?per_page=1")
    request = d.pool.submit.call_args.args[-1]
    assert request[-1] == (sha, "2.15.0", "enabled", image)
    assert not d.available("desktop", [])
    assert "release/42/1" in d.seen
    monkeypatch.setattr(release, "capacity", lambda _: True)
    monkeypatch.setattr(release, "STORE", tmp_path)
    (tmp_path / "volume-uuid").write_text("test")
    import plistlib

    monkeypatch.setattr(
        release.subprocess,
        "check_output",
        lambda *a, **kw: plistlib.dumps({"VolumeUUID": "test"}),
    )
    job["steps"][0]["name"] = "Receive Mini build"
    api = Mock(return_value=job)
    monkeypatch.setattr(release, "build", Mock(side_effect=RuntimeError("cargo")))
    with pytest.raises(RuntimeError):
        release.execute(api, tmp_path, request)
    assert api.call_args.kwargs["description"] == "fail"
    monkeypatch.setattr(release, "build", Mock(return_value=None))
    release.execute(api, tmp_path, request)
    assert api.call_args.kwargs["description"] == "cloud"
    monkeypatch.setattr(release, "build", Mock(return_value=tmp_path / "candidate.tar"))
    monkeypatch.setattr(release, "transfer", Mock(return_value="asset:12:" + sha))
    release.execute(api, tmp_path, request)
    assert api.call_args.kwargs["description"].startswith("asset:12:")
    assert api.call_args.kwargs["context"] == "Mini release 42/1"
    assert api.call_args.args[0] == f"statuses/{run['head_sha']}"
    assert release.build.call_args.args[2] == sha
    assert release.transfer.call_args.args[-1] == sha


def test_exclusive_release_checks_live_pressure_during_dmg_mount(tmp_path, monkeypatch):
    from scripts.mini_ios import release

    monkeypatch.setattr(release.admission, "resources", lambda: (36, 420, True))
    assert not release.capacity(tmp_path)
    assert release.capacity(tmp_path, active=True)
    monkeypatch.setattr(release.admission, "resources", lambda: (15, 420, True))
    assert release.capacity(tmp_path, active=True)
    for sample in ((14.99, 420, True), (36, 49, True), (36, 420, False)):
        monkeypatch.setattr(release.admission, "resources", lambda: sample)
        assert not release.capacity(tmp_path, active=True)


def test_session_rechecks_ticket_before_build(tmp_path, monkeypatch):
    monkeypatch.setattr("os.umask", lambda _: 0)
    import socket
    from unittest.mock import Mock
    from scripts.mini_ios import release_worker as worker

    monkeypatch.chdir(tmp_path)
    from pathlib import Path

    root = Path(".")
    api = Mock()
    req = ("release/42/1", dict(id=42, run_attempt=1, head_sha="b" * 40), {}, ())
    worker.dispatch(api, root, req)
    assert api.call_args.kwargs["description"] == "cloud"
    server = Mock()
    server.__enter__ = lambda _: server
    server.__exit__ = lambda *_: None
    release = Mock()
    release.find.return_value = req
    import pytest

    for key in ["release/42/2", req[0]]:
        client, conn = socket.socketpair()
        with client:
            client.sendall(key.encode())
            client.shutdown(socket.SHUT_WR)
            server.accept.side_effect = [(conn, None), StopIteration()]
            with monkeypatch.context() as ctx:
                ctx.setattr(worker.socket, "socket", lambda *_: server)
                with pytest.raises(StopIteration):
                    worker.serve(api, root, release)
            assert client.recv(1) == (b"1" if key == req[0] else b"")
    release.execute.assert_called_once_with(api, root, req)


def test_mac_pr_joins_release_build_and_preserves_failures(tmp_path):
    import os
    from pathlib import Path
    import subprocess

    script = (
        Path(__file__).resolve().parents[2] / "packaging/desktop/macos/mac-candidate.sh"
    )
    for cmd in ("cargo", "pnpm", "npm"):
        tool = tmp_path / cmd
        tool.write_text("""#!/bin/bash
echo "${0##*/} $1" >> calls
if [[ "${0##*/} $1" == "$FAIL" ]]; then exit 37; fi
""")
        tool.chmod(0o755)
    for event, fail in (
        ("pull_request", "cargo build"),
        ("pull_request", "cargo test"),
        ("pull_request", ""),
        ("workflow_call", ""),
    ):
        (tmp_path / "calls").write_text("")
        result = subprocess.run(
            ["bash", script, "build"],
            cwd=tmp_path,
            env=dict(
                os.environ,
                PATH=f"{tmp_path}:" + os.environ["PATH"],
                GITHUB_EVENT_NAME=event,
                FAIL=fail,
            ),
            timeout=10,
        )
        assert result.returncode == (37 if fail else 0)
        calls = (tmp_path / "calls").read_text().splitlines()
        assert calls.count("cargo build") == 1
        if fail != "cargo build":
            assert calls.count("cargo test") == 1
        if event == "workflow_call":
            assert calls[-2:] == ["cargo test", "cargo build"]


def test_desktop_dependency_caches_are_seeded_from_develop():
    from pathlib import Path
    import yaml

    root = Path(__file__).resolve().parents[2] / ".github/workflows"
    warm = yaml.load(
        (root / "desktop-rust-cache.yml").read_text(), Loader=yaml.BaseLoader
    )
    assert set(warm["on"]) == {"push", "workflow_call"}
    assert warm["on"]["push"]["branches"] == ["develop"]
    matrix = warm["jobs"]["warm"]["strategy"]["matrix"]["include"]
    jobs = yaml.safe_load((root / "desktop-candidate.yml").read_text())["jobs"]
    for job, os, key in (
        ("macos-arm64", "macos-26", "macos-arm64"),
        ("windows-x64", "windows-2022", "windows-x64"),
        ("windows-host", "windows-2022", "windows-x64"),
    ):
        config = next(
            s["with"]
            for s in jobs[job]["steps"]
            if s.get("uses") == "Swatinem/rust-cache@v2"
        )
        assert config.get("shared-key", job) == key
        assert config["save-if"] == "${{ github.event_name != 'pull_request' }}"
        entry = next(x for x in matrix if x["os"] == os)
        assert entry["key"] == key
        assert Path(entry["root"]) / "apps/desktop" == Path(config["workspaces"])


def test_release_needs_fresh_archive_idle_after_cleanup(tmp_path, monkeypatch):
    from unittest.mock import Mock
    from scripts.mini_ios import controller as c

    monkeypatch.setattr(c, "ROOT", tmp_path)
    monkeypatch.setattr(c.time, "time", lambda: 1000)
    monkeypatch.setattr(c, "age", lambda _: 2)
    (tmp_path / "release-enabled").touch()
    roots = {
        lane: tmp_path / lane for lane in ("ios", "desktop", "archive", "desktop2")
    }
    monkeypatch.setattr(c, "roots", lambda: roots)
    for lane, root in roots.items():
        (root / "out").mkdir(parents=True)
        if lane != "archive":
            (root / "out/ready").write_text("999")
    router = c.Dispatcher(Mock())
    router.release_request = ("release/4/2", {}, {}, ())
    archive = roots["archive"]
    idle = archive / "out/idle"
    idle.write_text("980")
    router.poll_release([])
    router.pool.submit.assert_not_called()
    idle.write_text("999")
    router.poll_release(["archive"])
    router.pool.submit.assert_not_called()
    (archive / "draining").touch()
    router.poll_release([])
    router.pool.submit.assert_not_called()
    (archive / "draining").unlink()
    assert not c.ready(archive)
    router.poll_release([])
    router.pool.submit.assert_called_once()
    assert not c.ready(archive)


def test_release_exclusive_external_storage_limits(tmp_path, monkeypatch):
    from scripts.mini_ios import release

    monkeypatch.setattr(
        release.admission, "budget", lambda _: dict(idle_60s=65, swap_growth_bytes=0)
    )
    for sample, expected in [
        ((31.9, 431, True), True),
        ((20, 431, True), True),
        ((19.99, 431, True), False),
        ((31.9, 100, True), False),
        ((31.9, 431, False), False),
    ]:
        monkeypatch.setattr(release.admission, "resources", lambda: sample)
        assert release.capacity(tmp_path) is expected
