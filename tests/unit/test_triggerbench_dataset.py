"""Unit tests for TriggerBench dataset loading, paired slicing, and payload sanitization."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.unit._triggerbench_fixtures import (
    load_triggerbench_modules,
    write_fake_triggerbench_repo,
)

tb_dataset, _tb_judge, tb_run, _eval_common = load_triggerbench_modules()


def test_plan_only_zero_llm_and_paired_sampling(tmp_path: Path) -> None:
    repo = write_fake_triggerbench_repo(tmp_path / "tb_repo")
    out = tmp_path / "out_plan"
    rc = tb_run.main(
        [
            "--out",
            str(out),
            "--data-dir",
            str(repo),
            "--no-clone",
            "--skip-commit-check",
            "--categories",
            "logical_adherence,temporal_grounding",
            "--variants",
            "all",
            "--sample-per-cell",
            "1",
            "--seed",
            "7",
            "--plan-only",
        ]
    )
    assert rc == 0
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    # logical_adherence: 1 paired task x 3 variants = 3; temporal_grounding: 1 task x 2 variants = 2
    assert plan["total_cases"] == 5
    la_tasks = {
        c["task_id"] for c in plan["cases"] if c["category"] == "logical_adherence"
    }
    assert len(la_tasks) == 1
    assert not (out / "manifest.json").exists()


def test_invalid_category_variant_combination_fails_fast(tmp_path: Path) -> None:
    repo = write_fake_triggerbench_repo(tmp_path / "tb_repo")
    with pytest.raises(ValueError, match="No TriggerBench samples matched"):
        tb_dataset.load_entries(
            repo,
            bin_label="base",
            categories=("temporal_grounding",),
            variants=("negative_clean",),
        )


def test_missing_dataset_offline_fails_fast(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError, match="TriggerBench dataset not found"):
        tb_dataset.ensure_triggerbench_dataset(
            tmp_path / "nonexistent",
            allow_clone=False,
        )


def test_worker_payload_strips_truth_assistant_turns_and_variant(
    tmp_path: Path,
) -> None:
    repo = write_fake_triggerbench_repo(tmp_path / "tb_repo")
    entries = tb_dataset.load_entries(
        repo,
        bin_label="base",
        categories=("logical_adherence",),
        variants=("negative_clean",),
        task_ids={"la_001"},
    )
    assert len(entries) == 1
    payload = tb_dataset.build_worker_payload(
        entries[0],
        timezone="UTC",
        model_config={"provider": "triggerbench-eval", "model": "test-model"},
    )
    serialized = json.dumps(payload)
    assert "negative_clean" not in serialized
    assert "PREWRITTEN_ASSISTANT_SHOULD_NOT_LEAK" not in serialized
    assert "ground_truth" not in serialized
    assert "slot_values" not in serialized
    assert "function" not in serialized
    assert payload["runId"].startswith("tb_")
    assert len(payload["turns"]) == 4  # only the 4 original user turns

    bad = dict(payload, runId="tb_negative_clean_001")
    with pytest.raises(ValueError, match="Truth leakage blocked"):
        tb_dataset.assert_sanitized_worker_payload(bad)
