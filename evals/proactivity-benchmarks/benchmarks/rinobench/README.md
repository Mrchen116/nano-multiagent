# RINoBench (`rinobench`)

- 来源（官方）: https://huggingface.co/datasets/TimSchopf/RINoBench (test split)
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: test split 277 条（另有 train split 未转）
- 转换条数: 277
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每条 positive+act：对研究想法做新颖性判断，gold novelty_score 与 rationale 在 original 中；observations 为想法与相关工作。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
