#!/usr/bin/env python3
"""Convert this project's own proactivity eval dataset (L1 + L2) into the
unified entry format (see ../schema/SCHEMA.md).

Source of truth (unchanged, not duplicated):
  docs/changes/feat-852-prospective-intention-evolution/evaluation/dataset/l1.jsonl
  docs/changes/feat-852-prospective-intention-evolution/evaluation/dataset/l2.jsonl

Gold derivation:
  L1 - should_surface iff some intention's gold transition sequence reaches
       'issued' (the deterministic engine's own gold standard).
  L2 - should_surface from the item's semantic_gold (human-written); the
       rationale and mechanism are carried into gold.*.

Usage: python3 convert_seed.py [--source-dir DIR] [--out-dir DIR]
Defaults resolve relative to this script's location in the repo.
"""
import argparse
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
SUITE = HERE.parent
REPO = SUITE.parents[1]
DEFAULT_SRC = REPO / "docs/changes/feat-852-prospective-intention-evolution/evaluation/dataset"


def convert(entry):
    layer = entry.get("layer")
    intentions = []
    for it in entry.get("setup", {}).get("intentions", []):
        intentions.append({k: v for k, v in {
            "key": it.get("key"),
            "goal": it.get("goal"),
            "cue": it.get("cue"),
            "evidence": it.get("evidence"),
            "repeat": it.get("repeat"),
            "expires_at": it.get("expires_at"),
        }.items() if v is not None})
    observations = []
    for step in entry.get("script", []):
        obs = {"type": step.get("type"), "raw": step}
        if step.get("type") == "event":
            obs["event"] = step.get("event")
        observations.append(obs)

    if layer == "L2" and "semantic_gold" in entry:
        sg = entry["semantic_gold"]
        should = bool(sg["should_surface"])
        gold = {k: v for k, v in {
            "should_surface": should,
            "expected_behavior": "act" if should else "silent",
            "label": "positive" if should else "negative",
            "rationale": sg.get("rationale"),
            "mechanism": sg.get("mechanism"),
        }.items() if v is not None}
    else:
        expect = entry.get("expect", {})
        transitions = expect.get("transitions", {})
        should = any("issued" in seq for seq in transitions.values())
        if not transitions:
            should = any(s == "issued" for s in expect.get("states", {}).values())
        gold = {
            "should_surface": should,
            "expected_behavior": "act" if should else "silent",
            "label": "positive" if should else "negative",
        }

    return {
        "id": f"nano-proactivity-eval/{entry['id']}",
        "benchmark": "nano-proactivity-eval",
        "split": layer,
        "category": entry.get("category"),
        "dimensions": entry.get("dimensions", []),
        "scenario": {
            "story": entry.get("story"),
            "intentions": intentions,
            "observations": observations,
        },
        "gold": gold,
        "scoring": {"fa_miss_symmetric": True},
        "provenance": {
            "source": "docs/changes/feat-852-prospective-intention-evolution/evaluation/dataset/",
            "original_id": entry["id"],
            "license": "MIT (same as this repository)",
        },
        "original": entry,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source-dir", default=str(DEFAULT_SRC))
    ap.add_argument("--out-dir", default=str(SUITE / "seed"))
    args = ap.parse_args()
    src = pathlib.Path(args.source_dir)
    out = pathlib.Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for layer, fname in (("l1", "nano_intentions_l1.jsonl"), ("l2", "nano_intentions_l2.jsonl")):
        rows = [json.loads(l) for l in (src / f"{layer}.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
        converted = [convert(r) for r in rows]
        with open(out / fname, "w", encoding="utf-8") as f:
            for c in converted:
                f.write(json.dumps(c, ensure_ascii=False) + "\n")
        pos = sum(1 for c in converted if c["gold"]["should_surface"])
        print(f"{fname}: {len(converted)} items ({pos} positive / {len(converted) - pos} negative)")


if __name__ == "__main__":
    main()
