# MultiWOZ 2.2 (`multiwoz`)

- 来源（官方）: https://github.com/budzianowski/multiwoz (data/MultiWOZ_2.2/test/)
- 固定版本: GitHub master 分支 HEAD（2026-12-03 拉取）
- 原始规模: test split 1000 段对话（dialogues_001/002 两文件）
- 转换条数: 1000
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每段对话一条 positive+act，category=services 组合；observations 为完整对话文本（截断 2000 字符），original 保留逐轮 speaker/utterance（状态标注 frames 未逐轮内嵌，以控制体积）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown (research use)
