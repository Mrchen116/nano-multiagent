# Natural Plan (`natural-plan`)

- 来源（官方）: https://github.com/google-deepmind/natural-plan (data/*.json)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: trip_planning 1600 + meeting_planning 1000 + calendar_scheduling 1000 = 3600 条（原始文件共 49.5MB，未复制到 raw/，获取方式见来源）
- 转换条数: 3600
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

规划映射：每条 positive+act，category=子任务名；observations 为 prompt_0shot 全文（截断 2000 字符），golden_plan 在 original 中。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: Apache-2.0 (per repo)
