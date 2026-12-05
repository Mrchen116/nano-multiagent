# LongMemEval-V2 (`longmemeval-v2`)

- 来源（官方）: https://huggingface.co/datasets/xiaowu0162/longmemeval-v2 (questions.jsonl)
- 固定版本: HF repo HEAD（2026-12-03 拉取）
- 原始规模: questions.jsonl 451 题；另有 haystacks/lme_v2_small.json 轨迹历史文件一并存 raw/
- 转换条数: 451
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

问答映射：每题一条，positive+act。observations 放问题本体与领域/环境信息；轨迹 haystack 全文（lme_v2_small/medium）以原始文件形式存 raw，未逐条内嵌（单题轨迹过长）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: MIT (per HF repo LICENSE)
