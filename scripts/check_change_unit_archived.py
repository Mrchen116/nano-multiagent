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


UNIT_BRANCH = re.compile(
    r"^(?:unit|codex)/(?P<unit_id>(?:feat|bugfix|refactor|perf)-\d+)(?:-.+)?$"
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
    r"\b(?:Issues\s+Found|Changes\s+Requested|Rejected)\b", re.IGNORECASE
)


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

    review_path = unit_dir / "review.md"
    if not _is_non_empty_file(review_path):
        errors.append(
            f"Archived unit {unit_dir.as_posix()} is missing a non-empty review.md "
            "(independent review record)."
        )

    has_fix = _is_non_empty_file(unit_dir / "fix.md")
    design_path = unit_dir / "design.md"
    has_design = _is_non_empty_file(design_path)

    if has_fix and not has_design:
        return ("bugfix-lite", errors)

    if has_design and is_fast_close_design(design_path):
        return ("fast-close", errors)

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

    return ("full", errors)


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


def _resolve_base_ref(repo_root: Path, raw_base_ref: str) -> str:
    base_ref = raw_base_ref.strip() or "origin/develop"
    candidates: list[str] = []
    if not base_ref.startswith("origin/"):
        candidates.append(f"origin/{base_ref}")
    candidates.append(base_ref)
    for candidate in candidates:
        probe = subprocess.run(
            ["git", "rev-parse", "--verify", "--quiet", f"{candidate}^{{commit}}"],
            cwd=repo_root,
            check=False,
            capture_output=True,
            text=True,
        )
        if probe.returncode == 0:
            return candidate
    raise RuntimeError(
        f"Unable to resolve base git ref {base_ref!r} in {repo_root}. "
        "Ensure full git history is fetched (e.g. actions/checkout with fetch-depth: 0)."
    )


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
        "--pr-body",
        default=os.environ.get("GITHUB_PR_BODY", ""),
        help="Pull request description text (defaults to GITHUB_PR_BODY)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """Check the current repository for archived change unit compliance."""
    args = _parse_args(argv)
    repo_root = (args.repo_root or Path.cwd()).resolve()
    head_ref = args.head_ref.strip()
    prefix, _, name = head_ref.partition("/")
    is_unit = prefix == "unit" or (
        prefix == "codex"
        and name.split("-", 1)[0] in {"feat", "bugfix", "refactor", "perf"}
    )

    if not is_unit:
        try:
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

    print(
        f"Change unit {unit_id} ({path_kind}) is archived with required artifacts at {rel_path.as_posix()}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
