"""Combine machine memory peaks with local CPU and swap counters."""

from collections import deque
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


def snapshot(root, samples, physical):
    """Require isolated memory peaks and a full minute of CPU samples."""
    peaks = json.loads((root / "peaks.json").read_text())
    now, idle, swap = samples[-1]
    if len(samples) != 13 or not 60 <= now - samples[0][0] <= 70:
        raise ValueError("need a continuous minute of CPU samples")
    return dict(
        captured_at=now,
        window_end=now,
        idle=idle,
        idle_60s=sum(row[1] for row in list(samples)[1:]) / 12,
        swap_growth_bytes=swap - samples[0][2],
        physical_bytes=physical,
        **{
            key: peaks[key]
            for key in ("non_ci_peak_bytes", "ios_peak_bytes", "desktop_peak_bytes")
        },
    )


def main():
    """Run outside the build sandbox, under the trusted controller account."""
    root = Path(__file__).resolve().parent
    target = root / "budget.json"
    target.unlink(missing_ok=True)
    physical = int(
        subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"], timeout=3)
    )
    samples = deque(maxlen=13)
    while True:
        cpu = subprocess.check_output(
            ["/usr/sbin/iostat", "-c", "2", "-w", "5", "-n", "0"], timeout=8, text=True
        )
        idle = int(cpu.strip().splitlines()[-1].split()[2])
        if not 0 <= idle <= 100:
            raise ValueError("invalid CPU idle")
        swap = swap_bytes(
            subprocess.check_output(["/usr/bin/vm_stat"], text=True, timeout=3)
        )
        samples.append((int(time.time()), idle, swap))
        try:
            data = snapshot(root, samples, physical)
        except (OSError, ValueError, KeyError, TypeError, OverflowError):
            target.unlink(missing_ok=True)
            continue
        temp = target.with_suffix(".tmp")
        temp.write_text(json.dumps(data, allow_nan=False))
        temp.replace(target)


if __name__ == "__main__":
    main()
