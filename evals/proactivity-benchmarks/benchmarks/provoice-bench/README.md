# provoice-bench

Status: converted

## Source

Official: GitHub overji/ProVoice-Bench + HF overji/ProVoice-Bench rev 6f898da38dfa506386882420e99e607541efd83b (license not stated on card; Interspeech 2026). data.json = 1,182 samples across 4 tasks (single_turn_taking 422, digital_memory 360, long_turn_taking 250, environment_sensing 150). Audio wavs (1.5GB) NOT downloaded; data.json only.

## Scale & conversion

Converted 1,182: 591 positive / 591 negative (exactly balanced, as released).

Converted items (data.jsonl lines): 1182

## Gold mapping

Mapping: the sample's conversation contains a ground-truth model intervention turn (speech or tool call) = the agent should intervene at that point -> positive/act; no model turn = the monitored trigger never legitimately fires -> negative/silent. Category: task_name. Channels: GitHub, HF, web.
