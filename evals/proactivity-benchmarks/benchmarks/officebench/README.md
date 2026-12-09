# officebench

- 来源：https://github.com/zlwang-cs/OfficeBench
- 固定版本：main @ b978b808667c
- License：Apache-2.0
- 原始规模：tasks/*/subtasks/*.json 共 300 个子任务
- 转换条数：300（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每个子任务 JSON = 一个跨办公应用任务条目 → positive + act。id 为 <上下文>/<序号>，original 为子任务 JSON 原样。原始仓压缩包存 raw/。
