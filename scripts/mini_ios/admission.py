"""Local capacity and independent lease monitoring. No GitHub I/O here."""

import json
import math
import shutil
import subprocess
import threading
import time
from pathlib import Path

GIB = 2**30


def desktop_window(elapsed, prediction, running="desktop"):
    """Return an absolute job-age limit from trusted service and queue samples."""
    try:
        duration = prediction[running + "_seconds"]
        wait = prediction["cloud_wait_seconds"]
        limit = prediction.get("max_seconds", 180)
        if not all(
            type(v) in (int, float) and 0 < v < math.inf
            for v in (duration, wait, limit)
        ):
            return 60
        remaining = math.ceil(duration - elapsed)
        window = min(remaining + 15, int(limit), 220)
        if remaining <= window and 60 < window < wait:
            return window
    except (TypeError, KeyError, ValueError, OverflowError):
        pass
    return 60


def read_json(path):
    """Read an optional atomic operator snapshot."""
    try:
        data = json.loads(path.read_bytes())
        if isinstance(data, dict):
            return data
    except (OSError, ValueError):
        pass
    return {}


def budget(root):
    """Reject missing, stale, non-finite or incorrectly typed resource samples."""
    data = read_json(root / "budget.json")
    for key in (
        "captured_at",
        "window_end",
        "idle",
        "idle_60s",
        "swap_growth_bytes",
    ):
        value = data.get(key)
        if type(value) not in (float, int) or not 0 <= value < math.inf:
            return None
        if not value and key not in ("idle", "idle_60s", "swap_growth_bytes"):
            return None
    now = time.time()
    if (
        0 <= now - data["captured_at"] <= 15
        and 0 <= now - data["window_end"] <= 75
        and data["window_end"] <= data["captured_at"]
        and max(data["idle"], data["idle_60s"]) <= 100
    ):
        return data


def resources():
    """Measure host capacity independently of the budget producer."""
    internal = shutil.disk_usage("/Users").free / GIB
    external = (
        shutil.disk_usage("/Volumes/NanoCI").free / GIB
        if Path("/Volumes/NanoCI").is_mount()
        else 0
    )
    pressure = subprocess.check_output(
        ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], timeout=2
    )
    return internal, external, pressure.strip() == b"1"


def can_pair(active, lane):
    """Two independent slots, at least one Desktop. Archive always runs alone."""
    return (
        len(active) == 1
        and lane not in active
        and set(active) | {lane} <= {"ios", "desktop", "desktop2"}
    )


class Guard:
    """Serialize admissions and renew leases independently from network polling."""

    def __init__(self, roots):
        self.roots = roots
        self.root = roots["ios"]
        self.lock = threading.Lock()
        self.live = {}
        self.cooldown = self.root / "dual-trip"
        self.since = None

    def paused(self):
        """Honor operator maintenance even if the budget producer is offline."""
        return (self.root / "maintenance").exists()

    def dual_ok(self):
        if self.paused() or not (self.root / "dual-enabled").is_file():
            return False
        if self.cooldown.exists():
            stamp = self.cooldown.read_text()
            if not stamp.isdigit() or time.time() - int(stamp) < 60:
                return False
        # Each worker independently verifies the mounted volume and slot before
        # advertising ready. Neither half of a pair may build on internal storage.
        try:
            uuid = (self.root / "volume-uuid").read_text().strip().upper()
            if not uuid or any(
                (root / "volume-uuid").read_text().strip().upper() != uuid
                for lane, root in self.roots.items()
                if lane in ("desktop", "desktop2")
            ):
                return False
        except OSError:
            return False
        data = budget(self.root)
        if data is None:
            return False
        internal, external, normal = resources()
        return (
            normal
            and internal > 34
            and external > 100
            and data["idle"] >= 25
            and data["idle_60s"] >= 55
            and not data["swap_growth_bytes"]
        )

    def renew(self, task):
        root = self.roots[task]
        path = root / ("lease-" + self.live[task])
        temp = root / "next.lease"
        temp.write_text(str(int(time.time())))
        temp.chmod(0o644)
        temp.replace(path)

    def begin(self, task, nonce):
        with self.lock:
            if self.paused() or task not in self.roots:
                return False
            if self.live:
                if (
                    not can_pair(self.live, task)
                    or self.stopped(next(iter(self.live)))
                    or not self.dual_ok()
                ):
                    return False
                self.since = None
            self.live[task] = nonce
            try:
                self.renew(task)
            except OSError:
                self.live.pop(task)
                raise
            return True

    def end(self, task):
        with self.lock:
            nonce = self.live.pop(task)
            root = self.roots[task]
            for prefix in ("lease-", "stop-"):
                (root / (prefix + nonce)).unlink(missing_ok=True)

    def stopped(self, task):
        return (self.roots[task] / ("stop-" + self.live[task])).exists()

    def stop(self, tasks, reason):
        for task in tasks:
            if not self.stopped(task):
                print("stop", task, reason, flush=True)
                (self.roots[task] / ("stop-" + self.live[task])).touch()

    def check(self):
        if self.paused():
            self.stop(self.live, "maintenance")
            return
        if len(self.live) < 2 or any(self.stopped(t) for t in self.live):
            return
        data = budget(self.root)
        internal, external, normal = resources()
        if data is None or not normal:
            self.stop(self.live, "resource monitor")
            return
        now = time.time()
        if data["idle"] < 15:
            if self.since is None:
                self.since = now
        else:
            self.since = None
        reason = ""
        if internal <= 32 or external <= 50:
            reason = "disk"
        elif data["swap_growth_bytes"]:
            reason = "swap"
        elif self.since is not None and now - self.since >= 15:
            reason = "cpu"
        # Single workers enforce their own limits. Do not shed the first
        # job again for the same rolling swap or CPU sample.
        if reason:
            self.stop([next(reversed(self.live))], reason)
            self.cooldown.write_text(str(int(now)))

    def tick(self):
        with self.lock:
            if not self.live:
                return
            # Never revive an expired lease after resume or a blocked sampler.
            self.check()
            if any(
                not self.stopped(t)
                and not 0
                <= time.time() - int((self.roots[t] / ("lease-" + nonce)).read_text())
                <= 15
                for t, nonce in self.live.items()
            ):
                self.stop(self.live, "expired")
            for task in self.live:
                if not self.stopped(task):
                    self.renew(task)

    def watch(self):
        while True:
            start = time.monotonic()
            self.tick()
            time.sleep(max(0, 5 - (time.monotonic() - start)))
