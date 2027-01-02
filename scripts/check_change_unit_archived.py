#!/usr/bin/env python3
"""Enforce change-unit archive, closure artifacts, and narrow exemptions for PRs."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import os
from pathlib import Path
import re
import subprocess
import sys

try:
    from scripts.change_unit_ids import validate_unit_id_registry
    from scripts.ci_pr_diff import (
        ChangeManifest,
        build_change_manifest,
        format_manifest_summary,
        load_manifest,
        resolve_base_ref as _resolve_base_ref,
    )
except ModuleNotFoundError:
    from change_unit_ids import validate_unit_id_registry
    from ci_pr_diff import (
        ChangeManifest,
        build_change_manifest,
        format_manifest_summary,
        load_manifest,
        resolve_base_ref as _resolve_base_ref,
    )


UNIT_BRANCH = re.compile(
    r"^(?:unit|codex)/(?P<unit_id>(?:feat|bugfix|refactor|perf|chore)-\d+)(?:-.+)?$"
)
SCOPES = (
    ("active", Path("docs/changes")),
    ("archive", Path("docs/changes/archive")),
    ("retired", Path("docs/changes/retired")),
)
PRIMARY_DOC_NAMES = ("spec.md", "fix.md", "incident.md", "motivation.md")
MAX_EXEMPT_CODE_FILES = 2
MAX_EXEMPT_CODE_LINES = 30
CONTRACT_PREFIX = "packages/product-contracts/"

HTML_COMMENT_RE = re.compile(r"<!--[\s\S]*?-->")
NO_UNIT_REASON_RE = re.compile(
    r"^\s*(?:[-*]\s+)?No-Unit-Reason:\s*(?P<reason>.+)$", re.MULTILINE
)
PLACEHOLDER_WRAPPED_RE = re.compile(r"^(?:<[^<>]+>|\[[^\[\]]+\])$")
HAS_WORD_CHAR_RE = re.compile(r"[0-9A-Za-z\u4e00-\u9fff]")
PLACEHOLDER_TOKENS = frozenset(
    {
        "tbd",
        "todo",
        "na",
        "none",
        "null",
        "reason",
        "placeholder",
        "无",
        "理由",
        "具体理由",
        "填写理由",
        "请填写",
        "请填写具体豁免理由",
    }
)

FAST_CLOSE_DESIGN_RE = re.compile(
    r"(?:as-built|事后(?:形成|设计|整理|补齐|记录)|实现(?:完成|和复验)?后(?:整理|形成|记录)|快速开发[^\n]*设计|快修后)",
    re.IGNORECASE,
)
ROUND_HEADING_RE = re.compile(r"^##\s+Round\b.*$", re.MULTILINE | re.IGNORECASE)
H2_HEADING_RE = re.compile(r"^##\s+", re.MULTILINE)
VERDICT_SUBSECTION_RE = re.compile(
    r"^###\s+(?:Verdict|结论|Conclusion)\b.*$", re.MULTILINE | re.IGNORECASE
)
H3_HEADING_RE = re.compile(r"^###\s+", re.MULTILINE)
APPROVED_RE = re.compile(r"\bApproved\b", re.IGNORECASE)
NEGATED_APPROVED_RE = re.compile(
    r"(?:\bnot\s+approved\b|\bunapproved\b|未\s*approved|待[^\n。；;]*approved)",
    re.IGNORECASE,
)
BLOCKING_VERDICT_RE = re.compile(
    r"\b(?:Issues\s+Found|Changes\s+Requested|Rejected|Blocked(?:\s*\(\s*Inconclusive\s*\))?|Inconclusive)\b",
    re.IGNORECASE,
)
USER_WAIVED_RE = re.compile(
    r"User-Waived\s*[:：]\s*(?P<reason>[^|\n;；]+)", re.IGNORECASE
)
KV_LINE_RE = re.compile(
    r"^\s*(?:[-*]\s+)?(?P<key>[^:|：\n]{1,100}?)\s*[:：]\s*(?P<value>.*)$"
)
VERSION_KEY_RE = re.compile(
    r"(?:validated_at|effective_through|reviewed\s+head|受审版本|复审提交)",
    re.IGNORECASE,
)
VERSION_TOKEN_RE = re.compile(
    r"(?:\b[0-9a-f]{7,40}\b|\bHEAD\b|\b[vV]\d+\.\d+|\b(?:unit|codex|feat|bugfix|refactor|perf|chore)/[A-Za-z0-9._-]+)",
)
VERDICT_KEY_RE = re.compile(
    r"(?:整体结论|最终结论|审查结论|final\s+verdict|overall\s+verdict|^verdict$|^结论$)",
    re.IGNORECASE,
)
REVIEW_RESULT_SECTION_RE = re.compile(
    r"(?:审查结果|review\s+results?|validation\s+results?|独立审查)",
    re.IGNORECASE,
)
FINDINGS_SECTION_RE = re.compile(
    r"(?:findings|问题与关闭|发现项|历史问题闭环)",
    re.IGNORECASE,
)
CLOSURE_SECTION_RE = re.compile(r"(?:流程收口|closure|收口)", re.IGNORECASE)
SCOPE_VERSION_SECTION_RE = re.compile(r"(?:范围与版本|scope|版本)", re.IGNORECASE)
VERDICT_SECTION_RE = re.compile(
    r"(?:整体结论|最终结论|审查结论|final\s+verdict|overall\s+verdict|\bverdict\b|结论)",
    re.IGNORECASE,
)
JUDGMENT_COL_RE = re.compile(
    r"(?:判断|verdict|结果|result|状态|status)",
    re.IGNORECASE,
)
BLOCKING_JUDGMENT_RE = re.compile(
    r"(?:\b(?:fail|failed|pending|inconclusive|blocked|partial|changes\s+requested|issues\s+found|rejected|tbd|todo|(?:delta|implementation)[-\s]+mismatch)\b|未验证|不通过|部分通过|待补验|待验证|阻塞)",
    re.IGNORECASE,
)
POSITIVE_JUDGMENT_RE = re.compile(
    r"(?:\b(?:pass|passed|retained|approved|closed|aligned|no\s+spec\s+delta)\b|通过|沿用)",
    re.IGNORECASE,
)
OPEN_ISSUES_KEY_RE = re.compile(
    r"(?:开放问题|pending|inconclusive)",
    re.IGNORECASE,
)
CLOSED_OPEN_ISSUES_VALUES = frozenset(
    {
        "无",
        "none",
        "0",
        "0项",
        "无开放问题",
        "已关闭",
        "全部关闭",
        "allclosed",
        "无存活",
        "无未关闭项",
    }
)
DESIGN_REVIEW_PLAN_SECTION_RE = re.compile(r"本次审查安排")
CAPABILITY_COL_RE = re.compile(r"(?:能力|capability|skill)", re.IGNORECASE)
SPECIALIST_CAPABILITIES = (
    "product-journey-review",
    "frontend-experience-review",
    "agent-context-review",
)
NEGATED_SPECIALIST_RE_TEMPLATE = (
    r"(?:无需|不需要|不适用|不涉及|不含|排除|免做|无|not\s+applicable|n/a|skip)"
    r"[^\n,;，；|]{{0,24}}{cap}"
)
TABLE_SEP_CELL_RE = re.compile(r"^:?-{2,}:?$")


@dataclass(frozen=True)
class DiffEntry:
    """Normalized file diff entry derived from Git `-z` output."""

    status: str
    path: str
    old_path: str | None = None
    lines_changed: int | None = 0
    is_binary: bool = False

    @property
    def touched_paths(self) -> tuple[str, ...]:
        """Return both rename source and destination paths when present."""
        if self.old_path is not None:
            return (self.old_path, self.path)
        return (self.path,)


def _is_non_empty_file(path: Path) -> bool:
    return path.is_file() and bool(path.read_text(encoding="utf-8").strip())


def _is_runtime_asset_path(path: str) -> bool:
    parts = Path(path).parts
    return len(parts) >= 3 and parts[0] in {"packages", "apps"} and parts[2] == "assets"


def _is_docs_only_path(path: str) -> bool:
    return (path.startswith("docs/") or path.endswith(".md")) and not (
        _is_runtime_asset_path(path)
    )


def _is_test_path(path: str) -> bool:
    file_path = Path(path)
    name = file_path.name
    return (
        "tests" in file_path.parts
        or ".test." in name
        or ".spec." in name
        or name.startswith("test_")
        or name.endswith(
            ("Tests.swift", "_test.rs", "_tests.rs", "tests.rs", "_test.py")
        )
    )


def _is_placeholder_reason(reason: str) -> bool:
    cleaned = reason.strip().strip("`*_ ")
    if not cleaned or not HAS_WORD_CHAR_RE.search(cleaned):
        return True
    if PLACEHOLDER_WRAPPED_RE.fullmatch(cleaned):
        return True
    normalized = re.sub(r"[\s/_-]+", "", cleaned).lower()
    return normalized in PLACEHOLDER_TOKENS


def extract_no_unit_reason(pr_body: str, commit_messages: str) -> str | None:
    """Extract the first valid non-placeholder `No-Unit-Reason:` declaration.

    HTML comments are stripped before matching so template examples inside
    `<!-- ... -->` can never accidentally trigger an exemption.
    """
    for raw_text in (pr_body, commit_messages):
        if not raw_text:
            continue
        visible = HTML_COMMENT_RE.sub("", raw_text)
        for match in NO_UNIT_REASON_RE.finditer(visible):
            reason = match.group("reason").strip()
            if not _is_placeholder_reason(reason):
                return reason
    return None


def is_fast_close_design(design_path: Path) -> bool:
    """Return whether `design.md` declares an as-built / post-hoc fast-close design."""
    head = "\n".join(design_path.read_text(encoding="utf-8").splitlines()[:20])
    return FAST_CLOSE_DESIGN_RE.search(head) is not None


def _extract_last_round_verdict_window(text: str) -> str:
    rounds = list(ROUND_HEADING_RE.finditer(text))
    if rounds:
        last_round = rounds[-1]
        next_h2 = H2_HEADING_RE.search(text, last_round.end())
        round_block = text[
            last_round.start() : next_h2.start() if next_h2 else len(text)
        ]
    else:
        round_block = text

    verdict_heading = VERDICT_SUBSECTION_RE.search(round_block)
    if verdict_heading is not None:
        next_h3 = H3_HEADING_RE.search(round_block, verdict_heading.end())
        return round_block[
            verdict_heading.start() : next_h3.start() if next_h3 else len(round_block)
        ]

    # Fall back to the header summary before the first `### ` section so later
    # `### 历史问题闭环` / `### Author Resolutions` prose cannot pollute the verdict.
    first_h3 = H3_HEADING_RE.search(round_block)
    return round_block[: first_h3.start() if first_h3 else len(round_block)]


def is_design_review_approved(review_path: Path) -> bool:
    """Return whether the latest Round in `design-review.md` ends with Approved."""
    window = _extract_last_round_verdict_window(review_path.read_text(encoding="utf-8"))
    normalized = window.replace("`", "").replace("*", "")
    if BLOCKING_VERDICT_RE.search(normalized):
        return False
    if NEGATED_APPROVED_RE.search(normalized):
        return False
    return APPROVED_RE.search(normalized) is not None


def _strip_md_emphasis(text: str) -> str:
    return text.replace("`", "").replace("*", "").strip()


def _split_h2_sections(text: str) -> list[tuple[str | None, str]]:
    """Split Markdown into `(h2_heading_or_None, body)` pairs while ignoring code fences."""
    sections: list[tuple[str | None, list[str]]] = [(None, [])]
    in_fence = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            sections[-1][1].append(line)
            continue
        if (
            not in_fence
            and stripped.startswith("## ")
            and not stripped.startswith("###")
        ):
            sections.append((stripped[3:].strip(), []))
            continue
        sections[-1][1].append(line)
    return [(heading, "\n".join(lines)) for heading, lines in sections]


def _parse_kv_line(line: str) -> tuple[str, str] | None:
    match = KV_LINE_RE.match(line)
    if match is None:
        return None
    raw_key = _strip_md_emphasis(match.group("key"))
    if not raw_key or raw_key.lower() in {"http", "https"}:
        return None
    return (raw_key, match.group("value").strip())


def _split_table_row(line: str) -> list[str]:
    trimmed = line.strip()
    if trimmed.startswith("|"):
        trimmed = trimmed[1:]
    if trimmed.endswith("|"):
        trimmed = trimmed[:-1]
    return [
        cell.replace(r"\|", "|").strip() for cell in re.split(r"(?<!\\)\|", trimmed)
    ]


def _is_table_separator(cells: list[str]) -> bool:
    return bool(cells) and all(
        TABLE_SEP_CELL_RE.fullmatch(cell.strip()) for cell in cells
    )


def _extract_markdown_tables(body: str) -> list[tuple[list[str], list[list[str]]]]:
    """Extract `(headers, data_rows)` for every valid Markdown table outside code fences."""
    tables: list[tuple[list[str], list[list[str]]]] = []
    lines = body.splitlines()
    in_fence = False
    idx = 0
    while idx < len(lines):
        stripped = lines[idx].strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            idx += 1
            continue
        if in_fence or "|" not in stripped or stripped.startswith(">"):
            idx += 1
            continue
        if idx + 1 < len(lines) and "|" in lines[idx + 1]:
            header_cells = _split_table_row(lines[idx])
            sep_cells = _split_table_row(lines[idx + 1])
            if (
                len(header_cells) >= 2
                and len(sep_cells) == len(header_cells)
                and _is_table_separator(sep_cells)
            ):
                rows: list[list[str]] = []
                idx += 2
                while idx < len(lines):
                    row_line = lines[idx].strip()
                    if not row_line or "|" not in row_line or row_line.startswith(">"):
                        break
                    cells = _split_table_row(row_line)
                    if len(cells) < len(header_cells):
                        cells.extend([""] * (len(header_cells) - len(cells)))
                    if any(cell.strip() for cell in cells):
                        rows.append(cells[: len(header_cells)])
                    idx += 1
                tables.append((header_cells, rows))
                continue
        idx += 1
    return tables


def _has_valid_user_waiver(text: str) -> bool:
    for match in USER_WAIVED_RE.finditer(text):
        if not _is_placeholder_reason(match.group("reason")):
            return True
    return False


def _extract_required_specialists_from_design(design_path: Path) -> list[str]:
    """Extract required specialist capabilities from `design.md`'s review plan table."""
    raw = HTML_COMMENT_RE.sub("", design_path.read_text(encoding="utf-8"))
    required: list[str] = []
    for heading, body in _split_h2_sections(raw):
        if heading is None or DESIGN_REVIEW_PLAN_SECTION_RE.search(heading) is None:
            continue
        for headers, rows in _extract_markdown_tables(body):
            cap_col = next(
                (
                    col_idx
                    for col_idx, name in enumerate(headers)
                    if CAPABILITY_COL_RE.search(_strip_md_emphasis(name))
                ),
                None,
            )
            if cap_col is None:
                continue
            for row in rows:
                cell = _strip_md_emphasis(row[cap_col])
                for cap in SPECIALIST_CAPABILITIES:
                    if cap not in cell:
                        continue
                    negated_re = re.compile(
                        NEGATED_SPECIALIST_RE_TEMPLATE.format(cap=re.escape(cap)),
                        re.IGNORECASE,
                    )
                    if negated_re.search(cell):
                        continue
                    if cap not in required:
                        required.append(cap)
    return required


def validate_review_record(
    review_path: Path,
    *,
    design_path: Path | None = None,
    path_kind: str = "full",
) -> list[str]:
    """Validate structured closure quality and non-blocking verdicts in `review.md`.

    Args:
        review_path: Path to archived unit's `review.md`.
        design_path: Optional path to `design.md` for Full-unit specialist coverage checks.
        path_kind: Detected change unit path kind (`full`, `bugfix-lite`, or `fast-close`).

    Returns:
        List of violation messages (empty when `review.md` meets archive closure rules).
    """
    errors: list[str] = []
    visible = HTML_COMMENT_RE.sub("", review_path.read_text(encoding="utf-8"))
    sections = _split_h2_sections(visible)
    prefix = review_path.as_posix()

    # 1. Version anchoring: key/value split so template dual keys work without false positives.
    has_version_anchor = False
    for line in visible.splitlines():
        kv = _parse_kv_line(line)
        if kv is None:
            continue
        key, value = kv
        if VERSION_KEY_RE.search(key) is None:
            continue
        cleaned_val = _strip_md_emphasis(value)
        if not _is_placeholder_reason(cleaned_val) and VERSION_TOKEN_RE.search(
            cleaned_val
        ):
            has_version_anchor = True
            break
    if not has_version_anchor:
        errors.append(
            f"{prefix}: missing version anchor (declare a non-placeholder commit/ref under "
            "`validated_at`, `effective_through`, `Reviewed HEAD`, or `受审版本`)."
        )

    # 2. Top-level / scope / verdict / closure windows must not carry blocking verdicts.
    for heading, body in sections:
        in_verdict_window = (
            heading is None
            or SCOPE_VERSION_SECTION_RE.search(heading) is not None
            or VERDICT_SECTION_RE.search(heading) is not None
            or CLOSURE_SECTION_RE.search(heading) is not None
        )
        if not in_verdict_window:
            continue
        is_explicit_verdict_section = (
            heading is not None and VERDICT_SECTION_RE.search(heading) is not None
        )
        in_fence = False
        for line in body.splitlines():
            stripped = line.strip()
            if stripped.startswith("```"):
                in_fence = not in_fence
                continue
            if (
                in_fence
                or not stripped
                or stripped.startswith("|")
                or stripped.startswith("#")
            ):
                continue
            kv = _parse_kv_line(stripped)
            if kv is not None:
                key, value = kv
                cleaned_val = _strip_md_emphasis(value)
                if VERDICT_KEY_RE.search(key) is not None:
                    if _is_placeholder_reason(cleaned_val):
                        errors.append(
                            f"{prefix}: overall verdict field '{key}' is empty or placeholder."
                        )
                    elif BLOCKING_VERDICT_RE.search(
                        cleaned_val
                    ) or NEGATED_APPROVED_RE.search(cleaned_val):
                        errors.append(
                            f"{prefix}: overall verdict field '{key}' contains a blocking "
                            f"verdict ({cleaned_val!r})."
                        )
                elif is_explicit_verdict_section and (
                    BLOCKING_VERDICT_RE.search(cleaned_val)
                    or NEGATED_APPROVED_RE.search(cleaned_val)
                ):
                    errors.append(
                        f"{prefix}: verdict section '{heading}' contains a blocking verdict "
                        f"({cleaned_val!r})."
                    )
            else:
                cleaned_line = _strip_md_emphasis(stripped)
                if BLOCKING_VERDICT_RE.search(
                    cleaned_line
                ) or NEGATED_APPROVED_RE.search(cleaned_line):
                    sec_label = heading or "top-level header"
                    errors.append(
                        f"{prefix}: section '{sec_label}' contains a blocking verdict "
                        f"({cleaned_line!r})."
                    )

    # 3. Structured review results table (prefer ## 审查结果; fallback excludes ## Findings).
    preferred_tables: list[tuple[list[str], list[list[str]]]] = []
    fallback_tables: list[tuple[list[str], list[list[str]]]] = []
    for heading, body in sections:
        if heading is not None and FINDINGS_SECTION_RE.search(heading) is not None:
            continue
        extracted = [
            tbl
            for tbl in _extract_markdown_tables(body)
            if any(JUDGMENT_COL_RE.search(_strip_md_emphasis(col)) for col in tbl[0])
        ]
        if not extracted:
            continue
        if heading is not None and REVIEW_RESULT_SECTION_RE.search(heading) is not None:
            preferred_tables.extend(extracted)
        else:
            fallback_tables.extend(extracted)

    result_tables = preferred_tables if preferred_tables else fallback_tables
    all_result_rows: list[list[str]] = []
    for headers, rows in result_tables:
        judgment_col = next(
            col_idx
            for col_idx, col in enumerate(headers)
            if JUDGMENT_COL_RE.search(_strip_md_emphasis(col))
        )
        for row_idx, row in enumerate(rows, start=1):
            all_result_rows.append(row)
            judgment_raw = _strip_md_emphasis(row[judgment_col])
            other_text = " | ".join(
                cell for i, cell in enumerate(row) if i != judgment_col
            )
            waived = _has_valid_user_waiver(other_text) or _has_valid_user_waiver(
                row[judgment_col]
            )
            has_blocking = (
                not judgment_raw
                or _is_placeholder_reason(judgment_raw)
                or BLOCKING_JUDGMENT_RE.search(judgment_raw) is not None
            )
            has_positive = POSITIVE_JUDGMENT_RE.search(judgment_raw) is not None
            if has_blocking:
                if not waived:
                    errors.append(
                        f"{prefix}: review results table row {row_idx} has unresolved/blocking "
                        f"judgment {judgment_raw!r} without a valid 'User-Waived: <reason>'."
                    )
            elif not has_positive and not waived:
                errors.append(
                    f"{prefix}: review results table row {row_idx} judgment {judgment_raw!r} "
                    "must be a positive closure verdict (pass/retained) or carry a valid "
                    "'User-Waived: <reason>'."
                )

    if not all_result_rows:
        errors.append(
            f"{prefix}: missing a structured review results Markdown table with a "
            "judgment column (判断/Verdict/结果/Status) and at least one non-empty row."
        )

    # 4. Closure section open-issues / pending / inconclusive line must be cleanly closed or waived.
    for heading, body in sections:
        if heading is None or CLOSURE_SECTION_RE.search(heading) is None:
            continue
        for line in body.splitlines():
            kv = _parse_kv_line(line)
            if kv is None:
                continue
            key, value = kv
            if OPEN_ISSUES_KEY_RE.search(key) is None:
                continue
            cleaned_val = _strip_md_emphasis(value).strip("。.;； ")
            compact_val = re.sub(r"\s+", "", cleaned_val).lower()
            if compact_val in CLOSED_OPEN_ISSUES_VALUES:
                continue
            if _has_valid_user_waiver(value):
                continue
            errors.append(
                f"{prefix}: closure field '{key}' reports unresolved item(s) "
                f"({cleaned_val!r}) without a valid 'User-Waived: <reason>'."
            )

    # 5. Full unit specialist coverage: every selected high-risk capability in design.md must appear.
    if path_kind == "full" and design_path is not None and design_path.is_file():
        required_caps = _extract_required_specialists_from_design(design_path)
        rows_blob = "\n".join(" | ".join(row) for row in all_result_rows)
        missing_caps = [cap for cap in required_caps if cap not in rows_blob]
        if missing_caps:
            errors.append(
                f"{prefix}: missing review results coverage for specialist capability(ies) "
                f"selected in {design_path.name}: {', '.join(missing_caps)}."
            )

    return errors


def validate_archived_unit_artifacts(unit_dir: Path) -> tuple[str | None, list[str]]:
    """Validate minimal closure artifacts for an archived change unit directory.

    Args:
        unit_dir: Path to `docs/changes/archive/<unit>`.

    Returns:
        Tuple of `(detected_path_kind, error_messages)`.
    """
    errors: list[str] = []
    present_primary = [
        name for name in PRIMARY_DOC_NAMES if _is_non_empty_file(unit_dir / name)
    ]
    if not present_primary:
        errors.append(
            f"Archived unit {unit_dir.as_posix()} is missing a non-empty primary document "
            f"({', '.join(PRIMARY_DOC_NAMES)})."
        )

    has_fix = _is_non_empty_file(unit_dir / "fix.md")
    design_path = unit_dir / "design.md"
    has_design = _is_non_empty_file(design_path)

    if has_fix and not has_design:
        path_kind = "bugfix-lite"
    elif has_design and is_fast_close_design(design_path):
        path_kind = "fast-close"
    else:
        path_kind = "full"

    if path_kind == "full":
        if not has_design:
            errors.append(
                f"Archived Full unit {unit_dir.as_posix()} is missing a non-empty design.md "
                "(or use fix.md for Bugfix lite)."
            )

        design_review_path = unit_dir / "design-review.md"
        if not _is_non_empty_file(design_review_path):
            errors.append(
                f"Archived Full unit {unit_dir.as_posix()} is missing a non-empty design-review.md "
                "(for fast-close, declare 'As-built Design' or '事后形成' in the top 20 lines of design.md)."
            )
        elif not is_design_review_approved(design_review_path):
            errors.append(
                f"Archived Full unit {unit_dir.as_posix()}/design-review.md latest Round verdict "
                "must be Approved without blocking verdicts (Issues Found / Changes Requested / Rejected)."
            )

    review_path = unit_dir / "review.md"
    if not _is_non_empty_file(review_path):
        errors.append(
            f"Archived unit {unit_dir.as_posix()} is missing a non-empty review.md "
            "(independent review record)."
        )
    else:
        errors.extend(
            validate_review_record(
                review_path,
                design_path=design_path if has_design else None,
                path_kind=path_kind,
            )
        )

    return (path_kind, errors)


def _unit_directories(repo_root: Path, unit_id: str) -> list[tuple[str, Path]]:
    matches: list[tuple[str, Path]] = []
    for scope, relative_root in SCOPES:
        root = repo_root / relative_root
        if not root.is_dir():
            continue
        matches.extend(
            (scope, path.relative_to(repo_root))
            for path in root.iterdir()
            if path.is_dir()
            and (path.name == unit_id or path.name.startswith(f"{unit_id}-"))
        )
    return sorted(matches, key=lambda match: match[1].as_posix())


def _parse_name_status_z(raw: bytes) -> list[tuple[str, str, str | None]]:
    tokens = [token.decode("utf-8") for token in raw.split(b"\x00")]
    if tokens and tokens[-1] == "":
        tokens.pop()
    entries: list[tuple[str, str, str | None]] = []
    idx = 0
    while idx < len(tokens):
        status = tokens[idx]
        idx += 1
        if status.startswith(("R", "C")):
            old_path = tokens[idx]
            new_path = tokens[idx + 1]
            idx += 2
            entries.append((status, new_path, old_path))
        else:
            path = tokens[idx]
            idx += 1
            entries.append((status, path, None))
    return entries


def _parse_numstat_z(
    raw: bytes,
) -> dict[tuple[str, str | None], tuple[int | None, bool]]:
    tokens = [token.decode("utf-8") for token in raw.split(b"\x00")]
    if tokens and tokens[-1] == "":
        tokens.pop()
    stats: dict[tuple[str, str | None], tuple[int | None, bool]] = {}
    idx = 0
    while idx < len(tokens):
        head = tokens[idx]
        idx += 1
        added_str, deleted_str, path_field = head.split("\t", 2)
        if path_field == "":
            old_path = tokens[idx]
            new_path = tokens[idx + 1]
            idx += 2
            key = (new_path, old_path)
        else:
            key = (path_field, None)
        if added_str == "-" or deleted_str == "-":
            stats[key] = (None, True)
        else:
            stats[key] = (int(added_str) + int(deleted_str), False)
    return stats


def _git_diff_entries(repo_root: Path, base_ref: str, head_sha: str) -> list[DiffEntry]:
    diff_range = f"{base_ref}...{head_sha}"
    status_proc = subprocess.run(
        ["git", "diff", "--name-status", "-z", diff_range],
        cwd=repo_root,
        check=False,
        capture_output=True,
    )
    if status_proc.returncode != 0:
        stderr = status_proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git diff --name-status failed for {diff_range}: {stderr}")

    numstat_proc = subprocess.run(
        ["git", "diff", "--numstat", "-z", diff_range],
        cwd=repo_root,
        check=False,
        capture_output=True,
    )
    if numstat_proc.returncode != 0:
        stderr = numstat_proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git diff --numstat failed for {diff_range}: {stderr}")

    numstats = _parse_numstat_z(numstat_proc.stdout)
    result: list[DiffEntry] = []
    for status, path, old_path in _parse_name_status_z(status_proc.stdout):
        lines_changed, is_binary = numstats.get((path, old_path), (0, False))
        result.append(
            DiffEntry(
                status=status,
                path=path,
                old_path=old_path,
                lines_changed=lines_changed,
                is_binary=is_binary,
            )
        )
    return result


def _git_commit_messages(repo_root: Path, base_ref: str, head_sha: str) -> str:
    proc = subprocess.run(
        ["git", "log", "--format=%B", f"{base_ref}..{head_sha}"],
        cwd=repo_root,
        check=False,
        capture_output=True,
        text=True,
    )
    return proc.stdout if proc.returncode == 0 else ""


def evaluate_non_unit_pr(
    entries: list[DiffEntry],
    *,
    head_ref: str,
    pr_body: str,
    commit_messages: str,
) -> tuple[bool, str]:
    """Evaluate docs-only bypass or narrow mechanical exemption for a non-unit PR."""
    if not entries or all(
        all(_is_docs_only_path(path) for path in entry.touched_paths)
        for entry in entries
    ):
        return (
            True,
            f"Skipping change-unit archive check for docs-only branch: {head_ref or '<empty>'}",
        )

    code_entries = [
        entry
        for entry in entries
        if any(not _is_docs_only_path(path) for path in entry.touched_paths)
    ]
    code_file_count = len(code_entries)
    binary_paths = [entry.path for entry in code_entries if entry.is_binary]
    total_code_lines = sum(entry.lines_changed or 0 for entry in code_entries)
    added_feature_files = [
        entry.path
        for entry in code_entries
        if entry.status == "A" and not _is_test_path(entry.path)
    ]
    contract_paths = sorted(
        {
            path
            for entry in code_entries
            for path in entry.touched_paths
            if path.startswith(CONTRACT_PREFIX)
        }
    )
    reason = extract_no_unit_reason(pr_body, commit_messages)

    violations: list[str] = []
    if reason is None:
        violations.append(
            "Missing explicit non-placeholder 'No-Unit-Reason: <reason>' in PR body or commit messages."
        )
    if code_file_count > MAX_EXEMPT_CODE_FILES:
        violations.append(
            f"Changed code files ({code_file_count}) exceed narrow exemption limit ({MAX_EXEMPT_CODE_FILES})."
        )
    if binary_paths:
        violations.append(
            f"Binary code file(s) cannot use narrow exemption: {', '.join(binary_paths)}."
        )
    if total_code_lines > MAX_EXEMPT_CODE_LINES:
        violations.append(
            f"Changed code lines ({total_code_lines}) exceed narrow exemption limit ({MAX_EXEMPT_CODE_LINES})."
        )
    if added_feature_files:
        violations.append(
            f"New non-test code file(s) are not allowed under narrow exemption: {', '.join(added_feature_files)}."
        )
    if contract_paths:
        violations.append(
            f"Shared contract changes under {CONTRACT_PREFIX} cannot use narrow exemption: {', '.join(contract_paths)}."
        )

    if not violations:
        return (
            True,
            "Change-unit check passed via narrow exemption "
            f"({code_file_count} code file(s), {total_code_lines} line(s); "
            f"No-Unit-Reason: {reason}).",
        )

    details = "\n".join(f"  - {item}" for item in violations)
    return (
        False,
        f"Non-unit branch {head_ref or '<empty>'} modifies code without a valid archived change unit:\n"
        f"{details}\n"
        "Use a 'unit/<type>-<num>-<slug>' branch with an archived unit under "
        "docs/changes/archive/<type>-<num>-<slug>/ (see docs/development/change-workflow.md), "
        "or keep trivial fixes within the narrow mechanical exemption limits.",
    )


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=None,
        help="Repository checkout root (defaults to current working directory)",
    )
    parser.add_argument(
        "--base-ref",
        default=os.environ.get("GITHUB_BASE_REF", ""),
        help="PR base branch or git ref (defaults to GITHUB_BASE_REF or origin/develop)",
    )
    parser.add_argument(
        "--base-sha",
        default="",
        help="Immutable PR base commit SHA (overrides --base-ref when provided)",
    )
    parser.add_argument(
        "--head-ref",
        default=os.environ.get("GITHUB_HEAD_REF", ""),
        help="Pull request head branch (defaults to GITHUB_HEAD_REF)",
    )
    parser.add_argument(
        "--head-sha",
        default="HEAD",
        help="Head commit to compare against base-ref (defaults to HEAD)",
    )
    parser.add_argument(
        "--change-manifest",
        default="",
        help="Path to shared immutable PR change manifest JSON",
    )
    parser.add_argument(
        "--pr-body",
        default=os.environ.get("GITHUB_PR_BODY", ""),
        help="Pull request description text (defaults to GITHUB_PR_BODY)",
    )
    return parser.parse_args(argv)


def _manifest_to_diff_entries(manifest: ChangeManifest) -> list[DiffEntry]:
    return [
        DiffEntry(
            status=entry.status,
            path=entry.path,
            old_path=entry.old_path,
            lines_changed=entry.lines_changed,
            is_binary=entry.is_binary,
        )
        for entry in manifest.entries
    ]


def main(argv: list[str] | None = None) -> int:
    """Check the current repository for archived change unit compliance."""
    args = _parse_args(argv)
    repo_root = (args.repo_root or Path.cwd()).resolve()
    head_ref = args.head_ref.strip()

    registry_problems = validate_unit_id_registry(repo_root)
    if registry_problems:
        for problem in registry_problems:
            print(problem.render(), file=sys.stderr)
        return 1

    prefix, _, name = head_ref.partition("/")
    is_unit = prefix == "unit" or (
        prefix == "codex"
        and name.split("-", 1)[0] in {"feat", "bugfix", "refactor", "perf", "chore"}
    )

    manifest: ChangeManifest | None = None
    if args.change_manifest.strip():
        try:
            manifest = load_manifest(Path(args.change_manifest.strip()))
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
            return 1

    if not is_unit:
        try:
            if manifest is not None:
                entries = _manifest_to_diff_entries(manifest)
                commit_messages = _git_commit_messages(
                    repo_root, manifest.base_sha, manifest.head_sha
                )
            elif args.base_sha.strip():
                manifest = build_change_manifest(
                    repo_root,
                    base_sha=args.base_sha,
                    head_sha=args.head_sha,
                    tested_sha="HEAD",
                    base_ref=args.base_ref,
                )
                entries = _manifest_to_diff_entries(manifest)
                commit_messages = _git_commit_messages(
                    repo_root, manifest.base_sha, manifest.head_sha
                )
            else:
                resolved_base = _resolve_base_ref(repo_root, args.base_ref)
                entries = _git_diff_entries(repo_root, resolved_base, args.head_sha)
                commit_messages = _git_commit_messages(
                    repo_root, resolved_base, args.head_sha
                )
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        passed, message = evaluate_non_unit_pr(
            entries,
            head_ref=head_ref,
            pr_body=args.pr_body,
            commit_messages=commit_messages,
        )
        if manifest is not None:
            message = f"{message} ({format_manifest_summary(manifest)})"
        stream = sys.stdout if passed else sys.stderr
        print(message, file=stream)
        return 0 if passed else 1

    match = UNIT_BRANCH.fullmatch(head_ref)
    if match is None:
        print(
            f"Invalid unit branch name: {head_ref}. "
            "Expected unit/<type>-<number> or codex/<type>-<number>.",
            file=sys.stderr,
        )
        return 1

    unit_id = match.group("unit_id")
    matches = _unit_directories(repo_root, unit_id)
    if not matches:
        print(
            f"No change unit found for {unit_id}; expected "
            f"docs/changes/archive/{unit_id}-*.",
            file=sys.stderr,
        )
        return 1
    if len(matches) > 1:
        locations = ", ".join(path.as_posix() for _, path in matches)
        print(
            f"Change unit {unit_id} exists in multiple locations: {locations}. "
            "Keep exactly one archived directory.",
            file=sys.stderr,
        )
        return 1

    scope, rel_path = matches[0]
    if scope != "archive":
        print(
            f"Change unit {unit_id} is still {scope} at {rel_path.as_posix()}; "
            "move it to docs/changes/archive/ before delivery.",
            file=sys.stderr,
        )
        return 1

    path_kind, artifact_errors = validate_archived_unit_artifacts(repo_root / rel_path)
    if artifact_errors:
        for err in artifact_errors:
            print(err, file=sys.stderr)
        return 1

    suffix = f" ({format_manifest_summary(manifest)})" if manifest is not None else ""
    print(
        f"Change unit {unit_id} ({path_kind}) is archived with required artifacts at {rel_path.as_posix()}{suffix}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
