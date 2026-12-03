# swe-skills-bench

- 来源：https://huggingface.co/datasets/GeniusHTX/SWE-Skills-Bench（swe_skills_bench.jsonl）
- 固定版本：HF revision a111a9d9e537
- License：MIT
- 原始规模：共 49 条技能任务
- 转换条数：49（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个带技能文档的软件工程任务 → positive + act。story 为任务描述+task_prompt 摘要，observations 放 repo/task_prompt/skill_document，original 为源行原样。
