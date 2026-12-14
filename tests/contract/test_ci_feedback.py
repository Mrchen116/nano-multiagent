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
    for base, head in [
        (commits[0], "HEAD"),
        (commits[9], commits[8]),
        (commits[8], commits[8]),
        ("invalid", "HEAD"),
    ]:
        assert develop_diff_base(tmp_path, base, head) is None

    contract = "packages/product-contracts/src/chat.ts"
    assert not classify_changed_paths([contract]).ios_archive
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
    assert result["ios_test"] and not result["ios_archive"]
    assert not push(git("rev-parse", "HEAD~1"))["ios_test"]
    full = push("")
    assert full["ios_archive"] and full["desktop"]
    assert not any(full[k] for k in candidate_packages([]))
