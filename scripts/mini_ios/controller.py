"""Trusted polling side. Install outside all checkouts. Never execute job content."""

import fcntl
import tempfile
from contextlib import ExitStack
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
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if __package__:
    from . import (
        admission,
        candidate,
        ci_paths,
        failure_logs,
        release,
        release_worker,
        source_cache,
    )
else:
    # launchd uses python -I, so only add the trusted install directory.
    sys.path.insert(0, str(ROOT))
    import admission, candidate, ci_paths, failure_logs, release, release_worker, source_cache

TASKS = ("candidate", "ios", "desktop", "archive")


def task_of(job):
    return job["name"].split()[1].lower()


def roots():
    paths = {
        "ios": ROOT,
        **{t: Path(f"/Users/Shared/nano-{t}-live") for t in ("desktop", "archive")},
    }

    second = Path("/Users/Shared/nano-desktop2-live")
    if (second / "volume-uuid").is_file():
        paths["desktop2"] = second
    return paths


REPO = "Mrchen116/nano-multiagent"
OWNER, REPO_ID, WORKFLOW = 45305047, 1157761512, 286794183
RUNS = f"actions/workflows/{WORKFLOW}/runs?per_page=60"


def api(path, **fields):
    args = ["/opt/homebrew/bin/gh", "api", f"repos/{REPO}/{path}"]
    for key, value in fields.items():
        args.extend(["-f", f"{key}={value}"])
    return json.loads(subprocess.check_output(args, timeout=10))


def trusted(run):
    return (
        run["workflow_id"] == WORKFLOW
        and run["path"] == ".github/workflows/ci.yml"
        # Other jobs can keep the run queued after this job has started.
        and run["status"] in ("queued", "in_progress")
        and run["repository"]["id"] == run["head_repository"]["id"] == REPO_ID
        and run["actor"]["id"] == run["triggering_actor"]["id"] == OWNER
        and (
            (
                run["event"] == "push"
                and run.get("head_branch") == "develop"
                and (ROOT / "develop-enabled").is_file()
            )
            or (
                run["event"] == "pull_request"
                and len(run["pull_requests"]) == 1
                and run["pull_requests"][0]["head"]["repo"]["id"] == REPO_ID
                and run["pull_requests"][0]["head"]["sha"] == run["head_sha"]
                and run["pull_requests"][0]["base"]["ref"] == "develop"
            )
        )
    )


def handed_off(job):
    # A completed dispatcher can only continue an existing lease.
    return (
        job["status"] == "completed"
        and job.get("conclusion") == "success"
        and {
            "Wait for authenticated Mini result v3",
            "Acknowledge asynchronous Mini dispatch",
        }
        <= {s["name"] for s in job.get("steps", []) if s.get("conclusion") == "success"}
    )


def matches(run, pr, job, claimed_sha=None):
    # develop can advance while testing. A result belongs to the originally
    # verified merge tree, never to a replacement run or a new head.
    if run["event"] == "push":
        sha = run["head_sha"]
        return (
            trusted(run)
            and (claimed_sha is None or claimed_sha == sha)
            and re.fullmatch("[0-9a-f]{40}", sha) is not None
            and job["run_id"] == run["id"]
            and job["run_attempt"] == run["run_attempt"]
            and job["status"] == "in_progress"
            and job["name"]
            in [
                f"Mini {lane} #develop {sha} {flag}"
                for lane in ("iOS", "archive", "desktop")
                for flag in ("true", "false")
                if lane != "archive" or flag == "false"
            ]
        )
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
        and (job["status"] == "in_progress" or (claimed_sha == sha and handed_off(job)))
        and re.fullmatch(r"[0-9a-f]{40}", sha or "")
        and job["name"]
        in [
            f"Mini {task} #{pr['number']} {sha} {flag}"
            for task in ("iOS", "desktop", "archive", "candidate")
            for flag in ("true", "false")
            if task not in ("archive", "candidate") or flag == "false"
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


def ready(root, signal="ready"):
    stamp = read_signal(signal, root)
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
    valid = (
        actual["id"] == job["id"]
        and actual["name"] == job["name"]
        and actual["started_at"] == job["started_at"]
        and live["run_attempt"] == run["run_attempt"]
        and live["event"] == run["event"]
        and live["head_sha"] == run["head_sha"]
        and trusted(live)
        and matches(
            live,
            None
            if run["event"] == "push"
            else api(f"pulls/{run['pull_requests'][0]['number']}"),
            actual,
            claimed_sha,
        )
    )
    # The jobs list can precede publication of the waiter steps. Only promote
    # the same verified attempt; never infer support from the branch alone.
    if valid and supports_standby(actual) and not supports_standby(job):
        job["steps"] = actual["steps"]
    return valid


def safe_files(run):
    number = run["pull_requests"][0]["number"]
    path = f"pulls/{number}"
    pr = api(path)
    count = pr["changed_files"]
    if pr["head"]["sha"] != run["head_sha"] or count <= 0:
        return False
    seen = set()
    for offset in range(0, count, 100):
        files = api(f"{path}/files?per_page=100&page={offset // 100 + 1}")
        if len(files) != min(100, count - offset):
            return False
        for file in files:
            name = file["filename"]
            if not name or name in seen or ci_paths.protected(name):
                return False
            if ci_paths.protected(file.get("previous_filename", "")):
                return False
            seen.add(name)
    # A PR may move between pages. Never grant a mixed file list.
    if count > 100:
        live = api(path)
        return (
            live["head"]["sha"] == run["head_sha"]
            and live["base"]["sha"] == pr["base"]["sha"]
            and live["changed_files"] == count
        )
    return True


def supports_standby(job):
    # The standby grant is PR-specific. Push jobs fall back to the ordinary
    # hosted lane, and must never displace a waiting PR.
    return " #develop " not in job["name"] and any(
        step["name"] == "Wait for authenticated Mini result v3"
        for step in job.get("steps", [])
    )


def child_ticket(run, job):
    _, _, _, sha, flag = job["name"].split()
    return f"{run['id']}/{run['run_attempt']}/{sha}/{task_of(job)}/{flag}"


def dispatch_host(run, job):
    # gh returns the exact new run URL. Never guess from a list of recent runs.
    output = subprocess.check_output(
        [
            "/opt/homebrew/bin/gh",
            "workflow",
            "run",
            "mini-standby.yml",
            "-R",
            REPO,
            "--ref",
            "develop",
            "-f",
            "ticket=" + child_ticket(run, job),
            "-f",
            "head=" + run["head_sha"],
        ],
        timeout=20,
        text=True,
    ).strip()
    match = re.fullmatch(rf"https://github.com/{REPO}/actions/runs/([0-9]+)", output)
    if not match:
        raise ValueError("No standby run ID")
    return int(match[1])


def withdraw(child):
    # Only called before a grant. Even if cancellation fails the child cannot
    # start tests without its exact owner-issued host:<id> receipt.
    try:
        subprocess.run(
            ["/opt/homebrew/bin/gh", "run", "cancel", str(child), "-R", REPO],
            timeout=10,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        print("Unable to withdraw ungranted standby", child, flush=True)


@dataclass
class Standby:
    run: dict
    job: dict
    started: float
    child: int = 0
    heartbeat: float = 0
    offered: bool = False


def modern(job):
    return (
        task_of(job) != "ios"
        or supports_standby(job)
        or any(
            step["name"] == "Wait for authenticated Mini result v2"
            for step in job.get("steps", [])
        )
    )


def age(job):
    started = datetime.fromisoformat(job["started_at"].replace("Z", "+00:00"))
    return time.time() - started.timestamp()


def notify(run, job, message):
    # Retrying the same receipt is safe. Never retry a dispatch or change winners.
    for attempt in range(4):
        try:
            return send_receipt(run, job, message)
        except (OSError, ValueError, subprocess.SubprocessError):
            if attempt == 3:
                raise
            time.sleep(3)


def send_receipt(run, job, message):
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
        # A link to this dispatch advertises support without changing the
        # receipt read by older waiters and the hosted standby workflow.
        target_url=f"https://github.com/{REPO}/actions/runs/{run['id']}/job/{job['id']}",
    )
    print(run["id"], run["run_attempt"], task_of(job), message, flush=True)


def execute(run, job, nonce, window, guard, lane=None):
    _, _, _, sha, flag = job["name"].split()
    task = task_of(job)
    lane = lane or task
    root = guard.roots[lane]
    if guard.paused():
        notify(run, job, "cloud:policy")
        return
    if not ready(root) or not 0 <= age(job) < window:
        if supports_standby(job):
            notify(run, job, "cloud:unavailable")
        elif task == "desktop" and window > 35:
            notify(
                run,
                job,
                "cloud:busy-timeout" if age(job) >= window else "cloud:unavailable",
            )
        return
    notify(run, job, "claimed")
    if not guard.begin(
        lane,
        nonce,
        job=dict(ticket=ticket(run, job), pr=job["name"].split()[2], sha=sha),
    ):
        notify(run, job, "cloud:policy")
        return
    request = root / "request.json"
    resources = ExitStack()
    try:

        def publish(data):
            temp = root / "next.json"
            temp.write_text(json.dumps(data))
            temp.chmod(0o644)
            temp.replace(request)

        data = dict(nonce=nonce, sha=sha, journey=flag == "true")
        if task == "candidate":
            server = resources.enter_context(candidate.receiver(root))

            def publish_candidate(job):
                job["candidate"] = candidate.commit(source_cache.CACHE, sha)
                publish(job)

        if (ROOT / "source-cache-enabled").is_file():
            try:
                source_cache.issue(
                    root, data, publish_candidate if task == "candidate" else publish
                )
            except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
                print(ticket(run, job), "source", type(exc).__name__, flush=True)
                if not request.exists():
                    notify(run, job, "cloud:download")
                    return
                # Once published the worker alone owns the verdict.
        elif task == "candidate":
            notify(run, job, "cloud:unavailable")
            return
        else:
            publish(data)
        if task == "candidate":
            tmp = resources.enter_context(
                tempfile.TemporaryDirectory(dir=source_cache.CACHE)
            )
            archive = Path(tmp) / "candidate.tar"
        deadline = time.monotonic() + 1140
        recheck = time.monotonic() + 30
        errors = 0
        heartbeat = time.monotonic() + 90
        while time.monotonic() < deadline:
            time.sleep(10)
            if task == "candidate":
                candidate.receive(server, nonce, archive)
            result = read_signal(nonce, root)
            if result == "fail":
                try:
                    failure_logs.save(
                        ROOT, lane, run, job, read_signal("log-owner", root) == nonce
                    )
                except OSError as exc:
                    print(
                        "failure log", ticket(run, job), type(exc).__name__, flush=True
                    )
            try:
                if result or time.monotonic() >= recheck:
                    if not current(run, job, sha):
                        return
                    recheck = time.monotonic() + 30
                else:
                    parent = api(f"actions/jobs/{job['id']}")
                    if parent["status"] != "in_progress" and not handed_off(parent):
                        return
            except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
                errors += 1
                print(
                    ticket(run, job), "recheck", errors, type(exc).__name__, flush=True
                )
                recheck = 0
                # Let the worker arbitrate stop vs a completed test. Never
                # overwrite an actual failure with a hosted fallback.
                if errors == 3 and not result:
                    (root / ("stop-" + nonce)).touch()
                continue
            errors = 0
            if not result and supports_standby(job) and time.monotonic() >= heartbeat:
                try:
                    send_receipt(run, job, "claimed")
                    heartbeat = time.monotonic() + 90
                except (OSError, ValueError, subprocess.SubprocessError):
                    pass
            if result in ("pass", "fail", "cloud"):
                if result == "cloud":
                    reason = read_signal(nonce + ".reason", root)
                    if reason in (
                        "policy",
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
                if (
                    task != "candidate"
                    and result.startswith("cloud:")
                    and supports_standby(job)
                    and window == 35
                ):
                    # A resource stop is eligible for one fresh arbitration.
                    return (run, job)
                if result == "pass" and task == "candidate":
                    if not archive.is_file() or not handed_off(
                        api(f"actions/jobs/{job['id']}")
                    ):
                        notify(run, job, "fail")
                        return
                    key = "pr-mac/" + str(run["id"]) + "/" + str(run["run_attempt"])
                    result = candidate.upload(
                        release.transfer,
                        archive,
                        key,
                        run["head_sha"],
                        lambda: notify(run, job, "claimed"),
                    )
                    if not current(run, job, sha):
                        return
                notify(run, job, result)
                return
        notify(run, job, "fail")
    finally:
        (root / "draining").touch()
        request.unlink(missing_ok=True)
        guard.end(lane)
        resources.close()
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
                ("Mini iOS #", "Mini desktop #", "Mini archive #", "Mini candidate #")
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
            pair[0]["event"] == "push",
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
        self.guard = admission.Guard(roots())
        self.slots = {lane: Slot() for lane in self.guard.roots}
        self.seen = admission.read_json(ROOT / "tickets.json")
        self.complete = set()
        self.safe = set()
        self.waiting = {}
        self.release_job = None
        self.release_request = None
        self.next_release = 0

    def remember(self, run, job):
        # Commit before posting. A restart must never extend a reservation
        # or redispatch a claimed attempt whose outcome is unknown.
        self.save_ticket(ticket(run, job))

    def save_ticket(self, key):
        self.seen = {
            key: stamp
            for key, stamp in self.seen.items()
            if time.time() - stamp < 86400
        }
        self.seen[key] = time.time()
        temp = ROOT / "next.tickets"
        temp.write_text(json.dumps(self.seen))
        temp.replace(ROOT / "tickets.json")

    def start(self, run, job, window, lane):
        slot = self.slots[lane]
        slot.nonce = secrets.token_hex(16)
        slot.started = time.monotonic()
        slot.active = self.pool.submit(
            execute,
            run,
            job,
            slot.nonce,
            window,
            self.guard,
            lane,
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
        )

    def running(self):
        active = []
        for task, slot in self.slots.items():
            if slot.active and slot.active.done():
                done, slot.active = slot.active, None
                retry = done.result()
                if isinstance(retry, tuple):
                    self.enqueue(*retry)
            if slot.active:
                active.append(task)
        return active

    def available(self, task, active):
        if self.release_job or self.release_request:
            return False
        if any(
            (root / "draining").exists() and not ready(root)
            for root in self.guard.roots.values()
        ):
            return False
        # Keep GitHub tickets keyed by task; only the physical slot varies.
        lane = "desktop2" if task == "desktop" and task in active else task
        if (
            lane not in self.slots
            or lane in active
            or not ready(self.guard.roots[lane])
        ):
            return False
        if active and (
            not admission.can_pair(active, lane) or not self.guard.dual_ok()
        ):
            return False
        return lane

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

    def enqueue(self, run, job):
        notify(run, job, "standby")
        self.waiting[ticket(run, job)] = Standby(run, job, time.monotonic())

    def compete(self, key, entry):
        run, job = entry.run, entry.job
        task = task_of(job)
        elapsed = time.monotonic() - entry.started
        parent = api(f"actions/jobs/{job['id']}")
        if (parent["status"] != "in_progress" and not handed_off(parent)) or parent[
            "run_attempt"
        ] != run["run_attempt"]:
            del self.waiting[key]
            if entry.child:
                withdraw(entry.child)
            return
        # The PR waiter must have acknowledged standby. A delayed receipt
        # after its no-claim deadline must not race the ordinary hosted job.
        armed = handed_off(parent) or any(
            s["name"] == "Resolve Mac standby" and s["status"] == "in_progress"
            for s in parent["steps"]
        )
        if (
            self.guard.paused()
            or elapsed >= 1800
            or (task != "ios" and not (ROOT / (task + "-enabled")).is_file())
        ):
            del self.waiting[key]
            if entry.child:
                withdraw(entry.child)
            notify(run, job, "cloud:unavailable")
            return
        if entry.offered and not armed:
            return
        # The spare can still be queued if the local slot became busy again
        # between offer and acknowledgement. Neither side has a grant yet.
        if elapsed - entry.heartbeat >= 90:
            notify(run, job, "offer" if entry.offered else "standby")
            entry.heartbeat = elapsed
        if not entry.child:
            if not current(run, job, job["name"].split()[3]):
                del self.waiting[key]
                return
            try:
                entry.child = dispatch_host(run, job)
            except (OSError, ValueError, subprocess.SubprocessError):
                del self.waiting[key]
                notify(run, job, "cloud:unavailable")
            return
        child = api(f"actions/runs/{entry.child}")
        if (
            child["id"] != entry.child
            or child["path"] != ".github/workflows/mini-standby.yml"
            or child["head_branch"] != "develop"
            or child["event"] != "workflow_dispatch"
            or child["display_title"] != "Standby " + child_ticket(run, job)
            or child["actor"]["id"] != OWNER
            or child["run_attempt"] != 1
        ):
            del self.waiting[key]
            notify(run, job, "fail")
            return
        state = child["status"]
        if state == "in_progress":
            # A run can start before its Mac runner has actually been acquired.
            jobs = api(f"actions/runs/{entry.child}/attempts/1/jobs")["jobs"]
            hosted = [j for j in jobs if j["name"] == "hosted"]
            if len(hosted) != 1:
                return
            state = hosted[0]["status"]
        if state == "completed":
            # No grant was issued. The spare was never allowed to run tests.
            del self.waiting[key]
            notify(run, job, "cloud:unavailable")
            return
        if state not in ("queued", "in_progress", "pending", "requested", "waiting"):
            return
        if state != "in_progress":
            lane = self.available(task, self.running())
            if not lane:
                return
        if not current(run, job, job["name"].split()[3]):
            del self.waiting[key]
            withdraw(entry.child)
            return
        if not armed:
            # The PR job can still time out to ordinary hosted CI before
            # accepting the offer. Neither contender may execute yet.
            notify(run, job, "offer")
            entry.offered = True
            return
        # A single dispatcher owns the decision. Remove before any network
        # write: on a lost grant response never let the other side run.
        del self.waiting[key]
        if state == "in_progress":
            notify(run, job, f"host:{entry.child}")
        else:
            self.start(run, job, age(job) + 35, lane)
            withdraw(entry.child)

    def route(self, run, job):
        task = task_of(job)
        if task == "candidate":
            if (
                run["event"] != "pull_request"
                or not (ROOT / "candidate-enabled").is_file()
            ):
                return
            if not current(run, job) or not 0 <= age(job) < 35:
                return
            self.remember(run, job)
            if not safe_files(run):
                notify(run, job, "cloud:policy")
                return
            # Prefer the warm release-profile cache; both slots still count against the same guard.
            active = self.running()
            lane = self.available("desktop2", active) or self.available(
                "desktop", active
            )
            if lane and age(job) < 35:
                self.start(run, job, 35, lane)
            else:
                notify(run, job, "cloud:unavailable")
            return
        slot = self.slots[task]
        pending = bool(slot.pending) and not supports_standby(job)
        if run["event"] == "push":
            if self.waiting or any(s.pending for s in self.slots.values()):
                return
            lane = self.available(task, self.running())
            if lane and 0 <= age(job) < 35 and current(run, job) and 0 <= age(job) < 35:
                self.remember(run, job)
                self.start(run, job, 35, lane)
            return
        key = run["pull_requests"][0]["number"], run["head_sha"]
        if task != "ios" and (ROOT / (task + "-enabled")).is_file():
            if key not in self.safe and safe_files(run):
                self.safe.add(key)
        if not current(run, job):
            if pending:
                slot.pending = ()
            return
        if pending and age(job) >= slot.window:
            slot.pending = ()
            if task == "desktop":
                notify(run, job, "cloud:busy-timeout")
            return
        if task != "ios":
            if not (ROOT / (task + "-enabled")).is_file() or key not in self.safe:
                if pending:
                    slot.pending = ()
                self.remember(run, job)
                notify(run, job, "cloud:policy")
                return
        active = self.running()
        lane = self.available(task, active)
        if lane:
            if not pending and not 0 <= age(job) < 35:
                return
            self.remember(run, job)
            if pending:
                slot.pending = ()
            self.start(run, job, slot.window if pending else 35, lane)
            return
        if (
            supports_standby(job)
            and not pending
            and age(job) < 35
            and not self.guard.paused()
        ):
            self.remember(run, job)
            self.enqueue(run, job)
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

    def poll_release(self, active):
        if self.release_job:
            if self.release_job.done():
                done, self.release_job = self.release_job, None
                done.result()
            return
        if not (ROOT / "release-enabled").exists() or self.guard.paused():
            self.release_request = None
            return
        if not self.release_request and time.monotonic() >= self.next_release:
            self.next_release = time.monotonic() + 25
            self.release_request = release.find(api, self.seen)
        if self.release_request:
            key, _, job, _ = self.release_request
            # Reserve the next idle interval. Never interrupt a running PR.
            if age(job) >= 100:
                self.release_request = None
            elif (
                not active
                and all(
                    ready(r) or (lane == "archive" and ready(r, "idle"))
                    for lane, r in self.guard.roots.items()
                )
                and not any(
                    (r / "draining").exists() and not ready(r)
                    for r in self.guard.roots.values()
                )
            ):
                self.save_ticket(key)
                self.release_job = self.pool.submit(
                    release_worker.dispatch, api, ROOT, self.release_request
                )
                self.release_request = None

    def poll(self):
        active = self.running()
        try:
            self.poll_release(active)
        except Exception as exc:
            (ROOT / "release-error").write_text(
                f"{int(time.time())} {type(exc).__name__}"
            )
        for key, entry in list(self.waiting.items()):
            try:
                self.compete(key, entry)
            except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
                print("standby", key, type(exc).__name__, flush=True)
        for slot in self.slots.values():
            if slot.pending:
                self.route(*slot.pending)
        for run, job in candidates(self.seen, self.complete):
            task = task_of(job)
            if (
                ticket(run, job) not in self.seen
                and (
                    task == "candidate"
                    or supports_standby(job)
                    or not self.slots[task].pending
                )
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
