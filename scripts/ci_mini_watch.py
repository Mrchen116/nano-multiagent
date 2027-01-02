"""Check actual develop dispatches independently of the Mini launch agent."""

import json
import os
import subprocess
from datetime import datetime, timedelta, timezone


def api(path):
    """Read one GitHub Actions resource."""
    return json.loads(
        subprocess.check_output(
            ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/{path}"],
            timeout=20,
        )
    )


def check(now, require_result):
    """Require this morning's dispatch and, by 06:00, both native suites."""
    local = now.astimezone(timezone(timedelta(hours=8)))
    start = local.replace(hour=3, minute=0, second=0, microsecond=0)
    if local < start:
        start -= timedelta(days=1)
    runs = api(
        "workflows/ci.yml/runs?branch=develop&event=workflow_dispatch&per_page=100"
    )["workflow_runs"]
    for run in runs:
        if (
            not start
            <= datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
            <= now
        ):
            continue
        print(
            "develop",
            run["head_sha"],
            "run",
            run["id"],
            "attempt",
            run.get("run_attempt"),
            run["status"],
            run["conclusion"],
        )
        if run["status"] != "completed":
            return not require_result
        jobs = api(f"runs/{run['id']}/jobs?filter=latest&per_page=100")["jobs"]
        # Other platforms can fail independently of both Mac checks.
        return all(
            any(
                j["name"] == f"Desktop wire contracts ({label})"
                and label in j["labels"]
                and j["head_sha"] == run["head_sha"]
                and j["conclusion"] == "success"
                for j in jobs
            )
            for label in ("macos-15", "macos-26")
        )
    print("No develop dispatch since", start)
    return False


if __name__ == "__main__":
    now = datetime.now(timezone.utc)
    if not check(now, (now.hour + 8) % 24 not in (3, 4, 5)):
        raise SystemExit(
            "::error::Missing or unsuccessful Mac nightly. Inspect CI before retrying missing jobs."
        )
