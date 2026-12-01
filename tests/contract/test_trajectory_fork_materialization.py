"""Exercise the source fork's normal build and editing workflow in a temporary package."""

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest


PACKAGE = Path(__file__).resolve().parents[2] / "packages/trajectory-ui"
TABLE = "TrajectoryTable.tsx"
TIMELINE = "TrajectoryTimeline.tsx"


def run(root: Path, *args: str, error: str | None = None) -> None:
    result = subprocess.run(
        ["node", "materialize-fork.mjs", *args],
        cwd=root,
        text=True,
        capture_output=True,
    )
    if error is None:
        assert result.returncode == 0, result.stderr
    else:
        assert result.returncode != 0 and error in result.stderr, result.stderr


@pytest.fixture
def fork(tmp_path: Path) -> Path:
    for name in ("upstream.json", "materialize-fork.mjs"):
        shutil.copy(PACKAGE / name, tmp_path / name)
    shutil.copytree(PACKAGE / "patches", tmp_path / "patches")
    (tmp_path / "node_modules").symlink_to(
        PACKAGE / "node_modules", target_is_directory=True
    )
    return tmp_path


def test_history_test_restores_only_its_sources_and_uses_current_edits(
    fork: Path,
) -> None:
    run(fork, "--history-test")
    history = fork / "src/client/generated/trajectory-snapshot-builder.ts"
    edited = history.read_text() + "// test the edited projection\n"
    history.write_text(edited)
    run(fork, "--history-test")
    assert history.read_text() == edited
    assert not (fork / "src/client/generated" / TABLE).exists()
    run(fork, error="Unrecorded edit")


def test_record_two_edits_and_regenerate(fork: Path) -> None:
    run(fork)
    generated = fork / "src/client/generated"
    expected = {}
    for name in (TABLE, TIMELINE):
        path = generated / name
        with path.open("a") as stream:
            stream.write("// local edit\n")
        expected[name] = path.read_text().split("\n", 1)[1]
    run(fork, error="Unrecorded edit")
    for name in (TABLE, TIMELINE):
        run(fork, "--record", name)
    shutil.rmtree(generated)
    run(fork)
    for name, body in expected.items():
        assert (generated / name).read_text().split("\n", 1)[1] == body


def test_invalid_patch_or_upstream_never_publishes_partial_output(fork: Path) -> None:
    patch = fork / "patches" / (TIMELINE + ".patch")
    original = patch.read_text()
    # An offset-only change would still apply at the original location with jsdiff.
    shifted, count = re.subn(
        r"@@ -(\d+)", lambda m: "@@ -" + str(int(m[1]) + 1), original, count=1
    )
    assert count == 1
    patch.write_text(shifted)
    run(fork, error="Invalid or misplaced")
    assert not (fork / "src/client/generated").exists()
    patch.write_text(original)
    manifest = fork / "upstream.json"
    data = json.loads(manifest.read_text())
    data["sourceSha256"]["src/client/" + TIMELINE] = "incorrect"
    manifest.write_text(json.dumps(data))
    run(fork, error="Upstream SHA-256 mismatch")
    assert not (fork / "src/client/generated").exists()
