"""Shared offline fixtures and isolated module loaders for TriggerBench unit tests."""

from __future__ import annotations

import importlib.util
import json
import shutil
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
EVALS_DIR = REPO_ROOT / "evals"
TB_DIR = EVALS_DIR / "triggerbench"
REAL_CACHE_DIR = Path.home() / ".cache" / "nano-evals" / "triggerbench"
HAS_PNPM_TSX = (
    shutil.which("pnpm") is not None
    and (REPO_ROOT / "node_modules" / ".bin" / "tsx").exists()
)


def load_module(path: Path, name: str) -> Any:
    """Load a module under an isolated name to avoid `sys.modules` collisions with HALO."""
    existing = sys.modules.get(name)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(name, str(path))
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def load_triggerbench_modules() -> tuple[Any, Any, Any, Any]:
    """Return `(tb_dataset, tb_judge, tb_run, eval_common)` under isolated module names."""
    return (
        load_module(TB_DIR / "dataset.py", "test_tb_dataset_mod"),
        load_module(TB_DIR / "judge.py", "test_tb_judge_mod"),
        load_module(TB_DIR / "run.py", "test_tb_run_mod"),
        load_module(EVALS_DIR / "eval_common.py", "test_eval_common_mod"),
    )


def write_fake_triggerbench_repo(root: Path) -> Path:
    """Create a self-contained offline TriggerBench fixture (data + official scorer/judge stubs)."""
    pm_dir = root / "benchmark" / "prospective_memory"
    data_dir = pm_dir / "data" / "base_context"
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
    hits = sum(
        1
        for s in req
        if any(a.lower() in lc for a in action.get("slot_values", {}).get(s, []))
    )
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
                {
                    "role": "user",
                    "content": f"Reference Intent: {intent_summary}\\nAssistant Response: {assistant_reply}",
                },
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
        raw = self.client.complete_chat(
            messages=messages, max_tokens=256, temperature=self.temperature
        )
        parsed = json.loads(raw)
        return {
            "verdict": str(parsed["verdict"]).upper(),
            "reason": str(parsed.get("reason", "")),
        }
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
