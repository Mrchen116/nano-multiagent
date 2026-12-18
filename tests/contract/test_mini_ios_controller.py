from unittest.mock import Mock

import pytest

from scripts.mini_ios import controller as c


@pytest.fixture
def fixture():
    run = dict(
        id=24,
        workflow_id=c.WORKFLOW,
        path=".github/workflows/ci.yml",
        event="pull_request",
        status="in_progress",
        repository=dict(id=c.REPO_ID),
        head_repository=dict(id=c.REPO_ID),
        actor=dict(id=c.OWNER),
        triggering_actor=dict(id=c.OWNER),
        head_sha="a" * 40,
        run_attempt=2,
        pull_requests=[
            dict(
                number=9,
                head=dict(repo=dict(id=c.REPO_ID), sha="a" * 40),
                base=dict(ref="develop"),
            )
        ],
    )
    pr = dict(
        number=9,
        state="open",
        user=dict(id=c.OWNER),
        head=dict(repo=dict(id=c.REPO_ID), sha="a" * 40),
        base=dict(repo=dict(id=c.REPO_ID), ref="develop"),
        merge_commit_sha="b" * 40,
    )
    job = dict(
        id=34,
        run_id=24,
        run_attempt=2,
        status="in_progress",
        name="Mini iOS #9 " + "b" * 40 + " false",
    )
    return run, pr, job


@pytest.mark.parametrize(
    "index,key,value",
    [
        (0, "actor", dict(id=4)),
        (0, "triggering_actor", dict(id=4)),
        (0, "event", "pull_request_target"),
        (0, "head_repository", dict(id=2)),
        (0, "workflow_id", 42),
        (0, "pull_requests", []),
        (1, "user", dict(id=8)),
        (1, "head", dict(repo=dict(id=4), sha="a" * 40)),
        (1, "state", "closed"),
        (1, "merge_commit_sha", "c" * 40),
        (1, "head", dict(repo=dict(id=c.REPO_ID), sha="d" * 40)),
        (2, "status", "completed"),
        (2, "run_attempt", 1),
        (2, "name", "Mini iOS #9 " + "b" * 40 + " false;whoami"),
    ],
)
def test_reject(fixture, index, key, value):
    assert c.matches(*fixture)
    fixture[index][key] = value
    assert not c.matches(*fixture)


@pytest.mark.parametrize("result", ["pass", "fail", "cloud"])
def test_receipts(monkeypatch, tmp_path, fixture, result):
    run, pr, job = fixture
    monkeypatch.setattr(c, "ROOT", tmp_path)
    monkeypatch.setattr(c, "REQUEST", tmp_path / "request.json")
    monkeypatch.setattr(c, "services_ok", lambda: True)
    monkeypatch.setattr(c, "current", lambda *_: True)
    monkeypatch.setattr(c.time, "sleep", lambda _: None)
    monkeypatch.setattr(c, "read_signal", lambda _: result)
    api = Mock()
    monkeypatch.setattr(c, "api", api)
    c.execute(run, job)
    assert [call.kwargs["description"] for call in api.call_args_list] == [
        "claimed",
        result,
    ]
    assert api.call_args.kwargs["context"] == "Mini dispatch 24/2/" + "b" * 40
    assert not c.REQUEST.exists()


def test_no_links(monkeypatch, tmp_path):
    monkeypatch.setattr(c, "ROOT", tmp_path)
    (tmp_path / "out").mkdir()
    (tmp_path / "other").write_text("pass")
    (tmp_path / "out/result").symlink_to(tmp_path / "other")
    assert not c.read_signal("result")


def test_base_moves_after_claim(fixture):
    run, pr, job = fixture
    sha = pr["merge_commit_sha"]
    pr["merge_commit_sha"] = "c" * 40
    assert not c.matches(run, pr, job)
    assert c.matches(run, pr, job, sha)
    pr["head"]["sha"] = "d" * 40
    assert not c.matches(run, pr, job, sha)


def test_queued_workflow_with_live_job(fixture):
    assert "status=" not in c.RUNS
    run, pr, job = fixture
    run["status"] = "queued"
    assert c.matches(run, pr, job)
    job["status"] = "queued"
    assert not c.matches(run, pr, job)
    job["status"] = "in_progress"
    run["status"] = "completed"
    assert not c.matches(run, pr, job)


def test_unhealthy_services_decline_before_claim(monkeypatch, fixture):
    run, _, job = fixture
    monkeypatch.setattr(c, "services_ok", lambda: False)
    api = Mock()
    monkeypatch.setattr(c, "api", api)
    c.execute(run, job)
    assert api.call_count == 1
    assert api.call_args.kwargs["description"] == "cloud"
