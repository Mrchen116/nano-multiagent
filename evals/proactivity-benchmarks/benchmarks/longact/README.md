# LongAct (`longact`)

- 来源（官方）: 论文：Zhu et al., "When Robots Do the Chores" (arXiv:2605.14504)；项目页经论文链接
- 固定版本: 2026-12-03 核查
- 原始规模: 无可下载数据
- 转换条数: 0（未转换）
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

未转换：GitHub 搜索与 HF 搜索均未找到官方数据仓（同名 longact/Longact 仓内容为文本分类数据集，与家务任务基准无关，不予采用）；论文项目页未提供数据下载。故标 paper_only。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: paper_only
- License（源仓标注）: unknown
