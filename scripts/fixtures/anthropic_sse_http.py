"""HTTP and JSONL primitives used by the recording Anthropic fixtures."""

from __future__ import annotations

import http.server
import json
import sys
from typing import Any


class RecordingHandler(http.server.BaseHTTPRequestHandler):
    def read_json(self) -> Any:
        return json.loads(self.rfile.read(int(self.headers["Content-Length"])))

    def start_sse(self, *, no_cache: bool = False) -> None:
        """Send success headers before the caller encodes or writes its SSE body."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        if no_cache:
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()

    def send_sse(
        self, response: bytes, *, no_cache: bool = False, flush: bool = True
    ) -> None:
        self.start_sse(no_cache=no_cache)
        self.wfile.write(response)
        if flush:
            self.wfile.flush()

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


def append_record(
    path: str,
    row: object,
    *,
    encoding: str | None = "utf-8",
    ensure_ascii: bool = False,
) -> None:
    with open(path, "a", encoding=encoding) as output:
        output.write(json.dumps(row, ensure_ascii=ensure_ascii) + "\n")


def serve_recording(
    handler: type[RecordingHandler], port: int, record_path: str, label: str
) -> int:
    # These entrypoints replace the previous run's log before attempting to bind.
    open(record_path, "w", encoding="utf-8").close()
    server = http.server.HTTPServer(("127.0.0.1", port), handler)
    sys.stderr.write(
        f"{label} fixture listening on 127.0.0.1:{port} record={record_path}\n"
    )
    sys.stderr.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0
