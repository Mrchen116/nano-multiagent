# ProactiveBench (converted)

- **Source**: https://github.com/thunlp/ProactiveAgent (official repository), pinned commit `3fcf9beebe256b86871659fbb12541c41c9381b9`
- **Paper**: Lu et al., ICLR 2025 — https://arxiv.org/abs/2410.12361
- **Channels searched**: official GitHub repository (test scenarios bundled under `dataset/test_data/`). 
- **Original scale**: test set = 233 events across 12 scenarios (6 coding + 6 writing); a separate 6,790-event training stream exists upstream for reward-model (Active-RM) training.
- **Converted**: `data.jsonl` — **233 items** (87 positive, 146 negative). Raw scenario files bundled under `raw/test_data/`.

## Mapping rules

One unified item per test event. Gold is the event's own released
`task_status` annotation:

- `task_status=true` → `should_surface=true`, `expected_behavior=act`
  (label `positive`): proactive help was warranted at this event.
- `task_status=false` → `should_surface=false`,
  `expected_behavior=silent` (label `negative`): the agent should have
  abstained.

`scenario.observations` is the scenario's event prefix up to and
including the scored event, mirroring the streaming protocol; the full
source event (including the reference `agent_response.candidate_task`
list) is preserved under `original`.

Not converted: `dataset/reward_data/` (the Active-RM judge's training
data — 6,790 train / test reward pairs). It is training material for
the benchmark's judge model, not benchmark items; fetch it from the
pinned upstream commit if needed.
