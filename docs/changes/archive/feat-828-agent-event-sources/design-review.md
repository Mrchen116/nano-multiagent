# Design Review: feat-828-agent-event-sources

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (Antigravity subagent `54c3eb94-c410-480a-8b05-1a881e1efcb2`, invoking `change-design-reviewer`, `agent-context-review` design mode, and `frontend-experience-review` design mode)
- **target**: `docs/changes/feat-828-agent-event-sources/` (`spec.md`, `design.md`, `prototype.html`, `evidence/prototype-walkthrough.md`, `specs/gateway/spec.md`, `specs/gateway/event-sources.md`, `specs/im/agents-nodes.md`, `specs/im/gateway-relay.md`, `specs/im/ios-client.md`, `M1-event-sources-core/`, `M2-gmail-event-source/`)
- **codebase_baseline**: `origin/develop` (`3094f935cd58816280f2fccb7b9ecf536c1ada8b`, verified via clean checkout `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-827-halo-official-judge`)
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review for a Full change unit spanning contracts, IM server, Node/PA/Channels/DSH runtime, Web/Desktop, and iOS.
- **started_at**: `2026-11-29T19:37:47+09:00`
- **completed_at**: `2026-11-29T19:45:00+09:00`
- **duration**: `7m13s`

### Verdict

**Issues Found** — `3 CRITICAL`, `4 WARNING`, `3 Recommendations`

### Coverage 与证据

- **现状断言与生产装配核实**（对照 `origin/develop` `3094f935c`）：
  - 核实包依赖红线（`SPEC.md`、`tests/contract/test_runtime_dependency_contract.py`）：设计未违反 DSH 公开 exports 与跨包导入红线，但 `packages/channels` 承接 Gmail 驱动与 `SPEC.md:39` 职责边界重叠（见 `R1-W2`）。
  - 核实 IM 服务端装配（`apps/im-server/src/server.ts`、`channels.ts`、`control-routes.ts`、`agent-lifecycle.ts`、`worker-permission-cards.ts`、`interactions.ts`、`relay-delivery.ts`、`gateway.ts`）：确认复用 `ChannelKey` X25519 密钥对、`selfManagedAuth`、独立队列思路成立；发现 `lifecycleAllows` 在重启用后不适用于无 `revision` 的新 Webhook、缺少停用清队绑定，且 `propose_event_source` 的 Node → IM 卡片发布链路缺失（见 `R1-C1`、`R1-W1`）。
  - 核实 Node / PA / DSH 生产接线（`apps/node/src/main.ts`、`apps/node/src/agent-lifecycle.ts`、`packages/personal-assistant/src/global-agent.ts`、`proactive-coordinator.ts`、`heartbeat.ts`、`agent-lifecycle.ts`、`store.ts`、`packages/dsh-integration/src/index.ts`、`product-bridge.ts`、`policy/approval.ts`、`policy/sources.ts`、`policy/retained-instructions.ts`、`personal-security.ts`、`task-execution.ts`）：发现 `GlobalAgent.callAdmitted()` 拿不到回合来源、`syncObservations` 与复盘/心跳/纯外部事件日脱节、`single_thread` 路径未收口、`NanoApproval.escalate()`/`bindWorker()` 在 `unattendedFallback === 'allow'` 下存在越权风险、以及 `AgentLifecycleAuthority` 无回调机制（见 `R1-C1`、`R1-C2`、`R1-C3`、`R1-W1`）。
  - 核实五端对齐脚本（`scripts/check_platform_parity.py`、`scripts/docs_check.py`）：`design.md` 的 `## 五端对齐矩阵` 解析通过（0 格式问题），但 M1/M2 拆分与 iOS `native-sync` 存在 PR 级门禁冲突（见 `R1-W4`）。
- **架构与职责判断**：
  - 复盘既有能力复用取舍：不复用 `agent_channels`（单 provider 唯一约束）、不复用 `relay_tasks`（绑定 `messages`/`conversations` 外键）、不复用 `InboxStore`（绑定聊天 `conversation.query`）、不把 Webhook 放在 Node（守住零公网端口红线）、使用独立受管子进程承载本地监听（与 DSH 隔离）均为**正确且克制的架构判断**。
  - 需修订的职责边界：① `packages/channels` 应保持为通道传输/密文基础设施，仅扩展 `ChannelKey` 事件源信封 domain separation，而不应承接内置 Gmail 业务轮询/过滤驱动（应与 `ManagedEventSources`/`EventInboxStore` 同归 `packages/personal-assistant`，由 `apps/node` 负责子进程宿主与生命周期装配）；② 事件源提案卡的权限与目标会话裁决应效仿 `WorkerPermissionCards` 与 `personal_sources`/`agent_creation`，由 IM 服务端 + DSH 侧协同强校验，而非仅靠 Node 侧假设。
- **Agent Context 专项审查（设计模式）**：
  - 按 `agent-context-review` 检查了模型可见工具（`events`、`propose_event_source`）、`external_event` 唤醒包裹、复盘/定时前未读摘要注入、审批 Transcript（`ApprovalSources`、`retainInstructions`）与 PA 披露审核交互。
  - **已确认设计缺陷**：`R1-C1`（`propose_event_source` 拦截落点错误与同回合/读事件后调用未闭环）、`R1-C2`（静默入箱未读摘要在 `proactive_review`/`proactive_nightly`/`heartbeat` 及 `unread_conversations=0` 场景下实际不会注入）、`R1-W1`（`unattendedFallback === 'allow'` 可能放行外部事件触发的敏感工具）。
  - **实现后必验项**（交回实施与 Gate 4）：实查发往模型的真实出站请求与轨迹，确认 ① 根会话系统提示词前缀在事件源增删/未读数变化前后保持缓存前缀一致；② 含提示注入的外部事件唤醒后，审批上下文与 PA 披露审核中该事件清晰标为不可信外部数据且不会进入 `humanInputs()`；③ `silent_inbox` 0 未读时零注入，有未读时在 `proactive_review`/`proactive_nightly`/`heartbeat`/`schedule` 均只附带 1 行计数摘要并由 Agent 按需 `events(action="read")` 展开。
- **前端体验与原型专项审查（设计模式）**：
  - 独立检查 `prototype.html`、`evidence/prototype-walkthrough.md` 及全部 9 张仓外渲染截图（`settings-normal-1280.png`、`settings-error-1280.png`、`settings-empty-1280.png`、`settings-offline-1280.png`、`settings-add-modal-1280.png`、`settings-token-modal-1280.png`、`chat-proposal-1280.png`、`settings-normal-390.png`、`chat-proposal-390.png`），并核对 `origin/develop` 中 `agent-detail-page.tsx`、`agent-channels-panel.tsx`、`agent-status-ws-consumer.ts` 及 iOS `PersonalAgentManagementView.swift`、`AgentsView.swift`。
  - 原型整体视觉语言延续了 Crewden 连续白底画布、2px 紫线页签和离线横幅基线，信息主次清晰；但存在工程术语残留、截图标注/拼接缺陷、离线态按钮矛盾、编辑态/多类型弹窗/确认卡终态走查缺失，以及 iOS 现有入口文件名写错（见 `R1-W3`）。
- **Delta-spec 与 Milestone 核对**：
  - 核对 5 份 delta-spec 对 `docs/specs/` 的锚定与可替代实现兼容性，以及 `M1-event-sources-core` / `M2-gmail-event-source` 的范围、退出标准与审查编组（见 `R1-C3`、`R1-W4`）。

### 历史问题闭环

无（Round 1 首次审查）。

### Issues

#### `R1-C1` [CRITICAL] 对话协助接入（`propose_event_source`）存在安全拦截落点错误与 Node → IM 确认卡发布协议缺失

- **位置**：
  - `design.md` 关键决策 #5/#6（L93, L97-100）、接口与数据流 #2/#3/#4（L115, L127, L139-142, L180-187）、Agent Context（L206, L214, L216）
  - 生产基线：`packages/dsh-integration/src/product-bridge.ts:28-29`、`packages/personal-assistant/src/global-agent.ts:914-945`、`apps/im-server/src/worker-permission-cards.ts:16-34`、`packages/product-contracts/src/chat.ts`
- **证据**：
  1. **硬拒落点无法成立**：`design.md` L93/L216 指定“在 `GlobalAgent.callAdmitted()` 对当前回合来源做硬拦截，凡由 `external_event` 触发的回合直接拒绝 `propose_event_source`”。但 `packages/dsh-integration/src/product-bridge.ts:28-29` 发给 Node 的 `product.call` 仅包含 `{ method, args, operationId, callId, sessionId, rootSessionId, agentId, ownerId }`，**完全不携带当前回合的输入来源**；会话事件（`turn/start`、`user/message`）保存在 DSH 子进程内，Node 侧 `GlobalAgent.callAdmitted()` 根本无从得知当前回合是否由 `external_event` 触发。
  2. **跨消息/群聊诱导绕过未封堵**：即使把检查移至 DSH 侧检查本轮是否有 `external_event` 输入，若 Agent 在一个普通群聊回合中被非主人成员要求建事件源，或在真人回合中通过 `events(action="read")` 读到含提示注入的邮件正文后调用 `propose_event_source`，仍可能弹出伪造确认卡。本仓已有 `personal_sources`（`personal-security.ts:388`）和 `agent_creation`（`personal-security.ts:393`）的成熟范式：要求传入主人原始消息的 `source_message_id` 并在服务端校验该消息确为 `owner_id` 在与目标 Agent 的私聊（或显式寻址会话）中发出，再叠加 DSH 侧对含 `external_event` 输入回合的硬拒。
  3. **Node → IM 确认卡链路完全未定义**：`design.md` L182 时序图仅画了 `Node->>IM: 写入待确认 event_source_proposals 并附确认卡`，但在第 2 节 HTTP 接口和第 3 节 WS 中继协议中**没有任何对应帧或接口**定义 Node 如何写入 `event_source_proposals` 并挂载到聊天消息；也未说明确认卡使用 `ChatMessage` 的哪个结构字段（不能复用自由文本 OpenUI `interactive`，需像 `WorkerPermissionCards` 一样作为宿主受控卡片字段并带终态同步 WS 事件），未限定提案卡**只能投递到 `owner_id` 与该 Agent 的 1-on-1 原生私聊**（避免群聊泄露配置），也未说明原生 iOS 聊天流收到该消息时的展示/降级行为。
- **未修后果**：
  - 下游实施 `GlobalAgent.callAdmitted()` 拦截时会发现协议无字段可检，或退化为脆弱的启发式判断，留出提示注入/群聊第三方伪造事件源确认卡的安全缺口；
  - Node、IM、Web、iOS 四端对聊天确认卡的协议结构、投递目标会话和终态广播缺少契约，必然返工。

#### `R1-C2` [CRITICAL] `silent_inbox` 静默入箱在 `proactive_review` / `proactive_nightly` / `heartbeat` / `schedule` 的消费链路与 `origin/develop` 真实代码脱节

- **位置**：
  - `design.md` 涉及范围（L15）、关键决策 #5（L95）、Agent Context（L199, L207）、Milestone `M1-R3`（L314）
  - 生产基线：`packages/dsh-integration/src/index.ts:364-402`、`packages/personal-assistant/src/proactive-coordinator.ts:230-253, 268-314`、`packages/personal-assistant/src/heartbeat.ts:96-112`、`apps/node/src/main.ts:756`
- **证据**：
  1. **`syncObservations` 当前只覆盖 `schedule` 且依赖非空聊天未读**：`packages/dsh-integration/src/index.ts:367` 仅在 `messages.some(m => m.source.kind === 'schedule')` 时调用 `product.proactive.sync_observations`，且 L377 仅在 `synced?.unread_conversations?.length` 为真时才向模型消息列表 `messages.push(...)`。
  2. **`proactive_review`、`proactive_nightly` 与 `heartbeat` 根本不会注入外部事件摘要**：`ProactiveCoordinator.submitWake()`（`proactive-coordinator.ts:268-295`）直接提交 `renderProactiveReviewWake` / `renderProactiveNightlyWake`，既不调用 `syncObservations` 也不拼接未读外部事件摘要；`Heartbeat.evaluate()`（`heartbeat.ts:96-112`）虽有 `beforeAdmit: (agent, binding) => globalProduct.syncProactiveObservations(agent, binding)`，但其返回 `Promise<void>`，`Heartbeat` 并不会把摘要拼入 `intent.content`。
  3. **无聊天活跃的日子，`proactive_nightly` 永远不会触发**：`ProactiveCoordinator.tickAgent()`（`proactive-coordinator.ts:230-253`）严格依赖聊天活动推进的 `state.lastActivitySeq > state.lastNightlySeq`。若主人当天未在 IM 聊天、仅 Gmail 静默入箱了账单和快递邮件，当晚 PA 根本不会执行 `proactive_nightly` 筹备早报，与 `spec.md` 场景 1（L70）和验收标准（L157）直接冲突（需明确：静默入箱不立刻触发 `proactive_review` 以免打扰/消耗额外唤醒，但夜间筹划窗口或定时早报需要能感知未读外部事件，或显式扩展 `ProactiveSyncObservationsResult` + 各唤醒渲染函数）。
- **未修后果**：实现者若按当前 `design.md` 只改 `syncObservations`，在仅有静默外部事件、无聊天未读的场景下，`proactive_review`、`proactive_nightly`、`heartbeat` 乃至 `schedule` 都不会向模型呈现未读外部事件提示，核心“静默入箱 → 复盘/早报消费”需求将在真实运行中静默失灵。

#### `R1-C3` [CRITICAL] 未收口 `work_mode`（`global` vs `single_thread`）适用边界，普通 `single_thread` 数字员工整条执行链断裂

- **位置**：
  - `design.md` 涉及范围（L15-20）、接口与数据流（L120-127, L195-201）、前端原型（L226-227）、Milestones（L314）
  - 全部 5 份 delta-spec（`specs/gateway/event-sources.md`、`specs/im/agents-nodes.md`、`specs/im/gateway-relay.md`、`specs/im/ios-client.md`）
  - 生产基线：`apps/im-server/src/db.ts:222`、`apps/im-server/src/agent-settings.ts:62`、`apps/im-server/src/worker-permission-cards.ts:23`、`packages/personal-assistant/src/single-thread.ts`
- **证据**：
  - `origin/develop` 中普通数字员工仍分为 `work_mode: 'global'` 与 `'single_thread'`（默认列仍为 `'single_thread'`，`proactive_planning`、`WorkerPermissionCards` 等均显式校验 `work_mode === 'global'`）。
  - 本 unit 所有运行时设计均绑定在 `GlobalAgent` 单一根会话上（`GlobalAgent` `steer` 唤醒与 `recoverInterruptedWake`、`events`/`propose_event_source` 根会话工具、`ProactiveCoordinator`），对没有跨聊天根会话的 `single_thread` Agent 完全没有执行路径；但 `design.md`、IM 接口、Web/iOS 前端和 delta-spec 通篇未提及 `work_mode`，未声明“事件源仅支持 `global` 模式（含 PA 与全局数字员工）”并在接口和界面实施门禁，也未设计 `single_thread` 的适配方案。
- **未修后果**：用户为 `single_thread` 数字员工添加事件源后，IM 会正常落库，但节点侧没有根会话 binding，事件唤醒将持续失败或静默丢失。

#### `R1-W1` [WARNING] 安全审批回退、Webhook 停用代际校验与节点生命周期接线存在 3 处生产代码偏差

- **位置**：
  - `design.md` 涉及范围（L15-17）、关键决策 #5（L93）、接口与数据流（L132）、Agent Context（L201, L208）
  - 生产基线：`packages/dsh-integration/src/policy/approval.ts:116, 150, 225-228, 257`、`apps/im-server/src/agent-lifecycle.ts:29-35, 108-112`、`packages/personal-assistant/src/agent-lifecycle.ts:1-47`、`apps/node/src/main.ts:795, 833-851, 876-892, 939`、`packages/personal-assistant/src/store.ts:695`、`packages/dsh-integration/src/task-execution.ts:15`
- **证据**：
  1. **`unattendedFallback === 'allow'` 越权风险与 `bindWorker` 遗漏**：`NanoApproval.escalate()`（`approval.ts:150`）与 `bindWorker()`（`approval.ts:257`）在 `route === 'unattended' && config.approval!.unattendedFallback === 'allow'` 时会自动 **allow** 非 `computer_use` 的受审工具（含 `bash`、`send_message`）。仅把 `external_event` 归入 `unattended` 路由，反而会在开启 `unattendedFallback === 'allow'` 的 Agent 上放行外部事件诱导的敏感工具！外部事件回合（含其派生的 `bindWorker` CLI worker，目前 `approval.ts:225-226` 亦遗漏 `external_event`）必须强制 fail-closed（禁止走 `unattendedFallback === 'allow'`）。
  2. **`lifecycleAllows` 在重启用后会误拒全部新 Webhook，且缺少停用前队列代际绑定**：`design.md` L132 写“若目标 Agent 已停用（`!lifecycleAllows`）”。但 `apps/im-server/src/agent-lifecycle.ts:29-35` 中 `lifecycleAllows(db, agentId, revision)` 要求 `revision === state.revision || (revision == null && state.revision === 1)`——一旦 Agent 曾停用再启用（`state.revision` 变为 `3`），不带历史 `revision` 的新 Webhook 调用 `lifecycleAllows(db, agentId, null)` 将**永远返回 `false`**！正确做法是 Webhook 受理时检查 `lifecycle(db, agentId).desired === 'enabled'` 并将当前 `state.revision` 写入 `agent_event_deliveries.lifecycle_revision`；同时在 `AgentLifecycles.change(disabled)`（`agent-lifecycle.ts:108`）将 `queued` 投递标为 `dropped_disabled`，中继发送与节点受理时校验 `lifecycleAllows(db, agentId, delivery.lifecycle_revision)`，避免停用前入队的旧事件在重启用后补投刷屏。
  3. **节点生命周期与删除/更新/退出接线点不准确**：`packages/personal-assistant/src/agent-lifecycle.ts` 的 `AgentLifecycleAuthority` 只有 47 行，**不存在回调钩子机制**。真实停用、重启用、永久删除、更新暂停与进程退出协调点均在 `apps/node/src/main.ts`：`NodeAgentLifecycle.cancel`（L889）与 `start`（L876）、`NodeAgentDeletions.finalize`（L833-851 需追加 `managedEventSources.purgeAgent` 与 `eventInbox.purgeAgent`）、`NodeUpdater.prepare`（L795）及 `stop()`（L939）。此外，`packages/personal-assistant/src/store.ts:695`（`NodeStore.runtimeInput`）与 `packages/dsh-integration/src/task-execution.ts:15` 存在 `nano-system` 通道白/黑名单，设计需明确 `external_event` 在 Work 记录投影与 Task 执行守卫中的归属。
- **未修后果**：开启 `unattendedFallback === 'allow'` 时存在安全策略退化；Agent 停用重启用后 Webhook 彻底失效或把停用前积压事件补跑刷屏；永久删除或节点更新时可能残留监听子进程与本地事件数据。

#### `R1-W2` [WARNING] `packages/channels` 承接 Gmail 驱动导致模块边界混淆，且缺失“授权失效/持续异常主动提醒用户”的设计闭环

- **位置**：
  - `design.md` 涉及范围（L14, L17）、接口与数据流（L141-142）、`spec.md` 场景 4（L97）与验收标准（L211）
  - 生产基线：`SPEC.md:39-40`、`src/IM/frontend/src/features/settings/agents/agent-status-ws-consumer.ts:26-35, 77`
- **证据**：
  1. **模块职责混淆**：`SPEC.md:39` 定义 `packages/channels` 职责为“Web relay 传输、飞书收发、通道密文与平台身份”。`design.md` L14 把 M2 Gmail API `historyId` 业务驱动塞进 `packages/channels`，L17 又称 `apps/node` 含“内置 Gmail 驱动宿主”。实际上 `WebRelayConnection` 已经按通用 `ProtocolFrame` 透传帧，无需为事件源改写传输层；更清晰的分工是：`packages/channels` 仅扩展 `ChannelKey` 支持事件源密文信封（domain separation），`ManagedEventSources`、`EventInboxStore` 与内置 Gmail 增量驱动/过滤器统一放在 `packages/personal-assistant`（与 `managed-channels.ts` 平行），`apps/node` 专注跨平台受管子进程宿主（`event-plugin-host.ts`）与主装配。
  2. **故障主动提醒缺失**：`spec.md` L97/L211 明确要求当 Gmail 授权失效或监听持续异常时，“**在需要用户介入时发出提醒**，避免后台静默失灵导致漏掉重要事件”。但 `design.md` 仅定义了管理视图诊断条与 `agent.event_source.status_changed`（`agent-status-ws-consumer.ts` 只在用户打开 Agents 设置页时挂载以刷新 query cache）。当用户未打开设置页时，没有任何主动提醒通路（例如由 IM 服务端在状态首次跃迁至 `auth_expired` 或持续退避失败时，向 owner 私聊/系统通知投影发送去重提醒并附直达 `/settings/agents/:agentId?view=events` 链接）。
- **未修后果**：`packages/channels` 混入非 IM 业务轮询逻辑增加后续维护成本；更重要的是，用户若长期不打开「事件源」设置页，Gmail 授权过期仍会静默漏收邮件，无法满足 `spec.md` 核心故障可见性承诺。

#### `R1-W3` [WARNING] 前端原型与 iOS 现状落点存在引用错误、术语残留、截图缺陷及交互契约遗漏

- **位置**：
  - `design.md` 涉及范围（L20）、前端原型与对齐契约（L241-255）
  - `prototype.html:785, 954, 960, 1039, 1144, 1190, 1207`、`evidence/prototype-walkthrough.md:12-28`、截图 `settings-normal-1280.png` / `settings-add-modal-1280.png` / `settings-error-1280.png` / `settings-offline-1280.png`
  - 生产基线：`src/IM/ios/NanoIM/Features/Agents/AgentsView.swift:220`、`PersonalAgentManagementView.swift:172`（`AgentProfileView.swift` 不存在）
- **证据**：
  1. **iOS 现状文件引用错误**：`design.md` L20 写“在 `PersonalAgentManagementView.swift`、`AgentProfileView.swift` 新增原生 `AgentEventSourcesView.swift`”，但 `origin/develop` 中 `AgentProfileView.swift` **不存在**，普通数字员工管理页实际入口是 `AgentsView.swift`（L220 挂载 `AgentChannelsView`）。
  2. **原型残留工程术语与走查证据缺口**：
     - 尽管 `prototype-walkthrough.md` L28 声称已去除工程术语，实际 `settings-add-modal-1280.png`（`prototype.html:1190`）仍写 `节点按 Gmail historyId 增量检查`，`settings-error-1280.png`（`prototype.html:954, 960`）直接暴露 `invalid_grant`、`exit code 1`，`prototype.html:1207` 写 `经 X25519 加密下发至节点`。面向日常用户的主文案应使用自然语言，将技术错误码收进次级诊断详情。
     - `settings-normal-1280.png` 因 `.demo-chrome` 为 `position: sticky`，Playwright 整页拼接截图时在底部重复叠印了一整条深色演示顶栏与第二个「我的 PA」头部，直接遮挡并截断了第三条事件源「局域网家居桥接监听」。
     - `must-match`（`design.md:245-246`）要求覆盖“新建 Webhook”和“待确认 / 已确认 / 已取消”，但走查截图仅拍了 Gmail 添加弹窗和 Gmail 待确认卡片，缺少 Webhook / 本地监听添加表单及确认卡已确认/已取消终态的渲染走查证据。
  3. **交互契约两处漏洞**：
     - `settings-offline-1280.png`（`prototype.html:785`）在节点离线态禁用了 `+ 添加事件源` 和行内操作，但「去聊天让助手协助接入」按钮仍保持可用；离线时 Agent 无法运行，点击后用户仍无法协助接入，应同步禁用或改为离线提示。
     - `design.md:245` 把 Webhook 一次性令牌弹窗的产品入口仅列为 `/settings/agents/:agentId?view=events`，遗漏了在私聊 `/chat/:conversationId` 点击确认卡后弹出一次性令牌弹窗的入口；同时原型中「编辑」直接打开「添加」弹窗，未明确编辑态下“来源类型不可改、本地插件注入凭据留空保留 vs 显式替换”的体验契约。
- **未修后果**：下游实现可能直接照搬残留工程术语和离线态可点按钮，遗漏聊天页承载一次性令牌弹窗或编辑态凭据保留交互，iOS 实施者需额外排查真实挂载入口。

#### `R1-W4` [WARNING] Delta-spec 含内部实现过细规定与权限口径落差；Milestone 拆分与五端对齐/iOS 验收策略存在冲突

- **位置**：
  - `specs/gateway/event-sources.md:49, 80, 88`、`specs/im/agents-nodes.md:11-15`
  - `design.md` 五端对齐矩阵（L257-265）、审查安排（L274）、Milestones（L310-315）
  - 生产基线：`scripts/check_platform_parity.py:165-177`、`docs/specs/im/auth-tenancy.md:216`
- **证据**：
  1. **Delta-spec 过细规定内部实现**：`specs/gateway/event-sources.md:49` 规定“以非打断 `steer` 唤醒目标 Agent”，L88 规定“按 `historyId` 增量拉取新邮件变化”。若未来 Gmail 叠加 Pub/Sub 推送或采用其他不打断工具调用的排队机制，按当前条款会误判回归；canonical spec 应描述外部可观察行为（“忙碌时不中断当前工具调用、按增量机制拉取变化而不重复回放旧邮件”）。同时 `specs/gateway/event-sources.md:80` 应明确外部事件回合**不得适用自动审批的 `unattendedFallback === 'allow'` 回退**，与 `docs/specs/gateway/tool-approval.md` 保持无歧义。
  2. **权限口径表达对齐**：`spec.md` L119-121 称普通团队数字员工“具备管理权限的成员管理该数字员工的事件源”，而 Nano 既有规范（`docs/specs/im/auth-tenancy.md:216`、`design.md` L27、`specs/im/agents-nodes.md:11-15`）是严格按 `owner_id` 归属管理（公司管理员不自动代管他人 Agent）。宜在 `design.md` 和 `specs/im/agents-nodes.md` 显式注明“普通团队数字员工的既有管理权限即为其 `owner_id` 所属者”，避免实施者误建第二套组织管理员代管权限。
  3. **M2 与 `check_platform_parity.py` 冲突及 iOS 验证深度缺口**：`design.md` 将 `iOS` 声明为 `native-sync`，但 `M2-gmail-event-source` 的范围（L315）不含 `src/IM/ios/`。若 M1 与 M2 拆为两个独立 PR 合入，M2 PR 修改 `apps/im-server/src/` 和 `src/IM/frontend/src/` 却不修改 `src/IM/ios/`，将直接触发 `scripts/check_platform_parity.py:165-177` 的 `NATIVE_SYNC_MISSING` 门禁失败（需明确 M1+M2 同 PR 交付，或在 M1 提前预置 iOS Gmail `auth_expired` 状态展示并在 M2 同步 iOS/声明合入方式）。此外，`AgentEventSourcesView.swift` 是全新原生导航视图而非已有页面简单字段绑定，按 `frontend-experience-review` 平台深度原则，仅靠 `M1-W6` Swift 编译+单测不能宣称 iOS 原生布局/交互体验 pass，应在 `审查安排` 组 2 和 `Runbook` 明确是否纳入模拟器实测或显式声明 iOS 视觉未实测边界。
- **未修后果**：CI 五端门禁阻断 M2 PR；delta-spec 归并后锁死内部实现名词，且 iOS 新页面的真实布局/交互缺少明确验收预期。

### Recommendations

- **`R1-R1`（Context 缓存前缀隔离）**：`design.md` L209 的固定一次性外部事件安全与工具说明，建议仅注册在 `mode === 'global'`（含 PA）根会话中，避免注入到无 `events`/`propose_event_source` 工具的 `single_thread` 或普通 subagent 上下文；实施后结合本仓 `.agents/skills/verify-context-cache-prefix/SKILL.md` 验证缓存前缀稳定性。
- **`R1-R2`（Webhook 边缘诊断可观测性）**：当公网 Webhook 频繁触发 401/403 或 429 限流时，建议在 `agent_event_source_status`（或只读视图）保留脱敏的最近拒绝时间与计数（绝不记录原始请求体或错误令牌），帮助用户排查手机快捷指令填错 Bearer Token 的问题。
- **`R1-R3`（本地监听命令参数结构化防注入）**：`prototype.html:1206` 将本地监听命令展示为单行字符串（`python3 ~/.nanoassistant/event-plugins/home-bridge.py`），建议后端配置持久化为 `command` + `args[]`（由 `apps/node` 以 `shell: false` 启动，并明确工作目录与 `~` 展开规则），避免路径含空格或 shell 元字符带来兼容性与命令注入风险。

### Author Resolutions

- **`R1-C1`**: `accepted` — 核实 `origin/develop` `ProductBridge.call` 与 `WorkerPermissionCards` 后完全采纳：① `propose_event_source` 外部事件回合硬拒移至 `packages/dsh-integration` 工具 `execute` 内本地直接拦截；② 参照 `personal_sources`/`agent_creation` 强制携带 `source_message_id` 经新增 WS 帧 `event_source.proposal.create` 发往 IM `EventSourceProposals`（仿 `WorkerPermissionCards` 校验 `owner_id` 与 1-on-1 主人原生私聊）；③ 在 `ChatMessage` 新增宿主受控字段 `event_source_proposals` 与终态广播，并补齐 iOS 聊天降级卡片契约。修改位置：`design.md`（涉及范围、关键决策 #6、接口与数据流 #2/#3/#4/#5、Milestones）、`specs/im/agents-nodes.md`、`specs/im/gateway-relay.md`、`specs/im/ios-client.md`、`specs/gateway/event-sources.md`。
- **`R1-C2`**: `accepted` — 核实 `dsh-integration/src/index.ts:364-402`、`ProactiveCoordinator` 与 `Heartbeat` 后完全采纳：显式打通 `schedule`（`unread_conversations.length > 0 || unread_events.total > 0`）、`proactive_review`、`proactive_nightly`（允许零聊天日有未读外部事件触发开启主动筹划 PA 的当夜深度筹划，但不触发额外日间复盘）与 `heartbeat` 四条静默未读摘要注入路径。修改位置：`design.md`（关键决策 #5、Agent Context #5、M1-R3/W2）、`specs/gateway/event-sources.md`。
- **`R1-C3`**: `accepted` — 核实 `single_thread` 无跨聊天根会话后完全采纳：明确事件源仅面向 `work_mode === 'global'`（含 PA 与全局数字员工），IM API 返回 `409 event_sources_require_global_mode`，Web `events` 页签与 iOS `AgentEventSourcesView` 均按 `global` 门禁展示。修改位置：`design.md`（涉及范围、既有约束、关键决策 #1、接口与数据流 #2、前端原型、五端对齐矩阵、M1-R1）及全部受影响 delta-spec。
- **`R1-W1`**: `accepted` — 核实 `approval.ts`、`im-server/src/agent-lifecycle.ts` 与 `apps/node/src/main.ts` 后全部修正：① `external_event` 回合及其 `bindWorker` 派生 Worker 强制 fail-closed，严禁走 `unattendedFallback === 'allow'`；② Webhook 受理改查 `lifecycle(db, agentId).desired === 'enabled'` 并落库 `lifecycle_revision`，在 `AgentLifecycles.change('disabled')` 将待投递队列标为 `dropped_disabled`；③ 节点生命周期接线准确落位至 `apps/node/src/main.ts`（`NodeAgentLifecycle.cancel/start`、`NodeAgentDeletions.finalize`、`NodeUpdater.prepare`、`stop()`），并显式涵盖 `store.ts` 与 `task-execution.ts`。修改位置：`design.md`（涉及范围、关键决策 #2/#5、接口与数据流 #1/#2/#3/#5、M1-R3/R5/W1/W2）、`specs/gateway/event-sources.md`、`specs/im/gateway-relay.md`。
- **`R1-W2`**: `accepted` — ① 将内置 Gmail 驱动移归 `packages/personal-assistant`，`packages/channels` 仅扩展 `ChannelKey` 密文信封保持职责纯净；② 新增 IM 故障状态跃迁（`auth_expired` / 持续 `error`）向所有者 1-on-1 私聊发送去重系统提醒（附 `events` 页签直达链接），消除不开设置页静默失灵风险。修改位置：`design.md`（涉及范围、架构总览、关键决策 #3/#4、接口与数据流 #1/#3、M1-R4、M2-R2）、`specs/im/agents-nodes.md`。
- **`R1-W3`**: `accepted` — ① 修正 iOS 入口文件引用为 `AgentsView.swift`；② 清除 `prototype.html` 残留工程术语（`historyId`/`invalid_grant`/`exit code 1`/`X25519`），技术错误码收入折叠诊断；③ `.demo-chrome` 改 `position: relative` 并单帧重拍 `settings-normal-1280.png` 消除叠印截断；④ 离线态同步禁用「去聊天让助手协助接入」；⑤ 新增编辑态（锁定类型 + 凭据 keep/replace）与结构化命令参数，`must-match` 补齐聊天页一次性令牌弹窗与编辑态契约，补拍并人工复核全部 16 张截图。修改位置：`prototype.html`、`evidence/prototype-walkthrough.md`、`design.md`（涉及范围、前端原型与对齐契约、M1-R2）。
- **`R1-W4`**: `accepted` — ① 收窄 `specs/gateway/event-sources.md` 去除 `steer`/`historyId` 内部实现锁定并明示禁止 `unattendedFallback === 'allow'`；② 显式对齐普通团队全局数字员工的 `owner_id` 既有管理边界；③ 明确 M1+M2 同 PR 合入（且 M1 iOS 视图已覆盖 `gmail`/`auth_expired` 状态），消除 `check_platform_parity.py` 门禁冲突，并在审查安排组 2 与 `M1-R6` 明确 iOS 模拟器实测与环境缺口声明规则。修改位置：`specs/gateway/event-sources.md`、`specs/im/agents-nodes.md`、`design.md`（既有约束、关键决策 #1/#7、五端对齐矩阵、本次审查安排、Runbook、Milestones）。
- **`R1-R1` / `R1-R2` / `R1-R3`**: `accepted` — 三条建议均已直接纳入设计：固定外部事件指导仅挂 `global` 根会话并加入缓存前缀验证（`R1-R1`）；`agent_event_source_status` 增记脱敏 Webhook 拒绝计数与时间（`R1-R2`）；本地监听命令改为结构化 `command` + `args[]` + `cwd` 与 `shell: false`（`R1-R3`）。


## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (Antigravity subagent `417ed380-316f-4748-9e0d-1e4dc5ec30ee`, invoking `change-design-reviewer`, `agent-context-review` design mode, and `frontend-experience-review` design mode)
- **handoff**: Replaced Round 1 reviewer (`54c3eb94-c410-480a-8b05-1a881e1efcb2`, stopped due to server restart); reviewed full Round 1 report + Author Resolutions and re-verified modified artifacts directly against `origin/develop` and rendered prototype screenshots.
- **target**: `docs/changes/feat-828-agent-event-sources/` (`spec.md` [unchanged], `design.md`, `prototype.html`, `evidence/prototype-walkthrough.md`, `specs/gateway/spec.md` [unchanged], `specs/gateway/event-sources.md`, `specs/im/agents-nodes.md`, `specs/im/gateway-relay.md`, `specs/im/ios-client.md`, `M1-event-sources-core/`, `M2-gmail-event-source/`)
- **codebase_baseline**: `origin/develop` (`3094f935cd58816280f2fccb7b9ecf536c1ada8b`, verified via clean checkout `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-827-halo-official-judge`)
- **review_mode**: `full`
- **mode_reason**: Round 2 revisions modified core system boundaries (`work_mode === 'global'` gate, Gmail driver moved from `packages/channels` to `packages/personal-assistant`), shared contracts (`event_source.proposal.create`, `ChatMessage.event_source_proposals`, `lifecycle_revision`, `ProactiveSyncObservationsResult.unread_events`), security/approval routing, proactive consumption paths, and Milestone merge/verification policy, coupled with a reviewer handoff; per `change-design-reviewer` rules, `full` mode is required to verify both Round 1 closure and cross-surface regressions.
- **started_at**: `2026-11-29T22:18:55+09:00`
- **completed_at**: `2026-11-29T22:24:55+09:00`
- **duration**: `6m00s`

### Verdict

**Issues Found** — `0 CRITICAL`, `2 WARNING`, `2 Recommendations`

### Coverage 与证据

- **现状断言与生产装配核实**（对照 `origin/develop` `3094f935c`）：
  - 核实 IM 服务端权限与生命周期装配（`apps/im-server/src/worker-permission-cards.ts:16-114`、`agent-lifecycle.ts:15-120`、`chat-streaming.ts:30-143`、`message-records.ts:86-140`、`personal-agent.ts:91-103, 376-380`）：确认 `WorkerPermissionCards.destination()` 同时支持 PA 与 `work_mode === 'global'` 普通数字员工并强约束 1-on-1 主人原生私聊；确认 `lifecycle(db, agentId).desired === 'enabled'` + `lifecycle_revision` + `AgentLifecycles.change('disabled')` 清队与现状完全匹配。**发现新偏差**：`design.md` 提案终态广播引用了全仓不存在的“既有 `message.updated`”事件（见 `R2-W2`）。
  - 核实 DSH 安全审批与能力装配（`packages/dsh-integration/src/policy/approval.ts:112-264`、`policy/sources.ts:84-245`、`personal-security.ts:1-397`、`index.ts:364-402`、`task-execution.ts:11-100`、`packages/product-contracts/src/capabilities.ts:116-121`）：确认 `external_event` 在 `NanoApproval.route()`/`escalate()`/`bindWorker()` 强制 fail-closed（禁止 `unattendedFallback === 'allow'`）精准命中现状缺口；确认 `schedule` pre-step 钩子扩展逻辑成立。**发现新偏差**：`design.md` 将 `propose_event_source` 定为 `NanoApproval` 非安全工具，与 `global` 模式下 `route() === 'return_to_agent'` 机制冲突，关闭 Auto 时会 100% 永久拒绝提案（见 `R2-W1`）。
  - 核实 Node / PA 装配（`apps/node/src/main.ts:753-950`、`packages/personal-assistant/src/proactive-coordinator.ts:210-315`、`heartbeat.ts:81-139`、`store.ts:693-716`、`global-agent.ts:914-945, 988-1030`、`tool-references.ts:36-40, 283-291`）：确认 `main.ts` 全部 5 处生命周期接线点（`managedEventSources.start()`、`NodeAgentLifecycle.cancel/start`、`NodeAgentDeletions.finalize`、`NodeUpdater.prepare`、`stop()`）及 `store.ts` `NodeStore.runtimeInput` 均与真实源码完全吻合；并补充 `ToolReferences` 与 `Heartbeat.evaluate()` 两处实施落地提示（见 `R2-R1`、`R2-R2`）。
  - 核实 iOS 入口与五端门禁（`src/IM/ios/NanoIM/Features/Agents/AgentsView.swift:206-237`、`PersonalAgentManagementView.swift:169-181`、`Features/Chat/ChatMessageView.swift:121-150`、`scripts/check_platform_parity.py:119-190`）：确认 iOS 挂载入口已修正为 `PersonalAgentManagementView.swift` + `AgentsView.swift`（`work_mode == "global"`）；实跑 `parse_platform_parity_matrix` 解析 `design.md` 返回 `PROBLEMS: []`，且 M1+M2 同 PR 合入已消除 `NATIVE_SYNC_MISSING` 冲突。
- **架构与职责判断**：
  - `packages/channels` 退回纯净传输/密文基础设施（仅扩展 `ChannelKey` 事件源信封），`ManagedEventSources`、`EventInboxStore` 与 M2 内置 Gmail 驱动统一归属 `packages/personal-assistant`，`apps/node` 专注结构化命令（`shell: false`）受管子进程宿主与生命周期装配；整体模块职责、依赖方向与既有能力复用（`ChannelKey`、`WorkerPermissionCards` 范式、`GlobalAgent` `steer`、独立 `agent_event_deliveries`/`EventInboxStore`）均清晰合理、无过度设计。
- **Agent Context 专项审查（设计模式）**：
  - 复核 `events`、`propose_event_source`、`external_event` 唤醒包裹、四路静默未读摘要（`schedule` / `proactive_review` / `proactive_nightly` / `heartbeat`）、`NanoApproval` fail-closed 策略及 `global`-only 系统提示词前缀隔离：
  - Round 1 全部 Context 缺陷（`R1-C1`、`R1-C2`、`R1-W1`、`R1-R1`）已完成架构收口；
  - 新确认 1 项策略缺陷：`R2-W1`（`propose_event_source` 在 `NanoApproval` 中被列为非安全工具导致关闭 Auto 不可用、开启 Auto 冗余误拒），以及 2 项实施落地建议：`R2-R1`（`ToolReferences` 补录 `propose_event_source` 解析短 `source_message_id`）、`R2-R2`（`Heartbeat.evaluate()` 覆盖全部 `global` Agent 且不耦合 PA 专属 `beforeAdmit`）。
  - 实现后必验项（延续 Round 1 交回 Gate 4）：实查出站 LLM 请求与轨迹，核实 ① 缓存前缀稳定性（`verify-context-cache-prefix`）；② 含提示注入的外部事件（含 `unattendedFallback === 'allow'` 及派生 Worker 场景）强制 fail-closed 且不进入 `humanInputs()`；③ `silent_inbox` 0 未读零注入、有未读在四路均仅附加 1 行摘要。
- **前端体验与原型专项审查（设计模式）**：
  - 独立检查修订后 `prototype.html`、`evidence/prototype-walkthrough.md` 及全部 **16 张**复拍截图（逐张直接读图核实：`settings-normal-1280.png`、`settings-error-1280.png`、`settings-empty-1280.png`、`settings-offline-1280.png`、`settings-add-modal-1280.png`、`settings-add-webhook-1280.png`、`settings-add-local-1280.png`、`settings-edit-local-1280.png`、`settings-token-modal-1280.png`、`chat-proposal-1280.png`、`chat-proposal-webhook-pending-1280.png`、`chat-proposal-webhook-token-1280.png`、`chat-proposal-confirmed-1280.png`、`chat-proposal-cancelled-1280.png`、`settings-normal-390.png`、`chat-proposal-390.png`）。
  - 体验判断：**Pass** — 单帧清晰无叠印截断；主文案已完全自然语言化，技术错误码妥善收进折叠「查看技术诊断详情」；节点离线态所有写操作及「去聊天让助手协助接入」同步禁用；编辑态锁定来源类型并提供凭据「保留已保存凭据 / 替换为新凭据」显式选择；本地监听采用结构化命令+逐行参数+工作目录；设置页与聊天页共用一次性 Webhook 令牌弹窗；聊天确认卡三终态明确；390px 窄屏排版协调无横向溢出。
- **Delta-spec 与 Milestone 核对**：
  - 核对全部 5 份 delta-spec 对 `docs/specs/` 的锚定与可替代实现兼容性：`specs/gateway/event-sources.md` 已去除 `steer`/`historyId` 内部实现锁定并明示禁止 `unattendedFallback === 'allow'`；全部 4 份修改后的 delta-spec 与 `work_mode === 'global'`、`owner_id` 既有边界、主动故障提醒及 iOS 降级卡片一致，无回归误判条款。
  - Milestone 范围、退出标准、审查编组与 Runbook（含 iOS 模拟器实测与环境缺口声明要求）结构完整、无并行冲突。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — DSH 侧硬拒 + `source_message_id` + `event_source.proposal.create` + 1-on-1 私聊 `ChatMessage.event_source_proposals` + iOS 降级卡 | 已核实 `design.md`（L13, L16, L18-20, L98-100, L115, L127, L140-143, L181-193, L214, L219）及 4 份 delta-spec；原 3 项缺口均已补齐。注：新引入的提案审批路由与终态事件名偏差单列为 `R2-W1`、`R2-W2` | `closed` |
| `R1-C2` | `accepted` — 打通 `schedule`、`proactive_review`、`proactive_nightly`（含零聊天日）与 `heartbeat` 四路未读摘要 | 已核实 `design.md`（L15-16, L93-96, L205-208, L220, M1-R3/W2）与 `specs/gateway/event-sources.md`（L49-55），与 `dsh-integration/src/index.ts:364-402`、`proactive-coordinator.ts:224-314`、`heartbeat.ts:81-137` 逻辑对齐 | `closed` |
| `R1-C3` | `accepted` — 明确限定 `work_mode === 'global'`（含 PA 与全局数字员工），API 返回 `409 event_sources_require_global_mode`，Web/iOS 按 `global` 门禁 | 已核实 `design.md`（L11, L18-20, L29, L73-76, L120, L242, L251, L270-273, M1-R1）及全部 4 份受影响 delta-spec 均已统一收口 | `closed` |
| `R1-W1` | `accepted` — `external_event` 与 `bindWorker` 禁 `unattendedFallback === 'allow'`；Webhook 查 `desired === 'enabled'` + `lifecycle_revision` + 停用清队；节点生命周期精确落位 `main.ts` 并涵盖 `store.ts`/`task-execution.ts` | 已核实 `design.md`（L15-18, L78-81, L93-96, L113, L131, L139-140, L147-152, L210-213, M1-R3/R5/W1/W2）及 `specs/gateway/event-sources.md`、`specs/im/gateway-relay.md`，对照 `approval.ts`、`agent-lifecycle.ts`、`main.ts`、`store.ts`、`task-execution.ts` 均准确 | `closed` |
| `R1-W2` | `accepted` — 内置 Gmail 驱动移归 `packages/personal-assistant`，`packages/channels` 仅扩 `ChannelKey` 信封；新增 `auth_expired`/持续 `error` 向所有者私聊发送去重主动提醒 | 已核实 `design.md`（L14-15, L18, L25, L61, L83-91, L112, L140, M1-R4, M2-R2）与 `specs/im/agents-nodes.md`（L27-30），职责边界纯净且故障提醒闭环 | `closed` |
| `R1-W3` | `accepted` — 修正 iOS 入口 `AgentsView.swift`；去除工程术语；修复 sticky 叠印；离线态禁用对话入口；补齐编辑态凭据保留、聊天一次性令牌弹窗与 16 张截图 | 已核实 `design.md`（L20, L230-264）、`prototype.html`、`evidence/prototype-walkthrough.md` 及全部 16 张复拍截图，对照 `AgentsView.swift:220` 与 `PersonalAgentManagementView.swift:172` 完全闭环 | `closed` |
| `R1-W4` | `accepted` — 收窄 delta-spec 去除 `steer`/`historyId` 锁定并明示禁 `unattendedFallback === 'allow'`；对齐 `owner_id` 边界；明确 M1+M2 同 PR 合入与 iOS 模拟器实测要求 | 已核实 `specs/gateway/event-sources.md`、`specs/im/agents-nodes.md`、`design.md`（L28, L31, L73-75, L102-103, L266-283, L311-326），`parse_platform_parity_matrix` 返回 0 错误 | `closed` |
| `R1-R1`/`R1-R2`/`R1-R3` | `accepted` — 三条可选建议均已纳入设计 | 已核实 `global`-only 前缀与缓存前缀验证（L201, L222）、Webhook 脱敏拒绝计数（L112, L130）、结构化 `command`+`args[]`+`cwd` 与 `shell: false`（L17, L84, L145, `prototype.html`） | `closed` |

### Issues

#### `R2-W1` [WARNING] `propose_event_source` 在 `NanoApproval` 中定为“非安全工具”，在 `global` 模式下与 `route() === 'return_to_agent'` 冲突，会导致关闭 Auto 时永久拒权

- **位置**：
  - `design.md` Agent Context 表（L219：`propose_event_source（非安全工具，且 DSH 侧在 external_event 回合硬拒 + IM 核验 source_message_id）`）
  - 生产基线：`packages/dsh-integration/src/policy/approval.ts:112-119, 142-159, 190-191, 205`、`apps/im-server/src/chat-streaming.ts:116`
- **证据**：
  - 在 `origin/develop` 中，Global 模式 Agent 不支持聊天行内工具审批卡（`chat-streaming.ts:116`），因此 `NanoApproval.route()`（`approval.ts:117`）对所有非 `unattended` 的 `config.mode === 'global'` 回合固定返回 `'return_to_agent'`（永不返回 `'interactive'`）。
  - 在 `NanoApproval.review()`（`approval.ts:190-212`）中，凡未命中 `safeTools` 且未像 `personal_sources`（L190：`return allow('owner_source_control')`）那样显式放行的工具，在用户关闭 Auto 审批（`!policy.enabled`）时会走到 L205 `this.escalate(...)`，而 `escalate()`（L150-158）对 `route === 'return_to_agent'` **必然返回 `{ kind: 'deny' }`**（`manual_required; return_to_agent`）。
  - 即便开启 Auto 审批，`propose_event_source` 本身并不执行任何事件源配置写入——它仅在校验通过后向主人 1-on-1 私聊投递宿主受控确认卡（实际生效必须由主人点击确认或完成 OAuth），且已具备“DSH 侧 `external_event` 回合硬拒 + IM 侧 `source_message_id` 主人核验”双重防护；将其再送入分类器审核不仅增加一次无意义的 LLM 延迟，一旦分类器保守返回 `ask` 或发生 `classifier_unavailable`，同样会被 `return_to_agent` 硬拒。
- **未修后果**：
  - 任何关闭 Auto 审批的 PA 或全局数字员工将 100% 无法使用「对话协助接入」；开启 Auto 时也会面临分类器误拒/不可用导致无法弹出确认卡的体验退化。
  - 修正方向：参照 `personal_sources`（`approval.ts:190`），在 DSH 侧通过非 `external_event` 回合硬校验后（`external_event` 回合在 `pre-execute`/工具 `execute` 直接硬拒），由 `NanoApproval.review()` 对非 `external_event` 根回合的 `propose_event_source` 显式放行（如 `allow('owner_event_source_proposal')`），与宿主卡片二次确认形成清晰分层。

#### `R2-W2` [WARNING] 提案卡片终态同步引用了不存在的“既有 `message.updated`”事件，与 `origin/develop` 聊天事件契约脱节

- **位置**：
  - `design.md` 接口与数据流 #2（L127：`终态回写 ChatMessage.event_source_proposals 并广播 message.updated 与 agent.event_source.status_changed`）、#3（L143：`IM -> Owner Browser / iOS WS：agent.event_source.status_changed 与既有 message.updated（同步确认卡终态）`）
  - 生产基线：`packages/product-contracts/src/chat.ts:192-201`、`apps/im-server/src/worker-permission-cards.ts:101-106`、`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:1030`、`src/IM/frontend/src/features/chat/chat-stream-reducer.ts:307-321`
- **证据**：
  - 检索 `origin/develop` 全仓（`packages/product-contracts`、`apps/im-server`、`src/IM/frontend`、`src/IM/ios`），**不存在 `message.updated` 事件**。
  - 现有宿主受控卡片（`WorkerPermissionCards.finish()`，`worker-permission-cards.ts:101-104`）更新终态时广播的是专用卡片终态事件（`permission.resolved`）与**既有 `message.completed`**（携带完整 `ChatMessage`）；同时 Web 前端 `chat-stream-reducer.ts:307-321` 的 `message.completed` 分支目前仅显式合并 `content`/`task_cards`/`reply_process`/`delivery_status`/`token_usage`/`elapsed_ms`/`kernel_message_id`，并不会自动合并新增字段。
- **未修后果**：
  - 下游实施 `apps/im-server`、Web 前端与 iOS 时会遇到事件名不存在或各端约定不一致的问题，导致提案确认/取消后聊天流无法实时切到终态、多端状态失步。
  - 修正方向：将 `design.md` 中的“既有 `message.updated`”改为真实存在的 `ChatEvent` 契约——参照 `WorkerPermissionCards.finish()` 广播既有 `message.completed`（携带更新后的 `ChatMessage`，并明确在 Web `chat-stream-reducer.ts` 与 iOS 聊天流中合并 `event_source_proposals`）或显式声明新增专用 `ChatEvent`（如 `event_source_proposal.resolved`）+ `message.completed`。

### Recommendations

- **`R2-R1`（`ToolReferences` 与 `capabilities.ts` 工具接线防遗漏）**：`GlobalAgent.callAdmitted()`（`global-agent.ts:935`）通过 `ToolReferences.arguments()` 解析模型传入的 8 字符短消息引用，而 `tool-references.ts:36-40` 的 `SUPPORTED_METHODS` 白名单若未加入 `propose_event_source`，模型从 `inbox`/`read_messages` 拿到的 8 字符 `source_message_id` 将不会还原为完整 IM UUID，导致 IM 侧查询 `messages` 表失败；同时记得将 `events` 与 `propose_event_source` 同步纳入 `packages/product-contracts/src/capabilities.ts:118`（`fixedTools`）及 `packages/dsh-integration/src/capabilities.ts:125`（对普通 subagent 与 work role 禁用）。
- **`R2-R2`（`Heartbeat` 与零聊天日 `ProactiveCoordinator` 接线细节）**：当前 `packages/personal-assistant/src/heartbeat.ts:123` 中 `beforeAdmit` 位于 `admit()` 内（晚于 `intent` 持久化）且仅对 `agent?.personal` 触发；建议在 `Heartbeat` 注入独立的 `unreadEventSummary?: (agentId: string) => ...` 回调并在 `evaluate()` 构造 `intent.content` 时对所有 `agent.mode === 'global'` 生效（含普通全局数字员工）。同时 `ProactiveCoordinator.tickAgent()`（`proactive-coordinator.ts:231`）当前在 `lastActivitySeq <= 0` 时直接返回，实现零聊天日夜间筹划时需放行“虽无历史聊天但有未读夜间外部事件”的分支。


### Author Resolutions

- **`R2-W1`**: `accepted` — 核实 `packages/dsh-integration/src/policy/approval.ts:112-205` 后完全采纳：参照 `personal_sources`（`approval.ts:190`），`propose_event_source` 在 `NanoApproval.review()` 中对非 `external_event` 根回合显式放行（因该工具仅生成待主人点击确认的宿主受控提案卡，不直接落库或产生外部副作用，避免 `global` 模式关闭 Auto 时被 `return_to_agent` 永久拒绝），同时在 `external_event` 回合由 DSH 工具 `execute` + `NanoApproval` 双重硬拒，并经 IM 侧核验 `source_message_id` 主人身份。修改位置：`design.md`（涉及范围 L16、Agent Context L214 及模型可见 Before/After 表 L219）。
- **`R2-W2`**: `accepted` — 核实 `apps/im-server/src/worker-permission-cards.ts:101-106` 与 `src/IM/frontend/src/features/chat/chat-stream-reducer.ts:307-321` 后完全采纳：移除不存在的 `message.updated`，改为参照 `WorkerPermissionCards.finish()` 广播既有 `message.completed`（携带完整更新后的 `ChatMessage`）、新增 `event_source.proposal.resolved` 与 `agent.event_source.status_changed`，并明确要求 Web `chat-stream-reducer.ts` 与 iOS 聊天流 reducer 显式合并 `event_source_proposals`。修改位置：`design.md`（接口与数据流 #2 L127、#3 L143）。
- **`R2-R1` / `R2-R2`**: `accepted` — 两条建议均已直接纳入 `design.md`：① 将 `propose_event_source` 加入 `tool-references.ts` `SUPPORTED_METHODS` 自动展开 8 位短消息引用，并将 `events` 与 `propose_event_source` 同步登记于 `packages/product-contracts/src/capabilities.ts` `fixedTools` 与 `packages/dsh-integration/src/capabilities.ts` subagent/worker 禁用列表（L15-16, L214, L219）；② `Heartbeat.evaluate()` 改用面向全部 `global` Agent 的专用未读外部事件摘要回调，`ProactiveCoordinator.tickAgent()` 显式放宽 `lastActivitySeq <= 0` 早退分支以覆盖零聊天全新 PA 的夜间筹划（L207-208）。


## Round 3

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (Antigravity subagent `417ed380-316f-4748-9e0d-1e4dc5ec30ee`, continuing from Round 2)
- **target**: `docs/changes/feat-828-agent-event-sources/design.md` (only modified artifact since Round 2; `spec.md`, `prototype.html`, `evidence/prototype-walkthrough.md`, `specs/*`, `M1-event-sources-core/`, `M2-gmail-event-source/` unchanged — `retained_from: Round 2`)
- **codebase_baseline**: `origin/develop` (`3094f935cd58816280f2fccb7b9ecf536c1ada8b`)
- **review_mode**: `closure`
- **mode_reason**: Same reviewer continuing directly from Round 2 (`full`); only `design.md` was modified with bounded fixes targeting `R2-W1`, `R2-W2`, `R2-R1`, and `R2-R2`, with no changes to requirements, core boundaries, prototype, delta-specs, or milestones.
- **started_at**: `2026-11-29T22:28:09+09:00`
- **completed_at**: `2026-11-29T22:28:21+09:00`
- **duration**: `12s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`, `0 Recommendations`

### Coverage 与证据

- **变更核实**：核对目录文件时间戳确认仅 `design.md` 在 Round 2 后变更；全仓检索本 unit 目录（排除 `design-review.md`）确认零残留 `message.updated` 或 `非安全工具`；重跑 `parse_platform_parity_matrix` 验证五端对齐矩阵 `PROBLEMS: []`。
- **未变更范围**：`spec.md`、`prototype.html`、`evidence/prototype-walkthrough.md`（16 张截图）、全部 5 份 `specs/*` delta-spec、`M1-event-sources-core/`、`M2-gmail-event-source/` 及生产代码架构/安全/Context/前端体验核实均 `retained_from: Round 2`（同一 reviewer 在相同基线 `origin/develop` `3094f935c` 下完成 `full` 审查且未受本轮改动波及）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R2-W1` | `accepted` — `propose_event_source` 在 `NanoApproval.review()` 中参照 `personal_sources`（`approval.ts:190`）对非 `external_event` 根回合显式放行，并在 `external_event` 回合由 DSH `execute` + `NanoApproval` 双重硬拒 | 已核实 `design.md` L16、L214、L219 全部更新一致，消除 `global` 模式关闭 Auto 时被 `return_to_agent` 永久拒绝与开启 Auto 时分类器误拒风险，且无残留“非安全工具”表述 | `closed` |
| `R2-W2` | `accepted` — 移除不存在的 `message.updated`，改为广播既有 `message.completed`（完整 `ChatMessage`）+ 新增 `event_source.proposal.resolved` + `agent.event_source.status_changed`，并明确 Web `chat-stream-reducer.ts` 与 iOS reducer 显式合并 `event_source_proposals` | 已核实 `design.md` L127、L143 与 `origin/develop` `worker-permission-cards.ts:101-106`、`chat-stream-reducer.ts:307-321` 完全对齐，本 unit 零残留 `message.updated` | `closed` |
| `R2-R1` | `accepted` — 将 `propose_event_source` 加入 `tool-references.ts` `SUPPORTED_METHODS`，并将 `events` 与 `propose_event_source` 登记于 `capabilities.ts` `fixedTools` 与 subagent/worker 禁用列表 | 已核实 `design.md` L15-16、L214、L219 明确落地 | `closed` |
| `R2-R2` | `accepted` — `Heartbeat.evaluate()` 改用面向所有 `global` Agent 的专用未读外部事件回调，`ProactiveCoordinator.tickAgent()` 放宽 `lastActivitySeq <= 0` 早退分支 | 已核实 `design.md` L207-208 明确落地 | `closed` |

### Issues

无。

### Recommendations

无。


## Round 4

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (Antigravity subagent `d2fce2fd-f1fa-46a6-a193-bb40097e6fa9`, invoking `change-design-reviewer`, `agent-context-review` design mode, and `frontend-experience-review` design mode)
- **handoff**: Replaced Round 2–3 reviewer (`417ed380-316f-4748-9e0d-1e4dc5ec30ee`, stopped due to server restart); reviewed full Round 1–3 history in `design-review.md`, verified file mtimes across the unit directory, and independently checked all Q6 bounded additions and their ripple surfaces against `origin/develop` (`3094f935cd58816280f2fccb7b9ecf536c1ada8b`) and the 3 newly rendered prototype screenshots.
- **target**: Bounded Q6 additions in `docs/changes/feat-828-agent-event-sources/` (`spec.md`, `design.md`, `prototype.html`, `evidence/prototype-walkthrough.md`, `specs/gateway/event-sources.md`, `specs/im/agents-nodes.md`; untouched `specs/gateway/spec.md`, `specs/im/gateway-relay.md`, `specs/im/ios-client.md`, `M2-gmail-event-source/`, and earlier 16 screenshots `retained_from: Round 2 / Round 3`)
- **codebase_baseline**: `origin/develop` (`3094f935cd58816280f2fccb7b9ecf536c1ada8b`, verified directly via `git show 3094f935cd58816280f2fccb7b9ecf536c1ada8b:<path>`)
- **review_mode**: `delta`
- **mode_reason**: Changes since Round 3 (`Approved`) are strictly bounded to user scope clarification Q6 (Agent self-authored SDK local listener loop: bundled `nano-event-source-development` Skill, `events(action: 'sources')` read-only status/error inspection, `local_plugin` chat proposal confirmation without generic SDK secret form, 3 new prototype screenshots, and corresponding delta-spec/M1 criteria updates) on the same codebase baseline `3094f935cd58816280f2fccb7b9ecf536c1ada8b`; core architecture, Webhook/Gmail/OAuth, `ChannelKey`, `EventInboxStore`, four-path proactive sync, `NanoApproval` fail-closed, `work_mode === 'global'`, and iOS `AgentEventSourcesView` remain untouched and `retained_from: Round 2 / Round 3`.
- **started_at**: `2026-12-01T18:49:32+09:00`
- **completed_at**: `2026-12-01T18:56:22+09:00`
- **duration**: `6m50s`

### Verdict

**Issues Found** — `0 CRITICAL`, `1 WARNING`, `2 Recommendations`

### Coverage 与证据

- **变更边界核实**：核对 `docs/changes/feat-828-agent-event-sources/` 全部文件时间戳，确认仅 `spec.md`、`design.md`、`prototype.html`、`evidence/prototype-walkthrough.md`、`specs/gateway/event-sources.md`、`specs/im/agents-nodes.md` 在 Round 3 后变更；`specs/gateway/spec.md`、`specs/im/gateway-relay.md`、`specs/im/ios-client.md`、`M2-gmail-event-source/` 未变更且与 Q6 无语义冲突（`specs/gateway/spec.md` 仍为 5 条 Requirements；`specs/im/ios-client.md` 聊天降级卡已天然覆盖 `local_plugin` 引导至 Web/Desktop 确认或直接取消）。重跑 `scripts/check_platform_parity.py` 的 `parse_platform_parity_matrix` 解析 `design.md` 返回 `ROWS: 5, PROBLEMS: []`。
- **现状断言与生产装配核实（Q6 增量，对照 `3094f935c`）**：
  - **随包 Skill 发现与 `global`-only 作用域**：核实 `packages/personal-assistant/src/builtin-skills.ts:14-60`、`apps/node/src/main.ts:67`、`apps/node/src/configuration.ts:112-119`、`packages/dsh-integration/src/capabilities.ts:28-43, 147, 202-204`、`apps/node/src/capabilities.ts:70-82`、`apps/im-server/src/agent-creation.ts:247`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx:1080`、`src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:414, 435`。**发现生产接线缺口与错误类比**（见 `R4-W1`）。
  - **`events(action: 'sources')` 数据来源与契约闭合**：核实 `packages/personal-assistant/src/global-agent.ts:914-950` 与 `managed-channels.ts:1-100`。`ManagedEventSources` 在节点本地 SQLite 持久保存本 Agent 全部事件源期望清单（含 `webhook`、`local_plugin`、`gmail`）并在内存中维护受管源实时状态与脱敏错误摘要（`EventInboxStore` 亦持有 `webhook` 本地最近活动时间），因此 `events(action: 'sources')` 可通过既有 `product.call` 纯本地读取返回 `{ source_id, display_name, source_type, enabled, runtime_state, last_activity_at, error_code, error_message }`，**无需新增 Node → IM RPC 协议**，零凭据/令牌暴露；且返回的 `source_id` 同时闭环了后续 `propose_event_source(action: 'update' | 'disable' | 'delete', target_source_id)` 的参数可得性。
  - **`local_plugin` 对话确认卡安全与落库闭环**：核实 `design.md`（L99, L120, L127, L140-141, L215, L220）：复用了 Round 2–3 已确立的“DSH `external_event` 回合硬拒 + `NanoApproval.review()` 非外部事件根回合显式放行 + `ToolReferences` 展开 8 位 `source_message_id` + IM 核验 `owner_id` 与 1-on-1 私聊落点 + `requireSettingsNodeOnline` + 终态 `message.completed` / `event_source.proposal.resolved` 广播”；按 Q6 裁决不内置通用第三方 SDK 凭据输入表单，确认后直接写入结构化 `{ command, args, cwd }` 并下发 `event_source.reconcile` 立即以 `shell: false` 拉起受管子进程。补充一条防展示/落库漂移的安全加固建议（见 `R4-R1`）。
- **Agent Context 专项审查（设计模式，Q6 增量）**：
  - 站在当轮 LLM 视角通读「用户发 SDK 文档 → 加载 `nano-event-source-development` → 编写脚本并本地 dry-run → 调 `propose_event_source(local_plugin)` 挂载 → 后续调 `events(action: 'sources')` 只读自查状态与报错」全链路：工具面简洁、`propose_event_source` 描述仅短引用 Skill 不膨胀系统前缀、协议与 `NANO_EVENT_STATE_DIR` 细节按需加载、`events(action: 'sources')` 仅返回脱敏摘要且在 `safeTools` 中安全只读。
  - **已确认设计缺陷**：`R4-W1`（未按 `nano-proactive-care` 补齐 5 处 `global`-only Skill 门禁，会导致 `nano-event-source-development` 通过 `installBuiltinSkills` + `ownerRoot/skills` (`source: 'global'`) 泄漏进所有 `single_thread` Agent 与子 Agent，破坏 `M1-W2` 与 `specs/gateway/event-sources.md:50`）。
  - **实现后必验项（增量补充至 Gate 4）**：实查 `global` 与 `single_thread` 两类 Agent 的实际 Skill 目录与出站请求，确认 ① `nano-event-source-development` 仅向 `global` 根会话默认可发现（`single_thread` 与普通 subagent 不可见）且不抖动缓存前缀；② `events(action: 'sources')` 在脚本报错与多源场景下语义清晰、零凭据泄漏。
- **前端体验与原型专项审查（设计模式，Q6 增量）**：
  - 独立读取并人工复核全部 **3 张新增截图**（`chat-proposal-local-pending-1280.png`、`chat-proposal-local-confirmed-1280.png`、`chat-proposal-local-390.png`）与 `prototype.html:1109-1228`、`evidence/prototype-walkthrough.md:19-20`：
  - **体验判断：Pass** — 1-on-1 私聊确认卡清晰呈现 `事件源类型`、`归属与空间`、`启动命令`、`工作目录`、`过滤与分流` 与安全边界说明，严格遵循 Q6 不塞入通用 SDK 凭据表单；待确认 → 已确认（`已确认 · 节点已启动监听` + `去事件源页签查看`）终态反馈明确；390px 窄屏纵向堆叠整齐、命令行无横向溢出、无多余工程术语泄漏（仅保留主人核对所需的真实脚本启动命令与工作目录）。仅有一处文档截图计数滞后（`16 张` vs 实际 `19 张`，见 `R4-R2`）。
- **Delta-spec 与 Milestone 核对（Q6 增量）**：
  - `specs/gateway/event-sources.md:47-51` 与 `specs/im/agents-nodes.md:47-52` 均锚定正确 canonical target，描述外部可观察行为，未锁死内部实现细节，与已有条款兼容；`M1-R2`、`M1-R4`、`M1-W1`、`M1-W2`、`M1-W4`、`M1-W5` 与 Q6 需求、验收场景及原型 `must-match` 对齐一致。
- **未变更范围（`retained_from: Round 2 / Round 3`）**：Webhook 鉴权/限流/持久队列与 `lifecycle_revision`、Gmail OAuth/增量游标/失效主动私聊提醒、`ChannelKey` 信封、`EventInboxStore` 与四路主动同步、`NanoApproval` fail-closed 与 `propose_event_source` 放行路由、Node 全部生命周期钩子、iOS `AgentEventSourcesView` 及此前 16 张原型截图均未受本轮 Q6 改动波及，沿用 Round 2（`full`）与 Round 3（`closure`，`Approved`）在相同基线 `3094f935c` 下的完整验证结论。

### 历史问题闭环

无未决历史问题（Round 1–2 全部问题均已在 Round 2 / Round 3 验证 `closed`）。

### Issues

#### `R4-W1` [WARNING] 随包 Skill `nano-event-source-development` 类比对象有误，缺失 5 处 `global`-only 生产门禁接线，会导致其泄漏至全部 `single_thread` Agent 与子 Agent

- **位置**：
  - `design.md` 涉及范围（L15-20）、关键决策 #3（L84：`类比现有 nano-plugin-development / nano-agent-creation`）、Agent Context（L210）、Milestones `M1-W2`（L326）
  - `specs/gateway/event-sources.md`（L47-51）
  - 生产基线（`origin/develop` `3094f935c`）：`apps/node/src/main.ts:67`、`apps/node/src/configuration.ts:112-119`、`packages/dsh-integration/src/capabilities.ts:147, 202-204`、`apps/node/src/capabilities.ts:71, 80`、`apps/im-server/src/agent-creation.ts:247`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx:1080`、`src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:414, 435`
- **证据**：
  1. `design.md` L84 将 `nano-event-source-development` 类比为 `nano-plugin-development` / `nano-agent-creation`，但这两者在 `origin/develop` 中**都不是 `global`-only Skill**（`nano-plugin-development` 绑定 `plugin_management` 对两种模式均默认启用；`nano-agent-creation` 在 Skill 目录与过滤中不做 `work_mode` 限制）。本仓中真正实现“`global` 模式默认可发现、`single_thread` 模式隐藏且不默认挂载”的内置 Skill 范式是 **`nano-proactive-care`**。
  2. `apps/node/src/main.ts:67` 启动时会调用 `installBuiltinSkills(join(configuration.ownerRoot, 'skills'))`，把 `packages/personal-assistant/assets/skills/` 下的**每个子目录**同步复制到 `ownerRoot/skills/`；而 `apps/node/src/configuration.ts:112-119` 将 `ownerRoot/skills/` 置于 Rank 0 且标记 `source: 'global'`（排在 Rank 4 `source: 'builtin'` 之前）。
  3. 因此，如果按当前 `design.md` 仅新增 `packages/personal-assistant/assets/skills/nano-event-source-development/`，而不参照 `nano-proactive-care` 补齐以下 **5 处真实生产门禁**，该 Skill 会经由 Rank 0 `source: 'global'` 副本向**所有 `single_thread` Agent、子 Agent 及两端创建/配置界面暴露并默认启用**：
     - `packages/dsh-integration/src/capabilities.ts:147`（`skillCatalog` 跳过 `provider.source !== 'builtin' || config.mode !== 'global'`）与 `L202-204`（`allowed(name, source)` 仅在 `source === 'builtin' && config.mode === 'global' && !isWorkWorker && !isInternalChild` 时允许，并继续尊重 `explicit_denylist` / `explicit_allowlist`）；
     - `apps/node/src/capabilities.ts:71, 80`（对 `single_thread` 过滤隐藏，仅对 `!agent || agent.mode === 'global'` 的 `builtin` 源标 `default_on: true`）；
     - `apps/im-server/src/agent-creation.ts:247`（创建 `single_thread` Agent 时从 `skills` 剔除）；
     - `src/IM/frontend/src/features/settings/agents/agent-create-page.tsx:1080`（Web 创建页切换到 `single_thread` 时隐藏）；
     - `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:414, 435`（iOS 配置页非 `global` 时隐藏）。
- **未修后果**：
  - 下游实施者仅落盘 Skill 目录将直接违反 `M1-W2`（`nano-event-source-development 仅向 global Agent 默认可发现`）与 `specs/gateway/event-sources.md:50`（`single_thread 模式不默认挂载`），并把“指导调用 `propose_event_source` / `events`”的 Skill 默认挂载给根本没有这两个工具的 `single_thread` Agent 与子 Agent，导致工具调用失败或上下文污染。
  - 修正方向：将 `design.md` L84 类比修正为 `nano-proactive-care`，并在 `design.md` 涉及范围（L16-20）与 Agent Context（L210）显式列出上述 5 处 `global`-only Skill 门禁接线点（注：相关 5 个包/目录均已在 `M1` 范围列中，无需扩大 Milestone 范围）。

### Recommendations

- **`R4-R1`（`local_plugin` 确认卡展示与落库命令防漂移）**：用户点击 `local_plugin` 确认卡实质是授权节点常驻执行本地命令；建议在 `design.md` L127/L140-141 明确 `EventSourceProposals.create()` 必须直接从校验后的 `draft`（`{ command, args, cwd }`）确定性生成确认卡展示字段（不允许模型自由文本覆盖实际将执行的命令/参数/工作目录），并显式拒绝聊天 `local_plugin` 提案携带任何凭据字段以落实 Q6 边界。
- **`R4-R2`（同步更新原型截图计数）**：Q6 新增 3 张 `local_plugin` 截图后，`.../scratch/prototype-screens/` 实际共 **19 张**截图（Desktop 1280px 16 态 + Narrow 390px 3 态），但 `design.md:263` 与 `evidence/prototype-walkthrough.md:28` 仍保留旧表述 `16 张截图`；修订 `R4-W1` 时可顺手同步计数。


### Author Resolutions

- **`R4-W1`**: `accepted` — 核实 `origin/develop` 中 `installBuiltinSkills` 与 `nano-proactive-care` 的实际接线后完全采纳：将 `nano-event-source-development` 的 `global`-only 门禁对标修正为 `nano-proactive-care`，并在 `design.md`（涉及范围 L15-20、关键决策 #3 L84、Agent Context L210）显式落位全部 5 处生产过滤点（`packages/dsh-integration/src/capabilities.ts`、`apps/node/src/capabilities.ts`、`apps/im-server/src/agent-creation.ts`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx`、`src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift`），杜绝向 `single_thread` 或 subagent 默认泄漏。
- **`R4-R1` / `R4-R2`**: `accepted` — ① 在 `design.md` 关键决策 #6（L99）明确 `EventSourceProposals.create()` 直接由校验通过的 `draft` 确定性派生 `local_plugin` 卡片展示的 `command`/`args`/`cwd`（防展示与执行漂移），且拒绝聊天 `local_plugin` 提案携带凭据字段；② 更新 `design.md`（L263）与 `evidence/prototype-walkthrough.md`（L28）截图计数为 `19 张截图`。


## Round 5

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (Antigravity subagent `d2fce2fd-f1fa-46a6-a193-bb40097e6fa9`, continuing directly from Round 4)
- **target**: `docs/changes/feat-828-agent-event-sources/design.md` & `docs/changes/feat-828-agent-event-sources/evidence/prototype-walkthrough.md` (only modified artifacts since Round 4; `spec.md`, `prototype.html`, all 5 `specs/*`, `M1-event-sources-core/`, `M2-gmail-event-source/`, and all 19 prototype screenshots unchanged — `retained_from: Round 2 / Round 3 / Round 4`)
- **codebase_baseline**: `origin/develop` (`3094f935cd58816280f2fccb7b9ecf536c1ada8b`)
- **review_mode**: `closure`
- **mode_reason**: Same reviewer continuing directly from Round 4 (`delta`); only `design.md` and `evidence/prototype-walkthrough.md` were modified with bounded closure fixes targeting `R4-W1`, `R4-R1`, and `R4-R2`, with no changes to requirements, core boundaries, shared interfaces, prototype HTML/screenshots, delta-specs, or milestones.
- **started_at**: `2026-12-01T19:00:11+09:00`
- **completed_at**: `2026-12-01T19:00:43+09:00`
- **duration**: `32s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`, `0 Recommendations`

### Coverage 与证据

- **变更核实**：核对目录文件时间戳确认仅 `design.md` 与 `evidence/prototype-walkthrough.md` 在 Round 4 后变更；全目录检索本 unit（排除 `design-review.md`）确认零残留 `nano-plugin-development`、`nano-agent-creation` 或 `16 张`；重跑 `scripts/check_platform_parity.py` 的 `parse_platform_parity_matrix` 验证 `ROWS: 5, PROBLEMS: []`。
- **未变更范围**：`spec.md`、`prototype.html`、全部 19 张渲染截图、全部 5 份 `specs/*` delta-spec、`M1-event-sources-core/`、`M2-gmail-event-source/` 及生产基线 `3094f935c` 架构/安全/Context/前端体验核实分别 `retained_from: Round 2 / Round 3 / Round 4` 且未受本轮改动波及。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R4-W1` | `accepted` — 将 `nano-event-source-development` 的 `global`-only 门禁对标修正为 `nano-proactive-care`，并在 `design.md` 涉及范围（L15-20）、关键决策 #3（L84）与 Agent Context（L210）显式落位全部 5 处生产过滤点 | 已核实 `design.md` L15-20、L84、L210 精确列出 `packages/dsh-integration/src/capabilities.ts`、`apps/node/src/capabilities.ts`、`apps/im-server/src/agent-creation.ts`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx`、`src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift` 全部 5 处门禁，且本 unit 零残留旧类比 | `closed` |
| `R4-R1` | `accepted` — 在 `design.md` 关键决策 #6（L99）明确 `local_plugin` 卡片展示的 `command`/`args`/`cwd` 由服务端直接从校验通过的 `draft` 确定性派生，且拒绝聊天 `local_plugin` 提案携带凭据字段 | 已核实 `design.md` L99 明确落盘，消除展示与执行漂移并落实 Q6 凭据边界 | `closed` |
| `R4-R2` | `accepted` — 更新 `design.md`（L263）与 `evidence/prototype-walkthrough.md`（L28）截图计数为 `19 张截图` | 已核实 `design.md` L263（Desktop 1280px 16 态 + Narrow 390px 3 态 = 19 张截图）与 `evidence/prototype-walkthrough.md` L28 已同步，全目录零残留 `16 张` | `closed` |

### Issues

无。

### Recommendations

无。
