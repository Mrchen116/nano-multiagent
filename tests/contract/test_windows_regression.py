"""Check the extra Windows jobs against the same routing and shard inputs as CI."""

import json
from pathlib import Path
import subprocess
import sys

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize(
    "path",
    [
        "apps/im-server/src/server.ts",
        "apps/node/src/main.ts",
        "apps/desktop/src/config.rs",
        "packages/dsh-integration/src/client.ts",
        "packages/personal-assistant/assets/skills/nanoassistant-docs/references/a.md",
        "packages/product-contracts/src/desktop-http.ts",
        "tests/integration/windows/probes.mjs",
        ".github/workflows/windows-regression.yml",
        "unknown/file",
        "docs/example.md",
    ],
)
def test_windows_smoke(path):
    result = subprocess.check_output(
        [
            sys.executable,
            str(ROOT / "scripts/ci_change_scope.py"),
            "--event-name",
            "pull_request",
            "--changed-files",
            path,
        ],
        text=True,
    )
    assert json.loads(result)["windows_smoke"] == (not path.startswith("docs/"))


def test_windows_workflows():
    def jobs(name):
        return yaml.load(
            (ROOT / ".github/workflows" / name).read_text(), Loader=yaml.BaseLoader
        )["jobs"]

    ci = jobs("ci.yml")
    win = jobs("windows-regression.yml")
    assert ci["windows-smoke"]["needs"] == "changes"
    assert ci["windows-smoke"]["if"] == "needs.changes.outputs.windows_smoke == 'true'"
    assert ci["windows-nightly"]["if"] == (
        "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/develop'"
    )
    for suite in ("nightly", "smoke"):
        job = ci["windows-" + suite]
        assert job["uses"] == "./.github/workflows/windows-regression.yml"
        assert job["with"]["suite"] == suite
    assert win["backend"]["if"] == "inputs.suite == 'nightly'"
    # Only develop pushes can supply a subset after reusing verified PR shards.
    assert ci["changes"]["outputs"]["shards"] == "${{ steps.scope.outputs.shards }}"
    import json

    strategy = ci["backend-tests"]["strategy"]
    assert strategy["fail-fast"] == "false"
    pairs = json.loads(strategy["matrix"]["include"].split("'")[1])
    assert sorted(i for pair in pairs for i in pair.values()) == list(range(1, 7))
    assert (
        win["backend"]["steps"][-2]["run"]
        == "./tests/integration/windows/build-helpers.ps1"
    )
    # Only Windows nightly limits contention inside a shard. Both use the same six-way split.
    command = "pnpm test --shard=${{ matrix.shard }}/6"
    first, partner = ci["backend-tests"]["steps"][-2:]
    assert first["run"] == command
    assert partner["run"] == command.replace("matrix.shard", "matrix.partner")
    assert "steps.first.outcome == 'failure'" in partner["if"]
    assert win["backend"]["steps"][-1] == {"run": command + " --maxWorkers=1"}
    assert win["backend"]["timeout-minutes"] == "45"
    assert win["backend"]["strategy"] == {
        "fail-fast": "false",
        "matrix": {"shard": ["1", "2", "3", "4", "5", "6"]},
    }
    for job in win.values():
        assert job["runs-on"] == "windows-2025"
        assert "continue-on-error" not in job
        assert all("continue-on-error" not in step for step in job["steps"])
    commands = [s.get("run") for s in win["desktop"]["steps"]]
    assert "node tests/integration/windows-e2e-smoke.mjs" in commands
    assert "node tests/integration/windows-e2e-smoke.mjs --nightly" in commands
