# proagentbench

Status: converted: NO — raw_only

## Source

Official paper: arXiv:2602.04482 (Tang et al., 2026); paper links an anonymous review copy (anonymous.4open.science/r/ProAgentBench-6BC0). Public HF mirrors found: qv9n2xk7m1z8pt4/ProAgentBench (full: per-volunteer sqlite DBs + ~100k screenshot PNGs, far over volume caps) and qv9n2xk7m1z8pt4/ProAgentBench-preview (rev aef5dc3ed023c421e01eb3cf8aef476a033262db).

## Scale & conversion

Preview events_preview.json (10 anonymized real work-session events) is stored in raw/. It contains raw event logs only — no timing/content gold labels — so no honest gold mapping is possible from the public preview; the full release's labels live in sqlite DBs bundled with ~100k screenshots.

Converted items (data.jsonl lines): —

## Gold mapping

Mapping: none attempted (no gold in preview). Channels searched: arXiv/paper link, GitHub search (0 relevant repos), HF datasets search (2 mirrors above), web search.
