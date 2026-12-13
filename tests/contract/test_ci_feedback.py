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
