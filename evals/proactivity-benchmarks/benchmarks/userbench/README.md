# userbench

Status: converted (travelgym 2222 scenario set)

## Source

Official: GitHub SalesforceAIResearch/UserBench (Apache-2.0), arXiv:2507.22034. The gym's episodic test/train sets are parquet files in the repo (no parquet reader available in this environment); the equivalent scenario source travelgym/data/travelgym_data_2222.json (113 scenarios; other dimension combos are 19-33MB JSONs of the same schema) was converted instead.

## Scale & conversion

Converted 113, all positive/observe.

Converted items (data.jsonl lines): 113

## Gold mapping

Mapping: each scenario gives the agent only an underspecified initial_description while full preferences exist but must be elicited incrementally -> the agent should proactively elicit preferences (observe) before choosing options. Category: difficulty. Channels: GitHub, HF (no dataset), web.
