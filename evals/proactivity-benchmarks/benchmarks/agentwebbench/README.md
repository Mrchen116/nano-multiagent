# agentwebbench

- 来源：https://github.com/cxcscmu/AgentWebBench（data/{qa,web_search,deep_research,web_recommendation}/test_*.json）
- 固定版本：main @ 30a996e5eea5
- License：MIT
- 原始规模：共 1,019 条（qa 53 + web_search 354 + deep_research 331 + web_recommendation 281）
- 转换条数：1019（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个网页信息/研究/推荐任务 → positive + act。category 为子集名，story 为 question（web_recommendation 无 question 字段时以任务说明占位，其 history_doc_ids 等在 original 中完整保留）。
