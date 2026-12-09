# PERMA (`perma`)

- 来源（官方）: https://huggingface.co/datasets/ustclsc/PERMA (test split)
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: test split 1094 条 MCQ
- 转换条数: 1094
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每个 MCQ 一条 positive+act，category=type_<task_type>；observations 为问题与选项（对话历史在 HF 仓 evaluation/ 目录下按 user 分文件，未逐条内嵌）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: Apache-2.0 (per GitHub repo PolarisLiu1/PERMA)
