# swe-evo

- 来源：https://huggingface.co/datasets/Fsoft-AIC/SWE-EVO（文件 SWE-EVO/hf_jsonl/test.jsonl）
- 固定版本：HF revision 77310c70d364
- License：Apache-2.0
- 原始规模：官方 test.jsonl 共 48 条（该文件即官方发布的 test 集；GitHub SWE-EVO/SWE-EVO 仓为评测框架 fork，数据以此 HF 文件为准）
- 转换条数：48（与 data.jsonl 行数一致，wc -l 核对）
- 找过的渠道：官方 GitHub 仓, Hugging Face datasets, 一般 web 搜索

## 映射口径

每条 = 一个仓库版本演进任务（start_version→end_version）→ positive + act。story 含版本区间与 problem_statement，observations 放 repo/base_commit/版本信息，original 为源行原样。
