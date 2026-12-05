# Memora (`memora`)

- 来源（官方）: https://github.com/geniesinc/Memora (data/<period>/<persona>/evaluation_questions_<persona>.json)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 30 个 evaluation_questions 文件（3 周期 × 10 persona）、600 题；对话原文（每 persona 数百至两千会话）未逐条下载
- 转换条数: 600
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

每题一条 positive+act，category=任务类型（remembering/reasoning/recommending）；observations 放 memory_evidence（现行有效记忆）与 forgetting_evidence（已被取代/删除、不得使用的记忆）——FAMA 口径下用旧记忆作答即判错，本格式以 gold 答案（现行记忆）为准并在 story 中注明。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: Apache-2.0
