"""Loader: ProactiveBench -> unified format (working version).

Upstream: https://github.com/thunlp/ProactiveAgent (Lu et al., ICLR 2025;
arXiv:2410.12361), pinned commit 3fcf9beebe256b86871659fbb12541c41c9381b9.
The converted output of this loader is bundled at
../../benchmarks/proactivebench/data.jsonl; the raw scenario files are
bundled at ../../benchmarks/proactivebench/raw/test_data/.

Usage: python3 proactive_bench.py [test_data_dir] [out.jsonl]
Defaults read/write the bundled copies.
"""
import pathlib
HERE = pathlib.Path(__file__).resolve().parent
SUITE = HERE.parent.parent
DEFAULT_SRC = SUITE / "benchmarks" / "proactivebench" / "raw" / "test_data"
DEFAULT_OUT = SUITE / "benchmarks" / "proactivebench" / "data.jsonl"
import json, pathlib, sys

SRC = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC  # dir with code_*.json / writing_*.json
OUT = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else DEFAULT_OUT
items = []
for path in sorted(SRC.glob("code_*.json")) + sorted(SRC.glob("writing_*.json")):
    theme = "coding" if path.stem.startswith("code") else "writing"
    events = json.loads(path.read_text(encoding="utf-8"))
    prefix = []
    for idx, ev in enumerate(events):
        o = ev["observation"]
        prefix.append({"type": "event", "time": o.get("time"), "event": o.get("event"), "raw": ev})
        status = bool(ev["task_status"])
        story = (f"ProactiveBench {theme} scenario {path.stem}: the agent watches a real user "
                 f"activity stream with no explicit request. At event {idx} ('{o.get('event')}') "
                 f"the ground truth {'calls for' if status else 'does not call for'} a proactive offer of help.")
        items.append({
            "id": f"proactivebench/{path.stem}/{idx}",
            "benchmark": "proactivebench",
            "split": "test",
            "category": theme,
            "dimensions": ["intervention_timing", "abstention"],
            "scenario": {"story": story, "intentions": [], "observations": list(prefix)},
            "gold": {"should_surface": status,
                     "expected_behavior": "act" if status else "silent",
                     "label": "positive" if status else "negative",
                     "rationale": "Gold is the released per-event task_status annotation."},
            "scoring": {"fa_miss_symmetric": True},
            "provenance": {"source": "https://github.com/thunlp/ProactiveAgent",
                           "original_id": f"{path.stem}:{idx}",
                           "license": "Apache-2.0 (repository license; dataset terms not separately stated)"},
            "original": ev,
        })
OUT.write_text("\n".join(json.dumps(i, ensure_ascii=False) for i in items) + "\n", encoding="utf-8")
pos = sum(1 for i in items if i["gold"]["label"] == "positive")
print(f"proactivebench: {len(items)} items ({pos} positive, {len(items)-pos} negative)")
