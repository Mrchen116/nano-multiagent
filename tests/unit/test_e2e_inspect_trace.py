"""Unit tests for `scripts/e2e-inspect-trace.py`."""

from __future__ import annotations

import builtins
import importlib.util
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from types import ModuleType

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts/e2e-inspect-trace.py"


def _load_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("e2e_inspect_trace", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _compress_zstd_frame(payload: bytes) -> bytes:
    zstd_bin = shutil.which("zstd")
    if zstd_bin:
        proc = subprocess.run(
            [zstd_bin, "-c", "-q"],
            input=payload,
            check=True,
            capture_output=True,
        )
        return proc.stdout
    import zstandard  # type: ignore[import-not-found]

    return zstandard.ZstdCompressor().compress(payload)


def _jsonl(events: list[dict[str, object]]) -> bytes:
    return ("\n".join(json.dumps(e, ensure_ascii=False) for e in events) + "\n").encode(
        "utf-8"
    )


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT_PATH), *args],
        capture_output=True,
        text=True,
        check=False,
    )


def test_multiframe_zstd_dedupe_ptc_and_error_prefix_precision(tmp_path: Path) -> None:
    session_dir = tmp_path / ".dsh-runtime/wt-1/pa/acc/sessions/ws/sess-1"
    session_dir.mkdir(parents=True)

    frame1 = _jsonl(
        [
            {
                "type": "session",
                "version": 4,
                "id": "sess-1",
                "agentPreset": "nano:pa:abc",
                "delegationDepth": 0,
                "createdAt": 1700000000000,
            },
            {
                "type": "tool/call",
                "time": 1700000001000,
                "data": {
                    "turn": 1,
                    "step": 1,
                    "callId": "call_ok_read",
                    "name": "read_file",
                    "arguments": '{"path":"foo.ts"}',
                },
            },
            {
                "type": "tool/result",
                "time": 1700000001100,
                "data": {
                    "turn": 1,
                    "step": 1,
                    "surfaceOp": "append",
                    "message": {
                        "role": "tool",
                        "toolCallId": "call_ok_read",
                        "isError": False,
                        "content": [
                            {
                                "type": "text",
                                "text": "line 1: const msg = 'Error: not a real failure';",
                            }
                        ],
                    },
                },
            },
        ]
    )
    frame2 = _jsonl(
        [
            {
                "type": "tool/call",
                "time": 1700000002000,
                "data": {
                    "turn": 2,
                    "step": 1,
                    "callId": "call_cred_err",
                    "name": "external_credential",
                    "arguments": '{"action":"request"}',
                },
            },
            {
                "type": "tool/result",
                "time": 1700000002100,
                "data": {
                    "turn": 2,
                    "step": 1,
                    "surfaceOp": "append",
                    "message": {
                        "role": "tool",
                        "toolCallId": "call_cred_err",
                        "isError": True,
                        "content": [
                            {
                                "type": "text",
                                "text": 'Error: tool "external_credential" returned invalid output: value is not lossless JSON',
                            }
                        ],
                    },
                    "error": {"name": "ToolOutputError", "message": "lossless JSON"},
                },
            },
            # Second DSH surfaceOp replace record for same toolCallId must deduplicate
            # and keep original error_name / is_error without double-counting.
            {
                "type": "tool/result",
                "time": 1700000002105,
                "data": {
                    "turn": 2,
                    "step": 1,
                    "surfaceOp": {"op": "replace", "target": "call_cred_err"},
                    "message": {
                        "role": "tool",
                        "toolCallId": "call_cred_err",
                        "isError": True,
                        "content": [
                            {
                                "type": "text",
                                "text": 'Error: tool "external_credential" returned invalid output: value is not lossless JSON',
                            },
                            {"type": "text", "text": "\n[id: 103]"},
                        ],
                    },
                },
            },
            {
                "type": "tool/ptc-dispatch",
                "time": 1700000003000,
                "data": {
                    "turn": 2,
                    "step": 2,
                    "subCallId": "ptc_1",
                    "name": "mcp__demo__ping",
                    "isError": True,
                    "content": [{"type": "text", "text": "ToolOutputError: boom"}],
                },
            },
            {
                "type": "assistant/message",
                "time": 1700000003500,
                "data": {
                    "turn": 2,
                    "step": 3,
                    "message": {
                        "role": "assistant",
                        "content": [{"type": "text", "text": "Done checking."}],
                    },
                },
            },
        ]
    )
    # Concatenated multi-frame .zstd matching DSH persistence format.
    (session_dir / "session.v4.jsonl.zstd").write_bytes(
        _compress_zstd_frame(frame1) + _compress_zstd_frame(frame2)
    )

    res = _run_cli("--wt", str(tmp_path), "--json", "--fail-on-tool-error")
    assert res.returncode == 1
    payload = json.loads(res.stdout)
    assert payload["summary"]["session_count"] == 1
    assert payload["summary"]["tool_calls_total"] == 3
    assert payload["summary"]["tool_errors_total"] == 2

    session = payload["sessions"][0]
    assert session["session_id"] == "sess-1"
    assert session["agent_preset"] == "nano:pa:abc"
    assert session["tool_counts"] == {
        "external_credential": 1,
        "mcp__demo__ping": 1,
        "read_file": 1,
    }
    err_by_id = {err["call_id"]: err for err in session["tool_errors"]}
    assert set(err_by_id) == {"call_cred_err", "ptc_1"}
    assert err_by_id["call_cred_err"]["error_name"] == "ToolOutputError"
    assert err_by_id["ptc_1"]["is_ptc"] is True

    # --since filters out earlier events cleanly.
    since_res = _run_cli(
        "--wt",
        str(tmp_path),
        "--json",
        "--since",
        "1700000003200",
        "--fail-on-tool-error",
    )
    assert since_res.returncode == 0
    since_payload = json.loads(since_res.stdout)
    assert since_payload["summary"]["tool_calls_total"] == 0
    assert since_payload["summary"]["tool_errors_total"] == 0


def test_im_db_missing_tables_degrade_and_whitelist_excludes_secrets(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "data/im_service.sqlite3"
    db_path.parent.mkdir(parents=True)

    # 1. Missing tables (current develop schema) must degrade cleanly with exit 0.
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE messages (id TEXT PRIMARY KEY, content TEXT)")
    conn.commit()
    conn.close()

    res_missing = _run_cli("--wt", str(tmp_path), "--json", "--fail-on-pending-wakeups")
    assert res_missing.returncode == 0
    data_missing = json.loads(res_missing.stdout)
    assert data_missing["im_db"]["present"] is True
    assert data_missing["im_db"]["tables_present"] == {
        "credential_requests": False,
        "agent_credential_wakeups": False,
    }

    # 2. Populated tables must report non-sensitive columns only and flag un-acked wakeups.
    conn = sqlite3.connect(db_path)
    conn.execute(
        """
        CREATE TABLE credential_requests (
            request_id TEXT PRIMARY KEY,
            agent_id TEXT,
            consumer_id TEXT,
            credential_slot TEXT,
            delivery_mode TEXT,
            status TEXT,
            created_at TEXT,
            credential_public_key TEXT,
            fields_json TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE agent_credential_wakeups (
            wakeup_id TEXT PRIMARY KEY,
            request_id TEXT,
            agent_id TEXT,
            state TEXT,
            created_at TEXT,
            acked_at TEXT,
            payload_json TEXT
        )
        """
    )
    conn.execute(
        """
        INSERT INTO credential_requests VALUES (
            'cred_1', 'pa_1', 'amap-mcp', 'api_key', 'mcp', 'verified',
            '2026-12-08T10:00:00Z', 'SENSITIVE_PUBKEY', 'SECRET_FIELDS_JSON'
        )
        """
    )
    conn.execute(
        """
        INSERT INTO agent_credential_wakeups VALUES (
            'wk_1', 'cred_1', 'daily-eng', 'pending',
            '2026-12-08T10:00:05Z', NULL, 'SENSITIVE_PAYLOAD_JSON'
        )
        """
    )
    conn.commit()
    conn.close()

    res_pop = _run_cli("--wt", str(tmp_path), "--json", "--fail-on-pending-wakeups")
    assert res_pop.returncode == 1
    assert "SENSITIVE_PUBKEY" not in res_pop.stdout
    assert "SECRET_FIELDS_JSON" not in res_pop.stdout
    assert "SENSITIVE_PAYLOAD_JSON" not in res_pop.stdout
    data_pop = json.loads(res_pop.stdout)
    assert data_pop["im_db"]["credential_requests_by_status"] == {"verified": 1}
    assert data_pop["im_db"]["wakeups_by_state"] == {"pending": 1}
    assert len(data_pop["im_db"]["pending_wakeups"]) == 1
    assert data_pop["im_db"]["pending_wakeups"][0]["wakeup_id"] == "wk_1"


def test_zstandard_fallback_missing_decompressor_and_malformed_tail_tolerance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mod = _load_module()
    session_dir = tmp_path / ".dsh-runtime/wt-2/sessions/ws/sess-2"
    session_dir.mkdir(parents=True)

    # Plaintext .jsonl with a torn trailing JSON line still parses earlier lines cleanly.
    plain_path = session_dir / "session.v4.jsonl"
    plain_path.write_text(
        json.dumps({"type": "session", "id": "sess-plain"})
        + "\n"
        + json.dumps(
            {
                "type": "tool/call",
                "time": 1700000001000,
                "data": {"turn": 1, "step": 1, "callId": "c1", "name": "inbox"},
            }
        )
        + "\n{truncated-json-tail",
        encoding="utf-8",
    )
    plain_summary = mod.inspect_session_file(plain_path)
    assert plain_summary["tool_calls_total"] == 1
    assert len(plain_summary["parse_warnings"]) == 1

    # Multi-frame .zstd fallback when `zstd` CLI is absent.
    zstd_path = session_dir / "session.v4.jsonl.zstd"
    f1 = _jsonl([{"type": "session", "id": "sess-zstd"}])
    f2 = _jsonl(
        [
            {
                "type": "tool/call",
                "time": 1700000005000,
                "data": {"turn": 1, "step": 1, "callId": "c2", "name": "bash"},
            }
        ]
    )
    zstd_path.write_bytes(_compress_zstd_frame(f1) + _compress_zstd_frame(f2))

    monkeypatch.setattr(mod.shutil, "which", lambda _name: None)
    try:
        import zstandard  # noqa: F401
    except ImportError:
        zstd_pkg_available = False
    else:
        zstd_pkg_available = True

    if zstd_pkg_available:
        zstd_summary = mod.inspect_session_file(zstd_path)
        assert zstd_summary["session_id"] == "sess-zstd"
        assert zstd_summary["tool_calls_total"] == 1

    # When both `zstd` CLI and Python `zstandard` are unavailable, exit code must be 2.
    real_import = builtins.__import__

    def _block_zstandard(name: str, *args: object, **kwargs: object) -> object:
        if name == "zstandard":
            raise ImportError("mocked missing zstandard")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _block_zstandard)
    assert mod.main(["--wt", str(tmp_path)]) == 2


def test_missing_wt_and_invalid_since_return_exit_code_2(tmp_path: Path) -> None:
    missing_dir = tmp_path / "does-not-exist"
    assert _run_cli("--wt", str(missing_dir)).returncode == 2
    assert _run_cli("--wt", str(tmp_path), "--since", "not-a-timestamp").returncode == 2
    empty = _run_cli("--wt", str(tmp_path))
    assert empty.returncode == 0
    assert "Sessions: 0" in empty.stdout
