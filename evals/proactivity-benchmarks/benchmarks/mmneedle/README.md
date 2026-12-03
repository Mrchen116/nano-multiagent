# MMNeedle (`mmneedle`)

- 来源（官方）: https://huggingface.co/datasets/Wang-ML-Lab/MMNeedle (data/metadata_stitched.zip)
- 固定版本: HF repo HEAD（2026-12-03 拉取）
- 原始规模: metadata_stitched.zip 7.6MB，含 7 个 annotations 文件共 70,000 条标注；拼接图本体（images_stitched.zip）未下载
- 转换条数: 70000
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每条标注一条 positive+act：任务为在拼接大图中定位与 caption 描述匹配的针图，gold 位置（row/col）在 original 中。category=grid_<针数>_<网格>。observations 给拼接图文件名与针图 caption（截断 250 字符）。注：目录口径称含"证据缺失"情形，但官方 annotations 7 个文件均为有针标注，未见无针条目，故无 negative 条目。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown

> Assembly note (2026-12-03): the converted data is split across 3 part files (`data-0001.jsonl` ... `data-0003.jsonl`, 70000 items total) to keep every file below the suite's per-file upload cap; concatenate them to recover the single data.jsonl stream.
