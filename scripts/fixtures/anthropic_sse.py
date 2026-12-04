"""Wire encoding shared by the deterministic single-block Anthropic test servers."""

from __future__ import annotations

import json


def _response(block, delta, stop_reason, start_usage, delta_usage) -> bytes:
    message = {"role": "assistant", "content": []}
    if start_usage is not None:
        message["usage"] = start_usage
    events = [
        ("message_start", {"message": message}),
        ("content_block_start", {"index": 0, "content_block": block}),
        ("content_block_delta", {"index": 0, "delta": delta}),
        ("content_block_stop", {"index": 0}),
        (
            "message_delta",
            {"delta": {"stop_reason": stop_reason}, "usage": delta_usage},
        ),
        ("message_stop", {}),
    ]
    frames = []
    for event, fields in events:
        data = json.dumps({"type": event, **fields})
        frames.append(f"event: {event}\r\ndata: {data}\r\n\r\n")
    return "".join(frames).encode()


def text_response(
    text: str, *, message_start_usage: dict | None, message_delta_usage: dict
) -> bytes:
    """Encode one assistant text block using the fixture's observed usage fields."""
    return _response(
        {"type": "text", "text": ""},
        {"type": "text_delta", "text": text},
        "end_turn",
        message_start_usage,
        message_delta_usage,
    )


def tool_response(
    call_id: str,
    name: str,
    arguments: dict,
    *,
    message_start_usage: dict,
    message_delta_usage: dict,
) -> bytes:
    """Encode one tool call with its arguments streamed as an input JSON delta."""
    return _response(
        {"type": "tool_use", "id": call_id, "name": name, "input": {}},
        {"type": "input_json_delta", "partial_json": json.dumps(arguments)},
        "tool_use",
        message_start_usage,
        message_delta_usage,
    )
