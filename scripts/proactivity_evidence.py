"""Logical clock control and run evidence shared by the proactivity acceptance scripts."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import socket
import subprocess
import sys
from typing import Any


SHANGHAI = timezone(timedelta(hours=8))


def at_shanghai(day: date, hour: int, minute: int, second: int = 0) -> datetime:
    """Construct a logical clock checkpoint in the acceptance timezone."""
    return datetime(day.year, day.month, day.day, hour, minute, second, tzinfo=SHANGHAI)


async def _pipe_exchange(address: str, payload: bytes) -> bytes:
    reader = asyncio.StreamReader()
    transport, _ = await asyncio.get_running_loop().create_pipe_connection(
        lambda: asyncio.StreamReaderProtocol(reader), address
    )
    try:
        transport.write(payload)
        return await reader.readline()
    finally:
        transport.close()


class ClockClient:
    """JSON-RPC client over the node's isolated private logical clock endpoint."""

    advance_timeout = 300.0

    def __init__(self, socket_path: Path) -> None:
        """Initialize the local clock endpoint client.

        Args:
            socket_path: Path to `NANO_E2E_LOGICAL_CLOCK_SOCKET`.
        """
        self.socket_path = socket_path
        self._next_id = 1

    def call(
        self, method: str, params: dict[str, Any] | None = None, timeout: float = 240.0
    ) -> dict[str, Any]:
        """Execute one JSON-RPC call over the local clock endpoint.

        Args:
            method: RPC method (`clock.status` or `clock.advance`).
            params: Optional JSON object parameters.
            timeout: Socket read timeout in seconds.

        Returns:
            Decoded `result` payload dictionary.
        """
        req_id = self._next_id
        self._next_id += 1
        request = {
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params or {},
        }
        if sys.platform == "win32":
            endpoint = json.loads(
                (self.socket_path / "endpoint.json").read_text(encoding="utf-8")
            )
            address = endpoint["address"]
            if not address.startswith("\\\\.\\pipe\\nano-clock-"):
                raise ValueError("Expected a local logical clock pipe")
            request["token"] = endpoint["token"]
            payload = (json.dumps(request) + "\n").encode("utf-8")
            raw = asyncio.run(
                asyncio.wait_for(_pipe_exchange(address, payload), timeout)
            )
        else:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
                sock.settimeout(timeout)
                sock.connect(str(self.socket_path))
                sock.sendall((json.dumps(request) + "\n").encode("utf-8"))
                with sock.makefile("rb") as reply:
                    raw = reply.readline()
        parsed = json.loads(raw)
        if "error" in parsed and parsed["error"]:
            raise RuntimeError(f"Logical clock {method} failed: {parsed['error']}")
        return parsed["result"]

    def status(self) -> dict[str, Any]:
        """Return current `{nowMs, nowIso}` from the node clock."""
        return self.call("clock.status", timeout=15.0)

    def advance(self, target_dt: datetime, *, settle: bool = True) -> dict[str, Any]:
        """Advance logical clock monotonically to `target_dt` and settle runtime work."""
        return self.call(
            "clock.advance",
            {"targetIso": target_dt.isoformat(), "settle": settle},
            timeout=self.advance_timeout,
        )


def progress(message: str) -> None:
    """Show acceptance checkpoints immediately while stdout remains machine-readable."""
    print(message, file=sys.stderr, flush=True)


def resolve_llm_logs_root(repo_root: Path) -> Path:
    """Resolve `llm_logs` directory from `scripts/dev_host.py check`."""
    proc = subprocess.run(
        [sys.executable, str(repo_root / "scripts" / "dev_host.py"), "check"],
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(proc.stdout)
    llm_path = Path(info["resources"]["llm_logs"]["path"])
    if not llm_path.is_dir():
        raise RuntimeError(f"llm_logs directory does not exist: {llm_path}")
    return llm_path


def read_ports_env(wt_root: Path) -> dict[str, str]:
    """Parse `export KEY=VALUE` pairs from `.e2e-ports.env`."""
    env_map: dict[str, str] = {}
    for line in (wt_root / ".e2e-ports.env").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line.startswith("export ") and "=" in line:
            key, value = line[len("export ") :].split("=", 1)
            env_map[key.strip()] = value.strip()
    return env_map


def flatten_json_strings(value: Any) -> str:
    """Recursively join all string leaves in a parsed JSON value."""
    out: list[str] = []

    def visit(node: Any) -> None:
        if isinstance(node, str):
            out.append(node)
        elif isinstance(node, dict):
            for child in node.values():
                visit(child)
        elif isinstance(node, list):
            for child in node:
                visit(child)

    visit(value)
    return "\n".join(out)


def strip_cache_control(value: Any) -> Any:
    """Recursively strip volatile `cache_control` annotations for prefix comparison."""
    if isinstance(value, dict):
        return {
            k: strip_cache_control(v) for k, v in value.items() if k != "cache_control"
        }
    if isinstance(value, list):
        return [strip_cache_control(item) for item in value]
    return value


def read_session_trace(
    llm_logs: Path, wt_root: Path, node_id: str, session_id: str, *, include_cache: bool
) -> tuple[str, int, list[tuple[str, str]], list[str], list[int]]:
    """Read request captures, falling back to the node's journal.

    Args:
        llm_logs: Proxy log root configured for this host.
        wt_root: Isolated worktree runtime directory.
        node_id: Node that owns the journal.
        session_id: Session whose model calls are being checked.
        include_cache: Also extract proxy prefix hashes or journal cache reads.

    Returns:
        Source, step count, located text, prefix hashes, and cache reads.
    """
    session_root = llm_logs / "session"
    if session_root.is_dir():
        req_files: list[Path] = []
        for folder in session_root.glob(f"*_{session_id}"):
            req_files.extend(folder.glob("*-req-*.json"))
        req_files.sort(key=lambda p: p.name)
        if req_files:
            records: list[tuple[str, str]] = []
            prefix_hashes: list[str] = []
            for p in req_files:
                raw = p.read_text(encoding="utf-8", errors="ignore")
                try:
                    parsed = json.loads(raw)
                    records.append((p.name, flatten_json_strings(parsed)))
                    if not include_cache:
                        continue
                    prefix_material = json.dumps(
                        strip_cache_control(
                            {
                                "instructions": parsed.get("instructions")
                                or parsed.get("system"),
                                "tools": parsed.get("tools"),
                            }
                        ),
                        sort_keys=True,
                        ensure_ascii=False,
                    )
                    prefix_hashes.append(
                        hashlib.sha256(prefix_material.encode("utf-8")).hexdigest()[:16]
                    )
                except json.JSONDecodeError:
                    records.append((p.name, raw))
            return ("llm_logs_session", len(req_files), records, prefix_hashes, [])

    node_runtime = wt_root / ".dsh-runtime" / node_id
    candidates = sorted(
        list(node_runtime.glob(f"**/sessions/**/*{session_id}*/session*.jsonl.zstd"))
        + list(node_runtime.glob(f"**/sessions/**/*{session_id}*/session*.jsonl"))
    )
    records = []
    cache_reads: list[int] = []
    step_count = 0
    for path in candidates:
        if path.suffix == ".zstd":
            raw = subprocess.check_output(["zstd", "-dc", str(path)], text=True)
        else:
            raw = path.read_text(encoding="utf-8", errors="ignore")
        for line in raw.splitlines():
            if not line.strip():
                continue
            obj = json.loads(line)
            if obj.get("type") == "step/start":
                step_count += 1
            elif include_cache and obj.get("type") == "assistant/message":
                usage = (obj.get("data") or {}).get("usage") or {}
                cr = usage.get("cacheReadTokens")
                if isinstance(cr, int):
                    cache_reads.append(cr)
            records.append(
                (f"{path.name}#seq={obj.get('seq')}", flatten_json_strings(obj))
            )
    return ("dsh_session_jsonl", step_count, records, [], cache_reads)
