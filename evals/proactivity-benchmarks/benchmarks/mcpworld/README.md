# mcpworld

- 来源：https://huggingface.co/datasets/SAAgent/MCPWorld（all_apps_data.parquet，经 datasets-server rows API）
- 固定版本：HF revision d5b8fbe9af73（train split）
- License：MIT
- 原始规模：共 171 条任务记录
- 转换条数：171（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个应用内的 MCP 工具/GUI 混合任务 → positive + act。story 取 config.description（中文任务描述），observations 放 task_id/task_name/application_info；original 为源行原样（config 已由 JSON 字符串解析为对象；event/hooker/handler 字段仅作数据保留，从未执行）。
