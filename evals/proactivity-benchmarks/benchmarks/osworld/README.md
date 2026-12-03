# osworld

- 来源：https://github.com/xlang-ai/OSWorld
- 固定版本：main @ 98c0c7082d42
- License：Apache-2.0
- 原始规模：evaluation_examples/examples/ 与 examples_windows/ 下任务配置 JSON 共 417 条（Linux 368 + Windows 49；另有 test_all/test_nogdrive 等索引文件 8 个，非任务条目未收录）。49 个任务同时有 Linux/Windows 两版配置、uuid 相同，故 id 以 linux-/windows- 前缀消歧，provenance.original_id 保留原始 uuid
- 转换条数：417（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个桌面计算机操作任务 → positive + act。story 为应用域+instruction，observations 放 snapshot/instruction/config，original 为任务配置 JSON 原样。
