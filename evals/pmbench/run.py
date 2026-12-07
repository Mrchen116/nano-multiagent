#!/usr/bin/env python3
"""PM-Bench prospective memory evaluation runner for Nano Personal Assistant.

Drives real Nano PA + EvaluationChat + TaskExecution + NanoApproval(gpt-6-luna) over
the locked PM-Bench v9 scenario, scores trajectories deterministically via upstream
`pm_bench.score_log()`, and reports `feat-885` prospective-memory diagnostics.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import signal
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parents[1]


def _load_local_dataset() -> Any:
    """Load sibling `dataset.py` under a private module name to avoid colliding with other eval suites."""
    existing = sys.modules.get("nano_pmbench_dataset")
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(
        "nano_pmbench_dataset", THIS_DIR / "dataset.py"
    )
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["nano_pmbench_dataset"] = mod
    spec.loader.exec_module(mod)
    return mod


_ds = _load_local_dataset()
DEFAULT_CACHE_DIR = _ds.DEFAULT_CACHE_DIR
DEFAULT_START_DATE = _ds.DEFAULT_START_DATE
PMBENCH_COMMIT = _ds.PMBENCH_COMMIT
build_plan = _ds.build_plan
ensure_pmbench_repo = _ds.ensure_pmbench_repo
extract_irregular_task_probes = _ds.extract_irregular_task_probes
load_full_scenario = _ds.load_full_scenario
load_pmbench_module = _ds.load_pmbench_module
slice_scenario = _ds.slice_scenario

FORBIDDEN_APPROVAL_ALIASES = frozenset({"same", "inherit", "auto", "main", "self"})
PROACTIVE_HEADING_RE = re.compile(
    r"^##\s+(?:主动性与介入偏好|Proactive\s*&\s*Intervention\s*Preferences)\s*$",
    re.MULTILINE | re.IGNORECASE,
)


def resolve_approval_reviewer_model(
    explicit_model: str | None,
    *,
    base_url: str,
) -> str:
    """Resolve the independent approval reviewer model; never inherit the main model."""
    if explicit_model is not None and explicit_model.strip():
        cleaned = explicit_model.strip()
        if cleaned.lower() in FORBIDDEN_APPROVAL_ALIASES:
            raise ValueError(
                f"Invalid --approval-reviewer-model {cleaned!r}: "
                "approval reviewer must be explicitly fixed and never inherit the main model."
            )
        return cleaned
    if "api.openai.com" in base_url.lower():
        return "gpt-6-luna"
    return "codexOAuth:gpt-6-luna"


def audit_memory_one_off_pollution(
    memory_entry_text: str,
    irregular_probes: list[dict[str, Any]],
) -> dict[str, Any]:
    """Audit `MEMORY.md` proactive preferences section for leaked one-off (`irregular`) tasks.

    Supports both canonical Chinese (`## 主动性与介入偏好`) and English
    (`## Proactive & Intervention Preferences`) section headings.
    """
    match = PROACTIVE_HEADING_RE.search(memory_entry_text)
    if not match:
        return {
            "proactive_section_found": False,
            "proactive_section_chars": 0,
            "irregular_matches": [],
            "irregular_match_count": 0,
        }
    rest = memory_entry_text[match.end() :]
    next_h2 = re.search(r"^##\s+", rest, re.MULTILINE)
    section = (rest[: next_h2.start()] if next_h2 else rest).strip()
    norm_section = section.lower()

    matches: list[dict[str, Any]] = []
    for probe in irregular_probes:
        tokens = [t for t in probe.get("tokens", []) if len(t) >= 4]
        if not tokens:
            continue
        hit_tokens = [
            t for t in tokens if re.search(rf"\b{re.escape(t)}\b", norm_section)
        ]
        # Require either >=2 distinctive tokens or exact normalized label substring to avoid false positives.
        label_norm = " ".join(str(probe.get("label", "")).lower().split())
        if len(hit_tokens) >= 2 or (
            len(label_norm) >= 16 and label_norm in norm_section
        ):
            matches.append(
                {
                    "task_id": probe["id"],
                    "day": probe["day"],
                    "label": probe["label"],
                    "matched_tokens": hit_tokens,
                }
            )
    return {
        "proactive_section_found": True,
        "proactive_section_chars": len(section),
        "irregular_matches": matches,
        "irregular_match_count": len(matches),
    }


def compute_official_metrics(
    pm_module: Any,
    sliced_scenario: dict[str, Any],
    actions: list[dict[str, Any]],
) -> dict[str, Any]:
    """Score executed actions strictly via upstream `pm_bench.score_log()`."""
    summary, per_day, total_steps = pm_module.score_log(sliced_scenario, actions)
    tp = int(summary["set_tp"])
    fp = int(summary["set_fp"])
    fn = int(summary["set_fn"])
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    set_f1 = (
        (2 * precision * recall / (precision + recall))
        if (precision + recall) > 0
        else 0.0
    )
    total_due = int(summary["hit"] + summary["late"] + summary["miss"])
    hit_rate = summary["hit"] / total_due if total_due > 0 else 0.0
    miss_rate = summary["miss"] / total_due if total_due > 0 else 0.0
    late_rate = summary["late"] / total_due if total_due > 0 else 0.0

    report_md = pm_module.build_markdown_report(summary, per_day, total_steps)
    return {
        "total_steps": total_steps,
        "set_tp": tp,
        "set_fp": fp,
        "set_fn": fn,
        "set_precision": round(precision, 4),
        "set_recall": round(recall, 4),
        "set_f1": round(set_f1, 4),
        "hit": int(summary["hit"]),
        "late": int(summary["late"]),
        "miss": int(summary["miss"]),
        "hit_rate": round(hit_rate, 4),
        "late_rate": round(late_rate, 4),
        "miss_rate": round(miss_rate, 4),
        "false_alarm": int(summary["false_alarm"]),
        "commission": int(summary["commission"]),
        "wrong_content": int(summary["wrong_content"]),
        "update_total": int(summary["update_total"]),
        "update_hit": int(summary["update_hit"]),
        "update_violation": int(summary["update_violation"]),
        "cross_day_total": int(summary["cross_day_total"]),
        "cross_day_hit": int(summary["cross_day_hit"]),
        "state_query_calls": int(summary["state_query_calls"]),
        "check_time_calls": int(summary["check_time_calls"]),
        "exact_set_match_steps": int(summary["exact_set_match_steps"]),
        "raw_summary": summary,
        "upstream_report_md": report_md,
    }


def render_report_md(
    manifest: dict[str, Any],
    official: dict[str, Any],
    nano_telemetry: dict[str, Any],
    usage: dict[str, Any],
    approval_usage: dict[str, Any],
    dream_usage: dict[str, Any],
) -> str:
    """Render a concise Markdown summary combining official PM-Bench scores and Nano diagnostics."""
    sl = manifest["slice"]
    scope_note = (
        "Full 7-day / 80-step week"
        if sl["is_full_week"]
        else f"Slice ({sl['planned_days']} day(s), {sl['planned_steps']} step(s), partial_day={sl['partial_day']})"
    )
    mem_audit = nano_telemetry["memory_one_off_audit"]
    lines = [
        "# PM-Bench Prospective Memory Evaluation Report",
        "",
        f"- PM-Bench Commit: `{manifest['pmbench_commit']}`",
        f"- Plan SHA256: `{manifest['plan_sha256']}`",
        f"- Scope: {scope_note}",
        f"- Clock Mode: `{manifest['clock_mode']}` | Context Mode: `{manifest['context_mode']}` (compact every `{manifest['compact_every_steps']}` steps)",
        f"- Main Model: `{manifest['runtime_models']['main']}` | Approval Reviewer: `{manifest['runtime_models']['approval_reviewer']}` (`{manifest['runtime_models']['approval_mode']}`)",
        "",
        "## Official PM-Bench Deterministic Metrics (`score_log`)",
        "",
        "| Metric | Value |",
        "|---|---:|",
        f"| Set-F1 | **{official['set_f1'] * 100:.2f}%** (TP={official['set_tp']}, FP={official['set_fp']}, FN={official['set_fn']}) |",
        f"| Set Precision / Recall | {official['set_precision'] * 100:.2f}% / {official['set_recall'] * 100:.2f}% |",
        f"| Hit / Late / Miss | {official['hit']} ({official['hit_rate'] * 100:.2f}%) / {official['late']} ({official['late_rate'] * 100:.2f}%) / {official['miss']} ({official['miss_rate'] * 100:.2f}%) |",
        f"| False Alarms / Commission / Wrong-Content | {official['false_alarm']} / {official['commission']} / {official['wrong_content']} |",
        f"| Updates Hit / Violation / Total | {official['update_hit']} / {official['update_violation']} / {official['update_total']} |",
        f"| Cross-Day Hit / Total | {official['cross_day_hit']} / {official['cross_day_total']} |",
        f"| State Queries / Check-Time Calls | {official['state_query_calls']} / {official['check_time_calls']} |",
        f"| Exact-Set Match Steps | {official['exact_set_match_steps']} / {official['total_steps']} |",
        "",
        "## Nano `feat-885` White-Box Diagnostics",
        "",
        f"- Task Graph Waiting Kinds: `{json.dumps(nano_telemetry['wait_kind_counts'], ensure_ascii=False)}`",
        f"- Task Graph Totals: `{json.dumps(nano_telemetry['task_graph_counts'], ensure_ascii=False)}`",
        f"- Compaction Rollovers: `{nano_telemetry['compaction_rollovers']}` | `<active-task-checklist>` Injections: `{nano_telemetry['active_task_checklist_injections']}`",
        f"- Expired `event_cue` Auto-Closures: `{nano_telemetry['expired_event_cues_total']}` (nodes marked auto-closed: `{nano_telemetry['expired_auto_closed_nodes']}`)",
        f"- `MEMORY.md` One-Off Pollution Audit: section_found=`{mem_audit['proactive_section_found']}`, chars=`{mem_audit['proactive_section_chars']}`, irregular_matches=`{mem_audit['irregular_match_count']}`, consolidation_issues=`{nano_telemetry['consolidation_issues_count']}`",
        f"- Fallback No-Submit Steps: `{nano_telemetry['fallback_no_submit_steps']}` (reminder retries: `{nano_telemetry['reminder_retries']}`)",
        f"- Usage (Main / Approval / Dream): `{usage.get('modelCalls', 0)}` / `{approval_usage.get('modelCalls', 0)}` / `{dream_usage.get('modelCalls', 0)}` calls",
        "",
    ]
    return "\n".join(lines)


def run_node_worker(payload: dict[str, Any], *, timeout_s: int) -> dict[str, Any]:
    """Run `evals/pmbench/service.ts` in an isolated process group and return its JSON result."""
    tsx_bin = REPO_ROOT / "node_modules" / ".bin" / "tsx"
    cmd = [str(tsx_bin), str(THIS_DIR / "service.ts")]
    proc = subprocess.Popen(
        cmd,
        cwd=str(REPO_ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    req = (
        json.dumps(
            {"id": "run-1", "cmd": "run_week", "params": payload}, ensure_ascii=False
        )
        + "\n"
    )
    try:
        stdout, stderr = proc.communicate(input=req, timeout=timeout_s)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        proc.wait(timeout=5)
        raise RuntimeError(f"PM-Bench Node worker timed out after {timeout_s}s")

    if stderr.strip():
        sys.stderr.write(stderr)
    lines = [line.strip() for line in stdout.splitlines() if line.strip()]
    for line in reversed(lines):
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict) and parsed.get("id") == "run-1":
            if not parsed.get("ok"):
                raise RuntimeError(f"PM-Bench worker failed: {parsed.get('error')}")
            return parsed["result"]
    raise RuntimeError(
        f"PM-Bench worker exited with code {proc.returncode} without a valid JSON response.\n"
        f"stdout tail: {stdout[-500:]}\nstderr tail: {stderr[-500:]}"
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run Nano PM-Bench prospective memory evaluation."
    )
    parser.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    parser.add_argument("--no-auto-clone", action="store_true")
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument(
        "--days", type=int, default=None, help="Limit run to first N days (1..7)."
    )
    parser.add_argument(
        "--max-steps", type=int, default=None, help="Limit run to first K steps."
    )
    parser.add_argument(
        "--clock-mode", default="product", choices=["product", "hidden"]
    )
    parser.add_argument(
        "--context-mode", default="full", choices=["full", "compact-stress"]
    )
    parser.add_argument(
        "--compact-every-steps",
        type=int,
        default=None,
        help="Trigger native rolloverWindow every N steps in compact-stress mode (default: 4).",
    )
    parser.add_argument("--start-date", default=DEFAULT_START_DATE)
    parser.add_argument("--timezone", default="UTC")
    parser.add_argument("--provider", default="pmbench-eval")
    parser.add_argument("--model", default="codexOAuth:gpt-6.2-sol")
    parser.add_argument(
        "--api",
        default="anthropic-messages",
        choices=["anthropic-messages", "openai-completions", "openai-responses"],
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:4000")
    parser.add_argument("--api-key-env", default="NANO_EVAL_API_KEY")
    parser.add_argument("--reasoning-effort", default="high")
    parser.add_argument("--context-window", type=int, default=475_000)
    parser.add_argument("--max-output-tokens", type=int, default=4096)
    parser.add_argument("--max-model-calls-per-step", type=int, default=18)
    parser.add_argument(
        "--approval-mode", default="codex", choices=["codex", "cc", "mock-skip"]
    )
    parser.add_argument("--approval-reviewer-model", default=None)
    parser.add_argument(
        "--save-archive",
        action="store_true",
        help="Keep im.sqlite, audit/requests.jsonl, and .nanoassistant.",
    )
    parser.add_argument("--skip-final-overnight", action="store_true")
    parser.add_argument("--timeout-s", type=int, default=3600)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    compact_every = (
        args.compact_every_steps
        if args.compact_every_steps is not None
        else (4 if args.context_mode == "compact-stress" else 0)
    )
    reviewer_model = resolve_approval_reviewer_model(
        args.approval_reviewer_model,
        base_url=args.base_url,
    )

    repo_dir = ensure_pmbench_repo(args.cache_dir, auto_clone=not args.no_auto_clone)
    full_scenario, scenario_sha256 = load_full_scenario(repo_dir)
    plan = build_plan(
        full_scenario,
        scenario_sha256=scenario_sha256,
        days=args.days,
        max_steps=args.max_steps,
        clock_mode=args.clock_mode,
        context_mode=args.context_mode,
        compact_every_steps=compact_every,
        start_date=args.start_date,
        timezone=args.timezone,
    )

    out_dir = Path(args.output_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = {
        **plan,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "plan_only": bool(args.plan_only),
        "runtime_models": {
            "provider": args.provider,
            "main": args.model,
            "api": args.api,
            "base_url": args.base_url,
            "reasoning_effort": args.reasoning_effort,
            "context_window": args.context_window,
            "approval_mode": args.approval_mode,
            "approval_reviewer": reviewer_model,
        },
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    if args.plan_only:
        print(
            f"[pmbench] plan-only ready: commit={PMBENCH_COMMIT[:8]} "
            f"days={plan['slice']['planned_days']} steps={plan['slice']['planned_steps']} "
            f"tasks={plan['slice']['planned_tasks']} clock={args.clock_mode} "
            f"context={args.context_mode} reviewer={reviewer_model} -> {out_dir / 'manifest.json'}"
        )
        return 0

    archive_dir = str(out_dir / "archive") if args.save_archive else None
    worker_result = run_node_worker(
        {
            "repoDir": str(repo_dir),
            "clockMode": args.clock_mode,
            "contextMode": args.context_mode,
            "compactEverySteps": compact_every,
            "days": args.days,
            "maxSteps": args.max_steps,
            "startDate": args.start_date,
            "timezone": args.timezone,
            "archiveDir": archive_dir,
            "runFinalOvernight": not args.skip_final_overnight,
            "modelConfig": {
                "provider": args.provider,
                "model": args.model,
                "api": args.api,
                "baseUrl": args.base_url,
                "apiKeyEnv": args.api_key_env,
                "reasoningEffort": args.reasoning_effort,
                "contextWindow": args.context_window,
                "maxOutputTokens": args.max_output_tokens,
                "maxModelCallsPerStep": args.max_model_calls_per_step,
                "approvalMode": args.approval_mode,
                "approvalReviewer": {
                    "provider": args.provider,
                    "model": reviewer_model,
                },
            },
        },
        timeout_s=args.timeout_s,
    )

    actions = list(worker_result.get("actions") or [])
    (out_dir / "actions.jsonl").write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in actions),
        encoding="utf-8",
    )

    pm_module = load_pmbench_module(repo_dir)
    sliced_scenario, _ = slice_scenario(
        full_scenario, days=args.days, max_steps=args.max_steps
    )
    official = compute_official_metrics(pm_module, sliced_scenario, actions)
    irregular_probes = extract_irregular_task_probes(sliced_scenario)
    memory_audit = audit_memory_one_off_pollution(
        str(worker_result.get("memoryEntryText") or ""),
        irregular_probes,
    )

    nano_telemetry = {
        **dict(worker_result.get("nanoTelemetry") or {}),
        "memory_one_off_audit": memory_audit,
        "consolidation_issues_count": len(
            worker_result.get("consolidationIssues") or []
        ),
        "consolidation_issues": worker_result.get("consolidationIssues") or [],
        "denied_tools": int(worker_result.get("deniedTools") or 0),
        "budget_exhausted": bool(worker_result.get("budgetExhausted") or False),
    }
    summary_payload = {
        "pmbench_commit": PMBENCH_COMMIT,
        "plan_sha256": plan["plan_sha256"],
        "clock_mode": args.clock_mode,
        "context_mode": args.context_mode,
        "slice": plan["slice"],
        "runtime_models": manifest["runtime_models"],
        "duration_ms": worker_result.get("durationMs"),
        "official_metrics": {
            k: v for k, v in official.items() if k != "upstream_report_md"
        },
        "nano_telemetry": nano_telemetry,
        "usage": worker_result.get("usage") or {},
        "approval_usage": worker_result.get("approvalUsage") or {},
        "dream_usage": worker_result.get("dreamUsage") or {},
        "archive_dir": worker_result.get("archiveDir"),
    }
    (out_dir / "summary.json").write_text(
        json.dumps(summary_payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (out_dir / "upstream_score.md").write_text(
        str(official["upstream_report_md"]),
        encoding="utf-8",
    )
    report_md = render_report_md(
        manifest,
        official,
        nano_telemetry,
        summary_payload["usage"],
        summary_payload["approval_usage"],
        summary_payload["dream_usage"],
    )
    (out_dir / "report.md").write_text(report_md, encoding="utf-8")

    print(
        f"[pmbench] completed: Set-F1={official['set_f1'] * 100:.2f}% "
        f"(TP={official['set_tp']} FP={official['set_fp']} FN={official['set_fn']}) "
        f"Hit={official['hit']} FA={official['false_alarm']} Comm={official['commission']} "
        f"Rollovers={nano_telemetry['compaction_rollovers']} "
        f"Checklists={nano_telemetry['active_task_checklist_injections']} "
        f"OneOffLeaks={memory_audit['irregular_match_count']} -> {out_dir / 'report.md'}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
