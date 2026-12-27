"""Mac CI policy, full work on each version and release gating."""

from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import subprocess

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
NOW = datetime(2026, 12, 24, 8, tzinfo=timezone.utc)


@pytest.mark.parametrize(
    "path",
    [
        "apps/desktop/src/server.rs",
        "apps/node/src/platform-io.ts",
        "apps/node/src/ipc.ts",
        "src/IM/frontend/src/desktop/webview.ts",
        "packages/dsh-integration/native.node",
        "pnpm-lock.yaml",
        "apps/node/src/release.ts",
        "packages/product-contracts/src/node-update.ts",
        "packaging/desktop/seed.json",
        "scripts/mini_ios/controller.py",
        ".github/workflows/ci.yml",
        "unknown/file",
    ],
)
def test_sensitive_paths_retain_15(path):
    from scripts.ci_mac import routes

    assert routes("pull_request", True, True, [path, "docs/a.md"], False) == (
        True,
        True,
    )


def test_frequency_and_scope():
    from scripts.ci_mac import routes

    paths = [
        "apps/im-server/src/chat.ts",
        "docs/changes/x/design.md",
        "docs/changes/x/M1/.gitkeep",
        "packages/cli-runtime/src/client.ts",
        "apps/node/src/runtime-hosts.ts",
        "tests/maintenance-runtime-cases.ts",
        "evals/memory/README.md",
    ]
    assert routes("pull_request", True, True, paths, False) == (False, True)
    assert routes("pull_request", True, True, paths, True) == (False, True)
    assert routes("pull_request", True, False, paths, False) == (True, False)
    assert routes("pull_request", False, True, ["docs/a.md"], False) == (False, False)
    assert routes("pull_request", False, True, ["packaging/desktop/seed"], True) == (
        True,
        False,
    )
    assert routes("workflow_dispatch", True, False, [], False) == (True, True)
    assert routes("push", True, True, [], False) == (True, False)


def test_daily_evidence_requires_latest_trusted_success(monkeypatch):
    from scripts import ci_mac

    run = dict(
        id=7,
        workflow_id=286794183,
        path=".github/workflows/ci.yml",
        event="workflow_dispatch",
        head_branch="develop",
        head_sha="a" * 40,
        repository={"id": 1157761512},
        head_repository={"id": 1157761512},
        conclusion="success",
        created_at=NOW.isoformat(),
    )
    job = dict(
        name="Desktop wire contracts (macos-15)",
        head_sha=run["head_sha"],
        labels=["macos-15"],
        conclusion="success",
        steps=[dict(name="Run Mac wire contracts", conclusion="success")],
    )

    def api(endpoint):
        if "workflows/" in endpoint:
            assert (
                "event=workflow_dispatch" in endpoint
                and "branch=develop" in endpoint
                and "status=success" not in endpoint
            )
            return {"workflow_runs": [run, dict(run, conclusion="success")]}
        assert "runs/7/jobs" in endpoint
        return {"jobs": [job]}

    monkeypatch.setattr(ci_mac, "_api", api)
    assert ci_mac.daily_green(NOW)
    assert not ci_mac.daily_green(NOW + timedelta(days=1, seconds=1))
    for obj, field, value in [
        (run, "conclusion", "failure"),
        (run, "head_repository", {"id": 1}),
        (run, "event", "push"),
        (run, "workflow_id", 2),
        (job, "labels", ["macos-26"]),
        (job, "head_sha", "b" * 40),
        (job, "conclusion", "skipped"),
        (job, "steps", []),
    ]:
        with monkeypatch.context() as patch:
            patch.setitem(obj, field, value)
            assert not ci_mac.daily_green(NOW)

    def offline(endpoint):
        raise subprocess.TimeoutExpired("gh", 10)

    monkeypatch.setattr(ci_mac, "_api", offline)
    assert not ci_mac.daily_green(NOW)


@pytest.mark.parametrize("platform", ["true", "false"])
def test_mac_wire_runs_all_phases_and_propagates_failures(tmp_path, platform):
    for exe in ("node", "npm", "pnpm", "cargo"):
        tool = tmp_path / exe
        tool.write_text("""#!/bin/bash
test -d apps/desktop/capabilities || exit 2
echo "${0##*/} $*" >> calls
if [[ $* == *--lib* ]]; then test "$CREWDEN_NODE_BIN" == /node || exit 3; fi
if [[ $* == *im_auth* && -f fail ]]; then exit 42; fi
echo /node
""")
        tool.chmod(0o755)

    def execute():
        return subprocess.run(
            ["bash", ROOT / ".github/scripts/mac-wire.sh", platform],
            cwd=tmp_path,
            env={**os.environ, "PATH": f"{tmp_path}:/usr/bin:/bin"},
        ).returncode

    assert execute() == 0
    cargo = "cargo test --manifest-path apps/desktop/Cargo.toml"
    assert (tmp_path / "calls").read_text().splitlines() == [
        "pnpm install --frozen-lockfile",
        "pnpm --filter @nano/node... --filter @nano/im-server... -r --if-present build",
        "npm --prefix src/IM/frontend ci",
        *(
            ["pnpm exec vitest run apps/node/tests/platform-conformance.test.ts"]
            if platform == "true"
            else []
        ),
        cargo,
        cargo + " --test im_auth -- --ignored",
        "node -p process.execPath",
        cargo + " --lib -- --ignored",
    ]
    (tmp_path / "fail").touch()
    assert execute() == 42


def test_release_and_route_gates():
    def jobs(name):
        return yaml.safe_load((ROOT / f".github/workflows/{name}.yml").read_text())[
            "jobs"
        ]

    ci = jobs("ci")
    for task, hosted in (("archive", "ios-archive"), ("desktop", "mac-26")):
        key = task + "-mini"
        job = ci[key]
        assert job["name"].startswith(
            "Mini " + task + " #${{ github.event.number }} ${{ github.sha }} "
        )
        assert job["permissions"] == {
            "actions": "read",
            "contents": "read",
            "statuses": "read",
        }
        assert (
            "mini_safe == 'true'" in job["if"]
            and f"vars.MINI_{task.upper()}_ENABLED == 'true'" in job["if"]
        )
        checkout = job["steps"][0]["with"]
        assert checkout["ref"] == "${{ github.event.pull_request.base.sha }}"
        assert checkout["persist-credentials"] is False
        assert job["steps"][-2]["run"] == f"bash .github/scripts/mini-wait.sh {task}"
        assert key in ci[hosted]["needs"]
        assert f"needs.{key}.result == 'skipped'" in ci[hosted]["if"]
        assert f"needs.{key}.outputs.route == 'hosted'" in ci[hosted]["if"]
    release = jobs("node-release")
    assert release["mac-15"]["runs-on"] == "macos-15"
    assert any(
        s.get("with", {}).get("ref") == "${{ inputs.commit }}"
        for s in release["mac-15"]["steps"]
    )
    assert "mac-15" in release["publish"]["needs"]
    assert "needs.mac-15.result == 'success'" in release["publish"]["if"]
    assert (
        "needs.source.outputs.desktop == 'false' && needs.mac-15.result == 'skipped'"
        in release["publish"]["if"]
    )


@pytest.mark.parametrize(
    "mini,route,host,expected",
    [
        ("skipped", "", "success", True),
        ("skipped", "", "skipped", False),
        ("success", "mini", "skipped", True),
        ("success", "remote", "skipped", True),
        ("success", "remote", "success", False),
        ("success", "hosted", "success", True),
        ("success", "hosted", "skipped", False),
        ("success", "", "skipped", False),
        ("failure", "mini", "skipped", False),
        ("cancelled", "", "success", False),
    ],
)
def test_coverage_requires_real_execution(mini, route, host, expected):
    import json

    job = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"][
        "mac-coverage"
    ]
    selected = dict(desktop="true", mac15="true", mac26="true", ios_archive="true")
    results = {
        "changes": dict(result="success", outputs=selected),
        "mac-15": dict(result="success"),
        "mac-26": dict(result=host),
        "ios-archive": dict(result=host),
        "desktop-mini": dict(result=mini, outputs=dict(route=route)),
        "archive-mini": dict(result=mini, outputs=dict(route=route)),
    }
    assert set(results) == set(job["needs"])

    def passed():
        return (
            subprocess.run(
                ["bash", "-e", "-c", job["steps"][0]["run"]],
                env={**os.environ, "RESULTS": json.dumps(results)},
            ).returncode
            == 0
        )

    assert passed() == expected
    results["mac-15"]["result"] = "skipped"
    assert not passed()


def test_policy_protects_both_sides_of_renames(tmp_path):
    import sys

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path, text=True).strip()

    git("init", "-q")
    git("config", "user.name", "CI")
    git("config", "user.email", "ci@example.test")
    trusted = tmp_path / ".github/scripts/mini-wait.sh"
    trusted.parent.mkdir(parents=True)
    trusted.write_text("old")
    git("add", ".")
    git("commit", "-qm", "base")
    (tmp_path / "docs").mkdir()
    git("mv", ".github/scripts/mini-wait.sh", "docs/example.md")
    git("commit", "-qm", "rename")
    out = tmp_path / "result"
    subprocess.run(
        [sys.executable, ROOT / "scripts/ci_mac.py"],
        cwd=tmp_path,
        env=dict(
            os.environ,
            GITHUB_EVENT_NAME="pull_request",
            PR_BASE="HEAD^",
            GITHUB_SHA="HEAD",
            GREEN="true",
            DESKTOP="true",
            PACKAGE_MAC="false",
            GITHUB_OUTPUT=str(out),
        ),
        check=True,
    )
    assert out.read_text().splitlines() == [
        "mac15=true",
        "mac26=true",
        "mini_safe=false",
    ]


@pytest.mark.parametrize(
    "path",
    [
        "packages/cli-runtime/src/drivers/drivers.ts",
        "packages/cli-runtime/src/computer/browser-connection.ts",
        "apps/node/src/browser-pairing.ts",
        "packages/dsh-integration/src/policy/file-approval.ts",
        "packages/unknown/src/new.ts",
    ],
)
def test_mac_sensitive_sources(path):
    from scripts.ci_mac import routes

    assert routes("pull_request", True, True, [path], False) == (True, True)


def test_platform_calls_in_ordinary_path(tmp_path):
    from scripts.ci_mac import native_source

    path = "apps/im-server/src/chat.ts"

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path)

    git("init", "-q")
    source = tmp_path / path
    source.parent.mkdir(parents=True)
    for value in ("process.platform === 'darwin'", "1"):
        source.write_text(value)
        git("add", ".")
        git(
            "-c",
            "user.name=CI",
            "-c",
            "user.email=test@example.org",
            "commit",
            "-qm",
            "test",
        )
    assert native_source(["HEAD", "HEAD^"], [path], tmp_path)
    assert not native_source(["HEAD"], [path], tmp_path)


@pytest.mark.parametrize(
    "path,enabled,expected",
    [
        ("apps/node/src/chat.ts", True, ("false", "true", "true")),
        ("apps/node/src/chat.ts", False, ("true", "false", "true")),
        ("apps/desktop/src/app.rs", True, ("true", "true", "true")),
        ("scripts/mini_ios/worker.py", True, ("true", "false", "false")),
    ],
)
def test_mini_desktop_independent_of_nightly(
    tmp_path, monkeypatch, path, enabled, expected
):
    from scripts import ci_mac

    output = tmp_path / "outputs"
    for key, value in dict(
        GITHUB_EVENT_NAME="pull_request",
        PR_BASE="base",
        GITHUB_SHA="head",
        GREEN="",
        MINI_DESKTOP=str(enabled).lower(),
        DESKTOP="true",
        PACKAGE_MAC="false",
        GITHUB_OUTPUT=str(output),
    ).items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(
        subprocess, "check_output", lambda *a, **kw: path.encode() + b"\0"
    )
    monkeypatch.setattr(ci_mac, "native_source", lambda *a: False)
    ci_mac.main()
    assert output.read_text().splitlines() == [
        f"{key}={value}"
        for key, value in zip(("mac15", "mac26", "mini_safe"), expected, strict=True)
    ]


def test_proof_runs_via_stdin_in_isolated_mode(tmp_path):
    """ci.yml pipes $PR_BASE:scripts/ci_mac.py into `python3 -I - --proof`."""
    import sys

    script = (ROOT / "scripts/ci_mac.py").read_text(encoding="utf-8")
    proc = subprocess.run(
        [sys.executable, "-I", "-", "--proof"],
        input=script,
        cwd=tmp_path,
        env={"PATH": str(tmp_path)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert "ModuleNotFoundError" not in proc.stderr
    assert "No fresh macOS 15 evidence" in proc.stderr
