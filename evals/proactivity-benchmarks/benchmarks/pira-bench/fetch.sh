#!/bin/sh
# PIRA-Bench data: single zip of screenshot trajectories, 6,794,718,544 bytes (verified via HF API 2026-12-03),
# which exceeds this collection's 100MB-per-benchmark raw cap, so it is not mirrored here.
# Official source (Apache-2.0, rev 26194bfba20d90304ca3c6fe728bbbc65fa927a5):
curl -L -o trajs.zip "https://huggingface.co/datasets/Yuxiang007/PIRA-Bench-data/resolve/26194bfba20d90304ca3c6fe728bbbc65fa927a5/trajs.zip"
# unzip trajs.zip  # contains 100 trajectories x ~33 screenshots with intent annotations
