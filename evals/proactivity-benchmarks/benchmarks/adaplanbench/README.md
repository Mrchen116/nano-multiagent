# AdaPlanBench (`adaplanbench`)

- 来源（官方）: https://huggingface.co/datasets/JiayuJeff/AdaPlanBench (adaplanbench_queries.json)
- 固定版本: HF repo HEAD（2026-12-03 拉取）
- 原始规模: 307 条 query（含逐步揭示的约束池 ban_pool 等）
- 转换条数: 307
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

规划映射：每条 positive+act；observations 为 query 与约束池（截断）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
