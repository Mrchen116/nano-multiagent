"""Collect observable ordering and evidence for review, without grading on keywords."""

from datetime import datetime
import json
from pathlib import Path
import sqlite3
import sys

from play import traces

SUBSTANTIAL = {2, 3, 6, 7, 8, 10, 11, 12}
INTAKE = {
    "read_messages",
    "threads",
    "inbox",
    "thread_read",
    "send_message",
    "thread_reply",
}


def ms(row):
    return round(datetime.fromisoformat(row["created_at"]).timestamp() * 1000)


def codex_turns(root, totals=None):
    """Read actual CLI turn contexts, including workers and native subagents."""
    records = {}
    for file in (root / "cli-home" / "sessions").rglob("rollout-*.jsonl"):
        with file.open(encoding="utf8") as fh:
            line = fh.readline()
            if not line:
                continue
            meta = json.loads(line)["payload"]
            source = meta.get("source")
            if (
                isinstance(source, dict)
                and source.get("subagent", {}).get("other") == "guardian"
            ):
                continue
            cwd = Path(meta["cwd"])
            if not cwd.is_relative_to(root / "work"):
                continue
            aid = cwd.relative_to(root / "work").parts[0]
            for line in fh:
                if not line.endswith("\n"):
                    continue
                item = json.loads(line)
                if totals is not None and item.get("type") == "event_msg":
                    data = item["payload"]
                    if data.get("type") == "token_count" and data.get("info"):
                        # Codex reports cumulative counts. Keep the last per session.
                        count = data["info"].get("total_token_usage") or {}
                        if count:
                            totals.setdefault(aid, {})[meta["id"]] = count
                if item.get("type") == "turn_context":
                    data = item["payload"]
                    records.setdefault(aid, {}).setdefault(meta["id"], set()).add(
                        (data.get("model"), data.get("effort"))
                    )
    return records


def report(root):
    """Read the IM receipts and native ledger for a completed local batch."""
    chats = json.loads((root / "chats.json").read_text())
    records = traces(root)
    totals = {}
    cli = codex_turns(root, totals)
    db = sqlite3.connect(
        (root / "data/im_service.sqlite3").as_uri() + "?mode=ro", uri=True
    )
    db.row_factory = sqlite3.Row
    cards = dict(db.execute("select message_id,search_text from message_interactive"))
    for aid, info in chats.items():
        # Automatic action reviews are separate from the evaluated actors.
        events = [e for e in records[aid] if not e["session"].startswith("nano-codex-")]
        messages = list(
            db.execute(
                "SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid",
                (info["chat"],),
            )
        )
        sent = [
            r
            for r in messages
            if r["sender_type"] == "agent" and r["delivery_status"] == "completed"
        ]
        n = info["case"]
        start = ms(next(r for r in messages if r["id"] == info["mid"]))
        calls = [r for r in events if r["type"] == "tool/call"]
        work = next((r for r in calls if r["name"] not in INTAKE), None)
        configs = {
            (r["config"].get("model"), r["config"].get("reasoningEffort"))
            for r in events
            if "config" in r
        }
        cli_sessions = cli.get(aid, {})
        for actual in cli_sessions.values():
            configs.update(actual)
        if any(e["type"] == "session" for e in events) and not cli_sessions:
            configs.add(("missing native CLI trace", None))
        first = ms(sent[0]) if sent else None
        final = {}
        for event in events:
            if event["type"] in ("turn/start", "turn/end"):
                final[event["session"]] = event.get("reason", "active")
        # DSH reports per message. Do not count the CLI ledger's turn totals again.
        usage = [
            (e["usage"].get("totalTokens", 0), e["usage"].get("cacheReadTokens", 0))
            for e in events
            if e["type"] == "assistant/message" and e.get("usage")
        ] + [
            (u["total_tokens"], u.get("cached_input_tokens", 0))
            for u in totals.get(aid, {}).values()
        ]
        yield dict(
            id=aid,
            tokens=sum(u[0] for u in usage) if usage else None,
            cached_tokens=sum(u[1] for u in usage) if usage else None,
            case=n,
            configs=list(configs),
            native_cli_sessions=len(cli_sessions),
            last=final,
            model_verified=configs == {("gpt-6.2-sol", "high")},
            first_after_read=round((first - calls[0]["time"]) / 1000, 1)
            if first and calls and calls[0]["name"] in INTAKE
            else None,
            first_seconds=round((first - start) / 1000, 1) if first else None,
            before=bool(first and work and first < work["time"])
            if n in SUBSTANTIAL
            else None,
            follow=(root / (aid + ".follow")).exists(),
            public=[
                (r["content"] + " " + (cards.get(r["id"]) or "")).strip()
                or "<inspect attachment>"
                for r in sent
            ],
            message_ids=[r["id"] for r in sent],
            receipts=[(ms(r) - start, r["thread_root_id"]) for r in sent],
            files=[
                str(p.relative_to(root / "work" / aid))
                for p in (root / "work" / aid).rglob("*")
                if p.is_file()
            ],
            timeline=[(round((e["time"] - start) / 1000, 2), e["name"]) for e in calls],
        )
    db.close()


if __name__ == "__main__":
    for folder in sys.argv[1:]:
        path = Path(folder).resolve()
        data = list(report(path))
        for row in data:
            public = row["public"]
            print(
                path.name,
                row["id"][5:],
                row["first_seconds"],
                row["before"],
                len(public),
                len(row["last"]),
                (public[-1][:26] if public else "").replace("\n", " "),
            )
        (path / "review.json").write_text(
            json.dumps(data, ensure_ascii=False, indent=2), encoding="utf8"
        )
