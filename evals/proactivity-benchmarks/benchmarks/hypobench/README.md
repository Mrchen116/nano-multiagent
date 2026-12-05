# HypoBench (`hypobench`)

- 来源（官方）: https://github.com/ChicagoHAI/HypoBench-datasets
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 202 个 *_test.json 数据集文件（real/ 与 synthetic/ 两系）+ 各自 metadata.json；原始总量约 71MB，未复制到 raw/
- 转换条数: 202
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每个数据集文件映射为一条 positive+act（假设生成任务的单位即一个数据集）；observations 为数据集 metadata 与前 3 条测试记录样本，original 记录数据集路径、metadata 与记录总数。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown

注：本基准部分源记录字段极多，original 字段另按 500 字符/列表前 5 项加严截断（严于通用规则），以控制体积。
