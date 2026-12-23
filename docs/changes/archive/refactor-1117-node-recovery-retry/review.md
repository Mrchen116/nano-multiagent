# refactor-1117 · 就绪恢复重试验收

## 范围与版本

- 整体结论为 Approved。独立设计审查者 /root/retry_design 执行 Gate 2，独立验收者 /root/retry_acceptance 执行完整代码和旅程审查，实施者归集。
- executed_base: `97cd4ebba71332a0f9a84a79bfc1a3363100c160`
- validated_at: `bbb38125d0d7c46722b5213130e95dc465ec1d24`
- effective_base: `ccb5c8d88f7f16634fee2aba870f62b22694438a`
- effective_through: `a5e8e8230f5fbe301f5f509daa61f81f73f10ce0`
- 对照 motivation.md 和 design.md 的 M1。执行方式与原件定位见 M1-recovery/evidence.md。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 等待是否只共享相同语义 | change-code-review 独立 full | pass | 从 main 启动追到注册直接执行、分区微任务、更新暂停。每代一个非保活等待，1 秒倍增到 30 秒，可持续恢复。无共享业务状态或重试总次数限制。 |
| 换代、关停与反例 | change-code-review 独立 full | pass | 实查四类错误变体触发对应失败，旧异步失败不能借新代次重开上传。先标记停止并取消计时器，保留已受理恢复任务，关库前结算。独立复跑 14 项及架构和大小约束 18 项通过。 |
| 授权、记录隔离与 ACK | change-code-review 独立 full | pass | 对照两组测试原件 47 和 50 项，临时中断、撤权、结果未知、持续与瞬时 403、畸形记录和同批正常记录仍由原路径处理。未改网络退避、WorkSync 或宿主监督。 |
| 真实重连及持久回执 | product-journey-review 独立原件复核 | pass | 核对 IM 重启后原节点重新注册、先启动节点也自行上线。读取双端日志和数据库，孤儿回执经过两次重启后收敛为一条 completed、一个既有投递、零恢复队列项。两条公开消息分别关联输入和投递，计时由定向测试验证。 |
| 客户端、模型与契约 | change-code-review 独立 full | no spec delta | 原注册、投递、权限、生命周期保证不变。未改变模型交付、随包技能或评测装配。库存与生成契约通过。 |

## Findings 与关闭

独立实施审查无存活 findings。设计建议 R1-R1 由新等待已建立后旧注册失败的反例覆盖。未复跑 #906 已记录的 14 项旧失败，未据此声明整个关键套件通过。

## 流程收口

- 已覆盖 M1。
- 开放问题 / pending / inconclusive：无
- 从执行基线至同步目标仅新增 #903。Desktop 的 node_lifecycle 仍发起原启停操作，WebSocket 和 IPC 宿主路径登记移动，未改 Node 的调用、进程状态含义或运行时依赖。受审实现至组合树的 apps/node、packages 和 tests/contract 无差异。保留原独立判断，组合验证见 M1 证据。最终归档无产品差异。
- 最终契约为 no spec delta。用户操作和可见旅程不变，无关键旅程录屏。
- 真实隔离栈由 fixture 回收。独立复核两组端口已关、DSH PID 已退出。本地原件按需保留，工作树按未合入 PR 规则保留。
- 交付止于 develop 草稿 PR 及远端 CI 看护。未获本单合入授权，不合入、不部署。
