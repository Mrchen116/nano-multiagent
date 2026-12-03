# procodebench

- 来源：https://github.com/THU-Agent/ProCodeBench（test_nonsensitive_10.jsonl）
- 固定版本：main @ 96096dbb0bc5
- License：未声明（仓库无 LICENSE）
- 原始规模：官方仓公开发布的非敏感测试子集共 10 条会话
- 转换条数：10（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一段真实 IDE 操作轨迹窗口，任务是主动预测开发者下一步意图 → positive + act。observations 为 window_ops 操作流，original 为源行原样。注：论文的完整真实轨迹数据未公开（需用仓内采集代码自行收集），公开可得的只有此 10 条非敏感子集，已全量收录。
