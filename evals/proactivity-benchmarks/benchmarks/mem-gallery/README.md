# Mem-Gallery (`mem-gallery`)

- 来源（官方）: https://huggingface.co/datasets/Ethan-Bei/Mem-Gallery (data/dialog/*.json)
- 固定版本: HF repo HEAD（2026-12-03 拉取）
- 原始规模: 20 个主题对话文件、每文件含 human-annotated QAs
- 转换条数: 1711
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每个 QA 一条：金标答案为 "Not mentioned." → negative+silent，其余 → positive+act；category 为源 QA 的 point 代码。observations 为该主题全部多会话对话（每会话截断 500 字符）。图片未下载（多模态部分仅保留对话文本与 QA）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
