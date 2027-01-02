"""Reuse must identify the tested tree and carry unfinished checks forward."""

import json
from pathlib import Path

import pytest
import yaml

from scripts import ci_develop as d

REPO = "owner/repo"
SHA = "a" * 40


def job(name, conclusion="success"):
    label, step = d.PAYLOAD.get(
        name, ("ubuntu-latest", "Wait for authenticated Mini result v3")
    )
    return dict(
        name=name,
        id=2,
        run_id=1,
        head_sha=SHA,
        status="completed",
        labels=[label],
        conclusion=conclusion,
        steps=[dict(name=step, conclusion=conclusion)],
    )


def test_coverage_requires_actual_platform_payload():
    jobs = [job(n) for n in d.PAYLOAD]
    assert d.successes(jobs, SHA) == d.ALL - {"ios_journey"}
    for j in jobs:
        j["steps"][0]["conclusion"] = "skipped"
    assert d.successes(jobs, SHA) == set()
    jobs = [job(d.SHARDS["shard_1"]), job(d.SHARDS["shard_2"], "failure")]
    assert d.successes(jobs, SHA) == {"shard_1"}
    jobs[0]["labels"] = ["windows-2025"]
    assert not d.successes(jobs, SHA)


def test_mini_is_not_proof_of_failed_cloud_result():
    jobs = [job(f"Mini iOS #99 {SHA} true"), job("iOS test", "skipped")]
    assert d.successes(jobs, SHA) == {"ios_test", "ios_journey"}
    assert not d.successes(jobs, "b" * 40)
    jobs[1]["conclusion"] = "failure"
    assert not d.successes(jobs, SHA)
    jobs[1] = job("iOS test")
    assert d.successes(jobs, SHA) == {"ios_test"}


@pytest.mark.parametrize(
    "change",
    [
        "matching",
        "wrong_tree",
        "moved_base",
        "wrong_head",
        "cancelled",
        "missing",
        "missing_sha",
        "partial",
        "wrong_repo",
    ],
)
def test_pr_attestation(monkeypatch, change):
    monkeypatch.setenv("GITHUB_REPOSITORY", REPO)
    parents = ["b" * 40, SHA]
    repo = dict(full_name=REPO)
    run = dict(
        id=1,
        event="pull_request",
        repository=repo,
        head_repository=repo,
        path=".github/workflows/ci.yml",
        head_sha=SHA,
        status="completed",
        conclusion="success",
    )
    checkout = job("Change unit is archived")
    shard = job(d.SHARDS["shard_1"])
    page = dict(total_count=2, jobs=[checkout, shard])
    commit = dict(tree={"sha": "tree"}, parents=[dict(sha=p) for p in parents])
    tested = "c" * 40
    if change == "wrong_tree":
        commit["tree"]["sha"] = "other"
    if change == "moved_base":
        commit["parents"][0]["sha"] = "d" * 40
    if change == "wrong_head":
        shard["head_sha"] = "e" * 40
    if change == "wrong_repo":
        run["head_repository"] = dict(full_name="fork/repo")
    if change == "cancelled":
        run["conclusion"] = "cancelled"
    if change == "missing":
        page["total_count"] = 3
    if change == "partial":
        run["conclusion"] = "failure"
    monkeypatch.setattr(
        d, "api", lambda path: commit if path == "git/commits/" + tested else page
    )
    monkeypatch.setattr(d, "git", lambda *_: "tree")
    if change != "missing_sha":
        checkout["steps"][0]["name"] = "Resolve immutable PR change manifest " + tested
    assert d.evidence(run, "merge", parents) == (
        {"shard_1"} if change in ("matching", "partial") else set()
    )


def test_cumulative_history_preserves_only_missing_jobs(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)

    def commit(path):
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("changed")
        d.git("add", ".")
        d.git(
            "-c",
            "user.name=test",
            "-c",
            "user.email=a@b.test",
            "commit",
            "-qm",
            "update",
        )
        return d.git("rev-parse", "HEAD")

    d.git("init", "-q")
    base = commit("README.md")
    old = commit("pnpm-lock.yaml")
    head = commit("docs/note.md")
    proof = {old: d.ALL - {"ios_archive", "shard_3"}, head: set()}
    monkeypatch.setattr(d, "verified", lambda rev, *a: (proof[rev], False))
    pending, _ = d.plan(base, head)
    assert pending == {"tooling", "ios_archive", "shard_3"}
    assert d.plan(old, head)[0] == {"tooling"}
    assert d.plan("", head) == (d.ALL, False)
    proof[head] = d.ALL
    assert d.plan(base, head)[0] == set()
    monkeypatch.setenv("GITHUB_SHA", head)
    monkeypatch.setenv("PUSH_BEFORE", old)
    monkeypatch.setenv("DEVELOP_BASE", old)
    monkeypatch.setenv("GITHUB_OUTPUT", "out")
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", "summary")
    proof[head] = set()
    d.main()
    assert "smoke=false" in Path("out").read_text()
    assert "desktop=false" in Path("out").read_text()


def test_pr_keeps_parallel_tooling_and_push_only_smoke():
    jobs = yaml.safe_load(Path(".github/workflows/ci.yml").read_text())["jobs"]
    assert "needs" not in jobs["tooling"]
    assert jobs["develop-tooling"]["steps"] == jobs["tooling"]["steps"]
    for name in ("develop-tooling", "develop-smoke"):
        assert "github.event_name == 'push'" in jobs[name]["if"]
        assert "refs/heads/develop" in jobs[name]["if"]
    assert "selfhost-bootstrap.test.ts" in jobs["develop-smoke"]["steps"][-1]["run"]
    assert "ci_develop" not in jobs["tooling"]["if"]
    assert "pull_request" in jobs["desktop-candidate"]["if"]


def test_shard_selection(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    for key, val in dict(
        GITHUB_SHA=SHA,
        DEVELOP_BASE="base",
        GITHUB_OUTPUT="out",
        GITHUB_STEP_SUMMARY="summary",
    ).items():
        monkeypatch.setenv(key, val)
    monkeypatch.setattr(d, "plan", lambda *a: ({"shard_2", "desktop"}, True))
    d.main()
    o = dict(l.split("=", 1) for l in Path("out").read_text().splitlines())
    assert json.loads(o["shards"]) == [{"shard": 2}]
    assert o["backend_tests"] == o["mac_reused"] == "true" and o["mac26"] == "false"


def test_merge_after_base_advanced_covers_both_sides(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)

    def commit(name):
        p = Path(name)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.touch()
        d.git("add", ".")
        d.git("commit", "-qm", "change")
        return d.git("rev-parse", "HEAD")

    d.git("init", "-q", "-b", "develop")
    d.git("config", "user.name", "test")
    d.git("config", "user.email", "test@example.org")
    commit("README.md")
    d.git("checkout", "-qb", "topic")
    commit("src/IM/frontend/src/test.ts")
    d.git("checkout", "-q", "develop")
    base = commit("src/IM/ios/NanoIM/Controller.swift")
    d.git("merge", "--no-ff", "-qm", "merge", "topic")
    monkeypatch.setattr(d, "api", lambda *_: (_ for _ in ()).throw(OSError()))
    pending, _ = d.plan(base, d.git("rev-parse", "HEAD"))
    assert {"frontend", "ios_test", "ios_archive"} <= pending


def test_missing_installer_cannot_launder_platform_checks():
    jobs = [
        job(d.CHECKS["desktop"]),
        job("windows-candidate / build", "failure"),
        job(d.MAC["mac26"][1]),
        job("desktop-candidate / macos-arm64", "cancelled"),
    ]
    assert d.successes(jobs, SHA) == set()


def test_parallel_windows_host_checks_gate_desktop_reuse():
    jobs = [job(d.CHECKS["desktop"]), job("desktop-candidate / windows-x64")]
    for outcome in ("failure", "cancelled", "skipped"):
        host = job("desktop-candidate / windows-host", outcome)
        assert "desktop" not in d.successes([*jobs, host], SHA)
    assert "desktop" in d.successes(
        [*jobs, job("desktop-candidate / windows-host")], SHA
    )


def test_all_partial_backend_matrices_cover_exactly_requested_partitions():
    for mask in range(64):
        missing = [n for n in range(1, 7) if mask & (1 << (n - 1))]
        matrix = d.shard_matrix(missing)
        assert len(matrix) <= 3
        assert sorted(n for row in matrix for n in row.values()) == missing
        assert all("shard" in row for row in matrix)


def test_reuse_requires_both_shards_on_the_right_runner():
    jobs = []
    for first, second in d.PAIRS:
        entry = job(d.SHARDS[f"shard_{first}"])
        entry["name"] += f" + ({second}/6)"
        entry["steps"].append(
            dict(name=f"Companion shard {second}/6", conclusion="success")
        )
        jobs.append(entry)
    assert d.successes(jobs, SHA) == set(d.SHARDS) | {"eval_tests"}
    for invalid in ("failure", "skipped"):
        jobs[0]["steps"][1]["conclusion"] = invalid
        assert not d.successes(jobs[:1], SHA)
    jobs[0]["steps"][1]["conclusion"] = "success"
    jobs[0]["labels"] = ["windows-2025"]
    assert not d.successes(jobs[:1], SHA)


def test_deferred_mini_needs_both_verified_receipt_and_coverage():
    jobs = [job(f"Mini iOS #99 {SHA} true"), job("iOS test", "skipped")]
    jobs[0]["steps"].append(
        dict(name="Acknowledge asynchronous Mini dispatch", conclusion="success")
    )
    assert not d.successes(jobs, SHA)
    for name, step in [
        ("Verify asynchronous Mini results", "Verify asynchronous Mini results"),
        ("Mac CI coverage", "Require completed checks for every selected Mac lane"),
    ]:
        assert not d.successes(jobs, SHA)
        jobs.append(job(name))
        jobs[-1]["steps"][0]["name"] = step
    assert d.successes(jobs, SHA) == {"ios_test", "ios_journey"}
    jobs[-1]["conclusion"] = "failure"
    assert not d.successes(jobs, SHA)
