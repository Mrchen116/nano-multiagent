# agentgym

- 来源：https://huggingface.co/datasets/AgentGym/AgentEval（官方 GitHub：https://github.com/WooooDyy/AgentGym）
- 固定版本：HF revision 1f090d52ef01
- License：未声明（HF 卡无 license 字段）
- 原始规模：14 个环境的 test item_id 清单文件，共 1,140 个 item_id（alfworld 200、babyai 90、lmrlgym_maze 25、lmrlgym_wordle 25、sciworld 200、sqlgym 200、textcraft 100、tool_* 各 20、webarena 20、webshop 200）
- 转换条数：0（status = raw_only）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 状态说明

AgentGym 是环境套件（environment_suite）：AgentEval 只发布各环境的 item_id 清单（已存入 raw/，获取命令见 fetch.sh），任务本体（目标文本、初始状态）由各环境代码在运行时按 item_id 生成/定义，没有可静态转换的任务文本数据文件。把只有 ID 的清单硬转成统一格式会产生无内容的条目，故标 raw_only；如需条目级数据，应部署官方环境后按 item_id 导出任务定义再转换。
