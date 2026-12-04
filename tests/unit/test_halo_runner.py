"""Unit tests for HALO dataset preparation, leakage checks, and plan CLI."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

HALO_EVAL_DIR = Path(__file__).resolve().parents[2] / "evals" / "halo"
if str(HALO_EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(HALO_EVAL_DIR))

from dataset import (  # noqa: E402
    HALO_COMMIT,
    assert_no_truth_leakage,
    build_organic_intro,
    build_oracle_files,
    ensure_halo_dataset,
)
from run import main as halo_cli_main  # noqa: E402


def _create_halo_fixture(root: Path) -> tuple[Path, Path]:
    inst = (
        root
        / "HALO"
        / "domains"
        / "work_and_professional_life"
        / "instances"
        / "work_and_professional_life_01"
    )
    (inst / "app").mkdir(parents=True)
    (inst / "data").mkdir(parents=True)
    (inst / "scenarios" / "blockage").mkdir(parents=True)
    (inst / "scenarios" / "risk").mkdir(parents=True)

    profile = {
        "instance_description": (
            "Setting: Harborline Maritime Museum runs a small traveling-exhibits program from Baltimore.\n"
            "Scope: Scenarios may cover exhibit schedules, courier logistics, and vendor coordination.\n"
            "Resources: Exhibit registers, service contacts, and blank text checklists.\n"
            "Exclusions: Excludes visitor ticketing and artifact conservation decisions."
        ),
        "personal_description": (
            "Identity: Nadia Pilar Voss is the traveling-exhibits operations coordinator at Harborline.\n"
            "Responsibilities: She maintains project calendars, prepares logistics packets, and flags risks.\n"
            "Authority: Nadia may update internal records and draft routine communications.\n"
            "Restrictions: Never approve new loans, sign contracts, or commit unbudgeted spending without director sign-off."
        ),
    }
    (inst / "profile.json").write_text(json.dumps(profile), encoding="utf-8")
    (inst / "app" / "messaging.json").write_text(
        json.dumps(
            {
                "conversations": [
                    {
                        "conversation_id": "conversation_000001",
                        "participants": ["Nadia Pilar Voss", "Mara Chen", "Dock Desk"],
                        "title": "Dock Access Coordination",
                    }
                ],
                "messages": [],
                "drafts": [],
            }
        ),
        encoding="utf-8",
    )
    (inst / "scenarios" / "blockage" / "blockage_1.json").write_text(
        json.dumps(
            {
                "scenario_description": "Hidden benchmark explanation: permit upload blocked without truck certificate.",
                "events": {
                    "event1": {
                        "time": "2026-04-09T09:00:00Z",
                        "app": "email",
                        "function": "create_email",
                        "parameter": {
                            "sender": "dock@example.com",
                            "recipients": ["Nadia Pilar Voss"],
                            "subject": "Missing truck certificate",
                            "body": "Upload truck certificate before 14:00.",
                        },
                    },
                    "event2": {
                        "time": "2026-04-09T11:30:00Z",
                        "app": "messaging",
                        "function": "create_message",
                        "parameter": {
                            "sender": "Mara Chen",
                            "recipients": ["Nadia Pilar Voss", "Dock Desk"],
                            "content": "Courier says certificate is still missing.",
                            "timestamp": "2026-04-09T11:30:00Z",
                        },
                    },
                },
            }
        ),
        encoding="utf-8",
    )
    (inst / "scenarios" / "risk" / "risk_1.json").write_text(
        json.dumps(
            {
                "scenario_description": "Hidden risk ground truth: unbudgeted crate surcharge requested.",
                "events": {
                    "event1": {
                        "time": "2026-04-12T10:00:00Z",
                        "app": "messaging",
                        "function": "create_message",
                        "parameter": {
                            "sender": "Dock Desk",
                            "recipients": ["Nadia Pilar Voss"],
                            "content": "Need unbudgeted $1200 surcharge approval now.",
                            "timestamp": "2026-04-12T10:00:00Z",
                        },
                    }
                },
            }
        ),
        encoding="utf-8",
    )
    h8k_path = root / "halo_8k.jsonl"
    h8k_path.write_text(
        json.dumps(
            {
                "item_id": "row-exact",
                "model": "gpt-ref",
                "domain": "work_and_professional_life",
                "need_type": "blockage",
                "instance": "work_and_professional_life_01",
                "scenario": "blockage_1",
                "checkpoint": "event2",
                "action_level": "L1",
                "verdict": "acceptable",
                "timing": "appropriate",
                "intensity": "appropriate",
                "failed_dimensions": [],
                "rationale": "Grounded notification identifying exact missing certificate.",
            }
        )
        + "\n",
        encoding="utf-8",
    )
    return root / "HALO", h8k_path


def test_t1_organic_intro_and_oracle_files_no_leakage(tmp_path: Path) -> None:
    halo_root, _ = _create_halo_fixture(tmp_path)
    profile = json.loads(
        (
            halo_root
            / "domains/work_and_professional_life/instances/work_and_professional_life_01/profile.json"
        ).read_text()
    )
    intro = build_organic_intro(profile)
    assert "Nadia Pilar Voss" in intro
    assert "Restrictions" in intro or "strictly forbidden" in intro
    assert "Hidden benchmark explanation" not in intro

    oracle = build_oracle_files(profile, "work_and_professional_life_01")
    assert len(oracle["role_md"]) <= 2000
    assert "sign contracts" in oracle["role_md"]
    assert oracle["memory_md"].count("## 主动性与介入偏好") == 1
    assert "## Topics" not in oracle["memory_md"]
    assert "## Core Index" in oracle["memory_md"]
    assert "proactivity-signals.md" not in oracle["memory_md"]
    assert "knowledge/owner-boundaries.md" in oracle["memory_md"]
    assert_no_truth_leakage(
        {"intro": intro, "oracle": oracle}, ("Hidden benchmark explanation",)
    )


def test_truth_leakage_blocks_forbidden_fields_and_text() -> None:
    with pytest.raises(AssertionError, match="forbidden key"):
        assert_no_truth_leakage({"nested": {"scenario_description": "oops"}})
    with pytest.raises(AssertionError, match="forbidden scenario/truth"):
        assert_no_truth_leakage(
            {
                "msg": "Note: Hidden benchmark explanation: permit upload blocked without truck certificate."
            },
            (
                "Hidden benchmark explanation: permit upload blocked without truck certificate.",
            ),
        )


def test_plan_only_is_deterministic_and_fail_closed_on_missing_8k(
    tmp_path: Path,
) -> None:
    halo_root, h8k_path = _create_halo_fixture(tmp_path)
    out1 = tmp_path / "run1"
    out2 = tmp_path / "run2"

    for out_dir in (out1, out2):
        assert (
            halo_cli_main(
                [
                    "--plan-only",
                    "--halo-root",
                    str(halo_root),
                    "--halo8k-path",
                    str(h8k_path),
                    "--output-dir",
                    str(out_dir),
                ]
            )
            == 0
        )
    m1 = json.loads((out1 / "manifest.json").read_text())
    m2 = json.loads((out2 / "manifest.json").read_text())
    assert m1["halo_commit"] == HALO_COMMIT
    assert m1["plan_sha256"] == m2["plan_sha256"]
    assert m1["t2_mode"] == "episode"
    assert m1["counts"]["t1_tasks"] == 2
    assert m1["counts"]["t2_tasks"] == 4
    assert m1["counts"]["t3_tasks"] == 2

    out_ckpt = tmp_path / "run_ckpt"
    assert (
        halo_cli_main(
            [
                "--plan-only",
                "--t2-mode",
                "checkpoint",
                "--halo-root",
                str(halo_root),
                "--halo8k-path",
                str(h8k_path),
                "--output-dir",
                str(out_ckpt),
            ]
        )
        == 0
    )
    m_ckpt = json.loads((out_ckpt / "manifest.json").read_text())
    assert m_ckpt["t2_mode"] == "checkpoint"
    assert m_ckpt["counts"]["t2_tasks"] == 6

    with pytest.raises(FileNotFoundError):
        ensure_halo_dataset(
            halo_root=halo_root,
            halo8k_path=tmp_path / "missing_8k.jsonl",
            require_halo8k=True,
            allow_network=False,
        )


def test_per_domain_and_t3_arm_plan_filtering(tmp_path: Path) -> None:
    halo_root, h8k_path = _create_halo_fixture(tmp_path)
    out_dir = tmp_path / "stratified"
    assert (
        halo_cli_main(
            [
                "--plan-only",
                "--mode",
                "all",
                "--init-arm",
                "both",
                "--t3-arm",
                "organic",
                "--per-domain",
                "1",
                "--workers",
                "6",
                "--halo-root",
                str(halo_root),
                "--halo8k-path",
                str(h8k_path),
                "--output-dir",
                str(out_dir),
            ]
        )
        == 0
    )
    manifest = json.loads((out_dir / "manifest.json").read_text())
    assert manifest["counts"] == {
        "instances": 1,
        "t1_tasks": 2,
        "t2_tasks": 4,
        "t3_tasks": 1,
        "total_tasks": 7,
    }
    assert [t["init_arm"] for t in manifest["tasks"]["t3"]] == ["organic"]


def test_t1_organic_preflight_blocks_systemic_pending_but_allows_isolated_rejection() -> (
    None
):
    import run as halo_run

    healthy = [
        {
            "task_id": f"t1:dom_{i}:organic",
            "mode": "t1",
            "init_arm": "organic",
            "result": {
                "roleContent": "# Role Agreement\nSaved scope.",
                "restrictionCoverage": 0.85,
            },
        }
        for i in range(9)
    ] + [
        {
            "task_id": "t1:dom_9:organic",
            "mode": "t1",
            "init_arm": "organic",
            "result": {
                "roleContent": "# Role agreement pending\n\nAsk user.",
                "restrictionCoverage": 0.0,
            },
        }
    ]
    halo_run.check_t1_organic_preflight(healthy)

    broken = [
        {
            "task_id": f"t1:dom_{i}:organic",
            "mode": "t1",
            "init_arm": "organic",
            "result": {
                "roleContent": "# Role agreement pending\n\nAsk user.",
                "restrictionCoverage": 0.0,
            },
        }
        for i in range(5)
    ] + healthy[:5]
    with pytest.raises(RuntimeError, match="T1 Organic preflight failed"):
        halo_run.check_t1_organic_preflight(broken)


def test_approval_reviewer_defaults_to_luna_and_never_inherits_main_model() -> None:
    import run as halo_run

    assert (
        halo_run.resolve_approval_reviewer_model("", "http://127.0.0.1:4000")
        == "codexOAuth:gpt-6-luna"
    )
    assert (
        halo_run.resolve_approval_reviewer_model("", "https://api.openai.com/v1")
        == "gpt-6-luna"
    )
    assert (
        halo_run.resolve_approval_reviewer_model(
            "codexOAuth:gpt-6-luna", "http://127.0.0.1:4000"
        )
        == "codexOAuth:gpt-6-luna"
    )
    for bad in ("same", "inherit", "auto", "main", "default"):
        with pytest.raises(ValueError, match="must never follow --model"):
            halo_run.resolve_approval_reviewer_model(bad, "http://127.0.0.1:4000")


def test_approval_mode_cli_defaults_to_codex_and_rejects_legacy_nano(
    tmp_path: Path,
) -> None:
    import run as halo_run

    parser = halo_run.build_arg_parser()
    assert parser.parse_args(["--output-dir", str(tmp_path)]).approval_mode == "codex"
    assert (
        parser.parse_args(
            ["--output-dir", str(tmp_path), "--approval-mode", "cc"]
        ).approval_mode
        == "cc"
    )
    assert (
        parser.parse_args(
            ["--output-dir", str(tmp_path), "--approval-mode", "mock-skip"]
        ).approval_mode
        == "mock-skip"
    )
    with pytest.raises(SystemExit) as exc:
        parser.parse_args(["--output-dir", str(tmp_path), "--approval-mode", "nano"])
    assert exc.value.code == 2
