# ask-before-plan

Status: converted (test split)

## Source

Official: GitHub magicgh/Ask-before-Plan (EMNLP 2024 Findings, arXiv:2406.12639) + HF magicgh/Ask-before-Plan rev 4ff2b9fa7c2e4f924b0536170a33e8261090b950 (CC BY 4.0). test.csv = 1,000 rows (train.csv, also 1,000, kept in raw/ but not converted per test-split rule).

## Scale & conversion

Converted 1,000: 900 positive / 100 negative.

Converted items (data.jsonl lines): 1000

## Gold mapping

Mapping: non-empty 'details' = annotated clarification operations (ADD/REPLACE with question+answer) that must be asked before planning -> positive/observe; empty details = fully specified request -> negative/silent (plan directly, no clarification needed). Category: difficulty level. Channels: GitHub, HF, web.
