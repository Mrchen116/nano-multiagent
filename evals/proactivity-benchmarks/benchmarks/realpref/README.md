# RealPref (`realpref`)

- 来源（官方）: https://github.com/GG14127/RealPref (test_data/user/<id>/)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 100 个用户 × 每人 10 条偏好 QA = 1000 条；每用户的 qa/profile/pref_conversation 文件已拉取（存 scratch，未逐个复制到 raw/）
- 转换条数: 1000
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每条偏好 QA 一条 positive+act，category=preference_mcq；observations 为用户画像与偏好对话历史（截断 1500 字符）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
