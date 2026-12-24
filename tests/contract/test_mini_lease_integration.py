"""Exercise the controller/worker filesystem contract with local process groups."""

from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
import subprocess
import time

import pytest

from scripts.mini_ios import admission, budget, controller, worker


@pytest.mark.parametrize("failure", ["lost-monitor", "production"])
def test_overlapping_worker_shutdown(tmp_path, monkeypatch, failure):
    now = int(time.time())
    roots = {task: tmp_path / task for task in ("ios", "desktop")}
    root = roots["ios"]
    for folder in roots.values():
        folder.mkdir()
        (folder / "out").mkdir()
        (folder / "volume-uuid").write_text("fixture")
    (root / "dual-enabled").touch()
    (root / "production.json").write_text(
        json.dumps(
            dict(
                captured_at=now,
                window_end=now,
                p95_ms=10,
                baseline_p95_ms=10,
                gateway_online=True,
                maintenance=False,
                backlog_growth=False,
            )
        )
    )
    (root / "peaks.json").write_text(
        json.dumps(dict(non_ci_peak_bytes=10, ios_peak_bytes=20, desktop_peak_bytes=30))
    )
    sample = budget.snapshot(
        root, [(now - i * 5, 80, 0) for i in reversed(range(13))], 24 * 2**30
    )
    (root / "budget.json").write_text(json.dumps(sample))
    monkeypatch.setattr(admission, "resources", lambda: (45, 120, True))
    guard = admission.Guard(roots, lambda: True)
    processes = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = []
        try:
            for task, folder in roots.items():
                spec = importlib.util.spec_from_file_location(task, worker.__file__)
                w = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(w)
                w.ROOT = folder
                w.OUT = folder / "out"
                w.REQUEST = folder / "request.json"
                w.BASE = folder
                w.cpu_busy = lambda: False
                w.pressure_reason = lambda active: ""
                nonce = ("a" if task == "ios" else "b") * 32
                assert guard.begin(task, nonce)
                w.REQUEST.write_text(
                    json.dumps(dict(nonce=nonce, sha="c" * 40, journey=False))
                )
                job = w.request()
                assert w.leased(job)
                proc = subprocess.Popen(["/bin/sleep", "40"], start_new_session=True)
                processes.append(proc)
                futures.append(pool.submit(w.monitor, proc, job))
            assert all(p.poll() is None for p in processes)
            if failure == "production":
                guard.services_ok = lambda: False
                guard.tick()
                expected = "cloud"
            else:
                # Leave requests in place, with no controller renewing the leases.
                for task, nonce in guard.live.items():
                    (roots[task] / ("lease-" + nonce)).write_text(str(now - 16))
                expected = "fail"
            assert [f.result(timeout=10) for f in futures] == [expected] * 2
            for task, nonce in guard.live.items():
                if failure == "production":
                    assert (
                        controller.read_signal(nonce + ".reason", roots[task])
                        == "production"
                    )
            assert all(worker.group_gone(p.pid) for p in processes)
        finally:
            for p in processes:
                if p.poll() is None:
                    p.kill()
                p.wait()


def test_worker_crash_reaps_build_group(tmp_path):
    import sys
    import os
    import signal

    # A live sleep outlives its parent without the independent pipe watcher.
    code = """
from scripts.mini_ios import worker
import os,signal,subprocess
p=subprocess.Popen(["/bin/sleep","30"], start_new_session=True)
print(p.pid,flush=True)
with worker.reap_on_crash(p.pid):
    os.kill(os.getpid(),signal.SIGKILL)
"""
    with subprocess.Popen(
        [sys.executable, "-c", code], stdout=subprocess.PIPE, text=True
    ) as parent:
        pid = int(parent.stdout.readline())
        try:
            assert parent.wait(timeout=5) == -signal.SIGKILL
            for _ in range(60):
                if worker.group_gone(pid):
                    break
                time.sleep(0.1)
            assert worker.group_gone(pid)
        finally:
            if not worker.group_gone(pid):
                os.killpg(pid, signal.SIGKILL)


def test_device_cleanup_without_volume(tmp_path, monkeypatch):
    import sys

    monkeypatch.setattr(worker, "STATE", tmp_path)
    monkeypatch.setattr(worker, "BASE", tmp_path / "missing")
    monkeypatch.setattr(worker, "TASK", "ios")
    ids = ["A" * 8 + "-0123-0123-0123-" + c * 12 for c in "123"]
    devices = [
        dict(name=name, udid=id_)
        for name, id_ in zip(("NanoIM CI", "NanoIM CI", "NanoIM blank 26.4"), ids)
    ]
    monkeypatch.setattr(
        subprocess,
        "check_output",
        lambda *a, **k: json.dumps({"devices": {"iOS": devices}}),
    )
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: None)
    with pytest.raises(RuntimeError):
        worker.clean_devices()

    def delete(cmd, **kw):
        assert cmd[:3] == ["xcrun", "simctl", "delete"]
        devices[:] = [d for d in devices if d["udid"] != cmd[-1]]

    monkeypatch.setattr(subprocess, "run", delete)
    worker.clean_devices()
    worker.clean_devices()
    assert [d["udid"] for d in devices] == ids[2:]
