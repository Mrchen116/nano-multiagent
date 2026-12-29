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
        dict(idle_60s=24),
        dict(idle=9),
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
def test_saturated_cpu_preserves_both_leases(machine, first, second):
    g, sample = machine
    sample(idle=10, idle_60s=25)
    assert g.begin(first, "1")
    assert g.begin(second, "2")
    for _ in range(30):
        sample(5, idle=0, idle_60s=0)
        g.tick()
        assert not g.stopped(first) and not g.stopped(second)
    assert (g.roots[first] / "lease-1").read_text() == "1350"
    assert (g.roots[second] / "lease-2").read_text() == "1350"
    assert not g.cooldown.exists()


def test_swap_sheds_only_second_then_reopens(machine):
    g, sample = machine
    sample()
    for _ in range(2):
        assert g.begin("ios", "1")
        assert g.begin("desktop", "2")
        for v in [4096, a.HEAVY_SWAP, a.HEAVY_SWAP, a.HEAVY_SWAP]:
            sample(5, swap_growth_bytes=v)
            g.tick()
            assert not g.stopped("desktop") and not g.stopped("ios")
        sample(5, swap_growth_bytes=a.HEAVY_SWAP + 4096)
        g.tick()
        assert g.stopped("desktop") and not g.stopped("ios")
        g.end("desktop")
        sample(5, swap_growth_bytes=4096)
        g.tick()
        assert not g.stopped("ios")
        g.end("ios")
        sample(5)
        assert not g.dual_ok()
        sample(19)
        assert not g.dual_ok()
        sample(1)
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


@pytest.mark.parametrize("internal,external", [(24.99, 101), (41, 100)])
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
        lambda: (
            14.99 if internal == 24.99 else 41,
            50 if external == 100 else 101,
            True,
        ),
    )
    g.tick()
    assert (g.roots["desktop"] / "stop-2").exists()
    assert (g.root / "stop-1").exists() == (internal == 24.99)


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
    for v in [4096, 8192, 16384, a.HEAVY_SWAP]:
        sample(5, swap_growth_bytes=v)
        g.tick()
    assert g.stopped("desktop2") and not g.stopped("desktop")
    g.end("desktop2")
    assert not g.begin("desktop2", "three")
    sample(61)
    assert g.begin("desktop2", "three")
    g.end("desktop")
    assert not g.begin("archive", "four")
    assert g.begin("ios", "four")


@pytest.mark.parametrize(
    "reason,free,external,pressure,swap",
    [
        ("internal_disk", 14.99, 101, True, 0),
        ("external_disk", 41, 50, True, 0),
        ("swap", 41, 101, True, a.HEAVY_SWAP),
        ("memory_pressure", 41, 101, False, 0),
    ],
)
def test_dual_trace_identifies_decision_and_jobs(
    machine, monkeypatch, reason, free, external, pressure, swap
):
    g, sample = machine
    sample()
    assert g.begin("ios", "private1", job={"pr": "#995", "ticket": "123/1/ios"})
    assert g.begin("desktop", "private2", job={"sha": "a" * 40})
    for _ in range(3):
        sample(5, idle=10, swap_growth_bytes=1 if swap else 0)
        g.tick()
    monkeypatch.setattr(a, "resources", lambda: (free, external, pressure))
    sample(5, idle=10, swap_growth_bytes=swap)
    g.tick()
    g.end("desktop")
    log = (g.root / "guard.jsonl").read_text()
    assert "private" not in log
    events = [json.loads(line) for line in log.splitlines()]
    assert [e["low_idle_seconds"] for e in events if e["event"] == "sample"] == [
        0,
        5,
        10,
    ]
    stops = [e for e in events if e["event"] == "stop"]
    assert [e["lane"] for e in stops] == (
        ["desktop"] if pressure and free >= 15 else ["ios", "desktop"]
    )
    last = stops[-1]
    assert last["jobs"]["ios"]["pr"] == "#995"
    assert last["jobs"]["desktop"]["sha"] == "a" * 40
    assert last["reason"] == reason
    assert last["internal_gib"] == free and last["external_gib"] == external
    assert last["swap_growth_bytes"] == swap and last["memory_normal"] == pressure
    if pressure:
        assert last["low_idle_seconds"] == 15


@pytest.mark.parametrize(
    "resources,lease", [((14.99, 101, True), "1200"), ((41, 50, True), "1205")]
)
def test_guard_rotation_and_write_failure_do_not_break_protection(
    machine, monkeypatch, resources, lease
):
    g, sample = machine
    sample()
    monkeypatch.setattr(a, "LOG_BYTES", 1)
    assert g.begin("ios", "1") and g.begin("desktop", "2")
    assert (g.root / "guard.jsonl.1").exists()
    path = g.root / "guard.jsonl"
    path.unlink()
    path.mkdir()
    monkeypatch.setattr(a, "resources", lambda: resources)
    sample(5)
    g.tick()
    assert g.stopped("desktop")
    assert g.stopped("ios") == (resources[0] < 15)
    assert (g.root / "lease-1").read_text() == lease


def test_disk_pair_survives_simulator_dip(machine, monkeypatch):
    g, sample = machine
    sample()
    assert g.begin("ios", "1")
    monkeypatch.setattr(a, "resources", lambda: (25, 101, True))
    assert g.begin("desktop", "2")
    for free in (31.94, 25, 24.99, 20, 19.99, 15, 14.99):
        monkeypatch.setattr(a, "resources", lambda: (free, 101, True))
        sample(5)
        g.tick()
        assert g.stopped("desktop") == (free < 15)
        assert g.stopped("ios") == (free < 15)
