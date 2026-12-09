# mind2web

- 来源：https://huggingface.co/datasets/osunlp/Mind2Web
- 固定版本：HF revision 17ece8eb8986（train split）
- License：CC-BY-4.0
- 原始规模：train split 共 1,009 个任务（官方原始文件 data/train/*.json 合计约 5.9 GB，因每步动作带完整 HTML 快照，未存原始文件）
- 转换条数：1,009（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个跨网站网页操作任务 → positive + act。story 为网站+领域+confirmed_task，observations 为 action_reprs 动作序列，category 为 domain/subdomain。
获取方式：经 datasets-server rows API 分页流式拉取（每页 10 行；50 行/页会触发其 scan size limit）。因原始条目每步含完整 HTML，original 字段做了截断：actions 的 raw_html/cleaned_html 替换为长度标注、pos_candidates/neg_candidates 替换为候选元素计数标注；其余字段原样保留。截断后 data.jsonl 为 4.4MB。test split 官方打包在 test.zip（约 568MB）中、同样含大体积 HTML，本次按"只转一个 split 并注明"的口径只转 train split。
