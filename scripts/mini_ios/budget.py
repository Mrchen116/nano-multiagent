"""Sample host CPU idle and swapouts over the last minute."""

from collections import deque
import ctypes
import json
from pathlib import Path
import re
import subprocess
import time


def swap_bytes(text):
    """Read cumulative swapouts, not previously allocated swap."""
    page = re.search(r"page size of (\d+) bytes", text)
    count = re.search(r"^Swapouts:\s+(\d+)\.", text, re.M)
    if not page or not count:
        raise ValueError("missing vm_stat counters")
    return int(page[1]) * int(count[1])


def snapshot(samples):
    """Publish a full minute of live host samples."""
    now, idle, swap = samples[-1]
    if len(samples) != 13 or not 60 <= now - samples[0][0] <= 70:
        raise ValueError("need a continuous minute of CPU samples")
    return dict(
        captured_at=now,
        window_end=now,
        idle=idle,
        idle_60s=sum(row[1] for row in list(samples)[1:]) / 12,
        swap_growth_bytes=swap - samples[0][2],
    )


def cpu_ticks(lib, host):
    """Read Mach CPU ticks directly so mounting a DMG cannot shorten iostat samples."""
    counters = (ctypes.c_uint32 * 4)()
    count = ctypes.c_uint32(4)
    # HOST_CPU_LOAD_INFO, CPU_STATE_USER/SYSTEM/IDLE/NICE.
    if lib.host_statistics(host, 3, counters, ctypes.byref(count)) or count.value != 4:
        raise OSError("CPU tick sample failed")
    return tuple(counters)


def idle_percent(before, after):
    delta = [(new - old) % 2**32 for old, new in zip(before, after)]
    if not sum(delta):
        raise ValueError("missing CPU ticks")
    return round(100 * delta[2] / sum(delta))


def main():
    """Run outside the build sandbox, under the trusted controller account."""
    root = Path(__file__).resolve().parent
    target = root / "budget.json"
    target.unlink(missing_ok=True)
    samples = deque(maxlen=13)
    lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    host = lib.mach_host_self()
    while True:
        before = cpu_ticks(lib, host)
        time.sleep(5)
        idle = idle_percent(before, cpu_ticks(lib, host))
        swap = swap_bytes(
            subprocess.check_output(["/usr/bin/vm_stat"], text=True, timeout=3)
        )
        samples.append((int(time.time()), idle, swap))
        try:
            data = snapshot(samples)
        except (OSError, ValueError, KeyError, TypeError, OverflowError):
            target.unlink(missing_ok=True)
            continue
        temp = target.with_suffix(".tmp")
        temp.write_text(json.dumps(data, allow_nan=False))
        temp.replace(target)


if __name__ == "__main__":
    main()
