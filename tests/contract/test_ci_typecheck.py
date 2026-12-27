"""Exercise merge-tree selection and GitHub proof provenance."""

import json
from pathlib import Path
import subprocess

import pytest
import yaml

from scripts import ci_typecheck as ci


@pytest.mark.parametrize(
    "path",
    [
        "pnpm-lock.yaml",
        "tsconfig.json",
        ".github/workflows/ci.yml",
        "x.ts",
        "docs/changes/file.md",
        "src/IM/ios/Tests/X.swift",
    ],
)
def test_merge_tree(tmp_path, monkeypatch, path):
    monkeypatch.chdir(tmp_path)

    def git(*args):
        return subprocess.check_output(["git", *args]).decode().strip()

    git("init", "-q")
    git("config", "user.email", "ci@example.org")
    git("config", "user.name", "ci")
    git("config", "commit.gpgsign", "false")
    git("commit", "-qm", "base", "--allow-empty")
    base = git("rev-parse", "HEAD")
    for name in ("ImageOS", "ImageVersion", "RUNNER_ARCH"):
        monkeypatch.setenv(name, "v1")
    run = ci._run
    monkeypatch.setattr(
        ci, "_run", lambda *cmd: run(*cmd) if cmd[0] == "git" else b"version"
    )
    before = ci._key()
    for filename in (path, "src/IM/ios/Tests/Y.swift"):
        p = Path(filename)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("v")
    git("add", ".")
    git("commit", "-qm", "new")
    head = git("rev-parse", "HEAD")
    tree = git("rev-parse", "HEAD^{tree}")
    git(
        "update-ref",
        "HEAD",
        git("commit-tree", tree, "-p", base, "-p", head, "-m", "merge"),
    )
    safe = path.endswith((".swift", ".md"))
    assert ci._eligible(base) == safe
    assert not ci._eligible(head)
    assert (ci._key() == before) == safe
    monkeypatch.setenv("ImageVersion", "v2")
    assert ci._key() != before


@pytest.mark.parametrize(
    "failure",
    [
        "none",
        "expired",
        "fork",
        "event",
        "workflow_id",
        "job",
        "step",
        "missing",
        "timeout",
        "link",
    ],
)
def test_receipt(monkeypatch, tmp_path, failure):
    repo = {"id": ci.REPO_ID}
    run = {
        "workflow_id": ci.WORKFLOW_ID,
        "event": "push",
        "head_branch": "develop",
        "path": ".github/workflows/ci.yml",
        "repository": repo,
        "head_repository": repo,
        "head_sha": "a",
    }
    origin = {
        "id": 1,
        "head_repository_id": ci.REPO_ID,
        "head_branch": "develop",
        "head_sha": "a",
    }
    artifact = {"name": "test", "expired": False, "workflow_run": origin}
    job = {
        "name": "TypeScript typecheck and contracts",
        "conclusion": "success",
        "steps": [
            {"name": s, "conclusion": "success"}
            for s in ("Typecheck", "Publish typecheck proof")
        ],
    }
    if failure == "expired":
        artifact["expired"] = True
    if failure == "fork":
        origin["head_repository_id"] = 0
    if failure in ("event", "workflow_id"):
        run[failure] = "pull_request"
    if failure == "job":
        job["conclusion"] = "failure"
    if failure == "step":
        job["steps"][0]["conclusion"] = "skipped"
    if failure == "link":
        origin["head_sha"] = "b"
    replies = {
        "artifacts?name=test&per_page=10": {
            "artifacts": [] if failure == "missing" else [artifact]
        },
        "runs/1": run,
        "runs/1/jobs?per_page=100": {"jobs": [job]},
    }

    def api(path):
        if failure == "timeout":
            raise subprocess.TimeoutExpired("gh", 10)
        return replies[path]

    monkeypatch.setattr(ci, "_api", api)
    monkeypatch.setattr(ci, "_key", lambda: "test")
    monkeypatch.setattr(ci, "_eligible", lambda base: True)
    event = tmp_path / "event"
    event.write_text(
        json.dumps(
            {
                "pull_request": {
                    "head": {"repo": repo},
                    "base": {"ref": "develop", "sha": "a"},
                }
            }
        )
    )
    for k, v in {
        "GITHUB_REPOSITORY": ci.REPO,
        "GITHUB_EVENT_NAME": "pull_request",
        "GITHUB_EVENT_PATH": str(event),
        "GITHUB_STEP_SUMMARY": str(tmp_path / "summary"),
    }.items():
        monkeypatch.setenv(k, v)
    assert ci.proof() == ("reuse=true" if failure == "none" else "")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "workflow_dispatch")
    assert not ci.proof()


def test_only_typecheck_can_be_reused():
    job = yaml.load(
        (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text(),
        Loader=yaml.BaseLoader,
    )["jobs"]["backend-checks"]
    steps = {s.get("name"): s for s in job["steps"]}
    assert steps["Typecheck"]["if"] == "steps.proof.outputs.reuse != 'true'"
    assert steps["Typecheck"]["run"] == "pnpm typecheck"
    assert (
        "steps.typecheck.outcome == 'success'" in steps["Publish typecheck proof"]["if"]
    )
    for s in job["steps"]:
        if s.get("name") not in {
            "Typecheck",
            "Publish typecheck proof",
            "Evaluation TypeScript unit tests",
        }:
            assert "if" not in s


def test_run_resolves_executable_via_shutil_which(monkeypatch):
    captured = {}

    def fake_which(name):
        return f"/resolved/{name}.cmd" if name == "pnpm" else None

    def fake_check_output(cmd, timeout=10):
        captured["cmd"] = cmd
        captured["timeout"] = timeout
        return b"11.7.0\n"

    monkeypatch.setattr(ci.shutil, "which", fake_which)
    monkeypatch.setattr(ci.subprocess, "check_output", fake_check_output)
    assert ci._run("pnpm", "--version") == b"11.7.0\n"
    assert captured["cmd"] == ("/resolved/pnpm.cmd", "--version")
