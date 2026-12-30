# perf-1256 独立审查与分支交付

## 范围与版本

- executed_base 与 effective_base 为 e5c7f5e80a8f1b21ebdcabb9dcfc4564be428253。
- validated_at: `4374b3cb22812fae84210242c0c0b38ba133a9cc`
- 目标、口径与边界见 [motivation](motivation.md)，实现和取舍见 [design](design.md)，验收方法与实测见 [M5 容量验证](M5-capacity/README.md)。
- 交付 codex/perf-1256-im-capacity。M4、M1、M2、M3、M5 各自保留独立 feature 的合并记录。

## 审查结果

| 目标 | 审查依据 | 判断 |
|---|---|---|
| 大群发信、逐人送达及可见已读、重连 | 以 message_receipts 为准，窗口只合并失效提示。提交失败与重启恢复测试，实际千人群逐人对账 | pass |
| 会话列表、PA 与管理员观察范围 | 50k 私聊、1000 PA 独立放大。隐藏、历史、私有、项目权限、过滤与排序回归 | pass |
| 企业集中接入与撤销 | 默认限流、指定出口、受信代理边界、会话失效、真实已认证票据与两端 Compose 环境变量 | pass |
| Agent 并发与交错写入 | 保存点隔离、整批失败重试、撤权、幂等、终态、UTF-16 偏移、正文、发送者与回放 | pass |
| 整体容量 | performance-review 与 product-journey-review 核对独立驱动进程、真实传输、SQLite 文件库和用户可见结果 | pass |
| 产品协议 | 保留原请求、回执明细与恢复语义，未新增客户端操作或模型可见信息 | no spec delta |


## 场景与平台

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 只调整服务端来源预算、会话查询与取票事务。用户资料、设备和凭据撤销的响应以及前端操作保持原契约。 |
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | App 登录和账号隔离流程不变。服务端继续验证会话状态与撤销，保留切换账号和失效凭据测试，本次 Windows 环境未运行原生测试。 |

## Findings 与关闭

- R1。初轮独立代码审查覆盖 e5c7f5e80..8216f88fe。WARNING，CONFIRMED，closed。指定出口配置没有传入标准及迁移导出的 Compose。a9035c511 为两个入口加入默认空值变量，导出回归和[运维说明](../../../operations/local-stack.md#企业共享出口)同步覆盖。
- 设计阶段的恢复、来源预算与负载定义问题在 [design-review](design-review.md) 中逐项关闭。压测暴露的混合积压推动 R3/R4 增量设计与实现。

- R2。独立审查者 /root/review 对 8216f88fe..a9035c511..4374b3cb2 以及完整合并范围核对 change-code-review、performance-review 和 product-journey-review。源码和原始日志复核，0 CRITICAL，0 WARNING。整体结论为 Approved。
- 执行者在独立工作树使用锁文件构建，最终受影响的 21 个套件共 83 项通过，含真实 WebSocket 重复增量、终态与回放。17 项 runtime dependency contract 通过，Web 账号页及发信接口 2 个套件、44 项通过。早期全套件有三项缺少前端依赖或 Node 构建，按 CI 补齐构建和 Windows 进程辅助程序，已分别复测通过。

- 最终集成验证中遇到两项执行环境问题。第一次全量复跑期间切换分支，轨迹测试子进程加载了两个版本的模块。真实节点 RPC 用例达到 120 秒超时。固定合并树后，两套长用例按单 worker 执行，11 项全部通过。Windows 按现有条件跳过 Unix 安装脚本。最终 220 个套件合计 1,140 项通过，1 项跳过。
- 文档检查在 Windows 报 13 条退役路径和 13 条缺失链接。用同一虚拟环境在原始基线的独立工作树和本分支运行，报告逐字节相同。未改动与容量无关的链接。

| Windows 独立验收 | 结果 |
|---|---|
| `vitest run apps/im-server/tests/e2e/node-rpc-release.test.ts apps/im-server/tests/e2e/trajectory.test.ts --maxWorkers=1` | 2 套件 11 项通过 |
| `vitest run apps/im-server/tests --exclude "**/e2e/node-rpc-release.test.ts" --exclude "**/e2e/trajectory.test.ts" --maxWorkers=4` | 217 套件 1,129 项通过，1 项跳过 |

本机使用 90 秒常规测试与 hook 时限，保留测试文件显式超时设置。按 CI 构建真实 Node 及 Windows 辅助程序。

## 流程收口

- effective_through: `cb0f870e61583a0aaf8b362f0d3d0b4665154b9e`。合并后 Git tree 与受审版本相同。之后仅归档本单文档与验收数据。
- 最终结论为 Approved。开放问题和未决项均无。无新增客户端 UI、交互路径、模型上下文或随包技能，录屏不适用。未在生产环境执行任何写入或部署。
- 变更限定为单中心已认证混合场景。每路 10 Hz 的压力探索超过时延预算，千人密码登录和长时间稳定性不在本轮数据内。旧库首次升级要考虑索引构建时间。未配置共享出口仍执行原来源限额。
- 仅交付集成分支供维护者合入 develop。临时服务已停，保留集成工作树与本地验证日志。
