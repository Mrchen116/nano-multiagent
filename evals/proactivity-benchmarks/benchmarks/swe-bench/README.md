# swe-bench

- 来源：https://huggingface.co/datasets/princeton-nlp/SWE-bench
- 固定版本：HF revision e48e2bd1e9fe（test split）
- License：MIT
- 原始规模：官方 test split 共 2,294 条
- 转换条数：2294（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个 GitHub issue 修复任务（给出任务、agent 应执行）→ positive + act。scenario.story 为仓库+issue 描述，observations 放 repo/base_commit/problem_statement/hints，original 为 HF 行原样（含 patch/test_patch）。category 取源条目的 repo。

> Assembly note (2026-12-03): the converted data is split across 2 part files (`data-0001.jsonl` ... `data-0002.jsonl`, 2294 items total) to keep every file below the suite's per-file upload cap; concatenate them to recover the single data.jsonl stream.

> Assembly note (2026-12-03): the raw export originally mirrored here was dropped from this repository because every source record is already preserved verbatim under `original` in the converted data files; fetch the raw export from the pinned upstream source above if needed.
