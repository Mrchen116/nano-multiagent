# cyber-defense-benchmark

- 来源：https://huggingface.co/datasets/simbian/cyber-defense-benchmark
- 固定版本：HF revision 765871b9fdc0（seed 176）
- License：MIT
- 原始规模：flags_seed176.jsonl 共 3,912 个恶意事件标注；配套日志 logs_seed176-*.jsonl.gz 4 个分片（约 12MB，已存 raw/）
- 转换条数：3912（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 flag = 日志中一个待主动发现的恶意事件 → positive + act（在原始 Windows 日志中狩猎并报告）。category 取 MITRE 战术 step_tactics，observations 指向日志分片并带 chain/step/事件时间，original 为 flag 行原样。
