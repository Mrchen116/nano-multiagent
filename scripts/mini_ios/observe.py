"""Measure memory footprints of isolated CI accounts and the rest of the host."""

import argparse
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import time

ROOT = Path(__file__).resolve().parent
TASKS = {"ios": "nanoci", "desktop": "nanodesktop", "archive": "nanoarchive"}


def memory(text, users):
    """Group macOS top MEM (physical footprint, not RSS) by isolated build UID."""
    totals = dict(non_ci=0, ios=0, desktop=0)
    lines = text.splitlines()
    header = next(i for i, line in enumerate(lines) if line.split() == ["UID", "MEM"])
    for line in lines[header + 1 :]:
        if not line.strip():
            continue
        uid, size = line.split()
        task = users.get(int(uid), "non_ci")
        if task != "archive":
            totals[task] += int(size[:-1]) * 1024 ** "BKMGT".index(size[-1])
    if not all(totals.values()):
        raise ValueError("missing worker footprint")
    return totals


def publish(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, allow_nan=False))
    tmp.replace(path)


def active(root):
    """Use trusted requests and leases, never the historical preflight log."""
    running = {}
    for task in TASKS:
        base = root.parent / ("nano-" + task + "-live")
        path = base / "request.json"
        if not base.is_dir():
            raise ValueError("missing task root")
        if path.exists():
            nonce = json.loads(path.read_bytes())["nonce"]
            if not re.fullmatch("[a-f0-9]{32}", nonce):
                raise ValueError("invalid request")
            running[task] = nonce
        elif any(base.glob("lease-*")):
            running[task] = None
    return running


def calibrate(root, running, users):
    """Stage single-job measurements. A maintainer reviews runs before promotion."""
    if len(running) > 1 or "archive" in running:
        return
    task = next(iter(running), "non_ci")
    if running:
        base = root.parent / ("nano-" + task + "-live")
        busy = base / "out/busy"
        # busy is suppressed under CPU pressure. Once the matching job has
        # reached sync, keep sampling it until its trusted lease ends.
        if not running[task] or not busy.exists():
            return
        fd = os.open(busy, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                return
            nonce, _ = os.read(fd, 64).decode("ascii").split()
        finally:
            os.close(fd)
        if nonce != running[task]:
            return
        lease = base / ("lease-" + nonce)
        if not lease.exists() or not 0 <= time.time() - float(lease.read_text()) <= 15:
            return
    text = subprocess.check_output(
        ["/usr/bin/top", "-l", "1", "-F", "-R", "-stats", "uid,mem"],
        text=True,
        timeout=3,
    )
    if active(root) != running:
        return
    amount = memory(text, users)[task]
    path = root / "observed-peaks.json"
    peaks = json.loads(path.read_bytes()) if path.exists() else {}
    key = task + "_peak_bytes"
    if amount > peaks.get(key, 0):
        peaks[key] = amount
        publish(path, peaks)
        print("observed", key, amount, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--calibrate", action="store_true")
    args = parser.parse_args()
    users = {pwd.getpwnam(user).pw_uid: task for task, user in TASKS.items()}
    if args.once:
        print(json.dumps(dict(running=list(active(ROOT)))))
        return
    if not args.calibrate:
        parser.error("choose --once or --calibrate")
    while True:
        try:
            calibrate(ROOT, active(ROOT), users)
        except (
            OSError,
            ValueError,
            TypeError,
            KeyError,
            StopIteration,
            subprocess.SubprocessError,
        ) as exc:
            print("no memory sample", type(exc).__name__, flush=True)
        time.sleep(5)


if __name__ == "__main__":
    os.umask(0o077)
    main()
