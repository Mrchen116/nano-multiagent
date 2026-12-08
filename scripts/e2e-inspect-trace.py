#!/usr/bin/env python3
"""Read-only inspector for isolated E2E worktree DSH traces and IM SQLite state."""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import io
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from typing import Any


SESSION_GLOBS = ("session*.jsonl.zstd", "session*.jsonl")
CREDENTIAL_REQUEST_WHITELIST = (
    "request_id",
    "agent_id",
    "consumer_id",
    "credential_slot",
    "delivery_mode",
    "status",
    "created_at",
    "expires_at",
    "resolved_at",
)
WAKEUP_WHITELIST = (
    "wakeup_id",
    "request_id",
    "agent_id",
    "state",
    "created_at",
    "acked_at",
)
ERROR_TEXT_PREFIXES = ("Error:", "ToolOutputError:")


class DecompressorUnavailableError(RuntimeError):
    """Raised when `.zstd` traces exist but no zstd decompressor is available."""


def parse_since_ms(raw: str | None) -> int | None:
    """Parse `--since` as epoch milliseconds or ISO-8601 timestamp (default UTC).

    Args:
        raw: Optional CLI `--since` argument string.

    Returns:
        Unix epoch timestamp in milliseconds, or ``None`` when omitted.

    Raises:
        ValueError: If ``raw`` cannot be parsed as an integer or ISO-8601 timestamp.
    """
    if raw is None or not raw.strip():
        return None
    text = raw.strip()
    if text.isdigit():
        value = int(text)
        return value * 1000 if value < 10_000_000_000 else value
    normalized = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise ValueError(
            f"Invalid --since timestamp {raw!r}: expected epoch ms or ISO-8601."
        ) from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def _timestamp_to_ms(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        num = int(value)
        return num * 1000 if num < 10_000_000_000 else num
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            return parse_since_ms(text)
        except ValueError:
            return None
    return None


def _decompress_zstd_bytes(path: Path) -> tuple[bytes, list[str]]:
    """Decompress a potentially multi-frame `.zstd` trace file with tail tolerance."""
    warnings: list[str] = []
    zstd_bin = shutil.which("zstd")
    if zstd_bin:
        proc = subprocess.run(
            [zstd_bin, "-dc", str(path)],
            check=False,
            capture_output=True,
        )
        if proc.returncode == 0:
            return proc.stdout, warnings
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
        if proc.stdout:
            warnings.append(
                f"zstd partial decode (exit {proc.returncode}): {stderr[:200]}"
            )
            return proc.stdout, warnings
        warnings.append(f"zstd decode failed (exit {proc.returncode}): {stderr[:200]}")
        return b"", warnings

    try:
        import zstandard  # type: ignore[import-not-found]
    except ImportError as exc:
        raise DecompressorUnavailableError(
            f"Cannot read {path}: neither 'zstd' CLI nor Python 'zstandard' package is available."
        ) from exc

    dctx = zstandard.ZstdDecompressor()
    chunks: list[bytes] = []
    try:
        with path.open("rb") as fh:
            with dctx.stream_reader(fh, read_across_frames=True) as reader:
                while True:
                    chunk = reader.read(65536)
                    if not chunk:
                        break
                    chunks.append(chunk)
    except Exception as exc:  # noqa: BLE001
        warnings.append(f"zstandard stream warning (possible torn tail frame): {exc}")
    return b"".join(chunks), warnings


def _read_session_lines(path: Path) -> tuple[list[str], list[str]]:
    if path.suffix == ".zstd":
        raw, warnings = _decompress_zstd_bytes(path)
        text = raw.decode("utf-8", errors="replace")
        return text.splitlines(), warnings
    return path.read_text(encoding="utf-8", errors="replace").splitlines(), []


def _extract_text_blocks(content: Any) -> list[str]:
    if isinstance(content, str):
        return [content] if content.strip() else []
    if not isinstance(content, list):
        return []
    blocks: list[str] = []
    for item in content:
        if isinstance(item, str) and item.strip():
            blocks.append(item)
        elif isinstance(item, dict):
            text = item.get("text")
            if isinstance(text, str) and text.strip():
                blocks.append(text)
    return blocks


def _has_error_prefix(blocks: list[str]) -> bool:
    if not blocks:
        return False
    first = blocks[0].lstrip()
    return first.startswith(ERROR_TEXT_PREFIXES)


def _format_error_obj(err: Any) -> tuple[str | None, str]:
    if not err:
        return None, ""
    if isinstance(err, dict):
        name = err.get("name") or err.get("code")
        msg = err.get("message") or json.dumps(err, ensure_ascii=False)
        return (str(name) if name is not None else None), str(msg)
    return None, str(err)


def inspect_session_file(
    path: Path,
    *,
    since_ms: int | None = None,
) -> dict[str, Any]:
    """Parse a single DSH v4 JSONL/zstd session file and collect tool calls and errors.

    Args:
        path: Path to `session*.jsonl.zstd` or `session*.jsonl`.
        since_ms: Optional event-time lower bound in epoch ms.

    Returns:
        Structured dictionary summarizing session metadata, tool calls, errors, and warnings.
    """
    lines, parse_warnings = _read_session_lines(path)
    session_meta: dict[str, Any] = {
        "session_id": None,
        "agent_preset": None,
        "delegation_depth": None,
        "created_at_ms": None,
    }
    turns_seen: set[int] = set()
    calls: dict[str, dict[str, Any]] = {}
    call_order: list[str] = []
    latest_assistant_preview = ""

    for line_no, raw_line in enumerate(lines, start=1):
        stripped = raw_line.strip()
        if not stripped:
            continue
        try:
            event = json.loads(stripped)
        except json.JSONDecodeError as exc:
            parse_warnings.append(f"line {line_no}: malformed JSON ({exc.msg})")
            continue
        if not isinstance(event, dict):
            continue

        ev_type = event.get("type")
        if ev_type == "session":
            session_meta["session_id"] = event.get("id")
            session_meta["agent_preset"] = event.get("agentPreset")
            session_meta["delegation_depth"] = event.get("delegationDepth")
            session_meta["created_at_ms"] = _timestamp_to_ms(event.get("createdAt"))
            continue

        ev_time = _timestamp_to_ms(event.get("time"))
        if since_ms is not None and ev_time is not None and ev_time < since_ms:
            continue

        data = event.get("data")
        if not isinstance(data, dict):
            continue

        turn = data.get("turn")
        if isinstance(turn, int):
            turns_seen.add(turn)

        if ev_type == "tool/call":
            call_id = str(data.get("callId") or f"anon-call-{line_no}")
            if call_id not in calls:
                call_order.append(call_id)
                calls[call_id] = {
                    "call_id": call_id,
                    "tool_name": str(data.get("name") or "<unknown>"),
                    "turn": turn,
                    "step": data.get("step"),
                    "time_ms": ev_time,
                    "arguments_preview": str(data.get("arguments") or "")[:200],
                    "is_ptc": False,
                    "is_error": False,
                    "error_name": None,
                    "error_text": "",
                }
            else:
                entry = calls[call_id]
                if entry["tool_name"] == "<unknown>" and data.get("name"):
                    entry["tool_name"] = str(data["name"])
                if not entry["arguments_preview"] and data.get("arguments"):
                    entry["arguments_preview"] = str(data["arguments"])[:200]
                if entry["time_ms"] is None:
                    entry["time_ms"] = ev_time

        elif ev_type == "tool/result":
            msg = data.get("message")
            msg_dict = msg if isinstance(msg, dict) else {}
            source = msg_dict.get("source")
            source_dict = source if isinstance(source, dict) else {}
            call_id = str(
                msg_dict.get("toolCallId")
                or source_dict.get("callId")
                or data.get("callId")
                or f"anon-result-{line_no}"
            )
            if call_id not in calls:
                call_order.append(call_id)
                calls[call_id] = {
                    "call_id": call_id,
                    "tool_name": str(data.get("name") or "<unknown>"),
                    "turn": turn,
                    "step": data.get("step"),
                    "time_ms": ev_time,
                    "arguments_preview": "",
                    "is_ptc": False,
                    "is_error": False,
                    "error_name": None,
                    "error_text": "",
                }
            entry = calls[call_id]
            blocks = _extract_text_blocks(msg_dict.get("content"))
            err_name, err_msg = _format_error_obj(data.get("error"))
            is_err = (
                bool(msg_dict.get("isError") is True)
                or bool(data.get("error"))
                or _has_error_prefix(blocks)
            )
            if is_err:
                entry["is_error"] = True
                if err_name and not entry["error_name"]:
                    entry["error_name"] = err_name
                if blocks:
                    entry["error_text"] = blocks[0][:400]
                elif err_msg and not entry["error_text"]:
                    entry["error_text"] = err_msg[:400]
            if entry["time_ms"] is None:
                entry["time_ms"] = ev_time

        elif ev_type == "tool/ptc-dispatch":
            sub_id = str(data.get("subCallId") or f"ptc-{line_no}")
            if sub_id not in calls:
                call_order.append(sub_id)
                calls[sub_id] = {
                    "call_id": sub_id,
                    "tool_name": str(data.get("name") or "<ptc-unknown>"),
                    "turn": turn,
                    "step": data.get("step"),
                    "time_ms": ev_time,
                    "arguments_preview": str(data.get("arguments") or "")[:200],
                    "is_ptc": True,
                    "is_error": False,
                    "error_name": None,
                    "error_text": "",
                }
            entry = calls[sub_id]
            blocks = _extract_text_blocks(data.get("content"))
            err_name, err_msg = _format_error_obj(data.get("error"))
            if (
                data.get("isError") is True
                or bool(data.get("error"))
                or _has_error_prefix(blocks)
            ):
                entry["is_error"] = True
                if err_name and not entry["error_name"]:
                    entry["error_name"] = err_name
                if blocks:
                    entry["error_text"] = blocks[0][:400]
                elif err_msg and not entry["error_text"]:
                    entry["error_text"] = err_msg[:400]

        elif ev_type == "assistant/message":
            msg = data.get("message")
            if isinstance(msg, dict):
                blocks = _extract_text_blocks(msg.get("content"))
                if blocks:
                    latest_assistant_preview = " ".join(blocks).strip()[:240]

    tool_counts = Counter(calls[cid]["tool_name"] for cid in call_order)
    tool_errors = [
        {
            "call_id": calls[cid]["call_id"],
            "tool_name": calls[cid]["tool_name"],
            "turn": calls[cid]["turn"],
            "step": calls[cid]["step"],
            "time_ms": calls[cid]["time_ms"],
            "is_ptc": calls[cid]["is_ptc"],
            "arguments_preview": calls[cid]["arguments_preview"],
            "error_name": calls[cid]["error_name"],
            "error_text": calls[cid]["error_text"],
        }
        for cid in call_order
        if calls[cid]["is_error"]
    ]

    return {
        "path": str(path),
        "session_id": session_meta["session_id"],
        "agent_preset": session_meta["agent_preset"],
        "delegation_depth": session_meta["delegation_depth"],
        "turns": len(turns_seen),
        "tool_calls_total": len(call_order),
        "tool_counts": dict(sorted(tool_counts.items())),
        "tool_errors": tool_errors,
        "latest_assistant_preview": latest_assistant_preview,
        "parse_warnings": parse_warnings,
    }


def _discover_session_files(wt_dir: Path) -> list[Path]:
    runtime_root = wt_dir / ".dsh-runtime"
    if not runtime_root.is_dir():
        return []
    found: set[Path] = set()
    for pattern in SESSION_GLOBS:
        for candidate in runtime_root.rglob(pattern):
            if candidate.is_file():
                found.add(candidate)
    return sorted(found, key=lambda p: p.as_posix())


def _resolve_im_db_path(wt_dir: Path) -> Path | None:
    for rel in ("data/im_service.sqlite3", "data/im.sqlite3"):
        candidate = wt_dir / rel
        if candidate.is_file():
            return candidate
    return None


def _query_whitelisted_rows(
    conn: sqlite3.Connection,
    table: str,
    whitelist: tuple[str, ...],
    *,
    since_ms: int | None,
) -> list[dict[str, Any]]:
    col_rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    existing_cols = {row[1] for row in col_rows}
    selected = [col for col in whitelist if col in existing_cols]
    if not selected:
        return []
    col_sql = ", ".join(selected)
    rows = conn.execute(f"SELECT {col_sql} FROM {table}").fetchall()
    result: list[dict[str, Any]] = []
    for row in rows:
        item = dict(zip(selected, row, strict=True))
        if since_ms is not None and "created_at" in item:
            created_ms = _timestamp_to_ms(item["created_at"])
            if created_ms is not None and created_ms < since_ms:
                continue
        result.append(item)
    return result


def inspect_im_db(wt_dir: Path, *, since_ms: int | None = None) -> dict[str, Any]:
    """Inspect isolated IM SQLite credential/wakeup tables strictly read-only.

    Args:
        wt_dir: Isolated E2E runtime directory.
        since_ms: Optional lower bound on `created_at` timestamps (epoch ms).

    Returns:
        Non-sensitive summary of credential requests and wakeup states.
    """
    db_path = _resolve_im_db_path(wt_dir)
    if db_path is None:
        return {
            "present": False,
            "path": None,
            "tables_present": {
                "credential_requests": False,
                "agent_credential_wakeups": False,
            },
            "credential_requests_by_status": {},
            "credential_requests": [],
            "wakeups_by_state": {},
            "pending_wakeups": [],
        }

    uri = f"{db_path.resolve().as_uri()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        conn.execute("PRAGMA query_only = ON")
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        has_cred = "credential_requests" in tables
        has_wakeups = "agent_credential_wakeups" in tables

        cred_rows = (
            _query_whitelisted_rows(
                conn,
                "credential_requests",
                CREDENTIAL_REQUEST_WHITELIST,
                since_ms=since_ms,
            )
            if has_cred
            else []
        )
        wakeup_rows = (
            _query_whitelisted_rows(
                conn,
                "agent_credential_wakeups",
                WAKEUP_WHITELIST,
                since_ms=since_ms,
            )
            if has_wakeups
            else []
        )
    finally:
        conn.close()

    cred_by_status = Counter(str(row.get("status") or "unknown") for row in cred_rows)
    wakeups_by_state = Counter(
        str(row.get("state") or "unknown") for row in wakeup_rows
    )
    pending_wakeups = [
        row for row in wakeup_rows if str(row.get("state") or "").lower() != "acked"
    ]

    return {
        "present": True,
        "path": str(db_path),
        "tables_present": {
            "credential_requests": has_cred,
            "agent_credential_wakeups": has_wakeups,
        },
        "credential_requests_by_status": dict(sorted(cred_by_status.items())),
        "credential_requests": cred_rows,
        "wakeups_by_state": dict(sorted(wakeups_by_state.items())),
        "pending_wakeups": pending_wakeups,
    }


def inspect_worktree_runtime(
    wt_dir: Path,
    *,
    since_ms: int | None = None,
) -> dict[str, Any]:
    """Audit all DSH session traces and IM SQLite state under an isolated `--wt` dir.

    Args:
        wt_dir: Isolated E2E worktree runtime directory.
        since_ms: Optional event/record lower-bound timestamp in epoch ms.

    Returns:
        Full structured audit report dictionary.
    """
    resolved = wt_dir.resolve()
    session_files = _discover_session_files(resolved)
    sessions = [inspect_session_file(p, since_ms=since_ms) for p in session_files]
    im_db = inspect_im_db(resolved, since_ms=since_ms)

    return {
        "wt_dir": str(resolved),
        "since_ms": since_ms,
        "summary": {
            "session_count": len(sessions),
            "tool_calls_total": sum(s["tool_calls_total"] for s in sessions),
            "tool_errors_total": sum(len(s["tool_errors"]) for s in sessions),
            "parse_warnings_total": sum(len(s["parse_warnings"]) for s in sessions),
        },
        "sessions": sessions,
        "im_db": im_db,
    }


def format_human_report(report: dict[str, Any]) -> str:
    """Render a concise, human-readable audit report."""
    buf = io.StringIO()
    summary = report["summary"]
    buf.write(f"E2E Trace Audit: {report['wt_dir']}\n")
    buf.write(
        f"Sessions: {summary['session_count']} | "
        f"Tool calls: {summary['tool_calls_total']} | "
        f"Tool errors: {summary['tool_errors_total']} | "
        f"Parse warnings: {summary['parse_warnings_total']}\n"
    )
    if summary["session_count"] == 0:
        buf.write(
            "  (no session*.jsonl / session*.jsonl.zstd traces found under .dsh-runtime)\n"
        )

    for session in report["sessions"]:
        label = (
            session["agent_preset"]
            or session["session_id"]
            or Path(session["path"]).name
        )
        buf.write(
            f"\n- [{label}] calls={session['tool_calls_total']} "
            f"errors={len(session['tool_errors'])} turns={session['turns']} "
            f"path={session['path']}\n"
        )
        if session["tool_counts"]:
            counts_str = ", ".join(
                f"{name}={count}" for name, count in session["tool_counts"].items()
            )
            buf.write(f"  tools: {counts_str}\n")
        for err in session["tool_errors"]:
            err_tag = f" ({err['error_name']})" if err["error_name"] else ""
            ptc_tag = " [ptc]" if err["is_ptc"] else ""
            buf.write(
                f"  ERROR{ptc_tag} turn={err['turn']} step={err['step']} "
                f"tool={err['tool_name']}{err_tag} call_id={err['call_id']}: "
                f"{err['error_text']}\n"
            )
        for warning in session["parse_warnings"]:
            buf.write(f"  WARNING: {warning}\n")

    im_db = report["im_db"]
    if not im_db["present"]:
        buf.write("\nIM DB: not present\n")
    else:
        buf.write(f"\nIM DB: {im_db['path']}\n")
        buf.write(f"  tables_present: {json.dumps(im_db['tables_present'])}\n")
        if im_db["tables_present"]["credential_requests"]:
            buf.write(
                "  credential_requests_by_status: "
                f"{json.dumps(im_db['credential_requests_by_status'])}\n"
            )
        if im_db["tables_present"]["agent_credential_wakeups"]:
            buf.write(
                "  wakeups_by_state: "
                f"{json.dumps(im_db['wakeups_by_state'])} "
                f"(pending={len(im_db['pending_wakeups'])})\n"
            )
            for item in im_db["pending_wakeups"]:
                buf.write(f"  PENDING_WAKEUP: {json.dumps(item, ensure_ascii=False)}\n")
    return buf.getvalue()


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--wt",
        type=Path,
        required=True,
        help="Path to the isolated E2E worktree runtime directory.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="as_json",
        help="Emit machine-readable JSON instead of human summary.",
    )
    parser.add_argument(
        "--fail-on-tool-error",
        action="store_true",
        help="Exit with code 1 if any DSH tool call ended in error.",
    )
    parser.add_argument(
        "--fail-on-pending-wakeups",
        action="store_true",
        help="Exit with code 1 if any IM agent_credential_wakeups row is not acked.",
    )
    parser.add_argument(
        "--since",
        default=None,
        help="Only include events/records at or after this epoch ms or ISO-8601 timestamp (default UTC).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    """CLI entry point for isolated E2E trace and IM state inspection."""
    args = _parse_args(argv)
    if not args.wt.is_dir():
        print(f"Error: --wt directory does not exist: {args.wt}", file=sys.stderr)
        return 2

    try:
        since_ms = parse_since_ms(args.since)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    try:
        report = inspect_worktree_runtime(args.wt, since_ms=since_ms)
    except DecompressorUnavailableError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    if args.as_json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(format_human_report(report), end="")

    failed = False
    if args.fail_on_tool_error and report["summary"]["tool_errors_total"] > 0:
        failed = True
    if args.fail_on_pending_wakeups and report["im_db"]["pending_wakeups"]:
        failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
