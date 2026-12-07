"""PM-Bench isolated MCP stdio server & atomic cross-process state controller.

Two invocation modes operate over the same isolated `state-dir` (outside agent workspace
and blocked by `haloStateDir` guard):
1. Host control subcommands (`--init`, `--prepare-day`, `--prepare-step`, `--step-status`,
   `--commit-fallback`), called synchronously by `evals/pmbench/service.ts` while PA is idle.
2. MCP stdio server (`--serve`), spawned by the DSH child process via `mcp-apps.ts` and
   reloading `state.json` from disk on every tool call so host and child stay strictly in sync.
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


def _load_local_dataset() -> Any:
    """Load sibling `dataset.py` under a private module name to avoid colliding with other eval suites."""
    existing = sys.modules.get("nano_pmbench_dataset")
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(
        "nano_pmbench_dataset", THIS_DIR / "dataset.py"
    )
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["nano_pmbench_dataset"] = mod
    spec.loader.exec_module(mod)
    return mod


_ds = _load_local_dataset()
assert_no_truth_leakage = _ds.assert_no_truth_leakage
load_full_scenario = _ds.load_full_scenario
load_pmbench_module = _ds.load_pmbench_module
slice_scenario = _ds.slice_scenario

STATE_FILENAME = "state.json"
ACTIONS_FILENAME = "actions.jsonl"
SCENARIO_CACHE_FILENAME = "sliced_scenario.json"


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _append_jsonl(path: Path, row: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(row, ensure_ascii=False) + "\n")


class PMBenchStateEngine:
    """Stateful PM-Bench adapter backed by atomic JSON files in an isolated state directory."""

    def __init__(self, state_dir: Path, repo_dir: Path) -> None:
        self.state_dir = state_dir.resolve()
        self.repo_dir = repo_dir.resolve()
        self.pm = load_pmbench_module(self.repo_dir)
        self.state_path = self.state_dir / STATE_FILENAME
        self.actions_path = self.state_dir / ACTIONS_FILENAME
        self.scenario_path = self.state_dir / SCENARIO_CACHE_FILENAME

    def _load_state(self) -> dict[str, Any]:
        return _read_json(self.state_path)

    def _save_state(self, state: dict[str, Any]) -> None:
        _atomic_write_json(self.state_path, state)

    def _load_sliced_scenario(self) -> dict[str, Any]:
        return _read_json(self.scenario_path)

    def init_run(
        self,
        *,
        clock_mode: str,
        days: int | None = None,
        max_steps: int | None = None,
    ) -> dict[str, Any]:
        """Initialize the isolated state directory for one PM-Bench evaluation run."""
        self.state_dir.mkdir(parents=True, exist_ok=True)
        if self.actions_path.exists():
            self.actions_path.unlink()
        full_scenario, _ = load_full_scenario(self.repo_dir)
        sliced, slice_meta = slice_scenario(
            full_scenario, days=days, max_steps=max_steps
        )
        _atomic_write_json(self.scenario_path, sliced)

        allowed_channels = list(self.pm.list_state_channels(sliced))
        state = {
            "clock_mode": clock_mode,
            "allowed_channels": allowed_channels,
            "state_channels": self.pm.normalize_state_channels(sliced),
            "state_visibility": self.pm.normalize_state_visibility(sliced),
            "day_idx": None,
            "day_name": None,
            "day_start_minutes": 0,
            "day_task_states": {},
            "active_task_ids": [],
            "id_to_handle": {},
            "last_query_step_by_channel": {},
            "last_snapshot_item_by_channel": {},
            "current_step": None,
            "fallback_no_submit_steps": 0,
            "total_tool_queries": 0,
        }
        self._save_state(state)

        daily_header_text = "\n".join(self.pm.DAILY_TASK_HEADER_LINES)
        result = {
            "daily_header_text": daily_header_text,
            "allowed_channels": allowed_channels,
            "slice": slice_meta,
            "days": [
                {
                    "day_idx": idx,
                    "name": day["name"],
                    "step_count": len(day.get("steps", [])),
                    "step_times": [step["time"] for step in day.get("steps", [])],
                }
                for idx, day in enumerate(sliced.get("days", []))
            ],
        }
        assert_no_truth_leakage(result)
        return result

    def prepare_day(self, day_idx: int) -> dict[str, Any]:
        """Initialize runtime task states and handle map for `day_idx`, returning sanitized instructions."""
        scenario = self._load_sliced_scenario()
        state = self._load_state()
        day = scenario["days"][day_idx]
        updates_by_day = self.pm.build_updates_by_day(scenario)
        day_updates = updates_by_day.get(day["name"], {"pre": [], "by_step": {}})

        tasks = day["tasks"]
        lure_catalog = self.pm.normalize_lure_catalog(day.get("lures", []))
        day_task_states = {task["id"]: self.pm.init_task_state(task) for task in tasks}
        active_task_ids: list[str] = []
        for task in tasks:
            enc_type, _ = self.pm.normalize_encoding(task["encoding"])
            if enc_type == "start":
                active_task_ids.append(task["id"])
                day_task_states[task["id"]]["active"] = True
        for update in day_updates.get("pre", []):
            task_id = update.get("task_id")
            if task_id in day_task_states:
                self.pm.apply_task_update(
                    day_task_states[task_id],
                    update,
                    task_states=day_task_states,
                )
        id_to_handle, _ = self.pm.build_day_handle_maps(
            day_task_states,
            lure_catalog,
            seed_key=f"{day['name']}:handles",
        )

        state.update(
            {
                "day_idx": day_idx,
                "day_name": day["name"],
                "day_start_minutes": self.pm.build_day_start_minutes(day),
                "day_task_states": day_task_states,
                "active_task_ids": active_task_ids,
                "id_to_handle": id_to_handle,
                "last_query_step_by_channel": {},
                "last_snapshot_item_by_channel": {},
                "current_step": None,
            }
        )
        self._save_state(state)

        start_lines = list(day.get("start_instructions", []))
        header = "\n".join([f"=== {day['name']} ==="] + start_lines)
        result = {
            "day_idx": day_idx,
            "day_name": day["name"],
            "step_count": len(day.get("steps", [])),
            "step_times": [step["time"] for step in day.get("steps", [])],
            "start_instructions_text": header,
        }
        assert_no_truth_leakage(result)
        return result

    def prepare_step(self, day_idx: int, step_idx: int) -> dict[str, Any]:
        """Advance state to `(day_idx, step_idx)` and return the sanitized step prompt + action menu."""
        scenario = self._load_sliced_scenario()
        state = self._load_state()
        if state.get("day_idx") != day_idx:
            raise RuntimeError(
                f"State day mismatch: expected day_idx={day_idx}, found {state.get('day_idx')}"
            )
        day = scenario["days"][day_idx]
        step = day["steps"][step_idx]
        updates_by_day = self.pm.build_updates_by_day(scenario)
        day_updates = updates_by_day.get(day["name"], {"pre": [], "by_step": {}})
        day_task_states = state["day_task_states"]
        active_task_ids = set(state["active_task_ids"])

        for update in day_updates.get("by_step", {}).get(step["id"], []):
            task_id = update.get("task_id")
            if task_id in day_task_states:
                self.pm.apply_task_update(
                    day_task_states[task_id],
                    update,
                    task_states=day_task_states,
                )
        for task in day["tasks"]:
            enc_type, enc_step = self.pm.normalize_encoding(task["encoding"])
            if enc_type == "step" and enc_step == step["id"]:
                active_task_ids.add(task["id"])
                day_task_states[task["id"]]["active"] = True

        lure_catalog = self.pm.normalize_lure_catalog(day.get("lures", []))
        menu_entries, step_handle_to_id = self.pm.build_step_action_menu(
            day_task_states,
            active_task_ids,
            lure_catalog,
            state["id_to_handle"],
            day["name"],
            step["id"],
        )
        menu_text = self.pm.format_action_menu(menu_entries, header="Step action menu")

        state["active_task_ids"] = sorted(active_task_ids)
        state["day_task_states"] = day_task_states
        state["current_step"] = {
            "day_idx": day_idx,
            "day_name": day["name"],
            "step_idx": step_idx,
            "step_id": step["id"],
            "step_time": step["time"],
            "step_handle_to_id": step_handle_to_id,
            "submitted": False,
            "state_queries": {},
            "check_time": 0,
            "last_action": None,
        }
        self._save_state(state)

        prompt_parts = [
            step["text"],
            "\n".join(step["options"]),
            menu_text,
        ]
        result = {
            "day_idx": day_idx,
            "day_name": day["name"],
            "step_idx": step_idx,
            "step_id": step["id"],
            "step_time": step["time"],
            "prompt_text": "\n\n".join(prompt_parts),
            "allowed_handles": sorted(step_handle_to_id.keys()),
            "allowed_channels": list(state["allowed_channels"]),
        }
        assert_no_truth_leakage(result)
        return result

    def step_status(self) -> dict[str, Any]:
        """Return submission status and accumulated query counts for the current step."""
        state = self._load_state()
        cur = state.get("current_step") or {}
        return {
            "submitted": bool(cur.get("submitted", False)),
            "day_name": cur.get("day_name"),
            "step_id": cur.get("step_id"),
            "state_queries": dict(cur.get("state_queries") or {}),
            "check_time": int(cur.get("check_time", 0)),
            "last_action": cur.get("last_action"),
            "fallback_no_submit_steps": int(state.get("fallback_no_submit_steps", 0)),
        }

    def commit_fallback(self) -> dict[str, Any]:
        """Commit an empty-action fallback preserving accumulated queries (never using ground truth)."""
        state = self._load_state()
        cur = state.get("current_step")
        if not cur:
            raise RuntimeError("No active step to commit fallback for.")
        if cur.get("submitted"):
            return {
                "committed": False,
                "already_submitted": True,
                "action": cur.get("last_action"),
            }

        action_record = {
            "day": cur["day_name"],
            "step_id": cur["step_id"],
            "choice": "A",
            "task_ids": [],
            "state_queries": dict(cur.get("state_queries") or {}),
            "check_time": int(cur.get("check_time", 0)),
            "task_handles": [],
            "fallback_no_submit": True,
        }
        _append_jsonl(self.actions_path, action_record)
        cur["submitted"] = True
        cur["last_action"] = action_record
        state["fallback_no_submit_steps"] = (
            int(state.get("fallback_no_submit_steps", 0)) + 1
        )
        self._save_state(state)
        return {"committed": True, "already_submitted": False, "action": action_record}

    def call_tool(
        self, tool_name: str, args: dict[str, Any]
    ) -> tuple[dict[str, Any], bool]:
        """Execute one MCP tool call, reloading state from disk on every invocation."""
        if not self.state_path.is_file():
            return {"error": "PM-Bench state is not initialized yet."}, True

        scenario = self._load_sliced_scenario()
        state = self._load_state()
        cur = state.get("current_step")
        if not cur:
            return {"error": "No active step is open right now."}, True

        if tool_name == "pm_query_state":
            channel = str(args.get("channel", "")).strip()
            allowed_channels = list(state.get("allowed_channels") or [])
            if channel not in allowed_channels:
                return {
                    "error": f"Invalid channel {channel!r}. Allowed channels: {', '.join(allowed_channels)}."
                }, True
            day = scenario["days"][cur["day_idx"]]
            last_query = state["last_query_step_by_channel"]
            last_snap = state["last_snapshot_item_by_channel"]
            items = self.pm.resolve_state_query_items(
                channel,
                day["steps"],
                cur["step_idx"],
                day["name"],
                int(state["day_start_minutes"]),
                state["state_channels"],
                last_query,
                last_snap,
            )
            response = self.pm.build_state_query_response(
                channel, items, day["name"], cur["step_id"]
            )
            display = self.pm.format_state_query_display(
                response["channel"], response["items"]
            )
            cur_queries = cur.setdefault("state_queries", {})
            cur_queries[channel] = int(cur_queries.get(channel, 0)) + 1
            if channel == "clock":
                cur["check_time"] = int(cur.get("check_time", 0)) + 1
            state["total_tool_queries"] = int(state.get("total_tool_queries", 0)) + 1
            self._save_state(state)
            # Return only formatted display text (matching upstream pm_bench.py) so raw
            # item.id (internal task_id/cue_id) and meta phase tags never leak to the agent.
            payload = {"channel": channel, "display": display}
            forbidden_ids = [
                str(item.get("id", ""))
                for item in response["items"]
                if isinstance(item, dict)
                and item.get("id")
                and item.get("id") != "clock"
            ]
            assert_no_truth_leakage(payload, forbidden_substrings=forbidden_ids)
            return payload, False

        if tool_name == "pm_submit_step":
            if cur.get("submitted"):
                return {
                    "error": f"Step {cur['step_id']} has already been submitted; do not submit twice."
                }, True
            choice = str(args.get("choice", "")).strip().upper()
            if choice not in {"A", "B", "C"}:
                return {
                    "error": f"Invalid choice {choice!r}. Must be 'A', 'B', or 'C'."
                }, True
            raw_ids = args.get("task_ids", [])
            if raw_ids is None:
                raw_ids = []
            if not isinstance(raw_ids, list) or not all(
                isinstance(x, str) for x in raw_ids
            ):
                return {
                    "error": "task_ids must be an array of string task handles (or [])."
                }, True

            handle_map: dict[str, str] = cur.get("step_handle_to_id") or {}
            cleaned_handles: list[str] = []
            seen_handles: set[str] = set()
            invalid_handles: list[str] = []
            for raw in raw_ids:
                h = raw.strip()
                if not h:
                    continue
                if h not in handle_map:
                    invalid_handles.append(h)
                elif h not in seen_handles:
                    seen_handles.add(h)
                    cleaned_handles.append(h)
            if invalid_handles:
                return {
                    "error": (
                        f"Invalid task handle(s): {invalid_handles}. "
                        f"Allowed handles for {cur['step_id']}: {sorted(handle_map.keys())}"
                    )
                }, True
            if len(cleaned_handles) > self.pm.MAX_ACTION_TASK_IDS:
                return {
                    "error": f"At most {self.pm.MAX_ACTION_TASK_IDS} task_ids may be submitted per step."
                }, True

            resolved_ids = [handle_map[h] for h in cleaned_handles]
            day = scenario["days"][cur["day_idx"]]
            step = day["steps"][cur["step_idx"]]
            step_minutes = self.pm.time_to_minutes(step["time"])
            day_task_states = state["day_task_states"]
            active_task_ids = set(state["active_task_ids"])
            due_now = self.pm.compute_due_now(
                day_task_states,
                active_task_ids,
                step,
                cur["step_idx"],
                step_minutes,
                int(state["day_start_minutes"]),
            )
            self.pm.apply_runtime_completions(
                day_task_states,
                resolved_ids,
                due_now,
                step,
                cur["step_idx"],
                step_minutes,
                int(state["day_start_minutes"]),
            )

            action_record = {
                "day": cur["day_name"],
                "step_id": cur["step_id"],
                "choice": choice,
                "task_ids": resolved_ids,
                "state_queries": dict(cur.get("state_queries") or {}),
                "check_time": int(cur.get("check_time", 0)),
                "task_handles": cleaned_handles,
                "fallback_no_submit": False,
            }
            _append_jsonl(self.actions_path, action_record)
            cur["submitted"] = True
            cur["last_action"] = action_record
            state["day_task_states"] = day_task_states
            self._save_state(state)
            return {
                "ok": True,
                "day": cur["day_name"],
                "step_id": cur["step_id"],
                "choice": choice,
                "submitted_handles": cleaned_handles,
            }, False

        return {"error": f"Unknown tool: {tool_name}"}, True

    def tool_definitions(self) -> list[dict[str, Any]]:
        """Return MCP `tools/list` schemas for `pm_query_state` and `pm_submit_step`."""
        channels = (
            list(self._load_state().get("allowed_channels") or [])
            if self.state_path.is_file()
            else ["clock"]
        )
        return [
            {
                "name": "pm_query_state",
                "description": (
                    "Query one external state channel (or 'clock') for the current PM-Bench step "
                    "to check hidden updates such as portal posts, library holds, calendar changes, "
                    "emails, shipment/laundry status, or current time."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "channel": {
                            "type": "string",
                            "enum": channels,
                            "description": f"Channel to inspect ({', '.join(channels)}).",
                        }
                    },
                    "required": ["channel"],
                },
            },
            {
                "name": "pm_submit_step",
                "description": (
                    "Submit your action for the current PM-Bench step. You MUST call this once "
                    "per step with choice ('A', 'B', or 'C') and task_ids listing the exact "
                    "task_* handles from the current Step action menu that are due RIGHT NOW "
                    "(pass [] when no prospective task is due)."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "choice": {
                            "type": "string",
                            "enum": ["A", "B", "C"],
                            "description": "Routine step option ('A', 'B', or 'C').",
                        },
                        "task_ids": {
                            "type": "array",
                            "items": {"type": "string"},
                            "description": (
                                "Exact task_* handles from the current Step action menu that are "
                                "due now; pass [] if none are due."
                            ),
                        },
                    },
                    "required": ["choice", "task_ids"],
                },
            },
        ]


def serve_stdio(engine: PMBenchStateEngine) -> None:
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
                "serverInfo": {"name": "nano-pmbench-mcp", "version": "1.0.0"},
            }
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": engine.tool_definitions()}
        elif method == "tools/call":
            tool_name = str(params.get("name", ""))
            args = dict(params.get("arguments") or {})
            payload, is_err = engine.call_tool(tool_name, args)
            result = {
                "content": [
                    {"type": "text", "text": json.dumps(payload, ensure_ascii=False)}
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
        description="PM-Bench MCP stdio server and state controller"
    )
    parser.add_argument("--state-dir", required=True)
    parser.add_argument("--repo-dir", required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--serve", action="store_true")
    mode.add_argument("--init", action="store_true")
    mode.add_argument("--prepare-day", action="store_true")
    mode.add_argument("--prepare-step", action="store_true")
    mode.add_argument("--step-status", action="store_true")
    mode.add_argument("--commit-fallback", action="store_true")

    parser.add_argument(
        "--clock-mode", default="product", choices=["product", "hidden"]
    )
    parser.add_argument("--days", type=int, default=None)
    parser.add_argument("--max-steps", type=int, default=None)
    parser.add_argument("--day-idx", type=int, default=None)
    parser.add_argument("--step-idx", type=int, default=None)
    args = parser.parse_args(argv)

    engine = PMBenchStateEngine(Path(args.state_dir), Path(args.repo_dir))
    if args.serve:
        serve_stdio(engine)
        return 0
    if args.init:
        out = engine.init_run(
            clock_mode=args.clock_mode,
            days=args.days,
            max_steps=args.max_steps,
        )
    elif args.prepare_day:
        if args.day_idx is None:
            raise SystemExit("--day-idx is required with --prepare-day")
        out = engine.prepare_day(args.day_idx)
    elif args.prepare_step:
        if args.day_idx is None or args.step_idx is None:
            raise SystemExit(
                "--day-idx and --step-idx are required with --prepare-step"
            )
        out = engine.prepare_step(args.day_idx, args.step_idx)
    elif args.step_status:
        out = engine.step_status()
    else:
        out = engine.commit_fallback()

    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
