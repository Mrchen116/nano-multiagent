from collections import deque

import pytest


def test_budget_requires_full_cpu_window():
    from scripts.mini_ios import budget

    usage = deque([(i * 5, 80, 0) for i in range(12)])
    with pytest.raises(ValueError):
        budget.snapshot(usage)
    usage.append((60, 50, 8192))
    snap = budget.snapshot(usage)
    assert snap["idle_60s"] == 77.5
    assert snap["idle"] == 50
    assert snap["captured_at"] == snap["window_end"] == 60
    assert snap["swap_growth_bytes"] == 8192
    usage.append((80, 50, 8192))
    with pytest.raises(ValueError):
        budget.snapshot(usage)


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
