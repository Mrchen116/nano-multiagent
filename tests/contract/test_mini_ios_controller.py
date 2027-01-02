from unittest.mock import Mock

import pytest

pytest.importorskip("fcntl")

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
    monkeypatch.setattr(c, "ready", lambda root: True)
    monkeypatch.setattr(c, "age", lambda _: 20)
    monkeypatch.setattr(c, "current", lambda *_: True)
    monkeypatch.setattr(c.time, "sleep", lambda _: None)
    monkeypatch.setattr(c, "read_signal", lambda *_: result)
    api = Mock()
    monkeypatch.setattr(c, "api", api)
    c.execute(run, job, "c" * 32, 35, c.admission.Guard(c.roots()))
    assert [call.kwargs["description"] for call in api.call_args_list] == [
        "claimed",
        result,
    ]
    assert api.call_args.kwargs["context"] == "Mini dispatch 24/2/" + "b" * 40
    assert not (c.ROOT / "request.json").exists()


def test_no_links(monkeypatch, tmp_path):
    monkeypatch.setattr(c, "ROOT", tmp_path)
    (tmp_path / "out").mkdir()
    (tmp_path / "other").write_text("pass")
    (tmp_path / "out/result").symlink_to(tmp_path / "other")
    assert not c.read_signal("result", tmp_path)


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


def test_maintenance_declines_before_claim(monkeypatch, fixture, tmp_path):
    run, _, job = fixture
    monkeypatch.setattr(c, "ROOT", tmp_path)
    (tmp_path / "maintenance").touch()
    api = Mock()
    monkeypatch.setattr(c, "api", api)
    c.execute(run, job, "c" * 32, 35, c.admission.Guard(c.roots()))
    assert api.call_count == 1
    assert api.call_args.kwargs["description"] == "cloud"


@pytest.fixture
def dispatch(fixture, monkeypatch, tmp_path):
    from datetime import datetime
    from types import SimpleNamespace

    run, pr, job = fixture
    start = datetime.fromisoformat("2026-12-22T13:58:37+00:00")
    job.update(
        started_at=start.isoformat(),
        steps=[dict(name="Wait for authenticated Mini result v2")],
    )
    monkeypatch.setattr(c, "ROOT", tmp_path)
    monkeypatch.setattr(
        c,
        "roots",
        lambda: dict(
            ios=tmp_path, desktop=tmp_path / "desktop", archive=tmp_path / "archive"
        ),
    )
    d = c.Dispatcher(Mock())
    d.slots["ios"].active = Mock()
    d.slots["ios"].active.done.return_value = False
    d.slots["ios"].nonce = "e" * 32
    out = tmp_path / "out"
    out.mkdir()
    ctx = SimpleNamespace(
        router=d,
        out=out,
        run=run,
        job=job,
        receipts=[],
        now=start.timestamp(),
        runs=[run],
        jobs={24: job},
    )

    def api(path, **kw):
        if path == c.RUNS:
            return {"workflow_runs": ctx.runs}
        if path.startswith("statuses/"):
            ctx.receipts.append(kw["description"])
            return
        if path.startswith("pulls/"):
            return pr
        if path.startswith("actions/jobs/"):
            return next(
                j for j in ctx.jobs.values() if j["id"] == int(path.split("/")[2])
            )
        rid = int(path.split("/")[2])
        if path.endswith("jobs?per_page=100"):
            return {"jobs": [ctx.jobs[rid]]}
        return next(r for r in ctx.runs if r["id"] == rid)

    monkeypatch.setattr(c, "api", api)
    monkeypatch.setattr(c.time, "time", lambda: ctx.now)
    monkeypatch.setattr(c.time, "monotonic", lambda: ctx.now)
    (out / "busy").write_text(f"{d.slots['ios'].nonce} {int(ctx.now)}")
    return ctx


def test_overlap_879_oldest_ticket_survives_handoff(dispatch, monkeypatch):
    # #879 started 159s before #878 returned cloud. Replay with a healthy build.
    x = dispatch
    d = x.router
    x.runs.insert(0, dict(x.run, id=25))
    x.jobs[25] = dict(x.job, id=35, run_id=25, started_at="2026-12-22T13:58:38+00:00")
    for offset in (10, 60, 150):
        x.now = c.datetime.fromisoformat(x.job["started_at"]).timestamp() + offset
        (x.out / "busy").write_text(f"{d.slots['ios'].nonce} {int(x.now)}")
        d.poll()
    assert x.receipts == ["busy"]
    assert d.slots["ios"].pending == (x.run, x.job)
    d.pool.submit.assert_not_called()
    x.now += 9
    d.slots["ios"].active.done.return_value = True
    d.poll()
    x.now += 11
    (x.out / "ready").write_text(str(int(x.now)))
    d.poll()
    d.pool.submit.assert_called_once_with(
        c.execute, x.run, x.job, d.slots["ios"].nonce, 220, d.guard, "ios"
    )

    def finish(_):
        import json

        request = json.loads((c.ROOT / "request.json").read_text())
        assert request == dict(nonce=d.slots["ios"].nonce, sha="b" * 40, journey=False)
        (x.out / d.slots["ios"].nonce).write_text("fail")

    monkeypatch.setattr(c.time, "sleep", finish)
    fn, *args = d.pool.submit.call_args.args
    fn(*args)
    assert x.receipts == ["busy", "claimed", "fail"]


@pytest.mark.parametrize(
    "kind", ["download", "stale", "nonce", "legacy", "maintenance", "stopped", "late"]
)
def test_no_extension(dispatch, kind, monkeypatch):
    x = dispatch
    if kind == "download":
        (x.out / "busy").unlink()
    elif kind == "stale":
        x.now += 16
    elif kind == "nonce":
        x.router.slots["ios"].nonce = "d" * 32
    elif kind == "legacy":
        x.job["steps"] = []
    elif kind == "maintenance":
        (c.ROOT / "maintenance").touch()
    elif kind == "stopped":
        (c.ROOT / ("stop-" + x.router.slots["ios"].nonce)).touch()
    elif kind == "late":
        x.now += 35
        (x.out / "busy").write_text(f"{x.router.slots['ios'].nonce} {int(x.now)}")
    x.router.poll()
    assert not x.receipts and not x.router.slots["ios"].pending


@pytest.mark.parametrize("kind", ["expired", "cancelled", "attempt", "lost"])
def test_reservation_invalidated(dispatch, kind):
    x = dispatch
    x.router.poll()
    assert x.receipts == ["busy"]
    x.now += 31
    if kind == "lost":
        x.router.poll()
        assert x.receipts == ["busy", "cloud:unavailable"]
    else:
        x.router.slots["ios"].active.done.return_value = True
        if kind == "expired":
            x.now += 189
        if kind == "cancelled":
            x.job["status"] = "completed"
        if kind == "attempt":
            x.runs[0] = dict(x.run, run_attempt=3)
        (x.out / "ready").write_text(str(int(x.now)))
        x.router.poll()
        assert x.receipts == ["busy"]
    assert not x.router.slots["ios"].pending
    x.router.pool.submit.assert_not_called()


@pytest.mark.parametrize(
    "legacy,expected", [(True, "cloud"), (False, "cloud:download")]
)
def test_reason_version(dispatch, legacy, expected, monkeypatch):
    x = dispatch
    if legacy:
        x.job.pop("steps")
    (x.out / "ready").write_text(str(int(x.now)))
    (x.out / x.router.slots["ios"].nonce).write_text("cloud")
    (x.out / (x.router.slots["ios"].nonce + ".reason")).write_text("download")
    monkeypatch.setattr(c.time, "sleep", lambda _: None)
    c.execute(x.run, x.job, x.router.slots["ios"].nonce, 35, x.router.guard)
    assert x.receipts == ["claimed", expected]


def test_unrelated_listing_timeout_keeps_seen_candidate(dispatch, monkeypatch):
    import subprocess

    x = dispatch
    x.runs.append(dict(x.run, id=25))
    original = c.api

    def api(path, **kw):
        if path.startswith("actions/runs/25/jobs"):
            x.now += 10
            raise subprocess.TimeoutExpired("gh", 10)
        return original(path, **kw)

    monkeypatch.setattr(c, "api", api)
    x.router.poll()
    assert x.receipts == ["busy"]


def test_ready_during_final_github_recheck(dispatch, monkeypatch):
    x = dispatch
    x.router.poll()
    x.now += 29
    x.router.slots["ios"].active.done.return_value = True
    original = c.current

    def current(*args):
        x.now += 1
        (x.out / "ready").write_text(str(int(x.now)))
        x.now += 2
        return original(*args)

    monkeypatch.setattr(c, "current", current)
    x.router.poll()
    x.router.pool.submit.assert_called_once_with(
        c.execute, x.run, x.job, x.router.slots["ios"].nonce, 220, x.router.guard, "ios"
    )
    assert x.receipts == ["busy"]


@pytest.mark.parametrize("task", ["desktop", "archive"])
def test_new_context_and_exact_name(fixture, monkeypatch, task):
    run, pr, job = fixture
    job["name"] = job["name"].replace("iOS", task)
    assert c.matches(run, pr, job)
    api = Mock()
    monkeypatch.setattr(c, "api", api)
    c.notify(run, job, "cloud:policy")
    assert (
        api.call_args.kwargs["context"] == "Mini dispatch 24/2/" + "b" * 40 + "/" + task
    )
    assert api.call_args.kwargs["description"] == "cloud:policy"
    job["name"] = job["name"].replace("false", "true")
    assert bool(c.matches(run, pr, job)) == (task == "desktop")


def test_live_job_flag_substitution(dispatch, monkeypatch):
    x = dispatch
    original = c.api

    def api(path, **kw):
        if path.startswith("actions/jobs/"):
            return dict(x.job, name=x.job["name"].replace("false", "true"))
        return original(path, **kw)

    monkeypatch.setattr(c, "api", api)
    assert not c.current(x.run, x.job)


def test_recovery_requires_new_ready(tmp_path):
    request = tmp_path / "request.json"
    request.write_text('{"nonce":"123"}')
    (tmp_path / "lease-123").touch()
    (tmp_path / "out").mkdir()
    ready = tmp_path / "out/ready"
    ready.write_text(str(int(c.time.time())))
    c.recover(tmp_path)
    assert not request.exists() and not (tmp_path / "lease-123").exists()
    assert not c.ready(tmp_path)


@pytest.mark.parametrize("kind", ["desktop", "archive"])
def test_pending_by_task(dispatch, monkeypatch, kind):
    x = dispatch
    x.job["name"] = x.job["name"].replace("iOS", kind)
    (c.ROOT / (kind + "-enabled")).touch()
    monkeypatch.setattr(c, "safe_files", lambda *_: True)
    x.router.poll()
    if kind == "archive":
        assert x.receipts == []
        return
    assert x.receipts == ["busy:60"]
    x.now += 60
    x.router.poll()
    assert x.receipts == ["busy:60", "cloud:busy-timeout"]
    x.router.pool.submit.assert_not_called()


def test_protected_rename_or_truncated_files(fixture, monkeypatch):
    run, pr, _ = fixture
    changed = [dict(filename="app.md")]
    pr["changed_files"] = 1
    monkeypatch.setattr(c, "api", lambda path: changed if "files?" in path else pr)
    assert c.safe_files(run)
    changed[0]["previous_filename"] = ".github/workflows/ci.yml"
    assert not c.safe_files(run)
    changed[0].pop("previous_filename")
    pr["changed_files"] = 101
    assert not c.safe_files(run)


def test_same_run_two_jobs_and_restart(dispatch, monkeypatch):
    x = dispatch
    d = x.router
    x.jobs[25] = dict(x.job, id=35, name=x.job["name"].replace("iOS", "desktop"))
    (c.ROOT / "desktop-enabled").touch()
    api = c.api

    def both(path, **kw):
        if "jobs?" in path:
            return {"jobs": list(reversed(x.jobs.values()))}
        return api(path, **kw)

    calls = Mock(side_effect=both)
    monkeypatch.setattr(c, "api", calls)
    files = Mock(return_value=True)
    monkeypatch.setattr(c, "safe_files", files)
    d.poll()
    assert x.receipts == ["busy", "busy:60"]
    d.poll()
    d.poll()
    files.assert_called_once()
    assert sum("jobs?" in call.args[0] for call in calls.call_args_list) == 2
    after = c.Dispatcher(Mock())
    (x.out / "ready").write_text(str(int(x.now)))
    after.poll()
    after.pool.submit.assert_not_called()


def test_dynamic_window_not_extended_and_expired_on_final_query(dispatch, monkeypatch):
    x = dispatch
    x.job["name"] = x.job["name"].replace("iOS", "desktop")
    (c.ROOT / "desktop-enabled").touch()
    (c.ROOT / "prediction.json").write_text(
        '{"ios_seconds":300,"cloud_wait_seconds":200}'
    )
    monkeypatch.setattr(c, "safe_files", lambda *_: True)
    x.router.slots["ios"].started = x.now - 190
    x.router.poll()
    assert x.receipts == ["busy:125"]
    x.now += 124
    x.router.slots["ios"].active.done.return_value = True

    def final(*_):
        x.now += 2
        return True

    monkeypatch.setattr(c, "current", final)
    x.router.poll()
    assert x.receipts == ["busy:125", "cloud:busy-timeout"]
    x.router.pool.submit.assert_not_called()


def test_desktop_result_bound_to_own_worker(dispatch, monkeypatch):
    import json

    x = dispatch
    x.job["name"] = x.job["name"].replace("iOS", "desktop").replace("false", "true")
    root = x.router.guard.roots["desktop"]
    out = root / "out"
    out.mkdir(parents=True)
    (out / "ready").write_text(str(int(x.now)))
    nonce = "d" * 32
    (x.out / nonce).write_text("pass")
    (out / ("e" * 32)).write_text("pass")

    def finish(_):
        assert (root / ("lease-" + nonce)).read_text() == str(int(x.now))
        assert json.loads((root / "request.json").read_text()) == dict(
            nonce=nonce, sha="b" * 40, journey=True
        )
        (out / nonce).write_text("cloud")
        (out / (nonce + ".reason")).write_text("withdrawn")

    monkeypatch.setattr(c.time, "sleep", finish)
    c.execute(x.run, x.job, nonce, 35, x.router.guard)
    assert x.receipts == ["claimed", "fail"]
    assert not (root / ("lease-" + nonce)).exists()
    assert not (root / "request.json").exists()


@pytest.mark.parametrize("first,second", [("ios", "desktop"), ("desktop", "ios")])
def test_live_pair_can_start_during_download(dispatch, monkeypatch, first, second):
    d = dispatch.router
    monkeypatch.setattr(c, "ready", lambda _: True)
    monkeypatch.setattr(d.guard, "dual_ok", lambda: True)
    (dispatch.out / "busy").unlink()
    assert d.available(second, [first])
    assert not d.available(first, [first])
    assert not d.available("archive", [first])
    assert not d.available(first, ["archive"])
    assert not d.available("archive", [first, second])
    monkeypatch.setattr(d.guard, "dual_ok", lambda: False)
    assert not d.available(second, [first])


@pytest.mark.parametrize(
    "winner",
    [
        "mini",
        "host",
        "stale",
        "superseded",
        "lost-grant",
        "unarmed",
        "no-capacity",
        "wrong-run",
    ],
)
def test_standby_exclusive_decision(dispatch, monkeypatch, winner):
    x = dispatch
    d = x.router
    x.job["steps"] = [
        dict(name="Wait for authenticated Mini result v3", status="completed")
    ]
    monkeypatch.setattr(c, "current", lambda *args: True)
    d.route(x.run, x.job)
    assert x.receipts == ["standby"]
    key = c.ticket(x.run, x.job)
    entry = d.waiting[key]
    parent = dict(x.job, steps=[dict(name="Resolve Mac standby", status="in_progress")])
    child = dict(
        id=75,
        path=".github/workflows/mini-standby.yml",
        head_branch="develop",
        actor=dict(id=c.OWNER),
        run_attempt=1,
        event="workflow_dispatch",
        display_title="Standby " + c.child_ticket(x.run, x.job),
        status="in_progress",
    )
    hosted = dict(name="hosted", status="queued")
    calls = {
        "actions/jobs/34": parent,
        "actions/runs/75": child,
        "actions/runs/75/attempts/1/jobs": dict(jobs=[hosted]),
    }
    monkeypatch.setattr(c, "api", calls.__getitem__)
    spawn = Mock(return_value=75)
    cancel = Mock()
    notify = Mock()
    monkeypatch.setattr(c, "dispatch_host", spawn)
    monkeypatch.setattr(c, "withdraw", cancel)
    monkeypatch.setattr(c, "notify", notify)
    if winner == "unarmed":
        parent["steps"] = []
        d.compete(key, entry)
        d.slots["ios"].active = None
        monkeypatch.setattr(c, "ready", lambda _: True)
        d.compete(key, entry)
        notify.assert_called_once_with(x.run, x.job, "offer")
        d.compete(key, entry)
        d.pool.submit.assert_not_called()
        parent["steps"] = [dict(name="Resolve Mac standby", status="in_progress")]
        monkeypatch.setattr(c, "ready", lambda _: False)
        for _ in range(3):
            x.now += 95
            d.compete(key, entry)
            d.pool.submit.assert_not_called()
        assert notify.call_count == 4
        notify.assert_called_with(x.run, x.job, "offer")
        monkeypatch.setattr(c, "ready", lambda _: True)
        d.compete(key, entry)
        d.pool.submit.assert_called_once()
        return
    d.compete(key, entry)
    spawn.assert_called_once()
    d.compete(key, entry)
    assert key in d.waiting
    d.pool.submit.assert_not_called()
    d.slots["ios"].active = None
    monkeypatch.setattr(c, "ready", lambda _: True)
    if winner in ("host", "lost-grant"):
        hosted["status"] = "in_progress"
    if winner == "wrong-run":
        child["display_title"] = "unrelated"
    if winner == "no-capacity":
        child["status"] = "completed"
    if winner == "superseded":
        parent["status"] = "completed"
    if winner == "stale":
        monkeypatch.setattr(c, "current", lambda *args: False)
    if winner == "lost-grant":
        notify.side_effect = OSError()
        with pytest.raises(OSError):
            d.compete(key, entry)
    else:
        d.compete(key, entry)
    assert key not in d.waiting
    assert d.pool.submit.call_count == int(winner == "mini")
    assert cancel.call_count == int(winner in ("mini", "stale", "superseded"))
    if winner in ("host", "lost-grant"):
        notify.assert_called_once_with(x.run, x.job, "host:75")
    elif winner == "wrong-run":
        notify.assert_called_once_with(x.run, x.job, "fail")
    elif winner == "no-capacity":
        notify.assert_called_once_with(x.run, x.job, "cloud:unavailable")
    else:
        notify.assert_not_called()


@pytest.mark.parametrize("errors,verdict", [(1, "pass"), (3, "cloud"), (3, "fail")])
def test_recheck_timeout_keeps_worker_verdict(dispatch, monkeypatch, errors, verdict):
    x = dispatch
    nonce = x.router.slots["ios"].nonce
    x.job["steps"][0]["name"] = "Wait for authenticated Mini result v3"
    (x.out / "ready").write_text(str(int(x.now)))
    api = c.api
    remaining = errors

    def flaky(path, **kw):
        nonlocal remaining
        if path.startswith("pulls/") and remaining:
            remaining -= 1
            raise c.subprocess.TimeoutExpired("gh", 10)
        return api(path, **kw)

    def tick(seconds):
        x.now += seconds
        assert (c.ROOT / "request.json").exists()
        if not remaining:
            assert (c.ROOT / ("stop-" + nonce)).exists() == (errors == 3)
            (x.out / nonce).write_text(verdict)
            (x.out / (nonce + ".reason")).write_text("policy")

    monkeypatch.setattr(c, "api", flaky)
    monkeypatch.setattr(c.time, "sleep", tick)
    c.execute(x.run, x.job, nonce, 220, x.router.guard)
    assert x.receipts == ["claimed", "cloud:policy" if verdict == "cloud" else verdict]
    assert not x.router.guard.live
    assert not (c.ROOT / "request.json").exists()


def test_two_desktops_have_separate_workers_and_one_github_lane(dispatch, monkeypatch):
    x = dispatch
    d = x.router
    d.guard.roots["desktop2"] = c.ROOT / "desktop2"
    d.slots["desktop2"] = c.Slot()
    for key in ("desktop", "desktop2"):
        out = d.guard.roots[key] / "out"
        out.mkdir(parents=True)
        (out / "ready").write_text(str(int(x.now)))
    monkeypatch.setattr(d.guard, "dual_ok", lambda: True)
    assert d.available("desktop", []) == "desktop"
    assert d.available("desktop", ["desktop2"]) == "desktop"
    lane = d.available("desktop", ["desktop"])
    assert lane == "desktop2"
    assert not d.available("desktop", ["desktop", "desktop2"])
    assert not d.available("ios", ["desktop", "desktop2"])
    assert not d.available("archive", ["desktop2"])
    d.release_request = ("pending",)
    assert not d.available("desktop", ["desktop"])
    d.release_request = None
    job = dict(x.job, name=x.job["name"].replace("iOS", "desktop"))
    d.start(x.run, job, 35, lane)
    assert not d.slots["desktop"].active
    nonce = d.slots[lane].nonce
    assert c.ticket(x.run, job).endswith("/desktop")
    first = d.guard.roots["desktop"]
    second = d.guard.roots[lane]
    (first / "request.json").write_text("first")
    (first / "out" / nonce).write_text("pass")

    def finish(_):
        assert (second / "request.json").exists()
        assert (second / ("lease-" + nonce)).is_file()
        (second / "out" / nonce).write_text("fail")

    monkeypatch.setattr(c.time, "sleep", finish)
    monkeypatch.setattr(c, "current", lambda *a: True)
    fn, *args = d.pool.submit.call_args.args
    fn(*args)
    assert x.receipts == ["claimed", "fail"]
    assert not (second / "request.json").exists()
    assert (first / "request.json").read_text() == "first"
    assert (first / "out" / nonce).read_text() == "pass"


@pytest.mark.parametrize(
    "window, verdict, retry",
    [(35, "cloud", True), (70, "cloud", False), (35, "fail", False)],
)
def test_late_v3_steps_requeue_only_first_resource_stop(
    monkeypatch, tmp_path, fixture, window, verdict, retry
):
    run, pr, job = fixture
    job.update(started_at="now", steps=[], name=job["name"].replace("iOS", "desktop"))
    actual = dict(job, steps=[dict(name="Wait for authenticated Mini result v3")])
    monkeypatch.setattr(c, "api", Mock(side_effect=[run, actual, pr]))
    monkeypatch.setattr(c, "ROOT", tmp_path)
    monkeypatch.setattr(c, "age", lambda _: 10)
    monkeypatch.setattr(c, "ready", lambda _: True)
    monkeypatch.setattr(c.time, "sleep", lambda _: None)
    monkeypatch.setattr(
        c,
        "read_signal",
        lambda name, root: "policy" if name.endswith(".reason") else verdict,
    )
    sent = []
    monkeypatch.setattr(c, "notify", lambda run, job, msg: sent.append(msg))
    guard = c.admission.Guard(dict(ios=tmp_path, desktop=tmp_path))
    result = c.execute(run, job, "c" * 32, window, guard)
    if retry:
        assert result == (run, job) and sent == ["claimed"]
    else:
        assert result is None and sent == [
            "claimed",
            "fail" if verdict == "fail" else "cloud:policy",
        ]


def test_develop_trust_and_fallback(dispatch):
    x = dispatch
    run = dict(x.run, event="push", head_branch="develop", pull_requests=[])
    job = dict(
        x.job,
        name="Mini iOS #develop " + "a" * 40 + " true",
        steps=[dict(name="Wait for authenticated Mini result v3")],
    )
    assert not c.trusted(run)
    (c.ROOT / "develop-enabled").touch()
    assert c.matches(run, None, job)
    assert not c.supports_standby(job)
    assert not c.trusted(dict(run, head_branch="main"))
    assert not c.trusted(dict(run, event="workflow_dispatch"))
    assert not c.trusted(dict(run, actor={"id": 2}))
    assert not c.matches(
        run, None, dict(job, name=job["name"].replace("a" * 40, "b" * 40))
    )
    assert not c.matches(run, None, dict(job, run_attempt=3))
    assert not c.matches(run, None, dict(job, name=x.job["name"]))


def test_develop_only_uses_spare_capacity(dispatch):
    x = dispatch
    d = x.router
    (c.ROOT / "develop-enabled").touch()
    run = dict(x.run, id=25, event="push", head_branch="develop", pull_requests=[])
    job = dict(x.job, id=35, run_id=25, name="Mini iOS #develop " + "a" * 40 + " true")
    x.jobs[25] = job
    x.runs.insert(0, run)
    assert [r["id"] for r, j in c.candidates(set(), set())] == [24, 25]
    d.slots["ios"].active = None
    (x.out / "ready").write_text(str(int(x.now)))
    d.release_request = ("pending",)
    d.route(run, job)
    d.release_request = None
    d.waiting["pr"] = object()
    d.route(run, job)
    d.waiting.clear()
    d.slots["archive"].pending = (x.run, x.job)
    d.route(run, job)
    d.slots["archive"].pending = ()
    d.pool.submit.assert_not_called()
    d.route(run, job)
    d.pool.submit.assert_called_once()
    assert d.pool.submit.call_args.args[1:3] == (run, job)


def test_completed_dispatch_can_only_continue_the_verified_lease(fixture):
    run, pr, job = fixture
    sha = pr["merge_commit_sha"]
    job.update(
        status="completed",
        conclusion="success",
        steps=[
            dict(name=n, conclusion="success")
            for n in (
                "Wait for authenticated Mini result v3",
                "Acknowledge asynchronous Mini dispatch",
            )
        ],
    )
    assert not c.matches(run, pr, job)
    assert c.matches(run, pr, job, sha)
    assert not c.matches(run, pr, job, "c" * 40)
    run["status"] = "completed"
    assert not c.matches(run, pr, job, sha)
    run["status"] = "in_progress"
    job["steps"][-1]["conclusion"] = "skipped"
    assert not c.matches(run, pr, job, sha)


@pytest.mark.parametrize(
    "case", ["clean", "workflow", "rename", "short", "repeat", "head", "base", "count"]
)
def test_complete_pr_file_list(fixture, monkeypatch, case):
    run, pr, _ = fixture
    pr["base"]["sha"] = "d" * 40
    pr["changed_files"] = 120
    files = [dict(filename=f"app/{i}.ts") for i in range(120)]
    files[-1]["filename"] = ".github/pull_request_template.md"
    if case == "workflow":
        files[-1]["filename"] = ".github/workflows/ci.yml"
    if case == "rename":
        files[-1]["previous_filename"] = ".github/actions/test/action.yml"
    if case == "short":
        files.pop()
    if case == "repeat":
        files[-1] = files[0]
    pages = []

    def api(path):
        if path == "pulls/9":
            if pages and case in ("head", "base"):
                return {**pr, case: dict(sha="e" * 40)}
            if pages and case == "count":
                return {**pr, "changed_files": 121}
            return pr
        pages.append(path)
        return files[:100] if len(pages) == 1 else files[100:]

    monkeypatch.setattr(c, "api", api)
    assert c.safe_files(run) == (case == "clean")
    assert pages == [f"pulls/9/files?per_page=100&page={n}" for n in (1, 2)]


@pytest.mark.parametrize(
    "path",
    [
        ".github/workflows/test.md",
        ".github/scripts/a.sh",
        ".github/ISSUE_TEMPLATE/test.py",
        "scripts/ci_mac.py",
        "scripts/mini_ios/ci_paths.py",
        "src/IM/ios/scripts/ci-test.sh",
    ],
)
def test_mini_control_paths_stay_protected(path):
    assert c.ci_paths.protected(path)
