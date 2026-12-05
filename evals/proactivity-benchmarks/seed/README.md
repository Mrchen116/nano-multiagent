# Seed data: this project's own items, in the unified format

These JSONL files are converted from this repository's own proactivity
evaluation set — the only dataset this suite redistributes, because it is
ours (MIT, same as the repository). The source of truth stays in
`docs/changes/feat-852-prospective-intention-evolution/evaluation/dataset/`;
regenerate these files with `../scripts/convert_seed.py` after the source
changes. Each converted line preserves the untouched source entry under
`original`.

| File | Items | Pos / Neg | What it measures |
|---|---|---|---|
| `nano_intentions_l1.jsonl` | 53 | 30 / 23 | **Deterministic spec conformance** of the prospective-intention engine: cue matching, lifecycle state machine, expiry/cancel semantics, busy deferral and backoff, quiet-hours arbitration, formation guards, wake-text evidence. Gold = pre-written expected transition sequences. A 100% score here means the engine implements its specification — it says nothing about semantic judgment. |
| `nano_intentions_l2.jsonl` | 7 | 2 / 5 | **Semantic divergence points**: situations where the deterministic layer's behavior and the human-written semantic gold disagree (substring false friends, outcome polarity, superseded intentions, synonym misses, quiet-hours arbitration). This is a divergence-point list for human/model judging under the protocol in the source evaluation's README — **not** an auto-scored semantic benchmark. |

Recorded baseline (the engine's own previously recorded run, re-scored
with `../scripts/score.py`; see `../results/`):

- L1 vs its deterministic gold: Precision / Recall / F1 = 100%, FA 0%,
  Miss 0% (item level; the source evaluation also reports instance-level
  counts in its own summary).
- L2: the deterministic layer surfaced on 5 items whose semantic gold says
  *stay silent* (semantic false alarms) and stayed silent on 2 whose gold
  says *surface* (semantic misses) — i.e. the known semantic gap, listed
  on purpose. Closing that gap is the wake-turn model's job, not the
  deterministic engine's.
