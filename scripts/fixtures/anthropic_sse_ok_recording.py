#!/usr/bin/env python3
"""Minimal Anthropic-format SSE stub that records requests and returns ok text.

Use when a real Gateway / IM stack must complete agent turns without a live LLM
proxy, while still letting the test inspect every upstream request body
(messages / tools).

Each POST body is appended as one JSON line to ``NANO_FIXTURE_RECORD_PATH``
(required). The assistant text for the N-th request is ``ACK-<N>``.

Run::

    NANO_FIXTURE_RECORD_PATH=/tmp/llm.jsonl \\
      python3 scripts/fixtures/anthropic_sse_ok_recording.py 19995

Then point every ``llm.providers[].base_url`` in an isolated Gateway config at
``http://127.0.0.1:19995`` and start the real product entry.
"""

from __future__ import annotations

import json
import os
import sys
import threading

from anthropic_sse import text_response as _sse_ok
from anthropic_sse_http import RecordingHandler, append_record, serve_recording


class _Handler(RecordingHandler):
    record_path: str = ""
    message_start_usage: dict[str, object] | None = None
    message_delta_usage: dict[str, object] = {"input_tokens": 1, "output_tokens": 1}
    _lock = threading.Lock()
    _count = 0

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            body = {"_raw": raw.decode("utf-8", errors="replace")}

        with self._lock:
            type(self)._count += 1
            n = type(self)._count
            append_record(self.record_path, body)

        self.start_sse(no_cache=True)
        self.wfile.write(
            _sse_ok(
                f"ACK-{n}",
                message_start_usage=self.message_start_usage,
                message_delta_usage=self.message_delta_usage,
            )
        )
        self.wfile.flush()


def main() -> int:
    record_path = os.environ.get("NANO_FIXTURE_RECORD_PATH", "").strip()
    if not record_path:
        sys.stderr.write("NANO_FIXTURE_RECORD_PATH is required\n")
        return 2
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 19995
    _Handler.record_path = record_path
    _Handler.message_start_usage = _read_usage_env(
        "NANO_FIXTURE_MESSAGE_START_USAGE"
    ) or {"input_tokens": 1, "output_tokens": 0}
    _Handler.message_delta_usage = _read_usage_env(
        "NANO_FIXTURE_MESSAGE_DELTA_USAGE"
    ) or {"input_tokens": 1, "output_tokens": 1}
    return serve_recording(_Handler, port, record_path, "anthropic_sse_ok_recording")


def _read_usage_env(name: str) -> dict[str, object] | None:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return None
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError(f"{name} must encode a JSON object")
    return value


if __name__ == "__main__":
    sys.exit(main())
