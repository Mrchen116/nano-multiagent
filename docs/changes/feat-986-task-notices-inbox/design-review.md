# feat-986 设计审查

## Round 1

- reviewer target 为独立 reviewer `/root/design_gate`，受审 detached HEAD `2c47e1ed5`，首文档 `2989d4576`，源码与现行契约基线 `303b7ace4`。
- review_mode 为 `full`，mode_reason 为 Gate 2 首轮。检查首文档、设计、全部 8 份 delta、部署提示词和 M1 骨架。
- started_at 为 `2026-12-16T11:59:42+09:00`，时间及耗时见本轮末尾。

### Verdict

**Issues Found — 1 CRITICAL / 2 WARNING**。无历史问题需要闭环。

### Coverage 与证据

- **目标与架构**。复核 spec 的十个场景和设计期三项澄清。Global/PA 从 Inbox 读取，SingleThread 由绑定聊天接收。群里 PA 自提自领且没有明确拍板人时不 @。M1 整体切换，未切出并行实施范围。IM 适合持有变更、可信身份、提及和接收判定，PA 宿主复用聊天调度与消息呈现，DSH integration 负责原生步骤边界、停止和定时检查，Node 仅负责接线。复用事务、Relay 和 Inbox 能减少双投与重复开工，保留独立资格撤销有必要，见 R1-C1。
- **产品装配与输入**。对照 `apps/im-server/src/task-graphs.ts:998–1003,1289–1290,1365–1366,1439–1459` 的普通修改、停止、冻结与过期清理，以及 `messaging.ts:1020–1025,1086–1139,1197–1209`、`personal-agent.ts:175–227` 的身份、话题及准入。现有任务特判实际在 `packages/personal-assistant/src/global-agent.ts:587–609,744–754`、`inbox.ts:720,819–821,917`、`single-thread.ts:221–249,443–478` 生效。核对 `runtime-assembly.ts:152–182`、`apps/node/src/main.ts:806,1552–1555` 与 `packages/dsh-integration/src/index.ts:520,1629`、`task-execution.ts:94–118,161–181`。移除正文注入、独立唤醒和 ack 的范围覆盖实际装配入口。改派样例可据图和节点定位最新状态，系统来源、操作人、授权和停止证明区分明确。真实模型、CLI 与混批的证据安排见 J1–J3 和 W2，Dreaming 仍有 R1-W1。
- **契约**。逐份匹配 `specs/im/{task-graphs,conversations-messages,web-chat-ux,ios-client}.md` 与 `specs/gateway/{task-graphs,routing-delivery,global-agent,personal-agent}.md` 的现行目标及 Requirement 标题。MODIFIED 中旧「暂缓／关闭逐层传达」和「任务事件或关联定时唤醒注入北极星目标锚点」已按新决定分别收窄为实际变化节点、聊天按需读取与定时保留概要。其他 Scenario 标题覆盖，删除独立开工符合用户决定。按原 ID 归并已读工具结果与未读聊天快照的实现可以满足用户意图，但现行 Memory 仍指定旧来源。话题优先级见 R1-W2。
- **客户端与旅程设计**。Web `message-pane.tsx:854,2260–2276,2438–2457` 的主线系统行确实绕过普通气泡的定位属性，iOS `ChatMessageView.swift:145–154,232` 有专属系统行与旧操作人解析。沿用现有居中样式、任务链接、身份入口和深链，恢复既有定位，无需另造原型。J4 规划同状态基线、重复定位、主线与话题、删除与失权以及禁止操作对照，五端矩阵和录屏覆盖可见变化。仅核验设计与证据计划，未做实机复现或视觉验收。
- **切换与验收**。M1 目录与设计表一致。J1–J4 要求隔离真栈、实际模型请求、工具后行动、客户端和录屏，W1–W4 有各端、故障与迁移补测。`deployment-prompt.md:7–17` 已限定旧实例、停写盘点、备份、按原 ID 对账、失败中止与复入、放行前后恢复差异，副本覆盖失败恢复，生产只读观察限前十分钟。工具及命令属 M1 交付，未把本轮审查当作上线授权或实施验收。

### Issues

#### R1-C1 自建自领的执行者可能没有撤权记录

- 位置为 `design.md:46,71–75,111–115`、`specs/im/task-graphs.md:55–59`。
- 新群里 A 首次创建并自领推进中任务，从工具结果继续。A 因为是操作者被排除，按「对实际可收对象保存原 ID 的资格引用」不会有 A 的 full 行。此时把 A 从群移除，`apps/im-server/src/collaboration.ts:415–432` 在写入前调用的 `task-context-access.ts:87–97` 仅从未撤销的 full 行寻找候选，`:128–160` 仅为命中的失权来源生成公开变化与最小撤权。现有实现原本由 `task-notifications.ts` 收集新旧负责人、`messaging.ts:1023–1024` 写入索引，这条前提将随排除操作者而消失。后续任务工具拒绝访问不能补齐缺失的撤权事实。
- 请明确撤权候选如何覆盖仍负执行责任却从未收件的 Agent，例如在权限变更事务内合并当前责任人。保持无自投、无额外唤醒。J3/W2 补「首条任务自建自领 → 直接移出 → 重连」并检查群里可见变化、本人只得最小撤权及停止旧责任。

#### R1-W1 Dreaming 的已读拍板来源与现行契约没有同步切换

- 位置为 `design.md:96,107,145,190`。当前 `docs/specs/gateway/agent-capabilities.md:1073,1125,1129` 要求人类拍板可越过低增量延后、处理已记录及未消费的 task-context、跨周期按原消息精确去重。八份 delta 未涉及此处。
- 主人批准且 PA 已在当夜前读完 Inbox 时，没有未读 peek 项，也不会再有新的 task-context 注入。`packages/dsh-integration/src/knowledge/dreaming.ts:138–155,534–547,612–618` 的拍板识别与批内去重依赖旧来源，`memory-sources.ts:103–119` 将工具结果作为整条材料处理，只有旧来源按任务 ID 过滤。仅保留未读 peek 及旧标签会漏掉已读真人拍板的低增量例外，也可能重复统计先 peek 后 read 的决定。
- 请补相应 delta，说明如何识别已读聊天中的受信操作及原 ID，保留短引用、真人拍板、去重和旧记录边界。验收覆盖低增量已读拍板、跨周期先 peek 后 read、普通成员仿写不算拍板。

#### R1-W2 已关注群话题的未提及动态有两套优先级

- 位置为 `design.md:71–73`、`specs/gateway/routing-delivery.md:14–18`、`specs/gateway/personal-agent.md`。设计规定话题任务动态仅实际 @ 走高优。现行 `docs/specs/gateway/routing-delivery.md:691–703` 与 `docs/specs/gateway/personal-agent.md:383–393` 仍规定已关注话题回复或 PA 参与按高优，未限定普通发言。`apps/im-server/src/personal-agent.ts:195–196` 与 `packages/personal-assistant/src/attention.ts:28–38` 也会把关注解释为及时提醒。
- C 关注该群话题，仅有一次改标题且未 @ C。按设计应作为背景积压，按原话题条款会立即叫醒。请在两处话题条款标明 Task 例外，明确未关注且未提及不投递，保留普通话题发言与 PA 仅旁观既有语义。J2 补同话题普通回复、未提及动态和真实 @ 对照。

### Recommendations

无额外建议。

completed_at 为 `2026-12-16T12:03:16+09:00`，duration 为 `214s`。

### Author Resolutions

- R1-C1 accepted。核实 `task-context-access.ts#captureTaskContextAccess` 的候选只来自 full 索引，操作者排除确实会漏掉自领者。设计 §5「撤权候选与聊天收件人分离」在变更前合并当前任务负责人，复用撤权事务且无自投；IM Task delta、J3/W2 补自领后直接移出与重连。
- R1-W1 accepted。`dreaming.ts#hasHumanTaskSignal` 和 `memory-sources.ts` 未覆盖新工具结果内的拍板。设计 §4「Dreaming 与工具结果」、gateway/agent-capabilities delta 及 J3/W2 明确按宿主摄入依据关联，区分原始经历和业务信号，跨周期去重且不提前消费。
- R1-W2 accepted。已核实 `sourceFacts` 把关注映射成已指向。设计 §3、gateway/routing-delivery 与 gateway/personal-agent 话题条款及 J2/W2 区分普通话题回复和 Task 提及，保留观察边界。
