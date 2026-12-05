# LongMemEval (`longmemeval`)

- 来源（官方）: https://huggingface.co/datasets/xiaowu0162/longmemeval (split: longmemeval_oracle)
- 固定版本: HF repo HEAD（2026-12-03 拉取）
- 原始规模: longmemeval_oracle 文件 15.4MB、500 题
- 转换条数: 500
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

问答映射：每题一条，positive+act；question_id 以 _abs 结尾的弃答题 → negative+silent（oracle 切分中实际无此类条目）。observations 为 haystack 会话（每会话截断 2000 字符）。注：longmemeval_s / longmemeval_m 两切分单文件远超 50MB 体积红线，未下载；其官方获取方式见 HF 数据集页，本条目以 oracle 切分（官方证据集）转换。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: MIT
