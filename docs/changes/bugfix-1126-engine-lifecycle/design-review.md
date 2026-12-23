# Gate 2 设计审查

## Round 1

- reviewer: /root/design，target: 5f5cfd03a，review_mode: full，mode_reason: 首轮独立审查
- started_at: 2026-12-23T17:13:30+09:00，completed_at: 2026-12-23T17:14:20+09:00，duration: 0:00:50
- Verdict: Issues Found，1 CRITICAL / 1 WARNING

### Coverage 与证据

- apps/node/src/main.ts:170,541,648 接入真实 hosts、删除和启动。agent-lifecycle-host.ts:83–155 现有停用与工作区校验独立于路由，按 available 分流并合并原生清单会污染 purge。cli-main-runtime.ts:1153 起的注册判断不足以覆盖切出。由 Node 保留汇总与原样子计划、CLI 提供账本、integration 负责原生核验，符合包边界。agent-deletion.ts:157–216 已提供持久层、绑定、子会话及文件见证，index.ts:2000 附近要求停用和退休版本，历史证明不可仅传裸 ID。设计保留这些约束及失败重放。
- runtime-hosts.ts:188 和 runtime-partitions.ts:247–269 证实 provider 与重连状态问题。沿用分区管理启停、保留在用工作与按需唤醒合适，无需另建进程管理器。M1 单组无并行冲突，合成回归与类型检查适用于内部安全边界。Windows 实机另验，禁止真实删除。
- service-lifecycle.md:482–500 已规定目标行为，无 delta 或部署迁移。不同内部凭据表示也可满足原契约。无界面设计取舍或模型工具语义变化，无需原型或上下文专项。用户旅程覆盖见下。
- 历史问题闭环无，首轮。

### Issues

- R1-C1（CRITICAL）design.md「本次审查安排」「Runbook」「M1」仅安排内部测试。apps/im-server/src/agent-deletion.ts:117–127,172–217 将管理请求经 Relay 交 Node 并反馈删除状态，src/IM/frontend/src/features/settings/agents/agent-deletion.tsx:47–56 展示操作结果。该跨组件旅程会从失败或虚假完成变为真实完成，RuntimeClient 无法证明管理端结果。补 product-journey-review，限定隔离合成身份，从真实管理入口删除停用目标，核对终态、目标清理与邻居和外部哨兵保留，覆盖失败后重试。内部故障注入可补充。无需操作真实数据。
- R1-W1（WARNING）同节以未新增界面为由不录屏，遗漏可见删除状态修复。按关键旅程录屏规则写明隔离 Web 平台、视口及修前失败与最终版本同路径短对照。纯后台进程计数无需录屏。

### Author Resolutions
R1-C1、R1-W1 accepted。IM 删除状态对用户可见，已在审查安排、Runbook 与 M1 补足管理入口与录屏。
