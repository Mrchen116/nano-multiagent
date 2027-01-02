import json
import signal
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest

pytest.importorskip("fcntl")

from scripts.mini_ios import worker


@pytest.fixture(autouse=True)
def healthy_lease(monkeypatch):
    monkeypatch.setattr(worker, "leased", lambda job: True)


def gone(pid, sig):
    if sig == 0:
        raise ProcessLookupError


def interrupted(proc):
    def wait(timeout):
        proc.returncode = -signal.SIGTERM

    proc.wait.side_effect = wait


def test_only_pinned_job_and_plain_result(tmp_path, monkeypatch):
    path = tmp_path / "request.json"
    monkeypatch.setattr(worker, "REQUEST", path)
    monkeypatch.setattr(worker, "OUT", tmp_path)
    job = dict(nonce="b" * 32, sha="a" * 40, journey=True)
    assert worker.request() is None
    path.write_text(json.dumps(job))
    assert worker.request() == job
    worker.publish(job["nonce"], "pass")
    assert (tmp_path / job["nonce"]).read_text() == "pass"
    for field, value in [("nonce", "../ready"), ("sha", "HEAD"), ("journey", "false")]:
        path.write_text(json.dumps({**job, field: value}))
        assert worker.request() is None


@pytest.mark.parametrize(
    "disk,load,pressure,idle,active",
    [
        (40, 3, 1, True, True),
        (32, 3, 1, True, True),
        (25, 3, 1, True, True),
        (20, 3, 1, True, True),
        (19.99, 3, 1, False, True),
        (15, 3, 1, False, True),
        (14.99, 3, 1, False, False),
        (40, 8, 1, True, True),
        (40, 30, 1, True, True),
        (40, 3, 2, False, False),
    ],
)
def test_disk_pressure_guards_ignore_load_average(
    monkeypatch, disk, load, pressure, idle, active
):
    monkeypatch.setattr(
        worker.shutil, "disk_usage", lambda _: SimpleNamespace(free=disk * 2**30)
    )
    monkeypatch.setattr(worker.os, "getloadavg", lambda: (load, 0, 0))
    monkeypatch.setattr(
        worker.subprocess, "check_output", lambda *a, **kw: str(pressure).encode()
    )
    assert worker.healthy() is idle
    assert worker.healthy(active=True) is active


@pytest.mark.parametrize(
    "code,result",
    [(0, "pass"), (1, "fail"), (75, "cloud"), (-9, "fail"), (None, "cloud")],
)
def test_monitor_stops_group_and_preserves_result(tmp_path, monkeypatch, code, result):
    monkeypatch.setattr(worker, "OUT", tmp_path)
    kill = Mock(side_effect=gone)
    monkeypatch.setattr(worker.os, "killpg", kill)
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    monkeypatch.setattr(worker, "request", lambda: None)
    proc = Mock(pid=123, returncode=code)
    proc.poll.return_value = code
    if code is None:
        interrupted(proc)
    assert worker.monitor(proc, {"nonce": "a" * 32}) == result
    assert kill.call_args_list == [
        call(123, signal.SIGTERM),
        call(123, signal.SIGKILL),
        call(123, 0),
    ]
    proc.wait.assert_called_once()


@pytest.mark.parametrize(
    "samples,expected", [([True] * 5, "pass"), ([True] * 4 + [False, True], "pass")]
)
def test_sustained_cpu_pressure(monkeypatch, samples, expected):
    monkeypatch.setattr(worker, "publish", Mock())
    monkeypatch.setattr(worker, "request", lambda: {})
    monkeypatch.setattr(worker, "pressure_reason", lambda active: "")
    monkeypatch.setattr(worker, "cpu_busy", lambda: samples.pop(0))
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    monkeypatch.setattr(worker.os, "killpg", Mock(side_effect=gone))
    proc = Mock(pid=123, returncode=0)
    proc.poll.side_effect = lambda: None if samples or expected == "cloud" else 0
    assert worker.monitor(proc, {}) == expected


def test_services_restart_without_privileged_worker():
    import plistlib

    for role in ("worker", "dispatch"):
        service = plistlib.loads(
            (worker.ROOT / f"io.nano.ios-{role}.plist").read_bytes()
        )
        assert service["KeepAlive"] is True
        assert service["ThrottleInterval"] >= 10
        if role == "worker":
            assert service["UserName"] == "nanoci"
            assert service["Nice"] == 12
        else:
            assert "UserName" not in service


@pytest.mark.parametrize("finished,expected", [(None, "cloud"), (1, "fail")])
def test_sample_error_does_not_hide_completed_failure(monkeypatch, finished, expected):
    monkeypatch.setattr(worker, "request", lambda: {})
    monkeypatch.setattr(worker, "pressure_reason", lambda active: "")
    monkeypatch.setattr(worker, "cpu_busy", Mock(side_effect=OSError()))
    monkeypatch.setattr(worker, "publish", Mock())
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    monkeypatch.setattr(worker.os, "killpg", Mock(side_effect=gone))
    proc = Mock(pid=123, returncode=finished)
    proc.poll.side_effect = [None, finished, finished]
    if finished is None:
        interrupted(proc)
    assert worker.monitor(proc, {}) == expected


def test_missing_cpu_sample(monkeypatch):
    monkeypatch.setattr(worker.subprocess, "check_output", lambda *a, **kw: b"")
    with pytest.raises(ValueError, match="missing CPU sample"):
        worker.cpu_busy()


def test_guard_survives_denied_group_signal(monkeypatch):
    monkeypatch.setattr(worker, "request", lambda: None)
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    monkeypatch.setattr(worker.os, "killpg", Mock(side_effect=PermissionError))
    proc = Mock(pid=123)
    proc.poll.side_effect = [None, None, None]
    interrupted(proc)
    assert worker.monitor(proc, {}) == "fail"
    proc.kill.assert_called_once()
    proc.wait.assert_called_once_with(timeout=10)


def test_cpu_saturation_does_not_stop_ci(tmp_path, monkeypatch):
    monkeypatch.setattr(worker, "BASE", tmp_path)
    monkeypatch.setattr(worker, "request", lambda: {})
    monkeypatch.setattr(worker, "pressure_reason", lambda active: "")
    monkeypatch.setattr(worker, "cpu_busy", lambda: True)
    monkeypatch.setattr(worker, "publish", Mock())
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    monkeypatch.setattr(worker.time, "monotonic", Mock(side_effect=range(1, 200)))
    monkeypatch.setattr(worker.os, "killpg", Mock(side_effect=gone))
    proc = Mock(pid=123)
    proc.poll.side_effect = [None] * 130 + [0, 0, 0]
    proc.returncode = 0
    assert worker.monitor(proc, {}) == "pass"
    assert not worker.publish.called


def test_policy_stop_is_bound_to_nonce(tmp_path, monkeypatch):
    job = {"nonce": "a" * 32}
    monkeypatch.setattr(worker, "ROOT", tmp_path)
    monkeypatch.setattr(worker, "request", lambda: job)
    monkeypatch.setattr(worker, "pressure_reason", lambda active: "")
    monkeypatch.setattr(worker, "publish", Mock())
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    monkeypatch.setattr(worker.os, "killpg", Mock(side_effect=gone))
    proc = Mock(pid=123)
    proc.poll.return_value = None
    interrupted(proc)
    (tmp_path / ("stop-" + job["nonce"])).touch()
    assert worker.monitor(proc, job) == "cloud"
    worker.publish.assert_has_calls(
        [call("guard", "policy"), call(job["nonce"] + ".reason", "policy")]
    )


@pytest.mark.parametrize(
    "sample,expected", [(b"10", True), (b"9", False), (b"101", False), (b"", False)]
)
def test_admission_uses_recent_interval_only(monkeypatch, sample, expected):
    def output(args, timeout):
        assert args[1:] == ["-c", "2", "-w", "10", "-n", "0"]
        assert timeout > 10
        return (
            b"      cpu load average\n us sy id 1m 5m 15m\n  1  1 98 2 3 4\n 40 35 "
            + sample
            + b" 72.34 48.45 12.36\n"
        )

    monkeypatch.setattr(worker.subprocess, "check_output", output)
    assert worker.idle_enough() is expected


@pytest.mark.parametrize(
    "output", [b"", b"cpu\n us sy id\n0 0 99\n", b"cpu\n us sy id\n0 0 99\ninvalid\n"]
)
def test_missing_idle_interval_declines(monkeypatch, output):
    monkeypatch.setattr(worker.subprocess, "check_output", lambda *a, **kw: output)
    assert not worker.idle_enough()


@pytest.mark.parametrize(
    "phase,code,expected",
    [
        ("download", 75, "cloud"),
        ("sync", 1, "fail"),
        ("install", 75, "cloud"),
        ("regular", 1, "fail"),
    ],
)
def test_execution_phase_is_diagnostic(tmp_path, monkeypatch, phase, code, expected):
    job = {"nonce": "a" * 32}
    monkeypatch.setattr(worker, "BASE", tmp_path)
    monkeypatch.setattr(worker, "OUT", tmp_path)
    monkeypatch.setattr(worker, "request", lambda: job)
    monkeypatch.setattr(worker, "pressure_reason", lambda active: "")
    monkeypatch.setattr(worker, "cpu_busy", lambda: False)
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    monkeypatch.setattr(worker.os, "killpg", Mock(side_effect=gone))
    work = tmp_path / "work"
    work.mkdir()
    for marker in ("download", "sync", "install", "regular"):
        (work / ("session.env." + marker)).touch()
        if marker == phase:
            break
    proc = Mock(pid=123, returncode=code)
    proc.poll.side_effect = [None, code, code]
    assert worker.monitor(proc, job) == expected
    assert (tmp_path / "busy").exists() == (phase != "download")
    reason = tmp_path / (job["nonce"] + ".reason")
    if expected == "cloud":
        assert reason.read_text() == phase
    else:
        assert not reason.exists()
