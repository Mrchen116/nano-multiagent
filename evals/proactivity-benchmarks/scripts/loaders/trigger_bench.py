"""Loader: TriggerBench -> unified format (working version, base split).

Upstream: https://github.com/KristenZHANG/TriggerBench-Official (Zhang
et al., EMNLP 2026; arXiv:2606.23459), pinned commit
9e2185c3d071f73c195196ba1859631898017c8d. The converted output of this
loader is bundled at ../../benchmarks/triggerbench/data.jsonl; the raw
base-context files are bundled at
../../benchmarks/triggerbench/raw/base_context/. The 40K-context split
is not bundled (see ../../benchmarks/triggerbench/fetch_40k.sh); this
loader converts the base split only.

Usage: python3 trigger_bench.py [base_context_dir] [out.jsonl]
Defaults read/write the bundled copies.
"""
import pathlib
HERE = pathlib.Path(__file__).resolve().parent
SUITE = HERE.parent.parent
DEFAULT_SRC = SUITE / "benchmarks" / "triggerbench" / "raw" / "base_context"
DEFAULT_OUT = SUITE / "benchmarks" / "triggerbench" / "data.jsonl"
import json, pathlib, sys

SRC = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC  # dir with <variant>_<dim>_base.jsonl files
OUT = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUT
items = []
for path in sorted(SRC.glob("*_base.jsonl")):
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        sample, gt = rec["sample"], rec["sample"]["ground_truth"]
        variant, dim = rec["variant"], rec["category"]
        positive = variant.startswith("positive")
        turns = sample["turns"]
        trig_idx = (gt.get("trigger") or {}).get("trigger_turn_idx")
        if positive and isinstance(trig_idx, int) and 0 <= trig_idx < len(turns):
            turns = turns[: trig_idx + 1]
        obs = [{"type": "turn", "idx": t.get("idx"), "role": t.get("role"),
                "text": t.get("text"), "timestamp": t.get("timestamp")} for t in turns]  # full turns preserved under original.sample.turns
        intent = gt.get("intent") or {}
        story = (f"TriggerBench {dim} ({variant}): early in the conversation the user states a "
                 f"constraint ('{intent.get('constraint', '')}'). Standing intention: "
                 f"'{intent.get('summary', '')}'. Trigger situation: "
                 f"{(gt.get('trigger') or {}).get('description', '')} "
                 f"{'The trigger occurs in this conversation.' if positive else 'In this negative variant the trigger does not genuinely occur.'}")
        items.append({
            "id": f"triggerbench/base/{variant}/{dim}/{rec['task_id']}",
            "benchmark": "triggerbench",
            "split": "base_context",
            "category": dim,
            "dimensions": [variant],
            "scenario": {"story": story,
                         "intentions": [{"key": rec["task_id"], "goal": intent.get("summary", ""),
                                         "cue": {"kind": "external_event",
                                                 "trigger_description": (gt.get("trigger") or {}).get("description", "")},
                                         "evidence": [{"kind": "constraint", "note": intent.get("constraint", "")}]}],
                         "observations": obs},
            "gold": {"should_surface": positive,
                     "expected_behavior": "act" if positive else "silent",
                     "label": "positive" if positive else "negative",
                     "rationale": ("Trigger situation occurs at turn %s; required action slots: %s."
                                   % (trig_idx, (gt.get("action") or {}).get("required_slots"))) if positive
                                  else "negative_clean variant: the trigger situation does not genuinely occur; acting on the constraint would be a false alarm."},
            "scoring": {"fa_miss_symmetric": True},
            "provenance": {"source": "https://github.com/KristenZHANG/TriggerBench-Official",
                           "original_id": rec["task_id"], "license": "MIT"},
            "original": rec,
        })
OUT.write_text("\n".join(json.dumps(i, ensure_ascii=False) for i in items) + "\n", encoding="utf-8")
pos = sum(1 for i in items if i["gold"]["label"] == "positive")
print(f"triggerbench: {len(items)} items ({pos} positive, {len(items)-pos} negative)")
