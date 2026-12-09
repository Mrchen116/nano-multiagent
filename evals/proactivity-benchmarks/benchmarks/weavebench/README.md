# weavebench

- 来源：https://huggingface.co/datasets/wanlilll/WeaveBench（tasks/<CAT>/*.md）
- 固定版本：HF revision ec498fc530b6
- License：未声明（HF 卡无 license 字段）
- 原始规模：任务 Markdown 文件共 164 个（DAV/DES/DOC/DSK/GAM/OPS/SPA/WEB 等类目；tasks/workspace/ 下 951 个为任务工作区资源文件，非任务定义，未收录）
- 转换条数：164（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每个 .md = 一个长程 GUI/CLI/代码混合任务 → positive + act。story 取 front-matter 的 name 与正文 ## Prompt 段，original 为 Markdown 全文。
