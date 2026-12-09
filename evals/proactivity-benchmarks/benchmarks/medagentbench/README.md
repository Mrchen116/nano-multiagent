# MedAgentBench (`medagentbench`)

- 来源（官方）: https://github.com/stanfordmlgroup/MedAgentBench (data/medagentbench/test_data_v2.json)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: v2 测试任务 300 条（v1 文件一并存 raw/）
- 转换条数: 300
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每个 EHR 任务一条 positive+act；observations 为任务指令与上下文。环境交互（FHIR 服务器）不在本格式内，仅转任务本体。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown (research use per repo)
