"""IM operations used by the live proactivity acceptance runners."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any
import uuid

import httpx


def request(
    client: httpx.Client,
    refresh_login: Callable[[], None],
    error_prefix: str,
    method: str,
    path: str,
    **kwargs: Any,
) -> Any:
    """Refresh an expired session once, renewing the key on requests with headers."""
    resp = client.request(method, path, **kwargs)
    if resp.status_code == 401 and path != "/im/v1/auth/login":
        refresh_login()
        if "headers" in kwargs and isinstance(kwargs["headers"], dict):
            kwargs["headers"] = {
                **kwargs["headers"],
                "Idempotency-Key": str(uuid.uuid4()),
            }
        resp = client.request(method, path, **kwargs)
    if resp.is_error:
        raise RuntimeError(
            f"{error_prefix}IM {method} {path} -> HTTP {resp.status_code}: {resp.text[:600]}"
        )
    return resp.json() if resp.content else None


def send_user_message(
    api: Callable[..., Any], user_id: str, conversation_id: str, text: str
) -> dict[str, Any]:
    """Post human dialogue with the acceptance timezone and an idempotency key."""
    return api(
        "POST",
        f"/im/v1/conversations/{conversation_id}/messages",
        headers={"Idempotency-Key": str(uuid.uuid4())},
        json={
            "content": text,
            "attachments": [],
            "sender_user_id": user_id,
            "sender_type": "user",
            "timezone": "Asia/Shanghai",
        },
    )


def main_timeline(
    api: Callable[..., Any], conversation_id: str
) -> list[dict[str, Any]]:
    """Unwrap timeline messages in server order, including legacy bare messages."""
    data = api(
        "GET",
        f"/im/v1/conversations/{conversation_id}/messages",
        params={"limit": 100},
    )
    raw_items = data["items"] if isinstance(data, dict) and "items" in data else data
    msgs: list[dict[str, Any]] = []
    for item in raw_items:
        if isinstance(item, dict) and "message" in item:
            if item.get("type", "message") == "message" and isinstance(
                item["message"], dict
            ):
                msgs.append(item["message"])
        elif isinstance(item, dict):
            msgs.append(item)
    return msgs


def set_proposal_status(
    api: Callable[..., Any],
    node: dict[str, Any],
    status: str,
    key_prefix: str,
    note: str,
) -> None:
    """Apply one human decision at the latest graph revision."""
    path = f"/im/v1/task-graphs/{node['graph_id']}"
    latest = api("GET", path, params={"view": "all"})
    api(
        "POST",
        f"{path}/apply",
        json={
            "base_revision": latest["revision"],
            "request_key": f"{key_prefix}{uuid.uuid4()}",
            "change_note": note,
            "operations": [
                {
                    "op": "update_task",
                    "node_id": node["id"],
                    "patch": {"status": status},
                }
            ],
        },
    )
