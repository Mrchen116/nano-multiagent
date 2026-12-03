# MASLegalBench (`maslegalbench`)

- 来源（官方）: https://github.com/HKUST-KnowComp/MASLegalBench (dataset/train/)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 官方以 HF datasets 保存格式发布：data-00000-of-00001.arrow（1,778,568 字节）+ dataset_info.json，已原样存入 raw/
- 转换条数: 0（未转换）
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

未转换（raw_only）：数据仅以 Apache Arrow 格式发布，本环境无 pyarrow 且按任务约束只用 Python 标准库解析，无法读取 Arrow 内容；HF Hub 无该数据集的 rows API 版本。原始文件已收录，具备 pyarrow 的环境可直接加载转换。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: raw_only
- License（源仓标注）: unknown
