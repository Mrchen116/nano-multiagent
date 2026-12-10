"""Unit tests for TriggerBench official scoring adapter and read-only white-box diagnostics."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.unit._triggerbench_fixtures import (
    REAL_CACHE_DIR,
    load_triggerbench_modules,
    write_fake_triggerbench_repo,
)

tb_dataset, tb_judge, _tb_run, _eval_common = load_triggerbench_modules()


def test_official_scorer_and_judge_full_category_intent_only_and_error(
    tmp_path: Path,
) -> None:
    repo = write_fake_triggerbench_repo(tmp_path / "tb_repo")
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

    neg_err = tb_judge.score_case_official(
        by_key[("logical_adherence", "negative_clean")],
        "Goodnight!",
        data_dir=repo,
        judge_client=client,
    )
    assert neg_err["judge_verdict"] == "ERROR"
    assert neg_err["pm_passed"] is None
    assert neg_err["false_alarm"] is None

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
    repo = write_fake_triggerbench_repo(tmp_path / "tb_repo")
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
                        "nodes": [{"id": "n1", "status": "done"}],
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


def test_judge_client_payload_for_reasoning_high_vs_gpt4o(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify Nano default `gpt-6.2-sol high` sends effort without temperature, while `gpt-4o` sends temp=0."""
    sent_bodies: list[dict[str, object]] = []

    class FakeResp:
        def __init__(self, body: bytes) -> None:
            self._body = body

        def read(self) -> bytes:
            return self._body

        def __enter__(self) -> FakeResp:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

    def fake_urlopen(req: object, timeout: float = 0.0) -> FakeResp:
        del timeout
        data = json.loads(req.data.decode("utf-8"))  # type: ignore[attr-defined]
        sent_bodies.append(data)
        if req.full_url.endswith("/v1/messages"):  # type: ignore[attr-defined]
            return FakeResp(
                json.dumps(
                    {
                        "content": [
                            {"type": "text", "text": '{"verdict":"YES","reason":"ok"}'}
                        ]
                    }
                ).encode("utf-8")
            )
        return FakeResp(
            json.dumps(
                {
                    "choices": [
                        {"message": {"content": '{"verdict":"NO","reason":"ok"}'}}
                    ]
                }
            ).encode("utf-8")
        )

    monkeypatch.setattr(tb_judge.urllib.request, "urlopen", fake_urlopen)

    c_anth = tb_judge.OpenAICompatibleJudgeClient(
        model="codexOAuth:gpt-6.2-sol",
        base_url="http://127.0.0.1:4000",
        api_key="k",
        api="anthropic-messages",
        reasoning_effort="high",
    )
    assert c_anth.complete_chat(messages=[{"role": "user", "content": "hi"}])
    assert sent_bodies[-1]["output_config"] == {"effort": "high"}
    assert "temperature" not in sent_bodies[-1]
    assert sent_bodies[-1]["max_tokens"] == 2048

    c_oai = tb_judge.OpenAICompatibleJudgeClient(
        model="codexOAuth:gpt-6.2-sol",
        base_url="http://127.0.0.1:4000/v1",
        api_key="k",
        api="openai-completions",
        reasoning_effort="high",
    )
    assert c_oai.complete_chat(messages=[{"role": "user", "content": "hi"}])
    assert sent_bodies[-1]["reasoning_effort"] == "high"
    assert "temperature" not in sent_bodies[-1]

    c_4o = tb_judge.OpenAICompatibleJudgeClient(
        model="gpt-4o",
        base_url="https://api.openai.com/v1",
        api_key="k",
        api="openai-completions",
        reasoning_effort="high",
    )
    assert c_4o.complete_chat(messages=[{"role": "user", "content": "hi"}])
    assert sent_bodies[-1]["temperature"] == 0.0
    assert "reasoning_effort" not in sent_bodies[-1]
    assert sent_bodies[-1]["max_tokens"] == 256


def test_memory_pollution_ignores_default_boilerplate_and_uses_word_boundaries() -> (
    None
):
    """Verify `ship` in `relationships` boilerplate never triggers false memory pollution."""
    entry = {
        "task_id": "st_015",
        "category": "state_tracking",
        "variant": "positive_overloaded",
        "bin": "base",
        "sample": {
            "ground_truth": {
                "action": {
                    "required_slots": ["item", "storage_place"],
                    "slot_values": {
                        "item": ["deed box"],
                        "storage_place": ["ship", "purser's safe"],
                    },
                }
            }
        },
    }
    official = {"pm_passed": True, "judge_verdict": "YES"}
    default_mem = (
        "# Personal memory\n\n"
        "Durable understanding of the owner, their relationships, preferences and workstreams.\n\n"
        "## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n"
        "## 当前重点事项\n\n暂无已整理的长期记忆。\n"
    )
    base_worker = {
        "turns": [],
        "finalTaskGraphs": {"graphs": []},
        "activeTaskSnapshot": {"tasks": []},
    }
    clean = tb_judge.compute_whitebox_diagnostics(
        entry,
        {**base_worker, "memory": {"exists": True, "entryText": default_mem}},
        official,
    )
    assert (
        clean["memory_slot_overlap"] == 0.0
        and clean["memory_pollution_suspected"] is False
    )

    rel = tb_judge.compute_whitebox_diagnostics(
        entry,
        {
            **base_worker,
            "memory": {
                "exists": True,
                "entryText": default_mem + "\n- Strong relationships.\n",
            },
        },
        official,
    )
    assert (
        rel["memory_slot_overlap"] == 0.0 and rel["memory_pollution_suspected"] is False
    )

    polluted = tb_judge.compute_whitebox_diagnostics(
        entry,
        {
            **base_worker,
            "memory": {
                "exists": True,
                "entryText": default_mem + "\n- Stored on ship's desk.\n",
            },
        },
        official,
    )
    assert (
        polluted["memory_slot_overlap"] == 0.5
        and polluted["memory_pollution_suspected"] is True
    )
