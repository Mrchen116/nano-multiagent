# PlanBench (`planbench`)

- 来源（官方）: https://huggingface.co/datasets/tasksource/planbench
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: 7 个 task 配置共 11,113 条
- 转换条数: 11113
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

规划映射：每条 positive+act，category=task 配置名；observations 为任务 query。源数据仅有 train split（即基准本体）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown

> Assembly note (2026-12-03): the converted data is split across 3 part files (`data-0001.jsonl` ... `data-0003.jsonl`, 11113 items total) to keep every file below the suite's per-file upload cap; concatenate them to recover the single data.jsonl stream.
