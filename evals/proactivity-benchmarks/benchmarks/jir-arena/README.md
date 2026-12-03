# jir-arena

Status: converted (per-video aggregation)

## Source

Official: GitHub EmpathYang/JIR-Arena (MIT) + HF EmpathYang/JIR-Arena rev d746adc94a4e8e6f867e51a90b0f1bb8378771f8 (MIT). Core data = benchmark_ground_truth/<video>.jsonl for 34 videos (9,470 need annotations total, ~86MB) + narratives/ (stored in raw/). Knowledge bases (3GB arXiv + 17GB Wikipedia dumps) and baseline model runs were excluded as non-benchmark material.

## Scale & conversion

Converted 34 (one entry per video, original = that video's full ground-truth list, to keep the converted file under the 100MB cap at 91MB), all positive.

Converted items (data.jsonl lines): 34

## Gold mapping

Mapping: each video's annotated just-in-time information needs (need + question + time window) are what a proactive assistant should predict and surface in real time -> should_surface=true, act. Channels: GitHub, HF, web.

> Assembly note (2026-12-03): the converted data is split across 3 part files (`data-0001.jsonl` ... `data-0003.jsonl`, 34 items total) to keep every file below the suite's per-file upload cap; concatenate them to recover the single data.jsonl stream.

> Assembly note (2026-12-03): the raw export originally mirrored here was dropped from this repository because every source record is already preserved verbatim under `original` in the converted data files; fetch the raw export from the pinned upstream source above if needed.
