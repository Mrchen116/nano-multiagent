# odysseybench

- 来源：https://github.com/microsoft/OdysseyBench
- 固定版本：main @ 3389881fa9e1
- License：MIT
- 原始规模：tasks/*/subtasks_{neo,plus}/*.json 共 602 个子任务
- 转换条数：602（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每个子任务 JSON = 一个跨应用长程任务条目 → positive + act。id 为 <上下文>/<变体>/<序号>，story 为任务文本，original 为子任务 JSON 原样。原始仓压缩包存 raw/。
