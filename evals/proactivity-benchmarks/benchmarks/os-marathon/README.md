# os-marathon

- 来源：论文 "OS-Marathon: Benchmarking Computer-Use Agents on Long-Horizon Repetitive Tasks"（Wu et al., arXiv:2601.20650）；项目页 https://os-marathon.github.io/ ；数据仅见作者个人 HF 仓 https://huggingface.co/datasets/jinggogogo/os-marathon-VMs
- 固定版本：arXiv:2601.20650（v1 论文称 242 个任务）；HF 仓只有 Ubuntu-os-marathon.zip 一个文件
- 原始规模：Ubuntu-os-marathon.zip 约 24.6 GB（完整 VM 镜像，任务配置封装在镜像内）
- 转换条数：0（status = fetch_script_only）
- 找过的渠道：官方 GitHub 仓（项目页未链官方代码仓；GitHub 搜索 os-marathon 无官方仓，项目页只链其基座 xlang-ai/OSWorld）, Hugging Face datasets（只有上述 VM 镜像仓）, 一般 web 搜索

## 状态说明

OS-Marathon 未发布独立的任务配置数据文件；全部任务与环境封装在一个约 24.6 GB 的 VM 镜像 zip 中，远超本集合体积红线且无法只取任务小文件，故不下载、不转换，提供 fetch.sh 写明官方获取地址。
