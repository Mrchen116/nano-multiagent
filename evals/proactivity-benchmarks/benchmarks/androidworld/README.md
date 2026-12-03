# androidworld

- 来源：https://github.com/google-research/android_world（android_world/task_metadata.json）
- 固定版本：main @ 55ddaf5edc6f
- License：Apache-2.0
- 原始规模：task_metadata.json 共 116 个任务模板
- 转换条数：116（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个 Android 任务模板 → positive + act。注意：参数化任务的具体实例由环境代码在运行时实例化，本集合收录的是官方发布的 116 个任务模板（task_template 即任务文本）。category 取 difficulty，original 为元数据行原样。
