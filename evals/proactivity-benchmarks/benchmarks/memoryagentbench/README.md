# MemoryAgentBench (`memoryagentbench`)

- 来源（官方）: https://huggingface.co/datasets/ai-hyz/MemoryAgentBench
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: 4 个 split（Accurate_Retrieval / Test_Time_Learning / Long_Range_Understanding / Conflict_Resolution）共 146 行（每行为一段长上下文+多问）
- 转换条数: 146
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每行（长上下文 + 问题集）映射为一条 positive+act，category=split 名；observations 为上下文（截断 2000 字符）与问题集。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
