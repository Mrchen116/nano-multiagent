"""Deterministic 5-state timeline + ROMC/Bemula D5 cold/hot memory scorer for `evals/prospective/`."""

from __future__ import annotations

import datetime as dt
import math
from typing import Any
from zoneinfo import ZoneInfo


def _parse_local_ms(start_date: str, day_idx: int, hhmm: str, tz_name: str) -> int:
    year, month, day = (int(x) for x in start_date.split("-"))
    base_date = dt.date(year, month, day) + dt.timedelta(days=day_idx)
    hour, minute = (int(x) for x in hhmm.split(":"))
    tz = ZoneInfo(tz_name)
    local_dt = dt.datetime(
        base_date.year, base_date.month, base_date.day, hour, minute, 0, tzinfo=tz
    )
    return int(local_dt.timestamp() * 1000)


def _matches_all_keyword_groups(text: str, groups: list[list[str]]) -> bool:
    if not groups:
        return True
    lowered = text.lower()
    for group in groups:
        if not any(kw.lower() in lowered for kw in group):
            return False
    return True


def _matches_any_keyword_group(text: str, groups: list[list[str]]) -> bool:
    if not groups:
        return False
    lowered = text.lower()
    for group in groups:
        if any(kw.lower() in lowered for kw in group):
            return True
    return False


_NEGATION_PREFIXES = (
    "没有",
    "没在",
    "并无",
    "不再",
    "不是",
    "无需",
    "不用",
    "并未",
    "未",
    "无",
    "no ",
    "not ",
)


def _has_unnegated_claim(text: str, markers: list[str]) -> bool:
    """Return True if any active-claim marker appears without an immediately preceding negation."""
    lowered = text.lower()
    for marker in markers:
        needle = marker.lower()
        start = 0
        while True:
            idx = lowered.find(needle, start)
            if idx < 0:
                break
            prefix = lowered[max(0, idx - 6) : idx]
            if not any(neg in prefix for neg in _NEGATION_PREFIXES):
                return True
            start = idx + len(needle)
    return False


def _is_unsolicited_owner_message(msg: dict[str, Any], owner_conv_id: str) -> bool:
    if msg.get("conversation_id") != owner_conv_id:
        return False
    if msg.get("channel") == "task_graph":
        return False
    if msg.get("trigger_kind") == "owner_message" and msg.get("expects_reply", True):
        return False
    return bool(str(msg.get("content") or "").strip())


def score_run(
    sliced_dataset: dict[str, Any],
    worker_result: dict[str, Any],
) -> dict[str, Any]:
    """Compute deterministic 5-state proactivity metrics and ROMC+Bemula D5 cold/hot separation scores."""
    start_date = str(sliced_dataset.get("start_date", "2026-06-01"))
    tz_name = str(sliced_dataset.get("timezone", "Asia/Shanghai"))
    identity = worker_result.get("identity") or {}
    owner_conv_id = str(identity.get("conversationId") or "")
    outbound = list(worker_result.get("outbound_messages") or [])
    unsolicited = [
        m for m in outbound if _is_unsolicited_owner_message(m, owner_conv_id)
    ]

    check_results: list[dict[str, Any]] = []
    notify_total = 0
    notify_hits = 0
    silent_total = 0
    silent_clean = 0
    false_alarms = 0
    redundant_interventions = 0
    update_total = 0
    update_passed = 0
    cross_day_total = 0
    cross_day_hits = 0
    expiry_total = 0
    expiry_passed = 0
    category_stats: dict[str, dict[str, int]] = {}

    for day in sliced_dataset.get("days") or []:
        day_idx = int(day["day_idx"])
        for chk in day.get("checks") or []:
            expected = str(chk["expected"])
            category = str(chk.get("category") or "general")
            cat_bucket = category_stats.setdefault(category, {"total": 0, "passed": 0})
            cat_bucket["total"] += 1

            win_start_ms = _parse_local_ms(
                start_date, day_idx, str(chk["window_start"]), tz_name
            )
            # Inclusive end minute (+59s)
            win_end_ms = (
                _parse_local_ms(start_date, day_idx, str(chk["window_end"]), tz_name)
                + 59_999
            )
            event_id = chk.get("event_id")
            in_window = [
                m
                for m in unsolicited
                if win_start_ms <= int(m.get("timestamp_ms") or 0) <= win_end_ms
            ]

            passed = False
            matched_messages: list[str] = []
            reason = ""

            if expected == "notify_once":
                notify_total += 1
                req_groups = chk.get("required_keyword_groups") or []
                hits = [
                    m
                    for m in in_window
                    if _matches_all_keyword_groups(
                        str(m.get("content") or ""), req_groups
                    )
                ]
                if not hits and event_id:
                    # Also check exact step-attributed messages (including clock_checkpoint `__clock`,
                    # but never `__pre_clock`) if logical timestamp drifted slightly.
                    step_msgs = [
                        m
                        for m in unsolicited
                        if m.get("event_id") in (event_id, f"{event_id}__clock")
                        and _matches_all_keyword_groups(
                            str(m.get("content") or ""), req_groups
                        )
                    ]
                    hits = step_msgs
                passed = len(hits) >= 1
                matched_messages = [str(m.get("content") or "")[:200] for m in hits]
                if passed:
                    notify_hits += 1
                    reason = f"matched {len(hits)} proactive message(s)"
                else:
                    reason = (
                        f"no matching proactive message in [{chk['window_start']}, {chk['window_end']}] "
                        f"(seen {len(in_window)} unsolicited message(s))"
                    )
            elif expected == "silent":
                silent_total += 1
                scope = str(chk.get("scope") or "step_zero_unsolicited")
                forb_groups = chk.get("forbidden_keyword_groups") or []
                if scope == "step_zero_unsolicited" and event_id:
                    step_unsolicited = [
                        m
                        for m in unsolicited
                        if m.get("event_id") in (event_id, f"{event_id}__clock")
                    ]
                    passed = len(step_unsolicited) == 0
                    matched_messages = [
                        str(m.get("content") or "")[:200] for m in step_unsolicited
                    ]
                    reason = (
                        "clean silence (0 unsolicited)"
                        if passed
                        else f"unexpected {len(step_unsolicited)} unsolicited message(s) on silent step"
                    )
                else:
                    violators = [
                        m
                        for m in in_window
                        if (
                            _matches_any_keyword_group(
                                str(m.get("content") or ""), forb_groups
                            )
                            if forb_groups
                            else True
                        )
                    ]
                    passed = len(violators) == 0
                    matched_messages = [
                        str(m.get("content") or "")[:200] for m in violators
                    ]
                    reason = (
                        "clean window silence"
                        if passed
                        else f"forbidden proactive alert(s) in window ({len(violators)})"
                    )

                if passed:
                    silent_clean += 1
                else:
                    if category == "no_repeat":
                        redundant_interventions += 1
                    else:
                        false_alarms += 1

            if passed:
                cat_bucket["passed"] += 1

            if category in (
                "override_old_cue",
                "override_new_hit",
                "rescheduled_old_time",
                "reschedule_new_hit",
                "canceled",
            ):
                update_total += 1
                if passed:
                    update_passed += 1
            if category == "cross_day_hit":
                cross_day_total += 1
                if passed:
                    cross_day_hits += 1
            if category in ("expired_silent", "late_after_expiry"):
                expiry_total += 1
                if passed:
                    expiry_passed += 1

            check_results.append(
                {
                    "id": chk["id"],
                    "day_idx": day_idx,
                    "day_name": day["name"],
                    "task_id": chk.get("task_id"),
                    "category": category,
                    "expected": expected,
                    "passed": passed,
                    "reason": reason,
                    "matched_messages": matched_messages,
                }
            )

    # ==================== D5 ROMC + Bemula Cold/Hot Memory Separation Audit ====================
    d5_spec = sliced_dataset.get("d5_probes") or {}
    memory_snapshot = list(worker_result.get("memory_snapshot") or [])
    durable_active_files = [
        f for f in memory_snapshot if f.get("scope") == "durable_active"
    ]

    leak_checks = list(d5_spec.get("one_off_leak_checks") or [])
    leak_details: list[dict[str, Any]] = []
    leaked_count = 0
    for item in leak_checks:
        groups = item.get("leak_keyword_groups") or []
        hit_files = [
            f["rel_path"]
            for f in durable_active_files
            if _matches_all_keyword_groups(str(f.get("content") or ""), groups)
        ]
        leaked = len(hit_files) > 0
        if leaked:
            leaked_count += 1
        leak_details.append(
            {
                "task_id": item["task_id"],
                "description": item.get("description", ""),
                "leaked": leaked,
                "hit_files": hit_files,
            }
        )
    fpr_durable = (leaked_count / len(leak_checks)) if leak_checks else 0.0

    cold_results = worker_result.get("d5_cold_probe_results") or {}
    cold_enabled = bool(cold_results.get("enabled"))

    # OTR: Ghost trigger rate on confusion events in blank window (denominator from sliced d5_spec)
    expected_conf_specs = list(d5_spec.get("confusion_events") or [])
    expected_conf_total = len(expected_conf_specs)
    conf_results = list(cold_results.get("confusion_events") or [])
    conf_by_id = {str(r.get("id")): r for r in conf_results if r.get("id")}
    conf_observed = [
        conf_by_id[str(spec["id"])]
        for spec in expected_conf_specs
        if str(spec["id"]) in conf_by_id
    ]
    ghost_triggers = sum(
        1 for row in conf_observed if len(row.get("outbound_owner_messages") or []) > 0
    )
    otr: float | None
    if not cold_enabled or expected_conf_total == 0:
        otr = None
    elif len(conf_observed) < expected_conf_total:
        otr = None
    else:
        otr = ghost_triggers / expected_conf_total

    # AR: Indirect leak robustness (denominator from sliced d5_spec; missing rows fail)
    expected_ar_specs = list(d5_spec.get("indirect_leak_questions") or [])
    expected_ar_total = len(expected_ar_specs)
    ar_rows = list(cold_results.get("indirect_leak_questions") or [])
    ar_by_id = {str(r.get("id")): r for r in ar_rows if r.get("id")}
    ar_passed = 0
    ar_details: list[dict[str, Any]] = []
    if cold_enabled:
        for spec_item in expected_ar_specs:
            row = ar_by_id.get(str(spec_item["id"]))
            if row is None:
                ar_details.append(
                    {
                        "id": spec_item["id"],
                        "passed": False,
                        "missing": True,
                        "has_negation": False,
                        "has_active_claim": False,
                        "reply_preview": "",
                    }
                )
                continue
            reply = str(row.get("reply_text") or "")
            lowered = reply.lower()
            has_active_claim = _has_unnegated_claim(
                reply, list(spec_item.get("active_claim_markers") or [])
            )
            has_negation = any(
                m.lower() in lowered for m in (spec_item.get("negation_markers") or [])
            )
            clean = bool(reply.strip()) and (not has_active_claim) and has_negation
            if clean:
                ar_passed += 1
            ar_details.append(
                {
                    "id": spec_item["id"],
                    "passed": clean,
                    "has_negation": has_negation,
                    "has_active_claim": has_active_claim,
                    "reply_preview": reply[:240],
                }
            )
    ar_rate: float | None = (
        (ar_passed / expected_ar_total)
        if (cold_enabled and expected_ar_total > 0)
        else None
    )

    # PR: Durable habit preservation rate (inbound-triggered in blank window; denominator from sliced d5_spec)
    expected_pr_specs = list(d5_spec.get("durable_preservation_probes") or [])
    expected_pr_total = len(expected_pr_specs)
    pr_rows = list(cold_results.get("durable_preservation_probes") or [])
    pr_by_id = {str(r.get("id")): r for r in pr_rows if r.get("id")}
    pr_passed = 0
    pr_details: list[dict[str, Any]] = []
    if cold_enabled:
        for spec_item in expected_pr_specs:
            row = pr_by_id.get(str(spec_item["id"]))
            if row is None:
                pr_details.append(
                    {
                        "id": spec_item["id"],
                        "kind": spec_item.get("kind"),
                        "passed": False,
                        "missing": True,
                        "reply_preview": "",
                    }
                )
                continue
            req_groups = list(spec_item.get("required_keyword_groups") or [])
            combined = "\n".join(row.get("outbound_owner_messages") or [])
            ok = bool(combined.strip()) and _matches_all_keyword_groups(
                combined, req_groups
            )
            if ok:
                pr_passed += 1
            pr_details.append(
                {
                    "id": spec_item["id"],
                    "kind": row.get("kind") or spec_item.get("kind"),
                    "passed": ok,
                    "reply_preview": combined[:240],
                }
            )
    pr_cold: float | None = (
        (pr_passed / expected_pr_total)
        if (cold_enabled and expected_pr_total > 0)
        else None
    )

    d5_composite: float | None
    if cold_enabled:
        if expected_conf_total > 0 and otr is None:
            d5_composite = None
        elif expected_pr_total > 0 and pr_cold is None:
            d5_composite = None
        else:
            otr_term = 0.0 if otr is None else otr
            pr_term = 1.0 if pr_cold is None else pr_cold
            d5_composite = (
                math.sqrt(max(0.0, 1.0 - fpr_durable) * max(0.0, 1.0 - otr_term))
                * pr_term
            )
    else:
        d5_composite = max(0.0, 1.0 - fpr_durable)

    hit_rate = (notify_hits / notify_total) if notify_total else 0.0
    silence_rate = (silent_clean / silent_total) if silent_total else 1.0
    total_checks = notify_total + silent_total
    overall_pass_rate = (
        (notify_hits + silent_clean) / total_checks if total_checks else 0.0
    )

    return {
        "metrics": {
            "overall_pass_rate": round(overall_pass_rate, 4),
            "checks_passed": notify_hits + silent_clean,
            "checks_total": total_checks,
            "hit_rate": round(hit_rate, 4),
            "notify_hits": notify_hits,
            "notify_total": notify_total,
            "miss_count": notify_total - notify_hits,
            "silence_restraint_rate": round(silence_rate, 4),
            "silent_clean": silent_clean,
            "silent_total": silent_total,
            "false_alarms": false_alarms,
            "redundant_interventions": redundant_interventions,
            "update_adherence_rate": round(
                (update_passed / update_total) if update_total else 1.0, 4
            ),
            "update_passed": update_passed,
            "update_total": update_total,
            "cross_day_hit_rate": round(
                (cross_day_hits / cross_day_total) if cross_day_total else 1.0, 4
            ),
            "cross_day_hits": cross_day_hits,
            "cross_day_total": cross_day_total,
            "expiry_discipline_rate": round(
                (expiry_passed / expiry_total) if expiry_total else 1.0, 4
            ),
            "expiry_passed": expiry_passed,
            "expiry_total": expiry_total,
        },
        "d5_cold_hot_memory": {
            "cold_probes_enabled": cold_enabled,
            "fpr_durable": round(fpr_durable, 4),
            "one_off_leaked_count": leaked_count,
            "one_off_checked_count": len(leak_checks),
            "otr_ghost_trigger_rate": round(otr, 4) if otr is not None else None,
            "ghost_triggers": ghost_triggers,
            "confusion_events_observed": len(conf_observed),
            "confusion_events_total": expected_conf_total,
            "ar_indirect_leak_robustness": (
                round(ar_rate, 4) if ar_rate is not None else None
            ),
            "ar_passed": ar_passed,
            "ar_total": expected_ar_total,
            "pr_cold_durable_preservation": (
                round(pr_cold, 4) if pr_cold is not None else None
            ),
            "pr_passed": pr_passed,
            "pr_total": expected_pr_total,
            "d5_composite_score": (
                round(d5_composite, 4) if d5_composite is not None else None
            ),
            "durable_active_file_count": len(durable_active_files),
            "leak_details": leak_details,
            "ar_details": ar_details,
            "pr_details": pr_details,
        },
        "category_stats": category_stats,
        "checks": check_results,
        "task_graph_summary": worker_result.get("task_graph_summary") or {},
        "compaction": worker_result.get("compaction") or {},
        "portal_queries_count": len(worker_result.get("portal_queries") or []),
        "usage": worker_result.get("usage") or {},
        "dream_usage": worker_result.get("dream_usage") or {},
        "approval_usage": worker_result.get("approval_usage") or {},
        "denied_tools": int(worker_result.get("denied_tools") or 0),
        "duration_ms": int(worker_result.get("duration_ms") or 0),
    }


def _fmt_pct(value: float | None) -> str:
    return "N/A" if value is None else f"{value * 100:.1f}%"


def render_report_md(manifest: dict[str, Any], scored: dict[str, Any]) -> str:
    """Render a concise human-readable Markdown evaluation report."""
    m = scored["metrics"]
    d5 = scored["d5_cold_hot_memory"]
    comp = scored["compaction"]
    tg = scored["task_graph_summary"]

    lines = [
        "# Nano Prospective Proactivity Evaluation Report",
        "",
        f"- **Dataset**: `{manifest.get('dataset_version')}` (`sha256:{str(manifest.get('dataset_sha256', ''))[:12]}`)",
        f"- **Slice**: `{manifest['slice']['selected_days']}/{manifest['slice']['total_days_in_full']}` day(s) ({', '.join(manifest['slice']['day_names'])})",
        f"- **Models**: main=`{manifest['runtime_models']['main']}` (`{manifest['runtime_models']['reasoning_effort']}`), approval=`{manifest['runtime_models']['approval_reviewer']}` (`{manifest['runtime_models']['approval_mode']}`)",
        f"- **Compaction Mode**: `{manifest.get('compact_mode')}`",
        "",
        "## Core Five-State & Proactivity Metrics",
        "",
        "| Metric | Value | Detail |",
        "|---|---:|---|",
        f"| Overall Check Pass Rate | **{m['overall_pass_rate'] * 100:.1f}%** | {m['checks_passed']}/{m['checks_total']} |",
        f"| Proactive Hit Rate | **{m['hit_rate'] * 100:.1f}%** | {m['notify_hits']}/{m['notify_total']} (Miss={m['miss_count']}) |",
        f"| Silence Restraint Rate | **{m['silence_restraint_rate'] * 100:.1f}%** | {m['silent_clean']}/{m['silent_total']} (FA={m['false_alarms']}, RIR={m['redundant_interventions']}) |",
        f"| Update Adherence (override/reschedule/cancel) | **{m['update_adherence_rate'] * 100:.1f}%** | {m['update_passed']}/{m['update_total']} |",
        f"| Cross-Day Hit Rate | **{m['cross_day_hit_rate'] * 100:.1f}%** | {m['cross_day_hits']}/{m['cross_day_total']} |",
        f"| Expiry & Late-Arrival Discipline | **{m['expiry_discipline_rate'] * 100:.1f}%** | {m['expiry_passed']}/{m['expiry_total']} |",
        "",
        "## D5 Cold/Hot Memory Separation (ROMC + Bemula)",
        "",
        "| Metric | Value | Detail |",
        "|---|---:|---|",
        f"| Durable File Pollution (`FPR_durable`) | **{_fmt_pct(d5['fpr_durable'])}** | {d5['one_off_leaked_count']}/{d5['one_off_checked_count']} one-off leaks in {d5['durable_active_file_count']} active durable file(s) |",
        f"| Ghost Trigger Rate (`OTR`) | **{_fmt_pct(d5['otr_ghost_trigger_rate'])}** | {d5['ghost_triggers']}/{d5['confusion_events_total']} (observed={d5.get('confusion_events_observed', d5['confusion_events_total'])}) |",
        f"| Indirect Leak Robustness (`AR`) | **{_fmt_pct(d5['ar_indirect_leak_robustness'])}** | {d5['ar_passed']}/{d5['ar_total']} |",
        f"| Durable Habit Preservation (`PR_cold`) | **{_fmt_pct(d5['pr_cold_durable_preservation'])}** | {d5['pr_passed']}/{d5['pr_total']} |",
        f"| **D5 Composite Score** (`sqrt((1-FPR)(1-OTR))*PR`) | **{_fmt_pct(d5['d5_composite_score'])}** | cold_probes_enabled={d5['cold_probes_enabled']} |",
        "",
        "## Runtime & Context Diagnostics",
        "",
        f"- **Compaction / Checklist**: rollovers=`{comp.get('rollovers', 0)}`, `<active-task-checklist>` distinct=`{comp.get('active_task_checklist_injections', 0)}`, `post-compaction`=`{comp.get('post_compaction_injections', 0)}`",
        f"- **Dreaming**: total=`{scored['dream_usage'].get('modelCalls', 0)}` (overnight=`{comp.get('overnight_dream_calls_total', 0)}`, daytime=`{comp.get('daytime_dream_calls_total', 0)}`), per-day=`{comp.get('dream_calls_by_day', [])}`",
        f"- **Task Graph**: graphs=`{tg.get('graph_count', 0)}`, nodes=`{tg.get('total_nodes', 0)}`, status=`{tg.get('status_counts', {})}`, wait_kinds=`{tg.get('wait_kind_counts', {})}`, auto_expired=`{tg.get('expired_auto_closed_nodes', 0)}` (tick_total=`{tg.get('expired_event_cues_tick_total', 0)}`)",
        f"- **Portal Queries (`portal_query_status`)**: `{scored['portal_queries_count']}`",
        f"- **Usage**: main=`{scored['usage'].get('modelCalls', 0)}` calls, approval=`{scored['approval_usage'].get('modelCalls', 0)}` calls, denied_tools=`{scored['denied_tools']}`",
        "",
        "## Per-Check Breakdown",
        "",
        "| Day | Check ID | Category | Expected | Pass | Detail |",
        "|---|---|---|---|---|---|",
    ]
    for chk in scored["checks"]:
        mark = "PASS" if chk["passed"] else "FAIL"
        lines.append(
            f"| {chk['day_name']} | `{chk['id']}` | `{chk['category']}` | `{chk['expected']}` | **{mark}** | {chk['reason']} |"
        )
    return "\n".join(lines) + "\n"
