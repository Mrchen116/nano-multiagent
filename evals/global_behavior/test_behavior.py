"""Regression checks for scenario isolation, timing and result accounting."""

import json
import sqlite3
from unittest.mock import Mock

import play
import report
import run


def test_frozen_cases_and_isolation(tmp_path):
    assert [c["id"] for c in run.CASES] == list(range(1, 13))
    assert {c["id"] for c in run.CASES if c.get("follow")} == {6, 7, 8, 11}
    tasks = list(run.batch(",".join(f"dsh-native-{i}" for i in range(1, 13))))
    run.configure(
        run.HERE.parents[1], tmp_path, tasks, "http://127.0.0.1:19999", "dummy"
    )
    for aid, _, _, case in tasks:
        folder = tmp_path / "work" / aid
        assert sorted(p.name for p in folder.iterdir()) == sorted(case.get("files", []))
        assert all(case["check"] not in p.read_text("utf8") for p in folder.iterdir())


def test_follow_after_work_in_matching_thread(tmp_path):
    client = Mock()
    client.user_id = "me"
    client._request_json.return_value = {"id": "next"}
    case = run.CASES[7]
    info = {"chat": "dm"}
    rows = [
        dict(
            sender_type="agent",
            delivery_status="completed",
            thread_root_id="topic",
            content="我来整理",
        )
    ]
    events = [dict(type="tool/call", name="inbox", time=15)]
    play.follow(client, info, rows, events, tmp_path, "a", case)
    client._request_json.assert_not_called()
    events.append(dict(type="tool/call", name="delegate_worker", time=20))
    play.follow(client, info, rows, events, tmp_path, "a", case)
    payload = client._request_json.call_args.kwargs["json"]
    assert payload["thread_root_message_id"] == "topic"
    assert payload["content"] == case["follow"]
    assert info["trigger"] == 20


def test_receipts_and_model_mismatch(tmp_path, monkeypatch):
    (tmp_path / "data").mkdir()
    (tmp_path / "work" / "a").mkdir(parents=True)
    (tmp_path / "chats.json").write_text(
        json.dumps({"a": dict(case=2, chat="dm", mid="m")})
    )
    db = sqlite3.connect(tmp_path / "data/im_service.sqlite3")
    db.execute(
        "create table messages(id,conversation_id,created_at,sender_type,delivery_status,content,thread_root_id)"
    )
    for i, sender, status in [
        (0, "user", "completed"),
        (1, "system", "completed"),
        (2, "agent", "failed"),
        (4, "agent", "completed"),
    ]:
        db.execute(
            "insert into messages values(?,?,?,?,?,?,?)",
            (
                "m" if i == 0 else str(i),
                "dm",
                f"1970-01-01T00:00:0{i}Z",
                sender,
                status,
                "ok",
                None,
            ),
        )
    db.execute("create table message_interactive(message_id,search_text)")
    db.execute("insert into message_interactive values('4','card body')")
    db.commit()
    db.close()
    cfg = dict(model="gpt-6.2-sol", reasoningEffort="high")
    events = [
        dict(session="s", type="request/header", config=cfg),
        dict(session="s", type="tool/call", name="read", time=3000),
        dict(
            session="s",
            type="assistant/message",
            usage=dict(totalTokens=50, cacheReadTokens=30),
        ),
        dict(session="s", type="turn/end", usage=dict(totalTokens=50)),
        dict(
            session="nano-codex-review",
            type="request/header",
            config=dict(model="other"),
        ),
    ]
    monkeypatch.setattr(report, "traces", lambda root: {"a": events})
    result = next(report.report(tmp_path))
    assert result["first_seconds"] == 4 and result["before"] is False
    assert (result["tokens"], result["cached_tokens"]) == (50, 30)
    assert result["model_verified"]
    assert result["public"] == ["ok card body"]
    cfg["reasoningEffort"] = "low"
    assert not next(report.report(tmp_path))["model_verified"]


def test_worker_model_drift_and_approval_separation(tmp_path):
    sessions = tmp_path / "cli-home/sessions"
    sessions.mkdir(parents=True)
    for name, source, effort in [
        ("root", "vscode", "high"),
        ("worker", "vscode", "medium"),
        ("review", {"subagent": {"other": "guardian"}}, "low"),
    ]:
        events = [
            {
                "type": "session_meta",
                "payload": {
                    "source": source,
                    "id": name,
                    "cwd": str(tmp_path / "work" / "a"),
                },
            },
            {
                "type": "turn_context",
                "payload": {"model": "gpt-6.2-sol", "effort": effort},
            },
        ]
        for total in (100, 200):
            events.append(
                dict(
                    type="event_msg",
                    payload=dict(
                        type="token_count",
                        info=dict(total_token_usage=dict(total_tokens=total)),
                    ),
                )
            )
        (sessions / f"rollout-{name}.jsonl").write_text(
            "".join(json.dumps(e) + "\n" for e in events)
        )
    assert report.codex_turns(tmp_path)["a"] == {
        "root": {("gpt-6.2-sol", "high")},
        "worker": {("gpt-6.2-sol", "medium")},
    }

    totals = {}
    report.codex_turns(tmp_path, totals)
    assert sum(u["total_tokens"] for u in totals["a"].values()) == 400
