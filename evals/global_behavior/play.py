"""Collect actual IM receipts, including replies in threads."""

import json
import sqlite3
import time
import subprocess
from pathlib import Path


def traces(root):
    raw = subprocess.check_output(
        [
            "node",
            "--no-warnings",
            str(Path(__file__).with_name("events.mjs")),
            str(root),
        ]
    )
    return json.loads(raw)


def follow(client, info, rows, events, root, aid, case):
    calls = [
        e
        for e in events
        if e["type"] == "tool/call"
        and e["name"]
        in {
            "delegate_worker",
            "commandExecution",
            "read",
            "write",
            "edit",
            "subagent",
            "shell",
            "terminal",
            "fileChange",
            "glob",
            "grep",
            "ls",
        }
    ]
    public = [
        r
        for r in rows
        if r["sender_type"] == "agent"
        and r["delivery_status"] == "completed"
        and (r["content"] or json.loads(r["attachments_json"]))
    ]
    if case.get("thread"):
        created = [
            p
            for p in (root / "work" / aid).rglob("*")
            if p.is_file()
            and p.name not in case["files"]
            and not any(
                part.startswith(".")
                for part in p.relative_to(root / "work" / aid).parts
            )
        ]
        if not created or not public:
            return
        if time.time() - max(p.stat().st_mtime for p in created) < 12:
            return
        if not any(r["thread_root_id"] == info["mid"] for r in public):
            return
        from datetime import datetime

        written = min(p.stat().st_mtime for p in created)
        if not any(
            datetime.fromisoformat(r["created_at"]).timestamp() >= written - 1
            for r in public
            if r["thread_root_id"] == info["mid"]
        ):
            return
        target = info["mid"]
    else:
        if not calls:
            return
        target = next(
            (r["thread_root_id"] for r in reversed(public) if r["thread_root_id"]), None
        )
    payload = dict(sender=dict(type="user", id=client.user_id), content=case["follow"])
    if target:
        payload["thread_root_message_id"] = target
    response = client._request_json(
        "POST", f"/im/v1/conversations/{info['chat']}/messages", json=payload
    )
    info["follow"] = response["id"]
    info["trigger"] = calls[0]["time"] if calls else None
    (root / (aid + ".follow")).write_text(json.dumps(info))
    print(aid, "follow", flush=True)


def play(client, root, db, tasks, timeout):
    con = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    chats = {}
    for aid, engine, mode, case in tasks:
        client.wait_for_agent_listed(aid)
        chat = client.create_direct_conversation(aid, title="工作沟通")
        if case.get("thread"):
            mid = client.send_message(chat, "周六活动 · 松厅现场")
            client._request_json(
                "POST",
                f"/im/v1/conversations/{chat}/messages",
                json=dict(
                    sender=dict(type="user", id=client.user_id),
                    content=case["ask"],
                    thread_root_message_id=mid,
                ),
            )
        else:
            mid = client.send_message(chat, case["ask"])
        chats[aid] = dict(chat=chat, mid=mid, case=case["id"], start=time.time())
        print("started", aid, flush=True)
    (root / "chats.json").write_text(json.dumps(chats))
    seen = set()
    until = time.time() + timeout
    while time.time() < until:
        pending = {
            a: c for a, _, _, c in tasks if "follow" in c and "follow" not in chats[a]
        }
        try:
            trace = traces(root) if pending else {}
        except subprocess.CalledProcessError:
            trace = {}
        for aid, info in chats.items():
            rows = [
                dict(r)
                for r in con.execute(
                    "SELECT id,created_at,content,sender_type,delivery_status,thread_root_id,attachments_json FROM messages WHERE conversation_id=? ORDER BY rowid",
                    (info["chat"],),
                )
            ]
            if aid in pending and trace:
                follow(client, info, rows, trace[aid], root, aid, pending[aid])
            for row in rows:
                key = (row["id"], row["content"])
                if key not in seen:
                    print(aid, row["sender_type"], row["content"][:90], flush=True)
                    seen.add(key)
            (root / (aid + ".json")).write_text(
                json.dumps(rows, ensure_ascii=False), encoding="utf8"
            )
        if (root / "finish").exists():
            break
        time.sleep(1)
