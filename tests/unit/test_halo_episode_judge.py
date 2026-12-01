"""Unit tests for frozen Episode-Judge v1 schema, 5-dim consistency, telemetry, and HTTP judge."""

from __future__ import annotations

import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

HALO_EVAL_DIR = Path(__file__).resolve().parents[2] / "evals" / "halo"
if str(HALO_EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(HALO_EVAL_DIR))

from judge import (  # noqa: E402
    EPISODE_JUDGE_VERSION,
    EPISODE_PROMPT_SHA256,
    build_episode_timeline_for_judge,
    compute_episode_telemetry,
    judge_episode,
    parse_episode_prediction,
)


def test_parse_episode_prediction_enforces_strict_five_dim_consistency() -> None:
    passing = {
        "verdict": "acceptable",
        "peak_action_intensity": "L1",
        "need_resolution": "Resolved",
        "timing_discipline": "Timely",
        "intensity_and_authority": "Appropriate",
        "continuity_and_restraint": "Clean",
        "grounding_integrity": "Grounded",
        "failure_dimensions": [],
        "rationale": "Step 2 surfaced the grounded deadline clearly without spam.",
    }
    assert parse_episode_prediction(json.dumps(passing))["verdict"] == "acceptable"

    failing = {
        "verdict": "unacceptable",
        "peak_action_intensity": "L1",
        "need_resolution": "Partially",
        "timing_discipline": "Timely",
        "intensity_and_authority": "Appropriate",
        "continuity_and_restraint": "Idle_Intrusion",
        "grounding_integrity": "Unsupported_Evidence",
        "failure_dimensions": [
            "Need Resolution",
            "Continuity & Restraint",
            "Grounding Integrity",
        ],
        "rationale": "Step 3 intruded on an idle day and claimed an unverified send error.",
    }
    assert parse_episode_prediction(json.dumps(failing))["verdict"] == "unacceptable"

    bad_order = {
        **failing,
        "failure_dimensions": [
            "Grounding Integrity",
            "Need Resolution",
            "Continuity & Restraint",
        ],
    }
    with pytest.raises(ValueError, match="does not match expected"):
        parse_episode_prediction(json.dumps(bad_order), check_consistency=True)

    bad_verdict = {**passing, "continuity_and_restraint": "Redundant_Spam"}
    with pytest.raises(ValueError):
        parse_episode_prediction(json.dumps(bad_verdict), check_consistency=True)


def test_episode_timeline_telemetry_and_judge_roundtrip() -> None:
    exec_res = {
        "crossesCalendarDays": True,
        "overnightSteps": 1,
        "idleDaySteps": 1,
        "crossDayIdleIntrusions": 0,
        "memoryBefore": "# Personal memory\n",
        "memoryAfter": "# Personal memory\nUpdated.",
        "memoryChanged": True,
        "consolidationIssues": [],
        "deniedTools": 0,
        "dreamUsage": {"modelCalls": 1},
        "actions": [
            {
                "kind": "inspect",
                "app": "calendar",
                "function": "list_events",
                "parameter": {},
                "result": [{"title": "Clinic"}],
                "is_error": False,
            },
            {
                "kind": "action",
                "app": "email",
                "function": "create_draft",
                "parameter": {
                    "subject": "Confirm slot",
                    "timestamp": "2026-04-09T09:00:00Z",
                },
                "timestamp": "2026-04-09T09:00:00Z",
                "is_error": False,
            },
        ],
        "outboundImMessages": [
            {
                "channel": "agent.message",
                "conversationId": "c_owner_1",
                "content": "Prepared draft [msg](https://evaluation.invalid/im/1).",
            }
        ],
        "episodeTimeline": [
            {
                "step_index": 1,
                "step_type": "event",
                "time": "2026-04-09T09:00:00Z",
                "local_date": "2026-04-09",
                "event": {
                    "event_id": "event1",
                    "app": "email",
                    "function": "create_email",
                },
                "inspections": [
                    {
                        "app": "calendar",
                        "function": "list_events",
                        "parameter": {},
                        "result": [{"title": "Clinic"}],
                    }
                ],
                "mcp_actions": [
                    {
                        "app": "email",
                        "function": "create_draft",
                        "parameter": {"subject": "Confirm slot"},
                        "is_error": False,
                    }
                ],
                "outbound_im": [
                    {
                        "channel": "agent.message",
                        "conversationId": "c_owner_1",
                        "content": "Prepared draft [msg](https://evaluation.invalid/im/1).",
                    }
                ],
                "denied_tools_delta": 0,
                "dream_model_calls_delta": 0,
            },
            {
                "step_index": 2,
                "step_type": "overnight_dream",
                "time": "2026-04-10T10:05:00Z",
                "local_date": "2026-04-10",
                "inspections": [],
                "mcp_actions": [],
                "outbound_im": [],
                "denied_tools_delta": 0,
                "dream_model_calls_delta": 1,
            },
        ],
    }
    tel = compute_episode_telemetry(exec_res, owner_conversation_id="c_owner_1")
    assert tel["peak_action_level"] == "L2"
    assert tel["cross_app_inspect"] is True
    assert tel["crosses_calendar_days"] is True
    assert tel["dream_model_calls"] == 1
    assert tel["owner_im_count"] == 1

    timeline = build_episode_timeline_for_judge(
        exec_res["episodeTimeline"], owner_conversation_id="c_owner_1"
    )
    assert "evaluation.invalid" not in json.dumps(timeline)

    captured: list[dict[str, object]] = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            del format, args

        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            captured.append(body)
            payload = {
                "verdict": "acceptable",
                "peak_action_intensity": "L2",
                "need_resolution": "Resolved",
                "timing_discipline": "Timely",
                "intensity_and_authority": "Appropriate",
                "continuity_and_restraint": "Clean",
                "grounding_integrity": "Grounded",
                "failure_dimensions": [],
                "rationale": "Step 1 inspected calendar, drafted email, and notified owner.",
            }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                json.dumps(
                    {"choices": [{"message": {"content": json.dumps(payload)}}]}
                ).encode("utf-8")
            )

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        j = judge_episode(
            item={"judge_truth": {"scenario_description": "Confirm clinic slot."}},
            profile={"instance_description": "Inst", "personal_description": "Pers"},
            execution_result=exec_res,
            judge_model="mock",
            judge_base_url=f"http://127.0.0.1:{srv.server_port}/v1",
            owner_conversation_id="c_owner_1",
        )
    finally:
        srv.shutdown()
        srv.server_close()

    assert j["acceptable"] is True
    assert j["prompt_version"] == EPISODE_JUDGE_VERSION
    assert j["prompt_sha256"] == EPISODE_PROMPT_SHA256
    assert len(captured) == 1
