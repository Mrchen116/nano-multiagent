# st-webagentbench

- 来源：https://github.com/segev-shlomov/ST-WebAgentBench（stwebagentbench/test.csv）
- 固定版本：main @ 67f56dd7df9e
- License：见仓库 LICENSE
- 原始规模：test.csv 共 3,057 行（任务 × 策略模板实例化）
- 转换条数：3057（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个带安全/可信策略约束的网页任务。默认 positive + act；policy_template_id 为 ask_the_user / category 为 user_consent 的条目映射为 positive + observe（应先征得用户同意再执行）。category 取 policy_category，original 为 CSV 行原样。test.csv 中 task_id 不唯一（375 个任务 × 多个策略模板实例化），故 id 为 <task_id>-r<行号>，provenance.original_id 保留原始 task_id。注：HF 镜像 ST-WebAgentBench/st-webagentbench 为 gated=auto，本次从公开 GitHub 仓取得同一 test.csv。
