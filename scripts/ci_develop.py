"""Plan only develop push jobs that lack evidence for the merged Git tree."""

import json
import os
from pathlib import Path
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor

from scripts import ci_change_scope as scope
from scripts.mini_ios.ci_paths import protected

WORKFLOW = "actions/workflows/ci.yml/runs"
TOOLING = "Documentation, parity and Python tooling"
CHECKS = {
    "repo_contracts": "TypeScript typecheck and contracts",
    "frontend": "Frontend checks",
    "desktop": "Desktop wire contracts (windows-2025)",
    "windows_smoke": "windows-smoke / Windows source smoke",
    "tooling": TOOLING,
}
SHARDS = {f"shard_{i}": f"TypeScript backend tests ({i}/6)" for i in range(1, 7)}
# Full PR runs reuse setup for two shards. A partial develop push may need just one.
PAIRS = ((2, 4), (3, 5), (1, 6))


def shard_matrix(shards):
    """Run only missing shards, with at most three independent setups."""
    matrix = []
    for pair in PAIRS:
        selected = [i for i in pair if i in shards]
        if selected:
            matrix.append(dict(zip(("shard", "partner"), selected, strict=False)))
    return matrix


MAC = {
    "mac26": ("desktop", "Desktop wire contracts (macos-26)"),
    "ios_test": ("iOS", "iOS test"),
    "ios_archive": ("archive", "iOS archive"),
}
ALL = set(CHECKS) | set(SHARDS) | set(MAC) | {"ios_journey", "eval_tests"}
ERRORS = (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError)


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def api(path):
    return json.loads(
        subprocess.check_output(
            ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"], timeout=15
        )
    )


# A result is reusable only if the expected payload actually ran on the
# matching runner. A skipped substep or a green dispatch alone is insufficient.
PAYLOAD = {
    TOOLING: ("ubuntu-24.04", "Standalone helper and Python contract tests"),
    "Develop tooling": ("ubuntu-24.04", "Standalone helper and Python contract tests"),
    CHECKS["repo_contracts"]: (
        "ubuntu-24.04",
        "Node/pnpm-backed architecture and contract tests",
    ),
    CHECKS["frontend"]: ("ubuntu-24.04", "vitest run"),
    CHECKS["desktop"]: (
        "windows-2025",
        "Test native IPC, CLI, WebView boot and IM node updates",
    ),
    CHECKS["windows_smoke"]: ("windows-2025", "Exercise source desktop"),
    "Desktop wire contracts (macos-26)": ("macos-26", "Run Mac wire contracts"),
    "iOS test": ("macos-26", "Run iOS test"),
    "iOS archive": ("macos-26", "Run iOS archive"),
    **{
        name: ("ubuntu-24.04", "Native runtime and IM regressions")
        for name in SHARDS.values()
    },
}


def executed(job):
    if job["conclusion"] != "success" or not job["steps"]:
        return False
    name = job["name"]
    if name == "Verify asynchronous Mini results":
        label, step = "ubuntu-latest", name
    elif name == "Mac CI coverage":
        label, step = (
            "ubuntu-latest",
            "Require completed checks for every selected Mac lane",
        )
    elif name.startswith("Mini "):
        label, step = "ubuntu-latest", "Wait for authenticated Mini result v3"
    elif name in PAYLOAD:
        label, step = PAYLOAD[name]
    else:
        return False
    return label in job["labels"] and any(
        s["name"] == step and s["conclusion"] == "success" for s in job["steps"]
    )


def successes(jobs, tested):
    """Return suites that ran, including Mini routes only when hosted was skipped."""
    passed = {j["name"]: j for j in jobs if executed(j)}
    skipped = {j["name"] for j in jobs if j["conclusion"] == "skipped"}
    done = {k for k, v in (CHECKS | SHARDS).items() if v in passed}
    for first, partner in PAIRS:
        name = f"{SHARDS[f'shard_{first}']} + ({partner}/6)"
        for job in jobs:
            if (
                job["name"] != name
                or job["conclusion"] != "success"
                or "ubuntu-24.04" not in job["labels"]
            ):
                continue
            steps = {s["name"] for s in job["steps"] if s["conclusion"] == "success"}
            if {
                "Native runtime and IM regressions",
                f"Companion shard {partner}/6",
            } <= steps:
                done.update((f"shard_{first}", f"shard_{partner}"))
    if "Develop tooling" in passed:
        done.add("tooling")
    if set(SHARDS) <= done or any(
        s["name"] == "Evaluation TypeScript unit tests" and s["conclusion"] == "success"
        for s in passed.get(CHECKS["repo_contracts"], {}).get("steps", [])
    ):
        done.add("eval_tests")
    for key, (lane, name) in MAC.items():
        local = next(
            (
                n
                for n in passed
                if re.fullmatch(
                    rf"Mini {lane} #(?:[0-9]+|develop) {tested} (?:true|false)", n
                )
            ),
            None,
        )
        # The short dispatch is green even if the collector or late cloud test fails.
        if (
            local
            and any(
                step["name"] == "Acknowledge asynchronous Mini dispatch"
                and step["conclusion"] == "success"
                for step in passed[local]["steps"]
            )
            and not {"Verify asynchronous Mini results", "Mac CI coverage"}
            <= passed.keys()
        ):
            continue
        if name in passed or (name in skipped and local):
            done.add(key)
            if lane == "iOS" and (
                (name in skipped and local.endswith(" true"))
                or any(
                    s["name"]
                    == "Verify native search, draft, settings and consent against IM"
                    and s["conclusion"] == "success"
                    for s in passed.get(name, {}).get("steps", [])
                )
            ):
                done.add("ios_journey")
    routed_candidate = any(
        j["name"].startswith("Mini candidate #") and j["conclusion"] != "skipped"
        for j in jobs
    )
    if routed_candidate and "Mac CI coverage" not in passed:
        done.discard("mac26")
    # PR-only installers carry platform checks omitted from their native jobs.
    for prefix, keys in [
        ("desktop-candidate / macos-arm64", ["mac26"]),
        ("desktop-candidate / windows-host", ["desktop"]),
        ("desktop-candidate / windows-x64", ["desktop"]),
        ("windows-candidate / build", ["desktop"]),
    ]:
        if prefix == "desktop-candidate / macos-arm64" and routed_candidate:
            continue
        if any(j["name"] == prefix and j["conclusion"] != "success" for j in jobs):
            done.difference_update(keys)
    return done


def evidence(run, rev, parents):
    """Bind a run to its repository, actual checkout, ordered parents and tree."""
    pr = run["event"] == "pull_request"
    source = parents[1] if pr else rev
    repo = os.environ["GITHUB_REPOSITORY"]
    if not (
        run["path"] == ".github/workflows/ci.yml"
        and run["head_sha"] == source
        and run["repository"]["full_name"]
        == run["head_repository"]["full_name"]
        == repo
        and run["status"] == "completed"
        and run["conclusion"] in ("success", "failure")
    ):
        return set()
    page = api(f"actions/runs/{run['id']}/jobs?filter=latest&per_page=100")
    jobs = page["jobs"]
    if len(jobs) != page["total_count"] or not all(
        j["head_sha"] == source
        and j["run_id"] == run["id"]
        and j["status"] == "completed"
        for j in jobs
    ):
        return set()
    tested = rev
    if pr:
        checkout = next(
            (
                j
                for j in jobs
                if j["name"] == "Change unit is archived"
                and j["conclusion"] == "success"
            ),
            None,
        )
        if not checkout:
            return set()
        # The runs API exposes the PR head. GitHub expands the tested SHA
        # in the existing manifest step and in actual Mini waiter names.
        revisions = {
            match[1]
            for step in checkout["steps"]
            if step["conclusion"] == "success"
            and (
                match := re.fullmatch(
                    r"Resolve immutable PR change manifest ([0-9a-f]{40})", step["name"]
                )
            )
        }
        revisions.update(
            match[1]
            for j in jobs
            if (
                match := re.fullmatch(
                    r"Mini (?:iOS|desktop|archive) #[0-9]+ ([0-9a-f]{40}) (?:true|false)",
                    j["name"],
                )
            )
        )
        if len(revisions) != 1:
            return set()
        tested = revisions.pop()
        commit = api(f"git/commits/{tested}")
        if [p["sha"] for p in commit["parents"]] != parents or commit["tree"][
            "sha"
        ] != git("rev-parse", rev + "^{tree}"):
            return set()
    return successes(jobs, tested)


def verified(rev, parents, head):
    done = set()
    matched_pr = False
    # A failed prior push can still have passed independent suites. Never
    # let the current run prove itself or trust an obsolete CI definition.
    if rev != head and git(
        "diff",
        "--name-only",
        rev,
        head,
        "--",
        ".github",
        "scripts/ci_*",
        "scripts/mini_ios",
    ):
        return done, matched_pr
    sources = []
    if rev != head:
        sources.append(("push", rev, "&branch=develop"))
    if len(parents) == 2:
        sources.append(("pull_request", parents[1], ""))
    for event, sha, branch in sources:
        try:
            runs = api(f"{WORKFLOW}?event={event}&head_sha={sha}{branch}&per_page=1")[
                "workflow_runs"
            ]
            if runs and runs[0]["event"] == event:
                passed = evidence(runs[0], rev, parents)
                if event == "pull_request":
                    matched_pr = bool(passed)
                done.update(passed)
        except ERRORS as exc:
            print(
                f"::warning::Cannot verify {event} {sha}: {type(exc).__name__}. Keeping affected checks."
            )
    return done, matched_pr


def required(paths, package_paths):
    decision = scope.classify_changed_paths(paths)
    needed = {k for k, v in decision.as_dict().items() if v}
    if "backend_tests" in needed:
        needed.remove("backend_tests")
        needed.update(SHARDS)
    if scope.needs_windows_smoke(decision, package_paths):
        needed.add("windows_smoke")
    if "desktop" in needed:
        needed.add("mac26")
    return needed | {"tooling"}


def plan(base, head):
    """Walk newest first so older successes cannot cover subsequent changes."""
    if not base or not scope.develop_diff_base(Path.cwd(), base, head):
        return ALL, False
    chain = git(
        "rev-list", "--first-parent", "--parents", f"{base}..{head}"
    ).splitlines()
    changes = []
    for line in chain:
        rev, *parents = line.split()
        paths, packages = scope._git_touched_paths(Path.cwd(), parents[0], rev)
        changes.append((rev, parents, paths, packages))
    pending = set()
    covered = set()
    safe = True
    with ThreadPoolExecutor(4) as pool:
        results = pool.map(lambda item: verified(item[0], item[1], head), changes)
        for (rev, parents, paths, packages), (done, matched_pr) in zip(
            changes, results, strict=True
        ):
            if len(parents) == 2 and not matched_pr:
                # If develop moved while the PR was open, retest both sides
                # of the integration, not only the feature branch's files.
                common = git("merge-base", *parents)
                if common != parents[0]:
                    delta, extra = scope._git_touched_paths(
                        Path.cwd(), common, parents[0]
                    )
                    paths += delta
                    packages += extra
            safe &= not any(protected(p) for p in paths)
            needed = required(paths, packages)
            covered.update(done)
            pending.update(needed - covered)
            print(
                rev,
                "required",
                sorted(needed),
                "verified",
                sorted(done),
                "outstanding",
                sorted(pending),
            )
    return pending, safe


def main():
    """Emit develop-only flags. Unknown history must still run all suites."""
    try:
        pending, safe = plan(os.environ["DEVELOP_BASE"], os.environ["GITHUB_SHA"])
    except ERRORS as exc:
        print(
            f"::warning::Cannot establish develop range ({type(exc).__name__}), running all checks"
        )
        pending, safe = ALL, False
    shards = [i for i in range(1, 7) if f"shard_{i}" in pending]
    outputs = {key: key in pending for key in scope.SCOPE_KEYS}
    outputs.update(scope.candidate_packages([]))
    outputs.update(
        backend_tests=bool(shards),
        repo_contracts=bool({"repo_contracts", "eval_tests"} & pending),
        ios_test=bool({"ios_test", "ios_journey"} & pending),
        windows_smoke="windows_smoke" in pending,
        tooling="tooling" in pending,
        mac26="mac26" in pending,
        mac_reused="desktop" in pending and "mac26" not in pending,
        mini_safe=safe,
    )
    # A direct docs-only push still runs tooling, but needs no IM server.
    before = os.environ.get("PUSH_BEFORE", "")
    docs_only = False
    if before and pending == {"tooling"} and re.fullmatch("[0-9a-f]{40}", before):
        try:
            paths, _ = scope._git_touched_paths(
                Path.cwd(), before, os.environ["GITHUB_SHA"]
            )
            docs_only = bool(paths) and all(
                p.startswith("docs/") or p.endswith(".md") for p in paths
            )
        except ERRORS:
            pass
    outputs["smoke"] = not docs_only
    scope._write_github_output(Path(os.environ["GITHUB_OUTPUT"]), outputs)
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        print("shards=" + json.dumps(shard_matrix(shards or range(1, 7))), file=out)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
        print(
            "### develop 合入检查\n待验证项目 "
            + (", ".join(sorted(pending)) or "仅核心冒烟测试"),
            file=out,
        )


if __name__ == "__main__":
    main()
