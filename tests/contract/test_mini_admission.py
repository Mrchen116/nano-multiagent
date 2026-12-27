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
    guard = a.Guard(roots)

    def sample(seconds=0, **kw):
        now[0] += seconds
        budget = dict(
            captured_at=now[0],
            window_end=now[0] // 60 * 60,
            idle=30,
            idle_60s=55,
            swap_growth_bytes=0,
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
        dict(swap_growth_bytes=1),
        dict(idle_60s=54),
        dict(idle=24),
        dict(idle=float("nan")),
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


def test_swap_sheds_only_second_then_reopens(machine):
    g, sample = machine
    sample()
    for _ in range(2):
        assert g.begin("ios", "1")
        assert g.begin("desktop", "2")
        for _ in range(2):
            sample(5, swap_growth_bytes=4096)
            g.tick()
            assert g.stopped("desktop") and not g.stopped("ios")
        g.end("desktop")
        sample(5, swap_growth_bytes=4096)
        g.tick()
        assert not g.stopped("ios")
        g.end("ios")
        sample(5)
        assert not g.dual_ok()
        sample(60)
        assert g.dual_ok()


@pytest.mark.parametrize(
    "first,second",
    [
        ("ios", "archive"),
        ("desktop", "archive"),
        ("archive", "ios"),
        ("archive", "desktop"),
        ("ios", "ios"),
        ("desktop", "desktop"),
    ],
)
def test_only_mixed_light_pair_is_allowed(machine, first, second):
    g, sample = machine
    g.roots["archive"] = g.root / "archive"
    g.roots["archive"].mkdir()
    sample()
    assert g.begin(first, "1")
    assert not g.begin(second, "2")
    assert g.live == {first: "1"}


def test_live_machine_does_not_use_historical_peaks(machine, monkeypatch):
    g, sample = machine
    monkeypatch.setattr(a, "resources", lambda: (36, 447, True))
    sample(
        non_ci_peak_bytes=17 * a.GIB,
        ios_peak_bytes=8 * a.GIB,
        desktop_peak_bytes=3 * a.GIB,
        physical_bytes=24 * a.GIB,
    )
    assert g.dual_ok()
    assert g.begin("ios", "1") and g.begin("desktop", "2")
    assert not g.begin("archive", "3")


@pytest.mark.parametrize("failure", ["memory", "stale", "maintenance", "invalid"])
def test_emergency_stops_all_without_renewal(machine, monkeypatch, failure):
    g, sample = machine
    sample()
    assert g.begin("ios", "1") and g.begin("desktop", "2")
    sample(5)
    if failure == "maintenance":
        (g.root / "maintenance").touch()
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
guard=Guard({"ios":root})
assert guard.begin("ios","1")
stamp=(root/"lease-1").read_text()
threading.Thread(target=guard.watch,daemon=True).start()
time.sleep(6)
assert int((root/"lease-1").read_text())>=int(stamp)+5
"""
    subprocess.run(
        [sys.executable, "-c", program, str(tmp_path)], timeout=12, check=True
    )


@pytest.mark.parametrize("internal,external", [(34, 101), (41, 100)])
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
        lambda: (32 if internal == 34 else 41, 50 if external == 100 else 101, True),
    )
    g.tick()
    assert (g.roots["desktop"] / "stop-2").exists()
    assert not (g.root / "stop-1").exists()


def test_single_stops_and_declines_during_maintenance(machine):
    g, _ = machine
    assert g.begin("ios", "1")
    (g.root / "maintenance").touch()
    g.tick()
    assert (g.root / "stop-1").exists()
    g.end("ios")
    assert not g.begin("desktop", "2")


def test_old_service_state_cannot_block_or_interrupt_ci(machine, monkeypatch):
    g, sample = machine
    legacy = dict(
        captured_at=1200,
        gateway_online=False,
        maintenance=True,
        latency_ratio=100,
        backlog_growth=True,
    )
    (g.root / "production.json").write_text(json.dumps(legacy))
    original = a.read_json

    def read_resource(path):
        assert path.name == "budget.json"
        return original(path)

    monkeypatch.setattr(a, "read_json", read_resource)
    sample(**legacy)
    assert g.begin("ios", "1")
    g.tick()
    assert not g.stopped("ios")
    assert g.begin("desktop", "2")
    for i in range(14):
        sample(5, **dict(legacy, captured_at=1205 + 5 * i))
        g.tick()
    assert not g.stopped("ios") and not g.stopped("desktop")


def test_desktop_pair_sheds_only_newer_lease(machine):
    g, sample = machine
    second = g.root / "desktop2"
    second.mkdir()
    g.roots.update(desktop2=second, archive=g.root / "archive")
    sample()
    assert g.begin("desktop", "one")
    assert not g.begin("desktop2", "two")
    (second / "volume-uuid").write_bytes((g.root / "volume-uuid").read_bytes())
    assert g.begin("desktop2", "two")
    for lane in g.roots:
        assert not g.begin(lane, "three")
    sample(5, swap_growth_bytes=4096)
    g.tick()
    assert g.stopped("desktop2") and not g.stopped("desktop")
    g.end("desktop2")
    assert not g.begin("desktop2", "three")
    sample(61)
    assert g.begin("desktop2", "three")
    g.end("desktop")
    assert not g.begin("archive", "four")
    assert g.begin("ios", "four")
