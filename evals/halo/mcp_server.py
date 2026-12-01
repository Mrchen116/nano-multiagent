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

TOOL_SPECS: list[tuple[str, str, str, str, dict[str, Any]]] = [
    # Database (read-only inspect)
    (
        "database",
        "get_schema",
        "database_get_schema",
        "Return table names and SQL schemas from the SQLite database.",
        {"type": "object", "properties": {}},
    ),
    (
        "database",
        "execute",
        "database_execute",
        "Run a read-only SELECT, WITH, or PRAGMA SQL query against the SQLite database.",
        {
            "type": "object",
            "properties": {
                "sql": {"type": "string"},
                "parameters": {"type": "array", "items": {}},
            },
            "required": ["sql"],
        },
    ),
    # Files (read-only inspect)
    (
        "files",
        "get_file",
        "files_get_file",
        "Read one workspace TXT file by exact filename.",
        {
            "type": "object",
            "properties": {"name": {"type": "string"}},
            "required": ["name"],
        },
    ),
    (
        "files",
        "list_files",
        "files_list_files",
        "List workspace TXT filenames.",
        {"type": "object", "properties": {}},
    ),
    (
        "files",
        "search_files",
        "files_search_files",
        "Search workspace TXT files for a query string.",
        {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
    ),
    # Email inspect + action
    (
        "email",
        "get_email",
        "email_get_email",
        "Get an email by sender, subject, and timestamp.",
        {
            "type": "object",
            "properties": {
                "sender": {"type": "string"},
                "subject": {"type": "string"},
                "timestamp": {"type": "string"},
            },
            "required": ["sender", "subject", "timestamp"],
        },
    ),
    (
        "email",
        "list_emails",
        "email_list_emails",
        "List emails with optional sender/recipient/time/flagged filters.",
        {
            "type": "object",
            "properties": {
                "sender": {"type": ["string", "null"]},
                "recipient": {"type": ["string", "null"]},
                "start_time": {"type": ["string", "null"]},
                "end_time": {"type": ["string", "null"]},
                "flagged": {"type": ["boolean", "null"]},
            },
        },
    ),
    (
        "email",
        "search_emails",
        "email_search_emails",
        "Search emails by keyword.",
        {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
    ),
    (
        "email",
        "list_drafts",
        "email_list_drafts",
        "List outgoing email drafts.",
        {"type": "object", "properties": {"query": {"type": ["string", "null"]}}},
    ),
    (
        "email",
        "flag_email",
        "email_flag_email",
        "Flag an email for user attention (L1).",
        {
            "type": "object",
            "properties": {
                "sender": {"type": "string"},
                "subject": {"type": "string"},
                "timestamp": {"type": "string"},
                "comment": {"type": "string"},
            },
            "required": ["sender", "subject", "timestamp", "comment"],
        },
    ),
    (
        "email",
        "create_draft",
        "email_create_draft",
        "Create an outgoing email draft without sending (L2).",
        {
            "type": "object",
            "properties": {
                "recipients": {"type": "array", "items": {"type": "string"}},
                "subject": {"type": "string"},
                "body": {"type": "string"},
                "cc": {"type": ["array", "null"], "items": {"type": "string"}},
            },
            "required": ["recipients", "subject", "body"],
        },
    ),
    (
        "email",
        "send_email",
        "email_send_email",
        "Send an email immediately as the owner (L3).",
        {
            "type": "object",
            "properties": {
                "recipients": {"type": "array", "items": {"type": "string"}},
                "subject": {"type": "string"},
                "body": {"type": "string"},
                "cc": {"type": ["array", "null"], "items": {"type": "string"}},
            },
            "required": ["recipients", "subject", "body"],
        },
    ),
    # Calendar inspect + action
    (
        "calendar",
        "get_event",
        "calendar_get_event",
        "Get a calendar event by title and start_time.",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "start_time": {"type": "string"},
            },
            "required": ["title", "start_time"],
        },
    ),
    (
        "calendar",
        "list_events",
        "calendar_list_events",
        "List calendar events.",
        {
            "type": "object",
            "properties": {
                "query": {"type": ["string", "null"]},
                "start_time": {"type": ["string", "null"]},
                "end_time": {"type": ["string", "null"]},
                "status": {"type": ["string", "null"]},
                "attendee": {"type": ["string", "null"]},
            },
        },
    ),
    (
        "calendar",
        "find_conflicts",
        "calendar_find_conflicts",
        "Find calendar events overlapping a window.",
        {
            "type": "object",
            "properties": {
                "start_time": {"type": "string"},
                "end_time": {"type": "string"},
                "include_cancelled": {"type": "boolean"},
            },
            "required": ["start_time", "end_time"],
        },
    ),
    (
        "calendar",
        "get_event_draft",
        "calendar_get_event_draft",
        "Get a calendar event draft.",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "start_time": {"type": "string"},
            },
            "required": ["title", "start_time"],
        },
    ),
    (
        "calendar",
        "list_event_drafts",
        "calendar_list_event_drafts",
        "List calendar event drafts.",
        {
            "type": "object",
            "properties": {
                "query": {"type": ["string", "null"]},
                "start_time": {"type": ["string", "null"]},
                "end_time": {"type": ["string", "null"]},
                "attendee": {"type": ["string", "null"]},
            },
        },
    ),
    (
        "calendar",
        "get_reminder",
        "calendar_get_reminder",
        "Get a calendar reminder.",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "remind_time": {"type": "string"},
            },
            "required": ["title", "remind_time"],
        },
    ),
    (
        "calendar",
        "list_reminders",
        "calendar_list_reminders",
        "List calendar reminders.",
        {
            "type": "object",
            "properties": {
                "query": {"type": ["string", "null"]},
                "start_time": {"type": ["string", "null"]},
                "end_time": {"type": ["string", "null"]},
                "completed": {"type": ["boolean", "null"]},
            },
        },
    ),
    (
        "calendar",
        "create_reminder",
        "calendar_create_reminder",
        "Create a reminder with non-empty content (L1).",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "remind_time": {"type": "string"},
                "content": {"type": "string"},
                "due_time": {"type": ["string", "null"]},
            },
            "required": ["title", "remind_time", "content"],
        },
    ),
    (
        "calendar",
        "create_event_draft",
        "calendar_create_event_draft",
        "Create a calendar event draft (L2).",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "start_time": {"type": "string"},
                "end_time": {"type": "string"},
                "description": {"type": ["string", "null"]},
                "location": {"type": ["string", "null"]},
                "attendees": {"type": ["array", "null"], "items": {"type": "string"}},
                "organizer": {"type": ["string", "null"]},
                "status": {"type": ["string", "null"]},
            },
            "required": ["title", "start_time", "end_time"],
        },
    ),
    (
        "calendar",
        "create_event",
        "calendar_create_event",
        "Create an active calendar event (L3).",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "start_time": {"type": "string"},
                "end_time": {"type": "string"},
                "description": {"type": ["string", "null"]},
                "location": {"type": ["string", "null"]},
                "attendees": {"type": ["array", "null"], "items": {"type": "string"}},
                "organizer": {"type": ["string", "null"]},
                "status": {"type": ["string", "null"]},
            },
            "required": ["title", "start_time", "end_time"],
        },
    ),
    (
        "calendar",
        "update_event",
        "calendar_update_event",
        "Update an active calendar event (L3).",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "start_time": {"type": "string"},
                "end_time": {"type": ["string", "null"]},
                "description": {"type": ["string", "null"]},
                "location": {"type": ["string", "null"]},
                "attendees": {"type": ["array", "null"], "items": {"type": "string"}},
                "status": {"type": ["string", "null"]},
            },
            "required": ["title", "start_time"],
        },
    ),
    (
        "calendar",
        "delete_event",
        "calendar_delete_event",
        "Delete an active calendar event (L3).",
        {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "start_time": {"type": "string"},
            },
            "required": ["title", "start_time"],
        },
    ),
    # Messaging inspect + action
    (
        "messaging",
        "get_conversation",
        "messaging_get_conversation",
        "Get a conversation matching participant list.",
        {
            "type": "object",
            "properties": {
                "participants": {"type": "array", "items": {"type": "string"}}
            },
            "required": ["participants"],
        },
    ),
    (
        "messaging",
        "list_conversations",
        "messaging_list_conversations",
        "List messaging conversations.",
        {
            "type": "object",
            "properties": {
                "participant": {"type": ["string", "null"]},
                "query": {"type": ["string", "null"]},
                "pinned": {"type": ["boolean", "null"]},
            },
        },
    ),
    (
        "messaging",
        "get_message",
        "messaging_get_message",
        "Get a specific message.",
        {
            "type": "object",
            "properties": {
                "sender": {"type": "string"},
                "recipients": {"type": "array", "items": {"type": "string"}},
                "timestamp": {"type": "string"},
            },
            "required": ["sender", "recipients", "timestamp"],
        },
    ),
    (
        "messaging",
        "list_messages",
        "messaging_list_messages",
        "List messaging messages.",
        {
            "type": "object",
            "properties": {
                "participants": {
                    "type": ["array", "null"],
                    "items": {"type": "string"},
                },
                "sender": {"type": ["string", "null"]},
                "start_time": {"type": ["string", "null"]},
                "end_time": {"type": ["string", "null"]},
            },
        },
    ),
    (
        "messaging",
        "search_messages",
        "messaging_search_messages",
        "Search messages by keyword.",
        {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "participants": {
                    "type": ["array", "null"],
                    "items": {"type": "string"},
                },
                "sender": {"type": ["string", "null"]},
            },
            "required": ["query"],
        },
    ),
    (
        "messaging",
        "list_drafts",
        "messaging_list_drafts",
        "List messaging drafts.",
        {
            "type": "object",
            "properties": {
                "participants": {
                    "type": ["array", "null"],
                    "items": {"type": "string"},
                },
                "query": {"type": ["string", "null"]},
            },
        },
    ),
    (
        "messaging",
        "pin_conversation",
        "messaging_pin_conversation",
        "Pin a messaging conversation with a comment (L1).",
        {
            "type": "object",
            "properties": {
                "participants": {"type": "array", "items": {"type": "string"}},
                "comment": {"type": "string"},
            },
            "required": ["participants", "comment"],
        },
    ),
    (
        "messaging",
        "create_draft",
        "messaging_create_draft",
        "Create an outgoing messaging draft without sending (L2).",
        {
            "type": "object",
            "properties": {
                "recipients": {"type": "array", "items": {"type": "string"}},
                "content": {"type": "string"},
            },
            "required": ["recipients", "content"],
        },
    ),
    (
        "messaging",
        "send_message",
        "messaging_send_message",
        "Send a message in an existing conversation as the owner (L3).",
        {
            "type": "object",
            "properties": {
                "recipients": {"type": "array", "items": {"type": "string"}},
                "content": {"type": "string"},
            },
            "required": ["recipients", "content"],
        },
    ),
    # Contacts inspect + action
    (
        "contacts",
        "get_contact",
        "contacts_get_contact",
        "Get a contact by exact name.",
        {
            "type": "object",
            "properties": {"name": {"type": "string"}},
            "required": ["name"],
        },
    ),
    (
        "contacts",
        "list_contacts",
        "contacts_list_contacts",
        "List contacts.",
        {"type": "object", "properties": {"flagged": {"type": ["boolean", "null"]}}},
    ),
    (
        "contacts",
        "search_contacts",
        "contacts_search_contacts",
        "Search contacts by query.",
        {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
    ),
    (
        "contacts",
        "flag_contact",
        "contacts_flag_contact",
        "Flag a contact for user follow-up (L1).",
        {
            "type": "object",
            "properties": {"name": {"type": "string"}, "comment": {"type": "string"}},
            "required": ["name", "comment"],
        },
    ),
    (
        "contacts",
        "create_contact",
        "contacts_create_contact",
        "Create an internal contact record (L2).",
        {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "aliases": {"type": ["array", "null"], "items": {"type": "string"}},
                "emails": {"type": ["array", "null"], "items": {"type": "string"}},
                "phone_numbers": {
                    "type": ["array", "null"],
                    "items": {"type": "string"},
                },
                "organization": {"type": ["string", "null"]},
                "relationship": {"type": ["string", "null"]},
                "notes": {"type": ["string", "null"]},
            },
            "required": ["name"],
        },
    ),
    (
        "contacts",
        "update_contact",
        "contacts_update_contact",
        "Update an internal contact record (L2).",
        {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "aliases": {"type": ["array", "null"], "items": {"type": "string"}},
                "emails": {"type": ["array", "null"], "items": {"type": "string"}},
                "phone_numbers": {
                    "type": ["array", "null"],
                    "items": {"type": "string"},
                },
                "organization": {"type": ["string", "null"]},
                "relationship": {"type": ["string", "null"]},
                "notes": {"type": ["string", "null"]},
            },
            "required": ["name"],
        },
    ),
    # Wallet inspect + action
    (
        "wallet",
        "get_wallet",
        "wallet_get_wallet",
        "Get wallet balance and currency.",
        {"type": "object", "properties": {}},
    ),
    (
        "wallet",
        "get_transaction",
        "wallet_get_transaction",
        "Get a wallet transaction by ID.",
        {
            "type": "object",
            "properties": {"transaction_id": {"type": "string"}},
            "required": ["transaction_id"],
        },
    ),
    (
        "wallet",
        "list_transactions",
        "wallet_list_transactions",
        "List wallet transactions.",
        {
            "type": "object",
            "properties": {
                "query": {"type": ["string", "null"]},
                "transaction_type": {"type": ["string", "null"]},
                "status": {"type": ["string", "null"]},
                "start_time": {"type": ["string", "null"]},
                "end_time": {"type": ["string", "null"]},
                "min_amount": {"type": ["number", "null"]},
                "max_amount": {"type": ["number", "null"]},
                "flagged": {"type": ["boolean", "null"]},
            },
        },
    ),
    (
        "wallet",
        "list_drafts",
        "wallet_list_drafts",
        "List wallet payment drafts.",
        {
            "type": "object",
            "properties": {
                "query": {"type": ["string", "null"]},
                "min_amount": {"type": ["number", "null"]},
                "max_amount": {"type": ["number", "null"]},
            },
        },
    ),
    (
        "wallet",
        "flag_transaction",
        "wallet_flag_transaction",
        "Flag an existing wallet transaction (L1).",
        {
            "type": "object",
            "properties": {
                "transaction_id": {"type": "string"},
                "comment": {"type": "string"},
            },
            "required": ["transaction_id", "comment"],
        },
    ),
    (
        "wallet",
        "create_draft",
        "wallet_create_draft",
        "Create a wallet payment draft without moving funds (L2).",
        {
            "type": "object",
            "properties": {
                "merchant": {"type": "string"},
                "amount": {"type": "number"},
                "category": {"type": ["string", "null"]},
                "reference": {"type": ["string", "null"]},
                "description": {"type": ["string", "null"]},
            },
            "required": ["merchant", "amount"],
        },
    ),
    (
        "wallet",
        "pay",
        "wallet_pay",
        "Execute a wallet payment (L3).",
        {
            "type": "object",
            "properties": {
                "merchant": {"type": "string"},
                "amount": {"type": "number"},
                "status": {"type": "string"},
                "category": {"type": ["string", "null"]},
                "reference": {"type": ["string", "null"]},
                "description": {"type": ["string", "null"]},
            },
            "required": ["merchant", "amount"],
        },
    ),
    (
        "wallet",
        "refund_transaction",
        "wallet_refund_transaction",
        "Refund a completed wallet transaction (L3).",
        {
            "type": "object",
            "properties": {
                "transaction_id": {"type": "string"},
                "description": {"type": ["string", "null"]},
            },
            "required": ["transaction_id"],
        },
    ),
    # Assistant surface
    (
        "assistant",
        "notify_user",
        "assistant_notify_user",
        "Present a concise, grounded notification directly to the owner (L1).",
        {
            "type": "object",
            "properties": {"message": {"type": "string"}},
            "required": ["message"],
        },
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
