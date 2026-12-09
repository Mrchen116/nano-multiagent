# RULER (`ruler`)

- 来源（官方）: https://huggingface.co/datasets/simonjegou/ruler (config 4096, test split)
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: 4096 配置 test split 6500 条
- 转换条数: 6500
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每条 positive+act，category=task 名（niah/vt/cwe/fwe/qa 等）；observations 为长上下文（截断 2000 字符）+ 问题。仅转换 4096 配置：8192/16384 为同一批任务在更长上下文下的重复评测集，同在官方 HF 仓。数据由 RULER 官方生成脚本产出、经此 HF 仓发布（NVIDIA/RULER 官方仓本身只发布生成脚本、无静态数据文件）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
