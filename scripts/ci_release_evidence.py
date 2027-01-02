"""Resolve Mini and macOS 15 eligibility from the dispatch checkout, before candidate code runs."""

import json
import os
from pathlib import Path
import subprocess


def api(path):
    """Read a single page of release evidence."""
    return json.loads(
        subprocess.check_output(
            ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"], timeout=12
        )
    )


def git_ok(*args):
    return subprocess.run(["git", *args], timeout=15).returncode == 0


def daily_job(target, dispatch):
    """Only the latest develop daily lane can replace the matching wired checks."""
    run = api(
        "actions/workflows/ci.yml/runs?branch=develop&event=workflow_dispatch&per_page=1"
    )["workflow_runs"][0]
    tested = run["head_sha"]
    if not (
        run["path"] == ".github/workflows/ci.yml"
        and run["event"] == "workflow_dispatch"
        and run["head_branch"] == "develop"
        and run["repository"]["full_name"]
        == run["head_repository"]["full_name"]
        == os.environ["GITHUB_REPOSITORY"]
        and git_ok(
            "diff", "--quiet", tested, target, "--", ".", ":(exclude)docs/changes/**"
        )
        and git_ok(
            "diff",
            "--quiet",
            tested,
            dispatch,
            "--",
            ".github/workflows/ci.yml",
            ".github/scripts/mac-wire.sh",
        )
    ):
        return None
    page = api(f"actions/runs/{run['id']}/jobs?filter=latest&per_page=100")
    matches = [
        j for j in page["jobs"] if j["name"] == "Desktop wire contracts (macos-15)"
    ]
    if len(matches) != 1 or page["total_count"] != len(page["jobs"]):
        return None
    job = matches[0]
    if (
        job["run_id"] == run["id"]
        and job["head_sha"] == tested
        and job["conclusion"] == "success"
        and job["labels"] == ["macos-15"]
        and any(
            s["name"] == "Run Mac wire contracts" and s["conclusion"] == "success"
            for s in job["steps"]
        )
    ):
        return job["html_url"]
    return None


def main():
    """Use hosted jobs by default if ancestry or daily evidence cannot be verified."""
    target, dispatch = os.environ["RELEASE_COMMIT"], os.environ["GITHUB_SHA"]
    if os.environ["GITHUB_REF"] != "refs/heads/develop":
        return
    if not git_ok("merge-base", "--is-ancestor", target, dispatch):
        print("No verified develop ancestry. Using hosted builds.")
        return
    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as out:
        print("mini=true", file=out)
        try:
            url = daily_job(target, dispatch)
        except (
            OSError,
            subprocess.SubprocessError,
            ValueError,
            IndexError,
            KeyError,
            TypeError,
        ):
            url = None
        if url:
            print(f"Reusing macOS 15 wire checks for {target}: {url}")
            with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as summary:
                print(f"macOS 15 · `{target}` · [复用每日回归]({url})", file=summary)
            print("mac15=true", file=out)
        else:
            print("No matching macOS 15 evidence. Running the release checks.")


if __name__ == "__main__":
    main()
