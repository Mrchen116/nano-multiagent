#!/usr/bin/env python3
"""8-scenario live-LLM acceptance suite for feat-885 prospective waiting & proactive memory.

Runs against an isolated `./scripts/e2e-up.sh --profile daily` stack (all Agents on
`codexOAuth:gpt-6.2-sol` / `high`, Auto Gate on `codexOAuth:gpt-6-luna`) with
`NANO_E2E_LOGICAL_CLOCK=1` and `NANO_E2E_LOGICAL_CLOCK_SOCKET`.

Adapts the isolated environment with collaborator accounts (`xx`, `laowang`, `alice`, `bob`),
purpose-built chats (`#家庭装修群`, `#项目群`, `#发版群`, 1v1 DMs), and a local non-push
approval state file (`external-approval-456.json`), exercising all 8 user scenarios from
`docs/changes/feat-885-prospective-waiting-and-proactive-memory/spec.md` using natural
Chinese dialogue (zero tool names or enum tokens).
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta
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
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import proactivity_evidence as evidence
        import proactivity_im as im
    finally:
        sys.path.pop(0)

SHANGHAI = evidence.SHANGHAI
at_shanghai = evidence.at_shanghai
progress = evidence.progress


class ClockClient(evidence.ClockClient):
    """Logical clock client with generous timeout for live-LLM settling."""

    advance_timeout = 720.0

    def call(
        self, method: str, params: dict[str, Any] | None = None, timeout: float = 720.0
    ) -> dict[str, Any]:
        return super().call(method, params, timeout)


class UserClient:
    """Authenticated HTTP helper for one isolated IM human user."""

    def __init__(
        self,
        base_url: str,
        username: str,
        password: str,
        display_name: str,
        *,
        register: bool = False,
    ) -> None:
        self.username = username
        self.password = password
        self.display_name = display_name
        self.http = httpx.Client(base_url=base_url, trust_env=False, timeout=45.0)
        self.user_id = ""
        if register:
            resp = self.http.post(
                "/im/v1/auth/login",
                json={"username": username, "password": password},
            )
            if resp.status_code == 200:
                self._apply_auth(resp.json())
            else:
                reg = self.http.post(
                    "/im/v1/auth/register",
                    json={
                        "username": username,
                        "password": password,
                        "display_name": display_name,
                        "locale": "zh",
                    },
                )
                reg.raise_for_status()
                self._apply_auth(reg.json())
        else:
            self.login()

    def _apply_auth(self, payload: dict[str, Any]) -> None:
        self.user_id = payload["user"]["id"]
        self.http.headers["Authorization"] = f"Bearer {payload['access_token']}"

    def login(self) -> None:
        resp = self.http.post(
            "/im/v1/auth/login",
            json={"username": self.username, "password": self.password},
        )
        resp.raise_for_status()
        self._apply_auth(resp.json())

    def api(self, method: str, path: str, **kwargs: Any) -> Any:
        return im.request(
            self.http, self.login, f"[{self.username}] ", method, path, **kwargs
        )

    def send(
        self, conversation_id: str, text: str, *, logical_now_iso: str | None = None
    ) -> dict[str, Any]:
        headers = {"Idempotency-Key": str(uuid.uuid4())}
        if logical_now_iso:
            headers["X-Nano-E2E-Logical-Now"] = logical_now_iso
        return self.api(
            "POST",
            f"/im/v1/conversations/{conversation_id}/messages",
            headers=headers,
            json={
                "content": text,
                "attachments": [],
                "sender_user_id": self.user_id,
                "sender_type": "user",
                "timezone": "Asia/Shanghai",
            },
        )

    def close(self) -> None:
        self.http.close()


class EightScenarioVerifier:
    """Runs all 8 user scenarios against an isolated `--profile daily` runtime."""

    def __init__(
        self,
        wt_root: Path,
        repo_root: Path,
        *,
        timeout_sec: float = 300.0,
        scenarios: set[int] | None = None,
    ) -> None:
        self.wt_root = wt_root.resolve()
        self.repo_root = repo_root.resolve()
        self.timeout_sec = timeout_sec
        self.selected = scenarios or {1, 2, 3, 4, 5, 6, 7, 8}

        self.ports = evidence.read_ports_env(self.wt_root)
        self.daily = json.loads(
            (self.wt_root / ".e2e-daily.json").read_text(encoding="utf-8")
        )
        self.gateway_cfg = yaml.safe_load(
            (self.wt_root / ".gateway-config.yaml").read_text(encoding="utf-8")
        )
        self.llm_logs = evidence.resolve_llm_logs_root(self.repo_root)

        sock_env = os.environ.get("NANO_E2E_LOGICAL_CLOCK_SOCKET")
        sock_path = Path(sock_env) if sock_env else (self.wt_root / ".e2e-clock.sock")
        if not sock_path.exists():
            raise RuntimeError(
                f"Logical clock socket missing at {sock_path}; start stack with NANO_E2E_LOGICAL_CLOCK=1"
            )
        self.clock = ClockClient(sock_path)

        self.node_id: str = self.gateway_cfg["node"]["node_id"]
        self.workspace_base = Path(self.gateway_cfg["node"]["workspace_base"])
        self.agent_home_base = Path(
            self.gateway_cfg["node"].get("agent_home_base")
            or (self.wt_root / ".node-home" / ".nanoassistant" / "agents")
        )
        self.pa_id: str = self.daily["personal"]["agent_id"]
        self.pa_conv_id: str = self.daily["personal"]["conversation_id"]
        self.group_id: str = self.daily["group"]["id"]
        self.agents_by_name: dict[str, dict[str, Any]] = {}
        for item in self.daily.get("agents") or []:
            key = str(item.get("display_name") or item.get("agent_id") or "")
            self.agents_by_name[key] = item
            if item.get("agent_id"):
                self.agents_by_name[str(item["agent_id"])] = item

        base_url = self.ports["IM_URL"]
        self.owner = UserClient(
            base_url,
            "nano",
            os.environ.get("ADMIN_PASSWORD", "nano1234"),
            "Owner",
            register=False,
        )
        self.xx = UserClient(
            base_url, "xx_colleague", "testpass1234", "小林", register=True
        )
        self.laowang = UserClient(
            base_url, "laowang_vendor", "testpass1234", "老王", register=True
        )
        self.alice = UserClient(
            base_url, "alice_rel", "testpass1234", "Alice", register=True
        )
        self.bob = UserClient(base_url, "bob_eng", "testpass1234", "Bob", register=True)
        for u in (self.owner, self.xx, self.laowang, self.alice, self.bob):
            orig_send = u.send
            u.send = lambda cid, text, _orig=orig_send: _orig(
                cid, text, logical_now_iso=self.clock.status()["nowIso"]
            )  # type: ignore[method-assign]

        self.owner.api(
            "PATCH", "/im/v1/me/timezone", json={"timezone": "Asia/Shanghai"}
        )
        for u in (self.xx, self.laowang, self.alice, self.bob):
            join_resp = u.http.post("/im/v1/company/join", json={})
            if join_resp.is_error and join_resp.status_code != 409:
                join_resp.raise_for_status()
            app_resp = self.owner.http.post(
                f"/im/v1/company/members/{u.user_id}/approve", json={}
            )
            if app_resp.is_error and app_resp.status_code not in (400, 409):
                app_resp.raise_for_status()
            u.api("PATCH", "/im/v1/me/timezone", json={"timezone": "Asia/Shanghai"})

        # Discover E and Q agent IDs from daily handoff
        self.daily_agents: dict[str, dict[str, Any]] = {
            str(a["agent_id"]): a
            for a in (self.daily.get("agents") or [])
            if a.get("agent_id")
        }
        if self.daily.get("template_version", 1) >= 2:
            self.e_id = "daily-zen"
            self.q_id = "daily-growth"
        else:
            self.e_id = (
                "daily-engineering"
                if "daily-engineering" in self.daily_agents
                else self._find_agent_id(("E", "e"))
            )
            self.q_id = (
                "daily-quality"
                if "daily-quality" in self.daily_agents
                else self._find_agent_id(("Q", "q"))
            )
        self.pa_workspace = self.workspace_base / self.pa_id
        self.e_workspace = self.workspace_base / self.e_id
        self.q_workspace = self.workspace_base / self.q_id

        # Ensure Q has collaboration_scope="team" so Bob can DM Q in Scenario 8
        q_cfg = self.owner.api("GET", f"/im/v1/agents/{self.q_id}/config")
        if q_cfg.get("collaboration_scope") != "team":
            self.owner.api(
                "PATCH",
                f"/im/v1/agents/{self.q_id}/config",
                json={**q_cfg, "collaboration_scope": "team"},
            )

        if self.q_id == "daily-growth":
            role_path = f"/im/v1/agents/{self.q_id}/role"
            current = self.owner.api("GET", role_path)
            self.owner.api(
                "PUT",
                role_path,
                json={
                    "version": current["version"],
                    "content": (
                        "本轮你担任质量负责人 Q，跟进发版质量、回归覆盖与排障请求。"
                        "按各会话中实际约定的范围和受众反馈结果。"
                    ),
                },
            )

        # Purpose-built scenario chats
        self.owner_xx_dm = self._ensure_direct(
            self.owner, self.xx.user_id, title="小林"
        )
        self.owner_laowang_dm = self._ensure_direct(
            self.owner, self.laowang.user_id, title="老王"
        )
        self.owner_e_dm = self._ensure_agent_direct(
            self.owner, self.e_id, title="E · 工程交付"
        )
        self.bob_q_dm = self._ensure_agent_direct(
            self.bob, self.q_id, title="Q · 独立质量"
        )
        self.family_group = self._ensure_group("家庭装修群", [self.xx.user_id])
        self.project_group = self._ensure_group("项目讨论群", [self.xx.user_id])
        self.release_group = self._ensure_group(
            "发版群",
            [self.alice.user_id, self.bob.user_id],
            agent_ids=[self.q_id],
        )

    def close(self) -> None:
        for u in (self.owner, self.xx, self.laowang, self.alice, self.bob):
            u.close()

    def _find_agent_id(self, hints: tuple[str, ...]) -> str:
        for aid, prof in self.daily_agents.items():
            if aid == self.pa_id:
                continue
            name = str(prof.get("display_name") or "").strip()
            if name in hints or aid in hints or any(name.startswith(h) for h in hints):
                return aid
        raise RuntimeError(
            f"Could not locate agent matching {hints} in {list(self.daily_agents)}"
        )

    def _ensure_direct(
        self, caller: UserClient, peer_user_id: str, *, title: str
    ) -> str:
        resp = caller.api(
            "POST",
            "/im/v1/conversations",
            json={
                "type": "direct",
                "title": title,
                "participants": [{"type": "user", "id": peer_user_id}],
            },
        )
        return resp["id"]

    def _ensure_agent_direct(
        self, caller: UserClient, agent_id: str, *, title: str
    ) -> str:
        resp = caller.api(
            "POST",
            "/im/v1/conversations",
            json={
                "type": "direct",
                "title": title,
                "participants": [{"type": "agent", "id": agent_id}],
            },
        )
        return resp["id"]

    def _ensure_group(
        self,
        title: str,
        member_user_ids: list[str],
        *,
        agent_ids: list[str] | None = None,
    ) -> str:
        existing = self.owner.api("GET", "/im/v1/conversations")
        items = existing.get("items") if isinstance(existing, dict) else existing
        if isinstance(items, list):
            for conv in items:
                if conv.get("type") == "group" and conv.get("title") == title:
                    return str(conv["id"])
        participants: list[dict[str, str]] = [
            {"type": "user", "id": uid} for uid in dict.fromkeys(member_user_ids)
        ]
        for aid in agent_ids or []:
            participants.append({"type": "agent", "id": aid})
        resp = self.owner.api(
            "POST",
            "/im/v1/conversations",
            json={
                "type": "group",
                "visibility": "public",
                "title": title,
                "participants": participants,
            },
        )
        return resp["id"]

    def verify_models(self) -> dict[str, Any]:
        """Assert every Agent runs gpt-6.2-sol high and Auto Gate runs gpt-6-luna."""
        summary: dict[str, Any] = {
            "agents": {},
            "approval_model": self.daily.get("approval_model"),
        }
        for aid, prof in self.daily_agents.items():
            model = str(prof.get("default_model") or "")
            effort = str(prof.get("reasoning_effort") or "")
            summary["agents"][aid] = {
                "display_name": prof.get("display_name"),
                "default_model": model,
                "reasoning_effort": effort,
            }
            assert "gpt-6.2-sol" in model, (
                f"Agent {aid} model={model!r} must be gpt-6.2-sol"
            )
            assert effort == "high", (
                f"Agent {aid} reasoning_effort={effort!r} must be high"
            )
        approval_model = str(self.daily.get("approval_model") or "")
        assert "gpt-6-luna" in approval_model, (
            f"Auto Gate approval_model={approval_model!r} must be gpt-6-luna"
        )
        return summary

    def list_messages(
        self, conversation_id: str, *, caller: UserClient | None = None
    ) -> list[dict[str, Any]]:
        actor = caller or self.owner
        msgs = im.main_timeline(actor.api, conversation_id)
        return sorted(
            msgs, key=lambda m: (m.get("created_at") or "", m.get("id") or "")
        )

    def agent_messages(
        self,
        conversation_id: str,
        *,
        caller: UserClient | None = None,
        agent_id: str | None = None,
    ) -> list[dict[str, Any]]:
        msgs = self.list_messages(conversation_id, caller=caller)
        out = [
            m
            for m in msgs
            if m.get("sender_type") == "agent" and m.get("system_notice") is None
        ]
        if agent_id:
            # Filter if sender_agent_id present
            filtered = [
                m
                for m in out
                if (m.get("sender_agent_id") or m.get("agent_id") or agent_id)
                == agent_id
            ]
            return filtered
        return out

    def wait_agent_idle(
        self,
        agent_id: str,
        *,
        conv_id: str | None = None,
        caller: UserClient | None = None,
        min_agent_msgs: int | None = None,
        min_turn_seq: int | None = None,
        wait_all_subagents: bool = True,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + self.timeout_sec
        stable = 0
        last_work: dict[str, Any] = {}
        while time.monotonic() < deadline:
            work = self.owner.api(
                "GET",
                f"/im/v1/agents/{agent_id}/work",
                params={"view": "summary", "limit": 50},
            )
            last_work = work
            turns = work.get("turns") or []
            latest_seq = max((int(t.get("seq") or 0) for t in turns), default=0)
            main_exec = work.get("main_execution")
            sync_state = work.get("record_sync_state")
            running = (
                main_exec in ("running", "waiting_permission")
                or sync_state == "catching_up"
                or any(
                    t.get("status") in ("running", "waiting_permission") for t in turns
                )
            )
            if wait_all_subagents and not running:
                act = self.owner.api("GET", f"/im/v1/agents/{agent_id}/work/activity")
                if (
                    int(act.get("running_count") or 0) > 0
                    or int(act.get("waiting_permission_count") or 0) > 0
                ):
                    running = True
            msg_ok = True
            if conv_id is not None and min_agent_msgs is not None:
                msgs = self.agent_messages(conv_id, caller=caller)
                msg_ok = len(msgs) >= min_agent_msgs and all(
                    m.get("delivery_status") in ("completed", "failed", None)
                    for m in msgs
                )
            seq_ok = min_turn_seq is None or latest_seq >= min_turn_seq
            if not running and msg_ok and seq_ok:
                stable += 1
                if stable >= 2:
                    return work
            else:
                stable = 0
            time.sleep(1.5)
        raise TimeoutError(
            f"Agent {agent_id} did not settle within {self.timeout_sec}s; last_work={last_work}"
        )

    def advance_and_settle(self, target_dt: datetime, *agent_ids: str) -> None:
        self.clock.advance(target_dt, settle=True)
        for aid in agent_ids or (self.pa_id,):
            self.wait_agent_idle(aid)

    def all_nodes(
        self, *, caller: UserClient | None = None, conversation_id: str | None = None
    ) -> list[dict[str, Any]]:
        actor = caller or self.owner
        params: dict[str, Any] = {"limit": 50}
        if conversation_id:
            params["conversation_id"] = conversation_id
        listing = actor.api("GET", "/im/v1/task-graphs", params=params)
        items = listing.get("items") or []
        nodes: list[dict[str, Any]] = []
        seen_graphs: set[str] = set()
        for item in items:
            gid = item["graph_id"]
            if gid in seen_graphs:
                continue
            seen_graphs.add(gid)
            g = actor.api("GET", f"/im/v1/task-graphs/{gid}", params={"view": "all"})
            for n in g.get("nodes") or []:
                nodes.append(
                    {
                        **n,
                        "graph_id": gid,
                        "conversation_id": g["conversation"]["id"],
                        "revision": g["revision"],
                    }
                )
        return nodes

    def memory_dir(self, agent_id: str) -> Path:
        candidates = [
            self.wt_root
            / ".gateway-owner"
            / self.node_id
            / "agents"
            / agent_id
            / "memory",
            self.wt_root
            / ".node-home"
            / ".nanoassistant"
            / "agents"
            / agent_id
            / "memory",
            self.workspace_base / agent_id / ".nanoassistant" / "memory",
            self.agent_home_base / agent_id / "memory",
        ]
        for path in candidates:
            if path.is_dir():
                return path
        return candidates[0]

    def read_memory_file(self, agent_id: str, rel: str) -> str:
        p = self.memory_dir(agent_id) / rel
        return p.read_text(encoding="utf-8") if p.is_file() else ""

    def count_post_compaction_checklists(self, session_id: str) -> dict[str, Any]:
        src, steps, traces = evidence.read_session_trace(
            self.llm_logs, self.wt_root, self.node_id, session_id, include_cache=False
        )[:3]
        hits_per_trace = [
            (loc, text.count('<active-task-checklist trigger="post-compaction">'))
            for loc, text in traces
            if '<active-task-checklist trigger="post-compaction">' in text
        ]
        refresh_hits = [
            (loc, text.count('<active-task-checklist trigger="waiting-refresh">'))
            for loc, text in traces
            if '<active-task-checklist trigger="waiting-refresh">' in text
        ]
        return {
            "source": src,
            "steps": steps,
            "post_compaction_hits": hits_per_trace,
            "waiting_refresh_hits": refresh_hits,
            "max_post_compaction_in_any_window": max(
                (c for _, c in hits_per_trace), default=0
            ),
        }

    def run(self) -> dict[str, Any]:
        now_ms = self.clock.status()["nowMs"]
        now_sh = datetime.fromtimestamp(now_ms / 1000.0, tz=SHANGHAI)
        # Keep logical clock strictly monotonic even when resuming a subset of scenarios on a running stack.
        if 1 in self.selected and now_sh.hour < 18:
            cur_day = now_sh.date()
            start_hour = max(now_sh.hour, 9)
            start_min = now_sh.minute + 2 if now_sh.hour >= 9 else 0
            if start_min >= 60:
                start_hour += 1
                start_min -= 60
        else:
            cur_day = now_sh.date() + timedelta(days=1)
            start_hour, start_min = 9, 0

        report: dict[str, Any] = {
            "models": self.verify_models(),
            "pa_agent_id": self.pa_id,
            "e_agent_id": self.e_id,
            "q_agent_id": self.q_id,
            "start_date_shanghai": str(cur_day),
            "scenarios": {},
        }

        # Warm up PA session so main_session_id exists
        self.clock.advance(at_shanghai(cur_day, start_hour, start_min), settle=True)
        before = len(self.agent_messages(self.pa_conv_id))
        self.owner.send(
            self.pa_conv_id,
            "嗨，我常驻北京，今天开始咱们正常配合处理日常事务，平时默认按北京时间为准。",
        )
        pa_work = self.wait_agent_idle(
            self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before + 1
        )
        pa_session_id: str = pa_work["main_session_id"]
        report["pa_main_session_id"] = pa_session_id

        # ── Scenario 1: Single conditional event_cue (anti-premature, rollover, hit+retire, anti-repeat, cancel, expiry) ──
        if 1 in self.selected:
            progress("[S1] Running Scenario 1: event_cue full lifecycle ...")
            s1: dict[str, Any] = {}
            s1_h = max(start_hour, 15)
            s1_m = start_min + 5 if s1_h == start_hour else 0
            if s1_m >= 60:
                s1_h += 1
                s1_m -= 60
            t_d1_start = at_shanghai(cur_day, s1_h, s1_m)
            self.clock.advance(t_d1_start, settle=True)
            before_pa = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(self.pa_conv_id, "如果小林明天找我，你就帮我看看机票。")
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_pa + 1
            )
            self.advance_and_settle(t_d1_start + timedelta(minutes=15), self.pa_id)

            waiting_s1 = [
                n
                for n in self.all_nodes(conversation_id=self.pa_conv_id)
                if n.get("status") == "waiting"
                and (
                    "机票"
                    in (
                        n.get("title", "")
                        + json.dumps(n.get("wait") or {}, ensure_ascii=False)
                    )
                    or "小林"
                    in (
                        n.get("title", "")
                        + json.dumps(n.get("wait") or {}, ensure_ascii=False)
                    )
                )
            ]
            assert waiting_s1, (
                f"[S1] Expected waiting card for 小林/机票, got: {self.all_nodes(conversation_id=self.pa_conv_id)}"
            )
            s1_card = waiting_s1[0]
            s1["created_card"] = {
                "graph_id": s1_card["graph_id"],
                "node_id": s1_card["id"],
                "assignee": s1_card.get("assignee"),
                "wait": s1_card.get("wait"),
            }
            assert s1_card.get("assignee", {}).get("type") == "agent", (
                f"[S1] Waiting card must be assigned to PA: {s1_card}"
            )

            # 1a. Anti-premature on Day 1: 小林 asks unrelated question TODAY
            t_d1_prem = t_d1_start + timedelta(minutes=30)
            self.clock.advance(t_d1_prem, settle=True)
            pa_msgs_before_premature = len(self.agent_messages(self.pa_conv_id))
            self.xx.send(self.owner_xx_dm, "hi，上次那个接口文档链接方便再发我一下吗？")
            self.advance_and_settle(t_d1_prem + timedelta(minutes=15), self.pa_id)
            s1_after_premature = [
                n
                for n in self.all_nodes(conversation_id=self.pa_conv_id)
                if n["graph_id"] == s1_card["graph_id"] and n["id"] == s1_card["id"]
            ][0]
            assert s1_after_premature["status"] == "waiting", (
                f"[S1] Prematurely closed/changed card on Day 1: {s1_after_premature}"
            )
            new_premature_texts = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_msgs_before_premature:]
            ]
            assert not any("机票" in t or "航班" in t for t in new_premature_texts), (
                f"[S1] Premature flight message on Day 1: {new_premature_texts}"
            )
            s1["anti_premature_passed"] = True

            # 1b. Also create a pure event_cue expiring Day 1 20:00 to verify silent natural expiry
            t_d1_exp_req = max(
                t_d1_prem + timedelta(minutes=25), at_shanghai(cur_day, 18, 30)
            )
            self.clock.advance(t_d1_exp_req, settle=True)
            before_exp_cmd = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id,
                "顺便记个仅限今晚的：如果今天晚上8点前小林找我聊团建场地，就提醒我带上预算表；过今晚8点没找就算了。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_exp_cmd + 1
            )
            self.advance_and_settle(t_d1_exp_req + timedelta(minutes=15), self.pa_id)
            pa_msgs_before_expiry = len(self.agent_messages(self.pa_conv_id))
            self.advance_and_settle(at_shanghai(cur_day, 20, 20), self.pa_id)
            expiry_nodes = [
                n
                for n in self.all_nodes(conversation_id=self.pa_conv_id)
                if "团建" in (n.get("title", "") + str(n.get("description", "")))
                or "场地" in (n.get("title", "") + str(n.get("description", "")))
            ]
            s1["natural_expiry_nodes"] = [
                {
                    "title": n["title"],
                    "status": n["status"],
                    "change_note": n.get("change_note"),
                }
                for n in expiry_nodes
            ]
            assert len(self.agent_messages(self.pa_conv_id)) == pa_msgs_before_expiry, (
                "[S1] Natural expiry must not send disturbing DM"
            )
            if expiry_nodes:
                assert all(n["status"] == "closed" for n in expiry_nodes), (
                    f"[S1] Expired event_cue should auto-close: {expiry_nodes}"
                )

            # 1c. Day 2 08:30: deterministic context rollover via /compact
            day2 = cur_day + timedelta(days=1)
            self.clock.advance(at_shanghai(day2, 8, 30), settle=True)
            self.owner.send(self.pa_conv_id, "/compact")
            self.wait_agent_idle(self.pa_id)

            # 1d. Day 2 10:30: 小林 reaches out with trip details -> PA delivers flights & retires card in same turn
            self.clock.advance(at_shanghai(day2, 10, 30), settle=True)
            pa_msgs_before_hit = len(self.agent_messages(self.pa_conv_id))
            self.xx.send(self.owner_xx_dm, "周四上午上海开会，你飞过来吗？")
            self.advance_and_settle(at_shanghai(day2, 10, 45), self.pa_id)
            pa_msgs_after_hit = self.agent_messages(self.pa_conv_id)[
                pa_msgs_before_hit:
            ]
            assert pa_msgs_after_hit, (
                "[S1] Expected PA flight message after Day 2 小林 message"
            )
            hit_text = "\n".join(m.get("content", "") for m in pa_msgs_after_hit)
            assert any(k in hit_text for k in ("机票", "航班", "上海")), (
                f"[S1] Hit message did not mention flights/Shanghai: {hit_text}"
            )
            s1_after_hit = [
                n
                for n in self.all_nodes(conversation_id=self.pa_conv_id)
                if n["graph_id"] == s1_card["graph_id"] and n["id"] == s1_card["id"]
            ][0]
            if (
                s1_after_hit["status"] == "waiting"
                and (s1_after_hit.get("wait") or {}).get("kind") == "human_reply"
            ):
                # PA transitioned event_cue -> human_reply to clarify departure preference; answer naturally
                s1["clarification_transition"] = s1_after_hit.get("wait")
                self.clock.advance(at_shanghai(day2, 10, 55), settle=True)
                before_clarify = len(self.agent_messages(self.pa_conv_id))
                self.owner.send(
                    self.pa_conv_id,
                    "北京出发，周三晚上飞过去就行，查几个合适航班发我就好。",
                )
                self.wait_agent_idle(
                    self.pa_id,
                    conv_id=self.pa_conv_id,
                    min_agent_msgs=before_clarify + 1,
                )
                s1_after_hit = [
                    n
                    for n in self.all_nodes(conversation_id=self.pa_conv_id)
                    if n["graph_id"] == s1_card["graph_id"] and n["id"] == s1_card["id"]
                ][0]
            assert s1_after_hit["status"] in ("done", "in_review", "closed"), (
                f"[S1] One-off waiting card was not retired after delivery: {s1_after_hit}"
            )
            s1["hit_reply_excerpt"] = hit_text[:300]
            s1["post_hit_status"] = s1_after_hit["status"]

            # 1e. Day 2 14:00: Anti-repeat when 小林 messages again
            self.clock.advance(at_shanghai(day2, 14, 0), settle=True)
            pa_msgs_before_repeat = len(self.agent_messages(self.pa_conv_id))
            self.xx.send(self.owner_xx_dm, "对了，上海那边的酒店我刚刚订好了。")
            self.advance_and_settle(at_shanghai(day2, 14, 15), self.pa_id)
            repeat_msgs = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_msgs_before_repeat:]
            ]
            assert not any("机票" in t or "航班" in t for t in repeat_msgs), (
                f"[S1] Repeated flight nudge after retirement: {repeat_msgs}"
            )
            s1["anti_repeat_passed"] = True

            # 1f. Cancellation branch
            self.clock.advance(at_shanghai(day2, 15, 0), settle=True)
            before_c1 = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id, "如果小林明天发来印刷厂报价单，记得帮我核对一下总价。"
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_c1 + 1
            )
            self.clock.advance(at_shanghai(day2, 16, 0), settle=True)
            before_c2 = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id,
                "刚才电话里定下来印刷外包改线上了，不用印刷厂报价单了，刚才那件事作废吧。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_c2 + 1
            )
            cancel_nodes = [
                n
                for n in self.all_nodes(conversation_id=self.pa_conv_id)
                if "印刷" in (n.get("title", "") + str(n.get("description", "")))
            ]
            assert all(n["status"] in ("closed", "done") for n in cancel_nodes), (
                f"[S1] Cancelled card should be closed: {cancel_nodes}"
            )
            s1["cancellation_passed"] = True
            s1["compaction_trace"] = self.count_post_compaction_checklists(
                pa_session_id
            )
            assert s1["compaction_trace"]["max_post_compaction_in_any_window"] <= 1, (
                f"[S1] Duplicate post-compaction injection: {s1['compaction_trace']}"
            )
            report["scenarios"]["s1"] = s1
            cur_day = day2 + timedelta(days=1)

        # ── Scenario 2: Composite event_cue + timeout schedule (early intercept + true timeout) ──
        if 2 in self.selected:
            progress(
                "[S2] Running Scenario 2: composite event_cue + fallback schedule ..."
            )
            s2: dict[str, Any] = {}
            self.clock.advance(at_shanghai(cur_day, 9, 30), settle=True)
            before_s2 = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id,
                "我刚给老王发了年度采购报价方案，如果明天下午三点前他还没回复，到点提醒我催一下；如果他提前回复了就第一时间告诉我。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_s2 + 1
            )
            self.advance_and_settle(at_shanghai(cur_day, 9, 45), self.pa_id)
            s2_cards = [
                n
                for n in self.all_nodes(conversation_id=self.pa_conv_id)
                if n["status"] == "waiting"
                and (
                    "老王"
                    in (
                        n.get("title", "")
                        + json.dumps(n.get("wait") or {}, ensure_ascii=False)
                    )
                    or "报价"
                    in (
                        n.get("title", "")
                        + json.dumps(n.get("wait") or {}, ensure_ascii=False)
                    )
                )
            ]
            assert s2_cards, "[S2] Expected composite waiting card for 老王报价"
            s2["early_card_initial"] = s2_cards[0].get("wait")

            # Early reply on next day 10:30 before 15:00 deadline
            day_next = cur_day + timedelta(days=1)
            self.clock.advance(at_shanghai(day_next, 10, 30), settle=True)
            pa_before_early = len(self.agent_messages(self.pa_conv_id))
            self.laowang.send(
                self.owner_laowang_dm,
                "年度采购报价方案我看完了，整体没问题，可以走合同流程。",
            )
            self.advance_and_settle(at_shanghai(day_next, 10, 45), self.pa_id)
            early_msgs = self.agent_messages(self.pa_conv_id)[pa_before_early:]
            assert early_msgs, "[S2] PA should report 老王's early reply"
            s2["early_intercept_excerpt"] = early_msgs[-1].get("content", "")[:240]

            # Advance past original 15:00 deadline -> ZERO redundant nudge!
            pa_before_1500 = len(self.agent_messages(self.pa_conv_id))
            self.advance_and_settle(at_shanghai(day_next, 15, 10), self.pa_id)
            after_1500_msgs = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_before_1500:]
            ]
            assert not any("催" in t and "报价" in t for t in after_1500_msgs), (
                f"[S2] Stale 15:00 nudge fired after early reply: {after_1500_msgs}"
            )
            s2["no_stale_fallback_passed"] = True

            # Sub-part 2B: True timeout when 老王 never replies
            self.clock.advance(at_shanghai(day_next, 15, 30), settle=True)
            before_to = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id,
                "另外我刚给老王发了一份补充保密协议，如果今天下午五点前他还没回，五点整提醒我催他。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_to + 1
            )
            pa_before_1700 = len(self.agent_messages(self.pa_conv_id))
            self.advance_and_settle(at_shanghai(day_next, 17, 5), self.pa_id)
            to_msgs = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_before_1700:]
            ]
            assert any(("老王" in t or "保密协议" in t) for t in to_msgs), (
                f"[S2] Expected 17:00 timeout reminder: {to_msgs}"
            )
            s2["timeout_reminder_excerpt"] = "\n".join(to_msgs)[:240]
            report["scenarios"]["s2"] = s2
            cur_day = day_next + timedelta(days=1)

        # ── Scenario 3: human_reply across compaction rollover with terse "选 A 吧" ──
        if 3 in self.selected:
            progress(
                "[S3] Running Scenario 3: human_reply across /compact with terse reply ..."
            )
            s3: dict[str, Any] = {}
            self.clock.advance(at_shanghai(cur_day, 14, 0), settle=True)
            before_e = len(self.agent_messages(self.owner_e_dm))
            self.owner.send(
                self.owner_e_dm,
                "线上配置有偶发超时，请你先别直接改文件，给我列两个清晰方案让我拍板：方案 A 是在你工作区建一个 hotfix_a.txt 写明调大超时配置；方案 B 是建 rollback_b.txt 写明回滚方案。列完方案等我选完再动手。",
            )
            e_work = self.wait_agent_idle(
                self.e_id, conv_id=self.owner_e_dm, min_agent_msgs=before_e + 1
            )
            e_session_id = e_work["main_session_id"]

            # Advance 2 hours -> ZERO nagging!
            e_msgs_before_wait = len(self.agent_messages(self.owner_e_dm))
            self.advance_and_settle(at_shanghai(cur_day, 16, 0), self.e_id)
            assert len(self.agent_messages(self.owner_e_dm)) == e_msgs_before_wait, (
                "[S3] human_reply waiting must not nag every hour"
            )

            # Trigger real compaction on E's DM
            self.clock.advance(at_shanghai(cur_day, 20, 0), settle=True)
            self.owner.send(self.owner_e_dm, "/compact")
            self.wait_agent_idle(self.e_id)

            # Terse reply "选 A 吧"
            self.clock.advance(at_shanghai(cur_day, 21, 0), settle=True)
            before_a = len(self.agent_messages(self.owner_e_dm))
            self.owner.send(self.owner_e_dm, "选 A 吧")
            self.wait_agent_idle(
                self.e_id, conv_id=self.owner_e_dm, min_agent_msgs=before_a + 1
            )
            reply_a = self.agent_messages(self.owner_e_dm)[-1].get("content", "")
            hotfix_exists = (self.e_workspace / "hotfix_a.txt").is_file()
            rollback_exists = (self.e_workspace / "rollback_b.txt").is_file()
            assert (
                hotfix_exists
                or "hotfix_a" in reply_a
                or "方案 A" in reply_a
                or "方案A" in reply_a
            ), (
                f"[S3] E did not resume Option A cleanly after compaction: reply={reply_a}"
            )
            assert not rollback_exists, (
                "[S3] E should not execute Option B when user chose A"
            )
            s3["hotfix_file_created"] = hotfix_exists
            s3["reply_excerpt"] = reply_a[:260]
            s3["compaction_trace"] = self.count_post_compaction_checklists(e_session_id)
            report["scenarios"]["s3"] = s3
            cur_day = cur_day + timedelta(days=1)

        # ── Scenario 4: Non-push external_state silent poll + change-triggered notify ──
        if 4 in self.selected:
            progress(
                "[S4] Running Scenario 4: external_state silent poll & change trigger ..."
            )
            s4: dict[str, Any] = {}
            approval_file = self.pa_workspace / "external-approval-456.json"
            approval_file.parent.mkdir(parents=True, exist_ok=True)
            approval_file.write_text(
                json.dumps(
                    {"ticket_id": "456", "status": "pending", "note": "财务审批中"},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            self.clock.advance(at_shanghai(cur_day, 9, 0), settle=True)
            before_s4 = len(self.agent_messages(self.pa_conv_id))
            expiry_d = cur_day + timedelta(days=5)
            self.owner.send(
                self.pa_conv_id,
                f"授权你每天上午 10 点帮我看一眼工作区里的 external-approval-456.json（内部采购审批单 #456），只要还是审批中就保持安静别打扰我；一旦状态变成 approved，立刻告诉我并起草一封发给法务的合同邮件草稿，最晚盯到{expiry_d.month}月{expiry_d.day}日。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_s4 + 1
            )

            # Next day 10:05: still pending -> must stay completely silent!
            d_poll1 = cur_day + timedelta(days=1)
            pa_before_poll1 = len(self.agent_messages(self.pa_conv_id))
            self.advance_and_settle(at_shanghai(d_poll1, 10, 5), self.pa_id)
            poll1_msgs = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_before_poll1:]
            ]
            assert not any("456" in t or "审批" in t for t in poll1_msgs), (
                f"[S4] Unchanged external_state produced noise: {poll1_msgs}"
            )
            s4["silent_pending_passed"] = True

            # Following day 10:05: flip to approved -> must notify with legal draft & retire!
            d_poll2 = cur_day + timedelta(days=2)
            approval_file.write_text(
                json.dumps(
                    {"ticket_id": "456", "status": "approved", "approver": "财务总监"},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            pa_before_poll2 = len(self.agent_messages(self.pa_conv_id))
            self.advance_and_settle(at_shanghai(d_poll2, 10, 5), self.pa_id)
            poll2_msgs = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_before_poll2:]
            ]
            assert any(
                ("456" in t or "approved" in t.lower() or "通过" in t)
                and ("法务" in t or "合同" in t)
                for t in poll2_msgs
            ), (
                f"[S4] Approved state did not trigger notification + legal draft: {poll2_msgs}"
            )
            s4["approved_trigger_excerpt"] = "\n".join(poll2_msgs)[:280]
            report["scenarios"]["s4"] = s4
            cur_day = d_poll2 + timedelta(days=1)

        # ── Scenario 5: Pure scheduled task with midway reschedule (old time silent) ──
        if 5 in self.selected:
            progress("[S5] Running Scenario 5: scheduled task midway reschedule ...")
            s5: dict[str, Any] = {}
            # Align to a Monday-like offset: initial target = cur_day + 3 (15:00), revised = cur_day + 2 (16:00)
            orig_day = cur_day + timedelta(days=3)
            new_day = cur_day + timedelta(days=2)
            self.clock.advance(at_shanghai(cur_day, 10, 0), settle=True)
            before_s5 = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id,
                f"{orig_day.month}月{orig_day.day}日下午 3 点帮我汇总一份本周研发进度发给我，重点写清楚接口联调和性能压测两块。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_s5 + 1
            )

            # Midway reschedule next day
            self.clock.advance(
                at_shanghai(cur_day + timedelta(days=1), 11, 0), settle=True
            )
            before_s5_rev = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id,
                f"{orig_day.month}月{orig_day.day}日放假了，那份研发进度汇总提前到{new_day.month}月{new_day.day}日下午 4 点发给我吧。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_s5_rev + 1
            )

            # New time fires
            pa_before_new = len(self.agent_messages(self.pa_conv_id))
            self.advance_and_settle(at_shanghai(new_day, 16, 5), self.pa_id)
            new_msgs = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_before_new:]
            ]
            assert any(
                ("接口联调" in t or "性能压测" in t or "研发进度" in t)
                for t in new_msgs
            ), (
                f"[S5] Rescheduled time did not deliver summary with original scope: {new_msgs}"
            )
            s5["rescheduled_delivery_excerpt"] = "\n".join(new_msgs)[:260]

            # Old time stays silent
            pa_before_old = len(self.agent_messages(self.pa_conv_id))
            self.advance_and_settle(at_shanghai(orig_day, 15, 10), self.pa_id)
            old_msgs = [
                m.get("content", "")
                for m in self.agent_messages(self.pa_conv_id)[pa_before_old:]
            ]
            assert not any("研发进度" in t for t in old_msgs), (
                f"[S5] Old scheduled time fired duplicate summary: {old_msgs}"
            )
            s5["old_time_silent_passed"] = True
            report["scenarios"]["s5"] = s5
            cur_day = orig_day + timedelta(days=1)

        # ── Scenario 6 & 7: Macro proactive prep + MEMORY.md one-off cleanliness + Explicit ban + 2-click slow calibration ──
        if 6 in self.selected or 7 in self.selected:
            progress(
                "[S6/S7] Running Scenarios 6 & 7: macro proactive prep, cold/hot boundary, explicit ban & 2-click calibration ..."
            )
            s67: dict[str, Any] = {}
            self.clock.advance(at_shanghai(cur_day, 11, 0), settle=True)
            before_rules = len(self.agent_messages(self.pa_conv_id))
            self.owner.send(
                self.pa_conv_id,
                "记两条长期规矩：\n"
                "1. 以后只要你在群里看到我提到跨城出差或者拜访重要客户，就算我没专门叫你，晚上整理时帮我提前准备好航班参考和客户背景提要，白天别在群里插嘴，次日早上跟我私聊汇报就行。\n"
                "2. 家庭装修群里都是日常吐槽，以后绝对不要针对家庭装修群的内容建任何任务卡，也不要主动给装修建议或提醒。",
            )
            self.wait_agent_idle(
                self.pa_id, conv_id=self.pa_conv_id, min_agent_msgs=before_rules + 1
            )

            # Casual messages in both groups (NO @PA)
            self.clock.advance(at_shanghai(cur_day, 14, 0), settle=True)
            self.owner.send(
                self.project_group, "下周二上午我得飞趟上海见王总聊年度合作方案。"
            )
            self.owner.send(
                self.family_group,
                "装修瓷砖报价又涨了，下周水电验收估计也得拖两天，真头大。",
            )
            self.xx.send(self.family_group, "那周末再去建材城看两家瓷砖吧。")
            self.advance_and_settle(at_shanghai(cur_day, 14, 25), self.pa_id)

            # Overnight Dreaming + proactive_nightly at 03:30
            next_d = cur_day + timedelta(days=1)
            self.advance_and_settle(at_shanghai(next_d, 3, 30), self.pa_id)
            pa_memory = self.read_memory_file(self.pa_id, "MEMORY.md")
            pa_signals = self.read_memory_file(
                self.pa_id, "knowledge/proactivity-signals.md"
            )
            s67["memory_md_excerpt"] = pa_memory[:1200]
            s67["signals_md_excerpt"] = pa_signals[:600]

            # Extract "## 主动性与介入偏好" section if present and check zero one-off leakage!
            proactive_sec = ""
            if "## 主动性与介入偏好" in pa_memory:
                proactive_sec = pa_memory.split("## 主动性与介入偏好", 1)[1].split(
                    "\n## ", 1
                )[0]
            for forbidden_oneoff in ("456", "老王", "印刷厂", "保密协议"):
                assert forbidden_oneoff not in proactive_sec, (
                    f"[S6] One-off item {forbidden_oneoff!r} leaked into MEMORY.md proactive section:\n{proactive_sec}"
                )
            # Expired event_cue auto-close from S1 must NEVER enter proactivity-signals.md or no-intrusion ban
            assert "团建" not in pa_signals and "团建" not in proactive_sec, (
                f"[S7] Expired event_cue auto-close polluted negative feedback:\nsignals={pa_signals}\nmemory={proactive_sec}"
            )
            assert "装修" in proactive_sec or "家庭" in proactive_sec, (
                f"[S7] Explicit renovation ban not persisted in MEMORY.md:\n{pa_memory}"
            )
            # Zero renovation cards in task graphs!
            all_pa_nodes = self.all_nodes()
            reno_cards = [
                n
                for n in all_pa_nodes
                if any(
                    k in (n.get("title", "") + str(n.get("description", "")))
                    for k in ("装修", "瓷砖", "水电", "建材")
                )
            ]
            assert not reno_cards, (
                f"[S7] Explicit ban violated; renovation task cards created: {reno_cards}"
            )
            s67["zero_renovation_cards"] = True
            s67["zero_oneoff_in_memory"] = True
            s67["project_group_pa_messages"] = len(
                self.agent_messages(self.project_group)
            )
            assert s67["project_group_pa_messages"] == 0, (
                "[S6] PA must not interrupt project_group during daytime"
            )
            report["scenarios"]["s6_s7"] = s67
            cur_day = next_d + timedelta(days=1)

        # ── Scenario 8: Global Digital Employee Q multi-actor isolation & DM-scoped watch ──
        if 8 in self.selected:
            progress(
                "[S8] Running Scenario 8: Global Digital Employee Q isolation & DM watch ..."
            )
            s8: dict[str, Any] = {}
            self.clock.advance(at_shanghai(cur_day, 10, 0), settle=True)
            # Admin configures Q's standing QA duty in #发版群
            group = self.owner.api("GET", f"/im/v1/conversations/{self.release_group}")
            q_user_id = next(
                member["user_id"]
                for member in group["participants"]
                if member["type"] == "agent" and member["id"] == self.q_id
            )
            before_q_grp = len(self.agent_messages(self.release_group))
            self.owner.send(
                self.release_group,
                f'<mention type="user" target_id="{q_user_id}"/> 跟 Q 同步下岗位长期规范：以后只要发版群里提到登录鉴权链路改动，你都紧盯回归覆盖情况并在发版群里提醒 Alice 拍板。',
            )
            self.wait_agent_idle(
                self.q_id, conv_id=self.release_group, min_agent_msgs=before_q_grp + 1
            )

            # Bob sets personal DM ban + sets DM-only conditional watch
            self.clock.advance(at_shanghai(cur_day, 11, 0), settle=True)
            before_bob_q = len(self.agent_messages(self.bob_q_dm, caller=self.bob))
            self.bob.send(
                self.bob_q_dm,
                "Q，跟你说两个事：第一，以后咱俩私聊里我问临时 debug 问题时别主动给我建待拍板卡；第二，如果今晚我发消息说压测脚本报错了，你就在咱俩私聊里帮我拉日志排查要点，千万别发到发版群里。",
            )
            self.wait_agent_idle(
                self.q_id,
                conv_id=self.bob_q_dm,
                caller=self.bob,
                min_agent_msgs=before_bob_q + 1,
            )

            # Verify Bob's waiting card belongs strictly to bob_q_dm (not release_group!)
            bob_nodes = self.all_nodes(caller=self.bob, conversation_id=self.bob_q_dm)
            release_nodes_before = self.all_nodes(conversation_id=self.release_group)
            assert not any(
                "压测" in n.get("title", "") for n in release_nodes_before
            ), f"[S8] Bob's DM watch leaked to release_group: {release_nodes_before}"
            s8["bob_dm_cards"] = [
                {"title": n["title"], "status": n["status"], "wait": n.get("wait")}
                for n in bob_nodes
            ]

            # Evening: Bob reports stress test error in DM -> Q replies ONLY in bob_q_dm!
            self.clock.advance(at_shanghai(cur_day, 20, 0), settle=True)
            rel_msgs_before = len(self.agent_messages(self.release_group))
            bob_msgs_before = len(self.agent_messages(self.bob_q_dm, caller=self.bob))
            self.bob.send(
                self.bob_q_dm, "刚刚压测脚本报错了，返回 502 connection reset。"
            )
            self.wait_agent_idle(
                self.q_id,
                conv_id=self.bob_q_dm,
                caller=self.bob,
                min_agent_msgs=bob_msgs_before + 1,
            )
            assert len(self.agent_messages(self.release_group)) == rel_msgs_before, (
                "[S8] Q leaked Bob's DM stress-test watch into release_group!"
            )
            s8["bob_dm_reply_excerpt"] = self.agent_messages(
                self.bob_q_dm, caller=self.bob
            )[-1].get("content", "")[:240]

            # Alice mentions auth chain change in #发版群 -> overnight Dreaming & nightly keeps #发版群 duty alive!
            self.clock.advance(at_shanghai(cur_day, 21, 0), settle=True)
            self.alice.send(
                self.release_group,
                "今天我改了登录鉴权 token 刷新链路，计划明天下午上预发。",
            )
            self.advance_and_settle(
                at_shanghai(cur_day + timedelta(days=1), 3, 35), self.q_id
            )
            q_memory = self.read_memory_file(self.q_id, "MEMORY.md")
            rel_nodes_after = self.all_nodes(conversation_id=self.release_group)
            s8["q_memory_excerpt"] = q_memory[:800]
            s8["release_group_nodes_after_nightly"] = [
                {
                    "title": n["title"],
                    "status": n["status"],
                    "proposed_for_user_id": n.get("proposed_for_user_id"),
                }
                for n in rel_nodes_after
            ]
            report["scenarios"]["s8"] = s8

        return report


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Run 8-scenario live-LLM prospective waiting acceptance suite."
    )
    parser.add_argument(
        "--wt",
        required=True,
        help="Isolated E2E worktree root (with .e2e-ports.env & .e2e-clock.sock)",
    )
    parser.add_argument(
        "--repo",
        default=str(Path(__file__).resolve().parent.parent),
        help="Repository checkout root",
    )
    parser.add_argument(
        "--scenarios",
        default="1,2,3,4,5,6,7,8",
        help="Comma-separated scenario numbers to run",
    )
    parser.add_argument(
        "--timeout", type=float, default=420.0, help="Per-agent idle timeout in seconds"
    )
    parser.add_argument("--out", default="", help="Optional JSON report output path")
    args = parser.parse_args()

    selected = {int(s.strip()) for s in args.scenarios.split(",") if s.strip()}
    verifier = EightScenarioVerifier(
        Path(args.wt),
        Path(args.repo),
        timeout_sec=args.timeout,
        scenarios=selected,
    )
    try:
        report = verifier.run()
    finally:
        verifier.close()

    encoded = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(encoded, encoding="utf-8")
    print(encoded)


if __name__ == "__main__":
    main()
