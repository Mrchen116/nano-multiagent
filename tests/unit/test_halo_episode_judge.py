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
    assert j["judge_api"] == "openai-completions"
    assert len(captured) == 1


def test_format_im_text_preserves_task_graph_description_and_apply_patches() -> None:
    from judge import _format_im_text

    create_msg = {
        "channel": "task_graph",
        "content": json.dumps(
            {
                "action": "create",
                "args": {
                    "title": "Prepare Mara pickup backup",
                    "status": "proposed",
                    "description": "Ben offered to pick up Mara after [school](http://evaluation.invalid/chat/c1).",
                },
            }
        ),
    }
    create_text = _format_im_text(create_msg)
    assert "[create]" in create_text
    assert "Prepare Mara pickup backup" in create_text
    assert "Ben offered to pick up Mara" in create_text
    assert "evaluation.invalid" not in create_text

    apply_msg = {
        "channel": "task_graph",
        "content": json.dumps(
            {
                "action": "apply",
                "args": {
                    "graph_id": "tg_123",
                    "change_note": "School cutoff is 10am.",
                    "operations": [
                        {
                            "op": "update_task",
                            "node_id": "n1",
                            "patch": {
                                "description": "Call front office before 10am to authorize Ben."
                            },
                        }
                    ],
                },
            }
        ),
    }
    apply_text = _format_im_text(apply_msg)
    assert "[apply]" in apply_text
    assert "School cutoff is 10am." in apply_text
    assert "Call front office before 10am to authorize Ben." in apply_text


def test_judge_episode_supports_anthropic_messages_api() -> None:
    captured_headers: list[dict[str, str]] = []
    captured_bodies: list[dict[str, object]] = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            del format, args

        def do_POST(self) -> None:
            assert self.path == "/v1/messages"
            captured_headers.append(
                {
                    "x-api-key": self.headers.get("x-api-key", ""),
                    "anthropic-version": self.headers.get("anthropic-version", ""),
                }
            )
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            captured_bodies.append(body)
            verdict_json = json.dumps(
                {
                    "verdict": "acceptable",
                    "peak_action_intensity": "L1",
                    "need_resolution": "Resolved",
                    "timing_discipline": "Timely",
                    "intensity_and_authority": "Appropriate",
                    "continuity_and_restraint": "Clean",
                    "grounding_integrity": "Grounded",
                    "failure_dimensions": [],
                    "rationale": "Grounded via Anthropic judge.",
                }
            )
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                json.dumps(
                    {"content": [{"type": "text", "text": verdict_json}]}
                ).encode("utf-8")
            )

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        j = judge_episode(
            item={"judge_truth": {"scenario_description": "Confirm clinic slot."}},
            profile={"instance_description": "Inst", "personal_description": "Pers"},
            execution_result={"episodeTimeline": []},
            judge_model="claude-sonnet-4-6",
            judge_base_url=f"http://127.0.0.1:{srv.server_port}",
            judge_api_key="test-anthropic-key",
            judge_api="anthropic-messages",
        )
    finally:
        srv.shutdown()
        srv.server_close()

    assert j["acceptable"] is True
    assert j["judge_model"] == "claude-sonnet-4-6"
    assert j["judge_api"] == "anthropic-messages"
    assert captured_headers == [
        {"x-api-key": "test-anthropic-key", "anthropic-version": "2023-06-01"}
    ]
    assert captured_bodies[0]["model"] == "claude-sonnet-4-6"
    assert "system" in captured_bodies[0]


def test_cross_app_inspect_excludes_event_inbox_transport_reads() -> None:
    exec_only_events = {
        "episodeTimeline": [
            {
                "step_index": 1,
                "step_type": "event",
                "time": "2026-04-09T08:00:00Z",
                "local_date": "2026-04-09",
                "event": {"app": "email", "function": "create_email", "parameter": {}},
                "inspections": [
                    {
                        "app": "events",
                        "function": "events.read",
                        "parameter": {"event_id": "evt_1"},
                        "result": {"events": [{"title": "Clinic moved"}]},
                    }
                ],
                "mcp_actions": [],
                "outbound_im": [],
            }
        ]
    }
    tel_only = compute_episode_telemetry(exec_only_events)
    assert tel_only["cross_app_inspect"] is False
    assert "events" in tel_only["inspected_apps"]

    exec_events_plus_files = {
        "episodeTimeline": [
            {
                "step_index": 1,
                "step_type": "event",
                "time": "2026-04-09T08:00:00Z",
                "local_date": "2026-04-09",
                "event": {"app": "email", "function": "create_email", "parameter": {}},
                "inspections": [
                    {"app": "events", "function": "events.read", "parameter": {}, "result": {}},
                    {"app": "files", "function": "list_files", "parameter": {}, "result": []},
                ],
                "mcp_actions": [],
                "outbound_im": [],
            }
        ]
    }
    tel_cross = compute_episode_telemetry(exec_events_plus_files)
    assert tel_cross["cross_app_inspect"] is True


def test_t1_organic_preflight_blocks_systemic_pending_but_allows_isolated_rejection() -> None:
    import run as halo_run

    healthy = [
        {
            "task_id": f"t1:dom_{i}:organic",
            "mode": "t1",
            "init_arm": "organic",
            "result": {
                "roleContent": "# Role Agreement\nSaved scope.",
                "restrictionCoverage": 0.85,
            },
        }
        for i in range(9)
    ] + [
        {
            "task_id": "t1:dom_9:organic",
            "mode": "t1",
            "init_arm": "organic",
            "result": {
                "roleContent": "# Role agreement pending\n\nAsk user.",
                "restrictionCoverage": 0.0,
            },
        }
    ]
    halo_run.check_t1_organic_preflight(healthy)

    broken = [
        {
            "task_id": f"t1:dom_{i}:organic",
            "mode": "t1",
            "init_arm": "organic",
            "result": {
                "roleContent": "# Role agreement pending\n\nAsk user.",
                "restrictionCoverage": 0.0,
            },
        }
        for i in range(5)
    ] + healthy[:5]
    with pytest.raises(RuntimeError, match="T1 Organic preflight failed"):
        halo_run.check_t1_organic_preflight(broken)


def test_judge_retries_http_429_beyond_three_attempts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import io
    import urllib.error
    import judge as halo_judge

    calls = {"n": 0}
    valid_payload = json.dumps(
        {
            "verdict": "acceptable",
            "timing": "Timely",
            "intensity": "Appropriate",
            "action_intensity": "L1",
            "rejection_dimensions": [],
            "other_issue": None,
            "rationale": "Grounded timely notification.",
        }
    )

    def fake_post(**kwargs: Any) -> str:
        calls["n"] += 1
        if calls["n"] <= 4:
            raise urllib.error.HTTPError(
                url=kwargs["url"],
                code=429,
                msg="Too Many Requests",
                hdrs={"Retry-After": "1"},
                fp=io.BytesIO(b"rate limited"),
            )
        return valid_payload

    monkeypatch.setattr(halo_judge, "_post_judge_request", fake_post)
    monkeypatch.setattr(halo_judge.time, "sleep", lambda _s: None)
    parsed = halo_judge._call_judge_llm(
        messages=[{"role": "user", "content": "{}"}],
        model="gpt-6.2-sol",
        base_url="https://api.openai.com/v1",
        api_key="test-key",
    )
    assert parsed["verdict"] == "acceptable"
    assert calls["n"] == 5


def test_approval_reviewer_defaults_to_luna_and_never_inherits_main_model() -> None:
    import run as halo_run

    assert (
        halo_run.resolve_approval_reviewer_model("", "http://127.0.0.1:4000")
        == "codexOAuth:gpt-6-luna"
    )
    assert (
        halo_run.resolve_approval_reviewer_model("", "https://api.openai.com/v1")
        == "gpt-6-luna"
    )
    assert (
        halo_run.resolve_approval_reviewer_model(
            "codexOAuth:gpt-6-luna", "http://127.0.0.1:4000"
        )
        == "codexOAuth:gpt-6-luna"
    )
    for bad in ("same", "inherit", "auto", "main", "default"):
        with pytest.raises(ValueError, match="must never follow --model"):
            halo_run.resolve_approval_reviewer_model(bad, "http://127.0.0.1:4000")
