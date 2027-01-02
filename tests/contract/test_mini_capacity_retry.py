"""Replay hosted capacity decisions without making GitHub writes."""

import json
import subprocess
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

pytest.importorskip("fcntl")

from scripts.mini_ios import capacity_retry as c


@pytest.fixture
def case(tmp_path, monkeypatch):
    repo = dict(id=c.REPO_ID)
    run = dict(
        id=11,
        workflow_id=c.CI,
        path=".github/workflows/ci.yml",
        repository=repo,
        head_repository=repo,
        actor=dict(id=c.OWNER),
        triggering_actor=dict(id=c.OWNER),
        status="completed",
        conclusion="cancelled",
        event="workflow_dispatch",
        head_sha="a" * 40,
        head_branch="develop",
        run_attempt=1,
        updated_at="2026-01-01T00:00:00Z",
    )
    target = dict(
        id=123,
        name="Desktop wire contracts (macos-15)",
        run_id=11,
        run_attempt=1,
        head_sha=run["head_sha"],
        status="completed",
        conclusion="cancelled",
        steps=[],
        runner_id=0,
        runner_name="",
        labels=["macos-15"],
    )
    jobs = [
        target,
        dict(target, id=1, name="Change unit is archived", conclusion="success"),
        dict(target, id=2, name="Mac CI coverage", conclusion="failure"),
    ]
    pr = dict(
        number=4,
        state="open",
        base=dict(ref="develop"),
        user=dict(id=c.OWNER),
        head=dict(repo=repo, sha=run["head_sha"], ref="topic"),
        merge_commit_sha="b" * 40,
    )
    notes = [
        dict(annotation_level="failure", message=c.UNACQUIRED),
        dict(annotation_level="notice", message="capacity"),
    ]
    ctx = SimpleNamespace(
        run=run,
        job=target,
        jobs=jobs,
        pr=pr,
        notes=notes,
        history={},
        head=run["head_sha"],
        current=run,
        graphs=dict(c.WORKFLOWS),
        now=1767225600 + 120,
        posts=[],
    )

    def api(path):
        if path.startswith("actions/runs/11/jobs?filter=latest"):
            return dict(total_count=len(jobs), jobs=jobs)
        if path.startswith("check-runs/123/annotations"):
            return notes
        if path == "branches/develop":
            return dict(commit=dict(sha=ctx.head))
        if path == "pulls/4":
            return pr
        if path.startswith("contents/.github/workflows/"):
            return dict(sha=ctx.graphs[path.split("/")[-1].split("?")[0]])
        if path.startswith(c.RUNS + "?"):
            return dict(workflow_runs=[ctx.current])
        raise AssertionError(path)

    def gh(path, *args):
        if path == "actions/jobs/1/logs":
            assert args == ("--allow-escape-sequences",)
            return (
                b"ts [command]/usr/bin/git log -1 --format=%H\nts " + b"b" * 40 + b"\n"
            )
        assert path == "actions/jobs/123/rerun" and args == (
            "--method",
            "POST",
            "--silent",
        )
        assert json.loads(c.STATE.read_text())["11"][-1]["job"] == 123
        ctx.posts.append(path)

    monkeypatch.setattr(c, "STATE", tmp_path / "record.json")
    monkeypatch.setattr(c, "api", api)
    monkeypatch.setattr(c, "gh", gh)
    ctx.poll = lambda: c.retry(
        run, 4 if run["event"] == "pull_request" else None, ctx.history, ctx.now
    )
    return ctx


def test_capacity_only_once_with_backoff_and_restart(case):
    case.job.update(name="Desktop wire contracts (macos-26)", labels=["macos-26"])
    case.now -= 1
    case.poll()
    assert not case.posts
    case.now += 1
    case.poll()
    case.history = json.loads(c.STATE.read_text())
    case.poll()
    assert len(case.posts) == 1
    for attempt, age in [(2, 300), (3, 900), (4, 1800)]:
        case.job["run_attempt"] = case.run["run_attempt"] = attempt
        case.now = 1767225600 + age - 1
        case.poll()
        assert len(case.posts) == attempt - 1
        case.now += 1
        case.poll()
    assert len(case.posts) == 3


@pytest.mark.parametrize(
    "change",
    [
        {"status": "in_progress"},
        {"conclusion": "success"},
        {"conclusion": "failure"},
        {"runner_id": 1},
        {"runner_name": "GitHub Actions"},
        {"steps": [{}]},
        {"steps": None},
        {"name": "sign-macos"},
        {"name": "Release wire contracts (macos-15)"},
        {"labels": ["self-hosted"]},
        {"run_attempt": 0},
        {"run_id": 99},
        {"head_sha": "d" * 40},
    ],
)
def test_never_retries_other_jobs(case, change):
    case.job.update(change)
    case.poll()
    assert not case.posts


@pytest.mark.parametrize(
    "change",
    [
        {"workflow_id": 7},
        {"path": ".github/workflows/node-release.yml"},
        {"event": "push"},
        {"head_branch": "main"},
        {"status": "queued"},
        {"conclusion": "success"},
        {"actor": {"id": 8}},
        {"triggering_actor": {"id": 9}},
        {"head_repository": {"id": 2}},
    ],
)
def test_run_not_eligible(case, change):
    case.run.update(change)
    case.poll()
    assert not case.posts


def test_refuse_stale_incomplete_or_manually_cancelled(case):
    case.current = dict(case.run, run_attempt=2)
    case.poll()
    case.current = case.run
    case.jobs[1]["status"] = "in_progress"
    case.poll()
    case.jobs[1]["status"] = "completed"
    case.head = "b" * 40
    case.job.update(name="iOS test", labels=["macos-26"])
    case.poll()
    case.job.update(name=c.DAILY, labels=["macos-15"])
    case.head = case.run["head_sha"]
    case.graphs["ci.yml"] = "unreviewed"
    case.poll()
    case.graphs = dict(c.WORKFLOWS)
    case.notes.append(dict(annotation_level="failure", message="Cancelled by a user"))
    case.poll()
    case.notes.pop(0)
    case.poll()
    case.notes.clear()
    case.poll()
    assert not case.posts


def test_pr_requires_live_merge_and_matching_head(case):
    case.run.update(event="pull_request", head_branch="topic", conclusion="failure")
    case.job.update(name="iOS test", labels=["macos-26"])
    pr = deepcopy(case.pr)
    for change in [
        dict(state="closed"),
        dict(merge_commit_sha="c" * 40),
        dict(base=dict(ref="main")),
        dict(head=dict(pr["head"], sha="f" * 40)),
    ]:
        case.pr.update(change)
        case.poll()
        case.pr.update(pr)
    assert not case.posts
    case.poll()
    assert len(case.posts) == 1
    assert case.history["11"][0]["source"] == "b" * 40


def test_ambiguous_post_does_not_repeat(case, monkeypatch):
    gh = Mock(side_effect=subprocess.TimeoutExpired("gh", 30))
    monkeypatch.setattr(c, "gh", gh)
    with pytest.raises(subprocess.TimeoutExpired):
        case.poll()
    case.history = json.loads(c.STATE.read_text())
    case.poll()
    gh.assert_called_once()


def test_do_not_repeat_successful_coverage(case):
    case.jobs[-1]["conclusion"] = "success"
    case.poll()
    assert not case.posts


def test_poll_lock_excludes_second_submitter(case):
    with c.STATE.with_suffix(".lock").open("a") as lock:
        c.fcntl.flock(lock, c.fcntl.LOCK_EX)
        with pytest.raises(BlockingIOError):
            c.main()
    assert not case.posts


def test_nightly_requeues_past_three_attempts_on_original_sha(case):
    case.head = "f" * 40
    case.jobs.append(dict(case.job, id=999, name="Windows", conclusion="cancelled"))
    for attempt, delay in enumerate([120, 300, 900, 900, 900, 900], 1):
        case.job["run_attempt"] = case.run["run_attempt"] = attempt
        case.now = 1767225600 + delay - 1
        case.poll()
        assert len(case.posts) == attempt - 1
        case.now += 1
        case.poll()
        case.poll()
        assert len(case.posts) == attempt
    case.run["run_attempt"] = case.job["run_attempt"] = 7
    case.job.update(conclusion="failure", steps=[dict(name="Run Mac wire contracts")])
    case.poll()
    assert len(case.posts) == 6


def test_reviewed_workflow_hashes():
    for name, expected in c.WORKFLOWS.items():
        assert (
            subprocess.check_output(
                ["git", "hash-object", ".github/workflows/" + name], text=True
            ).strip()
            == expected
        )


def test_develop_push_retries_capacity_only_at_current_head(case):
    case.run.update(event="push")
    case.job.update(name="Desktop wire contracts (macos-26)", labels=["macos-26"])
    case.head = "b" * 40
    case.poll()
    assert not case.posts
    case.head = case.run["head_sha"]
    case.job["steps"] = [dict(conclusion="failure")]
    case.poll()
    assert not case.posts
    case.job["steps"] = []
    case.poll()
    assert len(case.posts) == 1
