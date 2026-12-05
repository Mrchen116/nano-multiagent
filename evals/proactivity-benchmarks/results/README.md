# Recorded baseline results (seed set only)

`baseline_predictions_l1.jsonl` / `baseline_predictions_l2.jsonl` are the
prospective-intention engine's surface decisions from its previously
recorded evaluation run (source: `docs/changes/feat-852-prospective-
intention-evolution/evaluation/results/raw-results.json`, `surfaced` =
some intention's observed transition sequence reached `issued`).
`seed_baseline_l1.json` / `seed_baseline_l2.json` are those predictions
re-scored against the unified-format gold with `../scripts/score.py`:

- L1 (deterministic gold): TP 30 / FP 0 / FN 0 / TN 23 — P/R/F1 100%,
  FA 0%, Miss 0%. This is spec conformance of a deterministic engine.
- L2 (semantic gold): TP 0 / FP 5 / FN 2 / TN 0 — the deterministic layer
  diverges from human semantic gold on all 7 listed divergence points
  (5 semantic false alarms, 2 semantic misses). Expected and documented;
  see `../seed/README.md`.
