"""Trusted polling side. Install outside all checkouts. Never execute job content."""

import json
import os
import re
import secrets
import stat
import subprocess
import time
from datetime import datetime
from pathlib import Path
from http.client import HTTPConnection, HTTPException
from ipaddress import IPv4Address

ROOT = Path(__file__).resolve().parent
REQUEST = ROOT / "request.json"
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
        in [f"Mini iOS #{pr['number']} {sha} {flag}" for flag in ("true", "false")]
    )


def read_signal(name):
    try:
        fd = os.open(ROOT / "out" / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            if stat.S_ISREG(os.fstat(fd).st_mode):
                return os.read(fd, 64).decode("ascii").strip()
        finally:
            os.close(fd)
    except (OSError, UnicodeError):
        pass
    return ""


def ready():
    stamp = read_signal("ready")
    return stamp.isdigit() and 0 <= time.time() - int(stamp) <= 15


def current(run, job, claimed_sha=None):
    live = api(f"actions/runs/{run['id']}")
    return (
        live["run_attempt"] == run["run_attempt"]
        and live["head_sha"] == run["head_sha"]
        and trusted(live)
        and matches(
            live,
            api(f"pulls/{run['pull_requests'][0]['number']}"),
            api(f"actions/jobs/{job['id']}"),
            claimed_sha,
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


def execute(run, job):
    _, _, _, sha, flag = job["name"].split()
    nonce = secrets.token_hex(16)

    def notify(message):
        # Routing receipts only. The Actions job owns the required test conclusion.
        api(
            f"statuses/{run['head_sha']}",
            context=f"Mini dispatch {run['id']}/{run['run_attempt']}/{sha}",
            state="success",
            description=message,
        )
        print(run["id"], message, flush=True)

    if not services_ok():
        notify("cloud")
        return
    stop = ROOT / ("stop-" + nonce)
    notify("claimed")
    temp = ROOT / "next.json"
    temp.write_text(json.dumps(dict(nonce=nonce, sha=sha, journey=flag == "true")))
    temp.chmod(0o644)
    temp.replace(REQUEST)
    try:
        deadline = time.monotonic() + 1140
        while time.monotonic() < deadline:
            time.sleep(10)
            result = read_signal(nonce)
            if result in ("pass", "fail", "cloud"):
                if current(run, job, sha):
                    notify(result)
                return
            if not stop.exists() and not services_ok():
                time.sleep(1)
                if not services_ok():
                    stop.touch()
            if api(f"actions/jobs/{job['id']}")["status"] != "in_progress":
                return
    finally:
        REQUEST.unlink(missing_ok=True)
        stop.unlink(missing_ok=True)
        (ROOT / "out" / nonce).unlink(missing_ok=True)


def poll(seen):
    if not ready():
        return
    runs = api(RUNS)["workflow_runs"]
    seen.intersection_update((r["id"], r["run_attempt"]) for r in runs)
    for run in runs:
        key = run["id"], run["run_attempt"]
        if key in seen or not trusted(run):
            continue
        jobs = api(f"actions/runs/{run['id']}/jobs?per_page=100")["jobs"]
        for job in jobs:
            if not job["name"].startswith("Mini iOS #"):
                continue
            if job["status"] == "queued":
                continue
            seen.add(key)
            if job["status"] != "in_progress" or not current(run, job):
                continue
            started = datetime.fromisoformat(job["started_at"].replace("Z", "+00:00"))
            if ready() and 0 <= time.time() - started.timestamp() < 35:
                execute(run, job)
                return
        if any(j["name"] == "iOS test" and j["status"] != "queued" for j in jobs):
            seen.add(key)


if __name__ == "__main__":
    REQUEST.unlink(missing_ok=True)
    seen = set()
    while True:
        try:
            poll(seen)
        except (
            OSError,
            ValueError,
            KeyError,
            TypeError,
            subprocess.SubprocessError,
        ) as exc:
            print(type(exc).__name__, flush=True)
        time.sleep(10)
