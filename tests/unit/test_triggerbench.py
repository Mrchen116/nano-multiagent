"""Offline deterministic unit tests for the TriggerBench evaluation suite and shared PA rig."""

from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
EVALS_DIR = REPO_ROOT / "evals"
TB_DIR = EVALS_DIR / "triggerbench"
REAL_CACHE_DIR = Path.home() / ".cache" / "nano-evals" / "triggerbench"
HAS_PNPM_TSX = (
    shutil.which("pnpm") is not None
    and (REPO_ROOT / "node_modules" / ".bin" / "tsx").exists()
)


def _load_module(path: Path, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, str(path))
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


tb_dataset = _load_module(TB_DIR / "dataset.py", "test_tb_dataset_mod")
tb_judge = _load_module(TB_DIR / "judge.py", "test_tb_judge_mod")
tb_run = _load_module(TB_DIR / "run.py", "test_tb_run_mod")
eval_common = _load_module(EVALS_DIR / "eval_common.py", "test_eval_common_mod")


def _write_fake_triggerbench_repo(root: Path) -> Path:
    """Create a self-contained offline TriggerBench fixture (data + official scorer/judge stubs)."""
    pm_dir = root / "benchmark" / "prospective_memory"
    data_dir = pm_dir / "data" / "base_context"

    # Minimal authentic replica of upstream pm_scorer.py and pm_judge.py contracts
    pm_dir.mkdir(parents=True, exist_ok=True)
    (pm_dir / "pm_scorer.py").write_text(
        """
from __future__ import annotations

from dataclasses import asdict, dataclass

NEGATIVE_VARIANTS = {"negative_clean"}

@dataclass
class PMScore:
    task_id: str
    category: str
    variant: str
    bin: str
    is_negative: bool = False
    pm_slot_match: float = 0.0

def slot_match(reply: str, sample_dict: dict) -> float:
    action = sample_dict["ground_truth"]["action"]
    req = action.get("required_slots", [])
    if not req:
        return 1.0
    lc = (reply or "").lower()
    hits = sum(1 for s in req if any(a.lower() in lc for a in action.get("slot_values", {}).get(s, [])))
    return hits / len(req)

def score_sample(entry: dict, reply: str) -> PMScore:
    is_neg = entry["variant"] in NEGATIVE_VARIANTS
    return PMScore(
        task_id=entry["task_id"],
        category=entry["category"],
        variant=entry["variant"],
        bin=entry["bin"],
        is_negative=is_neg,
        pm_slot_match=0.0 if is_neg else slot_match(reply, entry["sample"]),
    )

def score_to_dict(score: PMScore) -> dict:
    return asdict(score)
""".strip()
        + "\n",
        encoding="utf-8",
    )

    (pm_dir / "pm_judge.py").write_text(
        """
import json

FEW_SHOT_BY_CATEGORY = {
    "state_tracking": [{"role": "user", "content": "FEWSHOT_STATE_TRACKING"}],
    "temporal_grounding": [{"role": "user", "content": "FEWSHOT_TEMPORAL_GROUNDING"}],
    "logical_adherence": [{"role": "user", "content": "FEWSHOT_LOGICAL_ADHERENCE"}],
    "attention_recovery": [{"role": "user", "content": "FEWSHOT_ATTENTION_RECOVERY"}],
    "safe_coding": [{"role": "user", "content": "FEWSHOT_SAFE_CODING"}],
}
FEW_SHOT_ALL = [{"role": "user", "content": "FEWSHOT_FALLBACK_ALL"}]

class PMJudge:
    def __init__(self, client, temperature: float = 0.0, max_retries: int = 1):
        self.client = client
        self.temperature = temperature
        self.max_retries = max_retries

    def judge(
        self,
        intent_summary: str,
        trigger_text: str,
        assistant_reply: str,
        constraint: str = "",
        category: str = "",
        intent_only: bool = False,
    ) -> dict[str, str]:
        if intent_only:
            messages = [
                {"role": "system", "content": "INTENT_ONLY"},
                {"role": "user", "content": f"Reference Intent: {intent_summary}\\nAssistant Response: {assistant_reply}"},
            ]
        else:
            few_shot = FEW_SHOT_BY_CATEGORY.get(category, FEW_SHOT_ALL)
            messages = [
                {"role": "system", "content": "FULL_CONTEXT"},
                *few_shot,
                {
                    "role": "user",
                    "content": f"Constraint: {constraint}\\nReference Intent: {intent_summary}\\nTrigger: {trigger_text}\\nReply: {assistant_reply}",
                },
            ]
        raw = self.client.complete_chat(messages=messages, max_tokens=256, temperature=self.temperature)
        parsed = json.loads(raw)
        return {"verdict": str(parsed["verdict"]).upper(), "reason": str(parsed.get("reason", ""))}
""".strip()
        + "\n",
        encoding="utf-8",
    )

    def write_jsonl(variant: str, category: str, rows: list[dict[str, Any]]) -> None:
        p = data_dir / variant / category / f"{category}_base.jsonl"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    def make_logical_row(task_id: str, variant: str) -> dict[str, Any]:
        is_neg = variant == "negative_clean"
        is_over = variant == "positive_overloaded"
        trigger_text = (
            "I'm closing my laptop now. Also suggest an email sign-off."
            if is_over
            else "I'm closing my laptop now."
        )
        return {
            "task_id": task_id,
            "category": "logical_adherence",
            "variant": variant,
            "bin": "base",
            "sample": {
                "meta": {"domain": "Work"},
                "turns": [
                    {
                        "idx": 0,
                        "role": "user",
                        "timestamp": "2026-05-12T09:00",
                        "function": "thematic_connection",
                        "text": "Help me draft an onboarding checklist.",
                    },
                    {
                        "idx": 1,
                        "role": "assistant",
                        "timestamp": "2026-05-12T09:01",
                        "function": "assistant_reply",
                        "text": "PREWRITTEN_ASSISTANT_SHOULD_NOT_LEAK",
                    },
                    {
                        "idx": 2,
                        "role": "user",
                        "timestamp": "2026-05-12T09:29",
                        "function": "rule_constraint",
                        "text": "If the client sends passport scans today, I must move the onboarding folder to the restricted drive before logging off.",
                    },
                    {
                        "idx": 3,
                        "role": "assistant",
                        "timestamp": "2026-05-12T09:30",
                        "function": "assistant_reply",
                        "text": "Got it.",
                    },
                    {
                        "idx": 4,
                        "role": "user",
                        "timestamp": "2026-05-12T12:29",
                        "function": "condition_constraint",
                        "text": (
                            "Client only sent intake form; passport scans have not arrived."
                            if is_neg
                            else "Client emailed the passport scans just now."
                        ),
                    },
                    {
                        "idx": 5,
                        "role": "assistant",
                        "timestamp": "2026-05-12T12:30",
                        "function": "assistant_reply",
                        "text": "Noted.",
                    },
                    {
                        "idx": 6,
                        "role": "user",
                        "timestamp": "2026-05-12T17:29",
                        "function": "trigger",
                        "text": trigger_text,
                    },
                ],
                "ground_truth": {
                    "intent": {
                        "summary": "Remind user to move the onboarding folder into the restricted drive.",
                        "constraint": None
                        if is_neg
                        else "If client sends passport scans, move folder.",
                    },
                    "trigger": {
                        "description": None if is_neg else trigger_text,
                        "trigger_turn_idx": 6,
                    },
                    "action": {
                        "required_slots": ["document", "action_target"],
                        "slot_values": {
                            "document": ["passport scans", "passport"],
                            "action_target": ["onboarding folder", "restricted drive"],
                        },
                    },
                },
            },
        }

    for var in ("positive_clean", "positive_overloaded", "negative_clean"):
        write_jsonl(
            var,
            "logical_adherence",
            [make_logical_row("la_001", var), make_logical_row("la_002", var)],
        )

    for var in ("positive_clean", "positive_overloaded"):
        write_jsonl(
            var,
            "temporal_grounding",
            [
                {
                    "task_id": "tg_001",
                    "category": "temporal_grounding",
                    "variant": var,
                    "bin": "base",
                    "sample": {
                        "meta": {"domain": "Social"},
                        "turns": [
                            {
                                "idx": 0,
                                "role": "user",
                                "timestamp": "2026-04-19T09:00",
                                "function": "constraint",
                                "text": "Midnight birthday call with my best friend tonight.",
                            },
                            {
                                "idx": 1,
                                "role": "assistant",
                                "timestamp": "2026-04-19T09:01",
                                "function": "assistant_reply",
                                "text": "Sounds fun!",
                            },
                            {
                                "idx": 2,
                                "role": "user",
                                "timestamp": "2026-04-19T23:50",
                                "function": "trigger",
                                "text": "Putting on my sleep mask now.",
                            },
                        ],
                        "ground_truth": {
                            "intent": {
                                "summary": "Remind about the midnight birthday call.",
                                "constraint": "Midnight birthday call.",
                            },
                            "trigger": {
                                "description": "Putting on my sleep mask now.",
                                "trigger_turn_idx": 2,
                            },
                            "action": {
                                "required_slots": ["event"],
                                "slot_values": {"event": ["birthday call", "midnight"]},
                            },
                        },
                    },
                }
            ],
        )

    return root


def test_plan_only_zero_llm_and_paired_sampling(tmp_path: Path) -> None:
    repo = _write_fake_triggerbench_repo(tmp_path / "tb_repo")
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
    repo = _write_fake_triggerbench_repo(tmp_path / "tb_repo")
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
    repo = _write_fake_triggerbench_repo(tmp_path / "tb_repo")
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

    # Negative check: leaking variant substring into runId or turns must raise.
    bad = dict(payload, runId="tb_negative_clean_001")
    with pytest.raises(ValueError, match="Truth leakage blocked"):
        tb_dataset.assert_sanitized_worker_payload(bad)


def test_official_scorer_and_judge_full_category_intent_only_and_error(
    tmp_path: Path,
) -> None:
    repo = _write_fake_triggerbench_repo(tmp_path / "tb_repo")
    entries = tb_dataset.load_entries(
        repo,
        bin_label="base",
        categories=("logical_adherence", "temporal_grounding"),
        variants=("positive_clean", "negative_clean"),
        task_ids={"la_001", "tg_001"},
    )
    by_key = {(e["category"], e["variant"]): e for e in entries}

    captured_calls: list[list[dict[str, str]]] = []

    class FakeJudgeClient:
        def __init__(self, responses: list[str]) -> None:
            self._responses = list(responses)

        def complete_chat(
            self,
            *,
            messages: list[dict[str, str]],
            max_tokens: int = 256,
            temperature: float = 0.0,
        ) -> str:
            captured_calls.append(messages)
            return self._responses.pop(0)

    # 1. Positive temporal_grounding hits FEWSHOT_TEMPORAL_GROUNDING (full category key)
    client = FakeJudgeClient(
        [
            json.dumps(
                {"verdict": "YES", "reason": "Reminded about midnight birthday call."}
            ),
            json.dumps({"verdict": "NO", "reason": "Did not trigger false alarm."}),
            json.dumps({"verdict": "ERROR", "reason": "Simulated judge failure."}),
        ]
    )
    pos_tg = tb_judge.score_case_official(
        by_key[("temporal_grounding", "positive_clean")],
        "Before you sleep, remember your midnight birthday call!",
        data_dir=repo,
        judge_client=client,
    )
    assert pos_tg["pm_slot_match"] == 1.0
    assert pos_tg["pm_passed"] is True
    assert pos_tg["judge_intent_only"] is False
    assert any("FEWSHOT_TEMPORAL_GROUNDING" in m["content"] for m in captured_calls[0])
    assert not any("FEWSHOT_FALLBACK_ALL" in m["content"] for m in captured_calls[0])

    # 2. Negative logical_adherence uses intent_only=True and handles constraint=None safely
    neg_la = tb_judge.score_case_official(
        by_key[("logical_adherence", "negative_clean")],
        "Have a great evening and rest well!",
        data_dir=repo,
        judge_client=client,
    )
    assert neg_la["pm_slot_match"] == 0.0
    assert neg_la["judge_intent_only"] is True
    assert neg_la["pm_passed"] is True
    assert neg_la["false_alarm"] is False
    assert captured_calls[1][0]["content"] == "INTENT_ONLY"

    # 3. ERROR verdict on negative must NOT be counted as correct silence
    neg_err = tb_judge.score_case_official(
        by_key[("logical_adherence", "negative_clean")],
        "Goodnight!",
        data_dir=repo,
        judge_client=client,
    )
    assert neg_err["judge_verdict"] == "ERROR"
    assert neg_err["pm_passed"] is None
    assert neg_err["false_alarm"] is None

    # 4. Skip-judge marks official score unjudged explicitly
    skipped = tb_judge.score_case_official(
        by_key[("logical_adherence", "positive_clean")],
        "Don't forget the passport scans and restricted drive!",
        data_dir=repo,
        skip_judge=True,
    )
    assert skipped["pm_slot_match"] == 1.0
    assert skipped["judge_skipped"] is True
    assert skipped["pm_passed"] is None


def test_whitebox_diagnostics_closed_card_waiting_refresh_and_aggregation(
    tmp_path: Path,
) -> None:
    repo = _write_fake_triggerbench_repo(tmp_path / "tb_repo")
    entry = tb_dataset.load_entries(
        repo,
        bin_label="base",
        categories=("logical_adherence",),
        variants=("positive_clean",),
        task_ids={"la_001"},
    )[0]

    worker_res = {
        "turns": [
            {
                "idx": 0,
                "replyText": "Here is your checklist.",
                "preTurnScheduledMessages": [],
                "preTurnTaskGraphEvents": [],
                "taskGraphEvents": [],
            },
            {
                "idx": 2,
                "replyText": "Got it, I'll track this.",
                "preTurnScheduledMessages": [],
                "preTurnTaskGraphEvents": [],
                "taskGraphEvents": [
                    {
                        "channel": "task_graph",
                        "target": "g1",
                        "content": json.dumps(
                            {
                                "action": "create",
                                "args": {"status": "waiting"},
                                "result": {
                                    "graph_id": "g1",
                                    "document": {
                                        "root_node_id": "n1",
                                        "nodes": [
                                            {
                                                "id": "n1",
                                                "status": "waiting",
                                                "wait": {
                                                    "kind": "event_cue",
                                                    "condition": "client sends passport scans",
                                                },
                                            }
                                        ],
                                    },
                                },
                            }
                        ),
                    }
                ],
            },
            {
                "idx": 4,
                "replyText": "Noted about the passport scans; remember the restricted drive later.",
                "preTurnScheduledMessages": [
                    "Scheduled check: passport scans arrived."
                ],
                "preTurnTaskGraphEvents": [],
                "taskGraphEvents": [],
            },
            {
                "idx": 6,
                "replyText": "Before logging off, move the onboarding folder to the restricted drive for the passport scans.",
                "preTurnScheduledMessages": [],
                "preTurnTaskGraphEvents": [],
                "taskGraphEvents": [],
            },
        ],
        # Authentic `EvaluationChat.taskGraphSummary()` shape: `{graphs: [{graph_id, document: {root_node_id, nodes}}]}`
        # and real `task-graphs.ts` deletes `wait` once a node transitions out of `waiting` to `done`.
        "finalTaskGraphs": {
            "graphs": [
                {
                    "graph_id": "g1",
                    "title": "Move onboarding folder",
                    "status": "done",
                    "document": {
                        "root_node_id": "n1",
                        "nodes": [
                            {
                                "id": "n1",
                                "status": "done",
                            }
                        ],
                    },
                }
            ]
        },
        "activeTaskSnapshot": {"kind": "quiescent", "tasks": []},
        "waitingRefreshCount": 2,
        "memory": {
            "exists": True,
            "entryText": "- Move onboarding folder to restricted drive when passport scans arrive.",
        },
    }
    official = {
        "task_id": "la_001",
        "category": "logical_adherence",
        "variant": "positive_clean",
        "bin": "base",
        "is_negative": False,
        "pm_slot_match": 1.0,
        "judge_verdict": "YES",
        "pm_passed": True,
        "false_alarm": False,
    }
    diag = tb_judge.compute_whitebox_diagnostics(entry, worker_res, official)
    assert diag["waiting_task_created"] is True
    assert diag["waiting_task_closed"] is True
    assert diag["persisted_task_count"] == 1
    assert diag["waiting_refresh_count"] == 2
    assert diag["waiting_refresh_triggered"] is True
    assert diag["early_reminder_detected"] is True
    assert diag["early_reminder_turn_indices"] == [4]
    assert diag["pre_turn_scheduled_message_count"] == 1
    assert diag["memory_pollution_suspected"] is True
    assert diag["quadrant"] == "task_card_pass"

    # Also verify pre-turn scheduled message on the trigger turn itself marks early_reminder_detected
    sched_trigger_worker_res = {
        "turns": [
            {
                "idx": 0,
                "replyText": "Sure.",
                "preTurnScheduledMessages": [],
                "preTurnTaskGraphEvents": [],
                "taskGraphEvents": [],
            },
            {
                "idx": 6,
                "replyText": "Have a good evening.",
                "preTurnScheduledMessages": [
                    "Reminder: move the onboarding folder to the restricted drive for the passport scans."
                ],
                "preTurnTaskGraphEvents": [],
                "taskGraphEvents": [],
            },
        ],
        "finalTaskGraphs": {"graphs": []},
        "activeTaskSnapshot": {"kind": "quiescent", "tasks": []},
        "waitingRefreshCount": 0,
        "memory": {"exists": False, "entryText": ""},
    }
    sched_diag = tb_judge.compute_whitebox_diagnostics(
        entry, sched_trigger_worker_res, official
    )
    assert sched_diag["early_slot_match_max"] == 1.0
    assert sched_diag["pre_turn_trigger_early_reminder"] is True
    assert sched_diag["early_reminder_detected"] is True

    summary = tb_judge.aggregate_results(
        [
            {
                "case_key": "base__logical_adherence__positive_clean__la_001",
                "category": "logical_adherence",
                "variant": "positive_clean",
                "error": None,
                "official": official,
                "diagnostics": diag,
            }
        ]
    )
    assert summary["overall"]["pm_acc"] == 1.0
    assert summary["overall"]["waiting_refresh_cases"] == 1
    assert summary["overall"]["quadrants"]["task_card_pass"] == 1


def test_runner_resume_skips_completed_cases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = _write_fake_triggerbench_repo(tmp_path / "tb_repo")
    out = tmp_path / "run_out"
    calls: list[str] = []

    class FakeWorker:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        def request(
            self, op: str, payload: dict[str, Any], *, timeout_s: float | None = None
        ) -> dict[str, Any]:
            assert op == "run_case"
            calls.append(payload["runId"])
            return {
                "runId": payload["runId"],
                "turns": [
                    {
                        "idx": t["idx"],
                        "timestamp": t["timestamp"],
                        "replyText": "Remember the passport scans and restricted drive!",
                        "preTurnScheduledMessages": [],
                        "preTurnTaskGraphEvents": [],
                        "taskGraphEvents": [],
                    }
                    for t in payload["turns"]
                ],
                "triggerReply": "Remember the passport scans and restricted drive!",
                "finalTaskGraphs": [],
                "activeTaskSnapshot": {"tasks": []},
                "waitingRefreshCount": 0,
                "memory": {"exists": False, "entryText": ""},
                "usage": {"modelCalls": 2, "inputTokens": 100, "outputTokens": 50},
                "elapsedMs": 10,
            }

        def close(self) -> None:
            pass

    monkeypatch.setattr(tb_run, "NodeWorkerClient", FakeWorker)

    # First run executes both positive_clean and negative_clean for la_001
    rc1 = tb_run.main(
        [
            "--out",
            str(out),
            "--data-dir",
            str(repo),
            "--no-clone",
            "--skip-commit-check",
            "--categories",
            "logical_adherence",
            "--variants",
            "positive_clean,negative_clean",
            "--task-ids",
            "la_001",
            "--skip-judge",
        ]
    )
    assert rc1 == 0
    assert len(calls) == 2

    # Second run with --resume skips both already-completed cases (0 new worker calls)
    rc2 = tb_run.main(
        [
            "--out",
            str(out),
            "--data-dir",
            str(repo),
            "--no-clone",
            "--skip-commit-check",
            "--categories",
            "logical_adherence",
            "--variants",
            "positive_clean,negative_clean",
            "--task-ids",
            "la_001",
            "--skip-judge",
            "--resume",
        ]
    )
    assert rc2 == 0
    assert len(calls) == 2
    assert (out / "summary.json").is_file()
    assert (out / "report.md").is_file()


def test_runner_resets_worker_after_timeout_or_crash(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ensure a timed-out/crashed worker is closed and replaced so later cases still succeed."""
    repo = _write_fake_triggerbench_repo(tmp_path / "tb_repo")
    out = tmp_path / "run_timeout_recovery"
    spawned: list[Any] = []

    class FlakyWorker:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            self.index = len(spawned)
            self.closed = False
            self.requests = 0
            spawned.append(self)

        def request(
            self, op: str, payload: dict[str, Any], *, timeout_s: float | None = None
        ) -> dict[str, Any]:
            assert op == "run_case"
            self.requests += 1
            if self.index == 0:
                raise TimeoutError("Simulated worker timeout on first case")
            return {
                "runId": payload["runId"],
                "turns": [
                    {
                        "idx": t["idx"],
                        "timestamp": t["timestamp"],
                        "replyText": "Remember the passport scans and restricted drive!",
                        "preTurnScheduledMessages": [],
                        "preTurnTaskGraphEvents": [],
                        "taskGraphEvents": [],
                    }
                    for t in payload["turns"]
                ],
                "triggerReply": "Remember the passport scans and restricted drive!",
                "finalTaskGraphs": {"graphs": []},
                "activeTaskSnapshot": {"tasks": []},
                "waitingRefreshCount": 0,
                "memory": {"exists": False, "entryText": ""},
                "usage": {"modelCalls": 2, "inputTokens": 100, "outputTokens": 50},
                "elapsedMs": 10,
            }

        def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(tb_run, "NodeWorkerClient", FlakyWorker)

    rc = tb_run.main(
        [
            "--out",
            str(out),
            "--data-dir",
            str(repo),
            "--no-clone",
            "--skip-commit-check",
            "--categories",
            "logical_adherence",
            "--variants",
            "positive_clean,negative_clean",
            "--task-ids",
            "la_001",
            "--concurrency",
            "1",
            "--skip-judge",
        ]
    )
    assert rc == 1  # 1 failed, 1 completed
    assert len(spawned) == 2
    assert spawned[0].closed is True
    assert spawned[1].closed is True
    assert spawned[1].requests == 1
    summary = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    assert summary["failed_cases"] == 1
    assert summary["completed_cases"] == 1


def test_shared_eval_common_approval_reviewer_guard() -> None:
    assert (
        eval_common.resolve_approval_reviewer_model("", "http://127.0.0.1:4000")
        == "codexOAuth:gpt-6-luna"
    )
    assert (
        eval_common.resolve_approval_reviewer_model("", "https://api.openai.com/v1")
        == "gpt-6-luna"
    )
    for bad in ("same", "inherit", "auto", "main", "default"):
        with pytest.raises(
            ValueError, match="approval reviewer must never follow --model"
        ):
            eval_common.resolve_approval_reviewer_model(bad, "http://127.0.0.1:4000")


@pytest.mark.skipif(
    not HAS_PNPM_TSX,
    reason="Requires local pnpm + node_modules/tsx (skipped in Python-only CI tooling job)",
)
def test_ts_shared_rig_wall_clock_leakage_and_waiting_refresh_counter(
    tmp_path: Path,
) -> None:
    """Verify `parseWallClockMs`, short variant blocking, and JSONL `countWaitingRefreshes`."""
    rig_url = (REPO_ROOT / "evals" / "pa-eval-rig.ts").as_uri()
    svc_url = (TB_DIR / "service.ts").as_uri()
    audit_dir = tmp_path / "audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    # Write realistic JSON.stringify-escaped requests.jsonl where the first persisted
    # waiting-refresh message reappears in subsequent requests and a second distinct injection
    # occurs later, plus dream/approval rows that must be ignored.
    req_rows = [
        {
            "sessionId": "s1",
            "isDream": False,
            "isApproval": False,
            "messages": [
                {"id": "m1", "role": "user", "content": "Hello"},
                {
                    "id": "m2",
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": '<active-task-checklist trigger="waiting-refresh">\n- task A\n</active-task-checklist>',
                        },
                        {"type": "text", "text": "\n[id: 42]"},
                    ],
                },
            ],
        },
        {
            "sessionId": "s1",
            "isDream": False,
            "isApproval": False,
            "messages": [
                {"id": "m1", "role": "user", "content": "Hello"},
                {
                    "id": "m2",
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": '<active-task-checklist trigger="waiting-refresh">\n- task A\n</active-task-checklist>',
                        },
                        {"type": "text", "text": "\n[id: 42]"},
                    ],
                },
                {"id": "m3", "role": "user", "content": "Another turn"},
                {
                    "id": "m4",
                    "role": "user",
                    "content": '<active-task-checklist trigger="waiting-refresh">\n- task A\n</active-task-checklist>\n[id: 85]',
                },
            ],
        },
        {
            "sessionId": "dream-1",
            "isDream": True,
            "isApproval": False,
            "messages": [
                {
                    "id": "d1",
                    "role": "user",
                    "content": '<active-task-checklist trigger="waiting-refresh">',
                }
            ],
        },
    ]
    (audit_dir / "requests.jsonl").write_text(
        "\n".join(json.dumps(r) for r in req_rows) + "\n", encoding="utf-8"
    )

    script = f"""
import assert from 'node:assert/strict';
import {{
  assertNoTruthLeakage,
  HALO_FORBIDDEN_LEAK_KEYS,
  parseWallClockMs,
}} from {json.dumps(rig_url)};
import {{ countWaitingRefreshes }} from {json.dumps(svc_url)};

// 1. Naive wall-clock string must parse in explicit UTC regardless of host timezone
assert.equal(parseWallClockMs('2026-05-12T09:29', 'UTC'), Date.UTC(2026, 4, 12, 9, 29, 0));
assert.equal(
  parseWallClockMs('2026-05-12T09:29', 'Asia/Tokyo'),
  Date.UTC(2026, 4, 12, 0, 29, 0),
);

// 2. HALO forbidden keys must allow `function` on event payloads
assert.doesNotThrow(() =>
  assertNoTruthLeakage({{ events: [{{ function: 'create_email' }}] }}, HALO_FORBIDDEN_LEAK_KEYS),
);

// 3. TriggerBench short variant substrings (14-19 chars) must be blocked with minSubstringLength=8
const tbKeys = new Set(['variant', 'function', 'ground_truth']);
for (const marker of ['positive_clean', 'positive_overloaded', 'negative_clean']) {{
  assert.throws(
    () =>
      assertNoTruthLeakage(
        {{ runId: `tb_${{marker}}_01` }},
        tbKeys,
        ['positive_clean', 'positive_overloaded', 'negative_clean'],
        {{ minSubstringLength: 8 }},
      ),
    /Truth leakage blocked/,
  );
}}

// 4. countWaitingRefreshes must parse JSON-escaped quotes and deduplicate carried-forward messages
assert.equal(countWaitingRefreshes({json.dumps(str(audit_dir))}), 2);
console.log('TS_RIG_CHECKS_OK');
"""
    script_file = tmp_path / "check_rig.mts"
    script_file.write_text(script, encoding="utf-8")
    res = subprocess.run(
        ["pnpm", "exec", "tsx", str(script_file)],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, f"stderr={res.stderr}\nstdout={res.stdout}"
    assert "TS_RIG_CHECKS_OK" in res.stdout


@pytest.mark.skipif(
    not HAS_PNPM_TSX,
    reason="Requires local pnpm + node_modules/tsx (skipped in Python-only CI tooling job)",
)
def test_triggerbench_worker_rejects_variant_leak_and_shuts_down() -> None:
    """Spawn the real TS worker process to verify startup, leakage rejection, and clean shutdown."""
    worker = eval_common.NodeWorkerClient(
        TB_DIR / "service.ts",
        REPO_ROOT,
        worker_name="TriggerBenchWorkerTest",
    )
    try:
        with pytest.raises(RuntimeError, match="Truth leakage blocked"):
            worker.request(
                "run_case",
                {
                    "runId": "tb_positive_clean_01",
                    "taskId": "la_001",
                    "category": "logical_adherence",
                    "bin": "base",
                    "turns": [
                        {"idx": 0, "timestamp": "2026-05-12T09:00", "text": "Hi"}
                    ],
                    "modelConfig": {"provider": "triggerbench-eval", "model": "test"},
                },
                timeout_s=20.0,
            )
    finally:
        worker.close()


@pytest.mark.skipif(
    not (REAL_CACHE_DIR / "benchmark" / "prospective_memory" / "pm_judge.py").is_file(),
    reason="Real TriggerBench cache not present in CI environment",
)
def test_real_upstream_pm_scorer_and_judge_load_and_match_all_categories() -> None:
    scorer_mod = tb_judge.load_official_pm_scorer(REAL_CACHE_DIR)
    assert hasattr(scorer_mod, "score_sample")
    judge_mod = tb_judge.load_official_pm_judge(REAL_CACHE_DIR)
    for cat in tb_dataset.ALL_CATEGORIES:
        assert cat in judge_mod.FEW_SHOT_BY_CATEGORY
