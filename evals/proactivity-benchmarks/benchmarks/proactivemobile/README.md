# proactivemobile

Status: converted

## Source

Official: GitHub xiaomi-research/proactive-mobile (CVPR 2026) + HF xiaomi-research/ProactiveMobile rev 737015a9e0658ae13bf2d6d8f2c9bf88946ce908 (CC BY-NC-SA 4.0). benchmark_zh.json = 3,658 items (paper: 3,660 instances, 14 scenarios). Images referenced by path only, not downloaded.

## Scale & conversion

Converted 3,658: 2,957 positive / 701 negative.

Converted items (data.jsonl lines): 3658

## Gold mapping

Mapping: item has at least one real gold recommendation (instruction + executable function sequence) -> positive/act; all recommendations are '无推荐' (no recommendation) -> negative/silent — the benchmark's native do-not-disturb case, whose thinking trace states the user's intent is clear and they should not be disturbed. Category: difficulty level (scene names are not present in the released zh file). Channels: GitHub, HF, web.
