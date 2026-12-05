# BEHAVIOR Challenge (2025) (`behavior-challenge`)

- 来源（官方）: https://huggingface.co/datasets/behavior-1k/2025-challenge-task-instances (test split)
- 固定版本: HF datasets-server rows API（2026-12-03）
- 原始规模: 50 个家务任务及其 public test instance IDs
- 转换条数: 50
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每个任务一条 positive+act。注：该基准的演示轨迹与仿真实例本体为视频/仿真资产（同组织 2025-challenge-demos 等仓），不在文本转换范围；此处转换的是官方任务清单。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
