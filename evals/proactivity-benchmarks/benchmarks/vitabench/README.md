# VitaBench / VitaBench 2.0 (`vitabench`)

- 来源（官方）: https://huggingface.co/datasets/meituan-longcat/VitaBench (tasks_en.json ×4 域) + https://huggingface.co/datasets/meituan-longcat/VitaBench-2.0
- 固定版本: HF repo HEAD + datasets-server rows API（2026-12-03）
- 原始规模: 1.0 英文任务 400 条（delivery/instore/ota/cross_domain 各 100）；2.0 轨迹任务 56 条
- 转换条数: 456
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每个任务一条 positive+act；1.0 category=domain、split=test；2.0 category=trajectory_v2、split=v2.0，observations 为用户画像与 subtasks。两代合并于同一 data.jsonl、以 split 区分。注：2.0 单行原始数据含完整多会话轨迹（最高约 1.4MB/行），其 original 字段只保留 id/画像与 subtasks 的头部摘录，全量原文见 HF 源，此为对通用截断规则的加严。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
