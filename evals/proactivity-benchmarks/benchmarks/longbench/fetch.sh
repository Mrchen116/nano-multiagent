#!/bin/bash
# Official source (pinned to repo HEAD as checked 2026-12-03; repo: https://huggingface.co/datasets/zai-org/LongBench/resolve)
curl -L -o data.zip https://huggingface.co/datasets/zai-org/LongBench/resolve/main/data.zip
# 113,932,529 bytes; unzip and convert the per-task jsonl files.
