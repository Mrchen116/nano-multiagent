# Flex-TravelPlanner (`flex-travelplanner`)

- 来源（官方）: https://github.com/juhyunohh/FlexTravelBench (implement/agents/evaluation/database/)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 6 个设置文件（without_cuisine/house_rule/room_type/budget/people_number 各 48 条 + preference full_high_budget 169 条）共 455 条
- 转换条数: 455
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

规划映射：每条 positive+act，category=设置文件名（被逐轮引入的约束设置）；observations 为旅行 query 与 reference_information（截断）。注：该仓以 TravelPlanner validation 集为底，without_* 文件即"某约束留待后续轮次引入"的多轮设置。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
