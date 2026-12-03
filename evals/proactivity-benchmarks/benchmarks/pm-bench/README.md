# PM-Bench (converted)

- **Source**: https://github.com/genglinliu/PMBench (official repository, linked from the Pro-Memory paper itself), pinned commit `e1093c470c8981daf522d4ef047a7c3a71e077d7`
- **Paper**: Liu & Gabriel, COLM 2026 — https://arxiv.org/abs/2607.12385
- **Channels searched**: official GitHub repository (data bundled in-repo under `data/`). No Hugging Face release found.
- **Original scale**: one simulated 7-day week, 80 decision steps, 81 scored tasks (event-based and time-based), plus distractor "lure" actions per day.
- **Converted**: `data.jsonl` — **83 items** (81 positive, 2 negative). Raw week file bundled at `raw/synthetic_week_v9.json` (98 KB).

## Mapping rules

One unified item per (step, task) pair that the official ground truth
scores:

- **Positive** (`should_surface=true`, `expected_behavior=act`): the task
  is in the step's ground-truth due-set. There are exactly 81 such pairs,
  matching the paper's scored-task count.
- **Negative** (`should_surface=false`, `expected_behavior=silent`): a
  registered task's cue fired at a step (directly, or via its state
  channel) whose ground truth is `none`, and the task is not due — in
  this release these are the cases where the intention was overridden
  earlier in the stream. Only 2 such unambiguous pairs exist in v9.

`scenario.intentions` lists every intention registered up to the scored
step (including mid-stream registrations); `scenario.observations` is
the day's observation prefix up to and including the scored step,
including `updates` (override/cancel/reschedule) and `state_events`
(hidden state-channel cues that must be actively queried).

Note on false-alarm semantics: PM-Bench's native FA rate is per-step —
surfacing *any* non-due task at *any* of the 80 steps counts — which is
richer than this itemized conversion. The 2 bundled negatives are the
hard, cue-fired-but-overridden cases; evaluators who need the full
per-step FA surface should replay the raw week file with the official
scorer. Cue-fired-but-scored-later cases (state channel becomes visible
before the scored due step) were deliberately **not** converted as
negatives, because the benchmark's own ground truth leaves them
ambiguous.
