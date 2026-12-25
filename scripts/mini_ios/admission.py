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
    """Reject missing, stale, non-finite or incorrectly typed production samples."""
    data = read_json(root / "budget.json")
    for key in ("maintenance", "gateway_online", "backlog_growth"):
        if type(data.get(key)) is not bool:
            return None
    for key in (
        "captured_at",
        "window_end",
        "idle",
        "idle_60s",
        "swap_growth_bytes",
        "non_ci_peak_bytes",
        "ios_peak_bytes",
        "desktop_peak_bytes",
        "physical_bytes",
        "latency_ratio",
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


def online(data):
    return data and data["gateway_online"] and not data["maintenance"]


class Guard:
    """Serialize admissions and renew leases independently from network polling."""

    def __init__(self, roots, services_ok):
        self.roots = roots
        self.root = roots["ios"]
        self.services_ok = services_ok
        self.lock = threading.Lock()
        self.live = {}
        self.cooldown = self.root / "dual-trip"
        self.since = None
        self.bad = {}
        self.recovering = False

    def paused(self):
        """Honor operator maintenance even if the budget producer is offline."""
        if (self.root / "maintenance").exists():
            return True
        for src in ("production.json", "budget.json"):
            data = read_json(self.root / src)
            stamp = data.get("captured_at")
            if (
                type(stamp) in (int, float)
                and 0 <= time.time() - stamp <= 15
                and (
                    data.get("maintenance") is True
                    or data.get("gateway_online") is False
                )
            ):
                return True
        return False

    def dual_ok(self):
        if self.paused() or not (self.root / "dual-enabled").is_file():
            return False
        if self.cooldown.exists():
            stamp = self.cooldown.read_text()
            if not stamp.isdigit() or time.time() - int(stamp) < 600:
                return False
        # Each worker independently verifies the mounted volume and slot before
        # advertising ready. Neither half of a pair may build on internal storage.
        try:
            uuid = (self.root / "volume-uuid").read_text().strip().upper()
            if (
                not uuid
                or (self.roots["desktop"] / "volume-uuid").read_text().strip().upper()
                != uuid
            ):
                return False
        except OSError:
            return False
        data = budget(self.root)
        if not online(data):
            return False
        internal, external, normal = resources()
        required = (
            sum(data[k + "_peak_bytes"] for k in ("non_ci", "ios", "desktop")) + 2 * GIB
        )
        return (
            normal
            and internal > 40
            and external > 100
            and required <= data["physical_bytes"]
            and data["idle_60s"] >= 55
            and not data["swap_growth_bytes"]
            and not data["backlog_growth"]
            and data["latency_ratio"] <= 1.1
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
            if self.paused():
                return False
            if self.live:
                if (
                    set(self.live) | {task} != {"ios", "desktop"}
                    or len(self.live) != 1
                    or self.stopped(next(iter(self.live)))
                    or not self.dual_ok()
                ):
                    return False
                self.bad.clear()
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
            if not self.live:
                self.recovering = False

    def stopped(self, task):
        return (self.roots[task] / ("stop-" + self.live[task])).exists()

    def stop(self, tasks, reason):
        for task in tasks:
            if not self.stopped(task):
                print("stop", task, reason, flush=True)
                (self.roots[task] / ("stop-" + self.live[task])).touch()

    def check(self):
        if self.paused() or not self.services_ok():
            self.stop(self.live, "production")
            return
        if len(self.live) < 2 and not self.recovering:
            return
        data = budget(self.root)
        internal, external, normal = resources()
        if not online(data) or not normal:
            self.stop(self.live, "monitor/production")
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
        for name, bad in (
            ("latency", data["latency_ratio"] > 1.1),
            ("backlog", data["backlog_growth"]),
        ):
            if not bad:
                self.bad.pop(name, None)
            elif (
                data["window_end"] - self.bad.setdefault(name, data["window_end"]) >= 60
            ):
                reason = name
        if not reason:
            self.recovering = False
            return
        if self.recovering:
            self.stop(self.live, reason)
            return
        self.stop([next(reversed(self.live))], reason)
        self.recovering = True
        self.cooldown.write_text("locked" if self.cooldown.exists() else str(int(now)))

    def tick(self):
        with self.lock:
            if not self.live:
                return
            # Never revive an expired lease after resume or a blocked probe.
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
