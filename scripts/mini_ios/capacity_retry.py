"""Poll CI from a trusted Mini install. No workflow dispatch or release retries."""

import fcntl
import json
import re
import subprocess
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode

REPO = "Mrchen116/nano-multiagent"
REPO_ID, OWNER, CI = 1157761512, 45305047, 286794183
RUNS = f"actions/workflows/{CI}/runs"
# A job rerun also runs its dependents. Only these reviewed CI graphs are safe:
# the only downstream job is Mac CI coverage (permissions: {}). Never retry
# node-release.yml, whose downstream jobs can sign or publish.
WORKFLOWS = {
    "ci.yml": "626883a8407ab8225928d51b11edd4f06950b930",
    "desktop-candidate.yml": "79ca497b4e9f31c3e8b73014811d57b7e48c3531",
}
MACS = {
    "iOS test": "macos-26",
    "iOS archive": "macos-26",
    "Desktop wire contracts (macos-15)": "macos-15",
    "Desktop wire contracts (macos-26)": "macos-26",
    "desktop-candidate / macos-arm64": "macos-15",
}
UNACQUIRED = (
    "The job was not acquired by Runner of type hosted even after multiple attempts"
)
BACKOFF = (120, 300, 900)
STATE = Path(__file__).with_name("capacity-retries.json")


def gh(path, *args):
    return subprocess.check_output(
        ["/opt/homebrew/bin/gh", "api", f"repos/{REPO}/{path}", *args], timeout=30
    )


def api(path):
    return json.loads(gh(path))


def latest(event, branch):
    query = urlencode(dict(event=event, branch=branch, per_page=1))
    return api(f"{RUNS}?{query}")["workflow_runs"][0]


def eligible(run):
    return (
        run["workflow_id"] == CI
        and run["path"] == ".github/workflows/ci.yml"
        and run["repository"]["id"] == run["head_repository"]["id"] == REPO_ID
        and run["actor"]["id"] == run["triggering_actor"]["id"] == OWNER
        and run["status"] == "completed"
        and run["conclusion"] in ("failure", "cancelled")
        and (
            run["event"] == "pull_request"
            or (run["event"] == "workflow_dispatch" and run["head_branch"] == "develop")
        )
    )


def capacity(job):
    if not (
        job["name"] in MACS
        and job["labels"] == [MACS[job["name"]]]
        and job["conclusion"] == "cancelled"
        and job["steps"] == []
        and job["runner_id"] == 0
        and job["runner_name"] == ""
    ):
        return False
    notes = api(f"check-runs/{job['id']}/annotations?per_page=100")
    failures = [n for n in notes if n["annotation_level"] != "notice"]
    return (
        len(notes) < 100
        and len(failures) == 1
        and failures[0]["annotation_level"] == "failure"
        and failures[0]["message"] == UNACQUIRED
    )


def original_source(run, jobs):
    if run["event"] == "workflow_dispatch":
        return run["head_sha"]
    # Run metadata gives the PR head, not the merge commit actually checked out.
    checkout = next(
        j
        for j in jobs
        if j["name"] == "Change unit is archived" and j["conclusion"] == "success"
    )
    # Capture ANSI job logs only in memory, never print them to the terminal.
    log = gh(f"actions/jobs/{checkout['id']}/logs", "--allow-escape-sequences").decode(
        errors="replace"
    )
    match = re.search(
        r"\[command\][^\n]*git log -1 --format=%H\r?\n\S+ ([0-9a-f]{40})\b", log
    )
    return match[1] if match else None


def still_current(run, source, pr_number):
    if run["event"] == "workflow_dispatch":
        return pr_number is None and api("branches/develop")["commit"]["sha"] == source
    pr = api(f"pulls/{pr_number}")
    return (
        pr["state"] == "open"
        and pr["base"]["ref"] == "develop"
        and pr["head"]["repo"]["id"] == REPO_ID
        and pr["user"]["id"] == OWNER
        and pr["head"]["sha"] == run["head_sha"]
        and pr["head"]["ref"] == run["head_branch"]
        and pr["merge_commit_sha"] == source
    )


def retry(run, pr_number, history, now):
    if not eligible(run):
        return
    rid, attempt = run["id"], run["run_attempt"]
    previous = history.get(str(rid), [])
    if len(previous) >= len(BACKOFF) or any(x["attempt"] >= attempt for x in previous):
        return
    updated = datetime.fromisoformat(
        run["updated_at"].replace("Z", "+00:00")
    ).timestamp()
    if not BACKOFF[len(previous)] <= now - updated < 86400:
        return
    page = api(f"actions/runs/{rid}/jobs?filter=latest&per_page=100")
    jobs = page["jobs"]
    if page["total_count"] != len(jobs) or not all(
        j["status"] == "completed"
        and j["run_id"] == rid
        and j["head_sha"] == run["head_sha"]
        and j["conclusion"] in ("success", "failure", "cancelled", "skipped")
        for j in jobs
    ):
        return
    cancelled = [j for j in jobs if j["conclusion"] == "cancelled"]
    if not cancelled or not all(capacity(j) for j in cancelled):
        return
    target = next((j for j in cancelled if j["run_attempt"] == attempt), None)
    if not target:
        return
    if target["name"] in (
        "iOS archive",
        "Desktop wire contracts (macos-15)",
        "Desktop wire contracts (macos-26)",
    ) and any(
        j["name"] == "Mac CI coverage" and j["conclusion"] == "success" for j in jobs
    ):
        return
    source = original_source(run, jobs)
    if not source:
        return
    for name in WORKFLOWS:
        if (
            api(f"contents/.github/workflows/{name}?ref={source}")["sha"]
            != WORKFLOWS[name]
        ):
            print("Unreviewed workflow", rid, name, flush=True)
            return
    if not still_current(run, source, pr_number):
        return
    fresh = latest(run["event"], run["head_branch"])
    if not eligible(fresh) or (
        fresh["id"],
        fresh["run_attempt"],
        fresh["head_sha"],
    ) != (rid, attempt, run["head_sha"]):
        return
    # Commit before POST: an ambiguous network result must never double-submit.
    record = dict(
        attempt=attempt, job=target["id"], name=target["name"], source=source, time=now
    )
    history.setdefault(str(rid), []).append(record)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(history))
    tmp.replace(STATE)
    print("Capacity retry", rid, record, flush=True)
    gh(f"actions/jobs/{target['id']}/rerun", "--method", "POST", "--silent")


def main():
    with STATE.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        history = json.loads(STATE.read_bytes()) if STATE.exists() else {}
        branches = [("workflow_dispatch", "develop", None)]
        branches.extend(
            ("pull_request", p["head"]["ref"], p["number"])
            for p in api("pulls?base=develop&state=open&per_page=100")
            if p["head"]["repo"]
            and p["head"]["repo"]["id"] == REPO_ID
            and p["user"]["id"] == OWNER
        )
        for event, branch, number in branches:
            try:
                retry(latest(event, branch), number, history, int(time.time()))
            except (
                OSError,
                subprocess.SubprocessError,
                ValueError,
                TypeError,
                KeyError,
                IndexError,
                StopIteration,
            ) as exc:
                print("Skipping", branch, type(exc).__name__, flush=True)


if __name__ == "__main__":
    main()
