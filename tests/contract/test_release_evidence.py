"""Release routing must fail closed to full hosted verification."""

import subprocess
from pathlib import Path
from unittest.mock import Mock

import pytest
import yaml

from scripts import ci_release_evidence as evidence


def test_release_evidence_wiring():
    jobs = yaml.safe_load(Path(".github/workflows/node-release.yml").read_text())[
        "jobs"
    ]
    source = jobs["source"]
    assert source["permissions"] == {"contents": "read", "actions": "read"}
    check = next(s for s in source["steps"] if s.get("id") == "evidence")
    assert source["steps"].index(check) < next(
        i
        for i, s in enumerate(source["steps"])
        if s.get("with", {}).get("ref") == "${{ inputs.commit }}"
    )
    assert "needs.source.outputs.mini == 'true'" in jobs["mini-mac"]["steps"][0]["if"]
    assert "needs.source.outputs.mac15 != 'true'" in jobs["mac-15"]["if"]
    assert (
        "needs.source.outputs.mac15 == 'true' && needs.mac-15.result == 'skipped'"
        in jobs["publish"]["if"]
    )
    assert "needs.desktop.result == 'success'" in jobs["publish"]["if"]


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    subprocess.run(["git", "init", "-qb", "develop"], check=True)

    def commit(name):
        path = Path(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name)
        subprocess.run(["git", "add", name], check=True)
        subprocess.run(
            [
                "git",
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.org",
                "commit",
                "-qm",
                "fixture",
            ],
            check=True,
        )
        return subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()

    tested = commit("apps/desktop/src/lib.rs")
    target = commit("docs/changes/archive/unit/review.md")
    dispatch = commit("other.ts")
    repo = dict(full_name="owner/repo")
    run = dict(
        id=9,
        head_sha=tested,
        head_branch="develop",
        repository=repo,
        head_repository=repo,
        event="workflow_dispatch",
        path=".github/workflows/ci.yml",
    )
    job = dict(
        run_id=9,
        head_sha=tested,
        name="Desktop wire contracts (macos-15)",
        conclusion="success",
        labels=["macos-15"],
        steps=[dict(name="Run Mac wire contracts", conclusion="success")],
        html_url="https://example.org/jobs/1",
    )
    monkeypatch.setattr(
        evidence,
        "api",
        Mock(side_effect=[dict(workflow_runs=[run]), dict(jobs=[job], total_count=1)]),
    )
    for k, v in dict(
        GITHUB_REPOSITORY="owner/repo",
        GITHUB_REF="refs/heads/develop",
        GITHUB_SHA=dispatch,
        RELEASE_COMMIT=target,
        GITHUB_OUTPUT="out",
        GITHUB_STEP_SUMMARY="summary",
    ).items():
        monkeypatch.setenv(k, v)
    return run, job, commit


def test_historical_release_with_matching_daily_check(fixture):
    evidence.main()
    assert Path("out").read_text().splitlines() == ["mini=true", "mac15=true"]
    assert fixture[1]["html_url"] in Path("summary").read_text()


@pytest.mark.parametrize(
    "reason",
    [
        "new-code",
        "changed-check",
        "wrong-sha",
        "runner",
        "failed",
        "skipped",
        "missing",
        "timeout",
        "wrong-branch",
    ],
)
def test_without_daily_proof_keep_real_checks(fixture, reason, monkeypatch):
    run, job, commit = fixture
    if reason == "new-code":
        monkeypatch.setenv("RELEASE_COMMIT", evidence.os.environ["GITHUB_SHA"])
    elif reason == "changed-check":
        monkeypatch.setenv("GITHUB_SHA", commit(".github/scripts/mac-wire.sh"))
    elif reason == "wrong-sha":
        job["head_sha"] = "f" * 40
    elif reason == "runner":
        job["labels"] = ["macos-26"]
    elif reason == "failed":
        job["conclusion"] = "failure"
    elif reason == "skipped":
        job["steps"][0]["conclusion"] = "skipped"
    elif reason == "missing":
        job["steps"] = []
    elif reason == "timeout":
        evidence.api.side_effect = OSError()
    else:
        run["head_branch"] = "main"
    evidence.main()
    assert Path("out").read_text().splitlines() == ["mini=true"]


def test_outside_history_never_offered_to_mini(fixture, monkeypatch):
    monkeypatch.setenv("GITHUB_SHA", fixture[0]["head_sha"])
    evidence.main()
    evidence.api.assert_not_called()
    assert not Path("out").exists()
