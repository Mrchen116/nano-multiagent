# Loaders for third-party benchmarks

This suite **does not redistribute any third-party dataset**. For each
benchmark in `../../catalog.json` we keep metadata, the official link, and
— for the benchmarks closest to this project — a loader skeleton that
shows how to fetch the data from its official source and convert it into
the unified format (`../../schema/SCHEMA.md`) locally, under that
benchmark's own license terms.

| Loader | Benchmark | Official source | License (as verified 2026-12-02) |
|---|---|---|---|
| `pm_bench.py` | PM-Bench | https://github.com/genglinliu/PMBench | No LICENSE file in the repo (GitHub API, 2026-12-02) — treat as all-rights-reserved; do not redistribute |
| `proactive_bench.py` | ProactiveBench | https://github.com/thunlp/ProactiveAgent | Apache-2.0 (repository license; dataset terms not separately verified) |
| `trigger_bench.py` | TriggerBench | https://github.com/KristenZHANG/TriggerBench-Official | MIT |
| `pro_agent_bench.py` | ProAgentBench | arXiv:2602.04482 (data/code via an anonymized link in the paper) | Not verified — no stable public repository was confirmed |

Each loader is a skeleton: it documents the expected upstream layout,
maps upstream fields onto the unified format, and raises `NotImplementedError`
at the exact point where the upstream layout must be confirmed against the
downloaded release. That is deliberate — field layouts change between
releases, and a loader that guesses silently would produce wrong gold
labels. Confirm the layout, fill in the mapping, and validate the output
with `../validate.py` before scoring.

For all other catalog benchmarks (survey-catalogued, metadata-only), the
same pattern applies: download from the official link in `catalog.json`,
write a small converter against `../../schema/unified-entry.schema.json`,
and keep the converted data out of this repository unless the benchmark's
license explicitly allows redistribution.
