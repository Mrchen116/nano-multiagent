"""Git-history regression and workflow wiring contracts for immutable PR CI diffs."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys

import yaml

from scripts.ci_pr_diff import load_manifest
from tests.contract import test_test_naming_and_size_contract as test_size_gate

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = REPO_ROOT / "scripts"
PR_DIFF_SCRIPT = SCRIPTS / "ci_pr_diff.py"
SCOPE_SCRIPT = SCRIPTS / "ci_change_scope.py"
ARCHIVE_SCRIPT = SCRIPTS / "check_change_unit_archived.py"
PARITY_SCRIPT = SCRIPTS / "check_platform_parity.py"
DESKTOP_SCRIPT = SCRIPTS / "check_desktop_acceptance.py"


def _git(repo: Path, *args: str) -> str:
    return subprocess.check_output(
        ["git", *args], cwd=repo, text=True, stderr=subprocess.STDOUT
    ).strip()


def _commit(repo: Path, files: dict[str, str], message: str) -> str:
    for rel, content in files.items():
        path = repo / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", message, "--allow-empty")
    return _git(repo, "rev-parse", "HEAD")


def _init_repo(repo: Path) -> str:
    _git(repo, "init", "-q", "-b", "develop")
    _git(repo, "config", "user.name", "CI Test")
    _git(repo, "config", "user.email", "ci@example.test")
    base = _commit(
        repo,
        {
            "README.md": "# base\n",
            "src/IM/frontend/src/composer.tsx": "export const composer = 1;\n",
            "apps/desktop/src/lib.rs": "pub fn boot() {}\n",
        },
        "init develop",
    )
    _git(repo, "update-ref", "refs/remotes/origin/develop", base)
    return base


def _clean_env(**overrides: str) -> dict[str, str]:
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("GITHUB_", "PR_", "NANO_", "CHANGE_MANIFEST"))
    }
    env.update(overrides)
    return env


def _run_py(
    script: Path, *args: str, cwd: Path | None = None, env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(script), *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=False,
        env=env if env is not None else _clean_env(),
    )


def _resolve_manifest(
    repo: Path, mp: Path, base_sha: str, head_sha: str, tested_sha: str
) -> subprocess.CompletedProcess[str]:
    return _run_py(
        PR_DIFF_SCRIPT,
        f"--repo-root={repo}",
        "--event-name=pull_request",
        "--base-ref=develop",
        f"--base-sha={base_sha}",
        f"--head-sha={head_sha}",
        f"--tested-sha={tested_sha}",
        f"--output={mp}",
    )


def _run_scope(repo: Path, mp: Path) -> dict[str, object]:
    res = _run_py(
        SCOPE_SCRIPT,
        f"--repo-root={repo}",
        "--event-name=pull_request",
        f"--change-manifest={mp}",
    )
    assert res.returncode == 0, res.stderr
    return json.loads(res.stdout)


def _run_mac(repo: Path, manifest_path: Path, out: Path, **extra: str) -> list[str]:
    env = _clean_env(
        GITHUB_EVENT_NAME="pull_request",
        CHANGE_MANIFEST=str(manifest_path),
        DESKTOP="true",
        PACKAGE_MAC="false",
        GREEN="true",
        MINI_DESKTOP="true",
        GITHUB_OUTPUT=str(out),
        **extra,
    )
    res = _run_py(SCRIPTS / "ci_mac.py", cwd=repo, env=env)
    assert res.returncode == 0, res.stderr
    return out.read_text().splitlines()


def test_post_merge_and_advancing_develop_preserve_exact_pr_scope_and_gates(
    tmp_path: Path, monkeypatch
) -> None:
    """Reproduces #947: PR CI rerun after merge must never collapse to 0 files."""
    d0 = _init_repo(tmp_path)
    _git(tmp_path, "checkout", "-qb", "fix/unarchived-multi-surface")
    pr_head = _commit(
        tmp_path,
        {
            "apps/im-server/src/unread.ts": "export const unread = true;\n",
            "src/IM/frontend/src/composer.tsx": "export const onPaste = pasteComposerFiles;\n",
            "src/IM/ios/NanoIM/Features/Chat/UnreadAnchor.swift": "struct UnreadAnchor {}\n",
            "tests/unit/test_oversized_new.py": "# line\n" * 405,
        },
        "feat: multi-surface unread change",
    )

    _git(tmp_path, "checkout", "-q", "develop")
    d1_base = _commit(tmp_path, {"docs/notes.md": "develop doc\n"}, "advance")
    _git(tmp_path, "merge", "-q", "--no-ff", "-m", "Merge PR #947", pr_head)
    merged = _git(tmp_path, "rev-parse", "HEAD")
    d_after = _commit(tmp_path, {"docs/later.md": "post-merge\n"}, "later develop")
    _git(tmp_path, "update-ref", "refs/remotes/origin/develop", d_after)
    _git(tmp_path, "checkout", "-q", "--detach", merged)

    # Confirm the old mutable origin/develop...HEAD diff collapses to 0 files.
    assert _git(tmp_path, "diff", "--name-only", "origin/develop...HEAD") == ""

    mp = tmp_path / "pr-manifest.json"
    res = _resolve_manifest(tmp_path, mp, d1_base, pr_head, merged)
    assert res.returncode == 0, res.stderr
    manifest = load_manifest(mp)
    assert (
        manifest.base_sha,
        manifest.head_sha,
        manifest.merge_base,
        manifest.tested_sha,
    ) == (d1_base, pr_head, d0, merged)
    assert set(manifest.changed_paths) == {
        "apps/im-server/src/unread.ts",
        "src/IM/frontend/src/composer.tsx",
        "src/IM/ios/NanoIM/Features/Chat/UnreadAnchor.swift",
        "tests/unit/test_oversized_new.py",
    }

    scope = _run_scope(tmp_path, mp)
    for key in (
        "repo_contracts",
        "backend_tests",
        "frontend",
        "desktop",
        "ios_test",
        "ios_archive",
    ):
        assert scope[key] is True
    assert scope["revisions"]["tested_sha"] == merged

    archive_res = _run_py(
        ARCHIVE_SCRIPT,
        f"--repo-root={tmp_path}",
        f"--change-manifest={mp}",
        "--head-ref=fix/unarchived-multi-surface",
    )
    assert archive_res.returncode == 1 and "No-Unit-Reason" in archive_res.stderr

    parity_res = _run_py(
        PARITY_SCRIPT,
        f"--repo-root={tmp_path}",
        f"--change-manifest={mp}",
        "--head-ref=fix/unarchived-multi-surface",
    )
    assert parity_res.returncode == 1 and "CLIENT_PARITY_MISSING" in parity_res.stderr

    desktop_res = _run_py(
        DESKTOP_SCRIPT,
        f"--change-manifest={mp}",
        cwd=tmp_path,
        env=_clean_env(GITHUB_HEAD_REF="fix/unarchived-multi-surface"),
    )
    assert desktop_res.returncode == 1 and "文件粘贴" in desktop_res.stderr

    monkeypatch.setattr(test_size_gate, "_REPO_ROOT", tmp_path)
    monkeypatch.setenv("NANO_CHANGE_MANIFEST", str(mp))
    assert (
        tmp_path / "tests/unit/test_oversized_new.py"
        in test_size_gate._new_test_files_vs_base()
    )


def test_synthetic_merge_with_newer_first_parent_never_pollutes_gates(
    tmp_path: Path,
) -> None:
    """Reproduces #953: newer develop commits in HEAD^1 must not invert parity or Mac scope."""
    _init_repo(tmp_path)
    _git(tmp_path, "checkout", "-qb", "unit/feat-1158-zoom")
    unit_dir = "docs/changes/archive/feat-1158-zoom"
    pr_head = _commit(
        tmp_path,
        {
            f"{unit_dir}/design.md": (
                "# feat-1158\n\n## 五端对齐矩阵\n\n"
                "| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |\n"
                "|---|---|---|---|\n"
                "| `Web` | `native-sync` | 同步缩放 | vitest |\n"
                "| `Desktop (macOS)` | `native-sync` | 菜单缩放 | cargo |\n"
                "| `Desktop (Windows)` | `native-sync` | 快捷键缩放 | cargo |\n"
                "| `iOS` | `platform-exempt` | 系统字号 | 无 |\n"
                "| `Node (macOS / Windows / Linux)` | `platform-exempt` | 无节点改动 | 无 |\n"
            ),
            "src/IM/frontend/src/features/settings/display-zoom.ts": "export const zoom = 1;\n",
            "apps/desktop/src/display_zoom.rs": "pub fn zoom() -> f64 { 1.0 }\n",
        },
        "feat(feat-1158): desktop and web zoom",
    )

    _git(tmp_path, "checkout", "-q", "develop")
    d1_base = _git(tmp_path, "rev-parse", "HEAD")
    d2_ci = _commit(
        tmp_path,
        {".github/workflows/ci.yml": "name: CI\n", "scripts/ci_mac.py": "# edit\n"},
        "fix(ci): unrelated develop CI update",
    )
    _git(tmp_path, "merge", "-q", "--no-ff", "-m", "Merge PR #953", pr_head)
    merged = _git(tmp_path, "rev-parse", "HEAD")
    assert _git(tmp_path, "rev-parse", f"{merged}^1") == d2_ci
    _git(tmp_path, "update-ref", "refs/remotes/origin/develop", merged)

    mp = tmp_path / "pr-953-manifest.json"
    assert _resolve_manifest(tmp_path, mp, d1_base, pr_head, merged).returncode == 0
    manifest = load_manifest(mp)
    assert ".github/workflows/ci.yml" not in manifest.changed_paths
    assert "scripts/ci_mac.py" not in manifest.changed_paths

    parity_res = _run_py(
        PARITY_SCRIPT,
        f"--repo-root={tmp_path}",
        f"--change-manifest={mp}",
        "--head-ref=unit/feat-1158-zoom",
    )
    assert parity_res.returncode == 0, parity_res.stderr

    scope = _run_scope(tmp_path, mp)
    assert scope["frontend"] is True and scope["desktop"] is True
    assert scope["ios_archive"] is False
    assert "mini_safe=true" in _run_mac(
        tmp_path,
        mp,
        tmp_path / "mac-out",
        PR_BASE=d1_base,
        PR_HEAD=pr_head,
        GITHUB_SHA=merged,
    )


def test_post_merge_commit_exemption_and_rename_protection(tmp_path: Path) -> None:
    """Commit-message exemptions and rename protection both survive post-merge reruns."""
    _init_repo(tmp_path)
    d1 = _commit(tmp_path, {".github/scripts/mini-wait.sh": "old\n"}, "add script")
    _git(tmp_path, "checkout", "-qb", "fix/css-tweak")
    (tmp_path / "docs").mkdir(exist_ok=True)
    _git(tmp_path, "mv", ".github/scripts/mini-wait.sh", "docs/example.md")
    pr_head = _commit(
        tmp_path,
        {"src/IM/frontend/src/composer.tsx": "export const composer = 2;\n"},
        "fix: web CSS tweak\n\nPlatform-Parity-Exempt: browser-only tweak",
    )
    _git(tmp_path, "checkout", "-q", "develop")
    _git(tmp_path, "merge", "-q", "--no-ff", "-m", "Merge fix", pr_head)
    merged = _git(tmp_path, "rev-parse", "HEAD")
    _git(tmp_path, "update-ref", "refs/remotes/origin/develop", merged)

    mp = tmp_path / "rename-manifest.json"
    assert _resolve_manifest(tmp_path, mp, d1, pr_head, merged).returncode == 0
    assert {".github/scripts/mini-wait.sh", "docs/example.md"} <= set(
        load_manifest(mp).changed_paths
    )
    assert (
        _run_py(
            PARITY_SCRIPT,
            f"--repo-root={tmp_path}",
            f"--change-manifest={mp}",
            "--head-ref=fix/css-tweak",
        ).returncode
        == 0
    )
    assert _run_mac(tmp_path, mp, tmp_path / "mac-rename") == [
        "mac15=false",
        "mac26=true",
        "mini_safe=false",
    ]


def test_fail_closed_and_fail_safe_on_missing_or_corrupt_manifest(
    tmp_path: Path,
) -> None:
    """Missing/invalid SHAs or corrupt manifests never silently turn PR gates empty."""
    d0 = _init_repo(tmp_path)
    assert (
        _resolve_manifest(tmp_path, tmp_path / "m.json", "develop", d0, d0).returncode
        == 1
    )

    corrupt = tmp_path / "corrupt.json"
    corrupt.write_text("{not-json", encoding="utf-8")
    scope = _run_scope(tmp_path, corrupt)
    assert all(
        scope[k]
        for k in ("backend_tests", "ios_archive", "package_mac", "windows_smoke")
    )
    for script, args in (
        (
            ARCHIVE_SCRIPT,
            (
                f"--repo-root={tmp_path}",
                f"--change-manifest={corrupt}",
                "--head-ref=fix/x",
            ),
        ),
        (
            PARITY_SCRIPT,
            (
                f"--repo-root={tmp_path}",
                f"--change-manifest={corrupt}",
                "--head-ref=fix/x",
            ),
        ),
        (DESKTOP_SCRIPT, (f"--change-manifest={corrupt}",)),
    ):
        assert _run_py(script, *args, cwd=tmp_path).returncode == 1
    assert _run_mac(tmp_path, corrupt, tmp_path / "mac-corrupt") == [
        "mac15=false",
        "mac26=true",
        "mini_safe=false",
    ]


def test_ci_workflow_wires_immutable_pr_manifest_across_all_gates() -> None:
    """ci.yml must build and share the immutable PR manifest in both changes and tooling."""
    workflow = yaml.load(
        (REPO_ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"),
        Loader=yaml.BaseLoader,
    )
    for job_name in ("changes", "tooling"):
        steps = workflow["jobs"][job_name]["steps"]
        step = next(s for s in steps if "scripts/ci_pr_diff.py" in s.get("run", ""))
        assert step["if"] == "github.event_name == 'pull_request'"
        assert step["env"]["PR_BASE_SHA"] == "${{ github.event.pull_request.base.sha }}"
        assert step["env"]["PR_HEAD_SHA"] == "${{ github.event.pull_request.head.sha }}"
        assert step["env"]["TESTED_SHA"] == "${{ github.sha }}"

    changes_steps = workflow["jobs"]["changes"]["steps"]
    for script in (
        "scripts/check_change_unit_archived.py",
        "scripts/ci_change_scope.py",
    ):
        step = next(s for s in changes_steps if script in s.get("run", ""))
        assert "--change-manifest" in step["run"] and "CHANGE_MANIFEST" in step["env"]
    assert (
        "CHANGE_MANIFEST"
        in next(s for s in changes_steps if s.get("id") == "mac")["env"]
    )

    tooling_steps = workflow["jobs"]["tooling"]["steps"]
    for script in (
        "scripts/check_platform_parity.py",
        "scripts/check_desktop_acceptance.py",
    ):
        step = next(s for s in tooling_steps if script in s.get("run", ""))
        assert "--change-manifest" in step["run"] and "CHANGE_MANIFEST" in step["env"]
    pytest_env = next(s for s in tooling_steps if "pytest" in s.get("run", ""))["env"]
    assert "NANO_CHANGE_MANIFEST" in pytest_env
    assert "github.event.pull_request.base.sha" in pytest_env["NANO_TEST_BASE_REF"]
    assert "origin/{0}" not in pytest_env["NANO_TEST_BASE_REF"].split("||")[0]
    assert "github.event.pull_request.head.sha" in pytest_env["NANO_TEST_HEAD_REF"]
