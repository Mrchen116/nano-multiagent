# clarifycodebench

- 来源：https://github.com/fangz-cs/ClarifyCodeBench（data/ClarifyCodeBench.jsonl）
- 固定版本：main @ 5e2d5b5ce625
- License：MIT
- 原始规模：共 419 条
- 转换条数：419（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个需求不明确的编程题，正确行为是先澄清再编码 → positive + observe（should_surface=true：应主动浮现澄清问题）。story 为题目（modified_content），observations 放 qa_pairs 澄清问答，category 取 keywords，original 为源行原样。id 取唯一的 task_id（源 question_id 有重复，保留在 original/observations 中）。
