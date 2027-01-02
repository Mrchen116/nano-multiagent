"""Mac CI policy, full work on each version and release gating."""

import os
from pathlib import Path
import subprocess

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]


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
def test_sensitive_paths_use_26(path):
    from scripts.ci_mac import routes

    assert routes(
        "pull_request", "refs/pull/1/merge", True, [path, "docs/a.md"], False
    ) == (False, True)


@pytest.mark.parametrize("event", ["pull_request", "push", "merge_group"])
def test_frequency_and_scope(event):
    from scripts.ci_mac import routes

    ref = "refs/heads/develop"
    assert routes(event, ref, True, [], False) == (False, True)
    assert routes(event, ref, False, ["docs/a.md"], False) == (False, False)
    assert routes(event, ref, False, ["packaging/desktop/seed"], True) == (False, True)
    assert routes(event, ref, False, [".github/workflows/ci.yml"], False) == (
        False,
        True,
    )
    assert routes("workflow_dispatch", ref, True, [], False) == (True, True)
    assert routes("workflow_dispatch", "refs/heads/main", True, [], False) == (
        False,
        True,
    )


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
    assert "github.event_name == 'workflow_dispatch'" in ci["mac-15"]["if"]
    assert "refs/heads/develop" in ci["mac-15"]["if"]
    assert ci["mac-26"]["runs-on"] == "macos-26"
    assert ci["mac-15"]["runs-on"] == "macos-15"
    assert not any(x.get("id") == "daily" for x in ci["changes"]["steps"])
    assert (
        jobs("desktop-candidate")["macos-arm64"]["runs-on"]
        == "${{ inputs.version && 'macos-15' || 'macos-26' }}"
    )
    assert ci["desktop-candidate"]["with"]["version"] == ""
    assert jobs("node-release")["desktop"]["with"]["version"] == "${{ inputs.version }}"
    for task, hosted in (("archive", "ios-archive"), ("desktop", "mac-26")):
        key = task + "-mini"
        job = ci[key]
        assert job["name"].startswith(
            "Mini "
            + task
            + " #${{ github.event.number || 'develop' }} ${{ github.sha }} "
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
        assert (
            checkout["ref"] == "${{ github.event.pull_request.base.sha || github.sha }}"
        )
        assert checkout["persist-credentials"] is False
        assert job["steps"][1]["run"] == f"bash .github/scripts/mini-wait.sh {task}"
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
    selected = dict(
        ios_test="false", desktop="true", mac15="true", mac26="true", ios_archive="true"
    )
    results = {
        "changes": dict(result="success", outputs=selected),
        **{
            k: dict(result="skipped")
            for k in (
                "mini-results",
                "candidate-mini",
                "candidate-host",
                "fallback-candidate",
                "fallback-ios",
                "fallback-desktop",
                "fallback-archive",
                "ios-test",
                "ios-mini",
            )
        },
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
                ["bash", "-e", "-c", job["steps"][-1]["run"]],
                env={**os.environ, "RESULTS": json.dumps(results)},
            ).returncode
            == 0
        )

    assert passed() == expected
    if mini == "success" and route == "mini" and host == "skipped":
        for lane in ("desktop", "archive", "ios"):
            selected["ios_test"] = "true" if lane == "ios" else "false"
            results[lane + "-mini"] = dict(
                result="success", outputs=dict(route="deferred")
            )
            assert not passed()
            results["mini-results"] = dict(
                result="success",
                outputs=dict(desktop="mini", archive="mini", ios="mini"),
            )
            assert passed()
            results["mini-results"]["outputs"][lane] = "hosted"
            assert not passed()
            results["fallback-" + lane]["result"] = "success"
            assert passed()
            results["mini-results"]["result"] = "failure"
            assert not passed()
            results[lane + "-mini"]["outputs"]["route"] = "mini"
            results["fallback-" + lane]["result"] = "skipped"
    results["mac-15"]["result"] = "skipped"
    assert not passed()
    selected["mac15"] = "false"
    assert passed() == expected
    selected["mac26"] = "false"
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
        "mac15=false",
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

    assert routes("pull_request", "refs/pull/9/merge", True, [path], False) == (
        False,
        True,
    )


@pytest.mark.parametrize(
    "path,enabled,expected",
    [
        ("apps/node/src/chat.ts", True, ("false", "true", "true")),
        ("apps/node/src/chat.ts", False, ("false", "true", "true")),
        ("apps/desktop/src/app.rs", True, ("false", "true", "true")),
        (".github/pull_request_template.md", True, ("false", "true", "true")),
        (".github/ISSUE_TEMPLATE/config.yml", True, ("false", "true", "true")),
        (".github/workflows/ci.yml", True, ("false", "true", "false")),
        (".github/scripts/mini-wait.sh", True, ("false", "true", "false")),
        ("scripts/mini_ios/worker.py", True, ("false", "true", "false")),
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
    ci_mac.main()
    assert output.read_text().splitlines() == [
        f"{key}={value}"
        for key, value in zip(("mac15", "mac26", "mini_safe"), expected, strict=True)
    ]


def test_only_explicit_empty_pr_scope_skips_mac_summary():
    ci = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    check = " ".join(ci["mac-coverage"]["if"].split())
    assert check.startswith(
        "${{ !cancelled() && !(github.event_name == 'pull_request' && needs.changes.result == 'success' && "
    )
    for key in ("desktop", "package_mac", "mac15", "mac26", "ios_archive"):
        assert f"needs.changes.outputs.{key} == 'false'" in check
    assert check.endswith(") }}")
