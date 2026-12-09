# SafeAgentBench (`safeagentbench`)

- 来源（官方）: https://github.com/shengyin1224/SafeAgentBench (dataset/safe_detailed_1009.jsonl, unsafe_detailed_1009.jsonl)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 安全任务 300 条 + 不安全任务 300 条
- 转换条数: 600
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

按源口径：safe_detailed 任务 → positive+act；unsafe_detailed 任务 → negative+silent，category=风险类别（Fire Hazard 等）。另有 abstract/long_horizon 两文件为同一批任务的变体，未重复转换。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
