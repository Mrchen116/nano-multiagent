from collections import deque
import json

import pytest


def test_budget_requires_live_source_and_full_cpu_window(tmp_path):
    from scripts.mini_ios import budget

    usage = deque([(i * 5, 80, 0) for i in range(12)])
    report = tmp_path / "production.json"
    report.write_text(
        json.dumps(
            dict(
                captured_at=60,
                window_end=60,
                gateway_online=True,
                maintenance=False,
                backlog_growth=False,
                p95_ms=11,
                baseline_p95_ms=10,
            )
        )
    )
    (tmp_path / "peaks.json").write_text(
        json.dumps(dict(non_ci_peak_bytes=10, ios_peak_bytes=20, desktop_peak_bytes=30))
    )
    with pytest.raises(ValueError):
        budget.snapshot(tmp_path, usage, 100)
    usage.append((60, 50, 8192))
    snap = budget.snapshot(tmp_path, usage, 100)
    assert snap["idle_60s"] == 77.5
    assert snap["idle"] == 50
    assert snap["latency_ratio"] == 1.1
    assert snap["swap_growth_bytes"] == 8192
    usage.append((80, 50, 8192))
    with pytest.raises(ValueError):
        budget.snapshot(tmp_path, usage, 100)
    with pytest.raises(FileNotFoundError):
        budget.snapshot(tmp_path / "missing", usage, 100)


def test_swapout_counter():
    from scripts.mini_ios.budget import swap_bytes

    assert (
        swap_bytes(
            "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nSwapouts: 120.\n"
        )
        == 1966080
    )
    with pytest.raises(ValueError):
        swap_bytes("Swapouts: 120.")
