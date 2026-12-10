#!/usr/bin/env python3
"""Deterministic attachment pass-through and Global <-> Single-Thread DM round-trip stub."""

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


def _all_blob(body: dict) -> str:
    parts = [_text(body.get("system", []))]
    for msg in body.get("messages") or []:
        parts.append(_text(msg.get("content", "")))
    return "\n".join(parts)


def _results(body: dict) -> dict[str, dict]:
    return {
        block["tool_use_id"]: block
        for message in body.get("messages") or []
        if isinstance(message.get("content"), list)
        for block in message["content"]
        if block.get("type") == "tool_result"
    }


def _json_result(results: dict[str, dict], call_id: str) -> dict:
    block = results[call_id]
    if block.get("is_error"):
        raise ValueError(f"{call_id} failed: {block}")
    raw = re.sub(r"\n\[id: \d+\]\s*$", "", _text(block["content"]))
    return json.loads(raw)


def _is_guardian(body: dict) -> bool:
    return _text(body.get("system", [])).startswith(
        "You are judging one planned coding-agent action."
    ) or any(tool["name"].startswith("guardian_") for tool in body.get("tools", []))


def _first_attachment_url(payload: dict) -> str:
    for msg in payload.get("messages") or []:
        for part in msg.get("content") or []:
            if isinstance(part, dict) and isinstance(part.get("url"), str):
                return part["url"]
        for att in msg.get("attachments") or []:
            if isinstance(att, dict) and isinstance(att.get("url"), str):
                return att["url"]
    raise ValueError(f"no attachment url in payload: {payload}")


def _handle_peer(body: dict) -> bytes:
    """Single-Thread peer downloads the forwarded attachment, reads its token, and replies."""
    results = _results(body)
    blob = _all_blob(body)
    if "peer-dl" not in results:
        match = re.search(r"attachment_id=([A-Za-z0-9_-]+)", blob)
        if not match:
            raise ValueError(f"missing attachment_id in peer request: {blob[:400]}")
        return _tool(
            "peer-dl", "download_attachment", {"attachment_id": match.group(1)}
        )
    if "peer-read" not in results:
        dl = _json_result(results, "peer-dl")
        return _tool("peer-read", "read", {"file_path": dl["local_path"]})
    read_text = _text(results["peer-read"]["content"])
    token_match = re.search(r"(BRIEF_TOKEN_[A-Z0-9]+)", read_text)
    if not token_match:
        raise ValueError(f"missing brief token in read output: {read_text[:400]}")
    return _sse_text(f"PEER_ACK:{token_match.group(1)}")


def _handle_coord(body: dict) -> bytes:
    """Global coordinator forwards user attachment to peer DM, then returns peer result + copied attachment."""
    results = _results(body)
    blob = _all_blob(body)
    peer_match = re.search(r"FIXTURE_COORD_AGENT peer=([A-Za-z0-9_-]+)", blob)
    if not peer_match:
        raise ValueError("missing peer id in coord role")
    peer_id = peer_match.group(1)

    if "coord-check-1" not in results:
        return _tool("coord-check-1", "inbox", {"action": "check"})
    check1 = _json_result(results, "coord-check-1")
    user_target = check1["sources"][0]["target"]
    if "coord-read-1" not in results:
        return _tool("coord-read-1", "inbox", {"action": "read", "target": user_target})
    if "coord-forward" not in results:
        read1 = _json_result(results, "coord-read-1")
        att_url = _first_attachment_url(read1)
        return _tool(
            "coord-forward",
            "send_message",
            {
                "target": f"agent:{peer_id}",
                "text": "FORWARD_TO_PEER",
                "attachments": [{"url": att_url}],
            },
        )
    # Wait for a second wake (from peer's DM reply) before reading DM inbox.
    messages = body.get("messages") or []
    forward_idx = next(
        (
            i
            for i, msg in enumerate(messages)
            if isinstance(msg.get("content"), list)
            and any(
                b.get("type") == "tool_result"
                and b.get("tool_use_id") == "coord-forward"
                for b in msg["content"]
            )
        ),
        -1,
    )
    has_post_forward_wake = any(
        msg.get("role") == "user"
        and "New messages are waiting in your Inbox" in _text(msg.get("content", ""))
        for msg in messages[forward_idx + 1 :]
    )
    if not has_post_forward_wake:
        return _sse_text("NO_REPLY")

    if "coord-check-2" not in results:
        return _tool("coord-check-2", "inbox", {"action": "check"})
    check2 = _json_result(results, "coord-check-2")
    dm_sources = [
        s["target"] for s in check2.get("sources") or [] if s["target"] != user_target
    ]
    dm_target = dm_sources[0] if dm_sources else check2["sources"][0]["target"]
    if "coord-read-2" not in results:
        return _tool("coord-read-2", "inbox", {"action": "read", "target": dm_target})
    if "coord-history" not in results:
        return _tool("coord-history", "read_messages", {"target": dm_target})
    if "coord-reply" not in results:
        read2_text = _text(results["coord-read-2"]["content"])
        ack_match = re.search(r"PEER_ACK:(BRIEF_TOKEN_[A-Z0-9]+)", read2_text)
        if not ack_match:
            raise ValueError(
                f"missing PEER_ACK token in DM inbox read: {read2_text[:400]}"
            )
        history = _json_result(results, "coord-history")
        dm_att_url = _first_attachment_url(history)
        return _tool(
            "coord-reply",
            "send_message",
            {
                "target": user_target,
                "text": f"ROUNDTRIP_COMPLETE:{ack_match.group(1)}",
                "attachments": [{"url": dm_att_url}],
            },
        )
    return _sse_text("NO_REPLY")


class Handler(RecordingHandler):
    record_path = ""
    lock = threading.Lock()

    def do_POST(self) -> None:  # noqa: N802
        body = self.read_json()
        with self.lock:
            append_record(
                self.record_path,
                {
                    "request": body,
                    "session": self.headers.get("X-Agent-Session-Id"),
                    "root": self.headers.get("X-Session-Id"),
                },
            )
        try:
            if _is_guardian(body):
                response = _sse_text('{"outcome":"allow"}')
            elif not body.get("tools"):
                response = _sse_text("<block>no</block>")
            elif "FIXTURE_PEER_AGENT" in _all_blob(body):
                response = _handle_peer(body)
            elif "FIXTURE_COORD_AGENT" in _all_blob(body):
                response = _handle_coord(body)
            else:
                raise ValueError(
                    "unexpected request outside agent dm/attachment fixture"
                )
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
    with open(Handler.record_path, "w", encoding="utf-8"):
        pass
    http.server.ThreadingHTTPServer(
        ("127.0.0.1", int(sys.argv[1])), Handler
    ).serve_forever()
