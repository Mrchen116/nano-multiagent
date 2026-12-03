# hil-bench

Status: converted

## Source

Official: GitHub hilbenchauthors/hil-bench + HF ScaleAI/hil-bench rev 045419da0f51f10efc621efdb481a6502df810d5 (license not stated on card). HF release is parquet-only, 200 rows (100 SWE + 100 SQL), fetched via the datasets-server rows API (2 pages x 100) exactly as stored in raw/. Paper: 'HiL-Bench: Do Agents Know When to Ask for Help?' (Scale AI).

## Scale & conversion

Converted 200, all positive: every released task carries 3-5 human-validated blockers. (The no-ask baseline/full-info variants exist in the GitHub harness as environment folders, not as rows in the HF release.)

Converted items (data.jsonl lines): 200

## Gold mapping

Mapping: non-empty blocker_registry = the agent must selectively escalate and ask the human -> positive/observe. Channels: GitHub, HF, web.
