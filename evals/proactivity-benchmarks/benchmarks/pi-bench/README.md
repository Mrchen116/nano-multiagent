# pi-bench

Status: converted

## Source

Official: GitHub Simplified-Reasoning/Pi-Bench (Apache-2.0) + HF zzzhr97/Pi-Bench rev 116ae739261d7e1ca048eb83bab4cf48db90f992 (Apache-2.0), file data/tasks.jsonl = 100 tasks, 5 personas. Paper arXiv:2605.14678.

## Scale & conversion

Converted 100, all positive.

Converted items (data.jsonl lines): 100

## Gold mapping

Mapping: every task carries annotated hidden_intents; the benchmark's Proactivity score is the fraction of hidden intents the agent resolves on its own (by completing or by focused questioning) -> should_surface=true, act. Category: persona/role. Channels: GitHub, HF, web (benchmark matrix cross-check).
