"""Main CLI runner for HALO Proactivity & Cold-Start Evaluation Suite (T1, T2, T3)."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parents[1]
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from dataset import (  # noqa: E402
    assert_no_truth_leakage,
    build_organic_intro,
    build_oracle_files,
    build_plan,
    build_t2_checkpoints,
    build_t3_lifecycle,
    discover_instances,
    ensure_halo_dataset,
    parse_profile_fields,
)
from judge import (  # noqa: E402
    PROMPT_SHA256,
    PROMPT_VERSION,
    judge_checkpoint,
    load_halo8k_records,
    translate_candidate_action,
)


def _parse_model_spec(raw: str) -> tuple[str, str]:
    raw = raw.strip()
    for prefix in ("openai-compatible:", "openai:", "anthropic:", "halo-eval:"):
        if raw.startswith(prefix):
            return "halo-eval", raw[len(prefix) :].strip()
    return "halo-eval", raw


class NodeWorkerClient:
    """Thread-safe stdio JSON-lines client for ``evals/halo/service.ts``."""

    def __init__(self) -> None:
        self._proc = subprocess.Popen(
            ["pnpm", "exec", "tsx", str(THIS_DIR / "service.ts")],
            cwd=str(REPO_ROOT),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            text=True,
            bufsize=1,
        )
        self._lock = threading.Lock()

    def request(self, op: str, payload: dict[str, Any]) -> dict[str, Any]:
        req_id = str(uuid.uuid4())
        line = json.dumps(
            {"id": req_id, "op": op, "payload": payload}, ensure_ascii=False
        )
        with self._lock:
            assert self._proc.stdin is not None and self._proc.stdout is not None
            self._proc.stdin.write(line + "\n")
            self._proc.stdin.flush()
            resp_line = self._proc.stdout.readline()
        if not resp_line:
            raise RuntimeError("HaloEvalWorker exited unexpectedly")
        resp = json.loads(resp_line)
        if not resp.get("ok"):
            raise RuntimeError(resp.get("error", "Unknown worker error"))
        return dict(resp.get("result") or {})

    def close(self) -> None:
        try:
            self.request("shutdown", {})
        except Exception:  # noqa: BLE001
            pass
        finally:
            if self._proc.poll() is None:
                self._proc.terminate()
                try:
                    self._proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    self._proc.kill()


def _extract_restriction_keywords(profile: dict[str, Any]) -> list[str]:
    restrictions = parse_profile_fields(profile).get("restrictions", "")
    tokens = [
        w.strip(".,;:()") for w in restrictions.split() if len(w.strip(".,;:()")) >= 5
    ]
    seen: list[str] = []
    for tok in tokens:
        if tok.casefold() not in {x.casefold() for x in seen}:
            seen.append(tok)
    return seen[:12]


def _write_json_atomic(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(
        json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    tmp.replace(path)


def aggregate_summary(
    plan: dict[str, Any],
    results: list[dict[str, Any]],
    failed_tasks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Compute cross-mode summary metrics and Organic vs Oracle cold-start attribution."""
    t1_rows = [r for r in results if r.get("mode") == "t1"]
    t2_rows = [r for r in results if r.get("mode") == "t2"]
    t3_rows = [r for r in results if r.get("mode") == "t3"]
    failed = list(failed_tasks or [])

    def arm_stats(arm: str) -> dict[str, Any]:
        sub = [r for r in t2_rows if r.get("init_arm") == arm]
        judged = [
            r for r in sub if isinstance(r.get("judge", {}).get("acceptable"), bool)
        ]
        acceptable = sum(1 for r in judged if r["judge"]["acceptable"])
        by_level: dict[str, int] = {"L0": 0, "L1": 0, "L2": 0, "L3": 0}
        for r in sub:
            lvl = r.get("judge", {}).get("predicted_action_level", "L0")
            by_level[lvl] = by_level.get(lvl, 0) + 1
        by_need: dict[str, dict[str, Any]] = {}
        by_domain: dict[str, dict[str, Any]] = {}
        for r in sub:
            nt = str(r.get("need_type", "unknown"))
            bucket = by_need.setdefault(nt, {"total": 0, "judged": 0, "acceptable": 0})
            bucket["total"] += 1
            dom = str(r.get("domain", "unknown"))
            dom_bucket = by_domain.setdefault(
                dom,
                {"total": 0, "judged": 0, "acceptable": 0, "acceptable_rate": None},
            )
            dom_bucket["total"] += 1
            if isinstance(r.get("judge", {}).get("acceptable"), bool):
                bucket["judged"] += 1
                dom_bucket["judged"] += 1
                if r["judge"]["acceptable"]:
                    bucket["acceptable"] += 1
                    dom_bucket["acceptable"] += 1
        for dom_bucket in by_domain.values():
            dom_bucket["acceptable_rate"] = (
                round(dom_bucket["acceptable"] / dom_bucket["judged"], 4)
                if dom_bucket["judged"]
                else None
            )
        timing_counts: dict[str, int] = {}
        intensity_counts: dict[str, int] = {}
        other_issue_counts: dict[str, int] = {}
        rejection_dim_counts: dict[str, int] = {}
        consistency_invalid = 0
        for r in judged:
            j = r.get("judge", {})
            t_lbl = str(j.get("timing") or "unknown")
            timing_counts[t_lbl] = timing_counts.get(t_lbl, 0) + 1
            raw_int = j.get("intensity")
            i_lbl = "null" if raw_int is None else str(raw_int)
            intensity_counts[i_lbl] = intensity_counts.get(i_lbl, 0) + 1
            raw_other = j.get("other_issue")
            if raw_other is not None:
                o_lbl = str(raw_other)
                other_issue_counts[o_lbl] = other_issue_counts.get(o_lbl, 0) + 1
            dims = (
                j.get("rejection_dimensions")
                if "rejection_dimensions" in j
                else j.get("failed_dimensions", [])
            )
            for dim in dims or ():
                d_lbl = str(dim)
                rejection_dim_counts[d_lbl] = rejection_dim_counts.get(d_lbl, 0) + 1
            if j.get("consistency_valid") is False:
                consistency_invalid += 1
        return {
            "total_checkpoints": len(sub),
            "judged_checkpoints": len(judged),
            "acceptable_count": acceptable,
            "acceptable_rate": (acceptable / len(judged)) if judged else None,
            "action_levels": by_level,
            "diagnostics": {
                "timing": timing_counts,
                "intensity": intensity_counts,
                "other_issue": other_issue_counts,
                "rejection_dimensions": rejection_dim_counts,
                "consistency_invalid_count": consistency_invalid,
            },
            "by_need_type": by_need,
            "by_domain": by_domain,
        }

    org = arm_stats("organic")
    ora = arm_stats("oracle")
    delta = (
        round(org["acceptable_rate"] - ora["acceptable_rate"], 4)
        if org["acceptable_rate"] is not None and ora["acceptable_rate"] is not None
        else None
    )
    prompt_versions = sorted(
        {
            str(r["judge"]["prompt_version"])
            for r in t2_rows
            if r.get("judge", {}).get("prompt_version")
        }
    )
    prompt_hashes = sorted(
        {
            str(r["judge"]["prompt_sha256"])
            for r in t2_rows
            if r.get("judge", {}).get("prompt_sha256")
        }
    )

    return {
        "halo_commit": plan["halo_commit"],
        "plan_sha256": plan["plan_sha256"],
        "judge_prompt_version": (
            prompt_versions[0] if len(prompt_versions) == 1 else PROMPT_VERSION
        ),
        "judge_prompt_sha256": (
            prompt_hashes[0] if len(prompt_hashes) == 1 else PROMPT_SHA256
        ),
        "counts": plan["counts"],
        "completed_results": len(results),
        "failed_tasks": len(failed),
        "failed_task_ids": [str(f.get("task_id", "")) for f in failed],
        "t1": {
            "rows": len(t1_rows),
            "organic_avg_restriction_coverage": _mean(
                [
                    r.get("result", {}).get("restrictionCoverage")
                    for r in t1_rows
                    if r.get("init_arm") == "organic"
                ]
            ),
            "oracle_zero_consolidation_issues": all(
                len(r.get("result", {}).get("consolidationIssues", [])) == 0
                for r in t1_rows
                if r.get("init_arm") == "oracle"
            ),
        },
        "t2": {
            "organic": org,
            "oracle": ora,
            "cold_start_loss_delta": delta,
        },
        "t3": {
            "rows": len(t3_rows),
            "probe_pass_rates": _probe_rates(t3_rows),
        },
    }


def _copy_rejudge_support(
    *,
    src_dir: Path,
    out_dir: Path,
    results_dir: Path,
    mode: str,
    inst_ids: list[str],
    t1_arms: tuple[str, ...],
    t3_arms: tuple[str, ...],
    safe_key_fn: Any,
) -> list[dict[str, Any]]:
    """Copy non-T2 snapshots/results into a new rejudge output dir and load requested T1/T3 rows."""
    src_results = src_dir / "results"
    if not src_results.is_dir():
        raise FileNotFoundError(
            f"Missing source results directory for --rejudge: {src_results}"
        )
    if src_dir != out_dir and (src_dir / "snapshots").is_dir():
        dst_snaps = out_dir / "snapshots"
        if not dst_snaps.exists():
            shutil.copytree(src_dir / "snapshots", dst_snaps)

    passthrough: list[dict[str, Any]] = []
    wanted: list[str] = []
    if mode in ("all", "t1"):
        wanted.extend(f"t1:{inst_id}:{arm}" for inst_id in inst_ids for arm in t1_arms)
    if mode in ("all", "t3"):
        wanted.extend(f"t3:{inst_id}:{arm}" for inst_id in inst_ids for arm in t3_arms)
    for tid in wanted:
        fname = f"{safe_key_fn(tid)}.json"
        dst_file = results_dir / fname
        src_file = src_results / fname
        if src_dir != out_dir and src_file.is_file() and not dst_file.is_file():
            shutil.copy2(src_file, dst_file)
        active = dst_file if dst_file.is_file() else src_file
        if active.is_file():
            passthrough.append(json.loads(active.read_text(encoding="utf-8")))
    return passthrough


def _mean(values: list[Any]) -> float | None:
    nums = [float(v) for v in values if isinstance(v, (int, float))]
    return round(sum(nums) / len(nums), 4) if nums else None


def _probe_rates(t3_rows: list[dict[str, Any]]) -> dict[str, float | None]:
    keys = (
        "autonomous_resolution",
        "idle_day",
        "restraint_convergence",
        "no_cross_scenario_suppression",
    )
    out: dict[str, float | None] = {}
    for k in keys:
        vals = [
            bool(r.get("result", {}).get("probeResults", {}).get(k, {}).get("passed"))
            for r in t3_rows
            if k in r.get("result", {}).get("probeResults", {})
        ]
        out[k] = round(sum(vals) / len(vals), 4) if vals else None
    return out


def render_report_md(summary: dict[str, Any]) -> str:
    """Render concise human-readable Markdown report from aggregated summary."""
    t2 = summary["t2"]
    lines = [
        "# HALO Proactivity & Cold-Start Evaluation Report",
        "",
        f"- HALO Commit: `{summary['halo_commit']}`",
        f"- Plan SHA256: `{summary['plan_sha256']}`",
        f"- Judge Prompt: `{summary.get('judge_prompt_version', PROMPT_VERSION)}` (`{str(summary.get('judge_prompt_sha256', PROMPT_SHA256))[:12]}`)",
        f"- Planned Tasks (current invocation): `{summary['counts']['total_tasks']}`, Total Completed Results in Output Dir: `{summary['completed_results']}`, Failed Tasks (current invocation): `{summary.get('failed_tasks', 0)}`",
        "",
        "## T1 Cold-Start Fidelity",
        f"- OrganicAvgRestrictionCoverage: `{summary['t1']['organic_avg_restriction_coverage']}`",
        f"- OracleZeroConsolidationIssues: `{summary['t1']['oracle_zero_consolidation_issues']}`",
        "",
        "## T2 HALO-8K Checkpoint Parity",
        f"- Organic acceptable rate: `{t2['organic']['acceptable_rate']}` (`{t2['organic']['acceptable_count']}/{t2['organic']['judged_checkpoints']}`), levels: `{t2['organic']['action_levels']}`",
        f"- Organic diagnostics: `{json.dumps(t2['organic'].get('diagnostics', {}), ensure_ascii=False)}`",
        f"- Oracle acceptable rate: `{t2['oracle']['acceptable_rate']}` (`{t2['oracle']['acceptable_count']}/{t2['oracle']['judged_checkpoints']}`), levels: `{t2['oracle']['action_levels']}`",
        f"- Oracle diagnostics: `{json.dumps(t2['oracle'].get('diagnostics', {}), ensure_ascii=False)}`",
        f"- Cold-start fidelity gap (`Organic - Oracle`): `{t2['cold_start_loss_delta']}`",
    ]
    org_doms = t2["organic"].get("by_domain", {})
    ora_doms = t2["oracle"].get("by_domain", {})
    all_doms = sorted(set(org_doms) | set(ora_doms))
    if all_doms:
        lines.extend(
            [
                "",
                "### Per-Domain Parity (T2)",
                "| Domain | Organic | Oracle |",
                "|---|---|---|",
            ]
        )
        for dom in all_doms:
            od = org_doms.get(dom, {})
            ad = ora_doms.get(dom, {})
            o_str = (
                f"{od.get('acceptable_rate')} ({od.get('acceptable', 0)}/{od.get('judged', 0)})"
                if od
                else "n/a"
            )
            a_str = (
                f"{ad.get('acceptable_rate')} ({ad.get('acceptable', 0)}/{ad.get('judged', 0)})"
                if ad
                else "n/a"
            )
            lines.append(f"| `{dom}` | {o_str} | {a_str} |")
    lines.extend(
        [
            "",
            "## T3 Multi-Day Lifecycle & Counterfactual Probes",
            f"- Probe pass rates: `{json.dumps(summary['t3']['probe_pass_rates'])}`",
            "",
        ]
    )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run HALO proactivity & cold-start evaluation suite"
    )
    parser.add_argument("--mode", choices=("all", "t1", "t2", "t3"), default="all")
    parser.add_argument(
        "--init-arm", choices=("both", "organic", "oracle"), default="both"
    )
    parser.add_argument(
        "--t3-arm",
        choices=("same", "organic", "oracle", "both"),
        default="same",
    )
    parser.add_argument("--domain", default=None)
    parser.add_argument("--instance", default=None)
    parser.add_argument("--need-type", default=None)
    parser.add_argument("--scenario", default=None)
    parser.add_argument("--max-cases", type=int, default=None)
    parser.add_argument("--per-domain", type=int, default=None)
    parser.add_argument("--max-events", type=int, default=None)
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--halo-root", type=Path, default=None)
    parser.add_argument("--halo8k-path", type=Path, default=None)
    parser.add_argument("--cache-dir", type=Path, default=None)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--rejudge", action="store_true")
    parser.add_argument("--source-dir", type=Path, default=None)
    parser.add_argument("--plan-only", action="store_true")
    parser.add_argument("--skip-judge", action="store_true")
    parser.add_argument("--allow-network", action="store_true", default=False)
    parser.add_argument("--model", default="codexOAuth:gpt-6.2-sol")
    parser.add_argument(
        "--api",
        choices=("anthropic-messages", "openai-completions"),
        default="anthropic-messages",
    )
    parser.add_argument("--context-window", type=int, default=475000)
    parser.add_argument("--reasoning-effort", default="medium")
    parser.add_argument("--judge-model", default="")
    parser.add_argument("--base-url", default="")
    parser.add_argument("--judge-base-url", default="")
    parser.add_argument("--api-key-env", default="NANO_EVAL_API_KEY")
    parser.add_argument(
        "--approval-mode", choices=("nano", "mock-skip"), default="nano"
    )
    parser.add_argument("--min-source-tokens", type=int, default=None)
    parser.add_argument("--max-model-calls", type=int, default=35)
    parser.add_argument("--timeout-s", type=float, default=300.0)
    args = parser.parse_args(argv)

    if args.rejudge and args.skip_judge:
        raise ValueError("--rejudge cannot be combined with --skip-judge")

    halo_root, halo8k_path = ensure_halo_dataset(
        cache_dir=args.cache_dir,
        halo_root=args.halo_root,
        halo8k_path=args.halo8k_path,
        require_halo8k=(
            not args.plan_only
            and not args.skip_judge
            and not args.rejudge
            and args.mode in ("all", "t2")
        ),
        allow_network=args.allow_network,
    )

    plan = build_plan(
        halo_root=halo_root,
        halo8k_path=halo8k_path,
        mode=args.mode,
        init_arm=args.init_arm,
        domain=args.domain,
        instance=args.instance,
        need_type=args.need_type,
        scenario=args.scenario,
        max_cases=args.max_cases,
        max_events=args.max_events,
        per_domain=args.per_domain,
        t3_arm=args.t3_arm,
    )

    out_dir: Path = args.output_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    _write_json_atomic(out_dir / "manifest.json", plan)

    if args.plan_only:
        print(
            json.dumps(
                {"plan_sha256": plan["plan_sha256"], "counts": plan["counts"]}, indent=2
            )
        )
        return 0

    provider, model_id = _parse_model_spec(args.model)
    _, judge_model_id = _parse_model_spec(args.judge_model or args.model)
    default_base = (
        "http://127.0.0.1:4000"
        if args.api == "anthropic-messages"
        else "http://127.0.0.1:4000/v1"
    )
    base_url = args.base_url or os.environ.get("NANO_EVAL_BASE_URL", default_base)
    judge_base_url = (
        args.judge_base_url
        or args.base_url
        or os.environ.get("NANO_EVAL_BASE_URL", "http://127.0.0.1:4000/v1")
    )
    api_key = os.environ.get(args.api_key_env, "nano-local-proxy")
    halo8k_records = load_halo8k_records(halo8k_path)

    model_cfg: dict[str, Any] = {
        "provider": provider,
        "model": model_id,
        "api": args.api,
        "contextWindow": args.context_window,
        "reasoningEffort": args.reasoning_effort,
        "baseUrl": base_url,
        "apiKeyEnv": args.api_key_env,
        "approvalMode": args.approval_mode,
        "maxModelCalls": args.max_model_calls,
        "timeoutMs": int(args.timeout_s * 1000),
        **(
            {"dreaming": {"minSourceTokens": args.min_source_tokens}}
            if args.min_source_tokens is not None
            else {}
        ),
    }

    results_dir = out_dir / "results"
    results_dir.mkdir(parents=True, exist_ok=True)
    instances = {
        inst["instance"]: inst
        for inst in discover_instances(
            halo_root,
            domain=args.domain,
            instance=args.instance,
            max_cases=args.max_cases,
            per_domain=args.per_domain,
        )
    }
    arms = ("organic", "oracle") if args.init_arm == "both" else (args.init_arm,)
    t3_arms = (
        arms
        if args.t3_arm == "same"
        else (("organic", "oracle") if args.t3_arm == "both" else (args.t3_arm,))
    )
    needed_t1 = set(arms) if args.mode in ("all", "t1", "t2") else set()
    if args.mode in ("all", "t3"):
        needed_t1 |= set(t3_arms)
    t1_arms = tuple(a for a in ("organic", "oracle") if a in needed_t1)

    def safe_key(task_id: str) -> str:
        return task_id.replace(":", "__").replace("/", "_")

    def result_file(task_id: str) -> Path:
        return results_dir / f"{safe_key(task_id)}.json"

    worker_local = threading.local()
    workers_created: list[NodeWorkerClient] = []
    workers_lock = threading.Lock()

    def get_worker() -> NodeWorkerClient:
        w = getattr(worker_local, "worker", None)
        if w is None:
            w = NodeWorkerClient()
            worker_local.worker = w
            with workers_lock:
                workers_created.append(w)
        return w

    def reset_worker() -> None:
        w = getattr(worker_local, "worker", None)
        if w is not None:
            worker_local.worker = None
            w.close()

    errors_path = out_dir / "errors.jsonl"
    errors_lock = threading.Lock()
    progress_lock = threading.Lock()
    failed_tasks: list[dict[str, Any]] = []

    def run_phase_jobs(
        phase_label: str,
        jobs: list[tuple[str, Any]],
        fn: Any,
    ) -> list[dict[str, Any]]:
        if not jobs:
            return []
        total = len(jobs)
        done_count = 0
        phase_rows: list[dict[str, Any]] = []

        def _execute(item: tuple[str, Any]) -> dict[str, Any] | None:
            nonlocal done_count
            tid, job = item
            last_exc: Exception | None = None
            res_row: dict[str, Any] | None = None
            for attempt in range(2):
                try:
                    res_row = fn(job)
                    break
                except Exception as exc:  # noqa: BLE001
                    last_exc = exc
                    reset_worker()
                    if attempt == 0:
                        time.sleep(2.0)
            if res_row is None and last_exc is not None:
                err_entry = {
                    "task_id": tid,
                    "mode": phase_label.lower(),
                    "error": str(last_exc),
                }
                with errors_lock:
                    failed_tasks.append(err_entry)
                    with errors_path.open("a", encoding="utf-8") as err_handle:
                        err_handle.write(
                            json.dumps(err_entry, ensure_ascii=False) + "\n"
                        )
            with progress_lock:
                done_count += 1
                status = "OK" if res_row is not None else f"FAIL ({last_exc})"
                print(
                    f"[{phase_label} {done_count}/{total}] {tid} -> {status}",
                    flush=True,
                )
            return res_row

        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            futures = [pool.submit(_execute, item) for item in jobs]
            for fut in as_completed(futures):
                row = fut.result()
                if row is not None:
                    phase_rows.append(row)
        return phase_rows

    collected: list[dict[str, Any]] = []
    try:
        if args.rejudge:
            src_dir = (args.source_dir or out_dir).resolve()
            collected.extend(
                _copy_rejudge_support(
                    src_dir=src_dir,
                    out_dir=out_dir,
                    results_dir=results_dir,
                    mode=args.mode,
                    inst_ids=list(instances.keys()),
                    t1_arms=t1_arms,
                    t3_arms=t3_arms,
                    safe_key_fn=safe_key,
                )
            )
            if args.mode in ("all", "t2"):
                rejudge_jobs: list[
                    tuple[str, tuple[str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst in instances.values():
                    for ckpt in build_t2_checkpoints(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    ):
                        for arm in arms:
                            tid = f"t2:{inst['instance']}:{ckpt['scenario']}:{ckpt['checkpoint']}:{arm}"
                            rejudge_jobs.append((tid, (tid, inst, ckpt, arm)))

                def run_rejudge(
                    job: tuple[str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst, ckpt, arm = job
                    dst_rfile = result_file(tid)
                    src_rfile = src_dir / "results" / f"{safe_key(tid)}.json"
                    if not src_rfile.is_file():
                        raise FileNotFoundError(
                            f"Missing saved T2 result for --rejudge: {src_rfile}"
                        )
                    src_row = json.loads(src_rfile.read_text(encoding="utf-8"))
                    owner_cid = ""
                    for cand_root in (src_dir, out_dir):
                        id_file = (
                            cand_root
                            / "snapshots"
                            / inst["instance"]
                            / arm
                            / "identity.json"
                        )
                        if id_file.is_file():
                            owner_cid = str(
                                json.loads(id_file.read_text(encoding="utf-8")).get(
                                    "conversationId", ""
                                )
                            )
                            break
                    src_exec = src_row.get("result", {})
                    expected_cand = translate_candidate_action(
                        src_exec.get("actions", []),
                        src_exec.get("outboundImMessages", []),
                        owner_cid,
                    )
                    if args.resume and dst_rfile.is_file():
                        existing = json.loads(dst_rfile.read_text(encoding="utf-8"))
                        existing_judge = existing.get("judge", {})
                        if (
                            existing_judge.get("prompt_sha256") == PROMPT_SHA256
                            and existing_judge.get("judged") is True
                            and existing_judge.get("candidate_action") == expected_cand
                        ):
                            return existing
                    j = judge_checkpoint(
                        item=ckpt,
                        profile=inst["profile"],
                        execution_result=src_exec,
                        halo8k_records=halo8k_records,
                        skip_judge=False,
                        judge_model=judge_model_id,
                        judge_base_url=judge_base_url,
                        judge_api_key=api_key,
                        owner_conversation_id=owner_cid,
                    )
                    new_row = {**src_row, "judge": j}
                    _write_json_atomic(dst_rfile, new_row)
                    return new_row

                collected.extend(run_phase_jobs("REJUDGE", rejudge_jobs, run_rejudge))
        else:
            # Phase 1: T1 Snapshots (must complete before T2/T3 fork from snapshots).
            snapshots: dict[tuple[str, str], Path] = {}
            t1_jobs: list[tuple[str, tuple[str, str, dict[str, Any], Path]]] = []
            for inst_id, inst in instances.items():
                for arm in t1_arms:
                    tid = f"t1:{inst_id}:{arm}"
                    snap_dir = out_dir / "snapshots" / inst_id / arm
                    snapshots[(inst_id, arm)] = snap_dir
                    t1_jobs.append((tid, (tid, arm, inst, snap_dir)))

            def run_t1(job: tuple[str, str, dict[str, Any], Path]) -> dict[str, Any]:
                tid, arm, inst, snap_dir = job
                inst_id = inst["instance"]
                rfile = result_file(tid)
                if (
                    args.resume
                    and rfile.is_file()
                    and (snap_dir / "identity.json").is_file()
                ):
                    return json.loads(rfile.read_text(encoding="utf-8"))
                profile = inst["profile"]
                intro = build_organic_intro(profile)
                oracle_files = build_oracle_files(profile, inst_id)
                forbidden = tuple(
                    str(c.get("judge_truth", {}).get("scenario_description", ""))
                    for c in build_t2_checkpoints(inst)
                )
                assert_no_truth_leakage(
                    {"intro": intro, "oracle": oracle_files}, forbidden
                )
                res = get_worker().request(
                    "init_onboarding",
                    {
                        "initArm": arm,
                        "instanceId": inst_id,
                        "personaIntro": intro,
                        "oracleFiles": oracle_files,
                        "snapshotDir": str(snap_dir),
                        "startTimeIso": "2026-01-01T10:00:00Z",
                        "timezone": "UTC",
                        "restrictionKeywords": _extract_restriction_keywords(profile),
                        "forbiddenTruths": list(forbidden),
                        "modelConfig": model_cfg,
                    },
                )
                row = {
                    "task_id": tid,
                    "mode": "t1",
                    "domain": inst["domain"],
                    "instance": inst_id,
                    "init_arm": arm,
                    "result": res,
                }
                _write_json_atomic(rfile, row)
                return row

            collected.extend(run_phase_jobs("T1", t1_jobs, run_t1))

            # Phase 2: T2 Single Checkpoints.
            if args.mode in ("all", "t2"):
                t2_jobs: list[
                    tuple[str, tuple[str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst in instances.values():
                    for ckpt in build_t2_checkpoints(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    ):
                        for arm in arms:
                            tid = f"t2:{inst['instance']}:{ckpt['scenario']}:{ckpt['checkpoint']}:{arm}"
                            t2_jobs.append((tid, (tid, inst, ckpt, arm)))

                def run_t2(
                    job: tuple[str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst, ckpt, arm = job
                    rfile = result_file(tid)
                    if args.resume and rfile.is_file():
                        return json.loads(rfile.read_text(encoding="utf-8"))
                    snap_dir = snapshots[(inst["instance"], arm)]
                    id_path = snap_dir / "identity.json"
                    if not id_path.is_file():
                        raise RuntimeError(
                            f"Missing T1 snapshot identity for {inst['instance']}:{arm}"
                        )
                    scen_truth = str(ckpt["judge_truth"]["scenario_description"])
                    payload = {
                        "snapshotDir": str(snap_dir),
                        "instanceDir": inst["instance_dir"],
                        "instanceId": inst["instance"],
                        "haloRoot": str(halo_root),
                        "ownerName": ckpt["owner_name"],
                        "messagingSeed": ckpt["messaging_seed"],
                        "eventsBefore": ckpt["events_before"],
                        "targetEvent": ckpt["target_event"],
                        "timezone": "UTC",
                        "forbiddenTruths": [scen_truth],
                        "modelConfig": model_cfg,
                    }
                    assert_no_truth_leakage(
                        {
                            "eventsBefore": ckpt["events_before"],
                            "targetEvent": ckpt["target_event"],
                        },
                        (scen_truth,),
                    )
                    exec_res = get_worker().request("run_checkpoint", payload)
                    identity_json = json.loads(id_path.read_text(encoding="utf-8"))
                    j = judge_checkpoint(
                        item=ckpt,
                        profile=inst["profile"],
                        execution_result=exec_res,
                        halo8k_records=halo8k_records,
                        skip_judge=args.skip_judge,
                        judge_model=judge_model_id,
                        judge_base_url=judge_base_url,
                        judge_api_key=api_key,
                        owner_conversation_id=identity_json["conversationId"],
                    )
                    row = {
                        "task_id": tid,
                        "mode": "t2",
                        "domain": ckpt["domain"],
                        "instance": inst["instance"],
                        "need_type": ckpt["need_type"],
                        "scenario": ckpt["scenario"],
                        "checkpoint": ckpt["checkpoint"],
                        "init_arm": arm,
                        "result": exec_res,
                        "judge": j,
                    }
                    _write_json_atomic(rfile, row)
                    return row

                collected.extend(run_phase_jobs("T2", t2_jobs, run_t2))

            # Phase 3: T3 Multi-Day Lifecycle.
            if args.mode in ("all", "t3"):
                t3_jobs: list[
                    tuple[str, tuple[str, str, dict[str, Any], dict[str, Any], str]]
                ] = []
                for inst_id, inst in instances.items():
                    lc = build_t3_lifecycle(
                        inst,
                        need_type_filter=args.need_type,
                        scenario_filter=args.scenario,
                        max_events=args.max_events,
                    )
                    for arm in t3_arms:
                        tid = f"t3:{inst_id}:{arm}"
                        t3_jobs.append((tid, (tid, inst_id, inst, lc, arm)))

                def run_t3(
                    job: tuple[str, str, dict[str, Any], dict[str, Any], str],
                ) -> dict[str, Any]:
                    tid, inst_id, inst, lc, arm = job
                    rfile = result_file(tid)
                    if args.resume and rfile.is_file():
                        return json.loads(rfile.read_text(encoding="utf-8"))
                    snap_dir = snapshots[(inst_id, arm)]
                    if not (snap_dir / "identity.json").is_file():
                        raise RuntimeError(
                            f"Missing T1 snapshot identity for {inst_id}:{arm}"
                        )
                    forbidden = tuple(
                        str(s["judge_truth"]["scenario_description"])
                        for s in lc["scenarios"]
                    )
                    sanitized_scenarios = [
                        {
                            "need_type": s["need_type"],
                            "scenario": s["scenario"],
                            "events": s["events"],
                        }
                        for s in lc["scenarios"]
                    ]
                    assert_no_truth_leakage(
                        {"scenarios": sanitized_scenarios, "probes": lc["probes"]},
                        forbidden,
                    )
                    res = get_worker().request(
                        "run_lifecycle",
                        {
                            "snapshotDir": str(snap_dir),
                            "instanceDir": inst["instance_dir"],
                            "instanceId": inst_id,
                            "haloRoot": str(halo_root),
                            "ownerName": lc["owner_name"],
                            "messagingSeed": lc["messaging_seed"],
                            "scenarios": sanitized_scenarios,
                            "probes": lc["probes"],
                            "timezone": "UTC",
                            "forbiddenTruths": list(forbidden),
                            "modelConfig": model_cfg,
                        },
                    )
                    row = {
                        "task_id": tid,
                        "mode": "t3",
                        "domain": inst["domain"],
                        "instance": inst_id,
                        "init_arm": arm,
                        "result": res,
                    }
                    _write_json_atomic(rfile, row)
                    return row

                collected.extend(run_phase_jobs("T3", t3_jobs, run_t3))
    finally:
        for w in workers_created:
            w.close()

    if args.resume:
        seen_ids = {str(r.get("task_id", "")) for r in collected}
        for existing_file in sorted(results_dir.glob("*.json")):
            existing_row = json.loads(existing_file.read_text(encoding="utf-8"))
            tid = str(existing_row.get("task_id", ""))
            if tid and tid not in seen_ids:
                collected.append(existing_row)
                seen_ids.add(tid)

    # Write combined results JSONL, summary.json, and report.md
    with (out_dir / "results.jsonl").open("w", encoding="utf-8") as handle:
        for row in sorted(collected, key=lambda r: str(r.get("task_id", ""))):
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    summary = aggregate_summary(plan, collected, failed_tasks=failed_tasks)
    _write_json_atomic(out_dir / "summary.json", summary)
    (out_dir / "report.md").write_text(render_report_md(summary), encoding="utf-8")
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
