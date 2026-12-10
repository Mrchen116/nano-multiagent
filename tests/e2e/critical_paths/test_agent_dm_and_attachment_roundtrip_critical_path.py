"""Deterministic attachment pass-through and Global <-> Single-Thread DM round-trip."""

from __future__ import annotations

import json
import secrets
from pathlib import Path

import pytest

from ._im_client import IMClient
from ._im_polling import poll_until
from ._recording import (
    StubLLMStack,
    _load_records,
    _message_blob,
    stub_im_user,
    stub_llm_stack,
)


@pytest.mark.parametrize(
    "stub_llm_stack",
    [{"script": "anthropic_sse_agent_dm_attachments_recording.py"}],
    indirect=True,
)
def test_agent_dm_and_attachment_roundtrip(
    stub_im_user: IMClient, stub_llm_stack: StubLLMStack
) -> None:
    """User upload -> Global forward -> Single-Thread download/read & stream reply -> Global return."""
    client = stub_im_user
    node = client.wait_for_online_node(timeout=40)
    suffix = secrets.token_hex(4)
    coord_id = f"coord-{suffix}"
    peer_id = f"peer-{suffix}"
    token = f"BRIEF_TOKEN_{suffix.upper()}"
    brief_bytes = f"Confidential brief payload: {token}\n".encode()

    client.create_agent(
        node,
        peer_id,
        display_name=f"Peer {suffix}",
        work_mode="single_thread",
        collaboration_scope="team",
        initial_role="FIXTURE_PEER_AGENT",
        tool_allowlist=["download_attachment", "read"],
        default_model=stub_llm_stack.llm_model,
    )
    client.create_agent(
        node,
        coord_id,
        display_name=f"Coord {suffix}",
        work_mode="global",
        collaboration_scope="team",
        initial_role=f"FIXTURE_COORD_AGENT peer={peer_id}",
        tool_allowlist=[
            "inbox",
            "conversations",
            "read_messages",
            "send_message",
            "download_attachment",
            "read",
        ],
        default_model=stub_llm_stack.llm_model,
    )

    user_chat = client.create_direct_conversation(coord_id, title=f"Brief {suffix}")
    uploaded = client.upload_file(
        user_chat, "brief.txt", brief_bytes, content_type="text/plain"
    )
    client.send_message(
        user_chat,
        "Please forward brief.txt to peer and return their answer with the attachment.",
        attachments=[
            {
                "url": uploaded["url"],
                "file_name": uploaded["file_name"],
                "content_type": uploaded["content_type"],
            }
        ],
    )

    # Wait for the full round-trip: coord -> peer (download + read + stream reply) -> coord -> user_chat
    messages = poll_until(
        lambda: client.list_messages(user_chat),
        lambda rows: any(
            (m.get("sender") or {}).get("id") == coord_id
            and f"ROUNDTRIP_COMPLETE:{token}" in m.get("content", "")
            for m in rows
        ),
        timeout=60,
        desc="coord completes bidirectional peer DM and returns attachment with verified token",
    )
    final_msg = next(
        m
        for m in messages
        if (m.get("sender") or {}).get("id") == coord_id
        and f"ROUNDTRIP_COMPLETE:{token}" in m.get("content", "")
    )
    returned_attachments = final_msg.get("attachments") or []
    assert len(returned_attachments) == 1, (
        f"expected 1 returned attachment, got {returned_attachments}"
    )
    returned_url = returned_attachments[0]["url"]
    assert f"/im/v1/conversations/{user_chat}/attachments/" in returned_url
    assert client.download_url_bytes(returned_url) == brief_bytes

    # Verify the peer agent actually received the forwarded DM + attachment on the wire
    records = _load_records(Path(stub_llm_stack.record_path))
    peer_requests = [
        r["request"]
        for r in records
        if isinstance(r.get("request"), dict)
        and "FIXTURE_PEER_AGENT" in _message_blob(r["request"])
    ]
    assert peer_requests, "peer agent never received provider request"
    assert any("FORWARD_TO_PEER" in _message_blob(req) for req in peer_requests)
    assert any(token in json.dumps(req) for req in peer_requests)
