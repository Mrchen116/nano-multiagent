# GAIA (`gaia`)

- 来源（官方）: https://huggingface.co/datasets/gaia-benchmark/GAIA
- 固定版本: 2026-12-03 核查
- 原始规模: HF 官方仓为 gated（gated=auto，需登录并接受条件）
- 转换条数: 0（未转换）
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

未转换（download_failed）：datasets-server 与 splits/rows 接口均返回 "not accessible without authentication (private or gated)"；按任务要求不使用非官方镜像。取得 HF 访问授权后可按 2023_all 配置转换。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: download_failed
- License（源仓标注）: gated
