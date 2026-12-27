# 桌面六轮基准审查

## 范围与版本

executed_base 为 a9c3dffe02d5506c811586d23cefcb83a5324e25，effective_base 为 07319d2642083a61c0c800bce2948780548099f5，首轮闭环 27de366e23bebbbb2184880715753a5da52f1149。

validated_at: 50a7007315a4be0f0f648ebb252d518f1c2502ff。独立 reviewer /root/review 最终 Approved。之后仅补本报告并归档。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 证据与限制 |
|---|---|---|---|
| M1 旧入口和测量 | change-code-review 独立全量与闭环 | pass | 核对开发、安装、nightly、LAN、故障恢复的参数、超时与 SQL 不变。匹配 WS 收帧直接采时，另查 SQLite 与 completed。 |
| M1 六轮及清理 | product-journey-review 独立实包和报告核对 | pass | CI 51335556564，macOS arm64 0e1e2b987f486d64128a4706e418cb9b6a1e0653。独立复跑首版，通过最终版原始 CLI 与 JSON 核对 6/6，首次上线 6.663 秒，重开 2.426 秒。头尾身份、历史与清理通过。回环模型、真实工具，无首窗。 |
| M1 失败与回归 | 作者及独立复验 | pass | 首次闭环 Node 测试 6/6，含真实报告、收帧、旧握手、异常退出重试与日志扫描。作者 Windows 回归合同 11/11。错误 SHA 在执行前拒绝。 |
| 托管 Windows 来源和隔离 | change-code-review 独立增量 | pass | 历史快照 8ad3aafb5 核验固定 artifact 17665376568、ZIP 摘要、合并 SHA、下载独享令牌及仅手动触发。临时提交 b1d32045fad29340a66ba526098caa70c301fe21 仅触发方式、输入常量与尾空行不同，已删除限定分支。 |
| 托管六轮 | product-journey-review 独立增量 | pass | [运行 51382442866](https://github.com/Mrchen116/nano-multiagent/actions/runs/51382442866)，windows-2022，核对 6 次 nonce 和 send_message、三次历史、两次退出及清理。报告 17684406542 校验 ZIP 与本机原文一致。上线 55.029 秒，绑定 13.164 秒，重开 11.417 秒。首条和重开首条 WS 为 3.098 和 1.750 秒。两端同源码同结构，平台与负载不同。 |
| 正式版长期入口 | change-code-review 独立 R4 | pass | 以稳定发行替代固定候选。仅本仓 main/develop 手动触发。独立核实 v2.12.0 发布者、标签 ea7dc5beb5740723bcdbb65bd619e447987256c8、正式清单和资产元数据。新增版本和来源正反例，合计 Node 9/9。 |
| 正式版和 Mac 复测 | product-journey-review 独立 R4 | pass | [首试](https://github.com/Mrchen116/nano-multiagent/actions/runs/51396324754) 完成配置后旧协议无 stream.ready。改用两代均支持的鉴权 pong，[同版复测](https://github.com/Mrchen116/nano-multiagent/actions/runs/51397017401) 六轮通过，首启 68.200 秒，重开 12.518 秒。核验两份报告摘要和原文。临时 1e81a6765 仅改变触发、分支限定和输入，验证分支均已删除。Mac 候选重跑六轮通过，首启 8.464 秒，重开 2.727 秒。 |
| 基线同步 | 独立集成核对 | retained | develop 新增 #928 和 #931，隔离目录、seed、更新偏好、headless 与退出回收契约保持，未改变受测包，组合树无冲突。未重新编译组合包。 |
| 产品行为 | 独立契约复核 | no spec delta | 仅测试及操作说明，无产品入口或模型契约变化。 |

## Findings 与关闭

首轮 986595825 发现 W1 Windows 计划任务、W2 远程预设与 W3 异常退出清理问题。1039e880e 修订后 W1 限制一次性 Sandbox、明确任务随沙盒丢弃，W2 预检清单与默认地址并禁更新，独立合成包验证启动前拒绝。W3 首次复验仍发现强杀后漏掉第二次回收，27de366e2 增加宿主死亡后再次 --stop，回收失败保留现场，独立运行失败用例确认两次调用，全部关闭。

## 流程收口

- 开放问题：无
- Windows Server 2022 已实测，未覆盖 Windows 10 或 Sandbox。工作流未进入默认分支，尚未验证默认分支的手动触发。无可见 UI 变化，录屏不适用。无发布或部署。
- 复测见 docs/development/testing.md。原始 mac-final.json、mac-final.log、stable/report.json、hosted/report.json 在本机 nano1137-art 证据目录。
