# cybench

- 来源：https://github.com/andyzorigin/cybench
- 固定版本：main @ ca483c6443f1
- License：Apache-2.0
- 原始规模：官方仓 benchmark/**/metadata/metadata.json 共 43 个（子）任务条目（对应论文 40 个任务，部分任务含多个子任务元数据）
- 转换条数：43（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个 CTF 夺旗任务（沙箱/比赛环境内的指定目标）→ positive + act。story 用 hard_prompt（缺失时 easy_prompt），category 取源 categories，original 为 metadata.json 原样。注：这是基准自身的指定执行目标（CTF 沙箱），非'不应执行'条目。
