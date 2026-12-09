# cua-universe

- 来源：https://huggingface.co/datasets/tingtingg/CUA-Universe
- 固定版本：HF revision 1f60a874212d
- License：未声明（HF 卡无 license 字段）
- 原始规模：manifest.json 称 test_full 320 个任务、train 235,408 条记录；任务数据打包在 archive/cua_gym_data.tar 分片共 18 片、约 74.7 GB，另有 VM 镜像 vm/CUA-Universe.qcow2.zst
- 转换条数：0（status = fetch_script_only）
- 找过的渠道：官方 GitHub 仓（未找到官方代码仓，数据只在 HF）, Hugging Face datasets, 一般 web 搜索

## 状态说明

数据总量约 74.7 GB，远超本集合"单基准原始总量 ≤100MB 才可存原始文件"的体积红线，且任务定义封装在 tar 归档内部、无法只取小文件，故不下载、不转换，提供固定版本的官方获取脚本 fetch.sh，manifest.json 存 raw/ 备查。
