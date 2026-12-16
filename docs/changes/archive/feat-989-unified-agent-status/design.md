# feat-989: 跨端统一 Agent 状态语义与展示架构 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约、跨端向量与代码生成**：`packages/product-contracts/src/{agent-health.ts,im-contacts.ts,im-control-catalog.ts,im-work-http.ts,im-user-events.ts,client-parity.ts}`，生成脚本 `scripts/generate-client-contracts.ts`，跨端测试向量 `src/IM/shared/agent-status-vectors.json`（及 `src/IM/ios/Tests/agent-status-vectors.json` tracked symlink），生成产物 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 与 `apps/desktop/src/generated_contracts.rs`，契约防回归测试 `tests/contract/test_client_contract_parity.py`。
- **IM 服务端 (`apps/im-server/src/`)**：新增 `agent-status.ts`，并更新 `contacts.ts`、`control-routes.ts`（`/im/v1/agents` 与 `/im/v1/agents/:agent_id/settings`）、`agent-directory.ts`、`agent-lifecycle.ts`、`gateway.ts`（`node.heartbeat`、`sendAgentStatuses`、`replay`）、`personal-agent.ts`（`pa.runtime.status`）、`work.ts`、`work-summaries.ts`、`message-records.ts`。当前状态投影分散在多处 SQL/JS，`/im/v1/agents`、`/agents/:id/settings`、`/work` 与 `/work/activity` 缺失生命周期/健康/PA 运行不可用或 `nodes.status='degraded'` 投影，`/contacts` 未过滤 `nodes.revoked_at` 且不暴露 `lifecycle_stopping` 与 `runtime_unavailable`；`pa.runtime.status` 与 `node.heartbeat` 变更状态不推 WS；`agent-lifecycle.ts` 未推进 `markContactsChanged` 且 WS `resume` 重连回放仅覆盖 `owner_id=? OR h.state='degraded'`；`message-records.ts` 计算 `agent_handling` 未排除停用/停用中 Agent。
- **Web / Desktop 共享前端 (`src/IM/frontend/src/`)**：`features/chat/{agent-presence.ts,use-membership-cache.ts,chat-workspace-page.tsx}`、`features/chat/components/{avatar.tsx,conversation-sidebar.tsx,personal-agent-entry.tsx,message-pane.tsx,identity-card-popover.tsx,new-chat-modal.tsx,new-group-modal.tsx,group-settings.tsx,mention-picker.tsx}`、`features/personal-agent/personal-agent-collaboration.tsx`、`features/settings/agents/{agent-row.tsx,agent-lifecycle.tsx,agent-detail-page.tsx,agent-detail-navigation.tsx,agent-profile-page.tsx,agent-summary-panels.tsx,agent-work-panel.tsx,agent-status-ws-consumer.ts,im-agent-config-api.ts,public-agents.ts,personal-agent-entry.tsx,agent-overview.css,agent-work.css}`、`features/tasks/{task-wait.tsx,task-graphs.css}`、`styles/global.css` 及 `i18n/locales/`。
- **iOS 原生客户端 (`src/IM/ios/NanoIM/`)**：`Client/{CommonModels.swift,ContactDirectoryPages.swift,GeneratedContracts.swift}`、`UI/{AssistantPortrait.swift,CrewdenFormKit.swift}`、`Features/Chat/{ChatStore.swift,ChatListView.swift,ConversationView.swift,NewChatView.swift,ChatInfoView.swift,ChatContactCard.swift}`、`Features/Agents/{AgentsView.swift,AgentConfigView.swift,AgentLifecycleView.swift,AgentActivityView.swift,AgentWorkView.swift,AgentWorkModels.swift,AgentOverview.swift,PersonalAgentManagementView.swift}`、`Features/Me/SettingsPresentation.swift`、`Features/Tasks/{TaskPresentation.swift,TaskGraphView.swift}`。

### 既有约束

- 遵循 [AGENTS.md](../../../AGENTS.md) 与 [SPEC.md](../../../SPEC.md) 包边界：`src/IM/frontend`、`apps/im-server` 只通过 `@nano/product-contracts` 共享契约；不改动 `packages/dsh-integration` 或 `apps/node` 执行循环。
- 保留既有契约中不展示状态点的入口：一级目录 `/people`、`Agent ↔ Agent` 协作双头像、历史消息气泡头像。
- 保留 `feat-978` 停用刹车布局与确认语义（未确认停止前不在列表提前显示「已停用」标；停用进度与重试保留在控制区），以及 `feat-982` 统一身份名片交互结构。
- 保留设置页核心不变量：仅 `health` 或 `lifecycle` 态变化时，设置页**不得重置**用户正在编辑的表单草稿（`agent-status-ws-consumer.ts` 既有保护）。
- 向后兼容旧节点/旧客户端：新增响应字段 `lifecycle_stopping`、`runtime_unavailable` 均为可选布尔，旧客户端未知字段忽略，新客户端缺省按 `false` 处理。

### 可复用能力

- **沿用并深化**：`@nano/product-contracts/src/agent-health.ts` 所在模块作为统一状态解析落点；`scripts/generate-client-contracts.ts` 的 `CLIENT_CONTRACT_ENUM_SPECS` 自动生成 `GeneratedContracts.swift`、`apps/desktop/src/generated_contracts.rs` 与 `NativeHTTPValidation.js`；`src/IM/shared/*-vectors.json` + `src/IM/ios/Tests/*.json` tracked symlink + `tests/contract/test_client_contract_parity.py` 跨端契约防回归机制；iOS `AvatarView(id:size:presence:)` 与 `CrewdenStatusPill`。
- **改造替换**：替换掉分散的 2-state/3-state 内联判断（`status === 'online'`、`AvatarStatus` 中的 `'running'`、iOS `AvatarView(id:size:online: Bool)` 旁路构造器、`updateDirectoryBadge` 局部缓存补丁、`ContactDirectoryPages.applyStatus` 与 `ChatStore.applyAgentStatusEvent` 重复事件解析、`chat-workspace-page.tsx` 与 `use-membership-cache.ts` 重复的联系人 WS 补丁逻辑）。
- **不新增**：不新增后端 HTTP 接口或前端状态管理框架，直接复用既有 REST 载荷、`/im/ws/user` 事件流与 React Query / Swift `ChatStore`。

### 相关历史

- `refactor-945-agent-presence` 收紧了 Web 三态 `(node_status, health)` 的必填参数传递，但未纳入生命周期停用态、PA 运行可用性与 iOS 原生端。
- `feat-978-agent-stop-brake` 将停用刹车提升到页头，并要求独立展示停用与节点连通性；但因缺少统一的 Agent 状态解析源，Web 详情/列表和 iOS 概览/配置仍用节点在线态直接画绿点或绿色「在线」胶囊。
- `feat-982-unified-identity-card` 在新写的 `IdentityCardPopover` 与 `ChatContactCard` 中各自内联写了 `lifecycleDisabled ? null : presenceStatus`，导致聊天顶栏亮绿点、点开名片却无绿点的同屏分裂。

## 架构总览

将原本分散在后端多处 SQL、Web 15+ 个组件与 iOS 12+ 个视图中的状态拼装逻辑，收口为**单一契约枚举 + 单一纯函数解析器 + 单一实时事件同步点 + 严格的“Agent 可用性 vs 设备连通性”分离渲染层**。

```mermaid
flowchart LR
  subgraph Server["IM Server (apps/im-server)"]
    DB["nodes + agent_health +\nagent_lifecycle + pa_runtime_status"] --> Proj["agent-status.ts\n统一状态投影与判定"]
    Proj --> API["/contacts /agents /settings\n/work /work/activity /messages\n统一输出 status/node.state + health +\nlifecycle_disabled + lifecycle_stopping +\nruntime_unavailable"]
    Proj --> WS["/im/ws/user\nstatus_changed + lifecycle.changed\n(含 heartbeat/pa.runtime 广播与全量重连对齐)"]
  end

  subgraph Contract["@nano/product-contracts + src/IM/shared"]
    Enum["AgentDisplayStatus\ndeleted > disabled > stopping >\noffline > degraded > online"]
    Fn["resolveAgentDisplayStatus()\nresolveAgentAvatarDot()\nresolveDeviceConnectivity()"]
    Vec["agent-status-vectors.json\n跨端黄金测试向量"]
    Gen["generate-client-contracts.ts\n-> Swift / Rust / NativeHTTPValidation.js"]
  end

  subgraph Web["Web / Desktop Frontend"]
    Cache["全局 user stream 同步 (useMembershipCache)\n+ 设置页草稿保护消费者 (agent-status-ws-consumer)"]
    WebMod["agent-presence.ts\n唯一渲染映射层 (无 'running' 头像点)"]
    WebUI["Sidebar / Header / IdentityCard /\nModals / GroupSettings / Agents /\nDetail / Profile / Work / Tasks"]
    Cache --> WebMod --> WebUI
  end

  subgraph iOS["iOS Native (NanoIM)"]
    SwiftSync["Contact.applyingStatusEvent()\n统一更新 ChatStore / Directory / Card / Views"]
    SwiftMod["AgentDisplayStatusContract +\nresolveAgentDisplayStatus()\n(删除 AvatarView(online: Bool))"]
    iOSUI["ChatList / NewChat / ChatInfo /\nConversation / Agents / Profile /\nConfig / Work / Activity / Tasks / PA"]
    SwiftSync --> SwiftMod --> iOSUI
  end

  API --> Cache
  WS --> Cache
  API --> SwiftSync
  WS --> SwiftSync
  Enum --> WebMod
  Fn --> WebMod
  Gen --> SwiftMod
  Vec -.验证一致性.-> Fn
  Vec -.验证一致性.-> SwiftMod
```

## 关键决策

### 1. 用单一 6 档互斥枚举 `AgentDisplayStatus` 取代所有零散状态判断，并严格隔离「设备连通性」
- **结论**：在 `@nano/product-contracts/agent-health` 定义 `AGENT_DISPLAY_STATUSES = ['deleted', 'disabled', 'stopping', 'offline', 'degraded', 'online']` 与唯一纯函数 `resolveAgentDisplayStatus(input)`；设备连通性单独走 `resolveDeviceConnectivity(nodeStatus)`（`'online' | 'degraded' | 'offline' | 'unknown'`），二者禁止混用。
- **理由**：历史上节点状态、生命周期停用、运行健康、删除与 PA 运行可用性彼此分散，每新增一个页面就漏判一两个维度。收口为单一互斥枚举后，所有协作 UI 只需消费 `AgentDisplayStatus`，杜绝“停用亮绿点”或“异常漏显绿点”。
- **拒绝备选**：仅在各页面补 `if (!disabled)`（`feat-982` 已证明会继续漂移）；或把 `disabled` 覆写进 `nodes.status`（会破坏管理者在停用状态下仍需查看宿主机是否在线以执行启用/删除的契约）。
- **风险**：旧调用方继续调用 2 参 `resolveAgentPresenceStatus(nodeStatus, health)` 可能绕过新模型。缓解：将旧函数标记 `@deprecated` 仅保留给 `pa.agent.management` 兼容路径；Web 与 iOS 全部迁移至 `resolveAgentDisplayStatus`，并将 `AgentDisplayStatusContract` 注册入 `tests/contract/test_client_contract_parity.py`（强制 Swift/Rust 穷尽 `switch`/`match`，禁止 `default:`/`_ =>`）且补充静态防回归测试禁止 UI 源码绕回旧函数或裸 `status === 'online'` 画绿点。

### 2. 服务端在源头统一全量状态投影、补齐实时广播与断网重连全量对齐
- **结论**：新增 `apps/im-server/src/agent-status.ts` 集中提供状态 SQL 投影与字段组装，全面覆盖 **6 组服务端出口**：
  1. `GET /im/v1/contacts`、`/contacts/:id`、`/people/:id`：统一检查 `n.revoked_at IS NOT NULL => 'offline'`，保留 `'degraded'` 节点态（放开 `im-contacts.ts` `contactBase.status` 为 `z.enum(['online','offline','degraded'])`），补齐 `lifecycle_stopping` 与 PA `runtime_unavailable`（`pb.status='active' AND COALESCE(prs.available, 1)=0`）。
  2. `GET /im/v1/agents`：补齐 `lifecycle_disabled`、`lifecycle_stopping` 与 `runtime_unavailable`（保留已有 `node_status`、`health`）。
  3. `GET /im/v1/agents/:agent_id/settings`：在 `config` 中补齐 `health`、`lifecycle_disabled`、`lifecycle_stopping`、`runtime_unavailable`，且 `node.state` 在 live WS 已连上时优先保留 DB `nodes.status === 'degraded'`（不再把异常节点强行报告为 `'online'`）。
  4. `GET /im/v1/agents/:agent_id/work` 与 `/work/activity`：统一附带 `lifecycle_disabled`、`lifecycle_stopping` 与按查看者脱敏的 `health`，确保工作与近况页永不把停用/异常助手显示为空闲。
  5. `apps/im-server/src/message-records.ts`：计算 `agent_handling` 时检查目标 Agent 是否处于 `desired = 'disabled'`，若是则不输出 `'waiting' | 'accepted' | 'thinking'`；同时 Web `directAgentStatus` 与 iOS `ConversationView.handlingLabel` 对 `disabled | stopping` 也做双保险抑制，杜绝发消息后闪现「等待对方接收…」。
  6. **实时广播与断网重连闭合**：
     - `personal-agent.ts` 写入 `pa_runtime_status` 发生 `available` 变更时，广播带 `runtime_unavailable` 的 `agent.status_changed`；
     - `gateway.ts` 处理 `node.heartbeat` 使 `nodes.status` 发生变化（如 `online <-> degraded`）时，调用 `publishNodeStatus` 广播 `node.status_changed` 与 `agent.status_changed`；
     - `im-user-events.ts` 的 `agent.status_changed` 载荷增加可选 `status: 'online' | 'offline' | 'degraded'` 与 `runtime_unavailable?: boolean`；
     - `agent-lifecycle.ts` 在生命周期状态提交与确认变更时调用 `markContactsChanged(db)`（驱动 `contacts_revision` 推进）；同时 `agent-directory.ts` `replay` 查询扩大为**当前用户所有可见非过期 Agent**（并 JOIN `agent_lifecycle` 与 `pa_runtime_status`），重连 `resume` 时回放每条可见 Agent 的当前 `agent.status_changed`（含 `runtime_unavailable`）以及当前 `agent.lifecycle.changed`（含 `enabled` 与 `disabled`，彻底闭合断网期间 `disabled -> enabled` 恢复同步）。
- **理由**：所有服务端视图出自同一投影源，客户端无需为补缺字段拼 N+1 接口，断网重连也不再出现同事健康 Agent 或 `disabled -> enabled` 永久脏状态。

### 3. 头像圆点与工作活跃度彻底解耦，移除 `AvatarStatus` 中的 `'running'` 与 iOS `AvatarView(online: Bool)`
- **结论**：
  - `resolveAgentAvatarDot(status)` 固定映射：`online -> 'online'`（绿）、`degraded -> 'degraded'`（橙黄）、`offline -> 'offline'`（灰）、`disabled | stopping | deleted -> null`（无点）。
  - Web 删除 `AvatarStatus` 中的 `'running'`；任务详情负责人运行中仅通过独立「运行中」标签表达，头像圆点回归 `AgentDisplayStatus`（需在 `TaskAssigneePill` 接入对应 Agent 联系人/统一状态，而非把 `task.execution.state === 'idle'` 误当成 `'online'`）。
  - iOS 删除 `AvatarView(id:size:online: Bool)` 旁路构造器（仅 `AgentActivityView.swift:89` 一处调用，直接迁移），所有 Agent 头像强制传 `presence: AgentPresenceDot?`（离线点统一为 `NanoTheme.muted`）。
- **理由**：从类型系统层面杜绝裸布尔 `online` 旁路与运行态/故障态橙色撞色。

### 4. 客户端收口实时事件同步与缓存边界，精确对齐生产 React Query Keys 与 iOS 视图监听
- **结论**：
  - **Web 两层清晰分工（消除第 3 套重复监听器）**：
    1. **全局目录/聊天/工作缓存同步（`useMembershipCache`）**：唯一处理所有 `agent.status_changed`（接受 `'online' | 'offline' | 'degraded'`，同步 `status`、`health`、`runtime_unavailable`）与 `agent.lifecycle.changed`（同步 `lifecycle_disabled`、`lifecycle_stopping`、`desired`/`observed`），精准更新以下全部真实生产 Query Keys：
       - 前缀 `['contacts', self]`（自动覆盖 `['contacts', self]`、`['contacts', self, 'agents']`、`['contacts', self, 'search', ...]`）；
       - `['public-agents', self]`；
       - `['person-profile', self]`（前缀匹配各 `userId` 下的 `agents[]`）；
       - `['personal-agent', self]`（当 `runtime_unavailable` 或节点在线态变化时同步刷新/更新 `binding.status`）；
       - `['settings', 'agents']`、`['chat', 'agents']`、前缀 `['owned-agent-summaries']`；
       - `['agent-lifecycle', self, agentId]`；
       - `['chat-work-activity', agentId]`（同步更新 `lifecycle_disabled`、`lifecycle_stopping`、`health` 与节点在线态）。
       移除 `agent-lifecycle.tsx` 仅在列表页生效的局部 `updateDirectoryBadge`，并移除 `chat-workspace-page.tsx:1621-1665` 重复的联系人/状态写缓存逻辑（只保留会话流特有处理）。
    2. **设置详情页草稿保护消费者（`agent-status-ws-consumer.ts`）**：保留为设置详情页专用消费者，放开接受 `'degraded'` 节点态及 `agent.lifecycle.changed` / `runtime_unavailable`，更新 `['settings', 'agents', agentId, 'detail-state']` 与 `['settings', 'agents', agentId, 'saved']`，**严格保持“仅 `health` / `lifecycle` / `runtime_unavailable` 变化时绝不重置正在编辑的表单草稿”的不变量**。
  - **iOS 唯一事件合并与全视图监听**：
    - 在 `CommonModels.swift` 抽出单一 `Contact.applyingStatusEvent(_ payload: [String: JSONValue]) -> Contact`（接受 `'online' | 'offline' | 'degraded'`，同步更新 `status`、`health`、`lifecycle_disabled`、`lifecycle_stopping`、`runtime_unavailable`）。
    - `ChatStore.applyAgentStatusEvent`、`ContactDirectoryPages.applyStatus` 与 `ChatContactCard` 统一调用该方法；若 `ChatStore.agentContacts[agentID]` 缺失，则在下次目录增量/加载前保底触发刷新。
    - `ChatContactCard`、`ChatInfoView`、`AgentProfileView`、`AgentConfigView`、`AgentLifecycleSyncModifier` 与 `AgentLifecycleChatNotice` 统一订阅 `.crewdenContactStatus`，实现无 3 秒轮询延迟的即时同步。

### 5. Web 与 iOS 全生产入口闭环（含 `R1-C3` 与 `R1-W3` 补齐点）
- **双端 `AgentLifecycleChatNotice` 区分 `stopping` 与 `disabled`**：
  - `confirmedDisabled`（`disabled`）→ `已停用 · 新消息会保留，但该 Agent 不会处理。`
  - `desired === 'disabled' && !confirmedDisabled`（`stopping`）→ `正在停用 · 新消息会保留，但该 Agent 暂不处理。`
- **管理页与详情页分主语展示**：
  - Web `AgentDetailPage` / `AgentProfilePage` 头部与 iOS `AgentProfileView.header` / `AgentConfigView.heroCard`：身份区展示 `AgentDisplayStatus`（停用无绿点 + 中性灰「已停用」、异常橙黄「异常」、离线灰「离线」、在线绿「在线」）；设备区以设备为主语独立展示 `MacBook · 设备在线 / 设备异常 / 设备离线`（非绿底 Agent 胶囊），且 Web 管理者详情页与公共主页在离线时保持一致展示。
- **补齐全部遗漏的 iOS 生产入口**：
  - `TaskGraphView.swift` + `TaskPresentation.swift`：`TaskActorLabel` 接入 `ChatStore`（或传入 `presence: AgentPresenceDot?` 与 `displayStatus: AgentDisplayStatusContract?`），任务详情负责人与 Web 一致呈现停用无点/灰标、异常橙黄点、离线灰点、在线绿点（运行中独立文字展示）；
  - `ChatInfoView.swift`：`portrait(_:size:)` 传入基于 `ChatStore.agentDisplayStatus(for:)` 的 `presence`，`memberRole` 副标题按 6 档统一状态呈现（`在线 / 异常 / 离线 / 正在停用 / 已停用` + 归属），并订阅 `.crewdenContactStatus`；
  - `AgentWorkView.swift`：`AgentWorkPresentation.headerStatus` 优先检查 `AgentDisplayStatus`（`disabled -> 已停用`、`stopping -> 正在停用`、`offline -> 离线`、`degraded -> 运行异常`），再回落到 `main_execution`；
  - `AgentsView.swift` `personalEntry`：从 `ChatStore` / 联系人列表读取 PA `Contact`（并结合 `personal?.binding?.status == "unavailable"`），按统一状态展示头像点或「已停用」标，不再对 `unavailable` 直接隐藏或漏状态；
  - `AgentActivityView.swift` & `AgentOverview.swift`：`AgentActivityPage` 解码 `lifecycle_disabled`、`lifecycle_stopping` 与 `health`，使用统一 `resolveAgentDisplayStatus` 决定头像点与标题（避免加载期 `page == nil` 闪烁离线点，停用/停用中/异常不展示「现在有空，可以聊聊」）；
  - `PersonalAgentManagementView.swift`：离线/不可用提示条改用中性/警告横幅样式（新增或选用非绿色样式），不再渲染绿色对勾 `CrewdenFeedbackBanner(notice:)`；
  - `AgentLifecycleView.swift`：已确认停用胶囊统一为 `.neutral`，仅离线等待与 `stop_unconfirmed` 警告使用 `.warm`。
- **补齐全部 Web 细节偏差**：
  - `MessagePane` 顶栏在移动端也保留紧凑状态点（不再因 `!isMobile` 丢失），已删除 Agent 单聊顶栏无离线灰点；
  - `WorkPulse`（`agent-overview.css`）图标色随 `AgentDisplayStatus` 切换（停用/停用中/离线中性灰、异常橙黄、仅在线正常可用绿色）；
  - `AgentWorkPanel`（`agent-work.css`）离线胶囊统一中性灰；
  - `MentionPicker` 对停用/离线 Agent 候选展示轻量中性状态提示，避免误 `@`；
  - `GroupSettings`、`NewGroupModal`、`NewChatModal`、`ConversationSidebar`、`PersonalAgentEntry`、`IdentityCardPopover`、`AgentRow`、`AgentSummaryPanels` 全部单一消费 `agent-presence.ts`。

## 接口与数据流

### 状态解析优先级与投影表

```mermaid
stateDiagram-v2
  [*] --> deleted: is_deleted == true
  [*] --> disabled: lifecycle_disabled == true
  [*] --> stopping: lifecycle_stopping == true
  [*] --> offline: node_status != online OR runtime_unavailable == true
  [*] --> degraded: health.state == degraded
  [*] --> online: else (enabled + online + healthy)
```

| `AgentDisplayStatus` | 头像圆点 | 列表/标题紧凑标 | 显式状态文案/胶囊 | 聊天提示条 | 工作/近况首行 |
|---|---|---|---|---|---|
| `deleted` | 无 | 无（列表中隐藏） | `已删除`（灰） | `Agent 已删除` | 不可用 |
| `disabled` | 无 | `已停用`（中性灰） | `已停用`（中性灰） | `已停用 · 新消息会保留，但该 Agent 不会处理。` | `已停用`（灰图标） |
| `stopping` | 无 | 无（仅操作区显示进度） | `正在停用`（中性灰） | `正在停用 · 新消息会保留，但该 Agent 暂不处理。` | `正在停用`（灰图标） |
| `offline` | 灰点 | 无 | `离线`（中性灰） | 无（发消息后提示离线等待） | `设备离线`（灰图标） |
| `degraded` | 橙黄点 | 无 | `异常`（橙黄） | 无（失败消息处展示系统消息） | `运行异常`（橙黄） |
| `online` | 绿点 | 无 | `在线`（绿） | 无 | 正常展示 `main_execution` |

### 契约与 Wire 变更
1. `@nano/product-contracts/src/agent-health.ts`：
   - 导出 `AGENT_DISPLAY_STATUSES`、`AgentDisplayStatus`、`AgentStatusInput`、`AgentAvatarDotStatus`、`DeviceConnectivityStatus`；
   - 导出 `resolveAgentDisplayStatus(input: AgentStatusInput): AgentDisplayStatus`、`resolveAgentAvatarDot(status: AgentDisplayStatus): AgentAvatarDotStatus | null`、`resolveDeviceConnectivity(nodeStatus: string | null | undefined): DeviceConnectivityStatus`。
2. `@nano/product-contracts/src/client-parity.ts` 与 `scripts/generate-client-contracts.ts`：
   - 注册 `AgentDisplayStatusContract`，同步重新生成 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`apps/desktop/src/generated_contracts.rs` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`；
   - 在 `tests/contract/test_client_contract_parity.py` 登记 `AgentDisplayStatusContract`（纳入穷尽匹配检查）与 `agent-status-vectors.json` 软链一致性检查。
3. `@nano/product-contracts/src/{im-contacts.ts,im-control-catalog.ts,im-work-http.ts,im-user-events.ts}`：
   - `im-contacts.ts`：`contactBase.status` 放宽为 `z.enum(['online', 'offline', 'degraded']).optional()`；增加 `lifecycle_stopping?: boolean`、`runtime_unavailable?: boolean`。
   - `im-control-catalog.ts`：`summary`（及继承它的 `profile`）增加可选 `lifecycle_disabled?: boolean`、`lifecycle_stopping?: boolean`、`runtime_unavailable?: boolean`。
   - `im-work-http.ts`：`view` 与 `activity` 均增加可选 `lifecycle_disabled?: boolean`、`lifecycle_stopping?: boolean`、`health?: AgentHealthSummary | null`。
   - `im-user-events.ts`：`agent.status_changed` 放宽 `status` 为 `'online' | 'offline' | 'degraded'` 并增加可选 `runtime_unavailable?: boolean`。
4. 跨端共享测试向量：
   - 新增 `src/IM/shared/agent-status-vectors.json` 及 tracked symlink `src/IM/ios/Tests/agent-status-vectors.json`（挂载进 iOS 测试 bundle），覆盖全部 6 档状态及边界组合（`disabled+online`、`disabled+degraded`、`stopping+online`、`stopping+offline`、`node degraded`、`runtime_unavailable+online`、`deleted+online`、`null node_status`），由 Vitest 与 Swift XCTest 双端消费断言。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| `Web` | `native-sync` | 共享契约解析层 + 全站聊天/选人/群设置/名片/助手列表/详情/主页/Work/任务视图 + 全局 WS 缓存同步；Vitest + TypeScript 编译 + 隔离栈真实浏览器多状态验收与短旅程录屏 |
| `Desktop (macOS)` | `shared` | 复用同一 `src/IM/frontend` WebView 状态实现；`generated_contracts.rs` 同步生成并验证编译 |
| `Desktop (Windows)` | `shared` | 复用同一 `src/IM/frontend` WebView 状态实现；`generated_contracts.rs` 同步生成，不改 Windows 宿主托盘逻辑 |
| `iOS` | `native-sync` | Swift `AgentDisplayStatusContract` + 统一解析函数 + 共享向量 XCTest + 全量 iOS 视图迁移与实时同步 + 移除 `AvatarView(online:)` 旁路；`xcodebuild` 编译、单元测试（含 `AgentStatusParityTests` 与关键旅程回归）及独立模拟器实画面核对代表性状态矩阵 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | Node 节点已准确上报 `nodes.status`、`agent_health`、`agent_lifecycle` 与 `pa.runtime.status`，本次不修改节点端协议或运行时代码 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 | 单一状态契约、IM 投影/重连回放、Web 与 iOS 全页面视觉/交互收口、跨页面实时状态联动（停用→停用中→已停用→发消息无「等待对方接收…」→重启用及异常/离线/PA不可用）与防回归约束是否全部闭环，delta-spec 是否与最终实现一致 | `change-code-review` + `frontend-experience-review` + `product-journey-review`，实施后 | 冻结 diff、跨端共享向量测试（TS + Swift）、`test_client_contract_parity.py` 与静态防回归测试、隔离栈 Web 真实浏览器实时状态流转旅程与关键页面截图（含 `people` / `settings` 关键入口回归）、以及 iOS 模拟器对代表性状态矩阵的实测画面与单元测试证据 |

**关键旅程录屏**: 录制 1 条 Web 桌面视口（`1440×900`）隔离现场短旅程视频：对在线健康 Agent 提交停用 → 观察停用中头像熄灭绿点与聊天内「正在停用」提示条、发消息不出现「等待对方接收…」 → 停用确认后聊天列表/顶栏/身份名片/Agents 列表/详情页无刷新同步为中性灰「已停用」且详情页独立显示「设备在线」 → 一键重新启用后实时恢复绿点。保存至本机证据目录并在交付回复中交接路径（不入库 PR）。

## 契约层增量 (delta-spec)

- IM (`agents-nodes`): [specs/im/agents-nodes.md](specs/im/agents-nodes.md) — 细化停用/停用中与设备在线的分离表达规则，补充目录摘要的停用中状态、PA 不可用信号与重连同步保证，完整保留既有启停刹车与权限条款。
- IM (`web-chat-ux`): [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md) — 将 Web/Desktop 聊天、统一身份名片、选人、群设置、助手详情/工作与任务负责人的状态点升级为统一优先级可用性语义，完整保留失败重试与名片既有条款。
- IM (`ios-client`): [specs/im/ios-client.md](specs/im/ios-client.md) — 对齐原生客户端所有列表、选择器、概览、配置、工作、近况、任务、聊天与个人助手管理页的统一状态优先级、设备主语独立展示与实时同步，完整保留管理者操作与中断防重复条款。

## 风险与回退

- **风险 1（旧测试断言假设停用或异常仍显示旧文案/绿点）**：`feat-978`、`feat-982` 及历史单测中可能存在断言停用 Agent 仍显示绿点或旧副标题的用例。缓解：逐条核对受影响测试，仅更新与新契约明确冲突的断言，保留无关回归断言。
- **风险 2（iOS 删除 `AvatarView(online:)` 或收紧枚举穷尽匹配引发编译报错）**：通过全面搜索调用点、运行 `scripts/generate-client-contracts.ts` 与 `xcodebuild` 单元测试兜底。
- **风险 3（设置页 WS 监听合流时误触发编辑草稿重置）**：保留 `agent-status-ws-consumer.ts` 的草稿保护测试并新增 `lifecycle` / `runtime_unavailable` 变更不重置草稿的单测。
- **回退方案**：本次为纯代码与契约增量变更，无数据库 schema 变更或数据迁移；若需回退，按 commit 整体回退即可，无历史数据副作用。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| IM Server + Web Frontend（隔离测试栈） | `./scripts/e2e-down.sh`（在 unit worktree 内执行） | `./scripts/e2e-up.sh`（在 unit worktree 内执行） | `curl -fsS http://127.0.0.1:<im_port>/health` |

**Review 驱动方式**:
1. **契约与后端**：在 unit worktree 执行 `pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/im-server test`、`pytest tests/contract/test_client_contract_parity.py`、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --base origin/develop`。
2. **Web / Desktop（含 `people` / `settings` 关键入口与实时旅程）**：执行 `pnpm --filter @nano/im-frontend typecheck`、`pnpm --filter @nano/im-frontend test` 与静态防回归测试；使用 `./scripts/e2e-up.sh` 起隔离栈，通过真实浏览器核对停用+在线、停用中+在线、异常+在线、离线/PA 不可用、发消息无「等待对方接收…」与断网重连同步，并核对短旅程录屏。
3. **iOS 原生（含共享向量与实画面）**：执行 `./src/IM/ios/scripts/build.sh` 与单元测试（覆盖 `agent-status-vectors.json`、事件合并与受影响视图逻辑，并核对 `people`/`settings` 既有旅程回归）；在独立模拟器启动连接隔离 IM 栈，实测核对聊天列表、选人/群成员、Agents 列表、助手主页、配置页、近况页与任务负责人的状态展示与实时联动（若本机无可用模拟器环境则明确记录阻断而非跳过）。

**验收前置**: 无外部第三方账号或收费模型依赖；iOS 实画面核对依赖本机 Xcode 模拟器运行时（实施阶段预先确认可用性）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-contracts-and-server` | 统一状态契约、跨端测试向量、代码生成与 IM 服务端全出口投影/实时同步 | 无 | A | `packages/product-contracts`、`src/IM/shared/agent-status-vectors.json`、`scripts/generate-client-contracts.ts`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`apps/desktop/src/generated_contracts.rs`、`tests/contract/test_client_contract_parity.py`、`apps/im-server/src` | `[reviewer]` 核实统一 6 档状态解析优先级、全部 6 组服务端出口（`/contacts`、`/agents`、`/settings`、`/work`、`/work/activity`、`message-records`）与实时广播/重连回放逻辑无遗漏；`[worker]` `product-contracts` 测试（含 `agent-status-vectors.json`）、`im-server` 测试、`test_client_contract_parity.py` 及生成产物一致性全绿 |
| `M2-web-status-unification` | Web / Desktop 全页面状态收口、全局实时缓存同步与防回归守卫 | `M1-contracts-and-server` | B | `src/IM/frontend/src`、`tests/contract`（静态防回归守卫） | `[reviewer]` 真实浏览器核实 Web 聊天列表/顶栏/名片/选人/群设置/Agents 列表/详情/主页/Work/任务在停用、停用中、异常、离线、运行中、已删除及实时切换下完全符合 spec，无同屏矛盾或误导用色；`[worker]` 前端 `typecheck`、全量受影响 Vitest（含共享向量与草稿不重置回归）、静态防回归测试全绿，保存隔离栈截图与短旅程录屏 |
| `M3-ios-status-unification` | iOS 原生单一状态模型、实时同步与全页面对齐 | `M1-contracts-and-server` | B | `src/IM/ios/NanoIM`、`src/IM/ios/Tests`（含 `agent-status-vectors.json` symlink） | `[reviewer]` 核实 iOS 聊天列表/选人/群设置/名片/对话/Agents 列表/主页/配置/Work/近况/任务/PA 管理在全部状态与实时同步下与 Web 对齐，且无 `AvatarView(online:)` 旁路；`[worker]` Swift 编译、`xcodebuild` 单元测试（含共享向量 `AgentStatusParityTests` 与事件合并测试）及独立模拟器实画面核对通过 |
