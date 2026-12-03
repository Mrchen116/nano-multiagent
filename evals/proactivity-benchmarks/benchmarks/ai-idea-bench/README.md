# AI Idea Bench 2025 (`ai-idea-bench`)

- 来源（官方）: https://huggingface.co/datasets/yanshengqiu/AI_Idea_Bench_2025 (test split)
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: test split 3495 条
- 转换条数: 3495
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每条 positive+act：给定主题摘要与参考文献，生成与 target paper 对齐的研究想法；observations 为主题摘要。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
