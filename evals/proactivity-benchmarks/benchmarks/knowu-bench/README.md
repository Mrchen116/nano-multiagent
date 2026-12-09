# knowu-bench

Status: converted (agent-user-interaction subset index)

## Source

Official: GitHub ZJU-REAL/KnowU-Bench (Apache-2.0), arXiv:2604.08455. The benchmark's 192 tasks (42 general + 86 personalized + 64 proactive) are defined as Python task classes in the repo (not downloaded/executed per collection policy). The repo's one data index, src/knowu_bench/agent_interaction_tasks.jsonl (46 tasks), is converted here.

## Scale & conversion

Converted 46, all positive/observe.

Converted items (data.jsonl lines): 46

## Gold mapping

Mapping: membership in the agent-user-interaction subset = the task can only be completed by interacting with / asking the user (preference elicitation) -> should_surface=true, expected_behavior=observe. README caveat: this is the interaction-subset index, not the full 192-task suite, whose proactive act/silent split lives in task code. Channels: GitHub, HF (no dataset), web.
