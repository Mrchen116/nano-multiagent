"""Trusted polling side. Install outside all checkouts. Never execute job content."""

import fcntl
import json
import os
import re
import secrets
import stat
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from http.client import HTTPConnection, HTTPException
from ipaddress import IPv4Address
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if __package__:
    from . import admission
else:
    # launchd uses python -I, so only add the trusted install directory.
    sys.path.insert(0, str(ROOT))
    import admission

TASKS = ("ios", "desktop", "archive")
PROTECTED = (".github/", "scripts/ci_", "scripts/mini_ios/", "src/IM/ios/scripts/")


def task_of(job):
    return job["name"].split()[1].lower()


def roots():
    return {
        "ios": ROOT,
        **{t: Path(f"/Users/Shared/nano-{t}-live") for t in ("desktop", "archive")},
    }


REPO = "Mrchen116/nano-multiagent"
OWNER, REPO_ID, WORKFLOW = 45305047, 1157761512, 286794183
RUNS = f"actions/workflows/{WORKFLOW}/runs?event=pull_request&per_page=30"


def api(path, **fields):
    args = ["/opt/homebrew/bin/gh", "api", f"repos/{REPO}/{path}"]
    for key, value in fields.items():
        args.extend(["-f", f"{key}={value}"])
    return json.loads(subprocess.check_output(args, timeout=10))


def trusted(run):
    return (
        run["workflow_id"] == WORKFLOW
        and run["path"] == ".github/workflows/ci.yml"
        and run["event"] == "pull_request"
        # Other jobs can keep the run queued after this job has started.
        and run["status"] in ("queued", "in_progress")
        and run["repository"]["id"] == run["head_repository"]["id"] == REPO_ID
        and run["actor"]["id"] == run["triggering_actor"]["id"] == OWNER
        and len(run["pull_requests"]) == 1
        and run["pull_requests"][0]["head"]["repo"]["id"] == REPO_ID
        and run["pull_requests"][0]["head"]["sha"] == run["head_sha"]
        and run["pull_requests"][0]["base"]["ref"] == "develop"
    )


def matches(run, pr, job, claimed_sha=None):
    # develop can advance while testing. A result belongs to the originally
    # verified merge tree, never to a replacement run or a new head.
    sha = claimed_sha or pr["merge_commit_sha"]
    return (
        trusted(run)
        and pr["number"] == run["pull_requests"][0]["number"]
        and pr["state"] == "open"
        and pr["user"]["id"] == OWNER
        and pr["head"]["repo"]["id"] == pr["base"]["repo"]["id"] == REPO_ID
        and pr["head"]["sha"] == run["head_sha"]
        and pr["base"]["ref"] == "develop"
        and job["run_id"] == run["id"]
        and job["run_attempt"] == run["run_attempt"]
        and job["status"] == "in_progress"
        and re.fullmatch(r"[0-9a-f]{40}", sha or "")
        and job["name"]
        in [
            f"Mini {task} #{pr['number']} {sha} {flag}"
            for task in ("iOS", "desktop", "archive")
            for flag in ("true", "false")
            if task != "archive" or flag == "false"
        ]
    )


def read_signal(name, root):
    try:
        fd = os.open(root / "out" / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            if stat.S_ISREG(os.fstat(fd).st_mode):
                return os.read(fd, 64).decode("ascii").strip()
        finally:
            os.close(fd)
    except (OSError, UnicodeError):
        pass
    return ""


def recover(root):
    """Revoke abandoned work; only a newer worker heartbeat releases the slot."""
    request = root / "request.json"
    if request.exists():
        (root / "draining").touch()
        request.unlink()
    for lease in root.glob("lease-*"):
        lease.unlink()


def ready(root):
    stamp = read_signal("ready", root)
    marker = root / "draining"
    if not stamp.isdigit() or not 0 <= time.time() - int(stamp) <= 15:
        return False
    if marker.exists():
        if int(stamp) <= marker.stat().st_mtime:
            return False
        marker.unlink()

    return True


def current(run, job, claimed_sha=None):
    live = api(f"actions/runs/{run['id']}")
    actual = api(f"actions/jobs/{job['id']}")
    return (
        actual["id"] == job["id"]
        and actual["name"] == job["name"]
        and actual["started_at"] == job["started_at"]
        and live["run_attempt"] == run["run_attempt"]
        and live["head_sha"] == run["head_sha"]
        and trusted(live)
        and matches(
            live,
            api(f"pulls/{run['pull_requests'][0]['number']}"),
            actual,
            claimed_sha,
        )
    )


def safe_files(run):
    number = run["pull_requests"][0]["number"]
    changed = api(f"pulls/{number}/files?per_page=100")
    pr = api(f"pulls/{number}")
    return (
        pr["head"]["sha"] == run["head_sha"]
        and 0 < len(changed) == pr["changed_files"]
        and all(
            file["filename"]
            and not file["filename"].startswith(PROTECTED)
            and not file.get("previous_filename", "").startswith(PROTECTED)
            for file in changed
        )
    )


def services_ok():
    # The unprivileged build must never have to contact production.
    try:
        bridge = str(IPv4Address((ROOT / "bridge-ip").read_text().strip()))
        for host, port in (("127.0.0.1", 8011), (bridge, 4000)):
            conn = HTTPConnection(host, port, timeout=0.5)
            try:
                conn.request("GET", "/health")
                if conn.getresponse().status != 200:
                    return False
            finally:
                conn.close()
    except (OSError, ValueError, HTTPException):
        return False
    return True


def modern(job):
    return task_of(job) != "ios" or any(
        step["name"] == "Wait for authenticated Mini result v2"
        for step in job.get("steps", [])
    )


def age(job):
    started = datetime.fromisoformat(job["started_at"].replace("Z", "+00:00"))
    return time.time() - started.timestamp()


def notify(run, job, message):
    # Routing receipts only. The Actions job owns the required test conclusion.
    sha = job["name"].split()[3]
    if message.startswith("cloud:") and not modern(job):
        message = "cloud"
    suffix = "" if task_of(job) == "ios" else "/" + task_of(job)
    api(
        f"statuses/{run['head_sha']}",
        context=f"Mini dispatch {run['id']}/{run['run_attempt']}/{sha}{suffix}",
        state="success",
        description=message,
    )
    print(run["id"], run["run_attempt"], task_of(job), message, flush=True)


def execute(run, job, nonce, window, guard):
    _, _, _, sha, flag = job["name"].split()
    task = task_of(job)
    root = guard.roots[task]
    if guard.paused() or not services_ok():
        notify(run, job, "cloud:production")
        return
    if not ready(root) or not 0 <= age(job) < window:
        if task == "desktop" and window > 35:
            notify(
                run,
                job,
                "cloud:busy-timeout" if age(job) >= window else "cloud:unavailable",
            )
        return
    notify(run, job, "claimed")
    if not guard.begin(task, nonce):
        notify(run, job, "cloud:production")
        return
    request = root / "request.json"
    try:
        temp = root / "next.json"
        temp.write_text(json.dumps(dict(nonce=nonce, sha=sha, journey=flag == "true")))
        temp.chmod(0o644)
        temp.replace(request)
        deadline = time.monotonic() + 1140
        recheck = time.monotonic() + 30
        while time.monotonic() < deadline:
            time.sleep(10)
            result = read_signal(nonce, root)
            if result or time.monotonic() >= recheck:
                if not current(run, job, sha):
                    return
                recheck = time.monotonic() + 30
            elif api(f"actions/jobs/{job['id']}")["status"] != "in_progress":
                return
            if result in ("pass", "fail", "cloud"):
                if result == "cloud":
                    reason = read_signal(nonce + ".reason", root)
                    if reason in (
                        "production",
                        "disk",
                        "memory",
                        "cpu",
                        "sample",
                        "idle",
                        "setup",
                        "download",
                        "sync",
                        "install",
                        "resolve",
                        "boot",
                        "volume",
                    ):
                        result += ":" + reason
                    elif task != "ios" or reason == "withdrawn":
                        result = "fail"
                notify(run, job, result)
                return
        notify(run, job, "fail")
    finally:
        (root / "draining").touch()
        request.unlink(missing_ok=True)
        guard.end(task)
        (root / "out" / nonce).unlink(missing_ok=True)
        (root / "out" / (nonce + ".reason")).unlink(missing_ok=True)


def ticket(run, job):
    return f"{run['id']}/{run['run_attempt']}/{task_of(job)}"


def candidates(seen, complete):
    runs = api(RUNS)["workflow_runs"]
    complete.intersection_update((r["id"], r["run_attempt"]) for r in runs)
    enabled = {t for t in TASKS if t == "ios" or (ROOT / (t + "-enabled")).is_file()}
    waiting = []
    for run in runs:
        key = run["id"], run["run_attempt"]
        if key in complete or not trusted(run):
            continue
        try:
            jobs = api(f"actions/runs/{run['id']}/jobs?per_page=100")["jobs"]
        except subprocess.SubprocessError as exc:
            print(run["id"], type(exc).__name__, flush=True)
            continue
        finished = set()
        for job in jobs:
            if not job["name"].startswith(
                ("Mini iOS #", "Mini desktop #", "Mini archive #")
            ):
                continue
            if ticket(run, job) in seen or job["status"] == "completed":
                finished.add(task_of(job))
            elif job["status"] == "in_progress":
                if age(job) >= 35:
                    finished.add(task_of(job))
                elif age(job) >= 0:
                    waiting.append((run, job))
        if enabled <= finished:
            complete.add(key)
    return sorted(
        waiting,
        key=lambda pair: (
            TASKS.index(task_of(pair[1])),
            pair[1]["started_at"],
            pair[1]["id"],
        ),
    )


@dataclass
class Slot:
    active: object = None
    nonce: str = ""
    started: float = 0
    pending: tuple = ()
    window: int = 0
    last_busy: float = 0


class Dispatcher:
    """One scheduler; separate worker requests and one reservation per task."""

    def __init__(self, pool):
        self.pool = pool
        self.slots = {task: Slot() for task in TASKS}
        self.guard = admission.Guard(roots(), services_ok)
        self.seen = admission.read_json(ROOT / "tickets.json")
        self.complete = set()
        self.safe = set()

    def remember(self, run, job):
        # Commit before posting. A restart must never extend a reservation
        # or redispatch a claimed attempt whose outcome is unknown.
        self.seen = {
            key: stamp
            for key, stamp in self.seen.items()
            if time.time() - stamp < 86400
        }
        self.seen[ticket(run, job)] = time.time()
        temp = ROOT / "next.tickets"
        temp.write_text(json.dumps(self.seen))
        temp.replace(ROOT / "tickets.json")

    def start(self, run, job, window):
        slot = self.slots[task_of(job)]
        slot.nonce = secrets.token_hex(16)
        slot.started = time.monotonic()
        slot.active = self.pool.submit(
            execute, run, job, slot.nonce, window, self.guard
        )

    def busy(self, task):
        slot = self.slots[task]
        root = self.guard.roots[task]
        signal = read_signal("busy", root).split()
        return (
            slot.active
            and not slot.active.done()
            and len(signal) == 2
            and signal[0] == slot.nonce
            and signal[1].isdigit()
            and 0 <= time.time() - int(signal[1]) <= 15
            and not (root / ("stop-" + slot.nonce)).exists()
            and not self.guard.paused()
            and services_ok()
        )

    def running(self):
        active = []
        for task, slot in self.slots.items():
            if slot.active and slot.active.done():
                done, slot.active = slot.active, None
                done.result()
            if slot.active:
                active.append(task)
        return active

    def available(self, task, active):
        if any(
            (root / "draining").exists() and not ready(root)
            for root in self.guard.roots.values()
        ):
            return False
        if task in active or not ready(self.guard.roots[task]):
            return False
        return not active or (
            len(active) == 1
            and {task, active[0]} == {"ios", "desktop"}
            and self.busy(active[0])
            and self.guard.dual_ok()
        )

    def reserve(self, run, job, blocker):
        task = task_of(job)
        slot = self.slots[task]
        message = "busy"
        slot.window = 220
        if task == "desktop":
            # The advertised window starts at the incoming job's started_at,
            # including time already spent discovering and authenticating it.
            elapsed = time.monotonic() - self.slots[blocker].started - age(job)
            slot.window = admission.desktop_window(
                elapsed, admission.read_json(ROOT / "prediction.json"), blocker
            )
            message = f"busy:{slot.window}"
        notify(run, job, message)
        slot.pending = run, job
        slot.last_busy = time.monotonic()

    def route(self, run, job):
        task = task_of(job)
        slot = self.slots[task]
        pending = bool(slot.pending)
        key = run["pull_requests"][0]["number"], run["head_sha"]
        if task != "ios" and (ROOT / (task + "-enabled")).is_file():
            if key not in self.safe and safe_files(run):
                self.safe.add(key)
        if not current(run, job):
            slot.pending = ()
            return
        if pending and age(job) >= slot.window:
            slot.pending = ()
            if task == "desktop":
                notify(run, job, "cloud:busy-timeout")
            return
        if task != "ios":
            if not (ROOT / (task + "-enabled")).is_file() or key not in self.safe:
                slot.pending = ()
                self.remember(run, job)
                notify(run, job, "cloud:policy")
                return
        active = self.running()
        if self.available(task, active):
            if not pending and not 0 <= age(job) < 35:
                return
            self.remember(run, job)
            slot.pending = ()
            self.start(run, job, slot.window if pending else 35)
            return
        if task == "archive" or "archive" in active:
            return
        blocker = task if task in active else next(iter(active), None)
        if blocker and self.busy(blocker):
            if pending:
                slot.last_busy = time.monotonic()
            elif modern(job) and 0 <= age(job) < 35:
                self.remember(run, job)
                self.reserve(run, job, blocker)
        elif pending and time.monotonic() - slot.last_busy >= 30:
            slot.pending = ()
            notify(run, job, "cloud:unavailable")

    def poll(self):
        self.running()
        for slot in self.slots.values():
            if slot.pending:
                self.route(*slot.pending)
        for run, job in candidates(self.seen, self.complete):
            task = task_of(job)
            if (
                ticket(run, job) not in self.seen
                and not self.slots[task].pending
                and (task == "ios" or (ROOT / (task + "-enabled")).is_file())
            ):
                self.route(run, job)


def main():
    with (ROOT / "controller.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        dispatcher = Dispatcher(ThreadPoolExecutor(max_workers=2))
        for root in dispatcher.guard.roots.values():
            recover(root)
        monitor = threading.Thread(target=dispatcher.guard.watch, daemon=True)
        monitor.start()
        while monitor.is_alive():
            try:
                dispatcher.poll()
            except (
                OSError,
                ValueError,
                KeyError,
                TypeError,
                subprocess.SubprocessError,
            ) as exc:
                print(type(exc).__name__, flush=True)
            time.sleep(10)
        # A dead monitor must not leave the polling loop admitting work.
        os._exit(1)


if __name__ == "__main__":
    main()
