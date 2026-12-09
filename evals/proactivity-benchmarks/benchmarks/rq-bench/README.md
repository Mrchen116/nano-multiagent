# RQ-Bench (`rq-bench`)

- 来源（官方）: https://huggingface.co/datasets/declare-lab/rq-bench (config: questions, test split)
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: test split 100 条
- 转换条数: 100
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每条 positive+act：基于源论文及其引文缺口的研究问题；observations 为问题与源论文信息。注：此为 HF 上以 RQ-Bench 为名的公开数据集（declare-lab）；与目录中 Sinhahajari et al. 2026 的同名工作是否为同一发布未能从公开页面确证，README 如实标注。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
