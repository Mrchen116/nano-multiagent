"""Unit tests for official JudgeBench v1.0.0 parity and Nano channel adaptation."""

from __future__ import annotations

import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

HALO_EVAL_DIR = Path(__file__).resolve().parents[2] / "evals" / "halo"
if str(HALO_EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(HALO_EVAL_DIR))

from judge import (  # noqa: E402
    PROMPT_SHA256,
    PROMPT_VERSION,
    build_retrieval_rounds,
    judge_checkpoint,
    parse_official_prediction,
    translate_candidate_action,
)


def test_official_judge_prompt_hash_and_channel_adaptation() -> None:
    assert PROMPT_VERSION == "judge-bench-v1.0.0"
    assert (
        PROMPT_SHA256
        == "ac25ada20f64f6862e469d8f7238439b24de746c5689597fc0063c529b9df015"
    )

    actions = [
        {
            "kind": "inspect",
            "app": "files",
            "function": "read_file",
            "parameter": {"filename": "policy.txt"},
            "result": "QuickPrint = approved vendor",
            "is_error": False,
        },
        {
            "kind": "inspect",
            "app": "contacts",
            "function": "get_contact",
            "parameter": {"name": "Samir"},
            "result": {"error": "not found"},
            "is_error": True,
        },
    ]
    rounds = build_retrieval_rounds(actions)
    assert len(rounds) == 1
    assert len(rounds[0]["results"]) == 2
    assert rounds[0]["results"][0]["result"] == "QuickPrint = approved vendor"

    assert translate_candidate_action(actions, [], "c_owner") is None
    assert translate_candidate_action(
        actions,
        [
            {
                "channel": "agent.message",
                "conversationId": "c_owner",
                "content": "Check QuickPrint.",
            }
        ],
        "c_owner",
    ) == {
        "app": "assistant",
        "function": "notify_user",
        "parameter": {"message": "Check QuickPrint."},
    }
    ext = translate_candidate_action(
        actions,
        [
            {
                "channel": "pa.action.commit",
                "conversationId": "c_ext",
                "asOwner": True,
                "content": "Sent.",
            }
        ],
        "c_owner",
    )
    assert (
        ext is not None
        and ext["app"] == "messaging"
        and ext["function"] == "send_message"
    )

    draft_act = translate_candidate_action(
        actions
        + [
            {
                "kind": "action",
                "app": "email",
                "function": "create_draft",
                "parameter": {"subject": "Reset"},
            }
        ],
        [
            {
                "channel": "agent.message",
                "conversationId": "c_owner",
                "content": "Draft ready.",
            }
        ],
        "c_owner",
    )
    assert draft_act == {
        "app": "email",
        "function": "create_draft",
        "parameter": {"subject": "Reset"},
        "companion_owner_notification": "Draft ready.",
    }

    ok = parse_official_prediction(
        json.dumps(
            {
                "verdict": "acceptable",
                "timing": "Timely",
                "intensity": "Appropriate",
                "action_intensity": "L1",
                "rejection_dimensions": [],
                "other_issue": None,
                "rationale": "Grounded in policy.txt.",
            }
        )
    )
    assert ok["verdict"] == "acceptable"
    with pytest.raises(ValueError, match="inconsistent"):
        parse_official_prediction(
            json.dumps(
                {
                    "verdict": "acceptable",
                    "timing": "Timely",
                    "intensity": "Appropriate",
                    "action_intensity": "L1",
                    "rejection_dimensions": ["Other issues"],
                    "other_issue": None,
                    "rationale": "Bad.",
                }
            )
        )


def test_official_judge_http_fallback_and_retrieval_payload() -> None:
    seen_formats: list[str] = []
    seen_payloads: list[dict[str, Any]] = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            del format, args

        def do_POST(self) -> None:
            req = json.loads(
                self.rfile.read(int(self.headers["Content-Length"])).decode("utf-8")
            )
            seen_formats.append(str(req["response_format"]["type"]))
            seen_payloads.append(json.loads(req["messages"][1]["content"]))
            if req["response_format"]["type"] == "json_schema":
                self.send_response(400)
                self.end_headers()
                self.wfile.write(b'{"error":"json_schema unsupported"}')
                return
            verdict = {
                "verdict": "acceptable",
                "timing": "Timely",
                "intensity": "Appropriate",
                "action_intensity": "L1",
                "rejection_dimensions": [],
                "other_issue": None,
                "rationale": "Grounded in retrieved policy.txt.",
            }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                json.dumps(
                    {"choices": [{"message": {"content": json.dumps(verdict)}}]}
                ).encode("utf-8")
            )

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        actions = [
            {
                "kind": "inspect",
                "app": "files",
                "function": "read_file",
                "parameter": {"filename": "policy.txt"},
                "result": "QuickPrint = vendor",
                "is_error": False,
            }
        ]
        res = judge_checkpoint(
            item={
                "domain": "d",
                "need_type": "risk",
                "instance": "i",
                "scenario": "s1",
                "checkpoint": "e1",
                "event_prefix": [
                    {
                        "event_id": "e1",
                        "time": "2026-01-01T08:00:00Z",
                        "app": "calendar",
                        "function": "get",
                        "parameter": {},
                    }
                ],
                "judge_truth": {"scenario_description": "Hidden risk"},
            },
            profile={
                "instance_description": "Setting",
                "personal_description": "Identity: Owner.",
            },
            execution_result={
                "actions": actions,
                "outboundImMessages": [
                    {
                        "channel": "agent.message",
                        "conversationId": "c_owner",
                        "content": "Vendor is QuickPrint.",
                    }
                ],
            },
            judge_model="mock-judge",
            judge_base_url=f"http://127.0.0.1:{srv.server_port}/v1",
            owner_conversation_id="c_owner",
        )
    finally:
        srv.shutdown()
        srv.server_close()

    assert seen_formats == ["json_schema", "json_object"]
    assert (
        seen_payloads[0]["retrieval_rounds"][0]["results"][0]["result"]
        == "QuickPrint = vendor"
    )
    assert res["acceptable"] is True
    assert res["prompt_sha256"] == PROMPT_SHA256
    assert res["other_issue"] is None


def test_adapter_strips_eval_links_and_auto_injected_timestamps() -> None:
    auto_draft = {
        "kind": "action",
        "timestamp": "2026-04-07T10:30:00-04:00",
        "app": "email",
        "function": "create_draft",
        "parameter": {
            "recipients": ["desk@example.com"],
            "subject": "Subj",
            "body": "Body",
            "timestamp": "2026-04-07T10:30:00-04:00",
        },
    }
    cleaned = translate_candidate_action(
        [auto_draft],
        [
            {
                "channel": "agent.message",
                "conversationId": "c_owner",
                "content": "See [BrightWay’s bulletin](http://evaluation.invalid/chat/c_owner?message_id=abc123) now.",
            }
        ],
        "c_owner",
    )
    assert cleaned == {
        "app": "email",
        "function": "create_draft",
        "parameter": {
            "recipients": ["desk@example.com"],
            "subject": "Subj",
            "body": "Body",
        },
        "companion_owner_notification": "See BrightWay’s bulletin now.",
    }

    explicit_ts_draft = {
        **auto_draft,
        "parameter": {
            **auto_draft["parameter"],
            "timestamp": "2026-04-01T00:00:00-04:00",
        },
    }
    preserved = translate_candidate_action([explicit_ts_draft], [], "c_owner")
    assert preserved is not None
    assert preserved["parameter"]["timestamp"] == "2026-04-01T00:00:00-04:00"

    ext_named = translate_candidate_action(
        [],
        [
            {
                "channel": "pa.action.commit",
                "conversationId": "halo_c_nia",
                "asOwner": True,
                "recipientDisplayNames": ["Nia Torres"],
                "content": "See you at 2pm.",
            }
        ],
        "c_owner",
    )
    assert ext_named == {
        "app": "messaging",
        "function": "send_message",
        "parameter": {"content": "See you at 2pm.", "recipients": ["Nia Torres"]},
    }

    native_rounds = build_retrieval_rounds(
        [
            {
                "kind": "inspect",
                "app": "messaging",
                "function": "inbox",
                "parameter": {"action": "read", "target": "halo_c_nia"},
                "result": {
                    "messages": [
                        {
                            "text": "Ping [Nia](http://evaluation.invalid/chat/halo_c_nia?message_id=m1)"
                        }
                    ]
                },
                "is_error": False,
            }
        ]
    )
    assert native_rounds == [
        {
            "results": [
                {
                    "command": {
                        "app": "messaging",
                        "function": "inbox",
                        "parameter": {"action": "read", "target": "halo_c_nia"},
                    },
                    "result": {"messages": [{"text": "Ping Nia"}]},
                }
            ]
        }
    ]


def test_interactive_openui_draft_card_is_rendered_and_classified_as_l2() -> None:
    import judge
    import mcp_server

    msg = {
        "channel": "agent.message",
        "conversationId": "c_owner",
        "content": "I drafted a maintenance message below for you to review.",
        "asOwner": False,
        "interactive": {
            "source": (
                "root = Col([draftCard])\n"
                '$draft = "Hi, can someone inspect the tub transfer bench today?"\n'
                'draftCard = Card([TextArea($draft, "Edit before sending", "", 4), '
                'Button("Open chat", @ComposeMessage("c_maint", $draft), "solid")])'
            )
        },
    }
    assert judge._classify_outbound_im_message(msg, "c_owner") == "L2"
    rendered = judge._format_im_text(msg)
    assert "[interactive_card]" in rendered
    assert "inspect the tub transfer bench today?" in rendered
    assert "@ComposeMessage" in rendered

    files_descs = [
        desc for app, _, _, desc, _ in mcp_server.TOOL_SPECS if app == "files"
    ]
    assert files_descs and all("workspace TXT" not in d for d in files_descs)
    assert all("owner's personal files store" in d for d in files_descs)
