"""Exercise the production size gate on real Git trees and Actions payloads."""

import json
from pathlib import Path
import subprocess

import pytest
import yaml

from scripts import check_source_size as gate

ROOT = Path(__file__).resolve().parents[2]
LEGACY = "apps/desktop/src/local_im.rs"
CORE = "apps/node/src/main.ts"
CHECK = "scripts/check_source_size.py"


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def write(path, count, end=b"\n"):
    file = Path(path)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(b"// comment\n\n" + b"x\n" * (count - 3) + b"x" + end)


def commit():
    git("add", "-A")
    git("commit", "-qm", "snapshot", "--allow-empty")
    return git("rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    for key in (
        "GITHUB_ACTIONS",
        "GITHUB_EVENT_NAME",
        "GITHUB_EVENT_PATH",
        "GITHUB_SHA",
    ):
        monkeypatch.delenv(key, raising=False)
    git("init", "-q", "-b", "develop")
    git("config", "user.name", "Size check")
    git("config", "user.email", "test@example.test")
    write(LEGACY, 950)
    write(CORE, 800)
    anchor = commit()
    monkeypatch.setattr(gate, "ANCHOR", anchor)
    git("update-ref", "refs/remotes/origin/develop", anchor)
    return anchor


def action(monkeypatch, event, **payload):
    path = Path(".git/event.json").resolve()
    path.write_text(json.dumps(payload))
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("GITHUB_EVENT_NAME", event)
    monkeypatch.setenv("GITHUB_EVENT_PATH", str(path))
    monkeypatch.setenv("GITHUB_SHA", git("rev-parse", "HEAD"))
    return gate.main([])


def test_ci_checks_source_size_in_full_checkout_on_both_tooling_routes():
    jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    job = jobs["tooling"]
    assert (
        job["if"] == "github.event_name != 'push' || github.ref != 'refs/heads/develop'"
    )
    assert not {"needs", "continue-on-error"}.intersection(job)
    develop = jobs["develop-tooling"]
    assert develop["needs"] == "changes"
    assert develop["if"] == (
        "github.event_name == 'push' && github.ref == 'refs/heads/develop' "
        "&& needs.changes.outputs.tooling == 'true'"
    )
    assert "continue-on-error" not in develop
    assert develop["steps"] == job["steps"]
    assert job["steps"][0]["with"]["fetch-depth"] == 0
    assert {"name": "生产源码行数与职责拆分", "run": f"python3 {CHECK}"} in job["steps"]


def test_worktree_includes_staged_dirty_and_untracked(repo, capsys):
    write(CORE, 801, b"")
    write(LEGACY, 951)
    write("new path/手写.tsx", 801)
    git("add", "new path")
    write("GeneratedFeature.swift", 801)
    write("generated_manual.rs", 801)
    write("small.ts", 800)
    assert gate.main([]) == 1
    out = capsys.readouterr().out
    for name in (
        CORE,
        "new path/手写.tsx",
        "GeneratedFeature.swift",
        "generated_manual.rs",
    ):
        assert f"{name}:801" in out
    assert "small.ts" not in out
    assert "存量" in out and "950" in out and "951" in out
    for advice in ("独立职责", "接口", "回归", "压行", "删注释", "杂项"):
        assert advice in out


def test_existing_debt_can_grow_but_not_transfer(repo, capsys):
    write(LEGACY, 951)
    assert gate.main([]) == 0
    base = commit()
    git("mv", LEGACY, "renamed.rs")
    write("copied.rs", 951)
    head = commit()
    assert gate.main(["--base", base, "--head", head]) == 1
    out = capsys.readouterr().out
    assert "renamed.rs:801" in out and "copied.rs:801" in out
    Path("renamed.rs").unlink()
    Path("copied.rs").unlink()
    assert gate.main(["--base", base]) == 0


def test_push_uses_before_not_last_parent_or_only_anchor(repo, monkeypatch):
    write(LEGACY, 790)
    base = commit()
    write(LEGACY, 801)
    commit()
    head = commit()
    assert (
        action(monkeypatch, "push", ref="refs/heads/develop", before=base, after=head)
        == 1
    )
    # Same final tree, but the original push started above 800. No history walk.
    assert (
        action(monkeypatch, "push", ref="refs/heads/develop", before=repo, after=head)
        == 0
    )


def test_first_main_import_only(repo, monkeypatch):
    write(LEGACY, 750)
    old = commit()
    write(CHECK, 5)
    write(LEGACY, 900)
    head = commit()
    assert (
        action(monkeypatch, "push", ref="refs/heads/main", before=old, after=head) == 0
    )
    assert (
        action(monkeypatch, "push", ref="refs/heads/develop", before=old, after=head)
        == 1
    )
    write(LEGACY, 700)
    base = commit()
    write(LEGACY, 900)
    head = commit()
    assert (
        action(monkeypatch, "push", ref="refs/heads/main", before=base, after=head) == 1
    )


def test_anchor_catches_already_oversize_core_and_new_branch(repo, monkeypatch):
    write(CORE, 801)
    base = commit()
    head = commit()
    assert action(monkeypatch, "workflow_dispatch", ref="refs/heads/develop") == 1
    assert (
        action(monkeypatch, "push", ref="refs/heads/develop", before=base, after=head)
        == 1
    )
    assert (
        action(
            monkeypatch,
            "push",
            ref="refs/heads/develop",
            before="0" * 40,
            after=head,
            created=True,
        )
        == 1
    )


def test_pr_and_queue_check_combined_tree_against_event_base(repo, monkeypatch):
    write(LEGACY, 799)
    commit()
    git("branch", "topic")
    path = Path(LEGACY)
    path.write_bytes(b"top\n" + path.read_bytes())
    base = commit()
    git("switch", "-q", "topic")
    path.write_bytes(path.read_bytes() + b"bottom\n")
    commit()
    git("switch", "-q", "develop")
    git("merge", "-q", "--no-edit", "topic")
    head = git("rev-parse", "HEAD")
    git("update-ref", "refs/remotes/origin/develop", head)
    assert (
        action(
            monkeypatch,
            "pull_request",
            pull_request={"base": {"ref": "develop", "sha": base}},
        )
        == 1
    )
    group = {"base_ref": "refs/heads/develop", "base_sha": base, "head_sha": head}
    assert action(monkeypatch, "merge_group", merge_group=group) == 1
    assert (
        action(monkeypatch, "merge_group", merge_group={**group, "head_sha": base}) == 2
    )
    assert (
        action(
            monkeypatch,
            "pull_request",
            pull_request={"base": {"ref": "develop", "sha": repo}},
        )
        == 2
    )


def test_unchanged_or_smaller_files_pass_in_ci(repo, monkeypatch):
    write(LEGACY, 940)
    head = commit()
    target = {"ref": "develop", "sha": repo}
    assert action(monkeypatch, "pull_request", pull_request={"base": target}) == 0
    group = {"base_ref": "refs/heads/develop", "base_sha": repo, "head_sha": head}
    assert action(monkeypatch, "merge_group", merge_group=group) == 0
    assert action(monkeypatch, "workflow_dispatch", ref="refs/heads/develop") == 0


def test_missing_or_invalid_evidence_fails_closed(repo, monkeypatch):
    for base in ("0" * 40, "1" * 40, repo, ""):
        assert (
            action(monkeypatch, "push", ref="refs/heads/main", before=base, after=repo)
            == 2
        )
    assert action(monkeypatch, "push", before=repo) == 2
    assert action(monkeypatch, "pull_request") == 2


def test_classification_and_physical_lines(repo, capsys):
    for path in (
        "apps/desktop/src/generated_desktop_http.rs",
        "packages/product-contracts/src/intelligent-ui-catalog.ts",
        "src/IM/frontend/src/features/chat/interactive/types.ts",
        "src/IM/ios/NanoIM/App/ThreadCacheUITestFixture.swift",
        "apps/desktop/src/host_server/tests/session.rs",
        "apps/desktop/src/local_wire_tests.rs",
        "apps/node/tests/check.test.ts",
        "src/IM/ios/Tests/Chat.swift",
        "src/IM/frontend/src/chat.test.tsx",
    ):
        write(path, 901)
    Path("empty.swift").touch()
    Path("mixed.rs").write_bytes(b"#[cfg(test)]\r\n" + b"\r\n" * 799)
    assert gate.main([]) == 0
    assert LEGACY not in capsys.readouterr().out
    assert gate.main(["--report-all"]) == 0
    assert LEGACY in capsys.readouterr().out
    Path("mixed.rs").write_bytes(b"#[cfg(test)]\r\n" + b"\r\n" * 799 + b"x")
    Path("other_tests.rs").write_bytes(b"\r" * 801)
    write("src/IM/ios/Runtime/interactive-runtime.ts", 801)
    write("packages/foo/src/generated/catalog.ts", 801)
    assert gate.main([]) == 1
    out = capsys.readouterr().out
    for name in ("mixed.rs", "other_tests.rs", "interactive-runtime.ts", "catalog.ts"):
        assert name + ":801" in out


def test_local_invalid_source_is_not_silently_skipped(repo, tmp_path, monkeypatch):
    Path("bad.ts").write_bytes(b"\xff")
    assert gate.main([]) == 2
    Path("bad.ts").unlink()
    Path("link.ts").symlink_to(CORE)
    assert gate.main([]) == 2
    Path("link.ts").unlink()

    # Tracked file whose parent directory was replaced with a symlink must fail closed.
    write("sub/escape.ts", 5)
    git("add", "sub/escape.ts")
    target_dir = tmp_path.parent / f"{tmp_path.name}-outside"
    target_dir.mkdir()
    (target_dir / "escape.ts").write_text("export const x = 1;\n", encoding="utf-8")
    Path("sub/escape.ts").unlink()
    Path("sub").rmdir()
    Path("sub").symlink_to(target_dir, target_is_directory=True)
    assert gate.main([]) == 2
    Path("sub").unlink()
    git("rm", "-qf", "--cached", "sub/escape.ts")

    # Accessing the repo root itself via a symlink/alias path (analogous to Windows 8.3/junctions)
    # must NOT falsely reject regular production source files.
    alias = tmp_path.parent / f"{tmp_path.name}-alias"
    alias.symlink_to(tmp_path, target_is_directory=True)
    monkeypatch.chdir(alias)
    assert gate.main([]) == 0


def test_pr_rebuilt_after_base_advanced_checks_the_actual_combined_tree(
    repo, monkeypatch
):
    git("branch", "topic")
    write(LEGACY, 799)
    advanced = commit()
    git("switch", "-q", "topic")
    write(CORE, 799)
    topic = commit()
    git("switch", "-q", "develop")
    git("merge", "-q", "--no-commit", "--no-ff", "topic")
    commit()
    event = dict(base=dict(ref="develop", sha=repo), head=dict(sha=topic))
    assert action(monkeypatch, "pull_request", pull_request=event) == 0
    assert gate._event_refs()[0] == advanced
    # A file shrunk on develop is no longer grandfathered by the older event tree.
    write(LEGACY, 801)
    git("add", LEGACY)
    git("commit", "--amend", "--no-edit", "-q")
    assert action(monkeypatch, "pull_request", pull_request=event) == 1
    for invalid in [
        dict(event, head=dict(sha=advanced)),
        dict(event, base=dict(ref="develop", sha=topic)),
    ]:
        assert action(monkeypatch, "pull_request", pull_request=invalid) == 2
