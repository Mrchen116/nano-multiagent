#!/bin/sh
# Fetch the TriggerBench 40K_context split (same 1,265 task instances as
# base_context, with extended ~40K-token contexts). Not bundled in this
# repository: the 13 raw files total ~248 MB, above the suite's 100 MB
# per-benchmark raw cap. Pinned to the converted release commit.
set -e
SHA=9e2185c3d071f73c195196ba1859631898017c8d
BASE="https://raw.githubusercontent.com/KristenZHANG/TriggerBench-Official/$SHA/benchmark/prospective_memory/data/40K_context"
mkdir -p 40K_context
for v in positive_clean positive_overloaded negative_clean; do
  for dim in state_tracking temporal_grounding logical_adherence attention_recovery safe_coding; do
    url="$BASE/$v/$dim/${dim}_40K.jsonl"
    out="40K_context/${v}_${dim}_40K.jsonl"
    code=$(curl -sL -w '%{http_code}' -o "$out" "$url")
    if [ "$code" != "200" ]; then rm -f "$out"; echo "skip ($code): $v/$dim (not released upstream)"; fi
  done
done
echo "done: $(ls 40K_context | wc -l) files in 40K_context/"
