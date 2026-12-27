#!/usr/bin/env python3
"""Resolve and persist an immutable PR change manifest shared across CI gates."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import subprocess
import sys


SHA_RE = re.compile(r"^[0-9a-fA-F]{40}$")
REFERENCE_DOC_PREFIX = (
    "packages/personal-assistant/assets/skills/nanoassistant-docs/references/"
)


@dataclass(frozen=True)
class ChangeEntry:
    """Normalized file diff entry derived from Git `-z` output."""

    status: str
    path: str
    old_path: str | None = None
    lines_changed: int | None = 0
    is_binary: bool = False

    @property
    def touched_paths(self) -> tuple[str, ...]:
        """Return both rename/copy source and destination paths when present."""
        if self.old_path is not None:
            return (self.old_path, self.path)
        return (self.path,)

    def to_dict(self) -> dict[str, object]:
        """Serialize entry to a JSON-compatible dictionary."""
        return {
            "status": self.status,
            "path": self.path,
            "old_path": self.old_path,
            "lines_changed": self.lines_changed,
            "is_binary": self.is_binary,
        }

    @classmethod
    def from_dict(cls, raw: dict[str, object]) -> ChangeEntry:
        """Deserialize entry from a manifest JSON dictionary."""
        status = raw.get("status")
        path = raw.get("path")
        old_path = raw.get("old_path")
        lines_changed = raw.get("lines_changed")
        is_binary = raw.get("is_binary", False)
        if not isinstance(status, str) or not status:
            raise ValueError("Manifest entry missing non-empty 'status'")
        if not isinstance(path, str) or not path:
            raise ValueError("Manifest entry missing non-empty 'path'")
        if old_path is not None and not isinstance(old_path, str):
            raise ValueError("Manifest entry 'old_path' must be a string or null")
        if lines_changed is not None and not isinstance(lines_changed, int):
            raise ValueError("Manifest entry 'lines_changed' must be an int or null")
        if not isinstance(is_binary, bool):
            raise ValueError("Manifest entry 'is_binary' must be a bool")
        return cls(
            status=status,
            path=path,
            old_path=old_path,
            lines_changed=lines_changed,
            is_binary=is_binary,
        )


@dataclass(frozen=True)
class ChangeManifest:
    """Immutable PR diff range, tested commit identity, and shared changed-file list."""

    event_name: str
    base_ref: str
    base_sha: str
    head_sha: str
    merge_base: str
    tested_sha: str
    entries: tuple[ChangeEntry, ...]
    changed_paths: tuple[str, ...]
    package_paths: tuple[str, ...]
    added_paths: tuple[str, ...]

    @property
    def diff_range(self) -> str:
        """Return the immutable two-dot diff range from merge_base to head_sha."""
        return f"{self.merge_base}..{self.head_sha}"

    def to_dict(self) -> dict[str, object]:
        """Serialize manifest to a JSON-compatible dictionary."""
        return {
            "schema_version": 1,
            "event_name": self.event_name,
            "base_ref": self.base_ref,
            "base_sha": self.base_sha,
            "head_sha": self.head_sha,
            "merge_base": self.merge_base,
            "tested_sha": self.tested_sha,
            "entries": [entry.to_dict() for entry in self.entries],
            "changed_paths": list(self.changed_paths),
            "package_paths": list(self.package_paths),
            "added_paths": list(self.added_paths),
        }

    @classmethod
    def from_dict(cls, raw: dict[str, object]) -> ChangeManifest:
        """Deserialize and validate a manifest JSON dictionary."""
        if raw.get("schema_version") != 1:
            raise ValueError(
                f"Unsupported change manifest schema_version: {raw.get('schema_version')!r}"
            )
        for key in ("base_sha", "head_sha", "merge_base", "tested_sha"):
            value = raw.get(key)
            if not isinstance(value, str) or not SHA_RE.fullmatch(value):
                raise ValueError(
                    f"Manifest field {key!r} must be a 40-char commit SHA, got {value!r}"
                )
        raw_entries = raw.get("entries")
        if not isinstance(raw_entries, list):
            raise ValueError("Manifest field 'entries' must be a list")
        entries = tuple(
            ChangeEntry.from_dict(item)
            for item in raw_entries
            if isinstance(item, dict)
        )
        if len(entries) != len(raw_entries):
            raise ValueError("Manifest 'entries' contains non-object item")
        changed_paths, package_paths, added_paths = derive_path_lists(entries)
        return cls(
            event_name=str(raw.get("event_name", "pull_request")),
            base_ref=str(raw.get("base_ref", "")),
            base_sha=str(raw["base_sha"]).lower(),
            head_sha=str(raw["head_sha"]).lower(),
            merge_base=str(raw["merge_base"]).lower(),
            tested_sha=str(raw["tested_sha"]).lower(),
            entries=entries,
            changed_paths=changed_paths,
            package_paths=package_paths,
            added_paths=added_paths,
        )


def derive_path_lists(
    entries: tuple[ChangeEntry, ...] | list[ChangeEntry],
) -> tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...]]:
    """Derive canonical changed, package-triggering, and added path tuples from entries."""
    changed: list[str] = []
    seen_changed: set[str] = set()
    package: list[str] = []
    seen_package: set[str] = set()
    added: list[str] = []
    seen_added: set[str] = set()

    for entry in entries:
        is_in_place_ref_doc = (
            entry.status == "M"
            and entry.old_path is None
            and entry.path.startswith(REFERENCE_DOC_PREFIX)
            and entry.path.endswith(".md")
        )
        for touched in entry.touched_paths:
            if touched not in seen_changed:
                seen_changed.add(touched)
                changed.append(touched)
            if not is_in_place_ref_doc and touched not in seen_package:
                seen_package.add(touched)
                package.append(touched)
        if entry.status == "A" and entry.path not in seen_added:
            seen_added.add(entry.path)
            added.append(entry.path)

    return tuple(changed), tuple(package), tuple(added)


def _git_bytes(repo_root: Path, *args: str) -> bytes:
    proc = subprocess.run(
        ["git", *args],
        cwd=repo_root,
        check=False,
        capture_output=True,
    )
    if proc.returncode != 0:
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"git {' '.join(args)} failed: {stderr}")
    return proc.stdout


def resolve_commit(repo_root: Path, ref: str) -> str:
    """Resolve a git ref or SHA to its canonical 40-char commit SHA."""
    cleaned = ref.strip()
    if not cleaned:
        raise RuntimeError("Empty git revision reference")
    out = _git_bytes(
        repo_root,
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        f"{cleaned}^{{commit}}",
    )
    sha = out.decode("utf-8").strip().lower()
    if not SHA_RE.fullmatch(sha):
        raise RuntimeError(
            f"Resolved revision {ref!r} is not a valid commit SHA: {sha!r}"
        )
    return sha


def resolve_base_ref(repo_root: Path, raw_base_ref: str) -> str:
    """Resolve a local or remote branch/commit ref for non-manifest CLI runs."""
    base_ref = raw_base_ref.strip() or "origin/develop"
    candidates: list[str] = []
    if not base_ref.startswith("origin/") and not SHA_RE.fullmatch(base_ref):
        candidates.append(f"origin/{base_ref}")
    candidates.append(base_ref)
    for candidate in candidates:
        probe = subprocess.run(
            [
                "git",
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                f"{candidate}^{{commit}}",
            ],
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


def build_change_manifest(
    repo_root: Path,
    *,
    base_sha: str,
    head_sha: str,
    tested_sha: str = "HEAD",
    event_name: str = "pull_request",
    base_ref: str = "",
) -> ChangeManifest:
    """Build an immutable PR change manifest from explicit base and head commits.

    Args:
        repo_root: Git repository root directory.
        base_sha: Fixed base commit SHA (or resolvable ref) for the PR event.
        head_sha: Fixed PR head commit SHA (or resolvable ref).
        tested_sha: Actual checked-out commit being tested (e.g. `GITHUB_SHA` or `HEAD`).
        event_name: GitHub Actions event name.
        base_ref: Target branch name for diagnostics.

    Returns:
        ChangeManifest containing resolved commit SHAs, diff entries, and derived path lists.
    """
    resolved_base = resolve_commit(repo_root, base_sha)
    resolved_head = resolve_commit(repo_root, head_sha)
    resolved_tested = resolve_commit(repo_root, tested_sha)
    merge_base = (
        _git_bytes(repo_root, "merge-base", resolved_base, resolved_head)
        .decode("utf-8")
        .strip()
        .lower()
    )
    if not SHA_RE.fullmatch(merge_base):
        raise RuntimeError(
            f"Unable to compute merge-base for {resolved_base} and {resolved_head}"
        )

    status_raw = _git_bytes(
        repo_root, "diff", "--name-status", "-z", merge_base, resolved_head
    )
    numstat_raw = _git_bytes(
        repo_root, "diff", "--numstat", "-z", merge_base, resolved_head
    )
    numstats = _parse_numstat_z(numstat_raw)
    entries = tuple(
        ChangeEntry(
            status=status,
            path=path,
            old_path=old_path,
            lines_changed=numstats.get((path, old_path), (0, False))[0],
            is_binary=numstats.get((path, old_path), (0, False))[1],
        )
        for status, path, old_path in _parse_name_status_z(status_raw)
    )
    changed_paths, package_paths, added_paths = derive_path_lists(entries)
    return ChangeManifest(
        event_name=event_name,
        base_ref=base_ref,
        base_sha=resolved_base,
        head_sha=resolved_head,
        merge_base=merge_base,
        tested_sha=resolved_tested,
        entries=entries,
        changed_paths=changed_paths,
        package_paths=package_paths,
        added_paths=added_paths,
    )


def write_manifest(manifest: ChangeManifest, output_path: Path) -> None:
    """Persist a ChangeManifest to disk as UTF-8 JSON."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(manifest.to_dict(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def load_manifest(manifest_path: Path) -> ChangeManifest:
    """Load and validate a ChangeManifest from a JSON file."""
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(
            f"Unable to read change manifest {manifest_path}: {exc}"
        ) from exc
    if not isinstance(raw, dict):
        raise RuntimeError(f"Change manifest {manifest_path} must be a JSON object")
    try:
        return ChangeManifest.from_dict(raw)
    except ValueError as exc:
        raise RuntimeError(f"Invalid change manifest {manifest_path}: {exc}") from exc


def format_manifest_summary(manifest: ChangeManifest) -> str:
    """Format a concise human-readable identity line for CI logs."""
    return (
        f"base={manifest.base_sha[:12]} head={manifest.head_sha[:12]} "
        f"merge_base={manifest.merge_base[:12]} tested={manifest.tested_sha[:12]}"
    )


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", type=Path, default=None)
    parser.add_argument(
        "--event-name", default=os.environ.get("GITHUB_EVENT_NAME", "pull_request")
    )
    parser.add_argument("--base-ref", default=os.environ.get("GITHUB_BASE_REF", ""))
    parser.add_argument("--base-sha", default=os.environ.get("PR_BASE_SHA", ""))
    parser.add_argument("--head-sha", default=os.environ.get("PR_HEAD_SHA", ""))
    parser.add_argument("--tested-sha", default=os.environ.get("TESTED_SHA", "HEAD"))
    parser.add_argument("--output", type=Path, required=True)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """CLI entry point to resolve and write an immutable PR change manifest."""
    args = _parse_args(argv)
    repo_root = (args.repo_root or Path.cwd()).resolve()
    base_sha = args.base_sha.strip()
    head_sha = args.head_sha.strip()
    tested_sha = args.tested_sha.strip() or "HEAD"

    if args.event_name == "pull_request":
        if not SHA_RE.fullmatch(base_sha):
            print(
                f"Invalid or missing --base-sha for pull_request event: {base_sha!r}",
                file=sys.stderr,
            )
            return 1
        if not SHA_RE.fullmatch(head_sha):
            print(
                f"Invalid or missing --head-sha for pull_request event: {head_sha!r}",
                file=sys.stderr,
            )
            return 1
    else:
        base_sha = base_sha or resolve_base_ref(repo_root, args.base_ref)
        head_sha = head_sha or "HEAD"

    try:
        manifest = build_change_manifest(
            repo_root,
            base_sha=base_sha,
            head_sha=head_sha,
            tested_sha=tested_sha,
            event_name=args.event_name,
            base_ref=args.base_ref.strip(),
        )
        write_manifest(manifest, args.output)
    except (OSError, RuntimeError) as exc:
        print(f"Failed to resolve PR change manifest: {exc}", file=sys.stderr)
        return 1

    print(
        f"Resolved PR change manifest: {len(manifest.changed_paths)} path(s) "
        f"({format_manifest_summary(manifest)}) -> {args.output}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
