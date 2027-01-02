#!/usr/bin/env python3
"""Deterministic integrity checks for the repository knowledge system."""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from collections import deque
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import date
from functools import partial
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit

import yaml
from markdown_it import MarkdownIt

try:
    from scripts.change_unit_ids import (
        NON_UNIT_TOP_DIRS,
        UNIT_DIR_RE,
        collect_unit_directories,
        validate_unit_id_registry,
    )
except ModuleNotFoundError:
    from change_unit_ids import (
        NON_UNIT_TOP_DIRS,
        UNIT_DIR_RE,
        collect_unit_directories,
        validate_unit_id_registry,
    )

# Repository-relative paths are POSIX paths on every platform. ``pathlib.Path``
# is ``WindowsPath`` on Windows, whose comparisons and hashing ignore case, so
# a Windows checkout would treat e.g. ``docs/changes/README.md`` and the
# retired ``docs/changes/readme.md`` as the same route. ``RepoPath`` keeps the
# case-sensitive semantics these checks were written for on POSIX systems;
# only filesystem access under the repository root uses ``Path``.
RepoPath = PurePosixPath

AGENTS_MAX_LINES = 120
AGENTS_MAX_BYTES = 12 * 1024

ROOT_ENTRYPOINTS = {
    RepoPath("AGENTS.md"),
    RepoPath("README.md"),
    RepoPath("SPEC.md"),
    RepoPath("docs/README.md"),
    RepoPath("docs/changes/README.md"),
}

CURRENT_DOC_ROOTS = (
    RepoPath("docs/product"),
    RepoPath("docs/development"),
    RepoPath("docs/operations"),
    RepoPath("docs/specs"),
)

RESEARCH_COLLECTION_ROOTS = (
    RepoPath("docs/research/architecture-reviews"),
    RepoPath("docs/research/brainstorms"),
    RepoPath("docs/research/comparisons"),
    RepoPath("docs/research/studies"),
)

RETIRED_LINK_PREFIXES = (
    RepoPath("COMMENTING_GUIDE.md"),
    RepoPath("ROADMAP.md"),
    RepoPath("TASKS.md"),
    RepoPath("PROGRESS.md"),
    RepoPath("LOGBOOK.md"),
    RepoPath("TASKS"),
    RepoPath("PROGRESS"),
    RepoPath("ACCEPTANCE"),
    RepoPath("docs/TESTING_GUIDE.md"),
    RepoPath("docs/e2e-critical-paths.md"),
    RepoPath("docs/operator-runbook.md"),
    RepoPath("docs/SPEC_GUIDE.md"),
    RepoPath("docs/可用LLM_API与联调说明.md"),
    RepoPath("docs/changes/readme.md"),
    RepoPath("docs/需求.md"),
    RepoPath("docs/IM前端蓝图.md"),
    RepoPath("docs/IM-user-stream-migration-plan.md"),
    RepoPath("docs/spec-implementation-conflicts.md"),
    RepoPath("docs/内核设计细化"),
    RepoPath("docs/tools-diff-cc"),
    RepoPath("docs/kernel-diff-cc"),
    RepoPath("docs/brainstorms"),
    RepoPath("docs/architecture-reviews"),
)

RESEARCH_METADATA_FIELDS = (
    "status",
    "recorded-at",
    "nano-baseline",
    "source-baseline",
    "current-owner",
)

RESEARCH_STATUSES = {
    "research-in-progress",
    "research-snapshot",
    "review-pending",
    "adopted",
    "partially-adopted",
    "superseded",
}

SPEC_ROOT = RepoPath("docs/specs")
SPEC_AREA_TABLE_COLUMNS = ("Area", "Covers", "Requirements")
SPEC_AREA_LINK_RE = re.compile(r"^\[([^\]]+)\]\(([^)]+)\)$")
E2E_CRITICAL_PATH_CATALOG = RepoPath("docs/development/e2e-critical-paths.md")
E2E_CRITICAL_PATH_TEST_ROOT = RepoPath("tests/e2e/critical_paths")
E2E_CATALOG_COLUMNS = ("#", "用户旅程", "守护测试", "归属子系统", "引入 unit")
INLINE_CODE_RE = re.compile(r"`([^`\n]+)`")

PLATFORM_PARITY_ROWS = (
    "Web",
    "Desktop (macOS)",
    "Desktop (Windows)",
    "iOS",
    "Node (macOS / Windows / Linux)",
)
PLATFORM_PARITY_DISPOSITIONS = frozenset({"shared", "native-sync", "platform-exempt"})
LEGACY_ACTIVE_DESIGN_UNITS = frozenset(
    {
        "bugfix-448-web-fetch-cancel",
        "bugfix-580-task-delete-permission",
        "bugfix-641-pa-review-delivery",
        "bugfix-643-descendant-history-memory",
        "bugfix-689-pa-config-edits",
        "bugfix-690-stream-read-scope",
        "feat-532-spec-memory-loop",
        "feat-628-pa-long-horizon-evaluation",
        "feat-770-ordinary-agent-ptc",
        "perf-609-compact-tool-references",
        "perf-754-bounded-work-transfer",
        "refactor-522-session-continuity-owner",
        "refactor-726-skill-flow-capabilities",
    }
)

_MARKDOWN = MarkdownIt("commonmark")


@dataclass(frozen=True)
class Problem:
    """One deterministic documentation integrity failure."""

    code: str
    path: RepoPath
    message: str
    line: int | None = None

    def render(self) -> str:
        """Render one stable CLI diagnostic."""
        location = f"{self.path}:{self.line}" if self.line else str(self.path)
        return f"[{self.code}] {location}: {self.message}"


@dataclass(frozen=True)
class LocalLink:
    """A repository-local Markdown link resolved relative to its source."""

    source: RepoPath
    href: str
    target: RepoPath
    is_directory: bool
    line: int | None


def git_tracked_files(root: Path) -> set[RepoPath]:
    """Return tracked paths without Git's non-ASCII quoting."""
    result = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=root,
        check=True,
        capture_output=True,
    )
    return {RepoPath(os.fsdecode(item)) for item in result.stdout.split(b"\0") if item}


def _is_under(path: RepoPath, root: RepoPath) -> bool:
    return path == root or path.is_relative_to(root)


def _is_active_unit_file(path: RepoPath) -> bool:
    return (
        len(path.parts) >= 4
        and path.parts[:2] == ("docs", "changes")
        and path.parts[2] not in NON_UNIT_TOP_DIRS
    )


def maintained_markdown_sources(tracked: set[RepoPath]) -> set[RepoPath]:
    """Return Markdown whose links are maintained as live repository routes."""
    sources: set[RepoPath] = set()
    for path in tracked:
        if path.suffix.lower() != ".md":
            continue
        if path in ROOT_ENTRYPOINTS:
            sources.add(path)
            continue
        if any(_is_under(path, root) for root in CURRENT_DOC_ROOTS):
            sources.add(path)
            continue
        if _is_under(path, RepoPath("docs/research")):
            sources.add(path)
            continue
        if _is_under(path, RepoPath("docs/archive")) and path.name == "README.md":
            sources.add(path)
            continue
        if _is_active_unit_file(path):
            sources.add(path)
            continue
        if _is_under(path, RepoPath(".agents/skills")):
            sources.add(path)
    return sources


_SYMLINK_HOP_LIMIT = 64


def _unexpanded_symlink_target(path: Path) -> str | None:
    """Return the target of a Git symlink checked out as a plain text file.

    With ``core.symlinks=false`` (the default on Windows without developer
    mode) Git writes the link target into the file content instead of creating
    a symlink. Such a file only counts as a link when its whole content is one
    short path that resolves to something next to it.
    """
    try:
        if path.stat().st_size > 4096:
            return None
        raw = path.read_bytes()
    except OSError:
        return None
    if not raw:
        return None
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return None
    if any(char in text for char in "\r\n\0"):
        return None
    link = PurePosixPath(text)
    if link.is_absolute() or not link.parts:
        return None
    if not (path.parent / link.as_posix()).exists():
        return None
    return text


def _resolve_repo_path(root: Path, base: RepoPath, target: str) -> RepoPath | None:
    """Resolve ``target`` against ``base`` inside ``root``, following symlinks.

    Works the same on every platform: real symlinks are followed with
    ``os.readlink`` and unexpanded Git symlinks through
    :func:`_unexpanded_symlink_target`. Returns ``None`` when the target ends
    up outside the repository.
    """
    pending = deque(PurePosixPath(target).parts)
    resolved = [part for part in base.parts if part not in ("", ".")]
    hops = 0
    while pending:
        part = pending.popleft()
        if part in ("", "."):
            continue
        if part == "..":
            if not resolved:
                return None
            resolved.pop()
            continue
        absolute = root / RepoPath(*resolved, part)
        link_target: str | None = None
        if absolute.is_symlink():
            try:
                link_target = os.readlink(absolute)
            except OSError:
                link_target = None
        elif not absolute.is_dir() and absolute.is_file():
            link_target = _unexpanded_symlink_target(absolute)
        if link_target is not None:
            hops += 1
            if hops > _SYMLINK_HOP_LIMIT:
                return None
            link_parts = PurePosixPath(link_target).parts
            # Absolute symlink targets are treated as outside the repository;
            # Git-stored links in this repository are always relative.
            if not link_parts or link_parts[0] == "/":
                return None
            pending.extendleft(reversed(link_parts))
            continue
        resolved.append(part)
    return RepoPath(*resolved)


def _resolve_local_link(
    root: Path,
    source: RepoPath,
    href: str,
    line: int | None,
) -> LocalLink | None:
    try:
        parsed = urlsplit(href)
    except ValueError:
        return None
    if parsed.scheme or parsed.netloc or not parsed.path or parsed.path.startswith("/"):
        return None

    target_path = unquote(parsed.path)
    target = _resolve_repo_path(root, source.parent, target_path)
    if target is None:
        return None

    return LocalLink(
        source=source,
        href=href,
        target=target,
        is_directory=target_path.endswith("/") or (root / target).is_dir(),
        line=line,
    )


def local_links(root: Path, source: RepoPath) -> list[LocalLink]:
    """Parse repository-local links from Markdown, excluding code blocks."""
    text = (root / source).read_text(encoding="utf-8")
    links: list[LocalLink] = []
    for token in _MARKDOWN.parse(text):
        if token.type != "inline" or not token.children:
            continue
        line = token.map[0] + 1 if token.map else None
        for child in token.children:
            if child.type == "link_open":
                href = child.attrGet("href") or ""
            elif child.type == "image":
                href = child.attrGet("src") or ""
            else:
                continue
            link = _resolve_local_link(
                root,
                source,
                href,
                line,
            )
            if link is not None:
                links.append(link)
    return links


def _target_is_tracked(link: LocalLink, tracked: set[RepoPath]) -> bool:
    if not link.is_directory:
        return link.target in tracked
    return any(path.is_relative_to(link.target) for path in tracked)


def _is_retired_target(path: RepoPath) -> bool:
    return any(_is_under(path, prefix) for prefix in RETIRED_LINK_PREFIXES)


def check_local_links(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Check maintained local links and deny new references to retired routes."""
    problems: list[Problem] = []
    for source in sorted(maintained_markdown_sources(tracked)):
        if not (root / source).is_file():
            problems.append(
                Problem("SOURCE_MISSING", source, "tracked Markdown source is absent")
            )
            continue
        for link in local_links(root, source):
            if _is_retired_target(link.target):
                problems.append(
                    Problem(
                        "RETIRED_LINK",
                        source,
                        f"{link.href!r} points to retired route {link.target}",
                        link.line,
                    )
                )
                continue
            if not _target_is_tracked(link, tracked):
                problems.append(
                    Problem(
                        "BROKEN_LINK",
                        source,
                        f"{link.href!r} does not resolve to a tracked file or directory",
                        link.line,
                    )
                )
    return problems


def required_reachable_files(tracked: set[RepoPath]) -> set[RepoPath]:
    """Return files that must be discoverable from the resident bootstrap."""
    required = set(ROOT_ENTRYPOINTS)
    for path in tracked:
        if path.suffix.lower() not in {".md", ".html"}:
            continue
        if any(_is_under(path, root) for root in CURRENT_DOC_ROOTS):
            required.add(path)
        elif _is_under(path, RepoPath("docs/research")):
            covered_by_collection = any(
                path != collection_root / "README.md"
                and _is_under(path, collection_root)
                and collection_root / "README.md" in tracked
                for collection_root in RESEARCH_COLLECTION_ROOTS
            )
            if not covered_by_collection:
                required.add(path)
        elif _is_under(path, RepoPath("docs/archive")) and path.name == "README.md":
            required.add(path)
    return required


def reachable_files(root: Path, tracked: set[RepoPath]) -> set[RepoPath]:
    """Traverse maintained Markdown routes from ``AGENTS.md``."""
    maintained = maintained_markdown_sources(tracked)
    seen: set[RepoPath] = set()
    queue = [RepoPath("AGENTS.md")]

    while queue:
        path = queue.pop()
        if path in seen or path not in tracked:
            continue
        seen.add(path)
        if (
            path not in maintained
            or path.suffix.lower() != ".md"
            or not (root / path).is_file()
        ):
            continue
        for link in local_links(root, path):
            if link.is_directory:
                readme = link.target / "README.md"
                if readme in tracked and readme not in seen:
                    queue.append(readme)
            elif link.target in tracked and link.target not in seen:
                queue.append(link.target)
    return seen


def check_reachability(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Require current, research and archive-index routes."""
    seen = reachable_files(root, tracked)
    return [
        Problem(
            "UNREACHABLE",
            path,
            "required knowledge entry is not reachable from AGENTS.md",
        )
        for path in sorted(required_reachable_files(tracked) - seen)
    ]


def _unit_directories(tracked: set[RepoPath]) -> list[tuple[str, str]]:
    return collect_unit_directories(tracked)


def check_change_units(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Check logical unit-id uniqueness and 1:1 registry files across lifecycle dirs."""
    return [
        Problem(problem.code, problem.path, problem.message)
        for problem in validate_unit_id_registry(root, tracked_paths=tracked)
    ]


def _research_leaf_markdown(tracked: set[RepoPath]) -> list[RepoPath]:
    return sorted(
        path
        for path in tracked
        if path.suffix.lower() == ".md"
        and _is_under(path, RepoPath("docs/research"))
        and path.name != "README.md"
        and path != RepoPath("docs/research/upstreams.md")
    )


def _frontmatter(text: str) -> dict[str, object] | None:
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---\n", 4)
    if end == -1:
        return None
    parsed = yaml.safe_load(text[4:end])
    return parsed if isinstance(parsed, dict) else None


def check_research_metadata(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Require provenance and lifecycle metadata on research leaf pages."""
    problems: list[Problem] = []
    for path in _research_leaf_markdown(tracked):
        if not (root / path).is_file():
            problems.append(
                Problem(
                    "RESEARCH_SOURCE_MISSING",
                    path,
                    "tracked research leaf is absent from the working tree",
                )
            )
            continue
        metadata = _frontmatter((root / path).read_text(encoding="utf-8"))
        if metadata is None:
            problems.append(
                Problem(
                    "RESEARCH_FRONTMATTER",
                    path,
                    "research leaf must start with YAML frontmatter",
                )
            )
            continue
        missing = [
            field
            for field in RESEARCH_METADATA_FIELDS
            if not str(metadata.get(field, "")).strip()
        ]
        if missing:
            problems.append(
                Problem(
                    "RESEARCH_METADATA",
                    path,
                    f"missing metadata: {', '.join(missing)}",
                )
            )
        status = str(metadata.get("status", "")).strip()
        if status and status not in RESEARCH_STATUSES:
            problems.append(
                Problem(
                    "RESEARCH_STATUS",
                    path,
                    f"unsupported research status {status!r}",
                )
            )
        recorded_at = str(metadata.get("recorded-at", "")).strip()
        if recorded_at:
            try:
                date.fromisoformat(recorded_at)
            except ValueError:
                problems.append(
                    Problem(
                        "RESEARCH_DATE",
                        path,
                        f"recorded-at must be YYYY-MM-DD, got {recorded_at!r}",
                    )
                )
    return problems


def _markdown_table_cells(line: str) -> tuple[str, ...] | None:
    stripped = line.strip()
    if not stripped.startswith("|") or not stripped.endswith("|"):
        return None
    return tuple(
        cell.replace(r"\|", "|").strip()
        for cell in re.split(r"(?<!\\)\|", stripped[1:-1])
    )


def _section_table(
    lines: list[str], heading: str, matches_header: Callable[[tuple[str, ...]], bool]
) -> tuple[int | None, int | None]:
    for section, line in enumerate(lines):
        if line.strip() == heading:
            break
    else:
        return None, None
    for index in range(section + 1, len(lines)):
        if lines[index].startswith("## "):
            break
        cells = _markdown_table_cells(lines[index])
        if cells is not None and matches_header(cells):
            return section, index
    return section, None


def _has_table_separator(lines: list[str], header: int, columns: int) -> bool:
    cells = (
        _markdown_table_cells(lines[header + 1]) if header + 1 < len(lines) else None
    )
    return (
        cells is not None
        and len(cells) == columns
        and all(re.fullmatch(r":?-{3,}:?", cell) for cell in cells)
    )


def _table_rows(lines: list[str], header: int) -> Iterator[tuple[int, tuple[str, ...]]]:
    for index in range(header + 2, len(lines)):
        cells = _markdown_table_cells(lines[index])
        if cells is None:
            break
        yield index + 1, cells


def _record_problem(
    problems: list[Problem],
    path: RepoPath,
    code: str,
    message: str,
    line: int | None = None,
) -> None:
    problems.append(Problem(code, path, message, line))


def _requirement_heading_count(path: Path) -> int:
    text = path.read_text(encoding="utf-8")
    tokens = _MARKDOWN.parse(text)
    return sum(
        1
        for index, token in enumerate(tokens[:-1])
        if token.type == "heading_open"
        and token.tag == "h3"
        and tokens[index + 1].type == "inline"
        and tokens[index + 1].content.startswith("Requirement:")
    )


def _canonical_spec_entries(tracked: set[RepoPath]) -> list[RepoPath]:
    return sorted(
        path
        for path in tracked
        if path.name == "spec.md" and path.parent.parent == SPEC_ROOT
    )


def check_spec_alignment(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Require one latest-unit alignment declaration in each canonical spec."""
    problems: list[Problem] = []
    for path in sorted(tracked):
        if path.parent.parent != SPEC_ROOT or path.suffix.lower() != ".md":
            continue
        declarations = [
            (line, token.map[0] + offset + 1)
            for token in _MARKDOWN.parse((root / path).read_text(encoding="utf-8"))
            if token.type == "inline" and token.map is not None
            for offset, line in enumerate(token.content.splitlines())
            if line.startswith("对齐:")
        ]
        if len(declarations) != 1 or not re.fullmatch(
            r"对齐:\s*(?:feat|bugfix|refactor|perf|chore)-\d+\s*", declarations[0][0]
        ):
            problems.append(
                Problem(
                    "SPEC_ALIGNMENT",
                    path,
                    "expected one '对齐: <unit-id>' declaration with only the latest unit",
                    declarations[0][1] if declarations else None,
                )
            )
    return problems


def check_spec_area_indexes(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Check package area coverage and derived Requirement counts."""
    problems: list[Problem] = []
    for entry in _canonical_spec_entries(tracked):
        report = partial(_record_problem, problems, entry)
        entry_path = root / entry
        if not entry_path.is_file():
            report(
                "SPEC_AREA_SOURCE",
                "tracked package spec entry is absent",
            )
            continue

        lines = entry_path.read_text(encoding="utf-8").splitlines()
        heading_index, header_index = _section_table(
            lines, "## Canonical Areas", lambda cells: cells == SPEC_AREA_TABLE_COLUMNS
        )
        if heading_index is None:
            report(
                "SPEC_AREA_TABLE",
                "missing '## Canonical Areas' section",
            )
            continue

        if header_index is None:
            report(
                "SPEC_AREA_TABLE",
                "missing canonical area table or expected three-column header",
                heading_index + 1,
            )
            continue

        if not _has_table_separator(lines, header_index, len(SPEC_AREA_TABLE_COLUMNS)):
            report(
                "SPEC_AREA_TABLE",
                "table header must be followed by a three-column separator",
                header_index + 2,
            )

        indexed_areas: set[RepoPath] = set()
        for line_number, cells in _table_rows(lines, header_index):
            if len(cells) != len(SPEC_AREA_TABLE_COLUMNS):
                report(
                    "SPEC_AREA_ROW",
                    f"expected three columns, found {len(cells)}",
                    line_number,
                )
                continue

            area_match = SPEC_AREA_LINK_RE.fullmatch(cells[0])
            if area_match is None:
                report(
                    "SPEC_AREA_ROW",
                    "Area cell must contain one Markdown link",
                    line_number,
                )
                continue

            area_name, href = area_match.groups()
            link = _resolve_local_link(root, entry, href, line_number)
            if (
                link is None
                or link.is_directory
                or link.target.parent != entry.parent
                or link.target.name == "spec.md"
                or link.target.suffix.lower() != ".md"
            ):
                report(
                    "SPEC_AREA_TARGET",
                    f"{area_name} must link to an area Markdown file in {entry.parent}",
                    line_number,
                )
                continue

            if link.target in indexed_areas:
                report(
                    "SPEC_AREA_DUPLICATE",
                    f"{link.target.name} is indexed more than once",
                    line_number,
                )
            indexed_areas.add(link.target)

            if link.target not in tracked or not (root / link.target).is_file():
                report(
                    "SPEC_AREA_TARGET",
                    f"{area_name} points to missing tracked area {link.target}",
                    line_number,
                )
                continue

            declared_count = cells[2]
            if not declared_count.isdigit():
                report(
                    "SPEC_REQUIREMENT_COUNT",
                    f"{area_name} Requirement count must be an integer",
                    line_number,
                )
                continue
            actual_count = _requirement_heading_count(root / link.target)
            if int(declared_count) != actual_count:
                report(
                    "SPEC_REQUIREMENT_COUNT",
                    f"{area_name} declares {declared_count} Requirements, "
                    f"but {link.target.name} contains {actual_count}",
                    line_number,
                )

        package_area_files = {
            path
            for path in tracked
            if path.parent == entry.parent
            and path.name != "spec.md"
            and path.suffix.lower() == ".md"
        }
        for missing in sorted(package_area_files - indexed_areas):
            report(
                "SPEC_AREA_UNINDEXED",
                f"{missing.name} is not listed in Canonical Areas",
            )
    return problems


def _catalog_test_node_ids(test_cell: str) -> tuple[str, ...]:
    nodes: list[str] = []
    current_file: RepoPath | None = None
    for code in INLINE_CODE_RE.findall(test_cell):
        if code.startswith("::"):
            if current_file is not None:
                nodes.append(f"{current_file.as_posix()}{code}")
            continue
        if ".py::" not in code:
            continue
        file_text, test_name = code.split("::", 1)
        file_path = RepoPath(file_text)
        if file_path.parent == RepoPath("."):
            current_file = E2E_CRITICAL_PATH_TEST_ROOT / file_path
        elif file_path.is_relative_to(E2E_CRITICAL_PATH_TEST_ROOT):
            current_file = file_path
        else:
            continue
        nodes.append(f"{current_file.as_posix()}::{test_name}")
    return tuple(nodes)


def _collect_e2e_test_node_ids(root: Path) -> tuple[set[str], Problem | None]:
    try:
        result = subprocess.run(
            [
                sys.executable,
                "-m",
                "pytest",
                "--collect-only",
                "-q",
                E2E_CRITICAL_PATH_TEST_ROOT.as_posix(),
            ],
            cwd=root,
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
    except subprocess.TimeoutExpired:
        return set(), Problem(
            "E2E_CATALOG_COLLECTION",
            E2E_CRITICAL_PATH_TEST_ROOT,
            "pytest collection exceeded 30 seconds",
        )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip().splitlines()
        summary = detail[-1] if detail else f"pytest exited {result.returncode}"
        return set(), Problem(
            "E2E_CATALOG_COLLECTION",
            E2E_CRITICAL_PATH_TEST_ROOT,
            summary,
        )
    prefix = f"{E2E_CRITICAL_PATH_TEST_ROOT.as_posix()}/"
    nodes = {
        line.strip()
        for line in result.stdout.splitlines()
        if line.startswith(prefix) and "::" in line
    }
    if not nodes:
        return set(), Problem(
            "E2E_CATALOG_COLLECTION",
            E2E_CRITICAL_PATH_TEST_ROOT,
            "pytest collected no critical-path tests",
        )
    return nodes, None


def _node_is_collected(node: str, collected: set[str]) -> bool:
    return node in collected or any(item.startswith(f"{node}[") for item in collected)


def check_e2e_critical_path_catalog(
    root: Path,
    tracked: set[RepoPath],
    *,
    collected_node_ids: set[str] | None = None,
) -> list[Problem]:
    """Check the structural contract between the critical-path table and pytest."""
    catalog = E2E_CRITICAL_PATH_CATALOG
    if catalog not in tracked or not (root / catalog).is_file():
        return []

    text = (root / catalog).read_text(encoding="utf-8")
    lines = text.splitlines()
    header_index = next(
        (
            index
            for index, line in enumerate(lines)
            if _markdown_table_cells(line) == E2E_CATALOG_COLUMNS
        ),
        None,
    )
    if header_index is None:
        return [
            Problem(
                "E2E_CATALOG_TABLE",
                catalog,
                "missing critical-path table or expected five-column header",
            )
        ]

    problems: list[Problem] = []
    report = partial(_record_problem, problems, catalog)
    if not _has_table_separator(lines, header_index, len(E2E_CATALOG_COLUMNS)):
        report(
            "E2E_CATALOG_TABLE",
            "table header must be followed by a five-column separator",
            header_index + 2,
        )

    seen_ids: set[str] = set()
    referenced: list[tuple[int, str, str]] = []
    for line_number, cells in _table_rows(lines, header_index):
        if len(cells) != len(E2E_CATALOG_COLUMNS):
            report(
                "E2E_CATALOG_ROW",
                f"expected five columns, found {len(cells)}",
                line_number,
            )
            continue
        row_id = cells[0]
        if not row_id.isdigit():
            report(
                "E2E_CATALOG_ID",
                f"row id must be an integer, got {row_id!r}",
                line_number,
            )
        elif row_id in seen_ids:
            report(
                "E2E_CATALOG_ID",
                f"duplicate row id {row_id}",
                line_number,
            )
        seen_ids.add(row_id)

        missing_fields = [
            E2E_CATALOG_COLUMNS[index] for index, value in enumerate(cells) if not value
        ]
        if missing_fields:
            report(
                "E2E_CATALOG_ROW",
                f"row {row_id or '?'} has empty fields: {', '.join(missing_fields)}",
                line_number,
            )

        node_ids = _catalog_test_node_ids(cells[2])
        if not node_ids:
            report(
                "E2E_CATALOG_TEST",
                f"row {row_id or '?'} must reference a critical-path pytest node id",
                line_number,
            )
        referenced.extend((line_number, row_id, node) for node in node_ids)

    if not referenced:
        return problems
    if collected_node_ids is None:
        collected_node_ids, collection_problem = _collect_e2e_test_node_ids(root)
        if collection_problem is not None:
            problems.append(collection_problem)
            return problems
    for line_number, row_id, node in referenced:
        if not _node_is_collected(node, collected_node_ids):
            report(
                "E2E_CATALOG_TEST",
                f"row {row_id} references uncollectable test {node}",
                line_number,
            )
    return problems


def check_agent_bootstrap(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Keep resident instructions bounded and the Claude adapter minimal."""
    problems: list[Problem] = []
    agents = RepoPath("AGENTS.md")
    claude = RepoPath("CLAUDE.md")
    if agents not in tracked:
        problems.append(Problem("AGENTS_MISSING", agents, "AGENTS.md must be tracked"))
    elif not (root / agents).is_file():
        problems.append(
            Problem("AGENTS_MISSING", agents, "tracked AGENTS.md is absent")
        )
    else:
        data = (root / agents).read_bytes()
        line_count = len(data.decode("utf-8").splitlines())
        if line_count > AGENTS_MAX_LINES:
            problems.append(
                Problem(
                    "AGENTS_LINES",
                    agents,
                    f"{line_count} lines exceeds budget {AGENTS_MAX_LINES}",
                )
            )
        if len(data) > AGENTS_MAX_BYTES:
            problems.append(
                Problem(
                    "AGENTS_BYTES",
                    agents,
                    f"{len(data)} bytes exceeds budget {AGENTS_MAX_BYTES}",
                )
            )

    if claude not in tracked:
        problems.append(Problem("CLAUDE_MISSING", claude, "CLAUDE.md must be tracked"))
    elif not (root / claude).is_file():
        problems.append(
            Problem("CLAUDE_MISSING", claude, "tracked CLAUDE.md is absent")
        )
    else:
        content = (root / claude).read_text(encoding="utf-8")
        if content not in {"@AGENTS.md", "@AGENTS.md\n"}:
            problems.append(
                Problem(
                    "CLAUDE_ADAPTER",
                    claude,
                    "CLAUDE.md must contain only @AGENTS.md",
                )
            )
    return problems


def _strip_code_ticks(cell: str) -> str:
    stripped = cell.strip()
    if stripped.startswith("`") and stripped.endswith("`") and len(stripped) >= 2:
        return stripped[1:-1].strip()
    return stripped


def parse_platform_parity_matrix(
    path: RepoPath, text: str
) -> tuple[dict[str, tuple[str, str]], list[Problem]]:
    """Parse and validate the ``## 五端对齐矩阵`` Markdown table in a Full design doc."""
    path = RepoPath(path.as_posix())
    lines = text.splitlines()
    heading_index, header_index = _section_table(
        lines, "## 五端对齐矩阵", lambda cells: len(cells) >= 3
    )
    if heading_index is None:
        return {}, [
            Problem(
                "PLATFORM_MATRIX_MISSING",
                path,
                "Full unit design.md must include a '## 五端对齐矩阵' section",
            )
        ]

    if header_index is None:
        return {}, [
            Problem(
                "PLATFORM_MATRIX_TABLE",
                path,
                "missing table under '## 五端对齐矩阵'",
                heading_index + 1,
            )
        ]

    problems: list[Problem] = []
    report = partial(_record_problem, problems, path)
    rows: dict[str, tuple[str, str]] = {}
    for line_number, cells in _table_rows(lines, header_index):
        if len(cells) < 3:
            report(
                "PLATFORM_MATRIX_ROW",
                f"expected at least 3 columns, found {len(cells)}",
                line_number,
            )
            continue
        platform = _strip_code_ticks(cells[0])
        disposition = _strip_code_ticks(cells[1])
        reason = cells[2].strip()
        if platform not in PLATFORM_PARITY_ROWS:
            report(
                "PLATFORM_MATRIX_PLATFORM",
                f"unsupported platform row {platform!r}; expected one of {PLATFORM_PARITY_ROWS}",
                line_number,
            )
            continue
        if platform in rows:
            report(
                "PLATFORM_MATRIX_DUPLICATE",
                f"duplicate platform row {platform!r}",
                line_number,
            )
            continue
        if disposition not in PLATFORM_PARITY_DISPOSITIONS:
            report(
                "PLATFORM_MATRIX_DISPOSITION",
                f"platform {platform!r} disposition {disposition!r} must be one of "
                f"{sorted(PLATFORM_PARITY_DISPOSITIONS)}",
                line_number,
            )
        if not reason:
            report(
                "PLATFORM_MATRIX_REASON",
                f"platform {platform!r} must explain its scope or exemption reason",
                line_number,
            )
        rows[platform] = (disposition, reason)

    for missing in PLATFORM_PARITY_ROWS:
        if missing not in rows:
            report(
                "PLATFORM_MATRIX_INCOMPLETE",
                f"missing required platform row {missing!r} in '## 五端对齐矩阵'",
                heading_index + 1,
            )
    return rows, problems


def _requires_platform_parity_matrix(path: RepoPath, tracked: set[RepoPath]) -> bool:
    if path.name != "design.md" or path.parts[:2] != ("docs", "changes"):
        return False
    unit_dir = path.parent
    if (unit_dir / "fix.md") in tracked or (unit_dir / "problem.md") in tracked:
        return False
    if len(path.parts) == 4 and path.parts[2] not in NON_UNIT_TOP_DIRS:
        return path.parts[2] not in LEGACY_ACTIVE_DESIGN_UNITS
    if len(path.parts) == 5 and path.parts[2] == "archive":
        match = UNIT_DIR_RE.fullmatch(path.parts[3])
        if match is None:
            return False
        unit_number = int(match.group("unit_id").split("-", 1)[1])
        return unit_number >= 800
    return False


def check_platform_parity_matrices(root: Path, tracked: set[RepoPath]) -> list[Problem]:
    """Require five-platform parity matrices on non-legacy Full unit designs."""
    problems: list[Problem] = []
    for path in sorted(tracked):
        if not _requires_platform_parity_matrix(path, tracked):
            continue
        if not (root / path).is_file():
            continue
        _, doc_problems = parse_platform_parity_matrix(
            path, (root / path).read_text(encoding="utf-8")
        )
        problems.extend(doc_problems)
    return problems


def run_checks(root: Path, tracked: set[RepoPath] | None = None) -> list[Problem]:
    """Run all repository knowledge-system checks."""
    tracked = git_tracked_files(root) if tracked is None else tracked
    problems = [
        *check_local_links(root, tracked),
        *check_reachability(root, tracked),
        *check_change_units(root, tracked),
        *check_research_metadata(root, tracked),
        *check_spec_alignment(root, tracked),
        *check_spec_area_indexes(root, tracked),
        *check_e2e_critical_path_catalog(root, tracked),
        *check_agent_bootstrap(root, tracked),
        *check_platform_parity_matrices(root, tracked),
    ]
    return sorted(
        problems,
        key=lambda problem: (
            str(problem.path),
            problem.line or 0,
            problem.code,
            problem.message,
        ),
    )


def main(argv: list[str] | None = None) -> int:
    """CLI entry point."""
    parser = argparse.ArgumentParser(
        description="Check nano-multiagent documentation integrity."
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="repository root (defaults to the checkout containing this script)",
    )
    args = parser.parse_args(argv)
    root = args.repo_root.resolve()
    tracked = git_tracked_files(root)
    problems = run_checks(root, tracked)
    if problems:
        print(f"documentation integrity failed: {len(problems)} problem(s)")
        for problem in problems:
            print(problem.render())
        return 1

    print(
        "documentation integrity passed: "
        f"{len(maintained_markdown_sources(tracked))} maintained Markdown sources, "
        f"{len(required_reachable_files(tracked))} required routes"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
