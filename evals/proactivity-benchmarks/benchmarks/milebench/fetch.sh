#!/bin/bash
# Official source (pinned to repo HEAD as checked 2026-12-03; repo: https://huggingface.co/datasets/FreedomIntelligence/MileBench/resolve)
# 6 parts, part0 alone is 3,974,906,269 bytes; download all parts 0-5:
curl -L -o MileBench_part0.tar.gz https://huggingface.co/datasets/FreedomIntelligence/MileBench/resolve/main/MileBench_part0.tar.gz
curl -L -o MileBench_part1.tar.gz https://huggingface.co/datasets/FreedomIntelligence/MileBench/resolve/main/MileBench_part1.tar.gz
curl -L -o MileBench_part2.tar.gz https://huggingface.co/datasets/FreedomIntelligence/MileBench/resolve/main/MileBench_part2.tar.gz
curl -L -o MileBench_part3.tar.gz https://huggingface.co/datasets/FreedomIntelligence/MileBench/resolve/main/MileBench_part3.tar.gz
curl -L -o MileBench_part4.tar.gz https://huggingface.co/datasets/FreedomIntelligence/MileBench/resolve/main/MileBench_part4.tar.gz
curl -L -o MileBench_part5.tar.gz https://huggingface.co/datasets/FreedomIntelligence/MileBench/resolve/main/MileBench_part5.tar.gz
