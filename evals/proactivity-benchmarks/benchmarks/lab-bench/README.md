# LAB-Bench (`lab-bench`)

- 来源（官方）: https://github.com/Future-House/LAB-Bench (各子集 *-public.jsonl 与 *-openanswer.jsonl)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 8 个子集 public 文件共 2027 条
- 转换条数: 2027
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

问答映射：每条 positive+act，category=子集名；observations 为问题、干扰项与（如有）key-passage。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: CC BY 4.0 (per HF repo LICENSE)
