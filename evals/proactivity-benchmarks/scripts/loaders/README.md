# Loaders for third-party benchmarks

As of the 2026-12-03 edition, this suite **bundles converted data** for
71 of the 96 catalogued benchmarks under `../../benchmarks/<id>/` (see
the inclusion policy in `../../README.md`). The loaders here are the
working converters for the three benchmarks closest to this project —
they regenerate the bundled `data.jsonl` from the bundled raw files
(default paths) or from a fresh upstream download:

| Loader | Benchmark | Official source | Bundled conversion |
|---|---|---|---|
| `pm_bench.py` | PM-Bench | https://github.com/genglinliu/PMBench @ `e1093c47` | `../../benchmarks/pm-bench/` (83 items + raw week file) |
| `proactive_bench.py` | ProactiveBench | https://github.com/thunlp/ProactiveAgent @ `3fcf9bee` | `../../benchmarks/proactivebench/` (233 items + raw scenarios) |
| `trigger_bench.py` | TriggerBench | https://github.com/KristenZHANG/TriggerBench-Official @ `9e2185c3` | `../../benchmarks/triggerbench/` (1,265 items, base split + raw; 40K split via `fetch_40k.sh` there) |

| Loader | Benchmark | Status |
|---|---|---|
| `pro_agent_bench.py` | ProAgentBench | Skeleton only. The paper releases data/code through an anonymized 4open.science link; a 10-event unlabeled preview mirror exists on Hugging Face and is mirrored under `../../benchmarks/proagentbench/raw/`, but the labeled full release (SQLite + ~100k screenshots) is not publicly downloadable in convertible form — see `../../benchmarks/proagentbench/README.md`. |

For every other catalog benchmark, the converted data, the mapping
rules, and the fetch script (for oversized sets) live in its own
`../../benchmarks/<id>/` folder; `../../catalog.json` records the
inclusion status, pinned source version, and actual converted item
count for each one. Validate any regenerated output with
`../validate.py` before scoring.
