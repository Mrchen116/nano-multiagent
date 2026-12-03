# cooperbench

- 来源：https://huggingface.co/datasets/CooperBench/cooperbench-dataset
- 固定版本：HF revision b612b1a35af7（train split，该数据集仅发布此 split）
- License：MIT
- 原始规模：共 199 条（每个条目是一个双人协作任务中的一个 feature）
- 转换条数：199（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个需要与伙伴 agent 协调实现的 feature → positive + act。story 注明 cooperbench_task_id/feature_id 的协作语境，observations 放 problem_statement 与任务/特性编号，original 为 HF 行原样。
