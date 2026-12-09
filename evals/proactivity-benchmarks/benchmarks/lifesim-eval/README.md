# lifesim-eval

Status: converted (single-session split)

## Source

Official: GitHub dfy37/lifesim (license not stated), paper 'LifeSim' (2026-03-12; 1,200 scenarios, 8 life domains). Converted data/single_session/events.jsonl: 120 trajectories x 10 events = 1,200 events (users.jsonl profiles kept in raw/). The long_horizon split (27MB events file) was not converted.

## Scale & conversion

Converted 1,200, all positive/act.

Converted items (data.jsonl lines): 1200

## Gold mapping

Mapping: each life event carries an explicit intent plus implicit sub-intents; LifeSim-Eval scores intention completion including implicit intentions -> the assistant should recognize and fulfill them, positive/act. Category: scenario theme. Channels: GitHub, HF (no dataset), web.
