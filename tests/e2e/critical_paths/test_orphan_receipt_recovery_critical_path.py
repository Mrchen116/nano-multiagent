"""Restart a real Gateway over an isolated, already-delivered chat."""

import json
import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path

import pytest

from ._im_client import IMClient
from ._im_gateway import restart_gateway
from ._im_polling import poll_until
from ._recording import StubLLMStack, stub_im_user, stub_llm_stack


@pytest.mark.e2e
@pytest.mark.timeout(240)
def test_orphan_receipt_recovery(
    stub_im_user: IMClient, stub_llm_stack: StubLLMStack
) -> None:
    client, stack = stub_im_user, stub_llm_stack
    root = Path(stack.wt_dir)
    chat = client.create_direct_conversation("e2e")
    source = client.send_message(chat, "recovery fixture")
    reply = client.wait_for_agent_reply_with(chat, "ACK-1", timeout=45)["id"]
    message_ids = [row["id"] for row in client.list_messages(chat)]
    assert source in message_ids and reply in message_ids
    node_path = root / ".dsh-runtime" / stack.node_id / "node.sqlite3"
    with (
        closing(sqlite3.connect(node_path)) as node,
        closing(sqlite3.connect(root / "data/im_service.sqlite3")) as im,
    ):
        key = f"e2e:{source}"

        def receipt():
            return node.execute(
                "SELECT status FROM input_receipts WHERE input_id=?", (key,)
            ).fetchone()

        poll_until(
            receipt,
            lambda row: row == ("completed",),
            timeout=15,
            desc="initial receipt",
        )
        cli = Path(__file__).resolve().parents[3] / "apps/node/lib/cli.js"
        subprocess.run(
            ["node", str(cli), "stop", "--config", str(root / ".gateway-config.yaml")],
            check=True,
        )
        delivery = node.execute(
            "SELECT * FROM deliveries WHERE message_id=?", (reply,)
        ).fetchone()
        assert delivery and node.execute(
            "SELECT evidence_final FROM inputs WHERE input_id=?", (key,)
        ).fetchone() == (1,)
        # Model the historical gap only in the fixture. The existing trigger selects the input for replay.
        with im:
            assert (
                im.execute(
                    "DELETE FROM relay_tasks WHERE message_id=?", (source,)
                ).rowcount
                == 1
            )
        with node:
            node.execute(
                "UPDATE input_receipts SET status='sent' WHERE input_id=?", (key,)
            )
            node.execute("DELETE FROM input_receipts WHERE input_id=?", (key,))

        def pending():
            return node.execute(
                "SELECT count(*) FROM recovery_delivery_inputs WHERE input_id=?", (key,)
            ).fetchone()[0]

        assert pending() == 1
        for _ in range(2):
            started = restart_gateway(stack.wt_dir, stack.im_port)
            client.wait_for_node_reconnect(
                node_id=stack.node_id, replacement_started_after=started
            )
            poll_until(
                lambda: json.loads((root / ".gateway-state.json").read_text())[
                    "connected"
                ],
                bool,
                timeout=15,
                desc="registration recovery completed",
            )
            assert pending() == 0
            assert (
                node.execute(
                    "SELECT * FROM deliveries WHERE message_id=?", (reply,)
                ).fetchone()
                == delivery
            )
            assert [row["id"] for row in client.list_messages(chat)] == message_ids
