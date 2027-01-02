"""Exercise the actual Node release handoff without publishing a release."""

import hashlib
import os
from pathlib import Path
import subprocess

import pytest
import yaml

WORKFLOW = yaml.safe_load(
    Path(".github/workflows/node-release.yml").read_text(encoding="utf-8")
)
JOBS = WORKFLOW["jobs"]


def test_node_parallel_and_publish_dependencies():
    candidate = JOBS["node-candidate"]
    publish = JOBS["publish"]
    assert WORKFLOW["permissions"] == {"contents": "read"}
    assert publish["permissions"] == {"contents": "write"}
    assert all(
        JOBS[key]["needs"] == "source"
        for key in (
            "node-candidate",
            "mini-mac",
            "desktop-windows",
            "windows",
            "mac-15",
        )
    )
    assert JOBS["desktop"]["needs"] == ["source", "mini-mac"]
    assert JOBS["desktop-windows"]["with"]["package_mac"] is False
    assert JOBS["desktop"]["with"]["package_win"] is False
    assert set(publish["needs"]) == {
        "source",
        "windows",
        "desktop",
        "desktop-windows",
        "mac-15",
        "verify-macos",
        "node-candidate",
    }
    for key in publish["needs"]:
        assert f"needs.{key}.result == 'success'" in publish["if"]
    assert "needs.node-candidate.result == 'skipped'" not in publish["if"]
    steps = candidate["steps"]
    commands = [s.get("run") for s in steps]
    assert commands.index('python -m pip install "PyYAML>=6,<7"') < commands.index(
        "pnpm typecheck && pnpm test"
    )
    upload = next(
        i for i, s in enumerate(steps) if s.get("uses") == "actions/upload-artifact@v4"
    )
    assert (
        commands.index("pnpm build")
        < commands.index("pnpm typecheck && pnpm test")
        < upload
    )
    assert (
        sum(
            s.get("run") == "pnpm build"
            for job in JOBS.values()
            for s in job.get("steps", [])
        )
        == 1
    )
    assert "github.run_attempt" in steps[upload]["with"]["name"]
    assert "github.run_id" in steps[upload]["with"]["name"]
    assert "inputs.commit" in steps[upload]["with"]["name"]
    assert "steps.upload.outputs.artifact-id" in candidate["outputs"]["artifact_id"]
    download = next(
        s for s in publish["steps"] if s.get("uses") == "actions/download-artifact@v4"
    )
    assert (
        download["with"]["artifact-ids"]
        == "${{ needs.node-candidate.outputs.artifact_id }}"
    )
    assert download["with"]["merge-multiple"] is True


@pytest.mark.parametrize(
    "fault", ["none", "extra", "missing", "package", "manifest", "link", "digest"]
)
def test_publish_rejects_invalid_handoff(tmp_path, fault):
    step = next(s for s in JOBS["publish"]["steps"] if s.get("id") == "verify_node")
    folder = tmp_path / "dist/node-release"
    folder.mkdir(parents=True)
    package = folder / "nano-node.tgz"
    manifest = folder / "manifest.candidate.json"
    package.write_bytes(b"tested")
    manifest.write_bytes(b"metadata")
    env = dict(
        os.environ,
        PACKAGE_SHA=hashlib.sha256(package.read_bytes()).hexdigest(),
        MANIFEST_SHA=hashlib.sha256(manifest.read_bytes()).hexdigest(),
    )
    if fault == "extra":
        (folder / ".unexpected").touch()
    if fault == "missing":
        manifest.unlink()
    if fault == "package":
        package.write_bytes(b"changed")
    if fault == "manifest":
        manifest.write_bytes(b"changed")
    if fault == "link":
        package.rename(tmp_path / "other")
        package.symlink_to(tmp_path / "other")
    if fault == "digest":
        env["PACKAGE_SHA"] = ""
    result = subprocess.run(["bash", "-ec", step["run"]], cwd=tmp_path, env=env)
    assert (result.returncode == 0) == (fault == "none")
