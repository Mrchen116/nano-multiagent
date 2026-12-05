# in3

Status: converted (test split)

## Source

Official: GitHub HBX-hbx/Mistral-Interact (a.k.a. thunlp/Tell_Me_More) + HF hbx/IN3 rev 88b4ff86928628fa85d5be7bf40c6dd50cb475d1 (Apache-2.0). Paper arXiv:2402.09205 (ACL 2024). test.jsonl = 108 tasks (95 vague / 13 clear; train.jsonl 1,261 kept in raw/, not converted per test-split rule).

## Scale & conversion

Converted 108: 95 positive / 13 negative.

Converted items (data.jsonl lines): 108

## Gold mapping

Mapping: vague=true (missing details annotated with importance + options) -> agent should proactively query the user, positive/observe; vague=false (clear task) -> negative/silent (proceed without asking). Category: the source task category. Channels: GitHub, HF, web.
