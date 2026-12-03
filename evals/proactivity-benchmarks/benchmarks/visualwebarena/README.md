# visualwebarena

- 来源：https://github.com/web-arena-x/visualwebarena（config_files/vwa/test_{classifieds,reddit,shopping}.raw.json）
- 固定版本：main @ 89f5af29305c
- License：MIT
- 原始规模：共 910 条（classifieds 234 + reddit 210 + shopping 466）
- 转换条数：910（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个依赖视觉信息的网页任务 → positive + act。因三站 task_id 重复，id 以站点前缀消歧（<site>-<task_id>），original 为源条目原样。源文件 shopping 子集有 2 个 task_id 重复条目，id 加 -dup<n> 后缀消歧，provenance.original_id 保留原始 task_id。
