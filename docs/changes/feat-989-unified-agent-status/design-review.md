# Design Review: feat-989-unified-agent-status

## Round 1

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `f8be4504-e809-44c1-8a80-ca13b323b114`)
- **target**: `docs/changes/feat-989-unified-agent-status/{spec.md,design.md,specs/im/agents-nodes.md,specs/im/web-chat-ux.md,specs/im/ios-client.md}`
- **review_mode**: `full`
- **mode_reason**: R1 首次全量 Gate 2 设计审查，覆盖共享契约、IM 服务端投影与 WS 回放、Web/Desktop 共享前端、iOS 原生客户端、delta-spec、审查安排与 milestone。
- **started_at**: `2026-12-16T15:20:09+09:00`
- **completed_at**: `2026-12-16T15:27:30+09:00`
- **duration**: `7m21s`

### Verdict

**Issues Found** — `3 CRITICAL`, `3 WARNING`

### Coverage & Evidence

本次审查已在 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-989-unified-agent-status` 逐层核实生产装配代码与 canonical spec：

- **现状与共享契约层**：核实 `packages/product-contracts/src/{agent-health.ts,im-contacts.ts,im-control-catalog.ts,im-work-http.ts,im-user-events.ts,im-chat-frames.ts,client-parity.ts,index.ts}`、`scripts/generate-client-contracts.ts`、`apps/desktop/src/generated_contracts.rs`、`tests/contract/test_client_contract_parity.py` 与 `src/IM/shared/`。
  - 架构方向成立：将 6 档互斥 `AgentDisplayStatus` 收口至 `@nano/product-contracts/src/agent-health.ts`、保留 `resolveAgentPresenceStatus` 仅作 `pa.agent.management` 兼容路径、用 `CLIENT_CONTRACT_ENUM_SPECS` 生成 Swift/Rust 枚举并通过 `src/IM/shared/agent-status-vectors.json` 双端断言，复用既有能力且符合 `AGENTS.md`/`SPEC.md` 包边界；不改变模型可见工具 schema 或随包内置 Skill，因此无需 `agent-context-review`。
  - 发现契约闭环缺口：`im-contacts.ts:11` 仍将 `contactBase.status` 限制为 `z.enum(['online','offline'])` 未放开 `degraded`；`im-user-events.ts:18` 未包含 `runtime_unavailable` 或生命周期状态字段；`im-work-http.ts:37-42` 的 `view` 未同步携带生命周期/健康字段；`generate-client-contracts.ts:297` 还会生成 `NativeHTTPValidation.js` 且 `test_client_contract_parity.py` 需同步登记新枚举与 iOS 向量软链（见 `R1-C1`、`R1-W3`）。
- **IM 服务端投影与实时流**：核实 `apps/im-server/src/{contacts.ts,control-routes.ts,control.ts,agent-directory.ts,agent-lifecycle.ts,gateway.ts,work.ts,work-summaries.ts,personal-agent.ts,personal-agent-management.ts,message-records.ts,contact-changes.ts}`。
  - 新增 `agent-status.ts` 集中投影的职责划分合理，但发现 4 处实际数据流断层：`GET /im/v1/agents/:agent_id/settings`（`control-routes.ts:509`）漏出 `health`、`runtime_unavailable` 及 `nodes.status='degraded'`；`personal-agent.ts:584-586` 写 `pa_runtime_status` 不推 WS；`gateway.ts:771-787` `node.heartbeat` 变更 `nodes.status` 不推 WS；`gateway.ts:460-518` 重连仅对 `desired='disabled'` 补推生命周期，无法在断网期间发生 `disabled -> enabled` 时恢复同步（`agent-lifecycle.ts` 未调用 `markContactsChanged`）（见 `R1-C1`）。
- **Web / Desktop 前端生产装配**：核实 `src/IM/frontend/src/features/chat/{agent-presence.ts,use-membership-cache.ts,contact-updates.ts,chat-workspace-page.tsx,components/avatar.tsx,components/conversation-sidebar.tsx,components/personal-agent-entry.tsx,components/identity-card-popover.tsx,components/group-settings.tsx,components/new-chat-modal.tsx,components/new-group-modal.tsx,components/mention-picker.tsx}`、`features/personal-agent/personal-agent-collaboration.tsx`、`features/settings/agents/{agent-row.tsx,agent-lifecycle.tsx,agent-detail-page.tsx,agent-detail-navigation.tsx,agent-profile-page.tsx,agent-summary-panels.tsx,agent-work-panel.tsx,agent-status-ws-consumer.ts,use-agent-settings-state.ts,im-agent-config-api.ts,public-agents.ts,personal-agent-entry.tsx}`、`features/tasks/task-wait.tsx` 与 `features/people/people-directory-page.tsx`。
  - 删除 `AvatarStatus` 中的 `'running'` 并在 `agent-presence.ts` 收口映射层的抽象判断合理，但 `design.md` L109 列出的多组 React Query key 与生产实际 key 不一致，且遗漏了 `agent-status-ws-consumer.ts` 和 `chat-workspace-page.tsx:1621-1665` 两处并存 WS 写缓存路径以及 `person-profile` / `personal-agent` / `owned-agent-summaries`（见 `R1-C2`）。
- **iOS 原生客户端生产装配**：核实 `src/IM/ios/NanoIM/{Client/CommonModels.swift,Client/ContactDirectoryPages.swift,UI/AssistantPortrait.swift,Features/Chat/ChatStore.swift,Features/Chat/ChatListView.swift,Features/Chat/ConversationView.swift,Features/Chat/NewChatView.swift,Features/Chat/ChatInfoView.swift,Features/Chat/ChatContactCard.swift,Features/Agents/AgentsView.swift,Features/Agents/AgentConfigView.swift,Features/Agents/AgentLifecycleView.swift,Features/Agents/AgentActivityView.swift,Features/Agents/AgentWorkView.swift,Features/Agents/AgentWorkModels.swift,Features/Agents/AgentOverview.swift,Features/Agents/PersonalAgentManagementView.swift,Features/Me/SettingsPresentation.swift,Features/Tasks/TaskPresentation.swift,Features/Tasks/TaskGraphView.swift}`。
  - 删除 `AvatarView(id:size:online: Bool)` 旁路构造器（仅存 1 处调用 `AgentActivityView.swift:89`）并以 `Contact.applyingStatusEvent(_:)` 收口状态合并的架构方向清晰，但任务详情负责人（`TaskGraphView.swift:695` + `TaskPresentation.swift:361`）、群设置成员头像与副标题（`ChatInfoView.swift:281,335`）、工作记录页头（`AgentWorkView.swift:6`）、`AgentsView` 个人助手卡片（`AgentsView.swift:148`）及 `AgentProfileView`/`AgentConfigView` 实时事件订阅均存在落点遗漏（见 `R1-C3`）。
- **原型边界判断**：本 unit 不引入新页面、新弹窗或新交互路径，而是将既有状态点/徽标/设备主语/错误用色收口到用户已确认的 4 项产品标准；按 `prototype-and-runbook.md` 原型边界，不强制生成 `prototype.html` 合理，不作为阻断项。
- **Delta-spec 与 Canonical Target**：核实 `docs/specs/im/{agents-nodes.md,web-chat-ux.md,ios-client.md}` 与三份 delta-spec，并运行 `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py`（当前基线通过）。发现三份 delta 的 `## MODIFIED` 均遗漏仍适用的 Scenario/条款，且 `web-chat-ux.md` 未同步修订同一 Requirement 下的第 1 个 Scenario 导致新旧语义冲突（见 `R1-W1`）。
- **审查安排、五端矩阵与录屏核对**：五端对齐矩阵包含全部 5 端且处置方式合法（`Web: native-sync`、`Desktop macOS/Windows: shared`、`iOS: native-sync`、`Node: platform-exempt`）；但审查安排漏选 `product-journey-review`、iOS 验证降级为仅编译+单测（见 `R1-C3`），且关键旅程录屏结论为「不录」与跨页面动态状态实时切换的可见影响不相称（见 `R1-W2`）。
- **一次性部署迁移**：无 schema/数据迁移，声明为「无」合理。

### Historical Issues

无（R1）。

### Issues

#### R1-C1 [CRITICAL] 后端状态投影、契约 Schema 与实时推送存在 4 处闭环缺口（`/settings`、`degraded` 节点、PA `runtime_unavailable`、重连 `disabled -> enabled`）
- **位置**: `design.md` §关键决策 2（L87-97）、§接口与数据流 §契约与 Wire 变更（L141-152）
- **证据**:
  1. **`GET /im/v1/agents/:agent_id/settings` 被遗漏**：Web `AgentDetailPage`（`use-agent-settings-state.ts:19,27` -> `im-agent-config-api.ts:663,682`）与 iOS `AgentConfigView` 均以此接口为主数据源。但 `apps/im-server/src/control-routes.ts:509` 仅返回 `profileResponse(profile, true)`（不含 `health` 与 `runtime_unavailable`）以及 `node.state = settingsConnection(ctx, profile) ? 'online' : 'offline'`（忽略 `nodes.status === 'degraded'`）。`design.md` L88 仅列出 `/contacts`、`/contacts/:id`、`/people/:id`、`/agents`、`/work/activity`，未覆盖 `/agents/:id/settings`（也未覆盖 `/work` 主视图 `work.ts:159-165`）。
  2. **`contactBase.status` 未允许 `'degraded'`，且前端三处 WS 处理器硬过滤掉 `'degraded'`**：`apps/im-server/src/gateway.ts:771-774` 允许 `node.heartbeat` 将 `nodes.status` 写为 `'degraded'`，且 `spec.md` L78-81 与 `design.md` L152 明确要求覆盖 `node degraded`。但 `packages/product-contracts/src/im-contacts.ts:11` 仍为 `status: z.enum(['online', 'offline']).optional()`，`design.md` L148 未扩展该枚举；同时 Web 的 `use-membership-cache.ts:92`、`agent-status-ws-consumer.ts:63` 与 `chat-workspace-page.tsx:1628,1644` 均在 `status !== 'online' && status !== 'offline'` 时直接 `return`。
  3. **PA `runtime_unavailable` 缺少实时推送链路**：`apps/im-server/src/personal-agent.ts:584-586` 处理 `pa.runtime.status` 仅写 `pa_runtime_status` 表而不广播任何 WS 事件；`packages/product-contracts/src/im-user-events.ts:18` 的 `agent.status_changed` 与 `gateway.ts:261-273`（含 `replay`）也不携带 `runtime_unavailable`，Web/iOS WS 合并亦未更新该字段。此外 `gateway.ts:771-787` 在 `node.heartbeat` 改变 `nodes.status` 时也未调用 `publishNodeStatus`。
  4. **WS 重连回放漏掉断网期间 `disabled -> enabled` 的状态恢复**：`design.md` L94 仅对 `desired='disabled'` 的可见 Agent 补推 `agent.lifecycle.changed`，且 `apps/im-server/src/agent-lifecycle.ts` 从未调用 `markContactsChanged(db)`。若同事在断网前缓存了 `lifecycle_disabled = true`，断网期间管理者重新启用了该 Agent，重连后 `contacts_revision` 未变且 `replay` 不会为其发送 `agent.lifecycle.changed`，客户端将永久残留「已停用」。
- **未修后果**: 详情页/配置页首屏仍漏显运行异常与节点异常；节点处于 `degraded` 时 `/contacts` 与 `contacts.changed` 触发 Zod 校验失败；PA 运行不可用和断网期间重新启用的状态无法实时同步，直接违背 `spec.md` 场景 3、4、5。
- **修订要求**:
  - 将 `GET /im/v1/agents/:agent_id/settings`（含 `node.state` 反映真实 `nodes.status`、`config.health`、`runtime_unavailable`）和 `GET /im/v1/agents/:agent_id/work`（`lifecycle_disabled` / `lifecycle_stopping` / `health`）纳入服务端统一状态投影；
  - 扩展 `im-contacts.ts` `contactBase.status` 支持 `'degraded'`（并明确 Web/iOS WS 消费端同样接受 `'degraded'`）；
  - 为 `pa.runtime.status` 变化与 `node.heartbeat` 状态变化补齐 WS 广播，并在 `im-user-events.ts` 的 `agent.status_changed` 载荷与 `gateway.ts` `sendAgentStatuses`/`replay` 中携带 `runtime_unavailable` 及（或同步携带 `lifecycle_disabled` / `lifecycle_stopping`，或在 `agent-lifecycle.ts` 推进 `markContactsChanged` 并在重连全量对齐），闭合断网期间 `disabled <-> enabled` 与 `runtime_unavailable` 的同步链路。

#### R1-C2 [CRITICAL] Web 端全局缓存同步的 React Query Key 与生产代码不匹配，且未收口两处并存的重复 WS 消费路径
- **位置**: `design.md` §关键决策 4（L107-111）、§现状分析（L13）
- **证据**:
  1. **Query Key 错配**：`design.md` L109 计划在 `useMembershipCache` 中同步更新 `['contacts', self]`、`['contacts', self, 'agents']`、`['public-agents', self]`、`['agents']`、`['agent-lifecycle', agentId]` 与 `['work-activity', agentId]`。经核对真实生产源码：
     - `agent-lifecycle.tsx:21` 实际 key 为 **`['agent-lifecycle', self, agentId]`**（缺少 `self` 将完全无法命中）；
     - `agent-summary-panels.tsx:22` 与 `identity-card-popover.tsx:386` 实际 key 为 **`['chat-work-activity', agentId]`**（非 `['work-activity', agentId]`）；
     - 生产中不存在 `['agents']` 读查询，实际使用的分别为 **`['settings', 'agents']`**、**`['settings', 'agents', agentId, 'detail-state']`**、**`['settings', 'agents', agentId, 'saved']`**、**`['chat', 'agents']`**、**`['owned-agent-summaries', user?.id]`**（`remote-access-page.tsx:82`）；
     - 联系人搜索缓存为 **`['contacts', self, 'search', remoteQ]`**（`new-chat-modal.tsx:28`），同事主页为 **`['person-profile', viewer, userId]`**（`people-directory-page.tsx:35`），个人助手为 **`['personal-agent', self]`**（`personal-agent-entry.tsx:13`、`chat-workspace-page.tsx:474`）。
  2. **多套 WS 状态消费路径并存未收口**：除 `use-membership-cache.ts` 外，`agent-status-ws-consumer.ts:41-144`（被 `use-agent-settings-state.ts:51` 调用）和 `chat-workspace-page.tsx:1621-1665` 均各自订阅 `agent.status_changed`/`node.status_changed` 并直接改写缓存（且保留了“仅 `health` 变化时不重置设置页编辑草稿”的精细逻辑）。`design.md` 未列出 `agent-status-ws-consumer.ts` 也未界定它与 `useMembershipCache`、`chat-workspace-page.tsx` 的职责边界。
- **未修后果**: 实施后 `setQueryData` 会写入错误 key 导致实时更新静默失效；保留多处平行 WS 监听器会在不同页面产生竞态或把仅健康变化误触发为设置页草稿重置。
- **修订要求**: 在 `design.md` 精确列出生产实际 React Query key（含 `['contacts', self]` 前缀遍历、`['person-profile', self]`、`['personal-agent', self]`、`['agent-lifecycle', self, agentId]`、`['chat-work-activity', agentId]`、`['settings', 'agents']`、`['settings', 'agents', agentId, 'detail-state'|'saved']`、`['chat', 'agents']`、`['owned-agent-summaries', self]`），并明确收口 `agent-status-ws-consumer.ts` 与 `chat-workspace-page.tsx:1621-1665` 的归属，同时显式保留“仅健康/生命周期态变化时设置页不重置正在编辑的配置草稿”的不变量。

#### R1-C3 [CRITICAL] 跨端实时同步与多端一致性缺少 `product-journey-review` 与 iOS 实画面验证，且 iOS 多个受影响入口未纳入设计闭环
- **位置**: `design.md` §现状分析（L14）、§本次审查安排（L164-170）、§五端对齐矩阵（L154-162）、§Runbook for Reviewer（L188-199）、§Milestones（L201-205）
- **证据**:
  1. **审查安排与跨端验收深度不满足规范**：本 unit 覆盖跨组件用户旅程（设置页启停/节点状态变更 → 聊天/选人/群设置/名片/详情/任务全站实时联动与断网重连），且“跨端一致性本身是验收目标”（`spec.md` 场景 1-5）。按 `change-design-reviewer/SKILL.md` 规则（凡涉及跨组件用户旅程，漏选 `product-journey-review` 或降级验证须 `CRITICAL` 打回）与 `docs/development/frontend-experience.md:15`（“跨端交接、一致性本身是验收目标……两端实测对应结果”），当前 `design.md` 仅选了 `change-code-review + frontend-experience-review`，漏选 `product-journey-review`，且 iOS 侧仅安排 `xcodebuild` 编译与单测，未安排 iOS 模拟器对核心状态（停用+在线、异常+在线、离线/PA 不可用、实时切换）的实际画面核对。此外，本次触及 `scripts/ci_change_scope.py` 中 `people` 与 `settings` 两条关键旅程的共享与双端文件，runbook 也未交代其对应验证。
  2. **iOS 生产入口遗漏（将导致 `spec.md` 验收项无法兑现）**：
     - **任务详情负责人**：`spec.md` L53/L74/L85 明确要求 iOS 任务详情负责人呈现统一状态点（停用无点、异常橙黄、运行中保持绿点+文字）。当前 `TaskGraphView.swift:695` 调用 `TaskActorLabel(actor: node.assignee)`（`TaskPresentation.swift:361-387`），但 `TaskActorLabel` 仅拿 `ActorRef?`，不接触 `ChatStore`/`Contact`；`design.md` L14 未列入 `TaskGraphView.swift`/`TasksView.swift`，也未说明任务页如何获取 Agent 统一状态；
     - **群设置成员列表与单聊详情头**：`ChatInfoView.swift:281-283` `portrait(_:size:)` 未给 `AvatarView` 传 `presence`，`memberRole`（L335-348）未按 6 档状态呈现副标题，也未监听 `.crewdenContactStatus`；
     - **工作记录页头与个人助手卡片**：`AgentWorkView.swift:6-20` `AgentWorkPresentation.headerStatus` 未处理停用/停用中/运行异常（`design.md` L14 未提及 `AgentWorkView.swift`）；`AgentsView.swift:148-182` `personalEntry` 未传状态点也未处理已停用/PA 不可用；
     - **详情与配置页实时事件**：`AgentProfileView`（`AgentsView.swift:446-467`）与 `AgentConfigView`（`AgentConfigView.swift:347-353`）仅靠 3 秒轮询，未订阅 `.crewdenContactStatus`，而 `design.md` L110 未将其纳入实时监听清单。
- **未修后果**: 实施漏改 iOS 任务负责人、群成员列表、工作页头、个人助手卡片及详情/配置实时刷新；验收阶段缺少跨组件真实旅程与 iOS 端真实画面核查，无法确认跨端一致。
- **修订要求**:
  - 在 `## 本次审查安排` 增补 `product-journey-review`（验证跨页面实时状态联动、发消息不出现「等待对方接收…」与断网重连恢复），并在 `## 五端对齐矩阵`、`## Runbook for Reviewer` 与 `## Milestones` 补齐 iOS 模拟器对代表性状态矩阵的实画面核对（或明确已覆盖的原生测试与模拟器核查路径）；
  - 在 `design.md` 补齐上述 4 处 iOS 生产装配入口的数据来源与改造落点（`TaskGraphView.swift` + `TaskPresentation.swift`、`ChatInfoView.swift`、`AgentWorkView.swift`、`AgentsView.swift` `personalEntry` / `AgentProfileView`、`AgentConfigView.swift` 监听 `.crewdenContactStatus`）。

#### R1-W1 [WARNING] 3 份 delta-spec 的 `## MODIFIED` 遗漏仍适用的 canonical Scenario/条款，且与未改 Scenario 存在语义矛盾
- **位置**: `specs/im/agents-nodes.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`
- **证据**:
  1. `specs/im/agents-nodes.md`：
     - `### Requirement: 真人管理者可以独立启用和停用 Agent` 漏保留 canonical（`docs/specs/im/agents-nodes.md:1161-1176`）中仍适用的 `从 Agent 顶部入口触发停用与一键启用`、`非管理者和 Agent 自身` 两个 Scenario；
     - `### Requirement: 确认执行停止后才显示已停用` 漏保留 canonical（L1192-1194）中仍适用的 `离线或清理失败` Scenario。
  2. `specs/im/web-chat-ux.md`：
     - `### Requirement: 聊天界面用头像状态点与轻量系统消息呈现助手故障` 漏保留 canonical（`docs/specs/im/web-chat-ux.md:1116-1119`）中的 `#### Scenario: 聊天中查看失败结果和重试`；
     - `### Requirement: Web 聊天可从头像、顶栏、群成员与任务负责人查看统一轻量身份名片` 漏保留 canonical（L935-940）中的第 1 个 Scenario `点击真人或任意类型 Agent 头像查看身份、归属与工作状态`——且该 Scenario 原文 L937 仍写「展示头像（Agent 带三态在线/异常/离线状态点）」，与本 unit 新契约（停用/停用中/已删除无圆点）直接矛盾，须一并修订。
  3. `specs/im/ios-client.md`：
     - `### Requirement: 原生客户端提供 Agent 停用与重新启用控制` 漏保留 canonical（`docs/specs/im/ios-client.md:299-302`）中仍适用的 `#### Scenario: 管理者操作`；
     - `### Requirement: iOS 原生客户端同步呈现 Agent 运行异常态、结构化失败提示与重试` 的 `Scenario: iOS 聊天中查看失败与重试` 遗漏了 canonical（L556）中仍适用的「中断保留防重复提示」。
- **未修后果**: 归并 delta-spec 时会误删仍有效的产品保证，或在 `docs/specs/im/web-chat-ux.md` 留下新旧状态点契约冲突。
- **修订要求**: 在三份 delta-spec 的 `## MODIFIED` 块中完整保留对应 Requirement 下所有仍适用的 Scenario 与条款，并同步更新 `web-chat-ux.md` 统一身份名片第 1 个 Scenario 中的状态点描述。

#### R1-W2 [WARNING] 关键旅程录屏结论为「不录」，与多页面实时状态同步的可见影响不相称
- **位置**: `design.md` §本次审查安排（L170）
- **证据**: 本 unit 的核心用户体验变化不仅包含静态徽标配色纠偏，更包含动态跨页面状态流转：停用操作提交后立即熄灭绿点（进入停用中）→ 节点确认后转为中性灰「已停用」→ 聊天列表/顶栏/名片/近况无刷新同步且发送消息不出现「等待对方接收…」→ 重新启用后恢复绿点（`spec.md` 场景 1、2、5）。按 `docs/development/journey-recording.md:11-12` 与 `change-design-reviewer/SKILL.md:21`，此类动态切换与多视图实时反馈属于短关键旅程/前后对照录屏的典型适用场景，纯静态截图无法证明停用中过渡与实时无闪烁联动；直接写「不录」与可见影响不相称。
- **未修后果**: 交付时缺少可复核的动态实时同步与状态过渡视频证据，不符合本仓关键旅程录屏约定。
- **修订要求**: 将 `**关键旅程录屏**` 调整为在 Web 隔离现场录制 1 条短旅程（如：在线 Agent 提交停用 → 观察停用中熄灭绿点与聊天提示条/无「等待对方接收…」→ 确认停用后多页面同步中性灰「已停用」与详情页「设备在线」分主语展示 → 重新启用恢复绿点），按 `docs/development/journey-recording.md` 保存并交接路径。

#### R1-W3 [WARNING] 契约生成产物、穷尽匹配防回归契约测试及聊天内 `stopping` /「等待对方接收…」闭环细节待补齐
- **位置**: `design.md` §现状分析（L11）、§接口与数据流（L132-152）、§Milestones（L205）
- **证据**:
  1. `scripts/generate-client-contracts.ts:297` 在更新 `im-contacts.ts`/`im-control-catalog.ts`/`im-work-http.ts`/`im-user-events.ts` 时会同步重新生成 **`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`**，`design.md` 未将其列入涉及范围与生成核对清单；
  2. `tests/contract/test_client_contract_parity.py:18-55,196-208` 维护了生成枚举白名单、Swift/Rust 禁止 `default:`/`_ =>` 通配符检查以及 `src/IM/ios/Tests/*.json` 共享向量 tracked symlink 检查。`design.md` 未明确将 `AgentDisplayStatusContract` 加入 `test_client_contract_parity.py`，也未明确 `src/IM/shared/agent-status-vectors.json` 在 `src/IM/ios/Tests/` 的软链与 Xcode 测试资源挂载；
  3. 当前 Web `AgentLifecycleChatNotice`（`agent-lifecycle.tsx:68-74`）与 iOS `AgentLifecycleChatNotice`（`AgentLifecycleView.swift:244-268`）只要 `desired === 'disabled'` 就统一展示「已停用 · 不会处理」，与 `design.md` L135-136 表格要求的 `stopping`（「正在停用 · 暂不处理」）不一致，需在设计中显式落点；同时服务端 `apps/im-server/src/message-records.ts:269-284` 计算 `agent_handling` 时未检查 Agent 生命周期，建议在设计中明确服务端与双端（Web `directAgentStatus`、iOS `ConversationView.handlingLabel`）的协同，确保停用/停用中发消息永不闪现「等待对方接收…」。
- **未修后果**: 实施易漏提交 `NativeHTTPValidation.js` 或向量软链导致 CI 失败；新增枚举未纳入穷尽匹配防回归守卫；`stopping` 聊天横幅与旧消息 `agent_handling` 在竞态下出现文案错位。
- **修订要求**: 在 `design.md` 补充 `NativeHTTPValidation.js` 同步生成、`test_client_contract_parity.py` 登记 `AgentDisplayStatusContract` 与 `agent-status-vectors.json` 的 iOS 软链/资源接线，以及双端 `AgentLifecycleChatNotice` 区分 `stopping`/`disabled` 与 `message-records.ts` / 双端 `agent_handling` 抑制规则。

### Recommendations

- **R1-R1**: 修正 `design.md` §现状分析 L13 中 `personal-agent-collaboration.tsx` 的路径归属——其实际位置是 `src/IM/frontend/src/features/personal-agent/personal-agent-collaboration.tsx`，而非 `features/chat/components/`。
- **R1-R2**: 当前 `M1-unified-agent-status` 单 milestone 同时跨越契约/代码生成、IM 服务端、Web/Desktop 前端与 iOS 原生 4 层且涉及 40+ 文件；建议拆分为 `M1-contracts-and-server`、`M2-web-status-unification`、`M3-ios-status-unification`（M2/M3 可在 M1 完成后并行），以降低单次 diff 评审负担并使 CI 排障边界更清晰。


### Author Resolutions

- **R1-C1** (`accepted`): 扩展 `design.md` §关键决策 2 与 §接口与数据流，将 `GET /im/v1/agents/:agent_id/settings`（`node.state` 保留 `degraded`、`config` 含 `health`/`lifecycle_disabled`/`lifecycle_stopping`/`runtime_unavailable`）与 `GET /im/v1/agents/:agent_id/work` 纳入 `agent-status.ts` 统一投影；放宽 `im-contacts.ts` `contactBase.status` 与 `im-user-events.ts` `agent.status_changed.status` 支持 `'degraded'` 并补齐 `runtime_unavailable`；为 `pa.runtime.status` 与 `node.heartbeat` 状态变更补齐 WS 广播；在 `agent-lifecycle.ts` 调用 `markContactsChanged(db)` 并在 `gateway.ts`/`agent-directory.ts` 重连回放全部可见 Agent 的状态与生命周期（含 `enabled` 恢复）。
- **R1-C2** (`accepted`): 修正 `design.md` §关键决策 4 的全部生产 React Query keys（`['contacts', self]` 前缀、`['public-agents', self]`、`['person-profile', self]`、`['personal-agent', self]`、`['settings', 'agents']`、`['chat', 'agents']`、`['owned-agent-summaries']`、`['agent-lifecycle', self, agentId]`、`['chat-work-activity', agentId]`），并明确收口 `useMembershipCache`（全局目录/聊天/工作同步）与 `agent-status-ws-consumer.ts`（详情页草稿保护消费者）的两层分工，移除 `chat-workspace-page.tsx:1621-1665` 与 `updateDirectoryBadge` 重复写缓存逻辑。
- **R1-C3** (`accepted`): 在 `design.md` §本次审查安排补充 `product-journey-review`，在 §五端对齐矩阵、§Runbook for Reviewer 与 §Milestones 补齐 iOS 独立模拟器实画面验证及 `people`/`settings` 关键入口回归；在 §现状分析 与 §关键决策 5 补齐全部 4 处遗漏的 iOS 生产落点（`TaskGraphView`/`TaskPresentation`、`ChatInfoView`、`AgentWorkView`、`AgentsView.personalEntry` 及 `AgentProfileView`/`AgentConfigView` 订阅 `.crewdenContactStatus`）。
- **R1-W1** (`accepted`): 在三份 delta-spec（`specs/im/agents-nodes.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`）的 `## MODIFIED` 块中完整保留对应 Requirement 下所有仍适用的 canonical Scenario 与条款，并同步修订 `web-chat-ux.md` 统一身份名片第 1 个 Scenario 的状态点描述以消除语义冲突。
- **R1-W2** (`accepted`): 更新 `design.md` §本次审查安排的「关键旅程录屏」为在 Web 隔离现场录制 1 条涵盖停用中→已停用→聊天无「等待对方接收…」→跨页实时同步→重新启用恢复绿点的短旅程视频。
- **R1-W3** (`accepted`): 在 `design.md` 补齐 `NativeHTTPValidation.js` 生成产物、`tests/contract/test_client_contract_parity.py` 对 `AgentDisplayStatusContract` 穷尽匹配与 `src/IM/ios/Tests/agent-status-vectors.json` 软链检查、双端 `AgentLifecycleChatNotice` 区分 `stopping` 与 `disabled`、以及 `message-records.ts` + 双端对停用/停用中 `agent_handling` 的协同抑制规则。
- **R1-R1** (`accepted`): 修正 `design.md` §现状分析 中 `personal-agent-collaboration.tsx` 的实际路径为 `features/personal-agent/personal-agent-collaboration.tsx`。
- **R1-R2** (`accepted`): 将原单 milestone 拆分为 `M1-contracts-and-server`、`M2-web-status-unification`（组 B）与 `M3-ios-status-unification`（组 B，与 M2 可并行），并同步更新里程碑目录骨架。

## Round 2

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `f8be4504-e809-44c1-8a80-ca13b323b114`)
- **target**: `docs/changes/feat-989-unified-agent-status/{spec.md,design.md,specs/im/agents-nodes.md,specs/im/web-chat-ux.md,specs/im/ios-client.md}`
- **review_mode**: `full`
- **mode_reason**: R1 后修订涉及共享契约（`im-contacts.ts`、`im-control-catalog.ts`、`im-work-http.ts`、`im-user-events.ts`）、后端全出口与 WS 广播/重连核心边界、Web/iOS 生产装配入口、审查安排与录屏口径，以及 milestone 由单阶段拆分为 `M1`/`M2`/`M3`；按复审规则采用 `full` 模式，未改动的代码基线断言引用 R1 已核实证据。
- **started_at**: `2026-12-16T15:30:31+09:00`
- **completed_at**: `2026-12-16T15:33:45+09:00`
- **duration**: `3m14s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`

### Coverage & Evidence

本轮在 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-989-unified-agent-status` 全量复读修订后的 `design.md`、三份 delta-spec、milestone 目录骨架，并与 canonical spec 及生产装配代码逐项核实：

- **共享契约与 IM 服务端全出口 / 实时回放**：
  - 核实 `design.md` §关键决策 2（L88-100）与 §契约与 Wire 变更（L171-184）：已完整覆盖全部 6 组服务端出口（`/contacts`+`/contacts/:id`+`/people/:id`、`/agents`、`/agents/:agent_id/settings`、`/work`+`/work/activity`、`message-records.ts`）；放宽 `im-contacts.ts` `contactBase.status` 与 `im-user-events.ts` `agent.status_changed.status` 至 `'online' | 'offline' | 'degraded'` 并补齐 `runtime_unavailable`；补齐 `pa.runtime.status` 与 `node.heartbeat` 状态变更 WS 广播、`agent-lifecycle.ts` 调用 `markContactsChanged(db)` 以及 `agent-directory.ts` 重连回放全部可见非过期 Agent 的状态与生命周期（含 `enabled` 恢复）。
  - 核实 `design.md` L175-177、L184 与 `tests/contract/test_client_contract_parity.py:18-55,196-207`：已纳入 `NativeHTTPValidation.js`、`AgentDisplayStatusContract` 穷尽匹配守卫及 `agent-status-vectors.json` 软链检查。
- **Web / Desktop 前端缓存边界与装配**：
  - 核实 `design.md` §关键决策 4（L109-121）及 `use-membership-cache.ts`、`chat-workspace-page.tsx:683-715,815-845,1621-1665`：所有 React Query key 均已精确对齐生产真实 key（`['contacts', self]` 前缀、`['public-agents', self]`、`['person-profile', self]`、`['personal-agent', self]`、`['settings', 'agents']`、`['chat', 'agents']`、`['owned-agent-summaries']`、`['agent-lifecycle', self, agentId]`、`['chat-work-activity', agentId]`）；`useMembershipCache` 与 `agent-status-ws-consumer.ts` 两层职责边界清晰，明确保留详情页编辑草稿不重置不变量并清理 `updateDirectoryBadge` 与重复写缓存路径。未变动的 Web 组件基线核查延续 R1 证据。
- **iOS 原生生产落点、审查安排与本机验收前置**：
  - 核实 `design.md` §关键决策 5（L127-140）、§五端对齐矩阵（L186-195）、§本次审查安排（L196-203）与 §Runbook for Reviewer（L221-233）：4 处遗漏的 iOS 生产落点（`TaskGraphView.swift`+`TaskPresentation.swift`、`ChatInfoView.swift`、`AgentWorkView.swift`、`AgentsView.swift` `personalEntry` 及 `AgentProfileView`/`AgentConfigView` 订阅 `.crewdenContactStatus`）全部补齐；双端 `AgentLifecycleChatNotice` 区分 `stopping` 与 `disabled`、`message-records.ts` + 双端 `agent_handling` 抑制规则清晰闭合。
  - `## 本次审查安排` 已补充 `product-journey-review`，`people`/`settings` 回归与 iOS 独立模拟器实画面核对已写入矩阵、Runbook 与 M3；`关键旅程录屏` 已调整为 Web 桌面视口（`1440×900`）隔离现场短旅程录屏并按规范保存不入库 PR。
  - 独立核实本机 iOS 模拟器可用性：`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl list devices available` 确认存在可用设备 `iPhone 17 Pro (iOS 26.4)`（`src/IM/ios/scripts/build.sh:4` 已默认设置该 `DEVELOPER_DIR`），必验硬件/运行时资源已落实。
- **Delta-spec 与 Canonical Target 逐条对照**：
  - 逐行对照 `docs/specs/im/{agents-nodes.md,web-chat-ux.md,ios-client.md}` 与三份 delta-spec：所有 `## MODIFIED` 块均完整保留原 Requirement 下仍适用的 Scenario 与条款（`agents-nodes.md` 保留 `从 Agent 顶部入口触发停用与一键启用`、`非管理者和 Agent 自身`、`离线或清理失败`；`web-chat-ux.md` 保留 `点击真人或任意类型 Agent 头像查看身份、归属与工作状态` 并同步统一状态点语义、`聊天中查看失败结果和重试`；`ios-client.md` 保留 `管理者操作` 与 `中断保留防重复提示`），无语义冲突或误删风险。
- **Milestones 与文档完整性检查**：
  - 核实目录骨架已同步为 `M1-contracts-and-server/.gitkeep`、`M2-web-status-unification/.gitkeep`、`M3-ios-status-unification/.gitkeep`（旧 `M1-unified-agent-status` 已移除）；`M2` 与 `M3` 依赖 `M1` 且并行组 B 的写范围互不冲突。
  - 执行 `python3 scripts/docs_check.py` 通过（`documentation integrity passed: 260 maintained Markdown sources, 77 required routes`）。

### Historical Issues

- **R1-C1** — `Closed`：已核实 `design.md` L88-100、L171-184 补齐全部 6 组服务端出口、`'degraded'`/`runtime_unavailable` 契约扩展、`pa.runtime.status` 与 `node.heartbeat` 实时推送、`markContactsChanged(db)` 以及全量可见 Agent 重连回放（含 `enabled` 恢复）。
- **R1-C2** — `Closed`：已核实 `design.md` L109-121 精确修正全部生产 React Query keys，明确 `useMembershipCache` 与 `agent-status-ws-consumer.ts` 两层分工及草稿不重置不变量，移除 `updateDirectoryBadge` 与 `chat-workspace-page.tsx:1621-1665` 重复联系人/状态写缓存逻辑。
- **R1-C3** — `Closed`：已核实 `design.md` L15、L133-140、L193、L196-200、L229-232、L240 补齐 `product-journey-review`、iOS 独立模拟器实画面验证、`people`/`settings` 回归及全部 4 处遗漏 iOS 生产落点与 `.crewdenContactStatus` 订阅，并实测确认本机 Xcode 模拟器可用。
- **R1-W1** — `Closed`：已逐行对照 canonical spec，确认三份 delta-spec 完整保留所有仍适用的 Scenario 与条款，且统一身份名片第 1 个 Scenario 状态点语义已与新契约一致。
- **R1-W2** — `Closed`：已核实 `design.md` L202 将关键旅程录屏更新为 Web `1440×900` 隔离现场短旅程录屏（停用中 → 已停用 → 跨页实时同步与设备在线分离 → 重新启用恢复绿点），保存至本机证据目录不入库 PR。
- **R1-W3** — `Closed`：已核实 `design.md` L11、L26、L94、L128-130、L175-184、L238-240 补齐 `NativeHTTPValidation.js`、`test_client_contract_parity.py` 登记与向量软链检查、双端 `AgentLifecycleChatNotice` 区分 `stopping`/`disabled` 以及 `message-records.ts` + 双端 `agent_handling` 抑制规则。
- **R1-R1 / R1-R2** — `Addressed`：`personal-agent-collaboration.tsx` 路径已修正（L13）；milestone 已拆分为 `M1-contracts-and-server`、`M2-web-status-unification`、`M3-ios-status-unification` 且骨架目录与文档校验同步通过。

### Issues

无。

### Recommendations

- **R2-R1（M1 退出门禁软链时序提示）**：`design.md` L238 将 `tests/contract/test_client_contract_parity.py`（含 `agent-status-vectors.json` 软链一致性检查）和 `src/IM/shared/agent-status-vectors.json` 归属 `M1-contracts-and-server`，而将 `src/IM/ios/Tests/agent-status-vectors.json` 软链列在 `M3-ios-status-unification`（L240）。因 `test_client_contract_parity.py:196-207` 会直接断言 `ios_link.is_symlink()`，建议在实施 `M1` 登记该向量时同步创建 tracked symlink `src/IM/ios/Tests/agent-status-vectors.json -> ../../shared/agent-status-vectors.json`（Xcode 工程测试资源挂载与 XCTest 仍留在 `M3`），确保 `M1` 退出门禁一次全绿且不触发 `M2`/`M3` 并行改 `tests/contract/`。
- **R2-R2（重连回放非 owner 脱敏一致性）**：`agent-directory.ts` 扩大重连回放全部可见 Agent 的 `agent.lifecycle.changed` 时，复用 `agent-lifecycle.ts:57` 的同源脱敏规则（非 owner 置空 `error_detail` 与 `process_instance_id`），保持与实时广播一致的权限边界。
- **R2-R3（清理 `chat-workspace-page.tsx:1621-1665` 时保留 `['chat', 'nodes']` 节点事件同步）**：移除 `chat-workspace-page.tsx:1621-1665` 重复的 `['contacts']` 写缓存与 `agent.status_changed -> ['chat', 'nodes']` 路径时，保留 `node.status_changed` 对 `['chat', 'nodes']` 的同步更新（可迁入 `useMembershipCache` 或保留在原位，并允许 `'degraded'`），以免 `PersonalAgentDialog` 等节点列表消费者在节点状态变化后等待 60s 轮询。
- **R2-R4（iOS 模拟器环境命令提示）**：本机 `xcrun simctl` 需通过 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`（`src/IM/ios/scripts/build.sh` 已内置）调用，可用设备 `iPhone 17 Pro (iOS 26.4)` 已就绪，实施与验收阶段无需额外安装模拟器运行时。
