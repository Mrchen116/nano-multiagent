#!/usr/bin/env python3
"""Drive one deterministic tool -> compact -> continue -> restart journey."""

from __future__ import annotations

import json
import os
import sys
import threading
from typing import Any

from anthropic_sse import text_response, tool_response
from anthropic_sse_http import RecordingHandler, append_record, serve_recording


def _sse_text(text: str, *, input_tokens: int) -> bytes:
    return text_response(
        text,
        message_start_usage={"input_tokens": input_tokens},
        message_delta_usage={"output_tokens": 1},
    )


def _tool(call_id: str, name: str, arguments: dict) -> bytes:
    return tool_response(
        call_id,
        name,
        arguments,
        message_start_usage={"input_tokens": 100},
        message_delta_usage={"output_tokens": 1},
    )


def _sse_read_call() -> bytes:
    return _tool("compaction-read-1", "read", {"file_path": "compaction-source.txt"})


def _tool_pair_ids(body: dict[str, Any]) -> tuple[set[str], set[str]]:
    calls: set[str] = set()
    results: set[str] = set()
    for message in body.get("messages") or []:
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use":
                calls.add(str(block.get("id") or ""))
            elif block.get("type") == "tool_result":
                results.add(str(block.get("tool_use_id") or ""))
    return calls, results


def _has_tool_result(body: dict[str, Any]) -> bool:
    return bool(_tool_pair_ids(body)[1])


def _is_summary_request(body: dict[str, Any]) -> bool:
    return "You are now acting as a compaction engine" in json.dumps(
        body.get("messages") or [], ensure_ascii=False
    )


class _Handler(RecordingHandler):
    record_path = ""
    sentinel = ""
    _lock = threading.Lock()
    _summary_completed = False
    _post_summary_count = 0

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")

        with self._lock:
            if _is_summary_request(body):
                kind = "summary"
            elif self._summary_completed:
                kind = "post_summary"
            elif _has_tool_result(body):
                kind = "tool_followup"
            elif not body.get("tools"):
                kind = "classifier"
            else:
                kind = "tool_call"
            append_record(self.record_path, {"kind": kind, "request": body})

            if kind == "summary":
                calls, results = _tool_pair_ids(body)
                valid = calls == results == {
                    "compaction-read-1"
                } and self.sentinel in json.dumps(body, ensure_ascii=False)
                if not valid:
                    self.send_error(
                        422, "summary request lost tool pairing or objective"
                    )
                    return
                type(self)._summary_completed = True
                summary = (
                    "<analysis>validated tool history</analysis>\n"
                    "<summary>\n"
                    f"1. Primary Request and Intent: preserve {self.sentinel}.\n"
                    "2. Key Technical Concepts: context compaction and tool pairing.\n"
                    "7. Pending Tasks: continue the original objective.\n"
                    "8. Current Work: the source file was read successfully.\n"
                    "</summary>"
                )
                response = _sse_text(summary, input_tokens=100)
            elif kind == "tool_followup":
                response = _sse_text(f"TOOL-COMPLETE {self.sentinel}", input_tokens=100)
            elif kind == "classifier":
                response = _sse_text("<block>no</block>", input_tokens=100)
            elif kind == "post_summary":
                if self.sentinel not in json.dumps(
                    body.get("messages") or [], ensure_ascii=False
                ):
                    self.send_error(422, "post-summary request lost the objective")
                    return
                type(self)._post_summary_count += 1
                prefix = "CONTINUED" if self._post_summary_count == 1 else "RESTARTED"
                response = _sse_text(f"{prefix} {self.sentinel}", input_tokens=100)
            else:
                response = _sse_read_call()

        self.send_sse(response, no_cache=True)


def main() -> int:
    record_path = os.environ.get("NANO_FIXTURE_RECORD_PATH", "").strip()
    sentinel = os.environ.get("NANO_FIXTURE_SENTINEL", "").strip()
    if not record_path or not sentinel:
        sys.stderr.write(
            "NANO_FIXTURE_RECORD_PATH and NANO_FIXTURE_SENTINEL are required\n"
        )
        return 2
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 19995
    _Handler.record_path = record_path
    _Handler.sentinel = sentinel
    return serve_recording(_Handler, port, record_path, "compaction")


if __name__ == "__main__":
    sys.exit(main())
