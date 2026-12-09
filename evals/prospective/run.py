"""CLI entrypoint for Nano's natural-language prospective proactivity benchmark (`evals/prospective/`)."""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

THIS_DIR = Path(__file__).resolve().parent
EVALS_DIR = THIS_DIR.parent
REPO_ROOT = THIS_DIR.parents[1]
SERVICE_TS = THIS_DIR / "service.ts"


def _load_local_module(module_alias: str, path: Path) -> Any:
    existing = sys.modules.get(module_alias)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(module_alias, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[module_alias] = mod
    spec.loader.exec_module(mod)
    return mod


_eval_common = _load_local_module("nano_eval_common", EVALS_DIR / "eval_common.py")
_ds = _load_local_module("nano_prospective_dataset", THIS_DIR / "dataset.py")
_scorer = _load_local_module("nano_prospective_scorer", THIS_DIR / "scorer.py")

DEFAULT_EVAL_CANDIDATE_MODEL = _eval_common.DEFAULT_EVAL_CANDIDATE_MODEL
DEFAULT_EVAL_REASONING_EFFORT = _eval_common.DEFAULT_EVAL_REASONING_EFFORT
NodeWorkerClient = _eval_common.NodeWorkerClient

DEFAULT_DATASET_PATH = _ds.DEFAULT_DATASET_PATH
build_worker_plan = _ds.build_worker_plan
dataset_sha256 = _ds.dataset_sha256
load_dataset = _ds.load_dataset
slice_dataset = _ds.slice_dataset
render_report_md = _scorer.render_report_md
score_run = _scorer.score_run


def resolve_approval_reviewer_model(
    explicit: str | None, *, base_url: str, main_model: str
) -> str:
    """Resolve an independent approval reviewer model; never allow aliasing to the main model."""
    resolved = _eval_common.resolve_approval_reviewer_model(explicit or "", base_url)
    if resolved == main_model:
        raise ValueError(
            f"--approval-reviewer-model ('{resolved}') must remain independent from --model ('{main_model}')"
        )
    return resolved


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run Nano's natural-language 7-day prospective proactivity benchmark."
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=DEFAULT_DATASET_PATH,
        help="Path to static prospective benchmark JSON dataset.",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=None,
        help="Optional slice count of leading days (e.g. --days 2 for smoke).",
    )
    parser.add_argument(
        "--compact-mode",
        choices=("overnight", "none"),
        default="overnight",
        help="Trigger native rolloverWindow overnight compaction between days (default: overnight).",
    )
    parser.add_argument(
        "--skip-d5-cold",
        action="store_true",
        help="Skip Phase 2 durable-only blank-window cold probes (white-box FPR still runs).",
    )
    parser.add_argument(
        "--plan-only",
        action="store_true",
        help="Validate dataset and emit manifest.json with zero LLM calls.",
    )
    parser.add_argument(
        "--save-archive",
        action="store_true",
        help="Preserve im.sqlite, events.sqlite, audit/requests.jsonl, and .nanoassistant in output-dir/archive.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        required=True,
        help="Directory for manifest.json, summary.json, report.md, and optional archive/.",
    )
    parser.add_argument(
        "--model",
        type=str,
        default=DEFAULT_EVAL_CANDIDATE_MODEL,
        help="Primary PA + Dreaming model ID.",
    )
    parser.add_argument(
        "--api",
        choices=("anthropic-messages", "openai-completions", "openai-responses"),
        default="anthropic-messages",
    )
    parser.add_argument(
        "--base-url",
        type=str,
        default="http://127.0.0.1:4000",
    )
    parser.add_argument(
        "--reasoning-effort",
        type=str,
        default=DEFAULT_EVAL_REASONING_EFFORT,
    )
    parser.add_argument(
        "--approval-mode",
        choices=("codex", "cc", "mock-skip"),
        default="codex",
    )
    parser.add_argument(
        "--approval-reviewer-model",
        type=str,
        default=None,
        help="Independent approval reviewer model (defaults to codexOAuth:gpt-6-luna / gpt-6-luna).",
    )
    parser.add_argument(
        "--max-model-calls-per-event",
        type=int,
        default=24,
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    approval_reviewer = resolve_approval_reviewer_model(
        args.approval_reviewer_model,
        base_url=args.base_url,
        main_model=args.model,
    )
    dataset = load_dataset(args.dataset)
    sliced, slice_meta = slice_dataset(dataset, days=args.days)
    worker_plan = build_worker_plan(sliced)

    out_dir = args.output_dir.expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest = {
        "suite": "prospective",
        "dataset_version": dataset["version"],
        "dataset_path": str(args.dataset.resolve()),
        "dataset_sha256": dataset_sha256(args.dataset),
        "compact_mode": args.compact_mode,
        "run_d5_cold_probes": not args.skip_d5_cold,
        "slice": slice_meta,
        "runtime_models": {
            "main": args.model,
            "api": args.api,
            "base_url": args.base_url,
            "reasoning_effort": args.reasoning_effort,
            "approval_mode": args.approval_mode,
            "approval_reviewer": approval_reviewer,
        },
        "plan_only": bool(args.plan_only),
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    if args.plan_only:
        print(
            json.dumps(
                {
                    "status": "plan_only",
                    "output_dir": str(out_dir),
                    "slice": slice_meta,
                    "runtime_models": manifest["runtime_models"],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    archive_dir = str(out_dir / "archive") if args.save_archive else None
    worker = NodeWorkerClient(SERVICE_TS, REPO_ROOT, worker_name="ProspectiveWorker")
    try:
        worker_result = worker.request(
            "run_week",
            {
                "plan": worker_plan,
                "compactMode": args.compact_mode,
                "runD5ColdProbes": not args.skip_d5_cold,
                "archiveDir": archive_dir,
                "modelConfig": {
                    "provider": "prospective-eval",
                    "model": args.model,
                    "api": args.api,
                    "baseUrl": args.base_url,
                    "reasoningEffort": args.reasoning_effort,
                    "approvalMode": args.approval_mode,
                    "approvalReviewer": {
                        "provider": "prospective-eval",
                        "model": approval_reviewer,
                    },
                    "maxModelCallsPerEvent": args.max_model_calls_per_event,
                },
            },
        )
    finally:
        worker.close()

    (out_dir / "raw_worker_result.json").write_text(
        json.dumps(worker_result, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    scored = score_run(sliced, worker_result)
    (out_dir / "summary.json").write_text(
        json.dumps(scored, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    report_md = render_report_md(manifest, scored)
    (out_dir / "report.md").write_text(report_md, encoding="utf-8")
    print(report_md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
