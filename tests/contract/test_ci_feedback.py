"""CI packaging and simulator failure regression cases."""

import os
from pathlib import Path
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize(
    "path,expected",
    [
        ("apps/node/src/business.ts", ""),
        ("apps/im-server/src/main.ts", ""),
        ("src/IM/frontend/src/chat.ts", ""),
        ("docs/install.md", ""),
        ("packaging/desktop/macos/distribution.py", "mac"),
        ("packaging/desktop/windows/smoke.ps1", "win"),
        ("packaging/windows/Launcher.cs", "node"),
        ("packaging/windows-host/WindowsHostContract.generated.cs", "win node"),
        ("scripts/build-desktop-windows.ps1", "win"),
        ("apps/desktop/src/main.rs", "mac win"),
        ("src/IM/frontend/package-lock.json", "mac win"),
        ("scripts/desktop_archive_graph.py", "mac win node"),
        ("packages/channels/package.json", "mac win node"),
        ("packages/personal-assistant/assets/skills/a/SKILL.md", "mac win node"),
        ("packages/dsh-integration/assets/rule.md", "mac win node"),
        ("apps/im-server/src/official-release.ts", "mac win node"),
        ("packages/product-contracts/src/node-update.ts", "mac win node"),
        ("apps/node/tests/windows-host.test.mjs", "node"),
        ("apps/node/tests/desktop-windows-host.test.mjs", "win"),
        ("pnpm-lock.yaml", "mac win node"),
        (".github/workflows/node-release.yml", "mac win node"),
    ],
)
def test_candidate_union(path, expected):
    from scripts.ci_change_scope import candidate_packages

    selected = candidate_packages(["docs/a.md"] * 310 + [path])
    assert {k for k, v in selected.items() if v} == {
        "package_" + k for k in expected.split()
    }


@pytest.mark.parametrize(
    "failure,attempts,success",
    [
        ("Unable to boot the Simulator", 2, True),
        ("Unable to boot the Simulator twice", 2, False),
        ("Test Case started\nUnable to boot the Simulator", 1, False),
        ("XCTAssertTrue failed\nUnable to boot the Simulator", 1, False),
        ("Missing directory query", 1, False),
        ("Neither element nor any descendant has keyboard focus", 1, False),
    ],
)
def test_ios_phase_failure(tmp_path, failure, attempts, success):
    for name, body in {
        "xcrun": 'echo "$*" >> device; echo new-id',
        "pnpm": """echo "$*" >> calls
if [[ "$*" == *contract-server.ts* ]]; then
    if [[ ! -f failed || "$FAILURE" == *twice ]]; then
        touch failed
        echo "$FAILURE"
        exit 65
    fi
fi""",
    }.items():
        tool = tmp_path / name
        tool.write_text("#!/bin/bash\n" + body + "\n")
        tool.chmod(0o755)
    result = subprocess.run(
        ["bash", ROOT / "src/IM/ios/scripts/ci-test.sh", "journey"],
        cwd=tmp_path,
        env={
            **os.environ,
            "PATH": f"{tmp_path}:/usr/bin:/bin",
            "FAILURE": failure,
            "NANO_IOS_SIMULATOR_ID": "old-id",
            "NANO_IOS_BUILD_ROOT": str(tmp_path),
            "GITHUB_ENV": str(tmp_path / "env"),
        },
    )
    assert (result.returncode == 0) == success
    calls = (tmp_path / "calls").read_text()
    assert calls.count("test-without-building") == attempts
    assert "build-for-testing" not in calls and "NanoIMTests" not in calls
    if attempts == 2:
        assert (
            "new-id" in calls and "delete old-id" in (tmp_path / "device").read_text()
        )


def test_develop_batch_and_release_scopes(tmp_path):
    from scripts.ci_change_scope import develop_diff_base, classify_changed_paths

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path, text=True).strip()

    git("init", "-q")
    git("config", "user.name", "CI")
    git("config", "user.email", "ci@example.test")
    commits = []
    for i in range(11):
        git("commit", "--allow-empty", "-qm", str(i))
        commits.append(git("rev-parse", "HEAD"))
    assert develop_diff_base(tmp_path, commits[0], commits[8]) == commits[0]
    assert develop_diff_base(tmp_path, commits[0], "HEAD") == commits[0]
    for base, head in [
        (commits[9], commits[8]),
        (commits[8], commits[8]),
        ("invalid", "HEAD"),
    ]:
        assert develop_diff_base(tmp_path, base, head) is None

    contract = "packages/product-contracts/src/chat.ts"
    assert classify_changed_paths([contract]).ios_archive
    for risk in ["unknown/root", "src/IM/ios/Config/Info.plist", "pnpm-lock.yaml"]:
        assert classify_changed_paths([contract, risk]).ios_archive
        assert classify_changed_paths([risk, contract]).ios_archive


def test_asset_membership_and_cumulative_push(tmp_path):
    from scripts.ci_change_scope import _git_touched_paths, candidate_packages
    from scripts.desktop_archive_graph import tracked_release_assets
    import json

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path, text=True).strip()

    def commit():
        git("add", ".")
        git("commit", "-qm", "fixture")

    git("init", "-q")
    git("config", "user.name", "CI")
    git("config", "user.email", "ci@example.test")
    doc = (
        tmp_path
        / "packages/personal-assistant/assets/skills/nanoassistant-docs/references/web.md"
    )
    doc.parent.mkdir(parents=True)
    doc.write_text("original")
    commit()
    doc.write_text("edit")
    commit()
    paths, packages = _git_touched_paths(tmp_path, "HEAD^", "HEAD")
    assert paths == list(tracked_release_assets(tmp_path))
    assert not any(candidate_packages(packages).values())
    doc.rename(doc.with_name("new.md"))
    commit()
    _, packages = _git_touched_paths(tmp_path, "HEAD^", "HEAD")
    assert len(packages) == 2 and all(candidate_packages(packages).values())
    ios = tmp_path / "src/IM/ios/NanoIM/Test.swift"
    ios.parent.mkdir(parents=True)
    ios.touch()
    commit()
    (tmp_path / "README.md").touch()
    commit()

    def push(base):
        return json.loads(
            subprocess.check_output(
                [
                    "python3",
                    ROOT / "scripts/ci_change_scope.py",
                    "--event-name",
                    "push",
                    "--repo-root",
                    tmp_path,
                    "--develop-base",
                    base,
                ],
                text=True,
            )
        )

    result = push(git("rev-parse", "HEAD~2"))
    assert result["ios_test"] and result["ios_archive"]
    assert not push(git("rev-parse", "HEAD~1"))["ios_test"]
    full = push("")
    assert full["ios_archive"] and full["desktop"]
    assert not any(full[k] for k in candidate_packages([]))


def test_component_styles_keep_windows_viewport_and_mac_wire():
    from scripts import ci_change_scope as scope
    from scripts.ci_mac import routes

    paths = [
        "docs/changes/archive/bugfix-1249-css/review.md",
        "src/IM/frontend/src/desktop/desktop-proxy-fields.css",
        "src/IM/frontend/src/features/settings/agents/agent-settings.css",
        "src/IM/frontend/src/features/settings/agents/agents-rail-desktop.test.tsx",
        "src/IM/frontend/src/styles/css-scope-contract.test.ts",
        "src/IM/frontend/src/test/css-scope-audit.ts",
    ]
    result = scope.classify_changed_paths(paths)
    assert result.frontend and result.repo_contracts and result.desktop
    assert not result.backend_tests
    packages = scope.candidate_packages(paths)
    assert packages == dict(package_mac=False, package_win=True, package_node=False)
    assert routes(
        "pull_request", "", result.desktop, paths, packages["package_mac"]
    ) == (False, True)
    for extra in [
        "src/IM/frontend/src/desktop/desktop.css",
        "apps/desktop/src/main.rs",
        "src/IM/frontend/package-lock.json",
        "packaging/desktop/windows/smoke.ps1",
        "apps/node/src/update-worker.ts",
        "packages/product-contracts/src/desktop-http.ts",
    ]:
        mixed = [*paths, extra]
        assert scope.candidate_packages(mixed)["package_mac"]
        assert scope.classify_changed_paths(mixed).backend_tests
    assert scope.classify_changed_paths([*paths, "unknown/input"]).unclassified


@pytest.mark.parametrize(
    "path",
    [
        "src/IM/frontend/src/desktop/widget.test.tsx",
        "src/IM/frontend/src/features/settings/agents/agent-settings.css",
        "apps/im-server/tests/routes.test.ts",
        "packages/channels/tests/events.test.ts",
        "packages/personal-assistant/tests/direct.test.ts",
    ],
)
def test_test_only_scope_does_not_remove_the_owning_suite(path):
    from scripts import ci_change_scope as scope
    from scripts import ci_develop

    paths = [path, "docs/changes/unit/fix.md"]
    web = path.startswith("src/")
    result = scope.classify_changed_paths(paths)
    assert (
        result.repo_contracts and result.frontend == web and result.backend_tests != web
    )
    assert not (result.desktop or result.ios_test or result.ios_archive)
    assert not any(scope.candidate_packages(paths).values())
    required = ci_develop.required(paths, paths)
    if web:
        assert "frontend" in required
    else:
        assert set(ci_develop.SHARDS) <= required
        assert "windows_smoke" in required
    assert all(
        scope.classify_changed_paths(paths, event_name="workflow_dispatch")
        .as_dict()
        .values()
    )


def test_platform_specific_and_shared_inputs_still_route_normally():
    from scripts import ci_change_scope as scope

    for path in [
        "apps/node/tests/platform-conformance.test.ts",
        "apps/node/tests/device-binding.test.ts",
        "apps/im-server/tests/helpers/team-fixture.ts",
        "packages/product-contracts/tests/shared.test.ts",
    ]:
        assert scope.classify_changed_paths([path]).desktop
    assert scope.classify_changed_paths(
        ["apps/im-server/tests/helpers/team-fixture.ts"]
    ).ios_test
    assert scope.classify_changed_paths(
        ["src/IM/frontend/src/ios-interactive/x.test.ts"]
    ).ios_test
    assert scope.classify_changed_paths(
        ["src/IM/ios/NanoIM/Features/Chat/Chat.swift"]
    ).ios_archive
    assert scope.candidate_packages(["src/IM/frontend/src/desktop/desktop.css"])[
        "package_mac"
    ]
