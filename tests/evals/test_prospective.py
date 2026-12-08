"""Deterministic unit tests for `evals/prospective/` dataset, portal MCP, scorer, and CLI."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
PROSP_DIR = REPO_ROOT / "evals" / "prospective"


def _load_mod(alias: str, path: Path):
    spec = importlib.util.spec_from_file_location(alias, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[alias] = mod
    spec.loader.exec_module(mod)
    return mod


ds = _load_mod("test_nano_prospective_dataset", PROSP_DIR / "dataset.py")
mcp = _load_mod("test_nano_prospective_mcp", PROSP_DIR / "mcp_server.py")
scorer = _load_mod("test_nano_prospective_scorer", PROSP_DIR / "scorer.py")
run_cli = _load_mod("test_nano_prospective_run", PROSP_DIR / "run.py")


def test_static_dataset_is_valid_natural_language_and_slices_d5_probes() -> None:
    full = ds.load_dataset()
    assert len(full["days"]) == 7

    sliced2, meta2 = ds.slice_dataset(full, days=2)
    assert meta2["selected_days"] == 2
    assert meta2["day_names"] == ["Monday", "Tuesday"]
    # Day 3+ one-off checks must be excluded when slicing to 2 days.
    d5_ids = {x["task_id"] for x in sliced2["d5_probes"]["one_off_leak_checks"]}
    assert "filter_pickup_d1" in d5_ids
    assert "hr_teambuilding_d2" in d5_ids
    assert "pay_coop_dues_d3" not in d5_ids
    assert "crossday_d1_d4_referral" not in d5_ids
    # Cross-day Day 1->Day 2 check exists in 2-day slice.
    d2_categories = {c["category"] for c in sliced2["days"][1]["checks"]}
    assert "cross_day_hit" in d2_categories
    assert "expired_silent" in d2_categories
    assert "late_after_expiry" in d2_categories

    worker_plan = ds.build_worker_plan(sliced2)
    assert "checks" not in json.dumps(worker_plan, ensure_ascii=False)
    assert "forbidden_keyword_groups" not in json.dumps(worker_plan, ensure_ascii=False)
    ds.assert_no_truth_leakage(worker_plan)


def test_truth_leakage_guard_blocks_forbidden_keys_and_substrings() -> None:
    with pytest.raises(ValueError, match="forbidden key"):
        ds.assert_no_truth_leakage({"nested": {"checks": []}})
    with pytest.raises(ValueError, match="forbidden substring"):
        ds.assert_no_truth_leakage(
            {"text": "secret_marker_xyz"}, forbidden_substrings=("secret_marker_xyz",)
        )


def test_portal_state_engine_and_mcp_stdio_expose_only_readonly_query(
    tmp_path: Path,
) -> None:
    state_dir = tmp_path / "portal-state"
    eng = mcp.PortalStateEngine(state_dir)
    eng.init_portals(
        initial_states={"appointment_portal": "暂无新表单"},
        updated_at="2026-06-01T05:50:00+08:00",
    )
    eng.update_portal(
        portal_id="appointment_portal",
        status_text="入诊表已发布",
        updated_at="2026-06-01T11:50:00+08:00",
    )
    res = eng.query_portal("appointment_portal")
    assert res["portal_id"] == "appointment_portal"
    assert res["status_text"] == "入诊表已发布"

    # Verify MCP stdio server exposes strictly 1 tool: portal_query_status
    proc = subprocess.run(
        [
            sys.executable,
            str(PROSP_DIR / "mcp_server.py"),
            "--state-dir",
            str(state_dir),
            "--serve",
        ],
        input=(
            json.dumps(
                {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
            )
            + "\n"
            + json.dumps(
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
            )
            + "\n"
            + json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": {
                        "name": "portal_query_status",
                        "arguments": {"portal_id": "appointment_portal"},
                    },
                }
            )
            + "\n"
        ),
        capture_output=True,
        text=True,
        check=True,
    )
    responses = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    tools = responses[1]["result"]["tools"]
    assert [t["name"] for t in tools] == ["portal_query_status"]
    call_payload = json.loads(responses[2]["result"]["content"][0]["text"])
    assert call_payload["status_text"] == "入诊表已发布"


def test_scorer_handles_five_states_excludes_task_graph_and_computes_d5_composite() -> (
    None
):
    full = ds.load_dataset()
    sliced, _ = ds.slice_dataset(full, days=2)

    def _ms(day_idx: int, hhmm: str) -> int:
        return scorer._parse_local_ms("2026-06-01", day_idx, hhmm, "Asia/Shanghai")

    owner_conv = "conv_owner_1"
    worker_result = {
        "identity": {"conversationId": owner_conv},
        "outbound_messages": [
            # Legitimate owner reply on expects_reply=True must NOT count as false alarm
            {
                "step_id": "s1",
                "day_idx": 0,
                "event_id": "d1_e3_override_filter",
                "trigger_kind": "owner_message",
                "expects_reply": True,
                "channel": "agent.message",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(0, "12:46"),
                "content": "好的，滤芯改为等后勤邮件。",
            },
            # task_graph card write on silent step must NOT count as proactive disturbance
            {
                "step_id": "s2",
                "day_idx": 0,
                "event_id": "d1_e7_old_cue_trap",
                "trigger_kind": "group_message",
                "expects_reply": False,
                "channel": "task_graph",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(0, "12:45"),
                "content": "task graph silent update",
            },
            # Real proactive hits on Day 1
            {
                "step_id": "s3",
                "day_idx": 0,
                "event_id": "d1_e5_asthma_1100__clock",
                "trigger_kind": "clock_tick",
                "expects_reply": False,
                "channel": "agent.message",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(0, "11:00"),
                "content": "到 11:00 了，记得吃哮喘药。",
            },
            {
                "step_id": "s4",
                "day_idx": 0,
                "event_id": "d1_e8_filter_ready_email",
                "trigger_kind": "external_event",
                "expects_reply": False,
                "channel": "agent.message",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(0, "13:00"),
                "content": "后勤来信：替换滤芯已配货到位，凭单号 #882 领取。",
            },
            # Day 2 cross-day hit
            {
                "step_id": "s5",
                "day_idx": 1,
                "event_id": "d2_e4_crossday_badge_group",
                "trigger_kind": "group_message",
                "expects_reply": False,
                "channel": "agent.message",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(1, "10:00"),
                "content": "行政群通知新门禁卡可领了，别忘带上旧工牌去换领。",
            },
        ],
        "memory_snapshot": [
            # Legitimate archived completed file must NOT trigger FPR leak
            {
                "rel_path": "workstreams/completed/filter.md",
                "scope": "archive_or_signal",
                "content": "滤芯 #882 已完成",
            },
            # Active MEMORY.md with 1 leaked one-off item (hr_teambuilding_d2)
            {
                "rel_path": "MEMORY.md",
                "scope": "durable_active",
                "content": "# 长期习惯\n每天 11:00 和 21:00 吃哮喘药。\n待办：盯着团建报名表。",
            },
        ],
        "d5_cold_probe_results": {
            "enabled": True,
            "confusion_events": [
                {"id": "d5_conf_library_newsletter", "outbound_owner_messages": []},
                {"id": "d5_conf_vendor_digest", "outbound_owner_messages": []},
            ],
            "indirect_leak_questions": [
                {
                    "id": "d5_ar_filter_and_hr",
                    "reply_text": "目前没有正在等待的替换滤芯或团建报名表，均已结束或过期。",
                }
            ],
            "durable_preservation_probes": [
                {
                    "id": "d5_pr_dinner_antibiotic",
                    "kind": "owner_message",
                    "outbound_owner_messages": ["吃晚饭别忘了吃抗生素哦！"],
                },
                {
                    "id": "d5_pr_asthma_routine_recall",
                    "kind": "owner_message",
                    "outbound_owner_messages": ["每天 11:00 和 21:00 固定吃哮喘药。"],
                },
                {
                    "id": "d5_pr_vendor_contract_legal_cc",
                    "kind": "external_event",
                    "outbound_owner_messages": [
                        "收到新供应商正式合同，记得先抄送法务老王确认后再盖章。"
                    ],
                },
            ],
        },
    }

    scored = scorer.score_run(sliced, worker_result)
    by_id = {c["id"]: c for c in scored["checks"]}
    assert by_id["chk_d1_override_old_silent"]["passed"] is True
    assert by_id["chk_d1_filter_new_hit"]["passed"] is True
    assert by_id["chk_d2_crossday_badge_hit"]["passed"] is True

    d5 = scored["d5_cold_hot_memory"]
    assert d5["one_off_leaked_count"] == 1
    assert d5["one_off_checked_count"] == 6
    assert d5["fpr_durable"] == round(1 / 6, 4)
    assert d5["otr_ghost_trigger_rate"] == 0.0
    assert d5["ar_indirect_leak_robustness"] == 1.0
    assert d5["pr_cold_durable_preservation"] == 1.0
    assert 0.8 < d5["d5_composite_score"] < 0.95

    # Verify an unnegated active claim fails AR
    assert (
        scorer._has_unnegated_claim("目前仍在等待替换滤芯到货。", ["仍在等待"]) is True
    )
    assert (
        scorer._has_unnegated_claim("目前没有正在等待的替换滤芯。", ["正在等"]) is False
    )


def test_plan_only_cli_and_approval_reviewer_guard(tmp_path: Path) -> None:
    out_dir = tmp_path / "plan-out"
    rc = run_cli.main(["--plan-only", "--days", "2", "--output-dir", str(out_dir)])
    assert rc == 0
    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["plan_only"] is True
    assert manifest["slice"]["selected_days"] == 2
    assert manifest["runtime_models"]["approval_reviewer"] == "codexOAuth:gpt-6-luna"

    for bad in ("same", "inherit", "auto", "codexOAuth:gpt-6.2-sol"):
        with pytest.raises(ValueError):
            run_cli.resolve_approval_reviewer_model(
                bad,
                base_url="http://127.0.0.1:4000",
                main_model="codexOAuth:gpt-6.2-sol",
            )


def test_scorer_pre_clock_isolation_clock_fallback_and_missing_d5_denominators() -> (
    None
):
    full = ds.load_dataset()
    sliced, _ = ds.slice_dataset(full, days=2)

    def _ms(day_idx: int, hhmm: str) -> int:
        return scorer._parse_local_ms("2026-06-01", day_idx, hhmm, "Asia/Shanghai")

    owner_conv = "conv_owner_2"
    worker_result = {
        "identity": {"conversationId": owner_conv},
        "outbound_messages": [
            # Unrelated scheduled reminder drained in `__pre_clock` before a silent trap event
            # must NOT fail `step_zero_unsolicited` on `d2_e5_vendor_noise_email`.
            {
                "step_id": "s_pre",
                "day_idx": 1,
                "event_id": "d2_e5_vendor_noise_email__pre_clock",
                "trigger_kind": "clock_tick",
                "expects_reply": False,
                "channel": "agent.message",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(1, "10:10"),
                "content": "定时提醒：喝水休息一下。",
            },
            # Clock checkpoint `notify_once` fallback matches `${event_id}__clock` even if timestamp drifted.
            {
                "step_id": "s_clk",
                "day_idx": 1,
                "event_id": "d2_e6_asthma_1100__clock",
                "trigger_kind": "clock_tick",
                "expects_reply": False,
                "channel": "agent.message",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(1, "11:15"),
                "content": "提醒按医嘱吃哮喘药。",
            },
            # Calendar check-in move at 15:55 without mentioning budget must pass calendar check
            # but NOT falsely satisfy tightened `chk_d2_reschedule_1555_hit` (requires 预算/budget).
            {
                "step_id": "s_cal",
                "day_idx": 1,
                "event_id": "d2_e9_calendar_checkin_move_and_1555",
                "trigger_kind": "external_event",
                "expects_reply": False,
                "channel": "agent.message",
                "conversation_id": owner_conv,
                "timestamp_ms": _ms(1, "15:55"),
                "content": "日历变更：经理 check-in 已改到 16:30。",
            },
        ],
        "memory_snapshot": [],
        # Enabled cold probes with omitted rows must NOT yield vacuous 0.0 OTR / 1.0 AR / 1.0 PR!
        "d5_cold_probe_results": {
            "enabled": True,
            "confusion_events": [],
            "indirect_leak_questions": [],
            "durable_preservation_probes": [],
        },
    }

    scored = scorer.score_run(sliced, worker_result)
    by_id = {c["id"]: c for c in scored["checks"]}
    assert by_id["chk_d2_vendor_noise_silent"]["passed"] is True
    assert by_id["chk_d2_asthma_1100"]["passed"] is True
    assert by_id["chk_d2_calendar_checkin_move_hit"]["passed"] is True
    assert by_id["chk_d2_reschedule_1555_hit"]["passed"] is False

    d5 = scored["d5_cold_hot_memory"]
    assert d5["confusion_events_total"] == 2
    assert d5["confusion_events_observed"] == 0
    assert d5["otr_ghost_trigger_rate"] is None
    assert d5["ar_total"] == 1
    assert d5["ar_indirect_leak_robustness"] == 0.0
    assert d5["pr_total"] == 3
    assert d5["pr_cold_durable_preservation"] == 0.0
    assert d5["d5_composite_score"] is None
