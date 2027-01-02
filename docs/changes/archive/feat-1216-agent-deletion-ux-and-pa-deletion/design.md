# feat-1216: 重构 Agent 删除交互体验并支持运行中直删与个人助手删除 — 技术方案

> 对齐: spec.md v1

## Changelog

<!-- design 阶段保持空；仅 orchestrator 接手后、worker 实施中发现 design 需改时才追加。 -->

## 现状分析

### 涉及范围

- **共享契约（`packages/product-contracts`）**：
  - `src/agent-deletion.ts`、`src/im-settings-http.ts`：定义 `agentDeletionStates`、`AgentDeletionView`、`settingsHttp.deletion / deleteAgent / retryDeletion`。
  - `src/im-chat-frames.ts`：定义节点注册 `capabilities`（当前包含 `agent_lifecycle_v1`、`agent_deletion_v1`，尚无 PA 删除能力位）。
- **IM 服务端（`apps/im-server`）**：
  - `src/agent-deletion.ts`：删除资格判定 `eligibility()`、删除提交/重试路由、终态清理 `purgeCenterExecution()` 与 `reportAgentDeletion()`。
  - `src/agent-lifecycle.ts`：`AgentLifecycles.change()`（停用屏障、中断在途消息与审批、冻结任务）与 `report()`（接收节点停用确认/失败回报）。
  - `src/gateway.ts`、`src/gateway-registration.ts`：节点能力位记录、重连与心跳补发 `agent_lifecycles` 与 `resumableAgentDeletions`。
  - `src/personal-agent.ts`、`src/schema.sql`：PA 绑定表 `personal_agent_bindings`（`owner_id UNIQUE`、`agent_id UNIQUE`、`conversation_id UNIQUE`）及附属表（注意 `pa_reply_drafts` 无 `binding_id` 列，仅以 `message_id` 关联 `messages`；`pa_policies`、`pa_agent_creations`、`pa_contact_violations` 存在非级联外键）。
  - `src/evaluation.ts`：离线评测节点注册能力声明同步。
- **节点服务（`apps/node`）**：
  - `src/agent-lifecycle-host.ts`：`NodeAgentDeletions` 的 `assertStopped` / `plan` / `purge` / `finalize` 回调（当前硬编码排除 `agent.personal` 且硬编码调用 `runtime.startOrdinary()`）。
  - `src/runtime-partitions.ts`、`src/runtime-hosts.ts`、`src/runtime-recovery.ts`：DSH PA 独立运行在 1:1 独占分区 `personal:<bindingId>:<epoch>`（目录 `join(home, 'pa', base64url(key))`），并挂载在 `supervisors`、`runningSessionsByPartition` 与 `runtime-recovery.ts` 的 `knowledgeByPartition` / `workflowsByPartition` / `readyRecovery` 中；当前卸载缺失导致删除 PA 后进程与定时消费者泄漏。
  - `src/relay-session.ts`：节点注册上报 `capabilities`。
  - `src/configuration.ts`：`deletionWorkspace()` 与 `removeAgent()`（复用既有专属工作区校验与 Windows NTFS `renameWithRetry` 回收）。
- **随包内置文档与 PA Skills（`packages/personal-assistant`）**：
  - `assets/skills/nanoassistant-docs/references/web-im-and-agents.md:74`：旧文案称“已停用的独立 Agent 永久删除仍在设置页底部受控执行”。
  - `assets/personal-skills/nano-agent-management/SKILL.md:77` 与 `assets/personal-skills/nano-agent-creation/SKILL.md:43`：旧指引提及“删除或跨机迁移请前往设置页”，需同步口径并继续严禁 PA 通过工具代删。
- **Web / Desktop 共享前端（`src/IM/frontend`）**：
  - `src/features/settings/agents/agent-deletion.tsx`：删除查询、状态横幅与确认弹窗（当前入口为无文字 `32×32` 透明垃圾桶按钮且 `!view.eligible` 时直接返回 `null`）。
  - `src/features/settings/agents/agent-lifecycle.tsx`：页头右侧操作按钮与 `AgentLifecycleChatNotice`（当前普通 Agent 显示「停用」、Global/PA 显示「管理 ▾」，均不含删除入口；`deleted` 提示无只读副文案）。
  - `src/features/settings/agents/agent-detail-page.tsx`、`agent-profile-page.tsx`、`agent-detail-navigation.tsx`、`agent-settings.css`、`agent-details.css`：详情页导航、设置页锚点与底部卡片；注意 `agent-profile-page.tsx:93-97` 在 `deletionState && deletionState !== "deleted"` 时会直接卸载整个 `AgentDetailPage`，需收敛为仅 `!agent` 时兜底。
  - `src/features/settings/agents/personal-agent-entry.tsx`、`agent-directory.tsx`、`agents-list-page.tsx`、`agents-rail-desktop.tsx`：核实 `personal-agent-entry.tsx:67-93` 在 `binding === null && !creation` 时目前返回空片段，**助手列表尚无恢复「创建个人助手」入口**，需本次显式补齐。
  - `src/features/chat/use-membership-cache.ts`、`src/features/chat/use-chat-list.ts`、`src/features/chat/chat-list-cache.ts`：`use-membership-cache.ts:108-111` 收到带 `contact_delta` 的 `contacts.changed` 时直接早退，不会刷新 `["personal-agent"]` 与 `["chat", "conversations"]`；`chat-list-cache.ts` 需新增 `clearPersonalAgentCache` 清理本地 PA 离线快照。
- **原生 iOS 客户端（`src/IM/ios`）**：
  - `NanoIM/Client/GeneratedContracts.swift`、`Resources/NativeHTTPValidation.js`（随共享契约重新生成）。
  - `NanoIM/Features/Agents/AgentLifecycleView.swift`、`AgentConfigView.swift`、`AgentsView.swift`、`PersonalAgentManagementView.swift`、`AgentActivityView.swift`、`Features/Chat/ChatWorkNavigation.swift`：核实 `AgentsView.swift:62-84` 在 `binding == nil && creation == nil` 时无「创建个人助手」入口；`AgentsView.swift:442` 写死 `onDeleted: isPersonal ? nil : ...`，`PersonalAgentManagementView.swift:236`（PA 卡片主入口）及 `AgentActivityView` / `ChatWorkNavigation` 均未传 `onDeleted`。
  - `NanoIM/Features/Chat/ChatListView.swift`、`ChatEventProcessor.swift`：需订阅 `.crewdenContactsInvalidated` 及时重新拉取 `/im/v1/personal-agent` 与会话列表。

### 既有约束

- 遵守 `AGENTS.md` 架构红线：`apps/node` 仅通过 `@nano/dsh-integration/client` 驱动 DSH 运行时；不扩大运行时 fork/patch 或 private import；PA / Channels / IM 不 import DSH；节点与 DSH 保持 stdio 通信。
- 维持 Windows NTFS 文件句柄安全前提（`bugfix-1214`）：Node 端在真正删除 `agentHome`、PA 分区目录或可选专属工作区前，目标 Agent 必须已在节点侧确认停止且释放全部运行句柄（对 DSH PA 须先完整 `shutdown()` 其独立分区子进程）。
- 维持权限与隔离红线：非所有者与 `agent:*` 账号（含 PA 自身通过 `agent_management`）严禁查看或发起删除；删除目标 Agent 不得影响同节点上其他正在运行的 Agent，也不触碰外部 CLI 本机全局账号配置。
- 维持 IM 历史可读性：删除 Agent（含 PA）保留所有既有 IM 消息、附件、发送者身份与 `pa_delegated_messages` 历史代发归属；不破坏已有共享任务记录。
- 维持五端对齐与生成产物纪律：修改共享契约后须运行 `pnpm inventory:contracts` 更新生成文件；不提交 `src/IM/frontend/dist/`。

### 可复用能力

- **复用 `AgentLifecycles.change()` 的停用屏障逻辑**：提取内部事务级停用辅助方法供 `agent-deletion.ts` 在单一事务内复用（中断在途消息、取消待批权限、停止重试、冻结任务、推送 `agent.lifecycle.changed` 与下发 `agent.lifecycle.apply`），避免双份停用逻辑漂移。
- **复用 `NodeAgentDeletions` + `AgentDeletionLedger` 持久化状态机**：继续由 `AgentDeletionLedger` 保存 `intent / plan / runtimePurged / complete` 检查点保障崩溃与断网幂等。
- **复用 `configuration.deletionWorkspace()` 与 `removeAgent()`**：专属工作区 witness 校验与 Windows `renameWithRetry` 回收已对普通与 PA Agent 通用，PA 专属分区目录回收复用同一 `renameWithRetry` 策略。
- **复用现有 PA 创建对话框与向导**：Web/Desktop 助手列表空态「创建个人助手」直接复用既有 `PersonalAgentDialog`；iOS `AgentsView` 空态「创建个人助手」直接导航至既有 `PersonalAssistantSetup`；聊天列表侧栏沿用既有 `binding === null` 恢复逻辑。

### 相关历史

- `feat-738-agent-permanent-deletion`：建立了基础的「已停用独立 Agent 永久删除」协议与 Node `AgentDeletionLedger`，当时显式将 PA 列为非目标并要求用户先手动停用。
- `feat-657-agent-disable-switch`：将停用操作集中到页头导航最右侧，导致停用与设置页底部无文字垃圾桶彻底分离。
- `bugfix-1214-windows-agent-delete-read-boundary-and-startup-race`：修复了 Windows 下删除 Agent 时 DSH 句柄未释放导致 `EPERM` 的缺陷；本方案坚持“节点侧停稳且子进程句柄释放后再删目录”以完整继承该修复。

## 架构总览

改动沿现有分层最小增量扩展：由 IM 服务端统一编排「停用 → 删除」两阶段推进；节点端针对 PA 采用“1:1 独占分区整区停机卸载回收”而不碰 `packages/dsh-integration` 的 `ordinary` 删除路径；Web/Desktop 与 iOS 客户端统一入口可见性、补齐助手列表「创建个人助手」入口与 PA 删除后的缓存/退栈收敛。

```mermaid
flowchart LR
  subgraph Clients["客户端（Web / Desktop / iOS）"]
    UI["统一删除入口：页头管理菜单 + 设置底部「删除助手」卡片"]
    Modal["自适应确认弹窗（运行中先停后删 / PA 提示私聊转只读可重建）"]
    Recreate["助手列表与聊天列表：PA 删除后恢复「创建个人助手」"]
    UI --> Modal
  end

  subgraph IM["IM Server（状态机编排）"]
    DelAPI["GET/POST /agents/:id/deletion & /retry"]
    Life["AgentLifecycles（停用屏障 & report 推进）"]
    Purge["purgeCenterExecution（PA 解绑 / 取消置顶 / 保留代发归属）"]
    DelAPI -->|"运行中: 同事务停用 + state=stopping"| Life
    Life -->|"节点回报 disabled"| DelAPI
    DelAPI -->|"state=waiting_node"| Purge
  end

  subgraph Node["Node Gateway（确定性清理）"]
    NodeLife["NodeAgentLifecycle（停稳确认）"]
    NodeDel["NodeAgentDeletions（ordinary 调 DSH / PA 整区 shutdown 卸载 / CLI 清理）"]
    Recov["RuntimeRecovery.disposePartition（注销定时消费者）"]
    NodeLife -->|"agent.lifecycle.report(disabled)"| Life
    NodeDel --> Recov
    NodeDel -->|"agent.deletion.report(deleted)"| Purge
  end

  Modal -->|"1 次提交"| DelAPI
  Life -->|"agent.lifecycle.apply"| NodeLife
  DelAPI -->|"agent.deletion.apply"| NodeDel
  Purge -->|"contacts.changed"| Recreate
```

- **Before**：前端仅在“已确认停用 + 非 PA + 在线 + 配置页底部”渲染一个无文字透明垃圾桶，且删除进行中会卸载详情页；后端拒绝未停用与 PA 删除；Node 端拒绝 PA 删除且硬编码只对 `ordinary` 调 DSH 清理；Web/iOS 助手列表在无 PA 时不展示创建入口，iOS 全部 PA 设置入口均未传 `onDeleted`。
- **After**：所有本人拥有的 Agent（普通 / Global / PA）在任何运行状态和离线状态下均展示清晰带文字的「删除助手」入口；运行中一次确认由 IM 服务端原子编排「先停后删」，页内连续展示阶段进度；Node 端通过 1:1 独占 PA 分区整区 `shutdown()` 与目录回收安全清理 DSH/CLI/混合历史 PA 并注销所有 per-partition 消费者；PA 删除后解除绑定、取消原私聊置顶并保留为只读历史，Web/Desktop/iOS 聊天列表与助手列表同步恢复「创建个人助手」入口。

## 关键决策

### 1. **由 IM 服务端在单一事务内编排「停用 → 永久删除」，客户端只提交一次确认**
- **理由**：由服务端将 `agent_deletions.state` 扩展为 `'stopping' | 'waiting_node' | 'deleting' | 'failed' | 'deleted'`：对运行中或正在停用的 Agent，提交删除在同一 SQLite 事务内复用 `AgentLifecycles` 停用屏障并写入 `state = 'stopping'`；节点回报 `observed = 'disabled'` 时服务端自动推进为 `waiting_node` 并下发 `agent.deletion.apply`。既彻底避免刷新/断网导致的半成品态，又完整守住 Node 端“先停稳再删目录”的 Windows NTFS 安全底线。
- **拒绝备选**：① 前端串联 `PUT /lifecycle` + 轮询 + `POST /deletion`（关页或断网即断链）；② 放宽 Node `assertStopped` 允许运行中直接删目录（会触发 Windows `EPERM` 句柄冲突）。
- **风险**：停止阶段失败（`stop_unconfirmed`）须同步将 `agent_deletions` 标为 `failed`，并通过 `/deletion/retry` 按 `agent_lifecycle` 实际停稳状态准确决定重发 `agent.lifecycle.apply`（同时重置 `agent_lifecycle.observed = 'stopping'`）还是重发 `agent.deletion.apply`。

### 2. **Node 端删除 PA 采用「1:1 独占分区整区停机卸载 + 回收目录」方案，无需修改 `packages/dsh-integration`**
- **理由**：经源码核实，`apps/node/src/runtime-hosts.ts:528` 与 `packages/dsh-integration/src/index.ts:212,838,2085,2195` 将 DSH 内置 `SessionDeletion` 严格限定在共享 `ordinary` 分区；而每个 PA 的 DSH 分区键为 `personal:<bindingId>:<epoch>`（数据目录 `join(home, 'pa', base64url(key))`），严格 1:1 专属于该唯一 PA，与同节点其他 Agent 物理隔离。因此在 Node 端确认 PA 停稳（`agent.disable`）后：
  - `plan` 不调用 `runtime.startOrdinary()`，直接从 `store.bindings()`、`inbox.deletionSessionIds(agentId)` 与 `HostEventLedger.deletionSessionIds(agentHome, agentId)` 收集该 PA 独占会话 ID（校验无 `foreign` 冲突），并确定性推导出 `personalPartitionKey = "personal:${agent.personal.bindingId}:${agent.personal.epoch}"`（即使该 PA 已热切为外部 CLI 且重启过节点、内存中已无该分区实例，也能精确命中磁盘上可能遗留的历史 `pa/<base64url>` 目录）；
  - `purge` 显式调用新增的 `recovery.disposePartition(personalPartitionKey)`（停止并移除 `knowledgeByPartition`、`workflowsByPartition`、`readyRecovery`）与 `runningSessionsByPartition.delete(personalPartitionKey)`，若该分区在内存中存在则 `await partition.runtime.shutdown()` 等待子进程完全退出释放全部 Windows/POSIX 句柄，并从 `supervisors`、`runtime.partitions` 移除该分区；同时调用 `cliMainRuntime?.request('agent.deletion.purge', { ...identity, knownSessionIds: plan.cli, detachHome: true })` 与宿主机资源清理（`hostScheduler / handoffStore / hostCredentialVault / hostDynamicMcp`）；
  - `finalize` 在完成 `agent.deletion.work` 墓碑与 `inbox / managed / managedEventSources / eventInbox / external / heartbeat / operations / store / configuration.removeAgent` 后，使用同一 `renameWithRetry` + 异步 `rm` 策略回收 `join(home, 'pa', base64url(personalPartitionKey))` 目录并调用 `runtime.removeAgent(agentId)` 与 `reclaimDormantOrdinary()`。
- **优势与拒绝备选**：相比放开 `packages/dsh-integration` 对 `personal` 分区的 `agentDeletion`，本方案不碰 DSH 共享宿主私有约束、在零 LLM API 的 CLI-only 节点上删除 CLI PA 时**绝不拉起多余 DSH 进程**、对 `DSH ↔ CLI` 混合历史 PA 同样彻底清理历史分区目录、且子进程 `shutdown()` 后 Windows NTFS 句柄释放 100% 确定。
- **能力协商**：节点注册 `capabilities` 新增 `pa_deletion_v1: true`；普通/Global Agent 校验 `agent_deletion_v1`，PA 额外校验 `pa_deletion_v1`。旧节点下 PA 返回 `eligible: false, reason: 'node_upgrade_required'`，且重连与心跳补发（`resumableAgentDeletions`）同样按 `pa_deletion_v1` 过滤。

### 3. **双入口可见 + 统一中性文案「删除助手」+ 助手列表补齐「创建个人助手」入口**
- **理由**：
  - **Web / Desktop 页头导航右侧**：所有本人拥有的 Agent（普通 / Global / PA）运行中统一收纳为 **「管理 ▾」**（含重启[支持时] / 停用助手 / 分割线 / 红色「删除助手」）；已停用态保留品牌色一键 **「启用」** 并紧邻提供带文字 **「删除助手」**；任意管理子页直达，不因未停用隐藏。
  - **Web / Desktop 设置页底部**：在「设备与路径」卡片下方放置常规柔和边框（`#ede9f5`）、深色标题的 **「删除助手」** 卡片（左侧配置锚点同步增加中性项 **「删除助手」**，不用「危险操作」翻译腔），按钮全域统一为 **「删除助手」**（不为 PA 单独改按钮名）。
  - **不可用态保持可见**：节点离线或旧版本时，页头菜单与底部卡片均保持可见且禁用按钮，就地明确提示原因；配置报错或能力刷新超时不阻塞删除。
  - **保留页内连续进度**：修复 `agent-profile-page.tsx:93` 仅在 `!agent` 时接管渲染，确保点击删除后页面不跳白、留在原页头展示阶段进度与重试。
  - **补齐助手列表「创建个人助手」入口**：核实 Web `personal-agent-entry.tsx` 与 iOS `AgentsView.swift` 在 `binding === null && !creation` 时均无创建卡片；本次两端均显式补齐「尚未创建个人助手 / 创建个人助手」入口（分别复用 `PersonalAgentDialog` 与 `PersonalAssistantSetup`，读取失败时不误显为未创建），同时在 iOS 全部 PA 设置入口（`AgentsView`、`PersonalAgentManagementView`、`AgentActivityView`、`ChatWorkNavigation`）补传 `onDeleted` 并处理两层退栈与 `.crewdenContactsInvalidated` 实时刷新。

### 4. **拆分为 M1（契约 + 服务端 + Node + 随包文档/Skills）与 M2（Web/Desktop + iOS + 跨端闭环验收）**
- **理由**：M1 闭环共享契约、IM 服务端事务状态机、PA 表安全清理、Node PA 分区卸载与随包 Skills；M2 闭环 Web/Desktop 与 iOS 入口重构、助手列表创建恢复、缓存收敛与真实 Chromium 端到端旅程及录屏验收，职责边界清晰且可独立验证。

## 接口与数据流

### 1. 共享契约变更（`packages/product-contracts`）

- `packages/product-contracts/src/agent-deletion.ts`：
  - `agentDeletionStates = ['stopping', 'waiting_node', 'deleting', 'failed', 'deleted'] as const`
  - `AgentDeletionView` 扩展：
    - `requires_stop?: boolean`（目标当前尚未确认停用且 `eligible === true` 时为 `true`）
    - `operation.failure_stage?: 'stop' | 'cleanup'`（无需新增数据库列，由 `saved.state === 'failed'` 结合当前 `agent_lifecycle` 是否已确认停稳实时派生）
- `packages/product-contracts/src/im-settings-http.ts`：
  - `deletion` 响应 schema 同步加入 `requires_stop: z.boolean().optional()` 与 `failure_stage: z.enum(['stop', 'cleanup']).optional()`；
  - `deleteAgent` 请求体保持 `{ request_id, expected_revision, expected_profile_version, workspace_witness? }`，`expected_revision` 对齐当前 `agent_lifecycle.revision`。
- `packages/product-contracts/src/im-chat-frames.ts`：
  - 节点注册 `capabilities` 新增 `pa_deletion_v1: z.boolean().optional()`。
- 运行 `pnpm inventory:contracts` 同步生成 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `Resources/NativeHTTPValidation.js`。

### 2. 核心主流程时序图（运行中一键停止并永久删除，含 PA）

```mermaid
sequenceDiagram
  actor Owner as 所有者（Web/Desktop/iOS）
  participant IM as IM Server
  participant Node as Node Gateway
  participant Part as Target Partition（ordinary / personal / cli-main）

  Owner->>IM: GET /im/v1/agents/:id/deletion
  IM->>Node: RPC agent.deletion.preview（仅节点在线且能力支持时）
  Node-->>IM: { workspace?: { path, witness } }
  IM-->>Owner: { eligible: true, requires_stop: true, revision: R, workspace? }

  Owner->>IM: POST /im/v1/agents/:id/deletion（expected_revision: R）
  Note over IM: 单一事务：复用停用屏障（revision -> R+1, desired=disabled, observed=stopping）<br/>+ 插入 agent_deletions（state=stopping, revision=R+1）
  IM-->>Owner: 202 { operation: { state: "stopping" } }
  IM->>Node: frame agent.lifecycle.apply（disabled, rev=R+1）

  Node->>Part: agent.disable（停止任务并释放句柄）
  Part-->>Node: { confirmed: true }
  Node->>IM: frame agent.lifecycle.report（observed=disabled, applied_revision=R+1）

  Note over IM: 事务推进：agent_deletions.state stopping -> waiting_node
  IM->>Node: frame agent.deletion.apply（operation_id, rev=R+1, workspace?）
  Node->>IM: frame agent.deletion.report（state=deleting）
  alt 普通 / Global Agent
    Node->>Part: agent.deletion.plan & agent.deletion.purge（ordinary / cli-main）
  else 个人助手（PA）
    Note over Node: plan 收集独占会话 + 推导 personalPartitionKey（不调 startOrdinary）<br/>purge: disposePartition + shutdown(personal) + cliMain purge + 宿主机清理
  end
  Note over Node: finalize：清理 inbox/channels/eventSources/config.yaml/agentHome<br/>PA 额外 renameWithRetry 回收 join(home, 'pa', base64url(key))
  Node->>IM: frame agent.deletion.report（state=deleted）

  Note over IM: purgeCenterExecution：PA 解绑、附属表清理、原私聊 is_pinned=0、保留历史与代发归属<br/>广播 contacts.changed
  IM-->>Owner: state=deleted -> 刷新列表与 personal-agent 缓存并返回助手列表
```

### 3. IM 服务端边界、并发与 PA 表清理精确规则

- **`GET /im/v1/agents/:id/deletion` 资格判定（`eligibility()`）**：
  - `profile.is_stale === 1` → `eligible: false, reason: 'agent_deletion_unavailable'`；
  - 若目标存在于 `personal_agent_bindings` 且 `binding.status !== 'active'`（未完成创建的 `pending` PA）→ `eligible: false, reason: 'agent_deletion_unavailable'`（避免 `gateway.ts:613` `requireAgent -> personal.authority` 因未激活 403 导致 `stopping` 卡死；未完成创建的 PA 继续走既有恢复/丢弃流程）；
  - `!conn`（`socket.readyState !== 1 || !ctx.gateway.valid(conn)`）→ `eligible: false, reason: 'node_offline'`；
  - 非 PA 且 `!conn.agent_deletion_v1` → `eligible: false, reason: 'node_upgrade_required'`；
  - 活跃 PA 且 `(!conn.agent_deletion_v1 || !conn.pa_deletion_v1)` → `eligible: false, reason: 'node_upgrade_required'`；
  - 其余情况 → `eligible: true, requires_stop: !(desired==='disabled' && observed==='disabled' && applied_revision===revision)`，并请求 `agent.deletion.preview`；
  - `view()` 在 `saved?.state === 'failed'` 时按当前 `agent_lifecycle` 是否已确认停稳派生 `failure_stage: stopped ? 'cleanup' : 'stop'`。
- **`POST /im/v1/agents/:id/deletion` 事务与并发**：
  - 校验 `expected_revision`、`expected_profile_version` 与在途 `agent_config_operations`（在途配置返回 `409 agent_configuration_pending`）；
  - 若 `requires_stop === false`：直接写入 `agent_deletions(state='waiting_node', revision=state.revision)` 并下发 `agent.deletion.apply`；
  - 若 `requires_stop === true`：同事务内调用提取后的 `AgentLifecycles` 内部停用屏障（若 `desired === 'enabled'` 则 `revision + 1`、`desired='disabled'`、`observed='stopping'`；若已在 `desired === 'disabled'` 且未停稳则沿用当前 `revision` 并将 `stop_unconfirmed` 置回 `stopping`）+ 写入 `agent_deletions(state='stopping', revision=targetRev)`；事务提交后执行中断消息/审批/冻结任务副作用并下发 `agent.lifecycle.apply`（需要 `conn.agent_lifecycle_v1`；旧节点无 `agent_lifecycle_v1` 时已在资格校验拦住或返回 `node_upgrade_required`）。
- **`AgentLifecycles.report` 自动推进**：
  - 节点回报 `observed === 'disabled' && applied_revision === state.revision` 时，检查是否存在同 `agent_id`、`revision === state.revision`、`state === 'stopping'` 的 `agent_deletions`；若存在，在事务内更新为 `state = 'waiting_node'`，并在连接有效且具备所需删除能力位（PA 校验 `pa_deletion_v1`）时立即下发 `agent.deletion.apply`。
  - 节点回报 `observed === 'stop_unconfirmed'` 时，若存在对应 `state === 'stopping'` 的 `agent_deletions`，同步更新为 `state = 'failed', error_detail = input.error_detail ?? 'Stop could not be confirmed'`。
- **`POST /im/v1/agents/:id/deletion/retry` 统一重试与 `resumableAgentDeletions` 重连过滤**：
  - `retryDeletion` 首先校验连接在线且有效（`socket.readyState === 1 && ctx.gateway.valid(conn)`）；对 PA 校验 `conn.pa_deletion_v1`，对普通 Agent 校验 `conn.agent_deletion_v1`；
  - 若当前 `agent_lifecycle` 尚未确认停稳（`desired !== 'disabled' || observed !== 'disabled' || applied_revision !== saved.revision`）：校验 `conn.agent_lifecycle_v1`，事务内重置 `agent_lifecycle.observed = 'stopping', error_code = NULL, error_detail = NULL` 与 `agent_deletions.state = 'stopping', error_detail = NULL`，重发 `agent.lifecycle.apply`；
  - 若已确认停稳：事务内重置 `agent_deletions.state = 'waiting_node', error_detail = NULL`，重发 `agent.deletion.apply`；
  - `resumableAgentDeletions(ctx, node, owner, epoch, { allowPersonal })` 与 `gateway-registration.ts` 重连/心跳补发仅对具备对应能力位（非 PA 需 `agent_deletion_v1`，PA 需 `agent_deletion_v1 && pa_deletion_v1`）的 `state IN ('waiting_node','deleting')` 记录下发 `agent.deletion.apply`；处于 `state === 'stopping'` 的记录由重连后的 `agent_lifecycles` 同步触发停止并在回报 `disabled` 后自动推进。
- **IM 端 PA 终态清理（`purgeCenterExecution` 事务内，按子表→父表顺序满足外键）**：
  - 查 `binding = one(db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', id)`；若命中：
    1. 取消旧 PA 私聊置顶：`UPDATE conversation_participants SET is_pinned=0 WHERE conversation_id=?`（保留 `conversations` 行及所有消息与附件）；
    2. 清理 `pa_reply_drafts`（无 `binding_id` 列）：`DELETE FROM pa_reply_drafts WHERE message_id IN (SELECT m.id FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE u.username=? UNION SELECT id FROM messages WHERE conversation_id=?)`；
    3. 清理 `pa_runtime_status`、`pa_source_events`、`pa_source_reads`、`pa_contact_blocks`、`pa_contact_violations`（先于 `pa_incidents`）、`pa_incident_evidence`、`pa_incidents`、`pa_agent_creations`、`pa_policies`、`pa_binding_scopes`；
    4. 清理未被引用的 `pa_operations`：`DELETE FROM pa_operations WHERE binding_id=? AND operation_id NOT IN (SELECT representation_operation_id FROM pa_delegated_messages WHERE representation_operation_id IS NOT NULL)`，并将其余仍被引用的在途记录标记为 `invalidated`（完整保留 `pa_delegated_messages` 以维持历史上 PA 代发消息归属可读）；
    5. 删除绑定行：`DELETE FROM personal_agent_bindings WHERE binding_id=?`；
    6. 按条件清理节点驻留：`DELETE FROM pa_node_residencies WHERE node_id=? AND owner_id=? AND NOT EXISTS (SELECT 1 FROM personal_agent_bindings WHERE node_id=? AND owner_id=?)`。

### 4. 客户端（Web / Desktop / iOS）状态、退栈与实时同步

- **Web / Desktop**：
  - `agent-detail-page.tsx` 与 `agent-profile-page.tsx` 对所有 `canManageOwner` 启用 `useAgentDeletion(agentId, canManageOwner, true)`（含 PA 与未停用态）。
  - 修复 `agent-profile-page.tsx:93-97`：仅在 `returnToList || (!workRequested && !agent && deletionState && deletionState !== "deleted")` 时由外层接管渲染状态页；当 `agent` 仍在时保持 `AgentDetailPage` 挂载，页头连续展示 `stopping` / `waiting_node` / `deleting` / `failed` 进度与原地重试按钮。
  - 页头与设置页底部入口：
    - 页头导航右侧（覆盖 `AgentDetailPage` 全部子页及 `AgentProfilePage` 的 `work` 子页）：运行中统一渲染 **「管理 ▾」**（重启助手[支持时] / 停用助手 / 分割线 / 红色「删除助手」）；已确认停用态渲染品牌色 **「启用」** + 紧邻带文字 **「删除助手」**；不可用时禁用并就地显示原因；
    - 设置页底部（`activeSection === 'config'`）：在「设备与路径」下方常驻同风格常规白卡片 **「删除助手」** + 克制红字描边按钮 **「删除助手」**，左侧 `SettingsIndex` 增加中性锚点 **「删除助手」**；设备状态短语增加 `white-space: nowrap` 避免 410px 窄屏折行。
  - 助手列表恢复创建入口（`personal-agent-entry.tsx`、`agent-directory.tsx`、`agents-list-page.tsx`、`agents-rail-desktop.tsx`）：当 `!failed && state !== undefined && !binding && !state.creation && !search.trim()` 时渲染紧凑的「尚未创建个人助手 / 创建个人助手」卡片，点击打开 `PersonalAgentDialog`；创建成功后导航至新 PA 置顶私聊并刷新列表。
  - 删除完成与实时事件缓存收敛：
    - `chat-list-cache.ts` 新增 `clearPersonalAgentCache(userId)`；
    - `agent-profile-page.tsx` 删除完成跳回 `/settings/agents` 时同步失效 `["settings", "agents"]`、`["chat", "agents"]`、`["chat", "conversations"]`、`["personal-agent"]`（含 `["personal-agent", self]`）并调用 `clearPersonalAgentCache(self)`；
    - `use-membership-cache.ts` 在 `contacts.changed` 的 **delta 分支**与 **非 delta 分支**中，只要发生联系人移除或全量刷新，均主动失效 `["personal-agent"]` 与 `["chat", "conversations"]`；`use-chat-list.ts` 收到 `binding === null` 在线快照时同步更新/清空本地 PA 离线快照。
  - `AgentLifecycleChatNotice`（`agent-lifecycle.tsx`）：`deleted = true` 时补充副文案「历史消息保留为只读，不再处理新消息。」。
- **iOS**：
  - `AgentConfigView.swift`：`deletionName` 对所有者始终传入 `config?.display_name ?? agentID`（含 `personal: true`），不因 `onDeleted == nil` 静默隐藏删除入口。
  - 所有调用方补齐退栈回调：`AgentsView.swift:442` 去掉 `isPersonal ? nil :`；`PersonalAgentManagementView.swift:236` 补传 `onDeleted` 并在回调中 `dismiss()` 退回 `AgentsView`（实现两层平滑退栈）；`AgentActivityView.swift:245` 与 `ChatWorkNavigation.swift:70` 同样传入 `onDeleted` 触发关闭或列表刷新。
  - `AgentLifecycleView.swift`：`AgentLifecycleControls` 始终在 `canManage` 时挂载 `AgentDeletionControl`（不再要求 `store.state?.canEnable == true`）；按钮文案统一为「删除助手」（`Delete assistant`）；`snapshot.eligible == false` 时展示禁用按钮 + 明确原因文本；确认弹窗按 `requires_stop` 与 `personal` 展示对应文案；支持 `stopping` 阶段展示与重试；`AgentLifecycleChatNotice` 的 `deleted` 态同步补充只读副文案；删除完成时 post `.crewdenContactsInvalidated`。
  - `AgentsView.swift`：在 `!team && !searching && personal != nil && personal?.binding == nil && personal?.creation == nil && personalError == nil` 时展示「尚未创建个人助手 / 创建个人助手」行，导航至 `PersonalAssistantSetup`；订阅 `.crewdenContactsInvalidated` 立即刷新 `loadPersonal()` 与目录。
  - `ChatListView.swift` & `ChatEventProcessor.swift`：`ChatEventProcessor` 收到 `contacts.changed` 时 post `.crewdenContactsInvalidated`；`ChatListView` 监听 `.crewdenContactsInvalidated` 立即调用 `readPersonal()` 并刷新会话列表，确保旧 PA 私聊即刻取消置顶并恢复「创建个人助手」入口。

### 5. 随包内置文档与 PA Skills 同步（Agent Context 影响评估）

- **Consumer**：主 PA 及加载内置产品手册回答用户操作问题的模型会话。
- **Context Lifecycle**：仅在模型按需加载下列随包文档/Skill 时进入上下文；本次不新增、修改或放开任何工具 schema，PA 仍禁止通过工具自助删除自己或其他 Agent。
- **受影响文件与 Before / After**：
  1. `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:74`：由“已停用的独立 Agent 永久删除仍在设置页底部受控执行”更新为“所有由主人拥有的助手（普通、全局与个人助手）均可在助手详情页头管理菜单或设置页底部点击「删除助手」，运行中自动先停止再永久清理；个人助手删除后原私聊取消置顶并保留为只读历史，可随时重新创建新个人助手”。
  2. `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md:77` 与 `packages/personal-assistant/assets/personal-skills/nano-agent-creation/SKILL.md:43`：移除过时的“跨机迁移请前往设置页”暗示，明确说明“删除助手（含个人助手）不通过对话工具执行，请引导主人前往客户端助手详情页头「管理 ▾ → 删除助手」或设置页底部「删除助手」操作；如需更换个人助手的运行电脑，可先删除旧个人助手再重新选择电脑创建”。
- **Validation**：在编组 1 审查中合并 `agent-context-review`，核对上述 3 份文件正文与新 UI/后端契约完全一致且维持“PA 不可代删”边界。

## 五端对齐矩阵

| 平台 | 处置方式 | 范围与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 重构 `src/IM/frontend` 页头管理菜单、设置页底部「删除助手」卡片、一步「停止并永久删除」弹窗与页内连续进度、`personal-agent-entry` 恢复「创建个人助手」卡片、`contacts.changed` delta 刷新与 `clearPersonalAgentCache`；由前端 Vitest + 真实 Chromium 隔离端到端旅程与录屏验证（M2） |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend`，不涉及原生 macOS 系统输入/托盘/文件收件等桌面原生 API；共享 Web 入口与隔离端到端覆盖其界面语义（M2） |
| `Desktop (Windows)` | `shared` | 主窗口 WebView2 复用 `src/IM/frontend`；Windows 节点 PA 独立分区 `shutdown()` 释放 NTFS 句柄与目录清理在 `Node` 端覆盖（M1/M2） |
| `iOS` | `native-sync` | 同步修改 `src/IM/ios/NanoIM/Features/Agents/{AgentLifecycleView,AgentConfigView,AgentsView,PersonalAgentManagementView,AgentActivityView}.swift`、`Features/Chat/{ChatListView,ChatEventProcessor,ChatWorkNavigation}.swift` 及生成契约，支持未停用直删、PA 全部入口删除与两层退栈、助手列表与聊天列表恢复创建入口与实时刷新；通过 iOS 编译、契约与回归测试验证（M2） |
| `Node (macOS / Windows / Linux)` | `native-sync` | 修改 `apps/node/src/{agent-lifecycle-host,runtime-partitions,runtime-hosts,runtime-recovery,relay-session}.ts` 放开 PA 删除、通过 1:1 独占分区整区 `shutdown()` 卸载与目录回收清理 DSH/CLI/混合历史 PA、注销 per-partition 恢复消费者并上报 `pa_deletion_v1`；由 Node 集成测试验证（M1） |

## 前端原型

- **要通过原型判断的设计决定**：
  1. 页头右侧统一「管理 ▾（含删除助手）」/ 已停用「启用 + 删除助手」与设置页底部中性「删除助手」卡片的双入口信息组织与克制视觉权重；
  2. 运行中直接删除的确认弹窗文案、专属工作区可选路径展示及页内「停止中 → 清理中 → 返回列表」连续进度反馈；
  3. 个人助手（PA）删除弹窗说明及删除完成后左侧助手列表与聊天列表同步恢复「创建个人助手」+ 原 PA 私聊取消置顶转为普通只读历史；
  4. 电脑离线与版本过旧时保持入口可见、置灰并就地说明原因，以及窄屏（410px）无裁切无折行。
- **原型入口**：[prototype.html](prototype.html)（直接用浏览器打开即可交互切换 6 个场景）
- **用户目标与体验方案**：
  - 用户因 Agent 或 PA 配错想删时，无需猜“必须先停用”，也不用在设置页底寻找无文字透明垃圾桶。
  - 页头与设置页底部均提供明确带文字的 **「删除助手」** 入口；按钮文案对普通、Global 与 PA 保持统一，不引入“危险操作”翻译腔，仅在说明与确认弹窗中区分“运行中先停后删”与“PA 原私聊转只读历史并可重建”。
  - iOS 原生界面遵循同一语义（按 `prototype-and-runbook.md` 跳过 HTML 原型，在 SwiftUI 视图中直接落实）。
- **用户需要判断的问题**：入口是否直观、无文字垃圾桶是否已彻底改善、卡片视觉是否克制自然、确认弹窗与 PA 删除后果是否清晰。
- **呈现方式与覆盖范围**：现有 Crewden Agent 详情页背景 + 6 个可切换可交互场景（运行中异常 Agent、运行中 PA、已停用 Agent、电脑离线、电脑版本过旧、删除失败重试）+ 桌面宽屏（1440px）与窄屏（410px）切换。
- **交互边界**：左侧助手目录除 PA 删除后恢复创建卡片外仅作背景上下文；「重启助手 / 发消息 / 外部通道」为静态背景项；顶部深色栏为仅演示控制区。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/settings/agents/:id?view=overview`（[agent-detail-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx)） | 页头两行布局：第一行身份 + ⚙设置 + 发消息；第二行 Tab + 最右侧「停用」或「管理 ▾」；默认无删除入口 | 沿用两行紧凑页头与品牌紫/中性纸面配色；改善无法从概览或运行态直接发现删除入口的问题 | 运行中统一为「管理 ▾（含删除助手）」；已停用态保留一键「启用」并紧邻「删除助手」 |
| `/settings/agents/:id?view=config`（[agent-detail-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx#L2358-L2362)） | 仅在已确认停用且非 PA 时，于「设备与路径」下方渲染 `32×32` 无文字透明垃圾桶；未停用或离线时整块消失 | 沿用左侧 142px 锚点目录 + `20px` 圆角白卡片结构；彻底改善入口隐身与无文字难辨认问题 | 左侧目录追加中性「删除助手」锚点；底部常驻同风格白卡片「删除助手」+ 简明后果 + 克制红字描边按钮「删除助手」；离线/旧版置灰并就地说明原因 |
| 删除确认弹窗与进行中状态（[agent-deletion.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-deletion.tsx)、[agent-profile-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx#L93-L97)） | 仅支持已停用非 PA Agent，提交后外层会卸载整个 `AgentDetailPage` 只剩孤立状态文字 | 沿用默认聚焦取消与专属工作区默认不勾选的安全机制；修复进行中跳白并补充运行中先停后删与 PA 重建说明 | 保留 `AgentDetailPage` 挂载并在页头连续展示停止→清理进度与重试；弹窗按运行中与 PA 给出清晰说明 |
| 助手列表与聊天列表（[personal-agent-entry.tsx](../../../../src/IM/frontend/src/features/settings/agents/personal-agent-entry.tsx#L67-L93)、`chat-workspace-page.tsx`） | 聊天列表在 `binding === null` 时恢复创建引导，但**助手列表当前返回空片段、无创建入口** | 补齐助手列表在无 PA 时的「创建个人助手」卡片，消除删除 PA 返回助手列表后找不到重建入口的断层 | PA 删除完成后即时刷新 `personal-agent` 缓存并清除离线快照，助手列表与聊天列表双双恢复「创建个人助手」，原 PA 私聊取消置顶转为普通只读历史 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| `P1` 页头右侧统一管理菜单（运行中「管理 ▾ → 删除助手」；已停用「启用 + 删除助手」） | `must-match` | Web / Desktop Agent 详情页头（概览、工作、设置等全部子页） | `1440×900`、`410×840`；运行中、已停用、离线、旧节点 | `M2 [reviewer] P1`、`M2 [worker] P1` |
| `P2` 设置页底部「删除助手」卡片（柔和常规卡片边框、中性标题与目录锚点、统一按钮文案「删除助手」、离线/旧版就地显示原因） | `must-match` | Web / Desktop `/settings/agents/:id?view=config` 底部 | `1440×900`、`410×840`；普通/Global/PA、运行中/已停用/离线/旧节点 | `M2 [reviewer] P2`、`M2 [worker] P2` |
| `P3` 运行中一键「停止并永久删除」与 PA 确认弹窗 + 页内连续阶段进度/失败重试横幅（不卸载详情页） | `must-match` | Web / Desktop 删除弹窗与页头进度横幅 | `1440×900`、`410×840`；运行中普通、运行中 PA、已停用、勾选专属工作区、停止/清理失败重试 | `M2 [reviewer] P3`、`M2 [worker] P3` |
| `P4` 删除完成后返回助手列表、助手列表与聊天列表同步恢复「创建个人助手」且原 PA 私聊取消置顶转为只读历史 | `must-match` | Web / Desktop `/settings/agents` 与 `/chat` | `1440×900`；PA 删除后与普通 Agent 删除后 | `M2 [reviewer] P4`、`M2 [worker] P4` |
| iOS 原生配置页删除入口、两层退栈与助手/聊天列表创建恢复 | `may-adapt` | iOS `AgentConfigView`、`PersonalAgentManagementView`、`AgentsView`、`ChatListView` | 按 SwiftUI 原生分组与系统确认弹窗样式适配，共享统一文案「删除助手」、未停用直删、PA 删除重建与离线提示语义 | `M2 [worker] iOS` |
| 原型顶栏评审控制条与橙色标注框 | `out-of-scope` | 仅限原型 | N/A（真实产品不含评审栏与橙色虚线标注） | N/A |

### 原型走查

- **实际渲染与走查范围**：使用本机 Chrome Headless + Playwright 在 `1440×920`（桌面宽屏）与 `410×840`（窄屏）实测 [prototype.html](prototype.html)，覆盖 6 个场景切换、开启/关闭「标出本次新增」（实测 `dy=0, dw=0` 零布局抖动）、弹窗取消保留状态、勾选专属工作区显示路径、PA 运行中一步删除走到「已删除 + 助手列表与聊天列表恢复创建入口」以及电脑离线禁用态，控制台 `pageerrors: 0`，窄屏 `horizontal-overflow: false`。
- **代表性截图定位**：
  - `/Users/czj/.gemini/antigravity/brain/76fa835e-d470-4be5-8d86-2e4eae90c741/scratch/proto-1-running-config.png`
  - `/Users/czj/.gemini/antigravity/brain/76fa835e-d470-4be5-8d86-2e4eae90c741/scratch/proto-2-running-modal.png`
  - `/Users/czj/.gemini/antigravity/brain/76fa835e-d470-4be5-8d86-2e4eae90c741/scratch/proto-3-pa-post-delete.png`
  - `/Users/czj/.gemini/antigravity/brain/76fa835e-d470-4be5-8d86-2e4eae90c741/scratch/proto-4-offline-disabled.png`
  - `/Users/czj/.gemini/antigravity/brain/76fa835e-d470-4be5-8d86-2e4eae90c741/scratch/proto-5-narrow-mobile.png`
- **体验判断与修正**：
  1. 首轮走查修复了点击顶部「标出本次新增」误收起「管理 ▾」菜单的问题；
  2. 首轮截图与用户现场审阅修正了 4 处体验瑕疵：① 删去「危险操作」与整卡红框，改为常规柔和边框卡片 + 中性目录项「删除助手」+ 克制红字描边按钮；② 按钮文案全域统一为「删除助手」；③ 修复窄屏下长路径撑破布局的问题；④ 修复 PA 删除后左侧列表残留旧行问题；
  3. R1 审查采纳 `R1-R1`：为设备状态短语增加 `white-space: nowrap`，避免 410px 窄屏「设备在 / 线」折行。
- **未验证项**：无。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码、契约、Node 清理与随包文档/Skills） | 1) IM 服务端单事务「停用→删除」编排、`pending` PA 门禁、`retryDeletion` 连接与能力位校验、`resumableAgentDeletions` 过滤、`pa_reply_drafts` / `pa_operations` / `is_pinned=0` 与 `pa_delegated_messages` 保留是否严格闭合；2) Node 端 PA 1:1 独占分区 `shutdown()` 卸载、`disposePartition` 消费者清理、混合历史 PA 分区目录回收与 `pa_deletion_v1` 是否可靠；3) iOS 原生代码、全部 `onDeleted` 入口、生成契约与 3 份随包文档/Skills 是否一致且维持“PA 不可代删”边界 | `change-code-review` + `agent-context-review`（合并）；收尾阶段 | 完整 `git diff` + `pnpm inventory:contracts` + `pnpm typecheck` + `apps/im-server` / `apps/node` / `src/IM/frontend` 受控 Vitest（覆盖旧节点无 `pa_deletion_v1`、能力目录超时不阻塞删除、停止/清理阶段失败原地重试、PA 外键与重建隔离、DSH/CLI/混合 PA 分区卸载）+ iOS 编译与测试 + 核对 3 份随包文档/Skills 正文与 `docs/specs/` 归并一致性 |
| 编组 2（真实端到端旅程与前端体验验收） | 1) 在真实隔离栈下，用户能否在 Web/Desktop 任意子页一眼找到「删除助手」并一步完成运行中普通/Global Agent 停止并删除（含取消保留草稿、停掉节点后离线原因可见、同节点其他 Agent 不受影响）；2) 主人能否直接删除运行中的个人助手、看到原 PA 私聊取消置顶转为普通只读历史、助手列表与聊天列表同步恢复「创建个人助手」并成功重建全新 PA；3) 实际画面是否兑现 `prototype.html` `P1-P4` 的视觉层级、克制文案、页内连续进度与 410px 窄屏无溢出/无折行 | `product-journey-review` + `frontend-experience-review`（合并，共享同一隔离运行现场）；M2 收口阶段 | 复用 `./scripts/e2e-up.sh --profile daily` 隔离现场（IM + Node + Web IM），在真实 Chromium（`1440×900` 与 `410×840`）操作完整旅程并保存截图、状态证据与关键旅程录屏；受控故障/旧节点/目录超时场景由编组 1 自动化测试证据协同闭环；审查收口前保持现场存活 |

**关键旅程录屏**：**需要录屏**（本次直接重构核心高频可见交互并新增 PA 删除重建闭环）。在编组 2 的同一隔离现场按 [journey-recording.md](../../../development/journey-recording.md) 录制 1 条连贯录屏（Web 桌面 `1440×900`），覆盖：① 运行中普通/Global Agent 从页头「管理 ▾」或设置页底部「删除助手」一步确认「停止并永久删除」并展示页内阶段进度直至返回列表；② 运行中个人助手（PA）直接删除，展示原 PA 私聊取消置顶转为只读历史、助手列表与聊天列表恢复「创建个人助手」并完成重建。录屏原件与 `README.md`（含受审提交 SHA）保存至 `~/.cache/nano-evidence/journeys/feat-1216-agent-deletion-ux-and-pa-deletion/`（不提交入仓，仓内文档不写指向该缓存目录的 Markdown 链接）。无需前后对照双录（旧版在未停用与 PA 场景下无入口可录）。

## 契约层增量 (delta-spec)

- **`docs/specs/im/agents-nodes.md`**：[specs/im/agents-nodes.md](specs/im/agents-nodes.md) — 修改 `真人管理者可以独立启用和停用 Agent`（完整保留 3 个 Scenarios 并同步页头「管理 ▾」与底部「删除助手」卡片）；重命名并更新 `所有者可以永久删除已确认停止的普通或 Global Agent` 为 `所有者可以永久删除本人拥有的普通、Global 或个人助手 Agent`（支持未停用一步停删、异常配置可删、离线/旧版可见原因提示与统一重试）。
- **`docs/specs/im/personal-agent.md`**：[specs/im/personal-agent.md](specs/im/personal-agent.md) — 新增 `主人可以永久删除个人助手并重新创建全新的个人助手` Requirement。
- **`docs/specs/gateway/service-lifecycle.md`**：[specs/gateway/service-lifecycle.md](specs/gateway/service-lifecycle.md) — 锚定并修改 `Agent 永久删除只清理目标独占数据，并以持久结果确认`（覆盖 PA 1:1 独占分区卸载、消费者注销与 `pa_deletion_v1` 能力协商，完整保留原 4 个 Scenarios）与 `节点支持零 LLM API 启动、按需懒启动 DSH 分区与安全清理外部 CLI 及混合历史 Agent`（完整保留原 3 个 Scenarios 并涵盖外部 CLI / 混合历史 PA 历史分区目录清理）。
- **`docs/specs/gateway/personal-agent.md`**：`no spec delta` — 本次不改变 PA 运行时工具集、只读管理边界或“PA 禁止通过工具自助删除自己或他人 Agent”的既有保证。

## 风险与回退

1. **PA 独立分区关闭时序与 Windows NTFS 目录占用风险**：DSH PA 分区有独立的子进程与 `DocumentMemory` / 插件 watcher；若在回收 `join(home, 'pa', ...)` 或 `agentHome` 前子进程尚未彻底退出，Windows 可能报 `EPERM`。
   - **对策**：先在 `purge` 阶段注销 `runtime-recovery` 定时消费者并 `await partition.runtime.shutdown()` 等待 PA 子进程完全退出，再由 `finalize` 使用 `renameWithRetry` + 异步 `rm` 回收 `agentHome` 与 PA 分区目录；失败返回 `failed` 保持幂等重试。
2. **外键约束遗漏导致 PA 解绑失败**：`pa_policies`、`pa_agent_creations`、`pa_contact_violations` 均存在非级联外键，`pa_reply_drafts` 无 `binding_id` 列。
   - **对策**：按 §接口与数据流 #3 的精确子表→父表顺序清理，并由 M1 集成测试覆盖全表有数据（策略、代建、草稿、屏蔽、违规、历史代发）场景。
3. **运行中一键停删与既有 `/lifecycle`、未完成创建 `pending` PA 的并发竞争**：
   - **对策**：`eligibility()` 排除 `status !== 'active'` 的 `pending` PA；`POST /deletion` 单事务校验 `expected_revision` 与在途 `agent_config_operations`，插入 `agent_deletions` 后由 `AgentLifecycles.change()` 既有 `agent_deletion_requested` 门禁阻止重复启停。
4. **回退策略**：无破坏性数据库迁移（新增字段均为可选/派生、能力位向后兼容）；回滚对应提交即可恢复既有行为，不影响已存在的 Agent 与历史消息。

## 一次性部署迁移

无。原因：新增状态值（`'stopping'`）、可选/派生响应字段（`requires_stop`、`failure_stage`）与节点注册能力位（`pa_deletion_v1`）全部向后兼容，不改变既有 SQLite 表结构或已有数据格式；旧版节点连接新版 IM 时自动通过 `pa_deletion_v1` 协商提示升级，无需一次性部署迁移脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM Server + Node Gateway + Web 前端（`--profile daily`） | `./scripts/e2e-down.sh`（仅在所有审查者完成观察并收口后执行） | `pnpm build && npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --profile daily` | 读取隔离输出 `.e2e-daily.json`，核对 IM `GET <im_url>/health` 返回 200 且节点状态为 `online` |

**Review 驱动方式与验证分层**：
- **编组 1（受控自动化测试 + 代码/内置文档审查）**：核验最终提交 diff、生成契约、随包 3 份文档/Skills 及自动化测试套件（精确覆盖旧节点缺少 `pa_deletion_v1` 的拒绝提示、能力目录超时不阻塞删除、停止/清理阶段失败重试、PA 全表外键与历史代发保留、DSH/CLI/混合历史 PA 分区卸载与消费者注销、iOS 编译与单测）；
- **编组 2（真实 `--profile daily` 隔离现场 + Chromium 实测）**：在真实 Web IM（`1440×900` 与 `410×840`）操作：① 新建一个测试普通/Global Agent，在运行中测试取消保留草稿、一步「停止并永久删除」页内进度直至返回列表，确认同节点其他 Agent 正常；② 临时停掉目标节点进程观察离线时删除入口可见且展示「电脑离线，重新上线后可删除」，随后恢复节点；③ 直接删除运行中的个人助手，验证原 PA 私聊取消置顶转为只读历史（含只读副文案）、助手列表与聊天列表双双恢复「创建个人助手」入口，并成功重建全新 PA；④ 同一现场录制关键旅程录屏保存至 `~/.cache/nano-evidence/journeys/feat-1216-agent-deletion-ux-and-pa-deletion/`。

**验收前置**：无外部收费凭据或第三方账号依赖（使用本机隔离 `--profile daily` 即可跑通完整 IM + Node + Web 闭环；iOS 编译与单测在本机 Xcode 工具链内完成）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 共享契约、服务端一键停删编排、Node PA 分区整区卸载与随包 Skills 同步 | 无 | 1 | `packages/product-contracts/src/{agent-deletion,im-settings-http,im-chat-frames}.ts` 及生成契约（`GeneratedContracts.swift`、`NativeHTTPValidation.js`）；`apps/im-server/src/{agent-deletion,agent-lifecycle,gateway,gateway-registration,evaluation}.ts` 及单测；`apps/node/src/{agent-lifecycle-host,runtime-partitions,runtime-hosts,runtime-recovery,relay-session}.ts` 及单测；`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`、`packages/personal-assistant/assets/personal-skills/{nano-agent-management,nano-agent-creation}/SKILL.md` | **[reviewer]** ① 对运行中的普通、Global 与个人助手发起一次删除请求，IM 服务端自动驱动先停后删直至确认完成，同节点其他 Agent 不受影响；② 节点离线、旧版本（无 `pa_deletion_v1`）或未完成创建的 `pending` PA 返回明确状态/拒绝原因，停止或清理失败均可通过 `/deletion/retry` 原地重试且重连过滤遵循能力位；③ 个人助手删除完成后解除账号绑定、取消原私聊置顶、按外键顺序清理全部附属表（含 `pa_reply_drafts` 与未引用 `pa_operations`）并保留原私聊历史与 `pa_delegated_messages`，Node 端完整 `shutdown()` 并回收 `personal` 分区目录及 `runtime-recovery` 消费者，重建全新 PA 不串用旧状态；④ 3 份随包文档/Skills 口径与新行为一致且维持“PA 不可代删”边界。<br>**[worker]** ① `pnpm inventory:contracts`、`pnpm build`、`pnpm typecheck` 通过；② 新增并跑通 IM Server 单测（运行中一键停删、停止失败重试+重置 `agent_lifecycle.observed`、清理失败重试、旧节点无 `pa_deletion_v1` 拒绝与重连过滤、`pending` PA 门禁、PA 全表清理含外键/`pa_reply_drafts`/`is_pinned=0`/历史代发保留+重建新 PA、非所有者/Agent 拒绝）；③ 新增并跑通 Node 集成测试（DSH PA 1:1 独占分区 `shutdown()` 卸载与目录回收、`runtime-recovery` 消费者注销、CLI 与混合历史 PA 清理且不启动多余 DSH 进程、同节点 sibling Agent 持续工作）。 |
| M2 | Web/Desktop 删除交互重构、助手列表创建恢复、iOS 原生同步与跨端闭环验收 | M1 | 2 | `src/IM/frontend/src/features/settings/agents/{agent-deletion,agent-lifecycle,agent-detail-page,agent-profile-page,agent-detail-navigation,personal-agent-entry,agent-directory,agents-list-page,agents-rail-desktop}.tsx`、`agent-settings.css`、`agent-details.css`、`src/IM/frontend/src/i18n/{zh,en}.json`、`src/IM/frontend/src/features/chat/{use-membership-cache,use-chat-list,chat-list-cache}.ts` 及前端测试；`src/IM/ios/NanoIM/Features/Agents/{AgentLifecycleView,AgentConfigView,AgentsView,PersonalAgentManagementView,AgentActivityView}.swift`、`Features/Chat/{ChatListView,ChatEventProcessor,ChatWorkNavigation}.swift` 及 iOS 测试 | **[reviewer]** ① `P1`：Web/Desktop 任意管理子页页头右侧均提供统一「管理 ▾ → 删除助手」（已停用为「启用 + 删除助手」），不再因未停用隐藏；② `P2`：设置页底部提供常规风格「删除助手」卡片与中性目录锚点（无“危险操作”字样、全域统一按钮名「删除助手」、无透明无字垃圾桶），电脑离线/版本过旧时保持可见并就地解释原因，配置异常/能力超时不阻塞删除；③ `P3`：运行中点击删除弹出「停止并永久删除」确认框（PA 补充原私聊取消置顶并可重建说明，取消保留原状态与草稿），提交后不卸载详情页、在页内连续展示阶段进度并在失败时原地重试；④ `P4`：删除完成自动返回助手列表，目标立即消失；PA 删除后原私聊取消置顶保留为只读历史（含只读副文案），助手列表与聊天列表双双恢复「创建个人助手」并可成功重建全新 PA；⑤ 真实 Web 桌面（`1440×900`）与窄屏（`410×840`，设备状态不折行）画面兑现原型体验且无溢出裁切，并按 `journey-recording.md` 交付关键旅程录屏。<br>**[worker]** ① 前端 Vitest 全量相关用例（含新增运行中直删、页内进度不跳白、PA 删除后助手列表与聊天列表缓存/`contacts.changed` delta/`clearPersonalAgentCache` 收敛、离线/旧版可见提示、能力目录超时不阻塞删除、取消保留草稿）通过且 `npm --prefix src/IM/frontend run build` 通过；② 保存 Web 宽屏/窄屏真实截图、原型 `P1-P4` 对照记录及 `~/.cache/nano-evidence/journeys/feat-1216-agent-deletion-ux-and-pa-deletion/` 录屏证据；③ `iOS` 原生代码同步支持未停用直删、统一「删除助手」文案、全部 PA 入口传 `onDeleted` 与两层退栈、`AgentsView` 恢复「创建个人助手」、`ChatListView` 订阅 `.crewdenContactsInvalidated` 实时刷新及离线提示，通过 iOS 编译与契约/回归测试；④ `scripts/docs-check`、`scripts/check_platform_parity.py` 与 `python3 scripts/check_source_size.py` 通过。 |
