import json
import time

import pytest

from scripts.mini_ios import admission as a


def test_desktop_prediction():
    data = dict(ios_seconds=300, desktop_seconds=240, cloud_wait_seconds=200)
    assert a.desktop_window(120, data, "ios") == 180
    assert a.desktop_window(120, data) == 135
    assert a.desktop_window(10, data) == 60
    assert a.desktop_window(120, dict(data, cloud_wait_seconds=120)) == 60
    assert (
        a.desktop_window(40, dict(data, cloud_wait_seconds=230, max_seconds=220)) == 215
    )
    assert a.desktop_window(120, {}) == 60


@pytest.fixture
def machine(tmp_path, monkeypatch):
    roots = {"ios": tmp_path, "desktop": tmp_path / "desktop"}
    roots["desktop"].mkdir()
    (tmp_path / "dual-enabled").touch()
    for root in roots.values():
        (root / "volume-uuid").write_text("A11D3D21-F8F1-46DB-92AB-72F00005D225")
    now = [1200]
    monkeypatch.setattr(time, "time", lambda: now[0])
    monkeypatch.setattr(a, "resources", lambda: (41, 101, True))
    guard = a.Guard(roots, lambda: True)

    def sample(seconds=0, **kw):
        now[0] += seconds
        budget = dict(
            captured_at=now[0],
            window_end=now[0] // 60 * 60,
            idle=30,
            idle_60s=55,
            swap_growth_bytes=0,
            non_ci_peak_bytes=8 * a.GIB,
            ios_peak_bytes=2 * a.GIB,
            desktop_peak_bytes=4 * a.GIB,
            physical_bytes=16 * a.GIB,
            gateway_online=True,
            maintenance=False,
            backlog_growth=False,
            latency_ratio=1.10,
        )
        budget.update(kw)
        (tmp_path / "budget.json").write_text(json.dumps(budget))

    return guard, sample


@pytest.mark.parametrize(
    "delta",
    [
        dict(captured_at=1184),
        dict(captured_at=1201),
        dict(window_end=1100),
        dict(gateway_online=False),
        dict(gateway_online="true"),
        dict(maintenance=True),
        dict(swap_growth_bytes=1),
        dict(idle_60s=54),
        dict(non_ci_peak_bytes=8 * a.GIB + 1),
        dict(latency_ratio=1.11),
        dict(backlog_growth=True),
        dict(latency_ratio=float("nan")),
    ],
)
def test_budget_required(machine, delta):
    g, sample = machine
    assert not g.dual_ok()
    sample(**delta)
    assert not g.dual_ok()
    sample()
    assert g.dual_ok()


@pytest.mark.parametrize("first,second", [("ios", "desktop"), ("desktop", "ios")])
def test_shed_newest_and_recover(machine, first, second):
    g, sample = machine
    sample()
    assert g.begin(first, "1")
    assert g.begin(second, "2")
    for _ in range(3):
        sample(5, idle=14)
        g.tick()
        assert not (g.roots[second] / "stop-2").exists()
    sample(5, idle=14)
    g.tick()
    assert (g.roots[second] / "stop-2").exists()
    assert not (g.roots[first] / "stop-1").exists()
    g.end(second)
    sample(5)
    g.tick()
    assert (g.roots[first] / "lease-1").read_text() == "1225"
    assert not g.dual_ok()
    sample(600)
    assert g.dual_ok()


def test_distinct_windows_and_persistent_lock(machine):
    g, sample = machine
    sample()
    assert g.begin("ios", "1")
    assert g.begin("desktop", "2")
    for _ in range(12):
        sample(5, latency_ratio=1.2)
        g.tick()
        if time.time() < 1260:
            assert not (g.roots["desktop"] / "stop-2").exists()
    assert (g.roots["desktop"] / "stop-2").exists()
    g.end("desktop")
    sample(5, swap_growth_bytes=1)
    g.tick()
    assert (g.roots["ios"] / "stop-1").exists()
    g.end("ios")
    sample(600)
    assert g.begin("ios", "3") and g.begin("desktop", "4")
    sample(5, swap_growth_bytes=1)
    g.tick()
    sample(600)
    assert not a.Guard(g.roots, lambda: True).dual_ok()


@pytest.mark.parametrize(
    "failure", ["memory", "offline", "stale", "maintenance", "invalid"]
)
def test_emergency_stops_all_without_renewal(machine, monkeypatch, failure):
    g, sample = machine
    sample()
    assert g.begin("ios", "1") and g.begin("desktop", "2")
    sample(5, maintenance=failure == "maintenance", gateway_online=failure != "offline")
    if failure == "memory":
        monkeypatch.setattr(a, "resources", lambda: (41, 101, False))
    if failure == "stale":
        sample(captured_at=1100)
    if failure == "invalid":
        (g.roots["ios"] / "budget.json").write_text("{")
    g.tick()
    for task, nonce in [("ios", "1"), ("desktop", "2")]:
        assert (g.roots[task] / ("stop-" + nonce)).exists()
        assert (g.roots[task] / ("lease-" + nonce)).read_text() == "1200"


def test_pair_requires_same_external_volume(machine):
    g, sample = machine
    sample()
    config = g.roots["desktop"] / "volume-uuid"
    config.write_text("another")
    assert not g.dual_ok()
    config.unlink()
    assert not g.dual_ok()


def test_expired_lease_never_resurrected(machine):
    g, sample = machine
    assert g.begin("ios", "1")
    sample(16)
    g.tick()
    assert (g.root / "stop-1").exists()
    assert (g.root / "lease-1").read_text() == "1200"


def test_independent_watchdog_renews_while_dispatch_blocked(tmp_path):
    import subprocess
    import sys

    # Run the actual daemon loop in an isolated process. No GitHub or worker.
    program = """
import sys, threading, time
from pathlib import Path
from scripts.mini_ios.admission import Guard
root=Path(sys.argv[1])
guard=Guard({"ios":root},lambda: True)
assert guard.begin("ios","1")
stamp=(root/"lease-1").read_text()
threading.Thread(target=guard.watch,daemon=True).start()
time.sleep(6)
assert int((root/"lease-1").read_text())>=int(stamp)+5
"""
    subprocess.run(
        [sys.executable, "-c", program, str(tmp_path)], timeout=12, check=True
    )


@pytest.mark.parametrize("internal,external", [(40, 101), (41, 100)])
def test_disk_margins_for_pair(machine, monkeypatch, internal, external):
    g, sample = machine
    sample()
    assert g.begin("ios", "1")
    assert g.begin("desktop", "2")
    monkeypatch.setattr(a, "resources", lambda: (internal, external, True))
    assert not g.dual_ok()
    g.tick()
    assert not (g.roots["desktop"] / "stop-2").exists()
    monkeypatch.setattr(
        a,
        "resources",
        lambda: (32 if internal == 40 else 41, 50 if external == 100 else 101, True),
    )
    g.tick()
    assert (g.roots["desktop"] / "stop-2").exists()
    assert not (g.root / "stop-1").exists()


@pytest.mark.parametrize("mode", ["file", "maintenance", "offline"])
def test_single_stops_and_declines_during_maintenance(machine, mode):
    g, sample = machine
    assert g.begin("ios", "1")
    if mode == "file":
        (g.root / "maintenance").touch()
    else:
        sample(5, maintenance=mode == "maintenance", gateway_online=mode != "offline")
    g.tick()
    assert (g.root / "stop-1").exists()
    g.end("ios")
    assert not g.begin("desktop", "2")
