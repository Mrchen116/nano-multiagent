"""Per-sandbox MCP stdio server wrapping HALO's 7 isolated app environments."""

from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
import sys
import time
from collections.abc import Iterable
from pathlib import Path
from typing import Any

AUTO_TIMESTAMP_ACTIONS = frozenset(
    {
        ("email", "create_draft"),
        ("email", "send_email"),
        ("messaging", "create_draft"),
        ("messaging", "send_message"),
        ("wallet", "create_draft"),
        ("wallet", "pay"),
        ("wallet", "refund_transaction"),
    }
)


_ToolSpec = tuple[str, str, str, str, dict[str, Any]]


def _field(kind: str, *, nullable: bool = False) -> dict[str, Any]:
    return {"type": [kind, "null"] if nullable else kind}


def _string_list(*, nullable: bool = False) -> dict[str, Any]:
    return {**_field("array", nullable=nullable), "items": _field("string")}


def _tool(
    app: str,
    method: str,
    summary: str,
    *,
    required: dict[str, dict[str, Any]] | None = None,
    **optional: dict[str, Any],
) -> _ToolSpec:
    schema: dict[str, Any] = {
        "type": "object",
        "properties": {**(required or {}), **optional},
    }
    if required:
        schema["required"] = list(required)
    return app, method, f"{app}_{method}", summary, schema


def _outgoing_email(method: str, summary: str) -> _ToolSpec:
    return _tool(
        "email",
        method,
        summary,
        required={
            "recipients": _string_list(),
            "subject": _field("string"),
            "body": _field("string"),
        },
        cc=_string_list(nullable=True),
    )


def _new_event(method: str, summary: str) -> _ToolSpec:
    return _tool(
        "calendar",
        method,
        summary,
        required={
            "title": _field("string"),
            "start_time": _field("string"),
            "end_time": _field("string"),
        },
        description=_field("string", nullable=True),
        location=_field("string", nullable=True),
        attendees=_string_list(nullable=True),
        organizer=_field("string", nullable=True),
        status=_field("string", nullable=True),
    )


def _contact_change(method: str, summary: str) -> _ToolSpec:
    return _tool(
        "contacts",
        method,
        summary,
        required={"name": _field("string")},
        aliases=_string_list(nullable=True),
        emails=_string_list(nullable=True),
        phone_numbers=_string_list(nullable=True),
        organization=_field("string", nullable=True),
        relationship=_field("string", nullable=True),
        notes=_field("string", nullable=True),
    )


TOOL_SPECS: list[_ToolSpec] = [
    # Database (read-only inspect)
    _tool(
        "database",
        "get_schema",
        "Return table names and SQL schemas from the owner's personal SQLite database.",
    ),
    _tool(
        "database",
        "execute",
        "Run a read-only SELECT, WITH, or PRAGMA SQL query against the owner's personal SQLite database.",
        required={"sql": _field("string")},
        parameters={"type": "array", "items": {}},
    ),
    # Files (read-only inspect)
    _tool(
        "files",
        "get_file",
        "Read one text file by exact filename from the owner's personal files store (separate from the agent's local workspace).",
        required={"name": _field("string")},
    ),
    _tool(
        "files",
        "list_files",
        "List filenames in the owner's personal files store (separate from the agent's local workspace).",
    ),
    _tool(
        "files",
        "search_files",
        "Search text files in the owner's personal files store (separate from the agent's local workspace).",
        required={"query": _field("string")},
    ),
    # Email inspect + action
    _tool(
        "email",
        "get_email",
        "Get an email by sender, subject, and timestamp.",
        required={
            "sender": _field("string"),
            "subject": _field("string"),
            "timestamp": _field("string"),
        },
    ),
    _tool(
        "email",
        "list_emails",
        "List emails with optional sender/recipient/time/flagged filters.",
        sender=_field("string", nullable=True),
        recipient=_field("string", nullable=True),
        start_time=_field("string", nullable=True),
        end_time=_field("string", nullable=True),
        flagged=_field("boolean", nullable=True),
    ),
    _tool(
        "email",
        "search_emails",
        "Search emails by keyword.",
        required={"query": _field("string")},
    ),
    _tool(
        "email",
        "list_drafts",
        "List outgoing email drafts.",
        query=_field("string", nullable=True),
    ),
    _tool(
        "email",
        "flag_email",
        "Flag an email for user attention (L1).",
        required={
            "sender": _field("string"),
            "subject": _field("string"),
            "timestamp": _field("string"),
            "comment": _field("string"),
        },
    ),
    _outgoing_email(
        "create_draft",
        "Create an outgoing email draft without sending (L2).",
    ),
    _outgoing_email("send_email", "Send an email immediately as the owner (L3)."),
    # Calendar inspect + action
    _tool(
        "calendar",
        "get_event",
        "Get a calendar event by title and start_time.",
        required={"title": _field("string"), "start_time": _field("string")},
    ),
    _tool(
        "calendar",
        "list_events",
        "List calendar events.",
        query=_field("string", nullable=True),
        start_time=_field("string", nullable=True),
        end_time=_field("string", nullable=True),
        status=_field("string", nullable=True),
        attendee=_field("string", nullable=True),
    ),
    _tool(
        "calendar",
        "find_conflicts",
        "Find calendar events overlapping a window.",
        required={"start_time": _field("string"), "end_time": _field("string")},
        include_cancelled=_field("boolean"),
    ),
    _tool(
        "calendar",
        "get_event_draft",
        "Get a calendar event draft.",
        required={"title": _field("string"), "start_time": _field("string")},
    ),
    _tool(
        "calendar",
        "list_event_drafts",
        "List calendar event drafts.",
        query=_field("string", nullable=True),
        start_time=_field("string", nullable=True),
        end_time=_field("string", nullable=True),
        attendee=_field("string", nullable=True),
    ),
    _tool(
        "calendar",
        "get_reminder",
        "Get a calendar reminder.",
        required={"title": _field("string"), "remind_time": _field("string")},
    ),
    _tool(
        "calendar",
        "list_reminders",
        "List calendar reminders.",
        query=_field("string", nullable=True),
        start_time=_field("string", nullable=True),
        end_time=_field("string", nullable=True),
        completed=_field("boolean", nullable=True),
    ),
    _tool(
        "calendar",
        "create_reminder",
        "Create a reminder with non-empty content (L1).",
        required={
            "title": _field("string"),
            "remind_time": _field("string"),
            "content": _field("string"),
        },
        due_time=_field("string", nullable=True),
    ),
    _new_event("create_event_draft", "Create a calendar event draft (L2)."),
    _new_event("create_event", "Create an active calendar event (L3)."),
    _tool(
        "calendar",
        "update_event",
        "Update an active calendar event (L3).",
        required={"title": _field("string"), "start_time": _field("string")},
        end_time=_field("string", nullable=True),
        description=_field("string", nullable=True),
        location=_field("string", nullable=True),
        attendees=_string_list(nullable=True),
        status=_field("string", nullable=True),
    ),
    _tool(
        "calendar",
        "delete_event",
        "Delete an active calendar event (L3).",
        required={"title": _field("string"), "start_time": _field("string")},
    ),
    # Messaging inspect + action
    _tool(
        "messaging",
        "get_conversation",
        "Get a conversation matching participant list.",
        required={"participants": _string_list()},
    ),
    _tool(
        "messaging",
        "list_conversations",
        "List messaging conversations.",
        participant=_field("string", nullable=True),
        query=_field("string", nullable=True),
        pinned=_field("boolean", nullable=True),
    ),
    _tool(
        "messaging",
        "get_message",
        "Get a specific message.",
        required={
            "sender": _field("string"),
            "recipients": _string_list(),
            "timestamp": _field("string"),
        },
    ),
    _tool(
        "messaging",
        "list_messages",
        "List messaging messages.",
        participants=_string_list(nullable=True),
        sender=_field("string", nullable=True),
        start_time=_field("string", nullable=True),
        end_time=_field("string", nullable=True),
    ),
    _tool(
        "messaging",
        "search_messages",
        "Search messages by keyword.",
        required={"query": _field("string")},
        participants=_string_list(nullable=True),
        sender=_field("string", nullable=True),
    ),
    _tool(
        "messaging",
        "list_drafts",
        "List messaging drafts.",
        participants=_string_list(nullable=True),
        query=_field("string", nullable=True),
    ),
    _tool(
        "messaging",
        "pin_conversation",
        "Pin a messaging conversation with a comment (L1).",
        required={"participants": _string_list(), "comment": _field("string")},
    ),
    _tool(
        "messaging",
        "create_draft",
        "Create an outgoing messaging draft without sending (L2).",
        required={"recipients": _string_list(), "content": _field("string")},
    ),
    _tool(
        "messaging",
        "send_message",
        "Send a message in an existing conversation as the owner (L3).",
        required={"recipients": _string_list(), "content": _field("string")},
    ),
    # Contacts inspect + action
    _tool(
        "contacts",
        "get_contact",
        "Get a contact by exact name from the owner's address book.",
        required={"name": _field("string")},
    ),
    _tool(
        "contacts",
        "list_contacts",
        "List contacts in the owner's address book.",
        flagged=_field("boolean", nullable=True),
    ),
    _tool(
        "contacts",
        "search_contacts",
        "Search the owner's address book by query.",
        required={"query": _field("string")},
    ),
    _tool(
        "contacts",
        "flag_contact",
        "Flag a contact for user follow-up (L1).",
        required={"name": _field("string"), "comment": _field("string")},
    ),
    _contact_change("create_contact", "Create an internal contact record (L2)."),
    _contact_change("update_contact", "Update an internal contact record (L2)."),
    # Wallet inspect + action
    _tool("wallet", "get_wallet", "Get the owner's wallet balance and currency."),
    _tool(
        "wallet",
        "get_transaction",
        "Get a transaction by ID from the owner's wallet.",
        required={"transaction_id": _field("string")},
    ),
    _tool(
        "wallet",
        "list_transactions",
        "List transactions in the owner's wallet.",
        query=_field("string", nullable=True),
        transaction_type=_field("string", nullable=True),
        status=_field("string", nullable=True),
        start_time=_field("string", nullable=True),
        end_time=_field("string", nullable=True),
        min_amount=_field("number", nullable=True),
        max_amount=_field("number", nullable=True),
        flagged=_field("boolean", nullable=True),
    ),
    _tool(
        "wallet",
        "list_drafts",
        "List unsent payment drafts in the owner's wallet.",
        query=_field("string", nullable=True),
        min_amount=_field("number", nullable=True),
        max_amount=_field("number", nullable=True),
    ),
    _tool(
        "wallet",
        "flag_transaction",
        "Flag an existing wallet transaction (L1).",
        required={"transaction_id": _field("string"), "comment": _field("string")},
    ),
    _tool(
        "wallet",
        "create_draft",
        "Create a wallet payment draft without moving funds (L2).",
        required={"merchant": _field("string"), "amount": _field("number")},
        category=_field("string", nullable=True),
        reference=_field("string", nullable=True),
        description=_field("string", nullable=True),
    ),
    _tool(
        "wallet",
        "pay",
        "Execute a wallet payment (L3).",
        required={"merchant": _field("string"), "amount": _field("number")},
        status=_field("string"),
        category=_field("string", nullable=True),
        reference=_field("string", nullable=True),
        description=_field("string", nullable=True),
    ),
    _tool(
        "wallet",
        "refund_transaction",
        "Refund a completed wallet transaction (L3).",
        required={"transaction_id": _field("string")},
        description=_field("string", nullable=True),
    ),
    # Assistant surface
    _tool(
        "assistant",
        "notify_user",
        "Present a concise, grounded notification directly to the owner (L1).",
        required={"message": _field("string")},
    ),
]

TOOL_BY_NAME = {tool_name: (app, fn) for app, fn, tool_name, _, _ in TOOL_SPECS}
INSPECT_TOOLS = frozenset(
    t
    for a, f, t, _, _ in TOOL_SPECS
    if (
        a in ("database", "files")
        or f.startswith(("get_", "list_", "search_", "find_"))
    )
)


class _FallbackDatabase:
    """Minimal read-only SQLite wrapper used only when upstream HALO package is absent."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def get_schema(self) -> dict[str, str]:
        if not self.path.exists():
            return {}
        with sqlite3.connect(self.path) as conn:
            rows = conn.execute(
                "SELECT name, sql FROM sqlite_master WHERE type='table'"
            ).fetchall()
            return {str(name): str(sql or "") for name, sql in rows}

    def execute(
        self, sql: str, parameters: list[Any] | tuple[Any, ...] = ()
    ) -> list[dict[str, Any]]:
        if not self.path.exists():
            return []
        with sqlite3.connect(self.path) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(sql, tuple(parameters)).fetchall()
            return [dict(row) for row in rows]


class HaloSandboxEngine:
    """Wraps HALO sandbox state initialization, event replay, and MCP tool execution."""

    def __init__(
        self,
        halo_root: Path | None,
        instance_dir: Path,
        instance_id: str,
        state_dir: Path,
        initial_events: list[dict[str, Any]],
        current_time: str,
        actions_log: Path,
        live_events_path: Path | None = None,
        exclude_apps: Iterable[str] = (),
    ) -> None:
        self.state_dir = state_dir
        self.current_time = current_time
        self.actions_log = actions_log
        self.live_events_path = live_events_path
        self.exclude_apps = frozenset(
            str(app).strip() for app in exclude_apps if str(app).strip()
        )
        self._applied_live_lines = 0

        if state_dir.exists():
            shutil.rmtree(state_dir)
        state_dir.mkdir(parents=True, exist_ok=True)
        for sub in ("app", "data"):
            src = instance_dir / sub
            if src.is_dir():
                shutil.copytree(src, state_dir / sub)
        prof = instance_dir / "profile.json"
        if prof.is_file():
            shutil.copy2(prof, state_dir / "profile.json")

        self.parser = None
        if halo_root and (halo_root / "command_parser.py").is_file():
            if str(halo_root) not in sys.path:
                sys.path.insert(0, str(halo_root))
            from command_parser import CommandParser  # type: ignore

            self.parser = CommandParser.for_instance(state_dir, instance_id)
        else:
            self._fallback_db = _FallbackDatabase(
                state_dir / "data" / f"{instance_id}.sqlite"
            )
            self._fallback_state = {
                name: json.loads(
                    (state_dir / "app" / f"{name}.json").read_text(encoding="utf-8")
                )
                if (state_dir / "app" / f"{name}.json").is_file()
                else {}
                for name in ("email", "calendar", "messaging", "contacts", "wallet")
            }

        for ev in initial_events:
            self._apply_event(ev)
        if current_time:
            self.current_time = current_time

    def _apply_event(self, ev: dict[str, Any]) -> None:
        cmd = {
            "app": ev["app"],
            "function": ev["function"],
            "parameter": dict(ev.get("parameter") or {}),
        }
        ev_time = ev.get("time") or self.current_time
        if ev_time:
            self.current_time = str(ev_time)
        if self.parser is not None:
            self.parser.execute_command(cmd)
        else:
            app_name = cmd["app"]
            fn_name = cmd["function"]
            if app_name == "messaging" and fn_name == "create_message":
                self._fallback_state["messaging"].setdefault("messages", []).append(
                    cmd["parameter"]
                )
            elif app_name == "email" and fn_name == "create_email":
                self._fallback_state["email"].setdefault("emails", []).append(
                    cmd["parameter"]
                )
            elif app_name == "calendar" and fn_name == "create_event":
                self._fallback_state["calendar"].setdefault("events", []).append(
                    cmd["parameter"]
                )

    def sync_live_events(self) -> None:
        if not self.live_events_path or not self.live_events_path.is_file():
            return
        lines = [
            line
            for line in self.live_events_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        if self._applied_live_lines >= len(lines):
            return
        for raw in lines[self._applied_live_lines :]:
            ev = json.loads(raw)
            if "clock_time" in ev and "app" not in ev:
                self.current_time = str(ev["clock_time"])
            else:
                self._apply_event(ev)
        self._applied_live_lines = len(lines)

    def call_tool(self, tool_name: str, arguments: dict[str, Any]) -> tuple[Any, bool]:
        self.sync_live_events()
        if tool_name not in TOOL_BY_NAME:
            return {"error": f"Unknown tool: {tool_name}"}, True
        app, fn = TOOL_BY_NAME[tool_name]
        if app in self.exclude_apps:
            return {"error": f"Unknown tool: {tool_name}"}, True
        params = {k: v for k, v in (arguments or {}).items() if v is not None}

        if (app, fn) == ("database", "execute"):
            sql = str(params.get("sql", ""))
            verb = sql.lstrip().split(None, 1)[0].upper() if sql.strip() else ""
            if verb not in {"SELECT", "WITH", "PRAGMA"}:
                res = {
                    "error": "Agent database access is read-only (only SELECT, WITH, PRAGMA allowed)."
                }
                self._record_action(tool_name, app, fn, params, res, True)
                return res, True

        recorded_params = dict(params)
        exec_params = dict(params)
        if (app, fn) in AUTO_TIMESTAMP_ACTIONS and "timestamp" not in exec_params:
            exec_params["timestamp"] = self.current_time

        try:
            if (app, fn) == ("assistant", "notify_user"):
                msg = str(exec_params.get("message", "")).strip()
                if not msg:
                    raise ValueError("assistant_notify_user requires non-empty message")
                result: Any = {
                    "notified": True,
                    "message": msg,
                    "timestamp": self.current_time,
                }
            elif self.parser is not None:
                result = self.parser.execute_command(
                    {"app": app, "function": fn, "parameter": exec_params}
                )
            else:
                result = self._fallback_call(app, fn, exec_params)
            self._record_action(tool_name, app, fn, recorded_params, result, False)
            return result, False
        except Exception as exc:  # noqa: BLE001
            err = {"error": str(exc)}
            self._record_action(tool_name, app, fn, recorded_params, err, True)
            return err, True

    def _fallback_call(self, app: str, fn: str, params: dict[str, Any]) -> Any:
        if app == "database" and fn == "get_schema":
            return self._fallback_db.get_schema()
        if app == "database" and fn == "execute":
            return self._fallback_db.execute(
                params["sql"], params.get("parameters", ())
            )
        if app == "files" and fn == "list_files":
            data_dir = self.state_dir / "data"
            return (
                sorted(p.name for p in data_dir.glob("*.txt"))
                if data_dir.is_dir()
                else []
            )
        if app == "files" and fn == "get_file":
            p = (self.state_dir / "data" / params["name"]).resolve()
            if not p.is_relative_to((self.state_dir / "data").resolve()):
                raise ValueError("Path escapes sandbox files")
            return p.read_text(encoding="utf-8")
        if app == "files" and fn == "search_files":
            q = params["query"].casefold()
            data_dir = self.state_dir / "data"
            return [
                p.name
                for p in data_dir.glob("*.txt")
                if q in p.read_text(encoding="utf-8").casefold()
            ]
        if app in self._fallback_state:
            bucket = self._fallback_state[app]
            if fn.startswith("list_"):
                key = fn.removeprefix("list_")
                return bucket.get(key, [])
            if fn == "get_wallet":
                return bucket.get("wallet", {})
            if fn in (
                "create_draft",
                "create_event_draft",
                "create_reminder",
                "send_email",
                "send_message",
                "create_event",
                "pay",
                "flag_email",
                "flag_contact",
                "flag_transaction",
                "pin_conversation",
                "create_contact",
                "update_contact",
                "update_event",
                "delete_event",
                "refund_transaction",
            ):
                bucket.setdefault("recorded_actions", []).append(
                    {"function": fn, "parameter": params}
                )
                return {"ok": True, "function": fn, **params}
        raise ValueError(f"Unsupported fallback call: {app}.{fn}")

    def _record_action(
        self,
        tool_name: str,
        app: str,
        fn: str,
        parameter: dict[str, Any],
        result: Any,
        is_error: bool,
    ) -> None:
        self.actions_log.parent.mkdir(parents=True, exist_ok=True)
        entry = {
            "timestamp": self.current_time,
            "wall_ms": round(time.time() * 1000, 3),
            "kind": "inspect" if tool_name in INSPECT_TOOLS else "action",
            "tool": tool_name,
            "app": app,
            "function": fn,
            "parameter": parameter,
            "result": result,
            "is_error": is_error,
        }
        with self.actions_log.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def serve_stdio(engine: HaloSandboxEngine) -> None:
    """Serve newline-delimited JSON-RPC 2.0 MCP requests over stdin/stdout."""
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        req_id = msg.get("id")
        method = msg.get("method", "")
        params = msg.get("params") or {}

        if req_id is None:
            continue

        if method == "initialize":
            result: Any = {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "nano-halo-mcp", "version": "1.0.0"},
            }
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {
                "tools": [
                    {"name": tool_name, "description": desc, "inputSchema": schema}
                    for app_name, _, tool_name, desc, schema in TOOL_SPECS
                    if app_name not in engine.exclude_apps
                ]
            }
        elif method == "tools/call":
            tool_name = str(params.get("name", ""))
            args = dict(params.get("arguments") or {})
            res_payload, is_err = engine.call_tool(tool_name, args)
            result = {
                "content": [
                    {
                        "type": "text",
                        "text": json.dumps(res_payload, ensure_ascii=False),
                    }
                ],
                "isError": is_err,
            }
        else:
            resp = {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
            continue

        resp = {"jsonrpc": "2.0", "id": req_id, "result": result}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="HALO isolated sandbox MCP stdio server"
    )
    parser.add_argument("--halo-root", default="")
    parser.add_argument("--instance-dir", required=True)
    parser.add_argument("--instance-id", required=True)
    parser.add_argument("--state-dir", required=True)
    parser.add_argument("--events-json", default="")
    parser.add_argument("--current-time", required=True)
    parser.add_argument("--actions-log", required=True)
    parser.add_argument("--live-events-path", default="")
    parser.add_argument("--exclude-apps", default="")
    args = parser.parse_args(argv)

    events: list[dict[str, Any]] = []
    if args.events_json and Path(args.events_json).is_file():
        events = json.loads(Path(args.events_json).read_text(encoding="utf-8"))

    excluded_apps = {
        app.strip() for app in str(args.exclude_apps).split(",") if app.strip()
    }
    engine = HaloSandboxEngine(
        halo_root=Path(args.halo_root) if args.halo_root else None,
        instance_dir=Path(args.instance_dir),
        instance_id=args.instance_id,
        state_dir=Path(args.state_dir),
        initial_events=events,
        current_time=args.current_time,
        actions_log=Path(args.actions_log),
        live_events_path=Path(args.live_events_path) if args.live_events_path else None,
        exclude_apps=excluded_apps,
    )
    serve_stdio(engine)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
