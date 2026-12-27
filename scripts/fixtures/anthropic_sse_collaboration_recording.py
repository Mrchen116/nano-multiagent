#!/usr/bin/env python3
"""Deterministic native child and cross-chat tool responses; never contacts a model."""

from __future__ import annotations

import http.server
import json
import os
import re
import sys
import threading

from anthropic_sse_http import RecordingHandler, append_record
from anthropic_sse_tool_approval_recording import _sse_text, _tool


def _text(content) -> str:
    if isinstance(content, str):
        return content
    return "\n".join(
        block.get("text", "") for block in content if isinstance(block, dict)
    )


def _user_texts(body: dict) -> list[str]:
    return [
        _text(message["content"])
        for message in body["messages"]
        if message["role"] == "user"
    ]


def _results(body: dict) -> dict[str, dict]:
    return {
        block["tool_use_id"]: block
        for message in body["messages"]
        if isinstance(message["content"], list)
        for block in message["content"]
        if block.get("type") == "tool_result"
    }


def _json_result(results: dict, call: str) -> dict:
    result = results[call]
    if result.get("is_error"):
        raise ValueError(f"{call} failed: {result}")
    return json.loads(re.sub(r"\n\[id: \d+\]\s*$", "", _text(result["content"])))


def _is_guardian(body: dict) -> bool:
    return _text(body.get("system", [])).startswith(
        "You are judging one planned coding-agent action."
    ) or any(tool["name"].startswith("guardian_") for tool in body.get("tools", []))


def _foreground(body: dict) -> bytes:
    texts = _user_texts(body)
    current_index = next(
        (
            index
            for index in range(len(texts) - 1, -1, -1)
            if re.search(
                r"FOREGROUND_|CHILD_SUCCESS|CHILD_FAILURE|AFTER_FAILURE", texts[index]
            )
        ),
        0,
    )
    current = texts[current_index]
    recent = "\n".join(texts[current_index:])
    if "CHILD_SUCCESS" in current:
        return _sse_text("CHILD-OUTPUT")
    if "CHILD_FAILURE" in current:
        raise RuntimeError("CONTROLLED_CHILD_FAILURE")
    if "AFTER_FAILURE" in current:
        return _sse_text("STILL-RESPONSIVE")
    results = _results(body)
    failure = "FOREGROUND_FAILURE" in current
    call = "spawn-failure" if failure else "spawn-success"
    wait_call = "wait-failure" if failure else "wait-success"
    if call not in results:
        return _tool(
            call,
            "subagent",
            {
                "prompt": "CHILD_FAILURE" if failure else "CHILD_SUCCESS",
                "description": "Controlled child failure"
                if failure
                else "Child output",
            },
        )
    settled = (
        "failed before it finished." in recent if failure else "CHILD-OUTPUT" in recent
    )
    if not settled and wait_call not in results:
        return _tool(wait_call, "wait_agent", {})
    return _sse_text("FAILURE-OBSERVED" if failure else "CHILD-OUTPUT-RECEIVED")


def _global(body: dict) -> bytes:
    texts = _user_texts(body)
    joined = "\n".join(texts)
    results = _results(body)
    if "J2_CHILD_INITIAL" in joined:
        if "J2_CHILD_REVISION " not in joined:
            return _sse_text("Waiting for the parent's revision.")
        revision = re.search(r"J2_CHILD_REVISION (AMEND[A-Z0-9]+)", joined)
        if not revision:
            raise ValueError("child request lost revision")
        # The native worker returns its final answer to its parent automatically.
        return _sse_text("CHILD-REVISED " + revision[1])
    if "check-a" not in results:
        return _tool("check-a", "inbox", {"action": "check"})
    if "read-a" not in results:
        source = _json_result(results, "check-a")["sources"][0]["target"]
        return _tool("read-a", "inbox", {"action": "read", "target": source})
    original = _json_result(results, "read-a")
    if "J2_START" not in json.dumps(original):
        raise ValueError("main request lost original Inbox body")
    if "spawn-global" not in results:
        return _tool(
            "spawn-global",
            "delegate_worker",
            {
                "action": "start",
                "message": "J2_CHILD_INITIAL",
                "label": "Await same-child revision",
            },
        )
    if joined.count("New messages are waiting in your Inbox.") < 2:
        return _sse_text("Child started; waiting for the revision.")
    if "check-b" not in results:
        return _tool("check-b", "inbox", {"action": "check"})
    if "read-b" not in results:
        source = _json_result(results, "check-b")["sources"][0]["target"]
        return _tool("read-b", "inbox", {"action": "read", "target": source})
    amended = _json_result(results, "read-b")
    revision = re.search(r"AMEND[A-Z0-9]+", json.dumps(amended))
    if not revision:
        raise ValueError("main request lost amended Inbox body")
    if "follow-child" not in results:
        child_id = _json_result(results, "spawn-global").get("worker_id")
        if not child_id:
            raise ValueError("delegate_worker result did not expose its worker_id")
        return _tool(
            "follow-child",
            "delegate_worker",
            {
                "action": "send",
                "worker_id": child_id,
                "message": "J2_CHILD_REVISION " + revision[0],
            },
        )
    if "CHILD-REVISED " + revision[0] not in joined:
        return _sse_text("Revision accepted by child; waiting for its result.")
    if "deliver" not in results:
        target = _json_result(results, "check-a")["sources"][0]["target"]
        return _tool(
            "deliver",
            "send_message",
            {
                "target": target,
                "text": "CHILD-REVISED " + revision[0],
            },
        )
    return _sse_text("Revised child result delivered once to the original chat.")


def _created_agent(body: dict) -> bytes:
    """Read and acknowledge each actual Global inbox wake, including after restart."""
    turn = sum(
        "New messages are waiting in your Inbox." in text for text in _user_texts(body)
    )
    results = _results(body)
    check, read, send = (f"{op}-{turn}" for op in ("check", "read", "send"))
    if check not in results:
        return _tool(check, "inbox", {"action": "check"})
    target = _json_result(results, check)["sources"][0]["target"]
    if read not in results:
        return _tool(read, "inbox", {"action": "read", "target": target})
    if not _json_result(results, read)["messages"]:
        raise ValueError("empty inbox")
    if send not in results:
        return _tool(send, "send_message", {"target": target, "text": f"ACK-{turn}"})
    return _sse_text("Done.")


class Handler(RecordingHandler):
    record_path = ""
    mode = ""
    lock = threading.Lock()

    def do_POST(self) -> None:  # noqa: N802
        body = self.read_json()
        row = {
            "request": body,
            "session": self.headers.get("X-Agent-Session-Id"),
            "root": self.headers.get("X-Session-Id"),
        }
        with self.lock:
            append_record(self.record_path, row)
        try:
            if _is_guardian(body):
                response = _sse_text('{"outcome":"allow"}')
            elif not body.get("tools"):
                response = _sse_text("<block>no</block>")
            elif self.mode == "created":
                response = _created_agent(body)
            else:
                response = _global(body) if self.mode == "global" else _foreground(body)
        except (ValueError, RuntimeError, KeyError, IndexError) as error:
            payload = json.dumps(
                {
                    "type": "error",
                    "error": {"type": "invalid_request_error", "message": str(error)},
                }
            ).encode()
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(payload)
            return
        self.send_sse(response)


if __name__ == "__main__":
    Handler.record_path = os.environ["NANO_FIXTURE_RECORD_PATH"]
    Handler.mode = os.environ.get("NANO_FIXTURE_COLLABORATION", "foreground")
    with open(Handler.record_path, "w", encoding="utf-8"):
        pass
    http.server.ThreadingHTTPServer(
        ("127.0.0.1", int(sys.argv[1])), Handler
    ).serve_forever()
