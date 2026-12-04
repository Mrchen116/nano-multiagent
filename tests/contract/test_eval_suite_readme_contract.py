"""Contract tests enforcing the standardized 9-section README for evaluation suites.

New evaluation suites under `evals/<suite>/README.md` must document dataset shape,
official protocol/leaderboard, Nano product wiring deltas, an end-to-end case
walkthrough, experiment setup, comparability boundaries, and a wiring changelog.
Pre-existing unmigrated suites are tracked in a shrink-only allowlist so they can
migrate incrementally without blocking unrelated changes.
"""

from __future__ import annotations

from pathlib import Path
import re

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[2]
_EVALS_DIR = _REPO_ROOT / "evals"

_NON_BENCHMARK_DIRS = frozenset({"ui", "__pycache__"})

# Shrink-only allowlist of pre-existing suites pending migration to the 9-section contract.
# Never add new suites here; remove a suite as soon as its README adopts the contract.
_LEGACY_UNMIGRATED_SUITES = frozenset(
    {
        "agent_coordination",
        "halo",
        "intelligent-ui",
        "memory",
        "pa_disclosure_review",
        "spec_design_alignment",
    }
)

REQUIRED_EVAL_README_SECTIONS: tuple[str, ...] = (
    "## 1. 评测定位与目的",
    "## 2. 数据集结构与输入形态",
    "## 3. 官方评测逻辑与评分方式",
    "## 4. 官方评测结果 / 业界参考",
    "## 5. Nano 接线架构与产品差异",
    "## 6. 端到端单题走查示例",
    "## 7. Nano 实验设计与运行方式",
    "## 8. 对外可比性与 Nano 历史基线账本",
    "## 9. 接线与口径变更记录",
)


def _discover_suite_dirs() -> list[Path]:
    return sorted(
        path
        for path in _EVALS_DIR.iterdir()
        if path.is_dir()
        and not path.name.startswith(".")
        and path.name not in _NON_BENCHMARK_DIRS
    )


def _extract_h2_sections(markdown: str) -> list[tuple[str, str]]:
    """Return ordered `(heading_line, section_body)` pairs for all H2 sections."""
    matches = list(re.finditer(r"^## .+$", markdown, flags=re.MULTILINE))
    sections: list[tuple[str, str]] = []
    for idx, match in enumerate(matches):
        heading = match.group(0).strip()
        start = match.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(markdown)
        sections.append((heading, markdown[start:end].strip()))
    return sections


def _check_suite_readme(readme: Path) -> list[str]:
    errors: list[str] = []
    if not readme.is_file():
        return [f"{readme.relative_to(_REPO_ROOT)}: missing README.md"]
    text = readme.read_text(encoding="utf-8")
    sections = _extract_h2_sections(text)
    headings = [heading for heading, _ in sections]
    by_heading = dict(sections)

    missing = [req for req in REQUIRED_EVAL_README_SECTIONS if req not in by_heading]
    if missing:
        errors.append(
            f"{readme.relative_to(_REPO_ROOT)}: missing required section(s): {', '.join(missing)}"
        )
        return errors

    positions = [headings.index(req) for req in REQUIRED_EVAL_README_SECTIONS]
    if positions != sorted(positions):
        errors.append(
            f"{readme.relative_to(_REPO_ROOT)}: required H2 sections are out of canonical order"
        )

    for req in REQUIRED_EVAL_README_SECTIONS:
        if not by_heading[req]:
            errors.append(
                f"{readme.relative_to(_REPO_ROOT)}: section '{req}' must not be empty"
            )

    wiring_body = by_heading["## 5. Nano 接线架构与产品差异"]
    if "|" not in wiring_body:
        errors.append(
            f"{readme.relative_to(_REPO_ROOT)}: section '## 5. Nano 接线架构与产品差异' must contain a product-vs-eval wiring table"
        )

    official_body = by_heading["## 4. 官方评测结果 / 业界参考"]
    if (
        "|" not in official_body
        and "无外部公开榜单" not in official_body
        and "N/A" not in official_body
    ):
        errors.append(
            f"{readme.relative_to(_REPO_ROOT)}: section '## 4. 官方评测结果 / 业界参考' must include a results table or explicitly note '无外部公开榜单'"
        )

    return errors


def test_eval_suites_conform_to_readme_contract() -> None:
    """Every benchmark suite README (outside the shrink-only legacy set) must follow the 9-section contract."""
    suites = _discover_suite_dirs()
    assert suites, "Expected at least one evaluation suite directory under evals/"

    violations: list[str] = []
    for suite_dir in suites:
        readme = suite_dir / "README.md"
        if not readme.is_file():
            violations.append(f"{readme.relative_to(_REPO_ROOT)}: missing README.md")
            continue
        if suite_dir.name in _LEGACY_UNMIGRATED_SUITES:
            continue
        violations.extend(_check_suite_readme(readme))

    if violations:
        pytest.fail(
            "Evaluation suite README contract violations (see evals/README.md):\n  "
            + "\n  ".join(violations)
        )


def test_legacy_unmigrated_eval_suites_allowlist_stays_minimal() -> None:
    """Every grandfathered suite must still exist and be removed once it adopts the 9-section contract."""
    existing = {suite_dir.name for suite_dir in _discover_suite_dirs()}
    stale = sorted(_LEGACY_UNMIGRATED_SUITES - existing)
    assert not stale, (
        f"Remove non-existent suites from _LEGACY_UNMIGRATED_SUITES: {stale}"
    )

    already_migrated = [
        name
        for name in sorted(_LEGACY_UNMIGRATED_SUITES)
        if not _check_suite_readme(_EVALS_DIR / name / "README.md")
    ]
    assert not already_migrated, (
        "These suites now satisfy the 9-section README contract — remove them from "
        f"_LEGACY_UNMIGRATED_SUITES: {already_migrated}"
    )
