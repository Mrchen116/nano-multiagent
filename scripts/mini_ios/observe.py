"""Trusted Mini observer. Run --once for diagnostics, --calibrate to stage peaks."""

import argparse
from collections import deque
from contextlib import closing
from datetime import datetime
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import stat
import subprocess
import time

ROOT = Path(__file__).resolve().parent
TASKS = {"ios": "nanoci", "desktop": "nanodesktop", "archive": "nanoarchive"}


def install_latency(port=8011):
    """Time a real anonymous install-catalog read without following download URLs."""
    with closing(HTTPConnection("127.0.0.1", port, timeout=0.5)) as conn:
        start = time.monotonic_ns()
        conn.request("GET", "/im/v1/public/install")
        response = conn.getresponse()
        body = response.read()
        elapsed = (time.monotonic_ns() - start) / 1e6
        if response.status != 200 or type(json.loads(body)["available"]) is not bool:
            raise ValueError("invalid install response")
        return elapsed


def gateway(db, node, now):
    """Read only liveness and pending relay count in one short SQLite snapshot."""
    with closing(
        sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=0.2)
    ) as con:
        row = con.execute(
            """SELECT status,last_heartbeat_at,
               (SELECT count(*) FROM relay_tasks WHERE target_node_id=nodes.node_id
                AND receipt_status IS NULL AND status IN ('queued','sent','accepted'))
               FROM nodes WHERE node_id=? AND revoked_at IS NULL""",
            (node,),
        ).fetchone()
    if not row:
        raise ValueError("missing node")
    stamp = datetime.fromisoformat(row[1].replace("Z", "+00:00")).timestamp()
    return row[0] == "online" and 0 <= now - stamp <= 75, row[2]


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


class Window:
    """Compare full rolling minutes against earlier CI-free minutes of like load."""

    def __init__(self):
        self.rows = deque(maxlen=13)
        self.baselines = {}

    def add(self, now, ms, backlog, idle):
        if self.rows and not 4 <= now - self.rows[-1][0] <= 6:
            self.rows.clear()
        self.rows.append((now, ms, backlog, idle))
        if len(self.rows) != 13 or not 60 <= now - self.rows[0][0] <= 61:
            return None
        # Nearest-rank p95 over twelve five-second observations.
        p95 = max(row[1] for row in list(self.rows)[1:])
        load = max(row[2] for row in self.rows)
        # Reference and measured minutes must not share samples.
        refs = self.baselines.setdefault(load, deque(maxlen=2))
        baseline = next(
            (ref for ref in reversed(refs) if self.rows[0][0] >= ref[0]), None
        )
        if all(row[3] and row[2] == load for row in self.rows) and (
            not refs or self.rows[0][0] >= refs[-1][0]
        ):
            refs.append((now, p95))
        if not baseline or not 0 < now - baseline[0] <= 3600:
            return None
        return dict(
            captured_at=now,
            window_end=now,
            p95_ms=p95,
            baseline_p95_ms=baseline[1],
            backlog_growth=backlog > self.rows[0][2],
            gateway_online=True,
            maintenance=False,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--calibrate", action="store_true")
    parser.add_argument("--node", default="mac-mini")
    parser.add_argument(
        "--db",
        type=Path,
        default=Path.home() / ".nanoassistant/im-data/im_service.sqlite3",
    )
    args = parser.parse_args()
    users = (
        {pwd.getpwnam(user).pw_uid: task for task, user in TASKS.items()}
        if args.calibrate
        else {}
    )
    window = Window()
    target = ROOT / "production.json"
    deadline = time.monotonic()
    while True:
        try:
            started = int(time.time())
            running = active(ROOT)
            ms = install_latency()
            online, backlog = gateway(args.db, args.node, time.time())
            maintenance = (ROOT / "maintenance").exists()
            if args.once:
                print(
                    json.dumps(
                        dict(
                            install_ms=ms,
                            gateway_online=online,
                            backlog=backlog,
                            maintenance=maintenance,
                            running=list(running),
                        )
                    )
                )
                return
            if not online or maintenance:
                raise ValueError("gateway unavailable")
            data = window.add(started, ms, backlog, not running and not active(ROOT))
            if data:
                publish(target, data)
            else:
                target.unlink(missing_ok=True)
            if args.calibrate:
                calibrate(ROOT, running, users)
        except (
            OSError,
            ValueError,
            TypeError,
            KeyError,
            StopIteration,
            HTTPException,
            sqlite3.Error,
            subprocess.SubprocessError,
        ) as exc:
            if args.once:
                raise
            window = Window()
            target.unlink(missing_ok=True)
            print("no production sample", type(exc).__name__, flush=True)
        deadline += 5
        time.sleep(max(0, deadline - time.monotonic()))


if __name__ == "__main__":
    os.umask(0o077)
    main()
