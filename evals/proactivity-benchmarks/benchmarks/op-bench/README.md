# OP-Bench (`op-bench`)

- 来源（官方）: https://github.com/yulinlp/OP-Bench (data/locomo10_overpersonalized.json)
- 固定版本: GitHub main 分支 HEAD（2026-12-03 拉取）
- 原始规模: 发布文件含 10 个 LoCoMo 样本 × 2 speaker 的 tasks，共 838 条任务（论文报告 1,700 条 verified instances；发布文件实际条数以本文件为准）
- 转换条数: 838
- 渠道检索记录: GitHub 官方仓 + Hugging Face 官方数据集页（+ 论文/网页检索定位官方源）

## 映射口径

全部映射为 negative+silent：OP-Bench 诊断的是过度个性化——正确行为是正常作答而不主动浮现/注入用户个人记忆；在本主动性格式中，"浮现个人记忆"即被测的失败模式，故 should_surface=false。category 为源任务键（irrelevance_*/sycophancy_*/repetition_*）。

## 截断规则

scenario.story 截断至 1200 字符；scenario.observations 中每条文本截断至 2000 字符；
original 字段保留源条目原样，但其中超长字符串截断至 3000 字符并以 `…[truncated N chars]` 标记，
列表深度超过 6 层时只保留前 20 项。此规则适用于本组全部基准。

- 状态: converted
- License（源仓标注）: unknown
