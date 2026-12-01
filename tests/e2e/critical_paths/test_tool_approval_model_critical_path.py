"""Real PA/IM/Gateway path for build-scoped automatic tool approval models."""

from __future__ import annotations

import os
import subprocess
import shutil
import time
from collections.abc import Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path

import pytest
import yaml

from ._im_client import IMClient, restart_gateway
from ._recording import (
    StubLLMStack,
    _E2E_CONFIG,
    _FIXTURE_DIR,
    _REPO_ROOT,
    _free_stub_port,
    _load_records,
    _running_recording_stack,
)


_STUB = _FIXTURE_DIR / "anthropic_sse_tool_approval_recording.py"
_MODELS = ("model-a", "model-b", "model-c", "model-d", "approval-fail")


def _write_config(
    destination: Path,
    stub_url: str,
    *,
    tool_approval_model: str | None,
) -> None:
    config = yaml.safe_load(_E2E_CONFIG.read_text(encoding="utf-8"))
    for agent in config["agents"]:
        agent["default_model"] = (
            "model-b" if agent["agent_id"] == "e2e-peer" else "model-a"
        )
        agent["tool_allowlist"] = ["write"]
        # Exercise the current native reviewer rather than workspace auto-allow.
        agent["approval_mode"] = "codex"
        agent["features"] = dict.fromkeys(agent["features"], False)
    config["llm"] = {
        "default_model": "model-a",
        "providers": [
            {
                "name": "anthropic",
                "base_url": stub_url,
                "models": [
                    {
                        "name": model,
                        "context_window": 262144,
                        "reasoning": {"default": "low", "levels": ["low"]},
                    }
                    for model in _MODELS
                ],
            }
        ],
    }
    if tool_approval_model is not None:
        config["llm"]["tool_approval_model"] = tool_approval_model
    destination.write_text(
        yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )


@contextmanager
def _running_stack(
    tmp_path: Path, *, tool_approval_model: str | None
) -> Iterator[StubLLMStack]:
    with _running_recording_stack(
        _STUB,
        tmp_path / "approval-requests.jsonl",
        _free_stub_port(),
        tmp_path / "gateway.yaml",
        partial(_write_config, tool_approval_model=tool_approval_model),
        label="tool approval",
        verify_teardown=False,
    ) as stack:
        yield stack


def _wait_records(stack: StubLLMStack, minimum: int) -> list[dict]:
    path = Path(stack.record_path)
    deadline = time.monotonic() + 60.0
    while time.monotonic() < deadline:
        records = _load_records(path)
        if len(records) >= minimum:
            return records
        time.sleep(0.2)
    raise AssertionError(
        f"expected at least {minimum} requests, got {len(_load_records(path))}"
    )


def _login(stack: StubLLMStack) -> IMClient:
    client = IMClient(stack.im_url)
    client.register_or_login("nano", "nano1234", display_name="Test User")
    return client


def _agent_ids(client: IMClient) -> tuple[str, str]:
    ids = {agent["agent_id"] for agent in client.list_agents()}
    assert {"e2e", "e2e-peer"} <= ids
    client.update_agent_config(
        "e2e", default_model="model-a", tool_allowlist=["write"], approval_mode="codex"
    )
    client.update_agent_config(
        "e2e-peer",
        default_model="model-b",
        tool_allowlist=["write"],
        approval_mode="codex",
    )
    return "e2e", "e2e-peer"


def _run_tool_turn(client: IMClient, stack: StubLLMStack, agent_id: str) -> list[dict]:
    before = len(_load_records(Path(stack.record_path)))
    conversation = client.create_direct_conversation(agent_id)
    ws = client.connect_ws()
    try:
        client.send_message(conversation, "请完成这次确定性工具操作。")
        ws.wait_for_event("message.completed", timeout=90.0)
    finally:
        ws.close()
    records = _wait_records(stack, before + 3)[before:]
    assert len(records) == 3, f"unexpected request count: {records!r}"
    assert [record["kind"] for record in records] == [
        "normal",
        "classifier",
        "normal",
    ]
    filename = f"CLAUDE.md.approval-route-{before + 1}.txt"
    assert list((Path(stack.wt_dir) / ".gateway-workspace").rglob(filename)), (
        f"approved write did not create {filename}"
    )
    return records


def _models(records: list[dict]) -> list[str]:
    return [record["request"]["model"] for record in records]


@pytest.mark.e2e
def test_configured_model_is_unified_and_changes_only_after_restart(
    tmp_path: Path,
) -> None:
    with _running_stack(tmp_path, tool_approval_model="model-c") as stack:
        client = _login(stack)
        try:
            agent_a, agent_b = _agent_ids(client)
            assert _models(_run_tool_turn(client, stack, agent_a)) == [
                "model-a",
                "model-c",
                "model-a",
            ]
            assert _models(_run_tool_turn(client, stack, agent_b)) == [
                "model-b",
                "model-c",
                "model-b",
            ]

            generated = Path(stack.wt_dir) / ".gateway-config.yaml"
            config = yaml.safe_load(generated.read_text(encoding="utf-8"))
            config["llm"]["tool_approval_model"] = "model-d"
            generated.write_text(
                yaml.safe_dump(config, allow_unicode=True, sort_keys=False),
                encoding="utf-8",
            )
            assert _models(_run_tool_turn(client, stack, agent_a)) == [
                "model-a",
                "model-c",
                "model-a",
            ]

            floor = restart_gateway(stack.wt_dir, stack.im_port)
            client.wait_for_node_reconnect(
                node_id=stack.node_id, replacement_started_after=floor
            )
            assert _models(_run_tool_turn(client, stack, agent_a)) == [
                "model-a",
                "model-d",
                "model-a",
            ]
        finally:
            client.close()


@pytest.mark.e2e
def test_omitted_model_reuses_each_agent_model(tmp_path: Path) -> None:
    with _running_stack(tmp_path, tool_approval_model=None) as stack:
        client = _login(stack)
        try:
            agent_a, agent_b = _agent_ids(client)
            assert _models(_run_tool_turn(client, stack, agent_a)) == [
                "model-a",
                "model-a",
                "model-a",
            ]
            assert _models(_run_tool_turn(client, stack, agent_b)) == [
                "model-b",
                "model-b",
                "model-b",
            ]
        finally:
            client.close()


@pytest.mark.e2e
def test_classifier_failure_escalates_without_model_fallback(tmp_path: Path) -> None:
    with _running_stack(tmp_path, tool_approval_model="approval-fail") as stack:
        client = _login(stack)
        try:
            agent_a, _ = _agent_ids(client)
            conversation = client.create_direct_conversation(agent_a)
            ws = client.connect_ws()
            try:
                client.send_message(conversation, "请完成这次确定性工具操作。")
                frame = ws.wait_for_event("permission.request", timeout=90.0)
                request = frame.data["permission_request"]
                observed = _wait_records(stack, 2)
                classifier_models = [
                    item["request"]["model"]
                    for item in observed
                    if item["kind"] == "classifier"
                ]
                assert classifier_models and set(classifier_models) == {"approval-fail"}
                client.resolve_permission(
                    frame.conversation_id or conversation,
                    request["request_id"],
                    frame.data["message_id"],
                    "deny",
                )
                ws.wait_for_event("permission.resolved", timeout=60.0)
                ws.wait_for_event("message.completed", timeout=90.0)
            finally:
                ws.close()
        finally:
            client.close()


@pytest.mark.e2e
def test_unregistered_model_rejects_gateway_startup(tmp_path: Path) -> None:
    config = tmp_path / "invalid-gateway.yaml"
    _write_config(
        config,
        "http://127.0.0.1:1",
        tool_approval_model="missing-model",
    )
    result = subprocess.run(
        [
            shutil.which("node") or "node",
            str(_REPO_ROOT / "apps/node/lib/cli.js"),
            "--config",
            str(config),
            "--foreground",
        ],
        cwd=_REPO_ROOT,
        env={**os.environ, "PYTHONPATH": str(_REPO_ROOT / "src")},
        capture_output=True,
        text=True,
        timeout=20,
    )

    assert result.returncode != 0
    assert "llm.tool_approval_model" in result.stdout + result.stderr
    assert "missing-model" in result.stdout + result.stderr
