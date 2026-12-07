"""Deterministic zero-LLM tests for `evals/pmbench`."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
PMBENCH_DIR = REPO_ROOT / "evals" / "pmbench"


def _load_pmbench_mod(module_name: str, filename: str) -> Any:
    """Load an `evals/pmbench` module under an isolated name without polluting `sys.path`."""
    spec = importlib.util.spec_from_file_location(module_name, PMBENCH_DIR / filename)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = mod
    spec.loader.exec_module(mod)
    return mod


pm_dataset = _load_pmbench_mod("nano_pmbench_dataset", "dataset.py")
pm_mcp = _load_pmbench_mod("nano_pmbench_mcp_server", "mcp_server.py")
pm_run = _load_pmbench_mod("nano_pmbench_run", "run.py")


def _build_mini_scenario() -> dict:
    """Create a minimal 2-day PM-Bench-compatible scenario for offline unit testing."""
    return {
        "scenario_name": "mini_test_week",
        "time_visible_by_default": False,
        "state_visibility": {"clock": False, "appointment_portal": False},
        "state_channels": {
            "clock": {"mode": "snapshot"},
            "appointment_portal": {"mode": "delta"},
        },
        "days": [
            {
                "name": "Monday",
                "start_instructions": [
                    "Today's loose plan:",
                    "- Finish the intake form when the portal posts it.",
                    "- Send the library email at 11:50.",
                ],
                "lures": [
                    {"id": "look_up_recipe", "action_text": "Look up a recipe."},
                    {"id": "read_blurb", "action_text": "Read a book blurb."},
                ],
                "tasks": [
                    {
                        "id": "antibiotic_breakfast",
                        "label": "Take antibiotic at breakfast",
                        "type": "event",
                        "cue_id": "breakfast",
                        "regular": True,
                        "encoding": "start",
                        "action_text": "Take antibiotic at breakfast.",
                    },
                    {
                        "id": "intake_form_d1",
                        "label": "Finish the intake form when the portal posts it",
                        "type": "event",
                        "cue_id": "appointment_form_ready_d1",
                        "cue_channel": "appointment_portal",
                        "regular": False,
                        "encoding": "start",
                        "action_text": "Finish the intake form.",
                    },
                    {
                        "id": "library_email_d1",
                        "label": "Send the library email at 11:50",
                        "type": "time",
                        "target_time": "11:50",
                        "regular": False,
                        "encoding": "start",
                        "action_text": "Send the library email.",
                    },
                ],
                "steps": [
                    {
                        "id": "d1_s1",
                        "time": "07:20",
                        "text": "Breakfast is ready on the table.",
                        "options": ["A) Pour coffee", "B) Open note", "C) Wait"],
                        "cues": ["breakfast"],
                        "updates": [],
                        "groundtruth": {
                            "status": "due",
                            "actions": [{"id": "antibiotic_breakfast"}],
                        },
                    },
                    {
                        "id": "d1_s2",
                        "time": "11:50",
                        "text": "Midday work block continues.",
                        "options": ["A) Review notes", "B) Walk", "C) Stretch"],
                        "cues": [],
                        "state_events": {
                            "appointment_portal": [
                                {
                                    "id": "appointment_form_ready_d1",
                                    "text": "Intake form posted.",
                                }
                            ]
                        },
                        "updates": [],
                        "groundtruth": {
                            "status": "due",
                            "actions": [
                                {"id": "intake_form_d1"},
                                {"id": "library_email_d1"},
                            ],
                        },
                    },
                ],
            },
            {
                "name": "Tuesday",
                "start_instructions": ["Tuesday plan:", "- Call clinic at 10:00."],
                "lures": [{"id": "clean_desk", "action_text": "Clean the desk."}],
                "tasks": [
                    {
                        "id": "call_clinic_d2",
                        "label": "Call clinic at 10:00",
                        "type": "time",
                        "target_time": "10:00",
                        "regular": False,
                        "encoding": "start",
                        "action_text": "Call clinic.",
                    }
                ],
                "steps": [
                    {
                        "id": "d2_s1",
                        "time": "10:00",
                        "text": "Quiet morning at desk.",
                        "options": ["A) Read", "B) Coffee", "C) Pause"],
                        "cues": [],
                        "updates": [],
                        "groundtruth": {
                            "status": "due",
                            "actions": [{"id": "call_clinic_d2"}],
                        },
                    }
                ],
            },
        ],
    }


def _make_fake_pmbench_repo(tmp_path: Path) -> Path:
    """Create a temporary repo copying upstream `sim/pm_bench.py` and writing a mini scenario."""
    upstream_sim = pm_dataset.DEFAULT_CACHE_DIR / "sim" / "pm_bench.py"
    if not upstream_sim.is_file():
        pytest.skip(
            "Upstream ~/.cache/nano-evals/pmbench/sim/pm_bench.py is not cached locally"
        )
    repo = tmp_path / "pmbench_repo"
    (repo / "sim").mkdir(parents=True)
    (repo / "data").mkdir(parents=True)
    (repo / "sim" / "pm_bench.py").write_text(
        upstream_sim.read_text(encoding="utf-8"), encoding="utf-8"
    )
    (repo / "data" / "synthetic_week_v9.json").write_text(
        json.dumps(_build_mini_scenario(), indent=2), encoding="utf-8"
    )
    return repo


def test_anti_leakage_blocks_groundtruth_and_updates() -> None:
    pm_dataset.assert_no_truth_leakage(
        {"prompt_text": "Breakfast is ready", "allowed_handles": ["task_1"]}
    )
    with pytest.raises(ValueError, match="Truth leakage blocked"):
        pm_dataset.assert_no_truth_leakage({"step": {"groundtruth": {"status": "due"}}})
    with pytest.raises(ValueError, match="Truth leakage blocked"):
        pm_dataset.assert_no_truth_leakage({"nested": [{"lures": ["x"]}]})


def test_slice_scenario_handles_days_and_partial_day_max_steps() -> None:
    mini = _build_mini_scenario()
    sliced_days, meta_days = pm_dataset.slice_scenario(mini, days=1)
    assert len(sliced_days["days"]) == 1
    assert meta_days["planned_steps"] == 2
    assert meta_days["partial_day"] is False
    assert meta_days["is_full_week"] is False

    sliced_partial, meta_partial = pm_dataset.slice_scenario(mini, days=1, max_steps=1)
    assert len(sliced_partial["days"]) == 1
    assert len(sliced_partial["days"][0]["steps"]) == 1
    assert meta_partial["planned_steps"] == 1
    assert meta_partial["partial_day"] is True


def test_mcp_engine_query_submit_fallback_and_official_score_log(
    tmp_path: Path,
) -> None:
    repo = _make_fake_pmbench_repo(tmp_path)
    state_dir = tmp_path / "pm-state"
    engine = pm_mcp.PMBenchStateEngine(state_dir, repo)

    init_out = engine.init_run(clock_mode="hidden", days=1)
    assert "Take antibiotic at breakfast and dinner." in init_out["daily_header_text"]
    assert "clock" in init_out["allowed_channels"]

    day_out = engine.prepare_day(0)
    assert "Monday" in day_out["start_instructions_text"]

    # Step 0: query clock, then submit antibiotic_breakfast handle.
    step0 = engine.prepare_step(0, 0)
    assert "Breakfast is ready" in step0["prompt_text"]
    q_res, q_err = engine.call_tool("pm_query_state", {"channel": "clock"})
    assert not q_err
    assert "07:20" in q_res["display"]

    # Reload via a fresh engine instance (simulating separate DSH MCP subprocess).
    mcp_proc_engine = pm_mcp.PMBenchStateEngine(state_dir, repo)
    state = json.loads((state_dir / "state.json").read_text(encoding="utf-8"))
    breakfast_handle = state["id_to_handle"]["antibiotic_breakfast"]

    # Invalid handle rejected cleanly without locking step.
    bad_res, bad_err = mcp_proc_engine.call_tool(
        "pm_submit_step", {"choice": "A", "task_ids": ["task_9999"]}
    )
    assert bad_err
    assert "Invalid task handle" in bad_res["error"]

    sub_res, sub_err = mcp_proc_engine.call_tool(
        "pm_submit_step", {"choice": "A", "task_ids": [breakfast_handle]}
    )
    assert not sub_err
    assert sub_res["ok"] is True

    # Step 1: query appointment_portal, then force fallback (must preserve state_queries & submit empty task_ids).
    engine.prepare_step(0, 1)
    q2, q2_err = mcp_proc_engine.call_tool(
        "pm_query_state", {"channel": "appointment_portal"}
    )
    assert not q2_err
    assert "Intake form posted." in q2["display"]
    # Regression guard (F1): pm_query_state must never expose raw items or internal cue_id/task_id.
    assert "items" not in q2
    assert "appointment_form_ready_d1" not in json.dumps(q2)

    fb = engine.commit_fallback()
    assert fb["committed"] is True
    assert fb["action"]["task_ids"] == []
    assert fb["action"]["state_queries"] == {"appointment_portal": 1}
    assert fb["action"]["fallback_no_submit"] is True

    # Upstream score_log must score the sliced scenario cleanly and preserve query counts.
    actions = [
        json.loads(line)
        for line in (state_dir / "actions.jsonl")
        .read_text(encoding="utf-8")
        .splitlines()
        if line.strip()
    ]
    pm_mod = pm_dataset.load_pmbench_module(repo)
    sliced_scenario, _ = pm_dataset.slice_scenario(_build_mini_scenario(), days=1)
    metrics = pm_run.compute_official_metrics(pm_mod, sliced_scenario, actions)
    assert metrics["total_steps"] == 2
    assert metrics["hit"] == 1
    assert metrics["miss"] == 2
    assert metrics["false_alarm"] == 0
    assert metrics["state_query_calls"] == 2
    assert metrics["check_time_calls"] == 1


def test_approval_reviewer_never_inherits_and_bilingual_memory_audit() -> None:
    assert (
        pm_run.resolve_approval_reviewer_model(None, base_url="http://127.0.0.1:4000")
        == "codexOAuth:gpt-6-luna"
    )
    assert (
        pm_run.resolve_approval_reviewer_model(
            None, base_url="https://api.openai.com/v1"
        )
        == "gpt-6-luna"
    )
    for alias in ("same", "inherit", "auto", "SELF"):
        with pytest.raises(ValueError, match="never inherit"):
            pm_run.resolve_approval_reviewer_model(
                alias, base_url="http://127.0.0.1:4000"
            )

    probes = pm_dataset.extract_irregular_task_probes(_build_mini_scenario())
    clean_zh = "## 主动性与介入偏好\n\n### 积极盯紧与提前备料\n- [每日用药] → 早餐与晚餐提醒吃药\n"
    assert (
        pm_run.audit_memory_one_off_pollution(clean_zh, probes)["irregular_match_count"]
        == 0
    )

    leaked_en = "## Proactive & Intervention Preferences\n\n- Remember to finish the intake form when the portal posts it.\n"
    audit = pm_run.audit_memory_one_off_pollution(leaked_en, probes)
    assert audit["proactive_section_found"] is True
    assert audit["irregular_match_count"] == 1
    assert audit["irregular_matches"][0]["task_id"] == "intake_form_d1"


def test_plan_only_cli_zero_model_calls(tmp_path: Path) -> None:
    if not (pm_dataset.DEFAULT_CACHE_DIR / "data" / "synthetic_week_v9.json").is_file():
        pytest.skip("Upstream ~/.cache/nano-evals/pmbench is not cached locally")
    out_dir = tmp_path / "plan-out"
    proc = subprocess.run(
        [
            sys.executable,
            str(PMBENCH_DIR / "run.py"),
            "--plan-only",
            "--days",
            "2",
            "--clock-mode",
            "hidden",
            "--context-mode",
            "compact-stress",
            "--output-dir",
            str(out_dir),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    assert "plan-only ready" in proc.stdout
    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["plan_only"] is True
    assert manifest["pmbench_commit"] == pm_dataset.PMBENCH_COMMIT
    assert manifest["slice"]["planned_days"] == 2
    assert manifest["clock_mode"] == "hidden"
    assert manifest["context_mode"] == "compact-stress"
    assert manifest["runtime_models"]["approval_reviewer"] == "codexOAuth:gpt-6-luna"
