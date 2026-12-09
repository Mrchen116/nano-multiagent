# MileBench (`milebench`)

- 来源（官方）: https://huggingface.co/datasets/FreedomIntelligence/MileBench (MileBench_part*.tar.gz)
- 固定版本: HF repo HEAD（2026-12-03 核查）
- 原始规模: 官方 6 个 tar.gz 分卷，part0 单卷即 3,974,906,269 字节，远超体积红线
- 转换条数: 0（未转换）
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

未转换：体积超限，按规则只提供 fetch.sh。多模态（图像）数据为主，无可分页的 rows API 切分（splits 为空）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: fetch_script_only
- License（源仓标注）: unknown
