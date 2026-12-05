# LoCoMo (`locomo`)

- 来源（官方）: https://github.com/snap-research/locomo (data/locomo10.json)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: locomo10.json 2.8MB；10 段超长对话、1986 个 QA
- 转换条数: 1986
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

问答映射：每个 QA 条目为一条。category 1-4（multi_hop/temporal/open_domain/single_hop）→ positive+act；category 5（adversarial，不可答）→ negative+silent。observations 为该样本全部会话（每会话文本截断 500 字符，见截断规则；此基准因条目多、上下文重复，截断严于通用规则）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: CC BY-NC 4.0 (per repo LICENSE)
