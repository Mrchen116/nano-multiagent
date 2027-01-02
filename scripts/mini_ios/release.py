"""Build an owner-dispatched develop candidate, without signing or publishing it."""

import hashlib
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time

if __package__:
    from . import admission, budget
else:
    import admission, budget

GH = "/opt/homebrew/bin/gh"
REPO = "Mrchen116/nano-multiagent"
WORKFLOW = 383080589
TOOLS = Path("/Users/Shared/nano-desktop-live")
STORE = Path("/Volumes/NanoCI/pilot-946")
SOURCE = Path.home() / "Repos/nano-multiagent"


def eligible(run):
    return (
        run["workflow_id"] == WORKFLOW
        and run["path"] == ".github/workflows/node-release.yml"
        and run["event"] == "workflow_dispatch"
        and run["head_branch"] == "develop"
        and run["actor"]["id"] == run["triggering_actor"]["id"] == 45305047
        and run["repository"]["id"] == run["head_repository"]["id"] == 1157761512
        and run["status"] in ("queued", "in_progress")
    )


def find(api, seen):
    for run in api(f"actions/workflows/{WORKFLOW}/runs?per_page=5")["workflow_runs"]:
        if not eligible(run):
            continue
        key = f"release/{run['id']}/{run['run_attempt']}"
        if key in seen:
            continue
        jobs = api(f"actions/runs/{run['id']}/attempts/{run['run_attempt']}/jobs")
        for job in jobs["jobs"]:
            match = re.fullmatch(
                r"MiniMac ([0-9a-f]{40}) (\d+\.\d+\.\d+) (enabled|disabled) "
                r"(ghcr\.io/mrchen116/crewden-im@sha256:[a-f0-9]{64})",
                job["name"],
            )
            if not match or not step(job, "Wait for Mini"):
                continue
            target, dispatch = match[1], run["head_sha"]
            # Both the dispatcher and the build session verify the pinned ancestry.
            if target != dispatch:
                comparison = api(f"compare/{target}...{dispatch}?per_page=1")
                if (
                    comparison["status"] != "ahead"
                    or comparison["merge_base_commit"]["sha"] != target
                ):
                    continue
            return key, run, job, match.groups()


def step(job, name):
    return job["status"] == "in_progress" and any(
        s["name"] == name and s["status"] == "in_progress" for s in job["steps"]
    )


def capacity(root, active=False):
    internal, external, normal = admission.resources()
    safe = (
        normal
        and internal >= (15 if active else 20)
        and external > (50 if active else 100)
        and not (root / "maintenance").exists()
    )
    if active or not safe:
        return safe
    data = admission.budget(root)
    return data is not None and not data["swap_growth_bytes"] and data["idle_60s"] >= 30


def swapouts():
    # Attaching a DMG can interrupt the rolling iostat sample. While running
    # exclusively, measure swap directly alongside disk and memory pressure.
    return budget.swap_bytes(
        subprocess.check_output(["/usr/bin/vm_stat"], text=True, timeout=3)
    )


def build(root, work, sha, version, usage, image):
    env = {
        "HTTPS_PROXY": "http://127.0.0.1:7890",
        "HOME": str(Path.home()),
        "PATH": (
            f"{TOOLS}/node/bin:{TOOLS}/rust/bin:{STORE}/python/cpython-3.12-macos-aarch64-none/bin:"
            "/usr/bin:/bin:/usr/sbin:/sbin"
        ),
    }
    if usage == "enabled":
        for name in ("CREWDEN_USAGE_RECEIVER_URL", "CREWDEN_USAGE_WRITE_TOKEN"):
            env[name] = subprocess.check_output(
                [GH, "variable", "get", name, "-R", REPO], text=True, timeout=30
            ).strip()
            if not env[name]:
                raise ValueError(name)
    subprocess.run(["git", "fetch", "origin", sha], cwd=SOURCE, check=True, timeout=120)
    with (root / "release-build.log").open("w") as log:
        baseline = swapouts()
        proc = subprocess.Popen(
            [
                "/usr/bin/nice",
                "-n",
                "10",
                "/bin/bash",
                root / "rehearse-release.sh",
                sha,
                version,
                image,
                work,
                "--build-only",
            ],
            cwd=SOURCE,
            env=env,
            start_new_session=True,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            deadline = time.monotonic() + 1500
            while proc.poll() is None:
                if not capacity(root, active=True) or swapouts() > baseline:
                    return None
                if time.monotonic() > deadline:
                    raise TimeoutError("Mac build")
                time.sleep(5)
            if proc.returncode:
                raise RuntimeError("Mac build failed")
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
    (candidate,) = work.glob("*-unchecked")
    archive = work / "candidate.tar"
    subprocess.run(["tar", "-cf", archive, "-C", candidate, "."], check=True)
    return archive


def transfer(archive, key, sha):
    tag = key.replace("/", "-") + "-staging"
    with archive.open("rb") as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    subprocess.run(
        [
            GH,
            "release",
            "create",
            tag,
            str(archive),
            "-R",
            REPO,
            "--draft",
            "--target",
            sha,
            "--title",
            tag,
            "--notes",
            "Temporary Mac candidate",
        ],
        check=True,
        timeout=450,
    )
    asset = subprocess.check_output(
        [
            GH,
            "release",
            "view",
            tag,
            "-R",
            REPO,
            "--json",
            "assets",
            "--jq",
            '.assets[0].apiUrl | split("/") | last',
        ],
        text=True,
        timeout=30,
    ).strip()
    return f"asset:{int(asset)}:{digest.hexdigest()}"


def execute(api, root, request):
    key, run, job, args = request
    dispatch_sha = run["head_sha"]
    target_sha = args[0]

    def checked_api(*args, **kwargs):
        for attempt in range(4):
            try:
                return api(*args, **kwargs)
            except (OSError, ValueError, subprocess.SubprocessError):
                if attempt == 3:
                    raise
                time.sleep(3)

    def report(message):
        checked_api(
            f"statuses/{dispatch_sha}",
            context="Mini " + key.replace("/", " ", 1),
            description=message,
            state="success",
        )
        print(key, message, flush=True)

    if not capacity(root):
        report("cloud")
        return
    report("claimed")
    # No build until the workflow acknowledges this claim. A delayed claim
    # must never race a hosted build after the no-claim deadline.
    for _ in range(12):
        current = checked_api(f"actions/jobs/{job['id']}")
        if step(current, "Receive Mini build"):
            break
        if current["status"] != "in_progress":
            return
        time.sleep(5)
    else:
        report("fail")
        return
    try:
        uuid = subprocess.check_output(
            ["/usr/sbin/diskutil", "info", "-plist", "/Volumes/NanoCI"], timeout=10
        )
        import plistlib

        if (
            plistlib.loads(uuid)["VolumeUUID"]
            != (root / "volume-uuid").read_text().strip()
        ):
            raise ValueError("NanoCI volume identity")
        with tempfile.TemporaryDirectory(dir=STORE, prefix="release-") as tmp:
            archive = build(root, Path(tmp), *args)
            message = transfer(archive, key, target_sha) if archive else "cloud"
    except Exception:
        report("fail")
        raise
    report(message)
