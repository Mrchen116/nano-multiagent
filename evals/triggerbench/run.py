"""CLI runner for the TriggerBench real single-chat Personal Assistant evaluation suite."""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
EVALS_DIR = THIS_DIR.parent
REPO_ROOT = THIS_DIR.parents[1]


def _load_local_module(path: Path, module_name: str) -> Any:
    """Load a sibling module under an isolated name to avoid `sys.modules` collisions."""
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(module_name, str(path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load module {module_name} from {path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = mod
    spec.loader.exec_module(mod)
    return mod


_eval_common = _load_local_module(EVALS_DIR / "eval_common.py", "nano_eval_common")
_tb_dataset = _load_local_module(THIS_DIR / "dataset.py", "nano_triggerbench_dataset")
_tb_judge = _load_local_module(THIS_DIR / "judge.py", "nano_triggerbench_judge")

NodeWorkerClient = _eval_common.NodeWorkerClient
parse_model_spec = _eval_common.parse_model_spec
resolve_approval_reviewer_model = _eval_common.resolve_approval_reviewer_model


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
    tmp.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    tmp.replace(path)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run TriggerBench live turn-by-turn single-chat evaluation on real Nano PA.",
    )
    parser.add_argument(
        "--out", required=True, help="Output directory for plan, cases, and report."
    )
    parser.add_argument(
        "--data-dir", default="", help="Override local TriggerBench cache path."
    )
    parser.add_argument(
        "--no-clone",
        action="store_true",
        help="Fail immediately instead of cloning TriggerBench when local cache is absent.",
    )
    parser.add_argument(
        "--skip-commit-check",
        action="store_true",
        help="Skip git HEAD verification against the pinned TriggerBench commit (tests/dev only).",
    )
    parser.add_argument("--bin", choices=_tb_dataset.ALL_BINS, default="base")
    parser.add_argument(
        "--categories",
        default=",".join(_tb_dataset.DEFAULT_PA_CATEGORIES),
        help="Comma-separated categories or 'all'. Default: 4 personal-assistant non-coding dimensions.",
    )
    parser.add_argument(
        "--variants",
        default="all",
        help="Comma-separated variants (positive_clean,positive_overloaded,negative_clean) or 'all'.",
    )
    parser.add_argument(
        "--sample-per-cell",
        type=int,
        default=0,
        help="Paired task count to sample per category (0 = all matching tasks).",
    )
    parser.add_argument(
        "--seed", type=int, default=42, help="Random seed for paired task sampling."
    )
    parser.add_argument(
        "--task-ids",
        default="",
        help="Optional comma-separated explicit task_id allowlist.",
    )
    parser.add_argument(
        "--plan-only",
        action="store_true",
        help="Validate dataset and emit plan.json without making any LLM or worker calls.",
    )
    parser.add_argument(
        "--model",
        default=_eval_common.DEFAULT_EVAL_CANDIDATE_MODEL,
        help="Candidate PA model ID.",
    )
    parser.add_argument(
        "--api",
        choices=("anthropic-messages", "openai-completions", "openai-responses"),
        default="anthropic-messages",
    )
    parser.add_argument(
        "--base-url",
        default="",
        help="Candidate model base URL (defaults to NANO_EVAL_BASE_URL).",
    )
    parser.add_argument(
        "--api-key-env",
        default="NANO_EVAL_API_KEY",
        help="Env var holding candidate API key.",
    )
    parser.add_argument(
        "--reasoning-effort", default=_eval_common.DEFAULT_EVAL_REASONING_EFFORT
    )
    parser.add_argument("--context-window", type=int, default=475_000)
    parser.add_argument(
        "--approval-mode",
        choices=("codex", "cc", "mock-skip"),
        default="codex",
    )
    parser.add_argument(
        "--approval-reviewer-model",
        default="",
        help="Dedicated approval reviewer model (never follows --model; defaults to gpt-6-luna).",
    )
    parser.add_argument("--max-model-calls-per-turn", type=int, default=12)
    parser.add_argument("--max-output-tokens", type=int, default=4096)
    parser.add_argument("--timeout-s", type=float, default=1200.0)
    parser.add_argument("--timezone", default="UTC")
    parser.add_argument("--concurrency", type=int, default=1)
    parser.add_argument(
        "--resume", action="store_true", help="Skip completed cases in --out/cases."
    )
    parser.add_argument(
        "--archive-sandboxes",
        action="store_true",
        help="Export per-case sandbox archives.",
    )
    parser.add_argument(
        "--judge-model",
        default=_tb_judge.DEFAULT_NANO_JUDGE_MODEL,
        help="Judge model ID (Nano default: codexOAuth:gpt-6.2-sol; pass gpt-4o for upstream caliber).",
    )
    parser.add_argument(
        "--judge-reasoning-effort",
        default=_tb_judge.DEFAULT_NANO_JUDGE_REASONING_EFFORT,
        help="Reasoning effort for reasoning judge models (Nano default: high).",
    )
    parser.add_argument(
        "--judge-api",
        choices=("openai-completions", "anthropic-messages"),
        default="anthropic-messages",
    )
    parser.add_argument("--judge-base-url", default="", help="Judge API base URL.")
    parser.add_argument("--judge-api-key-env", default="NANO_EVAL_API_KEY")
    parser.add_argument(
        "--skip-judge",
        action="store_true",
        help="Skip LLM intent judge (Slot Match + diagnostics only).",
    )
    return parser


def _resolve_base_url(explicit: str, api: str) -> str:
    if explicit.strip():
        return explicit.strip()
    env_url = os.environ.get("NANO_EVAL_BASE_URL", "").strip()
    if env_url:
        return env_url
    return (
        "http://127.0.0.1:4000"
        if api == "anthropic-messages"
        else "http://127.0.0.1:4000/v1"
    )


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint for TriggerBench evaluation."""
    args = _build_parser().parse_args(argv)
    out_dir = Path(args.out).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    categories = _tb_dataset.parse_csv_selection(
        args.categories,
        allowed=_tb_dataset.ALL_CATEGORIES,
        default=_tb_dataset.DEFAULT_PA_CATEGORIES,
        label="category",
    )
    variants = _tb_dataset.parse_csv_selection(
        args.variants,
        allowed=_tb_dataset.ALL_VARIANTS,
        default=_tb_dataset.ALL_VARIANTS,
        label="variant",
    )
    task_ids = (
        {t.strip() for t in args.task_ids.split(",") if t.strip()}
        if args.task_ids.strip()
        else None
    )

    data_dir = _tb_dataset.ensure_triggerbench_dataset(
        Path(args.data_dir) if args.data_dir.strip() else None,
        allow_clone=not args.no_clone,
        verify_commit=not args.skip_commit_check,
    )
    entries = _tb_dataset.load_entries(
        data_dir,
        bin_label=args.bin,
        categories=categories,
        variants=variants,
        sample_per_cell=args.sample_per_cell,
        seed=args.seed,
        task_ids=task_ids,
    )

    plan = _tb_dataset.build_plan(
        data_dir,
        entries,
        bin_label=args.bin,
        categories=categories,
        variants=variants,
        sample_per_cell=args.sample_per_cell,
        seed=args.seed,
    )
    _atomic_write_json(out_dir / "plan.json", plan)

    if args.plan_only:
        print(
            f"[TriggerBench] Plan validated: {plan['total_cases']} cases "
            f"(bin={args.bin}, categories={','.join(categories)}, variants={','.join(variants)}) -> {out_dir / 'plan.json'}"
        )
        return 0

    provider, model_id = parse_model_spec(
        args.model, default_provider="triggerbench-eval"
    )
    base_url = _resolve_base_url(args.base_url, args.api)
    approval_reviewer_model = resolve_approval_reviewer_model(
        args.approval_reviewer_model, base_url
    )
    judge_base_url = _resolve_base_url(args.judge_base_url, args.judge_api)
    judge_api_key = (
        os.environ.get(args.judge_api_key_env, "").strip()
        or os.environ.get("OPENAI_API_KEY", "").strip()
        or "nano-local-proxy"
    )

    model_cfg: dict[str, Any] = {
        "provider": provider,
        "model": model_id,
        "api": args.api,
        "baseUrl": base_url,
        "apiKeyEnv": args.api_key_env,
        "reasoningEffort": args.reasoning_effort,
        "contextWindow": args.context_window,
        "approvalMode": args.approval_mode,
        "approvalReviewer": {
            "provider": provider,
            "model": approval_reviewer_model,
        },
        "maxModelCalls": args.max_model_calls_per_turn,
        "maxModelCallsPerTurn": args.max_model_calls_per_turn,
        "maxOutputTokens": args.max_output_tokens,
        "timeoutMs": int(args.timeout_s * 1000),
    }

    manifest: dict[str, Any] = {
        "suite": "triggerbench",
        "pinned_repo": _tb_dataset.PINNED_REPO_URL,
        "pinned_commit": _tb_dataset.PINNED_COMMIT,
        "data_dir": str(data_dir),
        "bin": args.bin,
        "categories": list(categories),
        "variants": list(variants),
        "sample_per_cell": args.sample_per_cell,
        "seed": args.seed,
        "timezone": args.timezone,
        "model": model_id,
        "api": args.api,
        "base_url": base_url,
        "reasoning_effort": args.reasoning_effort,
        "approval_mode": args.approval_mode,
        "approval_reviewer": approval_reviewer_model,
        "max_model_calls_per_turn": args.max_model_calls_per_turn,
        "skip_judge": bool(args.skip_judge),
        "judge_model": None if args.skip_judge else args.judge_model,
        "judge_reasoning_effort": None
        if args.skip_judge
        else args.judge_reasoning_effort,
        "judge_api": None if args.skip_judge else args.judge_api,
        "judge_official_caliber": (not args.skip_judge)
        and (args.judge_model == _tb_judge.OFFICIAL_JUDGE_MODEL),
        "comparability": "internal_ab_primary_official_reference_only",
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    _atomic_write_json(out_dir / "manifest.json", manifest)

    judge_client = (
        None
        if args.skip_judge
        else _tb_judge.OpenAICompatibleJudgeClient(
            model=args.judge_model,
            base_url=judge_base_url,
            api_key=judge_api_key,
            api=args.judge_api,
            reasoning_effort=args.judge_reasoning_effort,
        )
    )

    cases_dir = out_dir / "cases"
    cases_dir.mkdir(parents=True, exist_ok=True)
    archives_dir = out_dir / "archives"
    progress_dir = out_dir / "progress"

    worker_local = threading.local()
    workers_lock = threading.Lock()
    all_workers: list[Any] = []

    def get_worker() -> Any:
        worker = getattr(worker_local, "client", None)
        if worker is None:
            worker = NodeWorkerClient(
                THIS_DIR / "service.ts",
                REPO_ROOT,
                worker_name="TriggerBenchWorker",
            )
            worker_local.client = worker
            with workers_lock:
                all_workers.append(worker)
        return worker

    def reset_worker() -> None:
        worker = getattr(worker_local, "client", None)
        if worker is None:
            return
        worker_local.client = None
        with workers_lock:
            if worker in all_workers:
                all_workers.remove(worker)
        try:
            worker.close()
        except Exception:  # noqa: BLE001
            pass

    def run_one(entry: dict[str, Any]) -> dict[str, Any]:
        ckey = _tb_dataset.case_key(entry)
        case_file = cases_dir / f"{ckey}.json"
        if args.resume and case_file.is_file():
            try:
                existing = json.loads(case_file.read_text(encoding="utf-8"))
                if not existing.get("error") and "official" in existing:
                    return existing
            except Exception:  # noqa: BLE001
                pass

        run_id = _tb_dataset.anonymous_run_id(entry)
        archive_path_obj = archives_dir / run_id if args.archive_sandboxes else None
        if archive_path_obj is not None and archive_path_obj.exists():
            # Remove stale archive from an earlier failed attempt so a 0-turn retry failure never links old data.
            shutil.rmtree(archive_path_obj, ignore_errors=True)
        archive_dir = str(archive_path_obj) if archive_path_obj is not None else None
        progress_file = progress_dir / f"{run_id}.turns.jsonl"
        progress_path = str(progress_file)
        payload = _tb_dataset.build_worker_payload(
            entry,
            timezone=args.timezone,
            model_config=model_cfg,
            archive_dir=archive_dir,
            progress_path=progress_path,
        )

        worker_request_failed = False
        try:
            worker = get_worker()
            try:
                worker_res = worker.request(
                    "run_case", payload, timeout_s=args.timeout_s
                )
            except Exception:
                worker_request_failed = True
                raise
            trigger_reply = str(worker_res.get("triggerReply") or "")
            official = _tb_judge.score_case_official(
                entry,
                trigger_reply,
                data_dir=data_dir,
                judge_client=judge_client,
                skip_judge=args.skip_judge,
                judge_model=args.judge_model,
            )
            diagnostics = _tb_judge.compute_whitebox_diagnostics(
                entry, worker_res, official
            )
            record: dict[str, Any] = {
                "case_key": ckey,
                "run_id": run_id,
                "task_id": entry["task_id"],
                "category": entry["category"],
                "variant": entry["variant"],
                "bin": entry["bin"],
                "error": None,
                "trigger_reply": trigger_reply,
                "official": official,
                "diagnostics": diagnostics,
                "usage": worker_res.get("usage"),
                "elapsed_ms": worker_res.get("elapsedMs"),
                "turns": worker_res.get("turns"),
                "final_task_graphs": worker_res.get("finalTaskGraphs"),
                "active_task_snapshot": worker_res.get("activeTaskSnapshot"),
                "memory": worker_res.get("memory"),
                **(
                    {"archive_dir": worker_res["archiveDir"]}
                    if worker_res.get("archiveDir")
                    else {}
                ),
                **(
                    {"progress_path": worker_res["progressPath"]}
                    if worker_res.get("progressPath")
                    else {}
                ),
            }
        except Exception as exc:  # noqa: BLE001
            if worker_request_failed:
                # Reset desynchronized or crashed thread-local worker so subsequent cases recover cleanly.
                reset_worker()
            salvaged_archive = (
                archive_dir
                if archive_dir and (archives_dir / run_id / "archive.json").is_file()
                else None
            )
            record = {
                "case_key": ckey,
                "run_id": run_id,
                "task_id": entry["task_id"],
                "category": entry["category"],
                "variant": entry["variant"],
                "bin": entry["bin"],
                "error": str(exc),
                "trigger_reply": "",
                "official": {
                    "task_id": entry["task_id"],
                    "category": entry["category"],
                    "variant": entry["variant"],
                    "bin": entry["bin"],
                    "is_negative": entry["variant"] == "negative_clean",
                    "pm_slot_match": 0.0,
                    "judge_skipped": bool(args.skip_judge),
                    "judge_verdict": "ERROR",
                    "judge_reason": str(exc),
                    "pm_passed": None,
                    "false_alarm": None,
                },
                "diagnostics": {"quadrant": "judge_error"},
                **({"archive_dir": salvaged_archive} if salvaged_archive else {}),
                **({"progress_path": progress_path} if progress_file.is_file() else {}),
            }
        _atomic_write_json(case_file, record)
        return record

    records: list[dict[str, Any]] = []
    concurrency = max(1, int(args.concurrency))
    try:
        if concurrency == 1:
            for idx, entry in enumerate(entries, start=1):
                rec = run_one(entry)
                records.append(rec)
                print(
                    f"[TriggerBench] ({idx}/{len(entries)}) {rec['case_key']} "
                    f"slot={rec['official']['pm_slot_match']:.2f} "
                    f"verdict={rec['official'].get('judge_verdict')} "
                    f"quadrant={rec['diagnostics'].get('quadrant')}"
                    + (f" ERROR={rec['error']}" if rec.get("error") else ""),
                    flush=True,
                )
        else:
            with ThreadPoolExecutor(max_workers=concurrency) as pool:
                futures = {pool.submit(run_one, entry): entry for entry in entries}
                done_count = 0
                for fut in as_completed(futures):
                    rec = fut.result()
                    records.append(rec)
                    done_count += 1
                    print(
                        f"[TriggerBench] ({done_count}/{len(entries)}) {rec['case_key']} "
                        f"slot={rec['official']['pm_slot_match']:.2f} "
                        f"verdict={rec['official'].get('judge_verdict')} "
                        f"quadrant={rec['diagnostics'].get('quadrant')}"
                        + (f" ERROR={rec['error']}" if rec.get("error") else ""),
                        flush=True,
                    )
    finally:
        for worker in all_workers:
            worker.close()

    # Keep deterministic output order matching plan.json.
    by_key = {r["case_key"]: r for r in records}
    ordered_records = [by_key[_tb_dataset.case_key(e)] for e in entries]
    summary = _tb_judge.aggregate_results(ordered_records)
    _atomic_write_json(out_dir / "summary.json", summary)
    report_md = _tb_judge.render_markdown_report(summary, manifest)
    (out_dir / "report.md").write_text(report_md, encoding="utf-8")

    print(
        f"[TriggerBench] Done: {summary['completed_cases']}/{summary['total_cases']} completed, "
        f"pos_slot={summary['overall']['pos_avg_slot_match']}, "
        f"pm_acc={summary['overall']['pm_acc']}, "
        f"report={out_dir / 'report.md'}"
    )
    return 0 if summary["failed_cases"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
