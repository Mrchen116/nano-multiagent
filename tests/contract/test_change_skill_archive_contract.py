"""Contracts for change-unit archive, closure artifacts, exemptions, and PR template."""

import shlex
import subprocess
import sys
from pathlib import Path

import pytest
import yaml


REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts/check_change_unit_archived.py"
PARITY_SCRIPT_PATH = REPO_ROOT / "scripts/check_platform_parity.py"


def _read(relative_path: str) -> str:
    return (REPO_ROOT / relative_path).read_text(encoding="utf-8")


def _run_archive_check(
    repo_root: Path,
    head_ref: str,
    *,
    base_ref: str = "",
    pr_body: str = "",
) -> subprocess.CompletedProcess[str]:
    cmd = [sys.executable, str(SCRIPT_PATH), "--head-ref", head_ref]
    if base_ref:
        cmd.extend(["--base-ref", base_ref])
    if pr_body:
        cmd.extend(["--pr-body", pr_body])
    return subprocess.run(
        cmd,
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=False,
    )


VALID_REVIEW_MD = (
    "# unit: Review\n\n"
    "## 范围与版本\n\n"
    "- 实际 `executed_base` / `validated_at`：`1111111` / `abcdef1`\n"
    "- 最终 `effective_base` / `effective_through`：`1111111` / `abcdef1`\n"
    "- 整体结论（`Approved` / `Changes Requested` / `Blocked (Inconclusive)`）：**Approved**\n\n"
    "## 审查结果\n\n"
    "| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |\n"
    "|---|---|---|---|\n"
    "| 核心实现与测试覆盖 | `change-code-review`（独立审查者） | pass | diff + pytest 全绿 |\n\n"
    "## 流程收口\n\n"
    "- 开放问题 / pending / inconclusive：无\n"
)


def _create_unit(
    repo_root: Path,
    scope: str,
    unit_dir: str,
    files: dict[str, str] | None = None,
    *,
    register_id: bool = True,
) -> Path:
    root = repo_root / "docs/changes"
    if scope != "active":
        root /= scope
    target = root / unit_dir
    target.mkdir(parents=True)
    payloads = (
        files
        if files is not None
        else {
            "spec.md": "# unit spec\n",
            "design.md": "# unit design\n",
            "design-review.md": "## Round 1\n\n### Verdict\n**Approved** — 0 CRITICAL / 0 WARNING\n",
            "review.md": VALID_REVIEW_MD,
        }
    )
    for name, content in payloads.items():
        (target / name).write_text(content, encoding="utf-8")
    if register_id:
        parts = unit_dir.split("-")
        reg = repo_root / "docs/changes/ids" / f"{parts[1]}.md"
        reg.parent.mkdir(parents=True, exist_ok=True)
        with reg.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(f"{unit_dir}\n")
    return target


def _git(repo_root: Path, *args: str) -> None:
    subprocess.run(
        ["git", *args],
        cwd=repo_root,
        check=True,
        capture_output=True,
        text=True,
    )


def _init_git_repo(
    repo_root: Path,
    initial_files: dict[str, str | bytes],
    *,
    base_branch: str = "develop",
    head_branch: str = "fix/sample",
) -> None:
    _git(repo_root, "init", "-b", base_branch)
    _git(repo_root, "config", "user.name", "Test User")
    _git(repo_root, "config", "user.email", "test@example.com")
    for rel, content in initial_files.items():
        path = repo_root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")
    _git(repo_root, "add", ".")
    _git(repo_root, "commit", "-m", "base commit")
    _git(repo_root, "checkout", "-b", head_branch)


def _commit_changes(
    repo_root: Path,
    updates: dict[str, str | bytes],
    message: str = "feature change",
    renames: list[tuple[str, str]] | None = None,
) -> None:
    for old_rel, new_rel in renames or []:
        new_path = repo_root / new_rel
        new_path.parent.mkdir(parents=True, exist_ok=True)
        _git(repo_root, "mv", old_rel, new_rel)
    for rel, content in updates.items():
        path = repo_root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")
    _git(repo_root, "add", "-A")
    _git(repo_root, "commit", "-m", message)


@pytest.fixture(params=["unit", "codex"])
def branch_prefix(request: pytest.FixtureRequest) -> str:
    return request.param


def test_unit_branch_passes_when_full_unit_is_archived(
    tmp_path: Path, branch_prefix: str
) -> None:
    _create_unit(tmp_path, "archive", "feat-501-cross-channel-session-controls")

    result = _run_archive_check(tmp_path, f"{branch_prefix}/feat-501")

    assert result.returncode == 0
    assert "(full) is archived" in result.stdout


@pytest.mark.parametrize("scope", ["active", "retired"])
def test_unit_branch_fails_when_unit_is_not_archived(
    tmp_path: Path, scope: str, branch_prefix: str
) -> None:
    _create_unit(tmp_path, scope, "feat-501-cross-channel-session-controls")

    result = _run_archive_check(tmp_path, f"{branch_prefix}/feat-501")

    assert result.returncode == 1
    assert scope in result.stderr
    assert "docs/changes/archive/" in result.stderr


def test_unit_branch_fails_when_unit_is_missing_or_duplicated(
    tmp_path: Path, branch_prefix: str
) -> None:
    missing = _run_archive_check(tmp_path, f"{branch_prefix}/feat-501")
    assert missing.returncode == 1
    assert "No change unit found" in missing.stderr

    unit_dir = "feat-501-cross-channel-session-controls"
    _create_unit(tmp_path, "active", unit_dir)
    _create_unit(tmp_path, "archive", unit_dir)
    dup = _run_archive_check(tmp_path, f"{branch_prefix}/feat-501")
    assert dup.returncode == 1
    assert "multiple locations" in dup.stderr


@pytest.mark.parametrize("kind", ["feat", "bugfix", "refactor", "perf", "chore"])
def test_unit_branch_with_suffix_extracts_unit_id(
    tmp_path: Path, branch_prefix: str, kind: str
) -> None:
    _create_unit(tmp_path, "archive", f"{kind}-503-test-quality")
    result = _run_archive_check(tmp_path, f"{branch_prefix}/{kind}-503-test-quality")
    assert result.returncode == 0
    assert "is archived" in result.stdout


@pytest.mark.parametrize(
    "branch",
    ["unit/unknown-1", "unit/refactor-oops", "codex/refactor-oops", "codex/refactor"],
)
def test_malformed_unit_branch_fails_instead_of_skipping(
    tmp_path: Path, branch: str
) -> None:
    result = _run_archive_check(tmp_path, branch)
    assert result.returncode == 1
    assert "Invalid unit branch" in result.stderr


def test_archived_unit_distinguishes_bugfix_lite_fast_close_and_full_artifacts(
    tmp_path: Path,
) -> None:
    _create_unit(
        tmp_path,
        "archive",
        "bugfix-801-lite",
        {"fix.md": "# fix\n", "review.md": VALID_REVIEW_MD},
    )
    lite = _run_archive_check(tmp_path, "unit/bugfix-801-lite")
    assert lite.returncode == 0
    assert "(bugfix-lite)" in lite.stdout

    for idx, header in enumerate(
        (
            "# bugfix-802: As-built Design\n",
            "# bugfix-861：事后设计记录\n> 本文在实现和复验后整理。\n",
            "# 快速开发后的实际设计\n",
        ),
        start=810,
    ):
        _create_unit(
            tmp_path,
            "archive",
            f"feat-{idx}-fast",
            {"spec.md": "# spec\n", "design.md": header, "review.md": VALID_REVIEW_MD},
        )
        res = _run_archive_check(tmp_path, f"unit/feat-{idx}-fast")
        assert res.returncode == 0
        assert "(fast-close)" in res.stdout

    _create_unit(
        tmp_path,
        "archive",
        "feat-820-missing-review",
        {
            "spec.md": "# spec\n",
            "design.md": "# design\n",
            "design-review.md": "## Round 1\n\n### Verdict\nApproved\n",
            "review.md": "   \n",
        },
    )
    missing_review = _run_archive_check(tmp_path, "unit/feat-820-missing-review")
    assert missing_review.returncode == 1
    assert "review.md" in missing_review.stderr


@pytest.mark.parametrize(
    ("review_text", "expect_pass"),
    [
        (
            "## Round 1\n\n### Verdict\n**Issues Found** — 1 WARNING\n\n"
            "## Round 2\n\n### Verdict\n**Approved** — 0 CRITICAL / 0 WARNING\n\n"
            "### 历史问题闭环\nRound 1 Issues Found 已关闭。\n",
            True,
        ),
        (
            "## Round 1\n\n| 字段 | 值 |\n|---|---|\n| Verdict | **Approved** |\n\n### Coverage\nok\n",
            True,
        ),
        (
            "## Round 1\n\n- **Approved · 0 CRITICAL / 0 WARNING**\n\n### Coverage\nok\n",
            True,
        ),
        (
            "## Round 1\n\n### Verdict\n**Issues Found** — 1 CRITICAL\n\n"
            "### Author Resolutions\n修复后待下轮 Approved。\n",
            False,
        ),
        (
            "## Round 1\n\n### Verdict\nNot Approved yet.\n",
            False,
        ),
    ],
)
def test_full_unit_design_review_last_round_verdict(
    tmp_path: Path, review_text: str, expect_pass: bool
) -> None:
    _create_unit(
        tmp_path,
        "archive",
        "feat-830-verdict",
        {
            "spec.md": "# spec\n",
            "design.md": "# design\n",
            "design-review.md": review_text,
            "review.md": VALID_REVIEW_MD,
        },
    )
    result = _run_archive_check(tmp_path, "unit/feat-830-verdict")
    assert result.returncode == (0 if expect_pass else 1)


def test_review_md_gate_accepts_official_template_waivers_and_findings_history(
    tmp_path: Path,
) -> None:
    design_with_negated_note = (
        "# feat-840: Design\n\n"
        "## 本次审查安排\n\n"
        "| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据 |\n"
        "|---|---|---|---|\n"
        "| 组 1 | 后端逻辑 | `change-code-review` | pytest |\n\n"
        "> 说明：本次不涉及模型上下文或前端界面，无需追加 `agent-context-review` 或 `frontend-experience-review`。\n"
    )
    review_with_history_and_waiver = (
        "# feat-840: Review\n\n"
        "## 范围与版本\n\n"
        "- 实际 `executed_base` / `validated_at`：`1111111` / `abcdef1`\n"
        "- 最终 `effective_base` / `effective_through`：`1111111` / `abcdef1`\n"
        "- 整体结论（`Approved` / `Changes Requested` / `Blocked (Inconclusive)`）：Approved\n\n"
        "## 审查结果\n\n"
        "| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |\n"
        "|---|---|---|---|\n"
        "| 后端逻辑 | `change-code-review`（独立审查者） | `pass` | pytest 12/12 |\n"
        "| 最终 delta-spec 校对 | `change-code-review`（`corrected-delta`） | `aligned` | canonical 契约一致 |\n"
        "| 契约无变更确认 | `change-code-review`（独立审查者） | `no spec delta` | 无产品契约变化 |\n"
        "| 真人收费 Key 实调 | `product-journey-review`（独立审查者） | `inconclusive` | "
        "隔离回显桩已验通；User-Waived: 用户明确授权由真人用个人 Key 合入前实测 |\n\n"
        "## Findings 与关闭\n\n"
        "| ID | 轮次 | 状态 | 说明 |\n"
        "|---|---|---|---|\n"
        "| R1-1 | Round 1 Changes Requested | fail -> closed | 已于 `abcdef1` 修复 |\n\n"
        "## 流程收口\n\n"
        "- 开放问题 / pending / inconclusive：无\n"
    )
    _create_unit(
        tmp_path,
        "archive",
        "feat-840-template-ok",
        {
            "spec.md": "# spec\n",
            "design.md": design_with_negated_note,
            "design-review.md": "## Round 1\n\n### Verdict\nApproved\n",
            "review.md": review_with_history_and_waiver,
        },
    )
    res = _run_archive_check(tmp_path, "unit/feat-840-template-ok")
    assert res.returncode == 0, res.stderr


@pytest.mark.parametrize(
    ("case_slug", "review_md", "expected_err"),
    [
        (
            "feat-841-no-version",
            "# Review\n\n## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n| A | code | pass | ok |\n",
            "missing version anchor",
        ),
        (
            "feat-842-no-table",
            "# Review\n\n- Reviewed HEAD: `abcdef1`\n\nAll tests passed.\n",
            "missing a structured review results Markdown table",
        ),
        (
            "feat-843-blocked-verdict",
            "# Review\n\n- `validated_at`: `abcdef1`\n"
            "- 整体结论（`Approved` / `Changes Requested` / `Blocked (Inconclusive)`）：**Blocked (Inconclusive)**\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n| A | code | pass | ok |\n",
            "blocking verdict",
        ),
        (
            "feat-844-unwaived-inconclusive",
            "# Review\n\n- `validated_at`: `abcdef1`\n- 整体结论：Approved\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n"
            "| 窄屏画面 | `frontend-experience-review` | `inconclusive` | 未启动测试服务 |\n",
            "unresolved/blocking judgment",
        ),
        (
            "feat-845-placeholder-waiver",
            "# Review\n\n- `validated_at`: `abcdef1`\n- 整体结论：Approved\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n"
            "| 窄屏画面 | `frontend-experience-review` | `inconclusive` | User-Waived: TBD |\n",
            "unresolved/blocking judgment",
        ),
        (
            "feat-846-partial-judgment",
            "# Review\n\n- `validated_at`: `abcdef1`\n- 整体结论：Approved\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n"
            "| 旅程 | `product-journey-review` | `pass`；真机 `inconclusive` | 仅跑本地 |\n",
            "unresolved/blocking judgment",
        ),
        (
            "feat-847-closure-open-inconclusive",
            "# Review\n\n- `validated_at`: `abcdef1`\n- 整体结论：Approved\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n| A | code | pass | ok |\n\n"
            "## 流程收口\n\n- 开放问题 / pending / inconclusive：无开放缺陷；真机窗口视觉过渡标记为 inconclusive\n",
            "closure field",
        ),
        (
            "feat-851-delta-mismatch-mixed",
            "# Review\n\n- `validated_at`: `abcdef1`\n- 整体结论：Approved\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n"
            "| 契约校对 | `change-code-review` | `pass`；`delta-mismatch` | 需修正 |\n",
            "unresolved/blocking judgment",
        ),
        (
            "feat-852-final-verdict-section-blocked",
            "# Review\n\n- `validated_at`: `abcdef1`\n\n## Final Verdict\n\n**Changes Requested**\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n| A | code | pass | ok |\n",
            "blocking verdict",
        ),
        (
            "feat-853-top-level-standalone-blocked",
            "# Review\n\n- `validated_at`: `abcdef1`\n\n### Verdict\n**Blocked (Inconclusive)**\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n| A | code | pass | ok |\n",
            "blocking verdict",
        ),
        (
            "feat-854-closure-standalone-blocked",
            "# Review\n\n- `validated_at`: `abcdef1`\n\n"
            "## 审查结果\n\n| 问题 | 能力 | 判断 | 证据 |\n|---|---|---|---|\n| A | code | pass | ok |\n\n"
            "## 流程收口\n\n**Blocked (Inconclusive)**\n",
            "blocking verdict",
        ),
    ],
)
def test_review_md_gate_rejects_unclosed_or_malformed_records(
    tmp_path: Path, case_slug: str, review_md: str, expected_err: str
) -> None:
    _create_unit(
        tmp_path,
        "archive",
        case_slug,
        {
            "spec.md": "# spec\n",
            "design.md": "# design\n",
            "design-review.md": "## Round 1\n\n### Verdict\nApproved\n",
            "review.md": review_md,
        },
    )
    res = _run_archive_check(tmp_path, f"unit/{case_slug}")
    assert res.returncode == 1
    assert expected_err in res.stderr


def test_review_md_gate_requires_selected_specialists_from_full_design(
    tmp_path: Path,
) -> None:
    design_md = (
        "# feat-848: Design\n\n"
        "## 本次审查安排\n\n"
        "| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据 |\n"
        "|---|---|---|---|\n"
        "| 组 1 | 契约与上下文 | `change-code-review` + `agent-context-review` | 出站日志 |\n"
        "| 组 2 | 真实旅程与界面 | `product-journey-review` + `frontend-experience-review` | 活栈 |\n"
    )
    _create_unit(
        tmp_path,
        "archive",
        "feat-848-missing-specialist",
        {
            "spec.md": "# spec\n",
            "design.md": design_md,
            "design-review.md": "## Round 1\n\n### Verdict\nApproved\n",
            "review.md": VALID_REVIEW_MD,
        },
    )
    missing = _run_archive_check(tmp_path, "unit/feat-848-missing-specialist")
    assert missing.returncode == 1
    assert "agent-context-review" in missing.stderr
    assert "product-journey-review" in missing.stderr
    assert "frontend-experience-review" in missing.stderr

    complete_review = (
        "# feat-848: Review\n\n"
        "- `validated_at`: `abcdef1`\n- 整体结论：Approved\n\n"
        "## 审查结果\n\n"
        "| 问题 | 能力与执行者 | 判断 | 决定性证据 |\n"
        "|---|---|---|---|\n"
        "| 契约与上下文 | `change-code-review` + `agent-context-review`（独立） | pass | 已读出站日志 |\n"
        "| 真实旅程与界面 | `product-journey-review` + `frontend-experience-review`（独立） | pass | 活栈实测+截图 |\n\n"
        "## 流程收口\n\n- 开放问题 / pending / inconclusive：无\n"
    )
    _create_unit(
        tmp_path,
        "archive",
        "feat-849-complete-specialist",
        {
            "spec.md": "# spec\n",
            "design.md": design_md,
            "design-review.md": "## Round 1\n\n### Verdict\nApproved\n",
            "review.md": complete_review,
        },
    )
    passed = _run_archive_check(tmp_path, "unit/feat-849-complete-specialist")
    assert passed.returncode == 0, passed.stderr


def test_non_unit_docs_only_and_chinese_paths_pass_but_runtime_assets_fail(
    tmp_path: Path,
) -> None:
    _init_git_repo(tmp_path, {"README.md": "hello\n"}, head_branch="docs/cleanup")
    _commit_changes(
        tmp_path, {"docs/research/中文说明.md": "内容\n", "README.md": "updated\n"}
    )
    docs_ok = _run_archive_check(tmp_path, "docs/cleanup", base_ref="develop")
    assert docs_ok.returncode == 0
    assert "docs-only" in docs_ok.stdout

    _commit_changes(
        tmp_path,
        {"packages/personal-assistant/assets/skills/demo/SKILL.md": "# changed\n"},
    )
    asset_blocked = _run_archive_check(tmp_path, "docs/cleanup", base_ref="develop")
    assert asset_blocked.returncode == 1
    assert "No-Unit-Reason" in asset_blocked.stderr


def test_archive_gate_blocks_missing_registry_on_unit_and_docs_only_prs(
    tmp_path: Path,
) -> None:
    _create_unit(tmp_path, "archive", "feat-910-no-registry", register_id=False)
    unit_res = _run_archive_check(tmp_path, "unit/feat-910-no-registry")
    assert unit_res.returncode == 1
    assert "UNIT_ID_REGISTRY_MISSING" in unit_res.stderr
    assert "scripts/change_unit_ids.py sync" in unit_res.stderr

    docs_repo = tmp_path / "docs-pr"
    docs_repo.mkdir()
    _init_git_repo(docs_repo, {"README.md": "hello\n"}, head_branch="docs/new-spec")
    _commit_changes(docs_repo, {"docs/changes/feat-911-spec-only/spec.md": "# spec\n"})
    docs_res = _run_archive_check(docs_repo, "docs/new-spec", base_ref="develop")
    assert docs_res.returncode == 1
    assert "UNIT_ID_REGISTRY_MISSING" in docs_res.stderr

    _commit_changes(docs_repo, {"docs/changes/ids/911.md": "feat-911-spec-only\n"})
    docs_ok = _run_archive_check(docs_repo, "docs/new-spec", base_ref="develop")
    assert docs_ok.returncode == 0, docs_ok.stderr


def test_non_unit_narrow_exemption_pass_and_threshold_rejections(
    tmp_path: Path,
) -> None:
    _init_git_repo(
        tmp_path,
        {
            "apps/im-server/src/a.ts": "export const a = 1;\n",
            "packages/product-contracts/src/c.ts": "export type C = string;\n",
        },
        base_branch="release/v1.0",
        head_branch="fix/typo",
    )
    _commit_changes(
        tmp_path,
        {
            "apps/im-server/src/a.ts": "export const a = 2;\n",
            "apps/im-server/tests/a.test.ts": "export const t = true;\n",
        },
    )

    no_reason = _run_archive_check(tmp_path, "fix/typo", base_ref="release/v1.0")
    assert no_reason.returncode == 1
    assert "No-Unit-Reason" in no_reason.stderr

    comment_only = _run_archive_check(
        tmp_path,
        "fix/typo",
        base_ref="release/v1.0",
        pr_body="<!-- No-Unit-Reason: 注释内示例 -->\n- No-Unit-Reason: TBD\n",
    )
    assert comment_only.returncode == 1

    valid = _run_archive_check(
        tmp_path,
        "fix/typo",
        base_ref="release/v1.0",
        pr_body="- No-Unit-Reason: 修复常量拼写并补单测\n",
    )
    assert valid.returncode == 0
    assert "narrow exemption" in valid.stdout

    # Exceeds 30 lines, adds feature file, touches product-contracts via rename, and binary.
    _commit_changes(
        tmp_path,
        {
            "apps/im-server/src/new_feature.ts": "\n".join(
                f"export const x{i} = {i};" for i in range(35)
            )
            + "\n",
            "apps/im-server/src/bin.dat": b"\x00\x01\x02\x03",
        },
        renames=[
            (
                "packages/product-contracts/src/c.ts",
                "packages/product-contracts/src/c_renamed.ts",
            )
        ],
    )
    exceeded = _run_archive_check(
        tmp_path,
        "fix/typo",
        base_ref="release/v1.0",
        pr_body="No-Unit-Reason: 试图绕过大改动\n",
    )
    assert exceeded.returncode == 1
    assert "exceed narrow exemption limit (2)" in exceeded.stderr
    assert "exceed narrow exemption limit (30)" in exceeded.stderr
    assert "Binary code file" in exceeded.stderr
    assert "New non-test code file" in exceeded.stderr
    assert "packages/product-contracts/" in exceeded.stderr


def test_raw_pr_template_never_triggers_unit_or_parity_exemptions(
    tmp_path: Path,
) -> None:
    raw_template = _read(".github/pull_request_template.md")
    assert "Change Unit" in raw_template
    assert "用户视角" in raw_template
    assert "Platform-Parity-Exempt:" not in raw_template

    _init_git_repo(
        tmp_path,
        {"src/IM/frontend/src/app.tsx": "export const app = 1;\n"},
        head_branch="fix/ui-bypass",
    )
    _commit_changes(
        tmp_path, {"src/IM/frontend/src/app.tsx": "export const app = 2;\n"}
    )

    archive_res = _run_archive_check(
        tmp_path, "fix/ui-bypass", base_ref="develop", pr_body=raw_template
    )
    assert archive_res.returncode == 1
    assert "Missing explicit non-placeholder 'No-Unit-Reason:" in archive_res.stderr

    parity_res = subprocess.run(
        [
            sys.executable,
            str(PARITY_SCRIPT_PATH),
            "--repo-root",
            str(tmp_path),
            "--base-ref",
            "develop",
            "--head-ref",
            "fix/ui-bypass",
            "--pr-body",
            raw_template,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert parity_res.returncode == 1
    assert "CLIENT_PARITY_MISSING" in parity_res.stderr


def test_ci_runs_archive_check_for_pull_requests() -> None:
    # BaseLoader preserves GitHub's YAML `on` key instead of parsing it as boolean.
    workflow = yaml.load(_read(".github/workflows/ci.yml"), Loader=yaml.BaseLoader)
    assert "pull_request" in workflow["on"]
    job = workflow["jobs"]["changes"]
    assert "needs" not in job
    assert (
        len(
            [
                s
                for s in job["steps"]
                if s.get("uses", "").startswith("actions/checkout")
            ]
        )
        == 1
    )
    assert job.get("continue-on-error", "false") == "false"
    checkout = next(
        item
        for item in job["steps"]
        if item.get("uses", "").startswith("actions/checkout")
    )
    assert checkout["with"]["fetch-depth"] == "0"
    assert "if" not in checkout
    manifest = next(
        item for item in job["steps"] if "scripts/ci_pr_diff.py" in item.get("run", "")
    )
    assert manifest["if"] == "github.event_name == 'pull_request'"
    assert "continue-on-error" not in manifest
    step = next(
        item
        for item in job["steps"]
        if "scripts/check_change_unit_archived.py" in item.get("run", "")
    )
    assert step["if"] == "github.event_name == 'pull_request'"
    assert "continue-on-error" not in step
    scope = next(s for s in job["steps"] if s.get("id") == "scope")
    assert (
        job["steps"].index(checkout)
        < job["steps"].index(manifest)
        < job["steps"].index(step)
        < job["steps"].index(scope)
    )
    assert "if" not in scope
    assert shlex.split(step["run"]) == [
        "python3",
        "scripts/check_change_unit_archived.py",
        "--change-manifest",
        "$CHANGE_MANIFEST",
        "--base-ref",
        "$GITHUB_BASE_REF",
        "--head-ref",
        "$GITHUB_HEAD_REF",
    ]
    assert step["env"]["GITHUB_BASE_REF"] == "${{ github.base_ref }}"
    assert step["env"]["GITHUB_HEAD_REF"] == "${{ github.head_ref }}"
    assert step["env"]["GITHUB_PR_BODY"] == "${{ github.event.pull_request.body }}"
    assert (
        step["env"]["CHANGE_MANIFEST"] == "${{ runner.temp }}/pr-change-manifest.json"
    )
    assert step.get("continue-on-error", "false") == "false"


def test_change_unit_id_registry_workflow_runs_unconditionally_on_all_prs() -> None:
    """Standalone registry check keeps a distinct check identity and never skips PRs."""
    workflow = yaml.load(
        (REPO_ROOT / ".github/workflows/change-unit-id-registry.yml").read_text(
            encoding="utf-8"
        ),
        Loader=yaml.BaseLoader,
    )
    triggers = workflow["on"]
    assert "pull_request" in triggers
    assert "merge_group" in triggers
    pr_trigger = triggers["pull_request"] or {}
    assert "paths" not in pr_trigger
    assert "paths-ignore" not in pr_trigger
    assert "branches" not in pr_trigger
    assert "branches-ignore" not in pr_trigger

    jobs = workflow["jobs"]
    assert list(jobs.keys()) == ["registry"]
    job = jobs["registry"]
    assert job["name"] == "Change unit ID registry"
    assert job["runs-on"] == "ubuntu-latest"
    assert "if" not in job
    steps = job["steps"]
    assert len(steps) == 2
    assert steps[0]["uses"] == "actions/checkout@v4"
    assert steps[0]["with"]["fetch-depth"] == "1"
    assert "if" not in steps[0]
    assert (
        steps[1]["run"].strip()
        == "python3 scripts/change_unit_ids.py check --tracked-only"
    )
    assert "if" not in steps[1]
    assert steps[1].get("continue-on-error", "false") == "false"
