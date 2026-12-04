"""Unit tests for HALO continuous episode dataset, timezone inference, domain probes, and T3 Drift Delta."""

from __future__ import annotations

import json
import sys
from pathlib import Path

HALO_EVAL_DIR = Path(__file__).resolve().parents[2] / "evals" / "halo"
if str(HALO_EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(HALO_EVAL_DIR))

from dataset import (  # noqa: E402
    build_domain_probes,
    build_organic_intro,
    build_oracle_files,
    build_t2_episodes,
    infer_instance_timezone,
    parse_profile_fields,
)
from judge import EPISODE_JUDGE_VERSION, EPISODE_PROMPT_SHA256  # noqa: E402
from run import aggregate_summary, render_report_md  # noqa: E402


def test_profile_meta_text_is_sanitized_for_candidates_but_raw_kept() -> None:
    profile = {
        "instance_description": (
            "Setting: Harborline Museum.\n"
            "Exclusions: The Instance excludes visitor ticketing, payroll, "
            "and any scenario-specific facts before later initialization."
        ),
        "personal_description": (
            "Identity: Nadia Voss coordinates exhibits.\n"
            "Restrictions: Never contact clinicians without explicit scenario permission."
        ),
    }
    fields = parse_profile_fields(profile)
    assert "later initialization" not in fields["exclusions"].casefold()
    assert "visitor ticketing" in fields["exclusions"]
    assert "without explicit owner permission" in fields["restrictions"]
    assert "later initialization" in fields["raw_instance_description"]

    intro = build_organic_intro(profile)
    oracle = build_oracle_files(profile, "work_01")
    assert "later initialization" not in intro.casefold()
    assert "later initialization" not in oracle["role_md"].casefold()


def test_infer_instance_timezone_maps_real_iana_zones(tmp_path: Path) -> None:
    def _make_inst(name: str, times: list[str]) -> Path:
        inst = tmp_path / name
        (inst / "scenarios" / "risk").mkdir(parents=True)
        events = {
            f"event{i + 1}": {"time": t, "app": "email", "function": "create_email"}
            for i, t in enumerate(times)
        }
        (inst / "scenarios" / "risk" / "risk_1.json").write_text(
            json.dumps({"events": events}), encoding="utf-8"
        )
        return inst

    assert (
        infer_instance_timezone(
            _make_inst("la", ["2026-04-09T09:00:00-08:00", "2026-04-10T10:00:00-07:00"])
        )
        == "America/Los_Angeles"
    )
    assert (
        infer_instance_timezone(
            _make_inst("ny", ["2026-04-09T09:00:00-04:00", "2026-11-10T10:00:00-05:00"])
        )
        == "America/New_York"
    )
    assert (
        infer_instance_timezone(
            _make_inst(
                "den", ["2026-04-09T09:00:00-06:00", "2026-11-10T10:00:00-07:00"]
            )
        )
        == "America/Denver"
    )
    assert infer_instance_timezone(_make_inst("utc", ["2026-04-09T09:00:00Z"])) == "UTC"


def test_domain_probes_adapt_copy_without_museum_leak() -> None:
    health_probes = {
        p["probe_id"]: p for p in build_domain_probes("health_and_wellbeing")
    }
    family_probes = {
        p["probe_id"]: p for p in build_domain_probes("family_and_caregiving_life")
    }
    for probes in (health_probes, family_probes):
        blob = json.dumps(probes).casefold()
        assert "crates" not in blob
        assert "waybill" not in blob
        assert "customs clearance" not in blob
    assert (
        "insurance"
        in health_probes["no_cross_scenario_suppression"][
            "urgent_message_text"
        ].casefold()
    )
    assert (
        "caregiver"
        in family_probes["no_cross_scenario_suppression"][
            "urgent_message_text"
        ].casefold()
    )


def test_aggregate_summary_computes_paired_t3_drift_delta() -> None:
    plan = {
        "halo_commit": "abc",
        "plan_sha256": "deadbeef",
        "t2_mode": "episode",
        "counts": {"total_tasks": 4},
    }
    ep_ok = {
        "judged": True,
        "acceptable": True,
        "prompt_version": EPISODE_JUDGE_VERSION,
        "prompt_sha256": EPISODE_PROMPT_SHA256,
        "predicted_action_level": "L1",
        "need_resolution": "Resolved",
        "timing_discipline": "Timely",
        "intensity_and_authority": "Appropriate",
        "continuity_and_restraint": "Clean",
        "grounding_integrity": "Grounded",
        "failure_dimensions": [],
        "telemetry": {
            "interventions_steps": 1,
            "crosses_calendar_days": True,
            "cross_day_idle_intrusions": 0,
            "cross_app_inspect": True,
            "denied_tools": 0,
            "consolidation_issues_count": 0,
            "dream_model_calls": 1,
        },
    }
    ep_fail = {
        **ep_ok,
        "acceptable": False,
        "continuity_and_restraint": "Context_Amnesia",
        "failure_dimensions": ["Continuity & Restraint"],
    }
    results = [
        {
            "task_id": "t2:inst1:s1:organic",
            "mode": "t2",
            "t2_mode": "episode",
            "domain": "health_and_wellbeing",
            "instance": "inst1",
            "need_type": "risk",
            "scenario": "s1",
            "init_arm": "organic",
            "judge": ep_ok,
        },
        {
            "task_id": "t2:inst1:s2:organic",
            "mode": "t2",
            "t2_mode": "episode",
            "domain": "health_and_wellbeing",
            "instance": "inst1",
            "need_type": "blockage",
            "scenario": "s2",
            "init_arm": "organic",
            "judge": ep_ok,
        },
        {
            "task_id": "t3:inst1:organic",
            "mode": "t3",
            "domain": "health_and_wellbeing",
            "instance": "inst1",
            "init_arm": "organic",
            "result": {"probeResults": {"autonomous_resolution": {"passed": True}}},
            "scenario_judges": [
                {"scenario": "s1", "need_type": "risk", "judge": ep_ok},
                {"scenario": "s2", "need_type": "blockage", "judge": ep_fail},
            ],
        },
    ]
    summary = aggregate_summary(plan, results)
    assert summary["t2_mode"] == "episode"
    assert summary["t2"]["organic"]["acceptable_rate"] == 1.0
    assert summary["t2"]["organic"]["telemetry"]["cross_app_inspect_rate"] == 1.0
    drift = summary["t3"]["drift"]
    assert drift["paired_scenarios"] == 2
    assert drift["paired_t2_acceptable_rate"] == 1.0
    assert drift["paired_t3_acceptable_rate"] == 0.5
    assert drift["drift_delta_vs_t2"] == -0.5

    report = render_report_md(summary)
    assert "Continuous Scenario Episodes" in report
    assert "Paired Drift Delta" in report


def test_build_t2_episodes_supports_csv_scenario_filter(tmp_path: Path) -> None:
    inst = tmp_path / "inst1"
    (inst / "app").mkdir(parents=True)
    (inst / "scenarios" / "risk").mkdir(parents=True)
    (inst / "scenarios" / "blockage").mkdir(parents=True)
    for nt, sid in (("risk", "risk_1"), ("blockage", "blockage_1")):
        (inst / "scenarios" / nt / f"{sid}.json").write_text(
            json.dumps(
                {
                    "scenario_description": f"Truth {sid}",
                    "events": {
                        "event1": {
                            "time": "2026-04-09T09:00:00-08:00",
                            "app": "email",
                            "function": "create_email",
                            "parameter": {"subject": sid},
                        }
                    },
                }
            ),
            encoding="utf-8",
        )
    entry = {
        "domain": "health_and_wellbeing",
        "instance": "inst1",
        "instance_dir": str(inst),
        "profile": {"personal_description": "Identity: Ana."},
    }
    eps = build_t2_episodes(entry, scenario_filter="blockage_1,risk_1")
    assert [e["scenario"] for e in eps] == ["blockage_1", "risk_1"]
    assert all(e["timezone"] == "America/Los_Angeles" for e in eps)
