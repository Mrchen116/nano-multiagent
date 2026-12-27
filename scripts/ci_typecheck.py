"""Reuse only a matching develop typecheck for iOS test-only merge trees."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

REPO = "Mrchen116/nano-multiagent"
REPO_ID = 1157761512
WORKFLOW_ID = 286794183


def _run(*args: str) -> bytes:
    executable = shutil.which(args[0]) or args[0]
    return subprocess.check_output((executable, *args[1:]), timeout=10)


def _swift(path: bytes) -> bool:
    return path.startswith(b"src/IM/ios/Tests/") and path.endswith(b".swift")


def _excluded(path: bytes) -> bool:
    return _swift(path) or (path.startswith(b"docs/changes/") and path.endswith(b".md"))


def _eligible(base: str) -> bool:
    parents = _run("git", "rev-list", "--parents", "-1", "HEAD").decode().split()
    if len(parents) != 3 or parents[1] != base:
        return False
    diff = _run("git", "diff", "--raw", "--no-renames", "-z", base, "HEAD").split(b"\0")
    swift = False
    for raw, path in zip(diff[0:-1:2], diff[1::2], strict=True):
        if not _excluded(path) or not set(raw[1:].split()[:2]) <= {
            b"100644",
            b"000000",
        }:
            return False
        swift |= _swift(path)
    return swift


def _key() -> str:
    env = [os.environ[k] for k in ("ImageOS", "ImageVersion", "RUNNER_ARCH")]
    if not all(env):
        raise ValueError("missing runner identity")
    digest = hashlib.sha256(json.dumps(env).encode())
    for cmd in (("node",), ("pnpm",), ("pnpm", "exec", "tsc")):
        digest.update(_run(*cmd, "--version") + b"\0")
    for entry in _run("git", "ls-tree", "-rz", "HEAD").split(b"\0"):
        if entry and not (
            entry.startswith(b"100644 ") and _excluded(entry.split(b"\t", 1)[1])
        ):
            digest.update(entry + b"\0")
    return "typecheck-" + digest.hexdigest()


def _api(path: str) -> dict:
    return json.loads(_run("gh", "api", f"repos/{REPO}/actions/{path}"))


def _source(key: str) -> int | None:
    # Never install or execute the artifact. Only GitHub's run metadata is read.
    for item in _api(f"artifacts?name={key}&per_page=10")["artifacts"]:
        origin = item["workflow_run"]
        if (
            item["expired"]
            or item["name"] != key
            or origin["head_branch"] != "develop"
            or origin["head_repository_id"] != REPO_ID
        ):
            continue
        run_id = int(origin["id"])
        run = _api(f"runs/{run_id}")
        if (
            run["event"] != "push"
            or run["head_branch"] != "develop"
            or run["workflow_id"] != WORKFLOW_ID
            or run["path"] != ".github/workflows/ci.yml"
            or run["repository"]["id"] != REPO_ID
            or run["head_repository"]["id"] != REPO_ID
            or run["head_sha"] != origin["head_sha"]
        ):
            return None
        for job in _api(f"runs/{run_id}/jobs?per_page=100")["jobs"]:
            if (
                job["name"] == "TypeScript typecheck and contracts"
                and job["conclusion"] == "success"
            ):
                passed = {
                    s["name"] for s in job["steps"] if s["conclusion"] == "success"
                }
                if {"Typecheck", "Publish typecheck proof"} <= passed:
                    return run_id
        return None
    return None


def _proof() -> str:
    if os.environ["GITHUB_REPOSITORY"] != REPO:
        return ""
    event = os.environ["GITHUB_EVENT_NAME"]
    if event == "push" and os.environ["GITHUB_REF"] == "refs/heads/develop":
        key = _key()
        Path(os.environ["RUNNER_TEMP"], "typecheck-proof").write_text(
            key, encoding="utf-8"
        )
        return f"key={key}"
    if event == "pull_request":
        pr = json.loads(
            Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8")
        )["pull_request"]
        if (
            pr["base"]["ref"] == "develop"
            and pr["head"]["repo"]["id"] == REPO_ID
            and _eligible(pr["base"]["sha"])
        ):
            key = _key()
            source = _source(key)
            if source:
                message = f"Reusing {key} from https://github.com/{REPO}/actions/runs/{source}"
                print(message)
                with open(
                    os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8"
                ) as summary:
                    print(message, file=summary)
                return "reuse=true"
    return ""


def proof() -> str:
    """Return an empty output on a cache miss or unavailable evidence."""
    try:
        return _proof()
    except (
        OSError,
        KeyError,
        ValueError,
        TypeError,
        subprocess.SubprocessError,
    ) as exc:
        print(f"Proof unavailable ({type(exc).__name__}), running typecheck")
        return ""


if __name__ == "__main__":
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(proof(), file=output)
