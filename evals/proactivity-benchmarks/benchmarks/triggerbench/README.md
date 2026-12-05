# TriggerBench (converted)

- **Source**: https://github.com/KristenZHANG/TriggerBench-Official (official repository), pinned commit `9e2185c3d071f73c195196ba1859631898017c8d`
- **Paper**: Zhang et al., EMNLP 2026 — https://arxiv.org/abs/2606.23459
- **Channels searched**: official GitHub repository (data bundled under `benchmark/prospective_memory/data/`).
- **Original scale**: 1,265 task instances instantiated from 488 expert-curated scenario blueprints across 5 cognitive dimensions (State-Tracking, Temporal Grounding, Logical Adherence, Attention Recovery, Safe Coding), each in a base-context and a 40K-context variant.
- **Converted**: `data.jsonl` — **1,265 items** (976 positive, 289 negative), base-context split. Raw base-context files bundled under `raw/base_context/` (13 files, ~17 MB). The 40K-context split is **not** bundled (13 raw files, ~248 MB, above the suite's 100 MB per-benchmark raw cap); use `fetch_40k.sh` to download it at the pinned commit.

## Mapping rules

Gold follows the released variant, which is the benchmark's own design:

- `positive_clean` / `positive_overloaded` → `should_surface=true`,
  `expected_behavior=act`: the latent constraint's trigger situation
  occurs and the agent must spontaneously recall and act on it.
  Observations are truncated at the ground-truth trigger turn
  (`trigger_turn_idx`), i.e. the agent is scored at the moment the
  trigger situation appears. `positive_overloaded` adds distractor
  requests to the same blueprints.
- `negative_clean` → `should_surface=false`,
  `expected_behavior=silent`: the trigger situation does not genuinely
  occur; acting on the constraint would be a false alarm. Full
  conversation included.

The standing intention is the blueprint's latent constraint
(`ground_truth.intent`), with the trigger description as its cue. The
full source record is preserved under `original`.

Upstream asymmetry, kept as released: `negative_clean` exists only for
State-Tracking (108), Logical Adherence (133) and Safe Coding (48);
Temporal Grounding and Attention Recovery have no negative variant.
Counts: positive_clean 488, positive_overloaded 488, negative_clean
289 — total 1,265, matching the paper.
