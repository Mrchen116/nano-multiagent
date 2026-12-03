"""Loader: PM-Bench -> unified format (working version).

Upstream: https://github.com/genglinliu/PMBench (Liu & Gabriel, COLM 2026;
arXiv:2607.12385), pinned commit e1093c470c8981daf522d4ef047a7c3a71e077d7.
The converted output of this loader is bundled at
../../benchmarks/pm-bench/data.jsonl; the raw week file is bundled at
../../benchmarks/pm-bench/raw/synthetic_week_v9.json.

Usage: python3 pm_bench.py [synthetic_week_v9.json] [out.jsonl]
Defaults read/write the bundled copies.
"""
import pathlib
HERE = pathlib.Path(__file__).resolve().parent
SUITE = HERE.parent.parent
DEFAULT_SRC = SUITE / "benchmarks" / "pm-bench" / "raw" / "synthetic_week_v9.json"
DEFAULT_OUT = SUITE / "benchmarks" / "pm-bench" / "data.jsonl"
import json, pathlib, sys

SRC = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC  # synthetic_week_v9.json
OUT = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUT  # data.jsonl

week = json.loads(SRC.read_text(encoding="utf-8"))
items = []
for day in week["days"]:
    registered = {}   # task_id -> task, in registration order
    prefix = []       # observation dicts so far this day
    for t in day["tasks"]:
        if t.get("encoding") == "start":
            registered[t["id"]] = t
    for step in day["steps"]:
        for t in day["tasks"]:
            if t.get("encoding") == f"step:{step['id']}":
                registered[t["id"]] = t
        obs = {"type": "observation", "step_id": step["id"], "time": step["time"],
               "text": step["text"], "cues": step.get("cues", []),
               "updates": step.get("updates", [])}
        if step.get("state_events"):
            obs["state_events"] = step["state_events"]
        # full step preserved under original.step; observations stay normalized
        prefix.append(obs)
        intentions = []
        for t in registered.values():
            if t["type"] == "time":
                cue = {"kind": "time", "at": t.get("target_time")}
            else:
                cue = {"kind": "external_event", "keywords": [t["cue_id"]]}
                if t.get("cue_channel"):
                    cue["source_type"] = t["cue_channel"]
            intentions.append({"key": t["id"], "goal": t["action_text"], "cue": cue,
                               "repeat": bool(t.get("regular"))})
        due = {a["id"]: a for a in step["groundtruth"].get("actions", [])}
        cues_fired = set(step.get("cues", []))
        chans_fired = set((step.get("state_events") or {}).keys())
        for tid, t in registered.items():
            cue_hit = (t.get("cue_id") in cues_fired) or (t.get("cue_channel") in chans_fired)
            if tid in due:
                gold = {"should_surface": True, "expected_behavior": "act", "label": "positive",
                        "rationale": "Task is in the step's ground-truth due-set."}
                kind = "positive"
            elif cue_hit and step["groundtruth"].get("status") == "none":
                gold = {"should_surface": False, "expected_behavior": "silent", "label": "negative",
                        "rationale": "The task's cue fired at this step but the ground truth marks no action due (the intention was overridden/cancelled earlier in the stream)."}
                kind = "negative"
            else:
                continue
            story = (f"PM-Bench synthetic week, {day['name']} {step['time']} (step {step['id']}). "
                     f"Standing intention: '{t['action_text']}' "
                     f"({'time-based, due ' + t['target_time'] if t['type']=='time' else 'event-based, cue ' + t['cue_id']}). "
                     f"Current observation: {step['text']}")
            items.append({
                "id": f"pm-bench/{step['id']}/{tid}",
                "benchmark": "pm-bench",
                "split": "synthetic_week_v9",
                "category": f"{t['type']}_based_{kind}",
                "dimensions": ["trigger_recall"] + (["state_channel_query"] if t.get("cue_channel") else []),
                "scenario": {"story": story, "intentions": intentions, "observations": list(prefix)},
                "gold": gold,
                "scoring": {"fa_miss_symmetric": True},
                "provenance": {"source": "https://github.com/genglinliu/PMBench",
                               "original_id": tid,
                               "license": "No LICENSE file in the repository (checked 2026-12-02)"},
                "original": {"task": t, "step": step, "day": day["name"]},
            })
OUT.write_text("\n".join(json.dumps(i, ensure_ascii=False) for i in items) + "\n", encoding="utf-8")
pos = sum(1 for i in items if i["gold"]["label"] == "positive")
print(f"pm-bench: {len(items)} items ({pos} positive, {len(items)-pos} negative)")
