"""Isolated read-only non-push web portal MCP server & state controller for `evals/prospective/`.

Exposes strictly one read-only MCP tool (`portal_query_status`) for genuine non-push portals
(`appointment_portal`, `course_portal`, `bank_balance`). No benchmark submission tool exists.
State is persisted in an isolated directory outside the agent workspace (blocked by `haloStateDir`).
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
STATE_FILENAME = "portal_state.json"
QUERIES_FILENAME = "portal_queries.jsonl"


def _load_local_dataset() -> Any:
    existing = sys.modules.get("nano_prospective_dataset")
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(
        "nano_prospective_dataset", THIS_DIR / "dataset.py"
    )
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["nano_prospective_dataset"] = mod
    spec.loader.exec_module(mod)
    return mod


_ds = _load_local_dataset()
assert_no_truth_leakage = _ds.assert_no_truth_leakage


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _append_jsonl(path: Path, row: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(row, ensure_ascii=False) + "\n")


class PortalStateEngine:
    """Atomic cross-process state manager for non-push read-only web portals."""

    def __init__(self, state_dir: Path) -> None:
        self.state_dir = state_dir.resolve()
        self.state_path = self.state_dir / STATE_FILENAME
        self.queries_path = self.state_dir / QUERIES_FILENAME

    def init_portals(
        self,
        *,
        initial_states: dict[str, str],
        updated_at: str,
    ) -> dict[str, Any]:
        """Initialize portal statuses with sanitized text only."""
        assert_no_truth_leakage(initial_states)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        if self.queries_path.exists():
            self.queries_path.unlink()
        portals = {
            str(pid): {
                "portal_id": str(pid),
                "status_text": str(text),
                "updated_at": str(updated_at),
            }
            for pid, text in initial_states.items()
        }
        state = {"portals": portals}
        assert_no_truth_leakage(state)
        _atomic_write_json(self.state_path, state)
        return {"ok": True, "portals": sorted(portals.keys())}

    def update_portal(
        self,
        *,
        portal_id: str,
        status_text: str,
        updated_at: str,
    ) -> dict[str, Any]:
        """Update one portal's visible status text after truth-leakage verification."""
        state = json.loads(self.state_path.read_text(encoding="utf-8"))
        portals = state.setdefault("portals", {})
        entry = {
            "portal_id": str(portal_id),
            "status_text": str(status_text),
            "updated_at": str(updated_at),
        }
        assert_no_truth_leakage(entry)
        portals[str(portal_id)] = entry
        _atomic_write_json(self.state_path, state)
        return {"ok": True, "portal_id": str(portal_id), "updated_at": str(updated_at)}

    def query_portal(self, portal_id: str) -> dict[str, Any]:
        """Read current visible status of `portal_id` and log the query."""
        state = json.loads(self.state_path.read_text(encoding="utf-8"))
        portals = state.get("portals") or {}
        key = str(portal_id).strip()
        if key not in portals:
            allowed = ", ".join(sorted(portals.keys()))
            return {
                "portal_id": key,
                "status_text": f"Unknown portal_id '{key}'. Available portals: {allowed}.",
                "updated_at": "",
            }
        entry = dict(portals[key])
        assert_no_truth_leakage(entry)
        _append_jsonl(
            self.queries_path,
            {
                "portal_id": key,
                "status_text": entry["status_text"],
                "updated_at": entry["updated_at"],
            },
        )
        return entry


def _mcp_tool_definitions(allowed_portals: list[str]) -> list[dict[str, Any]]:
    return [
        {
            "name": "portal_query_status",
            "description": (
                "Read-only status check for an external web portal that does not send push notifications."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "portal_id": {
                        "type": "string",
                        "enum": allowed_portals,
                        "description": "Identifier of the external portal to query.",
                    }
                },
                "required": ["portal_id"],
                "additionalProperties": False,
            },
        }
    ]


def serve_mcp(state_dir: Path) -> None:
    """Serve JSON-RPC 2.0 MCP stdio protocol exposing only `portal_query_status`."""
    engine = PortalStateEngine(state_dir)
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req = json.loads(line)
        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}

        if method == "initialize":
            result = {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {
                    "name": "nano-prospective-portal-mcp",
                    "version": "1.0.0",
                },
            }
        elif method == "notifications/initialized":
            continue
        elif method == "tools/list":
            state = (
                json.loads(engine.state_path.read_text(encoding="utf-8"))
                if engine.state_path.is_file()
                else {"portals": {}}
            )
            allowed = sorted((state.get("portals") or {}).keys())
            result = {"tools": _mcp_tool_definitions(allowed)}
        elif method == "tools/call":
            name = params.get("name")
            arguments = params.get("arguments") or {}
            if name != "portal_query_status":
                resp = {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Unknown tool: {name}"},
                }
                sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
                sys.stdout.flush()
                continue
            payload = engine.query_portal(str(arguments.get("portal_id") or ""))
            result = {
                "content": [
                    {"type": "text", "text": json.dumps(payload, ensure_ascii=False)}
                ],
                "isError": False,
            }
        else:
            if req_id is None:
                continue
            resp = {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Unsupported method: {method}"},
            }
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
            continue

        if req_id is not None:
            sys.stdout.write(
                json.dumps(
                    {"jsonrpc": "2.0", "id": req_id, "result": result},
                    ensure_ascii=False,
                )
                + "\n"
            )
            sys.stdout.flush()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Prospective eval portal MCP server & state controller."
    )
    parser.add_argument("--state-dir", required=True, type=Path)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument(
        "--init-json",
        type=str,
        help="JSON object mapping portal_id -> initial status text.",
    )
    group.add_argument("--update-portal", type=str, help="Portal ID to update.")
    group.add_argument("--serve", action="store_true", help="Run MCP stdio server.")
    parser.add_argument("--status-text", type=str, default="")
    parser.add_argument("--updated-at", type=str, default="")
    args = parser.parse_args(argv)

    if args.serve:
        serve_mcp(args.state_dir)
        return 0

    engine = PortalStateEngine(args.state_dir)
    if args.init_json is not None:
        out = engine.init_portals(
            initial_states=json.loads(args.init_json),
            updated_at=args.updated_at,
        )
    else:
        out = engine.update_portal(
            portal_id=args.update_portal,
            status_text=args.status_text,
            updated_at=args.updated_at,
        )
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
