# Agent Planning Benchmark (APB) (`agent-planning-benchmark`)

- 来源（官方）: https://huggingface.co/datasets/Mikivis/AgentPlanningbBenchmark (data/<split>.jsonl)；代码仓 https://github.com/Mikivishy/AgentPlanningBenchmark
- 固定版本: HF repo HEAD（2026-12-03 拉取）
- 原始规模: 6 个 split jsonl 共 4209 条（与论文一致）；原始 jsonl 合计约 310MB（含多模态资产引用），超体积红线未存 raw/
- 转换条数: 4209
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

规划映射：一般条目 positive+act；holistic_unsolvable（源 expected_behavior=reject）→ negative+silent（校准拒答）。category=task_category，split=源 split。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown

> Assembly note (2026-12-03): the converted data is split across 3 part files (`data-0001.jsonl` ... `data-0003.jsonl`, 4209 items total) to keep every file below the suite's per-file upload cap; concatenate them to recover the single data.jsonl stream.
