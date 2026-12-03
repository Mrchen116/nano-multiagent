# LongBench (`longbench`)

- 来源（官方）: https://huggingface.co/datasets/zai-org/LongBench (data.zip)
- 固定版本: HF repo HEAD（2026-12-03 核查）
- 原始规模: 官方 data.zip 为 113,932,529 字节，单文件超 50MB 体积红线
- 转换条数: 0（未转换）
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

未转换：体积超限，按规则只提供 fetch.sh（固定到官方 HF 仓 data.zip）。datasets-server rows API 对该脚本型数据集返回 404/501，无法分页取数。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: fetch_script_only
- License（源仓标注）: unknown
