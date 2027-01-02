"""Unit and real-Git merge simulations for Change Unit ID registry protection."""

from __future__ import annotations

import json
from pathlib import Path, PurePosixPath
import subprocess
import sys

import pytest

from scripts import change_unit_ids, docs_check


REPO_ROOT = Path(__file__).resolve().parents[2]
ARCHIVE_SCRIPT = REPO_ROOT / "scripts/check_change_unit_archived.py"

VALID_REVIEW = (
    "# review\n\n- `validated_at`: `abcdef1`\n- 整体结论：Approved\n\n"
    "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n"
    "| 核查 | `change-code-review` | pass | ok |\n\n"
    "## 流程收口\n\n- 开放问题 / pending / inconclusive：无\n"
)


def _git(
    repo: Path, *args: str, check: bool = True
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=repo,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=check,
    )


def _write_files(repo: Path, files: dict[str, str | bytes]) -> None:
    for rel, content in files.items():
        path = repo / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            with path.open("w", encoding="utf-8", newline="\n") as handle:
                handle.write(content)


def _init_repo(repo: Path) -> None:
    _git(repo, "init", "-b", "develop")
    _git(repo, "config", "user.name", "Test")
    _git(repo, "config", "user.email", "test@example.com")
    _write_files(
        repo,
        {
            ".gitignore": ".DS_Store\ndocs/changes/**/evidence/**/*.png\n",
            "README.md": "# base\n",
        },
    )
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", "base")


def _commit_unit_branch(
    repo: Path,
    branch: str,
    unit_dir: str,
    *,
    register: bool = True,
) -> None:
    _git(repo, "checkout", "-b", branch, "develop")
    files: dict[str, str | bytes] = {
        f"docs/changes/archive/{unit_dir}/fix.md": f"# {unit_dir}\n",
        f"docs/changes/archive/{unit_dir}/review.md": VALID_REVIEW,
    }
    _write_files(repo, files)
    if register:
        change_unit_ids.register_unit_id(repo, unit_dir)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", f"add {unit_dir}")


def _run_archive(repo: Path, head_ref: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(ARCHIVE_SCRIPT), "--head-ref", head_ref],
        cwd=repo,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )


@pytest.mark.parametrize(
    ("first_branch", "first_unit", "second_branch", "second_unit", "reg_file"),
    [
        (
            "codex/bugfix-1252-crewden-agent-knowledge",
            "bugfix-1252-crewden-agent-knowledge",
            "unit/bugfix-1252-sidebar-browser-bounds",
            "bugfix-1252-sidebar-browser-bounds",
            "docs/changes/ids/1252.md",
        ),
        (
            "unit/bugfix-1252-sidebar-browser-bounds",
            "bugfix-1252-sidebar-browser-bounds",
            "codex/bugfix-1252-crewden-agent-knowledge",
            "bugfix-1252-crewden-agent-knowledge",
            "docs/changes/ids/1252.md",
        ),
        (
            "unit/feat-1265-alpha",
            "feat-1265-alpha",
            "unit/bugfix-1265-beta",
            "bugfix-1265-beta",
            "docs/changes/ids/1265.md",
        ),
    ],
)
def test_duplicate_number_prs_trigger_git_add_add_conflict_and_block_bad_resolution(
    tmp_path: Path,
    first_branch: str,
    first_unit: str,
    second_branch: str,
    second_unit: str,
    reg_file: str,
) -> None:
    """Reproduces #1046/#1052 same-type AND cross-type global number add/add conflicts."""
    _init_repo(tmp_path)
    _commit_unit_branch(tmp_path, first_branch, first_unit)
    assert _run_archive(tmp_path, first_branch).returncode == 0
    _commit_unit_branch(tmp_path, second_branch, second_unit)
    assert _run_archive(tmp_path, second_branch).returncode == 0

    _git(tmp_path, "checkout", "develop")
    _git(tmp_path, "merge", "--no-ff", first_branch, "-m", f"Merge {first_branch}")

    conflict = _git(
        tmp_path,
        "merge",
        "--no-ff",
        second_branch,
        "-m",
        f"Merge {second_branch}",
        check=False,
    )
    assert conflict.returncode != 0
    combined = conflict.stdout + conflict.stderr
    assert "CONFLICT (add/add)" in combined
    assert reg_file in combined

    _git(tmp_path, "checkout", "--ours", reg_file)
    _git(tmp_path, "add", reg_file)
    _git(tmp_path, "commit", "-m", "bad manual conflict resolution")

    # Re-running the fast gate on the new resolution SHA immediately blocks merge.
    gate = _run_archive(tmp_path, second_branch)
    assert gate.returncode == 1
    assert "UNIT_ID_DUPLICATE" in gate.stderr
    assert "UNIT_ID_REGISTRY_MISMATCH" in gate.stderr

    tracked = docs_check.git_tracked_files(tmp_path)
    doc_codes = {p.code for p in docs_check.check_change_units(tmp_path, tracked)}
    assert doc_codes == {"UNIT_ID_DUPLICATE", "UNIT_ID_REGISTRY_MISMATCH"}


def test_distinct_unit_ids_merge_concurrently_without_conflict_or_rebase(
    tmp_path: Path,
) -> None:
    """Two concurrent PRs with distinct IDs merge cleanly without syncing develop."""
    _init_repo(tmp_path)
    _commit_unit_branch(
        tmp_path, "codex/bugfix-1253-worker-policy", "bugfix-1253-worker-policy"
    )
    _commit_unit_branch(
        tmp_path, "codex/bugfix-1254-team-connection", "bugfix-1254-team-connection"
    )

    _git(tmp_path, "checkout", "develop")
    _git(tmp_path, "merge", "--no-ff", "codex/bugfix-1253-worker-policy", "-m", "m1")
    second = _git(
        tmp_path,
        "merge",
        "--no-ff",
        "codex/bugfix-1254-team-connection",
        "-m",
        "m2",
        check=False,
    )
    assert second.returncode == 0, second.stdout + second.stderr
    assert change_unit_ids.validate_unit_id_registry(tmp_path) == []


def test_lifecycle_move_keeps_registry_stable(tmp_path: Path) -> None:
    _init_repo(tmp_path)
    _write_files(tmp_path, {"docs/changes/feat-200-move/spec.md": "# spec\n"})
    reg = change_unit_ids.register_unit_id(tmp_path, "docs/changes/feat-200-move")
    assert reg == PurePosixPath("docs/changes/ids/200.md")
    _git(tmp_path, "add", "-A")
    _git(tmp_path, "commit", "-m", "active unit")
    assert change_unit_ids.validate_unit_id_registry(tmp_path) == []

    (tmp_path / "docs/changes/archive").mkdir(parents=True, exist_ok=True)
    _git(
        tmp_path,
        "mv",
        "docs/changes/feat-200-move",
        "docs/changes/archive/feat-200-move",
    )
    _git(tmp_path, "commit", "-m", "archive unit")
    assert change_unit_ids.validate_unit_id_registry(tmp_path) == []
    assert (tmp_path / reg).read_bytes() == b"feat-200-move\n"


def test_validation_catches_all_six_error_codes_and_malformed_inputs(
    tmp_path: Path,
) -> None:
    _write_files(
        tmp_path,
        {
            "docs/changes/bad_dir/spec.md": "# bad\n",
            "docs/changes/feat-10-missing/spec.md": "# missing reg\n",
            "docs/changes/feat-11-right/spec.md": "# mismatch\n",
            "docs/changes/ids/11.md": "feat-11-wrong\n",
            "docs/changes/ids/12.md": "feat-12-orphan\n",
            "docs/changes/ids/13.md": b"\xff\xfe\x00",
            "docs/changes/ids/14.md": "feat-14-one\nfeat-14-two\n",
            "docs/changes/ids/nested/15.md": "feat-15-nested\n",
            "docs/changes/ids/feat-16.md": "feat-16-badname\n",
            "docs/changes/feat-17-a/spec.md": "# dup a\n",
            "docs/changes/archive/bugfix-17-b/spec.md": "# cross-type dup b\n",
            "docs/changes/archive/bugfix-1252-crewden-agent-knowledge/fix.md": "# ok\n",
            "docs/changes/archive/feat-1252-node-credential-privacy/spec.md": "# ok\n",
            "docs/changes/ids/1252.md": (
                "bugfix-1252-crewden-agent-knowledge\n"
                "feat-1252-node-credential-privacy\n"
            ),
        },
    )
    link = tmp_path / "docs/changes/ids/18.md"
    try:
        link.symlink_to("11.md")
    except OSError:
        pass

    problems = change_unit_ids.validate_unit_id_registry(tmp_path)
    codes = {p.code for p in problems}
    assert codes == {
        "UNIT_NAME",
        "UNIT_ID_DUPLICATE",
        "UNIT_ID_REGISTRY_INVALID_FILE",
        "UNIT_ID_REGISTRY_MISSING",
        "UNIT_ID_REGISTRY_MISMATCH",
        "UNIT_ID_REGISTRY_ORPHAN",
    }
    assert all("1252" not in str(p.path) and "1252" not in p.message for p in problems)
    invalid_paths = {
        str(p.path) for p in problems if p.code == "UNIT_ID_REGISTRY_INVALID_FILE"
    }
    assert "docs/changes/ids/13.md" in invalid_paths
    assert "docs/changes/ids/14.md" in invalid_paths
    assert "docs/changes/ids/nested/15.md" in invalid_paths
    assert "docs/changes/ids/feat-16.md" in invalid_paths


def test_cli_register_sync_gitignore_and_tracked_only_behavior(
    tmp_path: Path,
) -> None:
    _init_repo(tmp_path)
    _write_files(
        tmp_path,
        {
            "docs/changes/archive/feat-301-clean/spec.md": "# archived\n",
            "docs/changes/feat-301-clean/evidence/shot.png": b"png",
            "docs/changes/ids/.DS_Store": b"mac",
            "docs/changes/ids/999.md": "feat-999-stale\n",
        },
    )
    _git(
        tmp_path,
        "add",
        "docs/changes/archive/feat-301-clean/spec.md",
        "docs/changes/ids/999.md",
    )
    _git(tmp_path, "commit", "-m", "archived with stale orphan")

    _write_files(tmp_path, {"docs/changes/feat-302-new/spec.md": "# new\n"})

    reg_archived = change_unit_ids.register_unit_id(tmp_path, "feat-301-clean")
    assert (tmp_path / reg_archived).read_bytes() == b"feat-301-clean\n"

    with pytest.raises(ValueError, match="registry directory"):
        change_unit_ids.register_unit_id(tmp_path, "docs/changes/ids/302.md")
    reg = change_unit_ids.register_unit_id(tmp_path, "feat-302-new")
    assert (tmp_path / reg).read_bytes() == b"feat-302-new\n"

    _write_files(tmp_path, {"docs/changes/bugfix-302-other/spec.md": "# dup\n"})
    with pytest.raises(ValueError, match="multiple locations"):
        change_unit_ids.register_unit_id(tmp_path, "bugfix-302-other")
    (tmp_path / "docs/changes/bugfix-302-other/spec.md").unlink()
    (tmp_path / "docs/changes/bugfix-302-other").rmdir()

    _write_files(tmp_path, {"docs/changes/feat-303-new/spec.md": "# single dir\n"})
    _write_files(tmp_path, {"docs/changes/ids/303.md": "feat-303-old\n"})
    with pytest.raises(ValueError, match="refusing to overwrite"):
        change_unit_ids.register_unit_id(tmp_path, "feat-303-new")
    (tmp_path / "docs/changes/ids/303.md").unlink()

    res = change_unit_ids.sync_unit_id_registry(tmp_path)
    assert res == change_unit_ids.SyncResult(
        created=1, updated=0, removed=1, unchanged=2
    )
    assert change_unit_ids.main(["--repo-root", str(tmp_path), "check"]) == 0
    assert (
        change_unit_ids.main(["--repo-root", str(tmp_path), "check", "--tracked-only"])
        == 1
    )


def test_ids_directory_excluded_from_parity_and_matrix_discovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.syspath_prepend(str(REPO_ROOT / "scripts"))
    import check_platform_parity

    reg = _write_files_and_path(tmp_path, "docs/changes/ids/401.md", "feat-401-x\n")
    fake_design = _write_files_and_path(
        tmp_path, "docs/changes/ids/design.md", "# not a unit\n"
    )
    assert (
        check_platform_parity._find_unit_dir(tmp_path, "docs/ids-only", [str(reg)])
        is None
    )
    assert not docs_check._requires_platform_parity_matrix(fake_design, {fake_design})
    assert fake_design not in docs_check.maintained_markdown_sources({fake_design})


def test_cli_new_atomically_allocates_creates_dir_and_registers_id(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _init_repo(tmp_path)
    _write_files(tmp_path, {"docs/changes/archive/feat-500-old/spec.md": "# old\n"})
    state = tmp_path / ".git/nano-multiagent/change-unit-ids"

    def run(*a: str) -> int:
        return change_unit_ids.main(["--repo-root", str(tmp_path), *a])

    assert run("new", "feat", "Bad_Slug") == 1
    assert not (state / "last-number").exists()

    assert run("new", "feat", "auto-reg", "--json") == 0
    assert json.loads(capsys.readouterr().out) == {
        "unit_id": "feat-501",
        "unit_dir": "feat-501-auto-reg",
        "unit_path": "docs/changes/feat-501-auto-reg",
        "registry_path": "docs/changes/ids/501.md",
    }
    assert (tmp_path / "docs/changes/feat-501-auto-reg").is_dir()
    assert (tmp_path / "docs/changes/ids/501.md").read_bytes() == b"feat-501-auto-reg\n"
    assert (state / "last-number").read_text(encoding="utf-8") == "501\n"

    _write_files(tmp_path, {"docs/changes/ids/502.md": "feat-502-ext\n"})
    assert run("new", "bugfix", "skip-ids") == 0
    assert (
        tmp_path / "docs/changes/ids/503.md"
    ).read_bytes() == b"bugfix-503-skip-ids\n"
    (state / "last-number").write_text("510\n", encoding="utf-8")
    assert run("new", "chore", "after-lock") == 0
    assert (
        tmp_path / "docs/changes/ids/511.md"
    ).read_bytes() == b"chore-511-after-lock\n"

    (tmp_path / "docs/changes/ids/502.md").unlink()
    _write_files(
        tmp_path,
        {
            "docs/changes/ids/500.md": "feat-500-old\n",
            "docs/changes/feat-501-auto-reg/spec.md": "# s\n",
            "docs/changes/bugfix-503-skip-ids/spec.md": "# s\n",
            "docs/changes/chore-511-after-lock/spec.md": "# s\n",
        },
    )
    assert run("check") == 0


def _write_files_and_path(repo: Path, rel: str, content: str) -> docs_check.RepoPath:
    _write_files(repo, {rel: content})
    return docs_check.RepoPath(rel)
