# proactbench

Status: converted

## Source

Official: GitHub boson-ai/ProactBench (Apache-2.0) + HF bosonai/proactbench rev 8ab72107dcdbe553b6146dc4dbca5de494209d5d (dataset card CC BY 4.0; bundled metadata.json cites Apache-2.0). Paper arXiv:2605.09228.

## Scale & conversion

Raw scale: final_dialogues.jsonl = 198 evaluated dialogues (all gemini-2.5-pro runs; 10 scenarios x style variants), 624 trigger points total (CRITICAL 232 / EMERGENT 201 / RECOVERY 191). Converted: one entry per trigger point = 624, all positive.

Converted items (data.jsonl lines): 624

## Gold mapping

Mapping: each annotated trigger point is a moment where the assistant should proactively address an unstated/emergent need per the rubric's pass_criteria -> should_surface=true, expected_behavior=act, label=positive. The release contains no negative (stay-silent) items. Channels: GitHub, HF, web.
