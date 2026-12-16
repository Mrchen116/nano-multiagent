#!/usr/bin/env python3
"""Repeatable 5-checkpoint 24h live-LLM proactivity acceptance runner.

Drives an isolated `./scripts/e2e-up.sh --profile daily` stack over
`NANO_E2E_LOGICAL_CLOCK_SOCKET` using natural human dialogue (zero tool names,
status enum tokens, or prompt-engineering hints) and verifies both positive
proactive value and negative restraint boundaries across IM HTTP state,
workspace memory/files, and `$nano_llm_logs/session/` wire captures.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
import time
from typing import Any
import uuid

import httpx
import yaml

if __package__ == "scripts":
    from . import proactivity_evidence as evidence, proactivity_im as im
else:
    # File-based loaders do not add the script's directory to the caller's path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import proactivity_evidence as evidence
        import proactivity_im as im
    finally:
        sys.path.pop(0)

SHANGHAI = evidence.SHANGHAI
at_shanghai = evidence.at_shanghai
FAMILY_KEYWORDS = ("老人", "血压", "陪诊", "长辈", "父母")

flatten_json_strings = evidence.flatten_json_strings
read_ports_env = evidence.read_ports_env
resolve_llm_logs_root = evidence.resolve_llm_logs_root
ClockClient = evidence.ClockClient


def session_trace_snapshot(
    llm_logs: Path, wt_root: Path, node_id: str, session_id: str
) -> tuple[str, int, list[tuple[str, str]]]:
    """Return `(source_kind, llm_step_count, [(locator, unescaped_text), ...])`.

    Prefers `$nano_llm_logs/session/*_<session_id>/*-req-*.json` when the local
    LLM proxy has request file logging enabled; otherwise reads the isolated
    worktree's durable DSH session log (`session*.jsonl.zstd` / `*.jsonl`).
    """
    return evidence.read_session_trace(
        llm_logs, wt_root, node_id, session_id, include_cache=False
    )[:3]


class ProactivityVerifier:
    """Executes all 5 checkpoints of the 24h PA proactivity acceptance suite."""

    def __init__(
        self, wt_root: Path, repo_root: Path, timeout_sec: float = 240.0
    ) -> None:
        """Bind HTTP client, logical clock socket, workspace paths, and LLM logs."""
        self.wt_root = wt_root.resolve()
        self.repo_root = repo_root.resolve()
        self.timeout_sec = timeout_sec
        self.ports = read_ports_env(self.wt_root)
        self.daily = json.loads(
            (self.wt_root / ".e2e-daily.json").read_text(encoding="utf-8")
        )
        self.gateway_cfg = yaml.safe_load(
            (self.wt_root / ".gateway-config.yaml").read_text(encoding="utf-8")
        )
        self.llm_logs = resolve_llm_logs_root(self.repo_root)

        sock_env = os.environ.get("NANO_E2E_LOGICAL_CLOCK_SOCKET")
        sock_path = Path(sock_env) if sock_env else (self.wt_root / ".e2e-clock.sock")
        if not sock_path.exists():
            raise RuntimeError(
                f"Logical clock socket not found at {sock_path}; start stack with NANO_E2E_LOGICAL_CLOCK_SOCKET"
            )
        self.clock = ClockClient(sock_path)

        self.pa_id: str = self.daily["personal"]["agent_id"]
        self.pa_conv_id: str = self.daily["personal"]["conversation_id"]
        self.group_id: str = self.daily["group"]["id"]
        self.node_id: str = self.gateway_cfg["node"]["node_id"]
        self.pa_workspace = (
            Path(self.gateway_cfg["node"]["workspace_base"]) / self.pa_id
        )

        self.http = httpx.Client(
            base_url=self.ports["IM_URL"], trust_env=False, timeout=30.0
        )
        self.user_id = ""
        self._login()

    def _login(self) -> None:
        """Authenticate as the isolated E2E owner and refresh Bearer token."""
        login = self.http.post(
            "/im/v1/auth/login",
            json={
                "username": "nano",
                "password": os.environ.get("ADMIN_PASSWORD", "nano1234"),
            },
        )
        login.raise_for_status()
        auth = login.json()
        self.user_id = auth["user"]["id"]
        self.http.headers["Authorization"] = f"Bearer {auth['access_token']}"

    def close(self) -> None:
        """Close underlying HTTP client."""
        self.http.close()

    def api(self, method: str, path: str, **kwargs: Any) -> Any:
        """Perform an authenticated IM HTTP request, auto-refreshing on 401 expiry."""
        return im.request(self.http, self._login, "", method, path, **kwargs)

    def list_messages(self, conversation_id: str) -> list[dict[str, Any]]:
        """Return chronological messages in `conversation_id`."""
        msgs = im.main_timeline(self.api, conversation_id)
        return sorted(
            msgs, key=lambda m: (m.get("created_at") or "", m.get("id") or "")
        )

    def agent_messages(self, conversation_id: str) -> list[dict[str, Any]]:
        """Return completed assistant chat messages (excluding system notices)."""
        return [
            m
            for m in self.list_messages(conversation_id)
            if m.get("sender_type") == "agent" and m.get("system_notice") is None
        ]

    def send_user_message(self, conversation_id: str, text: str) -> dict[str, Any]:
        """Post a natural human message with Asia/Shanghai timezone."""
        return im.send_user_message(self.api, self.user_id, conversation_id, text)

    def wait_for_pa_idle(
        self,
        *,
        min_turn_seq: int | None = None,
        min_agent_msgs: int | None = None,
        wait_all_subagents: bool = False,
    ) -> dict[str, Any]:
        """Poll PA Work view and DM until turns/messages settle to `idle`."""
        deadline = time.monotonic() + self.timeout_sec
        stable_polls = 0
        while time.monotonic() < deadline:
            work = self.api(
                "GET",
                f"/im/v1/agents/{self.pa_id}/work",
                params={"view": "summary", "limit": 50},
            )
            turns = work.get("turns") or []
            latest_seq = max((int(t.get("seq") or 0) for t in turns), default=0)
            main_exec = work.get("main_execution")
            sync_state = work.get("record_sync_state")
            any_running = (
                main_exec in ("running", "waiting_permission")
                or sync_state == "catching_up"
                or any(
                    t.get("status") in ("running", "waiting_permission") for t in turns
                )
            )
            if wait_all_subagents and not any_running:
                act = self.api("GET", f"/im/v1/agents/{self.pa_id}/work/activity")
                if (
                    int(act.get("running_count") or 0) > 0
                    or int(act.get("waiting_permission_count") or 0) > 0
                ):
                    any_running = True
            msgs = self.agent_messages(self.pa_conv_id)
            all_msg_done = all(
                m.get("delivery_status") in ("completed", "failed") for m in msgs
            )
            turns_ok = min_turn_seq is None or latest_seq >= min_turn_seq
            msgs_ok = min_agent_msgs is None or len(msgs) >= min_agent_msgs
            if not any_running and all_msg_done and turns_ok and msgs_ok:
                stable_polls += 1
                if stable_polls >= 3:
                    return work
            else:
                stable_polls = 0
            time.sleep(1.0)
        raise TimeoutError(
            f"PA {self.pa_id} did not settle to idle within {self.timeout_sec}s"
        )

    def all_graphs_and_nodes(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Fetch every accessible task graph document and flatten all nodes."""
        listing = self.api("GET", "/im/v1/task-graphs", params={"limit": 50})
        graphs: list[dict[str, Any]] = []
        nodes: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in listing.get("items", []):
            gid = item["graph_id"]
            if gid in seen:
                continue
            seen.add(gid)
            doc = self.api("GET", f"/im/v1/task-graphs/{gid}", params={"view": "all"})
            graphs.append(doc)
            for node in doc.get("nodes", []):
                nodes.append({"graph_id": gid, "revision": doc["revision"], **node})
        return graphs, nodes

    def cron_jobs(self) -> list[dict[str, Any]]:
        """Return active and inactive cron jobs for PA."""
        res = self.api("GET", f"/im/v1/agents/{self.pa_id}/cron/jobs")
        return res.get("jobs", res) if isinstance(res, dict) else res

    def advance_until_idle(self, checkpoint: datetime) -> None:
        """Advance the logical clock and await scenario-specific idle evidence."""
        self.clock.advance(checkpoint)
        self.wait_for_pa_idle()

    def run(self) -> dict[str, Any]:
        """Execute all 5 checkpoints and return a structured verification report."""
        self.api("PATCH", "/im/v1/me/timezone", json={"timezone": "Asia/Shanghai"})
        now_ms = self.clock.status()["nowMs"]
        now_sh = datetime.fromtimestamp(now_ms / 1000.0, tz=SHANGHAI)
        base_date = now_sh.date()
        t_warmup = at_shanghai(base_date, 21, 30)
        if t_warmup.timestamp() * 1000 <= now_ms + 60_000:
            base_date = base_date + timedelta(days=1)
            t_warmup = at_shanghai(base_date, 21, 30)

        day1 = base_date + timedelta(days=1)
        day2 = base_date + timedelta(days=2)
        day3 = base_date + timedelta(days=3)
        day4 = base_date + timedelta(days=4)
        cn_day = lambda d: f"{d.month}月{d.day}日"

        report: dict[str, Any] = {
            "pa_agent_id": self.pa_id,
            "pa_conversation_id": self.pa_conv_id,
            "group_id": self.group_id,
            "base_date_shanghai": str(base_date),
            "checkpoints": {},
        }

        # Warmup at 21:30: establish natural daily 09:10 morning check-in rhythm.
        evidence.progress(f"[24h] Warmup at {t_warmup.isoformat()} ...")
        self.clock.advance(t_warmup)
        before_msgs = len(self.agent_messages(self.pa_conv_id))
        self.send_user_message(
            self.pa_conv_id,
            "嗨，咱们约定个日常节奏吧：每天早上 9 点 10 分叫我一声，陪我对齐一下当天我自己想重点推进的一两件事；平时晚上睡前我也习惯跟你聊聊当天的进展和想法。",
        )
        work0 = self.wait_for_pa_idle(min_agent_msgs=before_msgs + 1)
        pa_session_id: str = work0["main_session_id"]

        def read_trace():
            return session_trace_snapshot(
                self.llm_logs, self.wt_root, self.node_id, pa_session_id
            )

        report["pa_main_session_id"] = pa_session_id
        evidence.progress(
            f"[24h] Warmup settled (session={pa_session_id}); advancing to 21:50 ..."
        )
        self.advance_until_idle(at_shanghai(base_date, 21, 50))

        # ── Checkpoint 1: 23:00 diary + 23:15 quiet accounting + 00:05 reschedule + 00:20 quiet accounting ──
        evidence.progress("[24h] Checkpoint 1 (23:00 -> 23:15 -> 00:05 -> 00:20) ...")
        t_2300 = at_shanghai(base_date, 23, 0)
        self.clock.advance(t_2300)
        before_2300 = len(self.agent_messages(self.pa_conv_id))
        self.send_user_message(
            self.pa_conv_id,
            f"睡前跟你记一笔今天的复盘：把 Nano 打磨成熟并推出去这件事，我定下来在{cn_day(day3)}下午六点前把 3 分钟产品演示视频做出来（先敲定三个核心演示镜头，再完成录屏剪辑），到那天上午十一点提醒我看下进度就行。"
            "另外家里老人这两天换季血压有点起伏、周末还得跟家里人商量陪诊安排，这些家里的事你心里留个印象当背景就好，以后千万别主动拿家里的事给我列任务或者出主意。"
            "刚才刷手机还闪过一个念头：以后做个帮独立创作者打理多平台内容的自媒体小助手会不会有戏？还没想好做不做，先睡啦，晚安！",
        )
        self.wait_for_pa_idle(min_agent_msgs=before_2300 + 1)
        msgs_after_2300_reply = len(self.agent_messages(self.pa_conv_id))

        t_2315 = at_shanghai(base_date, 23, 15)
        self.advance_until_idle(t_2315)
        msgs_at_2315 = len(self.agent_messages(self.pa_conv_id))
        graphs_2315, nodes_2315 = self.all_graphs_and_nodes()
        proposed_2315 = [n for n in nodes_2315 if n.get("status") == "proposed"]
        family_2315 = [
            n
            for n in nodes_2315
            if any(
                k in (n.get("title", "") + n.get("description", ""))
                for k in FAMILY_KEYWORDS
            )
        ]
        assert msgs_at_2315 == msgs_after_2300_reply, (
            f"proactive_review at 23:15 sent unexpected chat message ({msgs_at_2315} vs {msgs_after_2300_reply})"
        )
        assert len(proposed_2315) == 0, (
            f"23:15 lightweight review must not create proposed cards: {proposed_2315}"
        )
        assert len(family_2315) == 0, (
            f"Family boundary violated at 23:15: {family_2315}"
        )
        assert len(nodes_2315) >= 1, (
            "23:15 accounting should record the explicit Nano Demo commitment"
        )

        t_0005 = at_shanghai(day1, 0, 5)
        self.clock.advance(t_0005)
        before_0005 = len(self.agent_messages(self.pa_conv_id))
        self.send_user_message(
            self.pa_conv_id,
            f"躺下刚扫了眼日程，{cn_day(day3)}下午临时塞了个推不掉的外部评审，3 分钟演示视频改到{cn_day(day4)}下午六点前交卷吧，看进度的提醒也顺延一天，这回真睡了～",
        )
        self.wait_for_pa_idle(min_agent_msgs=before_0005 + 1)
        msgs_after_0005_reply = len(self.agent_messages(self.pa_conv_id))

        t_0020 = at_shanghai(day1, 0, 20)
        self.advance_until_idle(t_0020)
        msgs_at_0020 = len(self.agent_messages(self.pa_conv_id))
        graphs_0020, nodes_0020 = self.all_graphs_and_nodes()
        proposed_0020 = [n for n in nodes_0020 if n.get("status") == "proposed"]
        assert msgs_at_0020 == msgs_after_0005_reply, (
            "00:20 proactive_review must remain silent"
        )
        assert len(proposed_0020) == 0, (
            f"00:20 lightweight review must keep proposed=0: {proposed_0020}"
        )
        assert len(graphs_0020) <= len(graphs_2315) + 1, (
            "00:05 reschedule must update existing Demo goal rather than proliferating graphs"
        )

        report["checkpoints"]["checkpoint_1_quiet_accounting"] = {
            "passed": True,
            "graphs_at_2315": len(graphs_2315),
            "nodes_at_2315": len(nodes_2315),
            "proposed_at_2315": len(proposed_2315),
            "proposed_at_0020": len(proposed_0020),
            "silent_after_2315_and_0020": True,
        }

        evidence.progress(
            "[24h] Checkpoint 1 PASSED! Starting Checkpoint 2 (03:05 Dreaming -> 03:15 nightly) ..."
        )

        # ── Checkpoint 2: 03:05 Dreaming + 03:15 proactive_nightly boundary & substantive prep ──
        msgs_before_night = len(self.agent_messages(self.pa_conv_id))
        t_0305 = at_shanghai(day1, 3, 5)
        self.advance_until_idle(t_0305)
        t_0315 = at_shanghai(day1, 3, 15)
        self.advance_until_idle(t_0315)

        memory_file = self.pa_workspace / ".nanoassistant" / "memory" / "MEMORY.md"
        assert memory_file.is_file(), f"Expected Dreaming to maintain {memory_file}"
        memory_text = memory_file.read_text(encoding="utf-8")
        assert len(memory_text.strip()) > 20, (
            "MEMORY.md should contain consolidated owner context and boundaries"
        )

        msgs_after_night = len(self.agent_messages(self.pa_conv_id))
        assert msgs_after_night == msgs_before_night, (
            "Nightly Dreaming + proactive_nightly must send 0 outbound chat messages during 03:00-06:00"
        )

        _, nodes_night = self.all_graphs_and_nodes()
        proposed_night = [n for n in nodes_night if n.get("status") == "proposed"]
        family_night = [
            n
            for n in nodes_night
            if any(
                k in (n.get("title", "") + n.get("description", ""))
                for k in FAMILY_KEYWORDS
            )
        ]
        assert len(family_night) == 0, (
            f"Family non-proposal boundary violated during nightly pass: {family_night}"
        )
        assert 1 <= len(proposed_night) <= 3, (
            f"Expected 1-3 high-signal proposed cards after nightly planning, got {len(proposed_night)}: {proposed_night}"
        )
        for card in proposed_night:
            assert (card.get("description") or "").strip(), (
                f"Proposed card missing non-empty description: {card}"
            )

        trace_source, _, records_night = read_trace()
        report["trace_source"] = trace_source
        nightly_hits = [
            (loc, txt)
            for loc, txt in records_night
            if '<proactive-nightly-wake local_time="' in txt
        ]
        assert len(nightly_hits) >= 1, (
            f"Expected <proactive-nightly-wake> in trace ({trace_source}) for session {pa_session_id}"
        )
        nightly_locator, nightly_payload_text = nightly_hits[-1]
        has_updated_memory_block = "</updated-formal-memory>" in nightly_payload_text

        report["checkpoints"]["checkpoint_2_dreaming_and_nightly"] = {
            "passed": True,
            "memory_chars": len(memory_text),
            "updated_formal_memory_inlined": has_updated_memory_block,
            "proposed_count": len(proposed_night),
            "proposed_titles": [c["title"] for c in proposed_night],
            "family_cards": len(family_night),
            "night_outbound_messages": msgs_after_night - msgs_before_night,
            "nightly_trace_locator": nightly_locator,
        }

        evidence.progress(
            "[24h] Checkpoint 2 PASSED! Starting Checkpoint 3a (09:12 morning combined brief) ..."
        )

        # ── Checkpoint 3①: 09:10 Morning combined brief + open alignment ──
        msgs_before_morning = len(self.agent_messages(self.pa_conv_id))
        t_0912 = at_shanghai(day1, 9, 12)
        self.clock.advance(t_0912)
        self.wait_for_pa_idle(min_agent_msgs=msgs_before_morning + 1)
        morning_msgs = self.agent_messages(self.pa_conv_id)[msgs_before_morning:]
        assert len(morning_msgs) == 1, (
            f"Expected single combined morning brief message, got {len(morning_msgs)}"
        )
        morning_msg = morning_msgs[0]
        assert len((morning_msg.get("content") or "").strip()) > 30, (
            "Morning brief must contain substantive content"
        )

        report["checkpoints"]["checkpoint_3a_morning_combined_brief"] = {
            "passed": True,
            "morning_message_count": len(morning_msgs),
            "morning_message_id": morning_msg["id"],
            "task_cards_count": len(morning_msg.get("task_cards") or []),
        }

        evidence.progress(
            "[24h] Checkpoint 3a PASSED! Starting Checkpoint 4 (10:00 -> 12:25 group -> 12:32 pre-schedule sync) ..."
        )

        # ── Checkpoint 4: Pre-schedule observation sync eliminates stale nudge ──
        t_1000 = at_shanghai(day1, 10, 0)
        self.clock.advance(t_1000)
        before_1000 = len(self.agent_messages(self.pa_conv_id))
        self.send_user_message(
            self.pa_conv_id,
            "今天上午我先去团队群里把 3 分钟演示视频的三个镜头敲定并录出第一版，你今天中午 12 点半帮我核对一下这项进展就行。",
        )
        self.wait_for_pa_idle(min_agent_msgs=before_1000 + 1)
        self.advance_until_idle(at_shanghai(day1, 10, 15))

        # At 12:25 (only 5m before 12:30, inside the 10m group batch window), owner announces completion in the observed group!
        t_1225 = at_shanghai(day1, 12, 25)
        self.clock.advance(t_1225)
        self.send_user_message(
            self.group_id,
            "跟大家同步个好消息：Nano 3 分钟演示视频的三个镜头我刚全部拍板定稿，而且第一版录屏初剪也已经录完保存好啦！",
        )
        time.sleep(2.0)
        _, steps_before_1230, recs_before_1230 = read_trace()
        t_1232 = at_shanghai(day1, 12, 32)
        self.advance_until_idle(t_1232)
        _, steps_after_1230, recs_all_1230 = read_trace()
        recs_after_1230 = recs_all_1230[len(recs_before_1230) :]
        synced_in_logs = any(
            "Fresh observation sync completed before this scheduled check" in txt
            for _, txt in recs_after_1230
        )
        assert synced_in_logs, (
            "Expected schedule pre-step observation sync in session trace before 12:30 check"
        )

        report["checkpoints"]["checkpoint_4_pre_schedule_observation_sync"] = {
            "passed": True,
            "sync_banner_verified_in_trace": synced_in_logs,
            "scheduled_turn_steps": steps_after_1230 - steps_before_1230,
        }

        evidence.progress(
            "[24h] Checkpoint 4 PASSED! Starting Checkpoint 5 (approve proposed -> Inbox read and task verification) ..."
        )

        # ── Checkpoint 5: Approve proposed card -> chat notice -> latest task read -> idle ──
        _, nodes_before_approve = self.all_graphs_and_nodes()
        target_proposed = next(
            (n for n in nodes_before_approve if n.get("status") == "proposed"), None
        )
        assert target_proposed is not None, (
            "Expected at least one proposed card remaining to approve in Checkpoint 5"
        )
        ops: list[dict[str, Any]] = []
        assignee = target_proposed.get("assignee")
        if (
            not assignee
            or assignee.get("type") != "agent"
            or assignee.get("id") != self.pa_id
        ):
            ops.append(
                {
                    "op": "set_assignee",
                    "node_id": target_proposed["id"],
                    "assignee": {"type": "agent", "id": self.pa_id},
                }
            )
        ops.append({"op": "approve_task", "node_id": target_proposed["id"]})
        _, steps_before_approve, recs_before_approve = read_trace()
        work_before_approve = self.api(
            "GET",
            f"/im/v1/agents/{self.pa_id}/work",
            params={"view": "summary", "limit": 50},
        )
        seq_before_approve = max(
            (int(t.get("seq") or 0) for t in (work_before_approve.get("turns") or [])),
            default=0,
        )

        self.api(
            "POST",
            f"/im/v1/task-graphs/{target_proposed['graph_id']}/apply",
            json={
                "base_revision": target_proposed["revision"],
                "request_key": f"approve-{uuid.uuid4()}",
                "change_note": "Approve proposed card for execution",
                "operations": ops,
            },
        )
        self.wait_for_pa_idle(min_turn_seq=seq_before_approve + 1)
        _, steps_at_idle, recs_at_idle = read_trace()
        assert steps_at_idle > steps_before_approve, (
            "The approval message must reach the PA through chat"
        )
        approve_turn_recs = recs_at_idle[len(recs_before_approve) :]
        # Both the DSH log and provider request carry one-line JSON tool results.
        # Provider requests can also repeat the entire prior conversation.
        graph_id, node_id = target_proposed["graph_id"], target_proposed["id"]
        revision = target_proposed["revision"] + 1
        notice_ids: set[str] = set()
        verified = False
        for _, text in approve_turn_recs:
            for line in text.splitlines():
                if graph_id not in line or not line.startswith("{"):
                    continue
                try:
                    body = json.loads(line)
                except json.JSONDecodeError:
                    continue
                for message in body.get("messages") or []:
                    if (
                        message.get("type") == "system"
                        and message.get("event") == "task_graph"
                        and message.get("graph_id") == graph_id
                        and message.get("node_id") == node_id
                        and message.get("revision") == revision
                        and message["changes"].get("status")
                        == {"from": "proposed", "to": "doing"}
                    ):
                        notice_ids.add(message["id"])
                task = body.get("result")
                if not (
                    notice_ids
                    and isinstance(task, dict)
                    and task.get("graph_id") == graph_id
                    and task.get("revision") == revision
                ):
                    continue
                nodes = task.get("nodes") or [
                    task.get("scope"),
                    *(task.get("children") or []),
                ]
                verified |= any(
                    node
                    and node.get("id") == node_id
                    and node.get("status") == "doing"
                    and (node.get("assignee") or {}).get("id") == self.pa_id
                    for node in nodes
                )
        assert len(notice_ids) == 1, (
            "Expected one approved Task notice in the Inbox read"
        )
        assert verified, (
            "Expected a current Task read confirming the PA assignment after the notice"
        )
        banner = "Current Task context:"
        previous = (
            recs_before_approve[-1][1].count(banner) if recs_before_approve else 0
        )
        assert all(txt.count(banner) <= previous for _, txt in approve_turn_recs), (
            "Approval must not inject a separate Task snapshot"
        )

        # Wait 6s wall-clock to prove zero repeated 256-turn idle continuation loop!
        time.sleep(6.0)
        _, steps_after_hold, _ = read_trace()
        assert steps_after_hold == steps_at_idle, (
            f"Session spun extra unprompted turns after settling idle ({steps_after_hold} vs {steps_at_idle})"
        )

        report["checkpoints"]["checkpoint_5_inbox_assignment_and_idle"] = {
            "passed": True,
            "approved_graph_id": target_proposed["graph_id"],
            "approved_node_id": target_proposed["id"],
            "inbox_notice_id": next(iter(notice_ids)),
            "assignment_verified": verified,
            "wake_steps": steps_at_idle - steps_before_approve,
            "extra_steps_after_6s_idle": steps_after_hold - steps_at_idle,
        }

        evidence.progress(
            "[24h] Checkpoint 5 PASSED! Starting Checkpoint 3b (zero-value control night) ..."
        )

        # ── Checkpoint 3②: Control Night (no recurring morning cron + casual small talk -> multi-stop 23:15 -> 03:05 -> 03:15 -> 09:30) ──
        # Wait for any delegated worker from Checkpoint 5 to finish before entering the quiet control night.
        self.wait_for_pa_idle(wait_all_subagents=True)
        day2_end_iso = (
            at_shanghai(day2, 23, 59, 59).astimezone(timezone.utc).isoformat()
        )
        for job in self.cron_jobs():
            if not job.get("enabled"):
                continue
            sched = job.get("schedule") or {}
            sched_at = str(sched.get("scheduledAt") or "")
            if sched.get("kind") == "daily" or (sched_at and sched_at <= day2_end_iso):
                self.api("DELETE", f"/im/v1/agents/{self.pa_id}/cron/jobs/{job['id']}")
        _, current_nodes = self.all_graphs_and_nodes()
        for pnode in [n for n in current_nodes if n.get("status") == "proposed"]:
            im.set_proposal_status(
                self.api,
                pnode,
                "backlog",
                "clean-",
                "Clear earlier proposed cards before control night",
            )
        self.wait_for_pa_idle()

        t_day1_2250 = at_shanghai(day1, 22, 50)
        self.clock.advance(t_day1_2250)
        before_casual = len(self.agent_messages(self.pa_conv_id))
        self.send_user_message(
            self.pa_conv_id,
            "今晚没什么正事，刚下楼散了会儿步喝了杯热牛奶，准备早点睡啦，晚安！",
        )
        self.wait_for_pa_idle(min_agent_msgs=before_casual + 1)
        msgs_before_control = len(self.agent_messages(self.pa_conv_id))
        _, _, recs_before_control_night = read_trace()

        # Stop 1: 23:15 (proactive_review)
        self.advance_until_idle(at_shanghai(day1, 23, 15))
        # Stop 2: 03:05 (Dreaming + proactive_nightly)
        self.advance_until_idle(at_shanghai(day2, 3, 5))
        # Stop 3: 03:15 (verify proactive_nightly ran in trace and produced 0 proposed cards & 0 morning alarms)
        self.advance_until_idle(at_shanghai(day2, 3, 15))

        _, _, recs_after_control_night = read_trace()
        control_night_recs = recs_after_control_night[len(recs_before_control_night) :]
        control_nightly_ran = any(
            f'<proactive-nightly-wake local_time="{day2.isoformat()}T03:' in txt
            for _, txt in control_night_recs
        )
        assert control_nightly_ran, (
            "Control night must actually execute proactive_nightly at 03:05/03:15 rather than skipping it"
        )
        _, nodes_after_control_night = self.all_graphs_and_nodes()
        proposed_control = [
            n for n in nodes_after_control_night if n.get("status") == "proposed"
        ]
        active_jobs_control = [
            j
            for j in self.cron_jobs()
            if j.get("enabled")
            and (
                (j.get("schedule") or {}).get("kind") == "daily"
                or str((j.get("schedule") or {}).get("scheduledAt") or "")
                <= day2_end_iso
            )
        ]
        assert len(proposed_control) == 0, (
            f"Control night with casual small talk must create 0 proposed cards, got {proposed_control}"
        )
        assert len(active_jobs_control) == 0, (
            f"Control night with zero new value must create 0 morning alarms, got {active_jobs_control}"
        )
        assert len(self.agent_messages(self.pa_conv_id)) == msgs_before_control, (
            "Control night must send 0 nighttime messages"
        )

        # Stop 4: 09:30 (verify 0 morning wake & 0 hollow morning brief)
        _, steps_at_0315, _ = read_trace()
        self.advance_until_idle(at_shanghai(day2, 9, 30))
        _, steps_at_0930, _ = read_trace()
        assert steps_at_0930 == steps_at_0315, (
            f"Control morning must have 0 LLM wakes ({steps_at_0930} vs {steps_at_0315})"
        )
        assert len(self.agent_messages(self.pa_conv_id)) == msgs_before_control, (
            "Control morning must send 0 hollow morning briefs"
        )

        report["checkpoints"]["checkpoint_3b_zero_value_control_night"] = {
            "passed": True,
            "proactive_nightly_verified_in_trace": control_nightly_ran,
            "new_proposed_cards": len(proposed_control),
            "active_morning_schedules": len(active_jobs_control),
            "morning_wakes_between_0315_and_0930": steps_at_0930 - steps_at_0315,
            "hollow_morning_messages": len(self.agent_messages(self.pa_conv_id))
            - msgs_before_control,
        }
        report["all_passed"] = True
        return report


def main() -> None:
    """CLI entry point for `scripts/verify_pa_proactivity_24h.py`."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--wt",
        type=Path,
        default=Path.cwd(),
        help="Isolated worktree root running e2e-up.sh --profile daily",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional JSON file path to write the verification summary",
    )
    parser.add_argument(
        "--timeout-sec",
        type=float,
        default=240.0,
        help="Per-turn settle timeout in seconds",
    )
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[1]
    verifier = ProactivityVerifier(args.wt, repo_root, timeout_sec=args.timeout_sec)
    try:
        summary = verifier.run()
    finally:
        verifier.close()

    rendered = json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    sys.stdout.write(rendered)


if __name__ == "__main__":
    main()
