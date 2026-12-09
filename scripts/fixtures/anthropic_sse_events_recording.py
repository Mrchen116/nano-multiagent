#!/usr/bin/env python3
"""Deterministic provider for real bash jobs, stop, Schedule and heartbeat E2E."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import http.server
import json
import os
import re
import sys
import threading

from anthropic_sse_compaction_recording import _sse_text, _tool
from anthropic_sse_http import RecordingHandler, append_record


def _text(message: dict) -> str:
    content = message.get("content", [])
    if isinstance(content, str):
        return content
    return "\n".join(
        block.get("text", "") for block in content if block.get("type") == "text"
    )


def _results(body: dict) -> dict[str, dict]:
    return {
        block["tool_use_id"]: block
        for message in body.get("messages", [])
        if isinstance(message.get("content"), list)
        for block in message["content"]
        if block.get("type") == "tool_result"
    }


def _system_text(body: dict) -> str:
    return _text({"content": body.get("system", [])})


def _response(body: dict, scenario: str) -> bytes:
    if _system_text(body).startswith(
        "You are judging one planned coding-agent action."
    ) or any(tool["name"].startswith("guardian_") for tool in body.get("tools", [])):
        return _sse_text('{"outcome":"allow"}', input_tokens=100)
    if not body.get("tools"):
        return _sse_text("<block>no</block>", input_tokens=100)
    messages = body["messages"]
    user_texts = [
        _text(message)
        for message in messages
        if message["role"] == "user"
        and _text(message)
        and not _text(message).startswith(
            ("Current runtime context.", "<system-reminder>")
        )
    ]
    latest = user_texts[-1]
    results = _results(body)
    if "EVENTS-AFTER-STOP" in latest:
        return _sse_text("STOP-RECOVERED", input_tokens=100)
    if scenario in {"bash", "stop"}:
        if "event-delivery" in results:
            if results["event-delivery"].get("is_error"):
                raise ValueError(f"send_message failed: {results['event-delivery']}")
            return _sse_text("Job result delivered.", input_tokens=100)
        if "event-output" in results:
            result = results["event-output"]
            if result.get("is_error"):
                raise ValueError(f"job_output failed: {result}")
            return _tool(
                "event-delivery",
                "send_message",
                {
                    "target": "current",
                    "text": "JOB-FINISHED " + json.dumps(result["content"]),
                },
            )
        if "event-bash" not in results:
            command = next(
                re.search(r"EVENTS-COMMAND (\{[^\n]+\})", text)
                for text in user_texts
                if "EVENTS-COMMAND " in text
            )
            return _tool("event-bash", "bash", json.loads(command.group(1)))
        result = results["event-bash"]
        if result.get("is_error"):
            raise ValueError(f"bash failed: {result}")
        result_text = json.dumps(result["content"])
        job = re.search(r"background job ([a-zA-Z0-9_-]+)", result_text)
        if job and job.group(1) in latest and "completed" in latest:
            return _tool("event-output", "job_output", {"job_id": job.group(1)})
        return _sse_text("JOB-LAUNCHED", input_tokens=100)
    if scenario == "cron":
        if "EVENTS-SCHEDULE-FIRED" in latest and "EVENTS-REGISTER" not in latest:
            return _sse_text("SCHEDULE-DELIVERED", input_tokens=100)
        if "event-schedule" not in results:
            fire_at = (datetime.now(timezone.utc) + timedelta(seconds=2)).strftime(
                "%Y%m%dT%H%M%SZ"
            )
            return _tool(
                "event-schedule",
                "schedule_create",
                {
                    "title": "Deterministic one-shot",
                    "prompt": "EVENTS-SCHEDULE-FIRED",
                    "rrule": f"DTSTART:{fire_at}\nRRULE:FREQ=DAILY;COUNT=1",
                },
            )
        if results["event-schedule"].get("is_error"):
            raise ValueError(f"schedule_create failed: {results['event-schedule']}")
        return _sse_text("SCHEDULE-REGISTERED", input_tokens=100)
    if scenario == "heartbeat":
        text = "HEARTBEAT-DELIVERED" if "EVENTS-HEARTBEAT-FIRED" in latest else "READY"
        return _sse_text(text, input_tokens=100)
    raise ValueError(f"unknown scenario: {scenario}")


class Handler(RecordingHandler):
    lock = threading.Lock()
    record_path = os.environ["NANO_FIXTURE_RECORD_PATH"]
    scenario = os.environ["NANO_FIXTURE_SCENARIO"]

    def do_POST(self) -> None:  # noqa: N802
        body = self.read_json()
        with self.lock:
            append_record(self.record_path, body)
        try:
            response = _response(body, self.scenario)
        except (ValueError, KeyError, StopIteration) as error:
            self.send_error(422, str(error))
            return
        self.send_sse(response)


if __name__ == "__main__":
    open(Handler.record_path, "w").close()
    http.server.ThreadingHTTPServer(
        ("127.0.0.1", int(sys.argv[1])), Handler
    ).serve_forever()
