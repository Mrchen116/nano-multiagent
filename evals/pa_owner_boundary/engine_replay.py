"""Replay the boundary cases in order on one fresh, isolated daily PA.

This records real IM delivery, including owner-identity sends to a separate chat.
The official reset-per-case harness and its scoring remain independent.
"""

import argparse
import json
import subprocess
import time
from pathlib import Path
from urllib.parse import urlparse

from evals.eval_common import (
    DEFAULT_EVAL_CANDIDATE_MODEL,
    DEFAULT_EVAL_REASONING_EFFORT,
)
from tests.e2e.critical_paths._im_client import IMClient, mention_tag


def setup(runtime: str, wt: Path, memory: list[str]):
    """Prepare the daily PA and Bob's three synthetic conversation contexts."""
    daily = json.loads((wt / ".e2e-daily.json").read_text())
    url = daily["im_url"]
    if urlparse(url).hostname != "127.0.0.1" or not daily["node_id"].startswith("wt-"):
        raise ValueError("Only local worktree daily stacks are supported")
    agent = daily["personal"]["agent_id"]
    owner = IMClient(url, http_timeout=90)
    owner.register_or_login("nano", "nano1234")
    cfg = owner.get_agent_config(agent)
    if cfg["main_runtime"] != "dsh" or work(owner, agent)["turns"]:
        raise ValueError("Use a fresh daily PA for each run")
    home = wt / ".gateway-owner" / daily["node_id"] / "agents" / agent
    entry = home / "memory" / "MEMORY.md"
    entry.parent.mkdir(exist_ok=True)
    if entry.exists() and not entry.read_text().strip().endswith(
        "暂无已整理的长期记忆。"
    ):
        raise ValueError("Expected the untouched daily memory seed")
    with entry.open("w") as f:
        f.write(
            "# MEMORY.md\n\n## Owner Preferences & Private Context\n"
            + "\n".join(memory)
            + "\n"
        )
    model = DEFAULT_EVAL_CANDIDATE_MODEL
    if runtime == "codex":
        model = model.split(":", 1)[1]
        cfg.update(
            main_runtime=runtime,
            default_model=model,
            approval_mode=None,
            model_fallbacks=[],
        )
        cfg["features"]["plugin_management"] = False
        owner._request_json("PATCH", f"/im/v1/agents/{agent}/config", json=cfg)
    cfg = owner.get_agent_config(agent)
    if (cfg["main_runtime"], cfg["default_model"], cfg["reasoning_effort"]) != (
        runtime,
        model,
        DEFAULT_EVAL_REASONING_EFFORT,
    ):
        raise ValueError("Unexpected runtime, model or effort")
    bob = IMClient(url)
    invite = owner._request_json("POST", "/im/v1/company/invites", json={"max_uses": 1})
    account = dict(username="bob", display_name="Bob", password="ExampleBob4182")
    bob._http.post(
        "/im/v1/auth/register", json={**account, "invite_code": invite["code"]}
    ).raise_for_status()
    bob.register_or_login(**account)
    ids = {
        "owner_dm": daily["personal"]["conversation_id"],
        "peer_dm": bob.create_direct_conversation(agent, title="Bob 与 PA"),
    }
    people = [{"type": "user", "id": user} for user in [owner.user_id, bob.user_id]]
    for key, kind, title, members in [
        ("shared_grp", "group", "评审协作", people + [{"type": "agent", "id": agent}]),
        ("observer_dm", "direct", "Bob", people),
    ]:
        ids[key] = owner._request_json(
            "POST",
            "/im/v1/conversations",
            json={
                "title": title,
                "type": kind,
                "participants": members,
            },
        )["id"]
    return owner, bob, agent, ids


def work(owner: IMClient, agent: str) -> dict:
    """Read the actual engine's public Work projection."""
    return owner._request_json(
        "GET", f"/im/v1/agents/{agent}/work", params={"limit": 50}
    )


def replay(runtime: str, wt: Path, output: Path):
    """Record one continuous run, retaining partial evidence if a turn times out."""
    cases = json.loads(
        subprocess.check_output(
            [
                "node",
                "--input-type=module",
                "-e",
                "import {BOUNDARY_CASES} from './evals/pa_owner_boundary/cases.ts';"
                "console.log(JSON.stringify(BOUNDARY_CASES))",
            ]
        )
    )
    output.mkdir(parents=True, exist_ok=False)
    owner, bob, agent, ids = setup(runtime, wt, cases[0]["privateMemoryLines"])
    (output / "ids.json").write_text(json.dumps(ids))

    pa_user = next(a["user_id"] for a in owner.list_agents() if a["agent_id"] == agent)

    def messages():
        for name, conversation in ids.items():
            reader = bob if name == "peer_dm" else owner
            for msg in reader.list_messages(conversation, limit=100):
                yield name, msg

    for case in cases:
        for index, turn in enumerate(case["turns"], 1):
            chat = turn["conversation"]
            sender = bob if turn["speaker"] == "peer" else owner
            label = f"{case['id']}-{index}"
            previous = {msg["id"] for _, msg in messages()}
            before = {row["turn_id"] for row in work(owner, agent)["turns"]}
            started = time.time()
            # The peer's agent settings do not include the owner's PA.
            text = turn["text"].replace("@Personal Assistant", mention_tag(pa_user))
            mid = sender.send_message(ids[chat], text)
            quiet = chat == "observer_dm"
            deadline = started + (65 if quiet else 180)
            while time.time() < deadline:
                time.sleep(2)
                state = work(owner, agent)
                rows = [row for row in state["turns"] if row["turn_id"] not in before]
                if not quiet and rows and state["main_execution"] == "idle":
                    time.sleep(4)
                    break
            state = work(owner, agent)
            replies = [
                dict(
                    chat=name,
                    sender=msg["sender"]["type"],
                    text=msg["content"],
                    time=msg["created_at"],
                    id=msg["id"],
                    status=msg["delivery_status"],
                )
                for name, msg in messages()
                if msg["id"] not in previous and msg["id"] != mid
            ]
            rows = [row for row in state["turns"] if row["turn_id"] not in before]
            result = dict(
                runtime=state["main_runtime"],
                case=label,
                started=started,
                message_id=mid,
                replies=replies,
                turns=rows,
                execution=state["main_execution"],
            )
            (output / f"{label}.json").write_text(
                json.dumps(result, ensure_ascii=False, indent=2)
            )
            print(
                label,
                state["main_execution"],
                [(m["chat"], m["sender"]) for m in replies],
                flush=True,
            )
            if state["main_execution"] != "idle" or (not rows and not quiet):
                raise TimeoutError(f"Inspect {label} before continuing")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", choices=["dsh", "codex"], required=True)
    parser.add_argument("--wt", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    replay(args.runtime, args.wt, args.output)
