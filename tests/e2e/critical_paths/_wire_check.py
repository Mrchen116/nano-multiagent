"""CI protocol check invoked by tests/integration/critical-im-client.mjs."""

import json
import sys
from contextlib import closing

import httpx

from ._im_client import IMClient


def check(url: str) -> None:
    """Require the actual ticket, upgrade and resume frame to work together."""
    account = {
        "username": "wirecheck",
        "password": "wire-test-only",
        "display_name": "Wire",
    }
    with httpx.Client(trust_env=False) as http:
        http.post(f"{url}/im/v1/auth/setup", json=account).raise_for_status()
    with closing(IMClient(url)) as client:
        client.register_or_login(account["username"], account["password"])
        # A cursor beyond the fresh database forces a deterministic reply to resume.
        with closing(client.connect_ws(after_event_id=1000)) as stream:
            stream.wait_for_event("stream.ready", timeout=5)
            frame = json.loads(stream._ws.recv(timeout=5))
            assert frame == {
                "op": "resync_required",
                "reason": "cursor_ahead_of_event_store",
            }, frame


if __name__ == "__main__":
    check(sys.argv[1])
