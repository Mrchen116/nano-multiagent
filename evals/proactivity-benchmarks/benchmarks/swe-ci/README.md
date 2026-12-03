# swe-ci

- 来源：https://huggingface.co/datasets/skylenage-ai/SWE-CI（metadata/full.csv）
- 固定版本：HF revision 766e41b3a260
- License：Apache-2.0
- 原始规模：metadata/full.csv 共 226 条实例（另有 lite=50、default=100 子集，未重复收录）；每条实例的代码/镜像包（code.zip/image.tar.gz）体积过大未下载，元数据 CSV 即任务定义
- 转换条数：226（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个 CI 持续演进任务（current_sha→target_sha，test_gap 为待弥合测试数）→ positive + act。story 由 task_id 解析出的仓库名与两个提交哈希生成，observations/original 为 CSV 行原样。
