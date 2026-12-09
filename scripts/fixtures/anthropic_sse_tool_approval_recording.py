#!/usr/bin/env python3
"""Record Anthropic requests and deterministically drive one approval tool loop."""

from __future__ import annotations

import json
import os
import sys
import threading
from typing import Any

from anthropic_sse import text_response, tool_response
from anthropic_sse_http import RecordingHandler, append_record, serve_recording


def _sse_text(text: str) -> bytes:
    return text_response(
        text,
        message_start_usage={"input_tokens": 1, "output_tokens": 0},
        message_delta_usage={"input_tokens": 1, "output_tokens": 1},
    )


def _tool(call_id: str, name: str, arguments: dict) -> bytes:
    return tool_response(
        call_id,
        name,
        arguments,
        message_start_usage={"input_tokens": 1, "output_tokens": 0},
        message_delta_usage={"input_tokens": 1, "output_tokens": 1},
    )


def _sse_tool_call(sequence: int) -> bytes:
    return _tool(
        f"tool-{sequence}",
        "write",
        {
            "file_path": f"CLAUDE.md.approval-route-{sequence}.txt",
            "content": f"approval-route-{sequence}",
        },
    )


def _system_text(body: dict[str, Any]) -> str:
    system = body.get("system", [])
    if isinstance(system, str):
        return system
    return "\n".join(
        block.get("text", "")
        for block in system
        if isinstance(block, dict) and isinstance(block.get("text"), str)
    )


def _is_classifier(body: dict[str, Any]) -> bool:
    return _system_text(body).startswith(
        "You are judging one planned coding-agent action."
    ) or any(tool["name"].startswith("guardian_") for tool in body.get("tools", []))


def _last_message_has_tool_result(body: dict[str, Any]) -> bool:
    messages = body.get("messages") or []
    if not messages or not isinstance(messages[-1], dict):
        return False
    content = messages[-1].get("content")
    return isinstance(content, list) and any(
        isinstance(block, dict) and block.get("type") == "tool_result"
        for block in content
    )


class _Handler(RecordingHandler):
    record_path = ""
    failing_model = "approval-fail"
    _lock = threading.Lock()
    _count = 0

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        body = json.loads(raw.decode("utf-8") or "{}")
        classifier = _is_classifier(body)

        with self._lock:
            type(self)._count += 1
            sequence = type(self)._count
            kind = "classifier" if classifier else "normal"
            append_record(self.record_path, {"kind": kind, "request": body})

        if classifier:
            response = _sse_text(
                "unparseable classifier response"
                if body.get("model") == self.failing_model
                else '{"outcome":"allow"}'
            )
        elif _last_message_has_tool_result(body):
            response = _sse_text(f"ACK-{sequence}")
        else:
            response = _sse_tool_call(sequence)

        self.send_sse(response, no_cache=True)


def main() -> int:
    record_path = os.environ.get("NANO_FIXTURE_RECORD_PATH", "").strip()
    if not record_path:
        sys.stderr.write("NANO_FIXTURE_RECORD_PATH is required\n")
        return 2
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 19995
    _Handler.record_path = record_path
    return serve_recording(_Handler, port, record_path, "tool approval")


if __name__ == "__main__":
    sys.exit(main())
