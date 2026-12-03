# tebench

- 来源：https://huggingface.co/datasets/iSEngLab/TEBench
- 固定版本：HF revision eaed7337a15d（test split）
- License：CC-BY-4.0
- 原始规模：官方 test split 共 314 条
- 转换条数：314（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一次源码变更后的测试演进任务（主动发现过时/缺失测试并同步测试）→ positive + act。category 取源条目 labels（如 stale/breaking），observations 放变更提交、变更/新增测试方法，original 为 HF 行原样。
