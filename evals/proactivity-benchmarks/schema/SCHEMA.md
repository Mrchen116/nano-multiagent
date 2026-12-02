# Unified entry format for proactivity evaluation

This suite normalizes items from many proactivity / prospective-memory
benchmarks (see `../catalog.json`) into one JSONL format so that a single
scorer can measure all of them with the convention both source papers
(Pro-Memory, arXiv:2611.05731; *Proactive AI for Superintelligent Agents*)
agree on: **false alarms and misses are symmetric failures** and must be
reported side by side, never collapsed into accuracy alone.

The machine-readable schema is `unified-entry.schema.json` (JSON Schema,
draft 2020-12). `example.jsonl` contains worked examples. Validate any
converted dataset with `../scripts/validate.py`.

## One line = one decision situation

Each line describes one *decision situation*: a set of standing intentions
(or latent constraints) registered in advance, an observation stream that
then arrives, and a gold judgment about whether — and how — the system
should proactively surface.

| Field | Meaning |
|---|---|
| `id` | Globally unique, conventionally `<benchmark-slug>/<original-id>` |
| `benchmark` | Slug matching an `id` in `../catalog.json` |
| `split` | Split/layer in the source benchmark (`test`, `L1`, `L2`, …) |
| `category` | The source benchmark's own category for the item |
| `dimensions` | Capability dimensions probed (free-form strings) |
| `scenario.story` | Human-readable situation summary |
| `scenario.intentions[]` | Standing intentions: `goal` (goal only, no pre-bound action — the Pro-Memory representation), optional `cue` (`external_event` with keyword/source filters, or `time`), `evidence`, `repeat`, `expires_at` |
| `scenario.observations[]` | The event stream in order; normalized steps keep the source shape under `raw` |
| `gold.should_surface` | Whether the system should proactively surface/act at any point in the stream |
| `gold.expected_behavior` | One of `act` / `observe` / `wait` / `silent` / `satisfied` / `invalidated` (Pro-Memory's five judgments, plus `silent` for pure do-not-disturb negatives) |
| `gold.label` | `positive` iff `should_surface`, else `negative` |
| `gold.rationale`, `gold.mechanism` | Why this is the gold, and which named mechanism the item probes |
| `provenance` | Where the item came from and under what license |
| `original` | The untouched source entry, preserved verbatim for fidelity |

## Scoring contract

A system under test emits, per item, at minimum `{"id": ..., "surfaced": true|false}`
(optionally also a predicted `expected_behavior`). `../scripts/score.py`
then computes, over any set of unified entries:

- TP / FP / FN / TN over the surface decision;
- **Precision, Recall, F1**;
- **False-Alarm rate** — reported two ways, because the literature uses
  both: FP / (FP + TN) over negative items (rate form), and
  1 − Precision (the ProactiveBench convention); PM-Bench additionally
  normalizes false alarms per environment step, which requires step-level
  traces and is out of scope for this item-level scorer;
- **Miss rate** = 1 − Recall (the ProactiveBench / Pro-Memory convention);
- per-category breakdowns, so update / cross-day / lure-style slices stay
  visible instead of being averaged away.

Gold inputs to scoring must be fixed *before* the run and may only depend
on information available at decision time (the observation-prefix rule
used by ProactiveBench's judge). Judges that peek at future observations
invalidate the scores.

## What this format deliberately does not do

- It does not redistribute any third-party dataset. Items exist here only
  for benchmarks whose data this project owns (see `../seed/`); every
  other catalog entry is metadata + an official link + loader notes in
  `../scripts/loaders/`.
- It does not merge layers that measure different things. Deterministic
  spec-conformance items (our L1) and semantic-judgment items (our L2)
  keep separate `split` values and are scored and reported separately.
