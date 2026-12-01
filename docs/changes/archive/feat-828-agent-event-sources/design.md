# feat-828: 外部主动事件源与 Agent 事件触发机制 — 技术方案

> 对齐: [spec.md](spec.md) v2

## Changelog

## 现状分析

### 涉及范围

基于 `origin/develop`（`3094f935c`）核实，本次改动横跨以下包与目录（仅面向 `work_mode === 'global'` 的 PA 与普通全局数字员工；`single_thread` 模式明确不支持）：

- `packages/product-contracts/src/`：新增事件源期望状态清单、运行状态/诊断、公网推送投递帧、事件源提案卡片（`ChatMessage.event_source_proposals` 与 `event_source.proposal.create`）、本地监听插件事件规范与 `nodeCommands` RPC 契约（保持 0 `@nano/*` 依赖）。
- `packages/channels/src/`：仅扩展 `ChannelKey`（`channel-credentials.ts`）以支持独立域分隔的事件源密文信封（`info="nano-multiagent/event-source-envelope-v1"`）；`WebRelayConnection` 保持通用帧透传，不塞入非 IM 业务驱动。
- `packages/personal-assistant/src/` 与 `assets/skills/`：新增多实例事件源管理器（`event-sources.ts`，模式平行于 `managed-channels.ts`）、独立外部事件收件箱（`event-inbox.ts`）、内置官方 Gmail 增量游标驱动与源级过滤器（M2，`gmail-event-source.ts`）、事件唤醒接入与提案转发（`global-agent.ts`）、短消息引用展开登记（`tool-references.ts` `SUPPORTED_METHODS` 增加 `propose_event_source`）、Work 投影通道识别（`store.ts` `NodeStore.runtimeInput`），主动复盘/夜间筹划/心跳/定时同步中的未读外部事件轻量提示（`proactive-coordinator.ts`、`heartbeat.ts`）；并新增随包内置 Skill `assets/skills/nano-event-source-development/`（严格对齐现有 `global`-only 内置 Skill `nano-proactive-care` 的 5 处门禁接线，仅向 `global` 模式根会话默认可发现，指导 Agent 基于任意产品 SDK 文档编写 NDJSON 本地监听脚本、配置游标目录、执行本地试跑验证及经 `propose_event_source` 发起挂载）。
- `packages/dsh-integration/src/`：在 `mode === 'global'` 根会话注册固定短工具 `events` 与 `propose_event_source`（并在 `packages/product-contracts/src/capabilities.ts` `fixedTools` 与 `packages/dsh-integration/src/capabilities.ts` subagent/worker 禁用列表登记，不向 `single_thread` 或普通 subagent 注册）；在 `packages/dsh-integration/src/capabilities.ts` 参照 `nano-proactive-care` 对 `nano-event-source-development` 实施 `global`-only 根会话可见门禁；在 `propose_event_source` 的 DSH 侧 `execute` 拦截包含 `external_event` 输入的回合；扩展 `input-source.ts`、`policy/approval.ts`（`route()`、`escalate()`、`bindWorker()` 对 `external_event` 强制 fail-closed，禁止 `unattendedFallback === 'allow'`；`review()` 参照 `personal_sources` 在非 `external_event` 根回合显式放行仅建待确认卡的 `propose_event_source`，避免 `global` 模式关闭 Auto 时被 `return_to_agent` 永久拒掉）、`policy/sources.ts`、`personal-security.ts`、`task-execution.ts` 与 `index.ts`（扩展 `schedule` 同步钩子以感知非空未读外部事件）。
- `apps/node/src/`：新增跨平台受管子进程本地监听宿主（`event-plugin-host.ts`，结构化 `command` + `args[]` + `shell: false`，Unix 进程组 / Windows Job Object 退出回收）；在 `apps/node/src/capabilities.ts` 参照 `nano-proactive-care` 对 `nano-event-source-development` 实施 `global`-only 目录过滤与默认选择门禁；在 `main.ts` 与 `node-rpc.ts` 装配 `ManagedEventSources`、`EventInboxStore`、离线上电顺序，并接入全部真实生命周期协调点（`NodeAgentLifecycle.cancel` / `start`、`NodeAgentDeletions.finalize`、`NodeUpdater.prepare`、`stop()`）。
- `apps/im-server/src/`：在 `schema.sql` 新增事件源、令牌校验摘要、状态与拒绝统计、独立持久投递队列（带 `lifecycle_revision`）、近期事件摘要、聊天提案表与 M2 OAuth 防重放表；新增 `event-sources.ts`（Owner CRUD、仅允许 `work_mode === 'global'`、公网受权 Webhook 入口与限流、故障跃迁主动私聊提醒、M2 Google OAuth 2.0 发起/回调与 X25519 封装）、`event-source-proposals.ts`（仿 `WorkerPermissionCards` 校验 `source_message_id` 与 1-on-1 主人原生私聊落点并广播终态）及 `event-delivery.ts`（独立排空与 `AgentLifecycles.change('disabled')` 清队），在 `agent-creation.ts` 参照 `nano-proactive-care` 过滤 `single_thread` 默认 Skill 列表中的 `nano-event-source-development`，接入 `server.ts`、`gateway.ts` 与 `agent-lifecycle.ts`。
- `src/IM/frontend/src/`：在 `agent-detail-page.tsx`（仅 `work_mode === 'global'`）新增 `events` 页签与 `AgentEventSourcesPanel`（含编辑态锁定类型与凭据 keep/replace）、`agent-create-page.tsx` 参照 `nano-proactive-care` 对 `single_thread` 创建页隐藏 `nano-event-source-development`、`agent-status-ws-consumer.ts` 监听 `agent.event_source.status_changed`；在聊天消息面板与 `permission-card` 同级新增宿主受控 `EventSourceProposalCard`（支持在聊天页确认 Webhook 后弹出共用一次性令牌弹窗，并实时响应提案终态广播）。
- `src/IM/ios/NanoIM/Features/Agents/` 与聊天消息视图：在 `PersonalAgentManagementView.swift` 与 `AgentsView.swift`（按 `workMode == "global"` 展示）新增原生 `AgentEventSourcesView.swift`（查看列表、健康/授权失效状态、近期事件、启停/删除与复杂配置 Web/Desktop 引导），并在 `AgentConfigView.swift` 参照 `nano-proactive-care` 对 `single_thread` 过滤 `nano-event-source-development`；在原生聊天消息视图支持 `event_source_proposals` 降级呈现（展示摘要与状态，支持直接取消或引导前往 Web/Desktop 确认）。

### 既有约束

- **包依赖与职责红线（`SPEC.md`、`tests/contract/test_runtime_dependency_contract.py`）**：
  - `apps/im-server` 仅依赖 `@nano/product-contracts*`；`packages/channels` 仅承担传输/密文基础职责并仅依赖 `@nano/product-contracts*`；`packages/personal-assistant` 仅依赖 `@nano/product-contracts*` 与 `@nano/channels`；`packages/dsh-integration` 仅依赖 `@nano/product-contracts*` 与声明的 `@deepseek-ai/*` 公开 exports；`apps/node` 仅通过 `@nano/dsh-integration/client` 接入 DSH，禁止跨包相对路径导入。
- **节点零公网业务监听端口（`SPEC.md`）**：节点主动连接中心 `/im/ws/gateway`，不开放公网 Agent 业务 HTTP 监听端口；不新增内核 HTTP 服务、不引入第二套 Agent Loop。
- **权限与工作模式约束（`apps/im-server/src/control-routes.ts`、`channels.ts`、`identity.ts`、`docs/specs/im/auth-tenancy.md`）**：
  - 所有 Agent 级管理入口（含 PA 与普通团队全局数字员工）均严格归属其 `owner_id` 管理并校验 `canAccessSpace(owner, space_id)` 与 `agent_deletions`（公司管理员不自动代管他人 Agent）；私人 PA（`personal:<owner_id>`）数据对组织内其他成员完全不可见。
  - 事件源仅支持具备跨聊天根会话的 `work_mode === 'global'` Agent（与 `proactive_planning`、`WorkerPermissionCards` 保持一致），`single_thread` 模式明确不支持。
- **DSH 与安全红线（`policy/approval.ts`、`policy/sources.ts`、`personal-security.ts`）**：外部内容永不得作为 `source.kind === 'human'` 或 `sender.type === 'user'` 注入；`external_event` 回合及其派生 Worker 强制 fail-closed（绝不走 `unattendedFallback === 'allow'`）。
- **五端对齐与 CI 门禁（`docs/development/change-workflow.md`、`scripts/check_platform_parity.py`、`scripts/docs_check.py`）**：`design.md` 声明完整 `## 五端对齐矩阵`，M1 与 M2 在同一 unit PR 内完成交付，避免拆分 PR 触发 `NATIVE_SYNC_MISSING`。

### 可复用能力

- **`ChannelKey` X25519 零知识密文信封**（`packages/channels/src/channel-credentials.ts`、`apps/im-server/src/channels.ts:sealChannelSecret`）：**直接复用**密钥对（`node_credential_keys` / `channel-credentials-v1.pem`）与封装算法，增加独立 `info="nano-multiagent/event-source-envelope-v1"` 域分隔，用于下发 Gmail Refresh Token 与本地监听插件注入凭据。
- **`ManagedChannels` 离线密文缓存 + 幂等调和 + outbox 回执模式**（`packages/personal-assistant/src/managed-channels.ts`）：**借鉴模式，新建独立多实例 `ManagedEventSources`**，**不复用 `agent_channels`**（单 provider 唯一约束且强绑定双向聊天影子会话）。
- **`WorkerPermissionCards` 与 `personal_sources` / `agent_creation` 范式**（`apps/im-server/src/worker-permission-cards.ts`、`packages/dsh-integration/src/personal-security.ts`）：**直接借鉴** `source_message_id` 主人原始消息核验 + 宿主受控聊天卡片（锁定 1-on-1 主人原生私聊 `type='direct' AND external_source IS NULL`）+ 幂等重试与终态广播。
- **`GlobalAgent` `steer` 唤醒与中断恢复机制**（`packages/personal-assistant/src/global-agent.ts`、`packages/dsh-integration/src/index.ts`）：**直接复用** `session.submit(mode: 'steer')` 与 `session.lookup` 中断恢复机制；**不复用 `InboxStore`**（强绑定 IM `conversation.query` 与聊天语义），改为新建独立 `EventInboxStore`。
- **IM 服务端认证豁免、限流与生命周期检查**（`apps/im-server/src/server.ts` `{ config: { selfManagedAuth: true } }`、`identity.ts:rateLimit`、`agent-lifecycle.ts:lifecycle` / `lifecycleAllows`、`ctx.publicUrl`）：**直接复用**。
- **现有 `relay_tasks` 表**：**不复用**（含 `messages`/`conversations` 外键约束），新建独立 `agent_event_deliveries` 表（含 `lifecycle_revision` 字段）。

### 相关历史

- **`feat-785`（PA 主动性闭环）**：确立了 PA 平时轻量记账（`proactive_review`）、凌晨深度筹划（`proactive_nightly`）、免打扰时段与待拍板任务卡；本 unit 将未读静默外部事件摘要显式接入 `proactive_review`、`proactive_nightly`、`heartbeat` 与 `schedule` 四条路径，并允许无聊天活动日的未读外部事件驱动 PA 夜间深度筹划。
- **`feat-794`（个人微信外部通道）**：确立了节点密文托管、凭据失效即停轮询上报诊断，以及 iOS 原生管理 + 复杂首次引导跳 Web/Desktop 的成熟模式。

## 架构总览

改动前，非 IM 系统（邮箱、智能家居、快捷指令、监控）无法在 Agent 空闲时主动投递事件，只能被动等待 Agent 在运行轮次中调用工具/MCP 查询。改动后，在保持「节点零公网端口、DSH 纯执行运行时、IM 负责账号/公网入口与期望状态」拓扑不变的前提下，新增面向 `global` 模式 Agent 的通用外部事件源管线：

```mermaid
flowchart TD
  ExtPush["外部系统 / iPhone 快捷指令 / Webhook"] -->|"HTTPS Bearer Token"| IMHook["apps/im-server: Webhook 入口与持久队列"]
  GoogleOAuth["Google OAuth 2.0"] <-->|"授权回调 (M2)"| IMControl["apps/im-server: 事件源控制面 / 提案卡 / X25519 封装"]
  WebUI["Web / Desktop (events 页签 & 聊天确认卡)"] <-->|"Owner HTTP / WS"| IMControl
  IOSUI["iOS 原生 (AgentEventSourcesView & 聊天降级卡)"] <-->|"Owner HTTP / WS"| IMControl

  IMHook -->|"WS: event.delivery / ack"| Relay["/im/ws/gateway 持久长连接"]
  IMControl <-->|"WS: event_source.reconcile / status / proposal.create"| Relay

  Relay <-->|"WebRelayConnection"| NodeMgr["packages/personal-assistant: ManagedEventSources + Gmail 驱动 (M2)"]
  LocalHost["apps/node: event-plugin-host (受管子进程, shell=false)"] -->|"stdout NDJSON 行"| NodeMgr

  NodeMgr -->|"幂等去重 & 停用检查"| EventInbox["EventInboxStore (独立 SQLite)"]
  EventInbox -->|"silent_inbox: 静默沉淀 + 四路未读摘要"| GlobalAgent["GlobalAgent / ProactiveCoordinator / Heartbeat"]
  EventInbox -->|"immediate_wake: steer 唤醒 (channel=external_event)"| GlobalAgent

  GlobalAgent <-->|"stdio JSON-RPC (@nano/dsh-integration/client)"| DSH["packages/dsh-integration: events / propose_event_source / fail-closed 审批边界"]
```

## 关键决策

### 1. 事件源严格限定于 `work_mode === 'global'` Agent（PA 与全局数字员工），管理权限沿用既有 `owner_id` 模型
- **理由**：事件源需要跨聊天持久根会话来承接空闲唤醒、独立事件收件箱与复盘消费，这在 Nano 中仅 `global` 模式具备（与 `proactive_planning`、`WorkerPermissionCards` 一致）；同时管理权限完全沿用 `docs/specs/im/auth-tenancy.md` 的 `owner_id` + `space_id` 归属（公司管理员不自动代管他人 Agent），不引入第二套平行权限体系。
- **拒绝备选**：在 `single_thread` 模式下隐式新建或猜测默认会话投递（破坏 `single_thread` 每聊天独立语义）；另造公司管理员代管他人事件源权限（违反既有租户隔离边界）。
- **风险与缓解**：用户创建 `single_thread` 数字员工后找不到事件源入口 -> IM 接口显式返回 `event_sources_require_global_mode` 提示，Web/iOS 按 `work_mode === 'global'` 控制入口显隐。

### 2. 公网外部推送由 `apps/im-server` 边缘鉴权并按生命周期代际入独立持久队列，经既有 WebSocket 中继至节点
- **理由**：守住节点零公网监听端口红线，节点离线时由 IM 暂存并在上线后补投直至收到节点显式回执；Webhook 受理时校验 `lifecycle(db, agentId).desired === 'enabled'` 并记录当前 `lifecycle_revision`（避免重启用后 `revision > 1` 被 `lifecycleAllows(db, agentId, null)` 误拒），在 `AgentLifecycles.change('disabled')` 立即将 `queued` 行标为 `dropped_disabled`，杜绝停用前积压在重启用后刷屏补跑。
- **拒绝备选**：在节点暴露 HTTP 监听端口；复用绑定 `messages`/`conversations` 外键的 `relay_tasks`。
- **风险与缓解**：公网入口被探测或令牌填错难以排查 -> 按 `source_id` + IP 限流、请求体上限 64 KiB、常量时间摘要校验，并在 `agent_event_source_status` 累计脱敏的最近拒绝次数与时间（绝不存原始正文或错误令牌）。

### 3. 节点托管自定义本地监听采用「结构化命令的独立受管子进程 + NDJSON 行协议」并随包提供 Agent 研发 Skill，内置 Gmail 驱动归属 `packages/personal-assistant`
- **理由**：本地监听以结构化 `command` + `args[]` + 可选 `cwd`（`shell: false`，支持路径 `~` 展开）在 `apps/node/src/event-plugin-host.ts` 受管运行，跨语言且与 DSH 进程隔离；同时随包提供内置 Skill `nano-event-source-development`（严格复用现有 `global`-only 内置 Skill **`nano-proactive-care`** 的 5 处门禁接线：`packages/dsh-integration/src/capabilities.ts`、`apps/node/src/capabilities.ts`、`apps/im-server/src/agent-creation.ts`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx` 与 `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift`，确保不会因 `installBuiltinSkills` 同步而泄漏给 `single_thread` 或 subagent），使任何 `global` 模式 Agent 收到用户发来的任意产品 SDK 文档后，都能按需加载协议规范、在 workspace 编写监听脚本并本地 dry-run 试跑，再经 `propose_event_source` 发起挂载并借助只读 `events(action: 'sources')` 自主排障修复。`packages/channels` 保持传输/密文纯职责（仅扩 `ChannelKey` 事件源信封），`ManagedEventSources`、`EventInboxStore` 与 M2 内置 Gmail 增量驱动统一落于 `packages/personal-assistant`。
- **拒绝备选**：使用 DSH Cordis 插件（锁死 TS 生态且不隔离进程）；将 Gmail 轮询业务塞进 `packages/channels`（与 `SPEC.md` 通道职责混淆）；仅在开发者文档中写协议而不随包提供 Agent Skill（导致用户发 SDK 文档时 Agent 不知道输出格式与自测要求）。
- **风险与缓解**：插件崩溃或孤儿进程 -> 独立进程组（Unix detached group / Windows Job Object）随节点/停用/删除/更新有界终止，异常退出指数退避并上报状态。自定义 SDK 监听凭据按用户 Q6 裁决：一期不在聊天确认卡建设通用第三方 SDK 凭据安全输入体系，可先由用户直接告知或常规本地配置（设置页编辑态仍保留基础的节点加密注入凭据选项）。

### 4. Gmail 采用 Google OAuth 2.0 + 节点增量游标监听，故障跃迁时向所有者私聊发送去重主动提醒
- **理由**：自托管部署只需在 IM 配置 Google OAuth Client 环境变量，Refresh Token 经 X25519 封存下发节点，断网恢复靠 `historyId` 断点续拉；同时为解决“用户长期不打开设置页导致授权过期静默漏信”的风险，IM 在收到首次跃迁至 `auth_expired` 或持续退避失败的状态上报时，向所有者 1-on-1 原生私聊发送一条去重系统提醒（附 `/settings/agents/:agentId?view=events` 直达入口），同一故障恢复前不重复打扰。
- **拒绝备选**：强制 GCP Pub/Sub（个人自托管配置门槛过高）；仅在设置页被动展示故障条（用户不开设置页就会持续漏收邮件）。
- **风险与缓解**：`historyId` 长期离线返回 404 -> 自动重置至当前基线并记录诊断，不回放整箱旧信；`invalid_grant` 立即停轮询并触发上述私聊提醒。

### 5. 独立 `EventInboxStore` + 四路轻量未读摘要注入 + `external_event` fail-closed 安全边界
- **理由**：① 将未读静默外部事件摘要显式接入全部四条主动消费路径：`schedule`（扩展 `ProactiveSyncObservationsResult.unread_events`，`unread_conversations.length > 0 || unread_events.total > 0` 即注入）、`proactive_review` 与 `proactive_nightly`（`ProactiveCoordinator.submitWake()` 按需拼接 1 行未读计数，且允许无聊天日有未读外部事件触发开启主动筹划 PA 的当夜 `proactive_nightly`，但不触发额外日间 `proactive_review`）、`heartbeat`（`Heartbeat.evaluate()` 将未读摘要拼入 `intent.content`）。② `external_event` 唤醒与派生 Worker 在 `NanoApproval.route()` / `escalate()` / `bindWorker()` 强制 **fail-closed**，**禁止适用 `unattendedFallback === 'allow'`**；`ApprovalSources.humanInputs()` 严格排除 `external_event`。
- **拒绝备选**：塞进聊天 `InboxStore`；仅归入普通 `unattended` 路由（在 `unattendedFallback === 'allow'` 配置下会放行外部事件诱导的敏感工具）。
- **风险与缓解**：缓存前缀抖动 -> 固定外部事件安全指导仅注册在 `mode === 'global'` 根会话系统前缀，动态未读计数只追加在当轮消息尾部，0 未读时零注入。

### 6. 对话协助接入采用「DSH 侧回合硬拒 + 服务端 `source_message_id` 主人核验 + 宿主受控私聊确认卡」（支持 Gmail、Webhook 与 Agent 自建 `local_plugin`）
- **理由**：彻底封堵外部事件回合与群聊第三方诱导——① `propose_event_source` 在 `packages/dsh-integration` 的 `execute` 内直接检查当前回合是否含 `external_event` 输入，含则本地硬拒；② 工具必传主人原始消息 `source_message_id`；③ 节点通过 WS 帧 `event_source.proposal.create` 发往 IM `EventSourceProposals`（仿 `WorkerPermissionCards`），服务端校验 `source_message_id` 确为 `owner_id` 发出后，仅向 `owner_id` 与该 Agent 的 1-on-1 原生私聊写入带 `ChatMessage.event_source_proposals` 的宿主受控卡片（支持 `gmail`、`webhook` 以及 Agent 编写好本地监听脚本后的 `local_plugin`；其中 `local_plugin` 卡片展示的 `command`/`args`/`cwd` 必须由服务端直接从校验通过的 `draft` 确定性派生，杜绝展示文案与实际执行命令漂移，且按 Q6 裁决拒绝聊天 `local_plugin` 提案携带凭据字段、卡片一期不内置通用第三方 SDK 凭据输入表单）；确认/取消后同步更新消息并广播终态，Web 在聊天页确认 Webhook 时直接弹出共用一次性令牌弹窗，确认 `local_plugin` 立即下发 `event_source.reconcile` 启动脚本，iOS 聊天流渲染清晰降级卡（可取消或跳 Web 确认）。
- **拒绝备选**：仅在 Node 侧拦截（`ProductBridge.call` 不传回合来源，无法得知是否 `external_event` 回合）；复用自由文本 OpenUI 卡片（无法保证宿主受控终态与一次性令牌安全弹窗）；在一期将通用第三方 SDK 安全凭据采集强绑定到聊天确认卡（范围过大，延后为独立议题）。

### 7. 按 `M1-event-sources-core` + `M2-gmail-event-source` 顺序实施并在同一 unit PR 内合入
- **理由**：M1 零外部 OAuth 依赖即可完整真栈验收通用底座、Webhook、本地子进程监听、安全唤醒与 Web/iOS 管理体验；M2 在其上叠加 Gmail OAuth 与增量监听；两者同属本 unit 并在同一 PR 内合入 `develop`，使 `scripts/check_platform_parity.py` 的五端 `native-sync` 校验天然一致无断层。

## 接口与数据流

### 1. IM 服务端持久化表（`apps/im-server/src/schema.sql`）

- `event_source_manifest_heads(node_id PRIMARY KEY, owner_id, manifest_revision, applied_manifest_revision, last_apply_error_json, updated_at)`
- `agent_event_sources(source_id PRIMARY KEY, owner_id, agent_id, node_id, space_id, source_type CHECK('webhook'|'local_plugin'|'gmail'), display_name, enabled, config_json, secret_envelope_json, secret_key_id, secret_revision, webhook_token_hash, webhook_token_salt, webhook_token_preview, source_revision, created_at, updated_at)` — 多实例，无 `(agent_id, source_type)` 唯一约束。
- `agent_event_source_removals(source_id PRIMARY KEY, owner_id, agent_id, node_id, removal_token, deletion_manifest_revision, apply_state, expires_at)`
- `agent_event_source_status(source_id PRIMARY KEY, owner_id, agent_id, node_id, observed_revision, runtime_incarnation, status_sequence, runtime_state CHECK('running'|'disabled'|'auth_expired'|'error'|'starting'), error_code, error_message, last_activity_at, last_alert_key, rejected_count, last_rejected_at, updated_at)`（含故障提醒去重键 `last_alert_key` 与 Webhook 边缘脱敏拒绝计数 `rejected_count`/`last_rejected_at`）。
- `agent_event_deliveries(delivery_id PRIMARY KEY, source_id, owner_id, agent_id, node_id, lifecycle_revision, external_event_id, delivery_mode CHECK('silent_inbox'|'immediate_wake'), title, summary, payload_json, occurred_at, status CHECK('queued'|'acked'|'dropped_disabled'|'expired'), attempts, next_retry_at, created_at, acked_at, UNIQUE(source_id, external_event_id))`
- `agent_event_recent(id PRIMARY KEY, source_id, owner_id, agent_id, external_event_id, delivery_mode, title, summary, outcome, occurred_at, UNIQUE(source_id, external_event_id))` — 每源最多保留最近 50 条摘要。
- `event_source_proposals(proposal_id PRIMARY KEY, request_key, owner_id, agent_id, conversation_id, message_id, source_message_id, action CHECK('create'|'update'|'disable'|'delete'), target_source_id, draft_json, status CHECK('pending'|'confirmed'|'cancelled'|'expired'), expires_at, created_at, resolved_at, UNIQUE(agent_id, request_key))`
- `oauth_pending_states(state_hash PRIMARY KEY, owner_id, agent_id, source_id, provider, redirect_origin, expires_at, used_at)`（M2）。

### 2. IM HTTP / Webhook / OAuth 接口（`apps/im-server/src/event-sources.ts` & `event-source-proposals.ts`）

- **所有者管理接口**（`authenticateRequest` + `requireAgentProfile(owner_id)` + `profile.work_mode === 'global'`（否则 `409 event_sources_require_global_mode`）+ `canAccessSpace` + `agent_deletions`；写操作校验 `requireSettingsNodeOnline` 与 `source_revision` 乐观并发）：
  - `GET /im/v1/agents/:agent_id/event-sources` -> `{ sources: EventSourceView[], removals, recent_by_source, capabilities: { gmail_oauth_configured: boolean } }`（无明文令牌或密文信封）。
  - `GET /im/v1/agents/:agent_id/event-sources/:source_id/recent` -> 查询单个事件源最近已脱敏事件摘要列表。
  - `POST /im/v1/agents/:agent_id/event-sources` -> 创建事件源；`webhook` 仅在本次 `201` 附带一次性 `{ endpoint_url, webhook_token }`。
  - `PUT /im/v1/agents/:agent_id/event-sources/:source_id` -> 更新名称、启停、过滤/结构化命令参数或节点注入凭据（`secret_mode: 'keep' | 'replace'`；不可变更 `source_type`）。
  - `DELETE /im/v1/agents/:agent_id/event-sources/:source_id` -> 写 tombstone 并下发 `event_source.reconcile`，不删除聊天历史。
  - `POST /im/v1/agents/:agent_id/event-sources/:source_id/rotate-token` -> 立即作废旧 Webhook 令牌并返回新一次性明文令牌。
  - `POST /im/v1/agents/:agent_id/event-sources/:source_id/retry` -> 经 `nodeCommands` RPC（`node.event_source.retry`）触发节点立即重试异常监听源。
  - `POST /im/v1/event-source-proposals/:proposal_id/confirm` / `cancel` -> 校验归属 `owner_id` 且 `status === 'pending'` 未过期；确认 Webhook 返回 `{ proposal, source, endpoint_url, webhook_token }` 供聊天页弹一次性令牌弹窗；确认 Gmail 返回 `{ proposal, source, oauth_start_url }`；确认 `local_plugin` 直接写入结构化 `{ command, args, cwd }` 配置并下发 `event_source.reconcile` 启动受管子进程；终态回写 `ChatMessage.event_source_proposals` 并参照 `WorkerPermissionCards` 广播既有 `message.completed`（携带完整更新后的 `ChatMessage`）、新增 `event_source.proposal.resolved` 与 `agent.event_source.status_changed`（Web `chat-stream-reducer.ts` 与 iOS 聊天流 reducer 显式合并更新 `event_source_proposals`）。
- **公网受权 Webhook 入口**（`{ config: { selfManagedAuth: true } }`，按 `source_id` + IP 限流，最大请求体 64 KiB）：
  - `POST /hooks/events/:source_id`
  - 鉴权：`Authorization: Bearer <token>` 常量时间核对 `webhook_token_hash`，且源须 `enabled=1`、未删除、所属 Agent 为 `global`；失败返回 `401`/`403` 并仅累加脱敏的 `rejected_count` / `last_rejected_at`。
  - 生命周期校验：读取 `state = lifecycle(db, agentId)`；若 `state.desired !== 'enabled'` 返回 `409 agent_disabled` 不入队；否则以 `lifecycle_revision = state.revision` 幂等写入 `agent_event_deliveries` + `agent_event_recent` 并唤醒 `EventDelivery` 排空。
- **Google OAuth 2.0 入口（M2）**：
  - `POST /im/v1/agents/:agent_id/event-sources/:source_id/oauth/gmail/start` -> 若服务端未配置 OAuth Client 返回 `503 gmail_oauth_not_configured`；否则签发防重放 `state` 返回授权 URL（仅申请只读 `gmail.readonly` + `access_type=offline&prompt=consent`）。
  - `GET /oauth/gmail/callback`（`{ config: { selfManagedAuth: true } }`）-> 校验一次性 `state`、换取 `refresh_token` 与邮箱地址、用 `node_credential_keys` X25519 封装写入 `secret_envelope_json`、推进 `manifest_revision` 下发 `event_source.reconcile`，重定向回 `/settings/agents/:agent_id?view=events&oauth=connected`。

### 3. IM <-> Node 中继协议、提案协议与本地插件协议

- **WS 中继帧（`packages/product-contracts/src/event-sources.ts`）**：
  - IM -> Node：`event_source.reconcile`、`event.delivery`（含 `delivery_id`, `lifecycle_revision`, `source_id`, `agent_id`, `external_event_id`, `delivery_mode`, `title`, `summary`, `payload`, `occurred_at`）。
  - Node -> IM：`event_source.reconcile.result`、`event_source.status`（IM 在 `runtime_state` 首次跃迁为 `auth_expired` 或连续退避超阈值进入持续 `error` 且 `alertKey !== last_alert_key` 时，向 owner 1-on-1 私聊发送去重系统故障提醒并更新 `last_alert_key`，恢复 `running` 后清空 `last_alert_key`）、`event.delivery.ack`（`delivery_id`, `outcome: 'accepted' | 'deduped' | 'dropped_disabled'`）、`event.recent_report`、`event_source.proposal.create`（含 `agent_id`, `node_epoch`, `request_key`, `source_message_id`, `action`, `target_source_id`, `draft`, `expires_at`，IM 侧 `EventSourceProposals.create()` 按 `WorkerPermissionCards` 同等校验并返回 `ChatStreamReceipt`）。
  - `ChatMessage` 扩展（`packages/product-contracts/src/chat.ts`）：新增宿主受控字段 `event_source_proposals?: ChatEventSourceProposal[]`（含 `proposal_id`, `action`, `source_type`, `display_name`, `summary_items`, `status`, `expires_at`）。
  - `nodeCommands` RPC（`packages/product-contracts/src/node-rpc.ts`）：新增 `node.event_source.retry`。
  - IM -> Owner Browser / iOS WS：`agent.event_source.status_changed`、既有 `message.completed`（携带完整更新后的 `ChatMessage`）与新增 `event_source.proposal.resolved`（同步确认卡终态，Web `chat-stream-reducer.ts` 与 iOS 聊天流 reducer 显式合并 `event_source_proposals`）。
- **节点受管本地监听子进程协议（`apps/node/src/event-plugin-host.ts`）**：
  - 配置结构：`{ command: string, args: string[], cwd?: string }`，以 `shell: false` 启动（仅对 `command`/`cwd` 显式展开前导 `~`），独立进程组（Unix `detached` 进程组 / Windows Job Object），通过环境变量注入 `NANO_EVENT_SOURCE_ID`、`NANO_AGENT_ID`、`NANO_EVENT_STATE_DIR` 及解密后的用户凭据键值。
  - `stdout` NDJSON 行（单行上限 64 KiB，单源速率限流）：`type: "event" | "heartbeat" | "error"`；非 JSON 行仅写受限诊断日志不崩溃宿主。
  - 节点生命周期完整接线（`apps/node/src/main.ts`）：
    - 启动顺序：`managedEventSources.start()` 在 `relay.start()` 之前从本地密文 SQLite 恢复（离线自治）；
    - `NodeAgentLifecycle.cancel(agentId)`（停用）：停止该 Agent 全部监听源并清空/归档 `EventInboxStore` 未唤醒水位；
    - `NodeAgentLifecycle.start(agentId)`（重新启用）：从当前游标重新启动已启用监听源（不补跑停用期事件）；
    - `NodeAgentDeletions.finalize(agentId)`（永久删除）：调用 `managedEventSources.purgeAgent(agentId)` 与 `eventInbox.purgeAgent(agentId)`；
    - `NodeUpdater.prepare` 与 `stop()`（更新/退出）：异步有界终止全部监听子进程组（5s 超时强杀，零孤儿进程）。

### 4. 主流程时序图（公网推送 / 本地监听 / 对话确认）

```mermaid
sequenceDiagram
  autonumber
  actor User as 用户 / 外部系统
  participant IM as apps/im-server
  participant Node as apps/node + PA
  participant Inbox as EventInboxStore
  participant DSH as DSH Runtime (Global Agent)

  rect rgb(248, 245, 254)
    Note over User,DSH: 路径 A：公网 Webhook 推送与节点本地监听双轨投递
    User->>IM: POST /hooks/events/:source_id (Bearer Token + external_event_id)
    IM->>IM: 校验令牌摘要 + 限流 + 检查 desired==enabled 与 lifecycle_revision + 写队列
    IM-->>User: 202 Accepted (deduped?)
    IM->>Node: WS event.delivery (节点离线则上线后按代际补投)
    Node->>Inbox: 校验 lifecycleAllows + 按 (source_id, external_event_id) 幂等入箱
    Node-->>IM: WS event.delivery.ack
    alt delivery == immediate_wake
      Node->>DSH: session.submit(mode=steer, channel=external_event, 不可信来源标注)
      DSH->>DSH: fail-closed 审批 (禁 allow 回退) & 禁调 propose_event_source
    else delivery == silent_inbox
      Note over Inbox,DSH: 不唤醒；追问调 events 工具，或四路主动同步获 1 行未读摘要
    end
  end

  rect rgb(245, 250, 247)
    Note over User,DSH: 路径 B：对话协助接入（DSH 回合拦 + 服务端主人核验 + 私聊受控卡）
    User->>DSH: 私聊提出“帮我接 Gmail / 建快捷指令推送”
    DSH->>DSH: 校验本轮不含 external_event 输入，否则本地直接拒绝
    DSH->>Node: product.call(propose_event_source, source_message_id, draft)
    Node->>IM: WS event_source.proposal.create
    IM->>IM: 核验 source_message_id 属 owner_id + 写 1-on-1 主人私聊受控卡
    IM-->>User: 聊天呈现确认卡 (Web 可确认 / iOS 降级可取消或跳 Web)
    User->>IM: 点击确认 (POST .../confirm) / 完成 Google OAuth
    IM-->>User: 广播终态 (Webhook 在聊天页弹一次性令牌弹窗)
    IM->>Node: WS event_source.reconcile (加密信封)
    Node-->>IM: WS event_source.status (running)
  end
```

### 5. Agent Context 影响与消费生命周期

本 unit 新增模型可见工具、四路静默未读摘要注入与 `external_event` 不可信唤醒通道，完整 Context 设计如下：

- **Consumer（受影响消费者）**：
  1. `mode === 'global'` 根会话（PA 与普通全局数字员工）：消费 `events` 工具、`propose_event_source` 工具、四路主动同步的 1 行未读摘要，以及 `external_event` 及时唤醒输入。`single_thread` 与普通 subagent 不挂载上述工具与系统提示词。
  2. 工具审批分类器（`NanoApproval.route` / `escalate` / `bindWorker`、`ApprovalSources`）、Task 执行守卫（`task-execution.ts`）与 PA 外发披露审核器（`reviewPersonal`）：消费带 `external_event` 标识的不可信来源。
- **Context Lifecycle（产生 → 注入 → 消费 → 更新 → 恢复）**：
  1. **产生与入箱**：事件经插件源级过滤与公共层 `(source_id, external_event_id)` 幂等后写入节点 `EventInboxStore`（状态 `unread`）。
  2. **静默入箱四路消费（完整接线，与 `origin/develop` 代码严格对齐）**：
     - **`schedule` 定时回合**：扩展 `ProactiveSyncObservationsResult` 增加 `unread_events?: { total: number; by_source: { source_id: string; display_name: string; count: number }[] }`；修改 `packages/dsh-integration/src/index.ts` `schedule` pre-step 钩子，条件改为 `unread_conversations.length > 0 || (unread_events?.total ?? 0) > 0`，并在 `schedule-observation-sync` 消息尾部追加 1 行未读外部事件摘要；
     - **`proactive_review` 与 `proactive_nightly`**：`ProactiveCoordinator.submitWake()` 查询 `eventInbox.unreadSummary(agentId)`，当 `total > 0` 时在 `renderProactiveReviewWake` / `renderProactiveNightlyWake` 尾部拼接同一 1 行摘要；并且 `ProactiveCoordinator.tickAgent()` 放宽 `lastActivitySeq <= 0` 的早退条件，在 `03:00–06:00` 夜间窗口内，只要 `eventInbox.hasUnreviewedNightlyEvents(agentId, state.lastNightlyCycle)` 为真，即使当日（乃至全新 PA 至今）零聊天活动也允许触发该夜 1 次 `proactive_nightly`（`proactive_review` 仍仅响应聊天活动，保证静默入箱绝不触发额外日间唤醒）；
     - **`heartbeat` 心跳回合**：在 `Heartbeat.evaluate()` 增加面向所有 `global` Agent 的专用未读外部事件摘要读取回调（不依赖仅限 PA 的 `admit()` 内 `beforeAdmit`），当 `total > 0` 时将其拼入 `intent.content` 尾部；
     - **随时按需拉取与只读状态自查**：用户对话询问时，Agent 调用 `events(action: 'list' | 'read' | 'ack' | 'sources')`——其中 `list`/`read`/`ack` 用于拉取与确认外部事件（单次上限 20 条、8000 字符截断；`ack` 与 DSH 持久 `tool/result` 提交对齐防中断丢读）；`sources` 为只读诊断查询，返回本 Agent 已挂载事件源的 `{ source_id, display_name, source_type, enabled, runtime_state, last_activity_at, error_code, error_message }` 脱敏摘要（绝不返回任何令牌、密文或注入凭据），供 Agent 核实自己编写的本地监听是否顺利启动并在报错时排查修复；
     - **随包研发 Skill 按需加载与五处 `global`-only 门禁**：`packages/personal-assistant/assets/skills/nano-event-source-development/` 随 `installBuiltinSkills` 安装，并严格复用 `nano-proactive-care` 的 5 处门禁接线（`packages/dsh-integration/src/capabilities.ts` 根会话过滤与 subagent 禁用、`apps/node/src/capabilities.ts` 目录与默认配置过滤、`apps/im-server/src/agent-creation.ts` 默认列表过滤、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx` 与 `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift` 创建/配置页过滤），确保仅向 `global` 模式根会话默认可发现（不泄漏给 `single_thread` 或 subagent，显式 Skill 选择继续生效）；`propose_event_source` 工具描述仅简洁提示编写自定义本地监听时可加载 `nano-event-source-development`，详尽 NDJSON 协议、游标目录 `NANO_EVENT_STATE_DIR` 与 dry-run 自测指南按需读取，不膨胀常驻系统提示词前缀。
  3. **及时唤醒与 Work 投影**：`immediate_wake` 通过 `session.submit(mode: 'steer', source: { kind: 'system', actorId, channel: 'external_event', messageId: 'event-wake:<agentId>:<seq>' })` 注入简短包裹消息（仅元信息 + 摘要 + `event_id`，超长正文按需 `events(action: 'read')` 读取）；`packages/personal-assistant/src/store.ts`（`NodeStore.runtimeInput`）与 `packages/dsh-integration/src/task-execution.ts` 显式识别 `external_event` 为非真人系统输入，正常投影至 Agent Work 轨迹且不赋予真人任务控制权。
  4. **审批与禁止自改事件源**：
     - `NanoApproval.route()` 将含 `external_event` 输入的回合标为独立 fail-closed 不可信路由（或带 `untrustedExternalEvent: true` 标记）；`escalate()` 与 `bindWorker()`（覆盖派生外部 CLI Worker）对该标记**严禁适用 `unattendedFallback === 'allow'`**，一律拒绝或退回 Agent 汇报主人；
     - `ApprovalSources.history()` 为 `external_event` 附加专门不可信外部事件政策声明，`ApprovalSources.humanInputs()` 与 PA 披露审核严格排除其正文；
     - `propose_event_source` 在 `packages/dsh-integration` 的 `execute` 中检查当前回合历史，凡包含 `external_event` 输入直接本地硬拒；在 `NanoApproval.review()` 中参照 `personal_sources`（`approval.ts:190`）对非 `external_event` 根回合显式放行 `propose_event_source`（因该工具仅生成待主人显式点击确认的受控提案卡，不直接落库或产生外部副作用，避免 `global` 模式关闭 Auto 时被 `return_to_agent` 永久拒掉；若在 `external_event` 回合仍双重拒绝），且 `ToolReferences`（`tool-references.ts` `SUPPORTED_METHODS`）自动将 8 位短消息引用展开为完整 IM `source_message_id` UUID 供服务端核验。
- **模型可见 Before / After**：

| 观察点 | Before（`origin/develop` `3094f935c`） | After（本 unit） |
|---|---|---|
| 工具面 | `single_thread` / `global` 均无外部事件工具 | 仅 `mode === 'global'` 根会话新增固定短工具 `events`（`safeTools`，含只读 `sources` 状态/报错自查）与 `propose_event_source`（支持 `gmail`/`webhook`/`local_plugin` 待确认提案卡，参照 `personal_sources` 在非 `external_event` 根回合经 `NanoApproval.review()` 显式放行，并在 `external_event` 回合由 DSH `execute` + `NanoApproval` 双重硬拒 + IM 核验 `source_message_id`；两工具均登记于 `fixedTools` 与 subagent 禁用列表），并随包提供 `nano-event-source-development` Skill 按需加载 |
| 主动复盘/心跳/定时同步 | 仅 `schedule` 且仅在 `unread_conversations.length > 0` 时注入聊天未读 | `schedule`、`proactive_review`、`proactive_nightly`、`heartbeat` 四路均在 `unread_events.total > 0` 时尾部追加 1 行未读计数摘要（0 条零注入）；无聊天日有未读外部事件亦可进入开启主动筹划 PA 的当夜 `proactive_nightly` |
| 审批与 PA 披露 Transcript | `unattended` 在 `unattendedFallback === 'allow'` 时自动放行受审工具 | `external_event` 回合及其 `bindWorker` 派生 Worker 强制 fail-closed，绝不走 `unattendedFallback === 'allow'`，永不进入 `humanInputs()` |
| 缓存前缀稳定性 | 根会话固定系统前缀 | 固定外部事件安全指导仅挂于 `mode === 'global'` 根会话前缀（不注入 `single_thread` / subagent），事件动态内容仅落尾部，通过 `.agents/skills/verify-context-cache-prefix/SKILL.md` 验证前缀稳定 |

- **Validation（Context 专项验证）**：
  - 单元测试覆盖：`propose_event_source` 在 DSH 侧硬拒 `external_event` 回合与 IM 侧拒非主人 `source_message_id`；`NanoApproval.escalate()` / `bindWorker()` 在 `unattendedFallback === 'allow'` 下仍拦截 `external_event` 敏感调用；四路主动同步在 `0` 与 `>0` 未读事件及零聊天日夜间筹划的精确行为；缓存前缀不变性检查。
  - 隔离真栈 + LLM 日志验证：验证提示注入邮件唤醒 PA 后不越权外发、不弹伪造确认卡；验证普通账单静默入箱零日间唤醒，后续追问与复盘准确读取。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 在 `global` 模式 Agent 详情页连续画布下，如何与现有 `外部通道`、`插件` 并列组织多实例 `事件源`（期望配置 vs 运行状态、自然语言故障提示与折叠技术诊断、编辑态锁定类型与凭据 keep/replace、离线全写操作禁用）；
  2. 对话协助接入如何在 1-on-1 主人私聊内清晰呈现确认卡（待确认 / 已确认 / 已取消终态）并共用一次性 Webhook 令牌弹窗而不污染聊天正文。
- **原型入口**：[`prototype.html`](prototype.html)（含设置页 4 状态、三类型添加弹窗、编辑态凭据保留/替换、设置页与聊天页共用一次性令牌弹窗，以及聊天确认卡三终态）。
- **用户目标与体验方案**：
  - **Web / Desktop（共享）**：`/settings/agents/:agentId?view=events`（仅 `global` 模式展示）集中管理所有事件源与近期记录；私聊确认卡确认后直接生效（Webhook 弹一次性令牌弹窗、Gmail 跳 OAuth 授权）。
  - **iOS 原生（跳过 HTML 原型）**：在 `PersonalAgentManagementView.swift` 与 `AgentsView.swift`（按 `workMode == "global"`）新增 `AgentEventSourcesView.swift`，支持列表、状态/授权失效提示、近期事件与启停删除，首次 OAuth/本地监听引导至 Web/Desktop；原生聊天流对 `event_source_proposals` 卡片做结构化降级展示（支持直接取消或引导去 Web/Desktop 确认）。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/settings/agents/:agentId`（`agent-detail-page.tsx`, `agent-settings.css`） | 连续白底画布、2px 紫线水平页签栏、`work` 页签按 `work_mode === 'global'` 条件显示、离线横幅 `.im-settings-availability` | 沿用连续画布密度、全局模式页签门禁与离线只读保护 | 仅在 `work_mode === 'global'` 的 `外部通道` 与 `Skills` 之间新增 `事件源` 页签，离线时同步禁用新增、对话协助入口与全部行内变更 |
| `AgentChannelsPanel`（`agent-channels-panel.tsx`） | 期望配置与运行状态分离、编辑态凭据 `keep`/`replace` 不回显明文、删除确认与冲突提示 | 沿用诚实状态与凭据隔离体验，扩展为多实例 + 近期事件折叠流 + 可折叠技术诊断 | 每源展示自然语言故障提示（技术错误码收进折叠诊断）、近期事件（`及时唤醒`/`静默入箱`）与编辑态锁定类型 + 凭据保留/替换 |
| 私聊宿主受控卡片（`permission-card.tsx`, `worker-permission-cards.ts`） | 1-on-1 主人私聊宿主受控审批卡与终态实时同步 | 沿用宿主权威卡片模型，防止外部内容或群聊第三方伪造确认入口 | 新增 `EventSourceProposalCard`（绑定 `ChatMessage.event_source_proposals`），确认 Webhook 直接在聊天页弹出共用一次性令牌弹窗 |
| iOS 入口（`PersonalAgentManagementView.swift`, `AgentsView.swift`, `AgentChannelsView.swift`） | PA 管理页与 `AgentsView.swift` 挂载 `AgentChannelsView`，支持原生查看/启停/删除并将复杂绑定引导至 Web | 沿用真实代码挂载点与双端务实分工 | 新增 `AgentEventSourcesView.swift` 挂于 `PersonalAgentManagementView` 与 `AgentsView`（`workMode == "global"`），聊天流补充提案卡降级视图 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| Agent 详情页 `事件源` 页签列表、健康状态、空态与近期事件区分（`及时唤醒` / `静默入箱`） | `must-match` | Web `/settings/agents/:agentId?view=events`（仅 `global` 模式） | Desktop 1280px & Mobile 390px；正常多源态、空态 | M1-R1, M1-R2, M1-W5 |
| 节点离线顶部横幅与全量写操作禁用（含「+ 添加事件源」、「去聊天让助手协助接入」及行内操作） | `must-match` | Web `/settings/agents/:agentId?view=events` | Desktop 1280px；节点离线态 | M1-R2, M1-W5 |
| 三类型添加弹窗、编辑态（锁定来源类型 + 本地监听凭据留空保留/显式替换）与结构化命令参数 | `must-match` | Web `/settings/agents/:agentId?view=events` | Desktop 1280px；新建三类源 & 编辑本地监听 | M1-R2, M1-R4, M1-W5 |
| Webhook 一次性令牌弹窗（关闭不回显、支持轮换，设置页新建/轮换与聊天确认卡确认后共用） | `must-match` | Web `/settings/agents/:agentId?view=events` & `/chat/:conversationId` | Desktop 1280px；设置页与聊天页双入口 | M1-R2, M1-R4, M1-W5 |
| 对话内宿主受控「事件源接入确认卡」（支持 Gmail、Webhook 与 Agent 自建 `local_plugin` 展示启动命令/参数/工作目录；安全边界说明、待确认 / 已确认 / 已取消终态实时同步） | `must-match` | Web 私聊 `/chat/:conversationId` | Desktop 1280px & Mobile 390px；三类型与三终态 | M1-R2, M1-R4, M1-W5, M2-R1 |
| Gmail 授权失效自然语言诊断条（含可折叠技术详情）与「重新授权 Gmail」直达操作 | `must-match` | Web `/settings/agents/:agentId?view=events` | Desktop 1280px；`auth_expired` 异常态 | M2-R2, M2-W3 |
| iOS 原生事件源列表、近期事件、启停删除与聊天提案卡降级呈现 | `may-adapt` | iOS `AgentEventSourcesView.swift` & 原生聊天消息视图 | Xcode / Swift 编译、契约单测及 iOS 模拟器关键流程实测（遵循 `AgentChannelsView` 方案） | M1-R6, M1-W6 |
| 顶部 `.demo-chrome` 演示条与背景页签 | `out-of-scope` | 仅原型展示（真实产品渲染原有 Agent 详情页其他页签） | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**：已通过本机 Google Chrome + Playwright 无头渲染并人工视觉核对全部 19 张截图（覆盖 Desktop `1280px` 16 态 + Narrow `390px` 3 态，含三类型新建表单、编辑态凭据保留/替换、设置页与聊天页共用一次性令牌弹窗、Gmail/Webhook/自定义 SDK 本地监听三类聊天确认卡及终态与离线全禁用态），完整记录见 [`evidence/prototype-walkthrough.md`](evidence/prototype-walkthrough.md)，截图位于仓外目录 `.../scratch/prototype-screens/`。
- **体验判断与修正摘要**：先后修正了演示控件混入聊天头、390px 折叠标题折行、`.demo-chrome` sticky 导致整页截图叠印截断、工程术语（`historyId`/`invalid_grant`/`exit code 1`/`X25519`）泄露、离线态对话入口未禁用及编辑态凭据保留缺失等 6 项体验问题，复拍确认零控制台错误、零横向溢出、单帧完整清晰。
- **未验证项**：真实后端 API、WS 实时状态/提案终态广播、Google OAuth 真实回调跳转及 iOS 原生模拟器布局手势留待实施与 Gate 4 验收。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明/验证投影 |
|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend` 在 `global` 模式 Agent 详情页新增 `events` 页签、三类型 CRUD/编辑凭据保留与一次性令牌弹窗、Gmail 授权/重连入口、WS 状态刷新及聊天宿主受控确认卡（含聊天页弹一次性令牌）；M1/M2 在同一 PR 中交付并通过前端测试、构建及真实浏览器多视口走查验证（M1-R1/R2/W5, M2-R1/R2/W3） |
| `Desktop (macOS)` | `shared` | 桌面主界面通过共享 WebView 加载 Web IM 前端，直接复用 `events` 页签、一次性令牌弹窗与聊天确认卡，不引入新的桌面原生 IPC 或托盘入口；共享链路在 Web 验收 |
| `Desktop (Windows)` | `shared` | 同 `Desktop (macOS)`，主界面通过共享 WebView 复用 Web IM 完整事件源管理与对话确认体验；无需新增 Windows 专属桌面壳能力 |
| `iOS` | `native-sync` | 原生 SwiftUI 客户端新增 `AgentEventSourcesView.swift`（挂于 `PersonalAgentManagementView.swift` 与 `AgentsView.swift`，按 `workMode == "global"` 展示，提前覆盖 `webhook`/`local_plugin`/`gmail` 及 `auth_expired` 状态展示与 Web 重连引导），并在原生聊天消息视图支持 `event_source_proposals` 降级卡片（可取消或引导至 Web/Desktop）；M1+M2 同 PR 交付，通过 Swift 编译、契约测试及 iOS 模拟器导航/列表/卡片实测验证（M1-R6/W6） |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node`、`packages/personal-assistant`、`packages/channels`（仅 `ChannelKey` 信封扩展）、`packages/dsh-integration` 新增多实例加密事件源调和、跨平台结构化命令子进程宿主（Unix 进程组 / Windows Job Object）、独立 `EventInboxStore`、四路未读摘要、fail-closed 安全唤醒与 M2 内置 Gmail 驱动；在 M1/M2 通过跨平台单测、架构边界测试、缓存前缀检查与隔离真栈 E2E 验证（M1-R3/R4/R5/W1-W4, M2-R1/R2/W1-W2） |

## 本次审查安排

按实际风险与共享现场合并为 2 个独立审查编组（不重复起栈）：

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：代码正确性、安全边界与 Agent Context 审查** | ① 多实例事件源、`global` 模式与 `owner_id` 门禁、公网 Webhook 鉴权/限流/代际中继、结构化子进程回收、Gmail 增量监听与故障主动提醒是否无回归，delta-spec 是否与实现一致？<br>② `external_event` 是否强制 fail-closed（禁 `unattendedFallback === 'allow'`）且在 DSH 侧硬拒 `propose_event_source`；四路静默未读摘要与缓存前缀稳定性是否成立？ | `change-code-review` + `agent-context-review`（全量交付 Gate 4） | 审查 M1+M2 同 PR 完整 diff、`tests/contract/test_runtime_dependency_contract.py`、单测/契约测试、`.agents/skills/verify-context-cache-prefix/SKILL.md` 检查、实际发往模型的脱敏 Context/LLM 日志与 `specs/` delta-spec 校对 |
| **组 2：前端体验与真实产品旅程验收** | ① Web `events` 页签与私聊确认卡（含聊天页一次性令牌弹窗与编辑态凭据保留）是否兑现用户目标与全部原型 `must-match`？<br>② iOS 原生 `AgentEventSourcesView` 与聊天提案降级卡的实际布局与导航交互是否达标？<br>③ 从真实入口端到端验证空间隔离、Webhook 与断线补投/停用清队、本地子进程监听与重启恢复、Gmail（mock OAuth+API）三态分流/故障主动私聊提醒/重连、提示注入防护是否成立？ | `frontend-experience-review` + `product-journey-review`（全量交付 Gate 4） | 共用单套 `./scripts/e2e-up.sh` 隔离真栈（含本地 mock Google OAuth+Gmail HTTP 替身与真实浏览器 Playwright 驱动），复用 M1/M2 构建产物；iOS 在本机 Xcode Simulator 实测新原生视图与聊天降级卡（若审查环境无 Xcode Simulator 则按规范明示 iOS 视觉未实测缺口，不以单测冒充体验 pass） |

## 契约层增量 (delta-spec)

- `gateway` 入口索引：[`specs/gateway/spec.md`](specs/gateway/spec.md)（新增 `Event Sources` canonical area 索引行）
- `gateway` 事件源契约：[`specs/gateway/event-sources.md`](specs/gateway/event-sources.md)（新增 area：`global` 模式限定、多实例密文同步与离线自治、结构化本地监听子进程、独立 Event Inbox 与四路静默消费、fail-closed 审批与 DSH 侧禁止自改事件源、内置 Gmail 增量监听）
- `im` Agent 与节点管理：[`specs/im/agents-nodes.md`](specs/im/agents-nodes.md)（新增 `global` 模式与 `owner_id` 边界、多实例事件源管理、故障主动私聊提醒、公网受权 Webhook 与脱敏拒绝统计、核验 `source_message_id` 的 1-on-1 私聊确认卡、Gmail OAuth 2.0 回调）
- `im` 中继协议：[`specs/im/gateway-relay.md`](specs/im/gateway-relay.md)（新增事件源调和帧、提案发布帧 `event_source.proposal.create` 与带 `lifecycle_revision` 代际校验/停用清队的公网事件持久投递）
- `im` iOS 客户端：[`specs/im/ios-client.md`](specs/im/ios-client.md)（新增 iOS 原生全局模式 Agent 事件源视图与私聊提案卡降级呈现）

## 风险与回退

- **公网 Webhook 滥用或令牌配置失误**：按 `source_id` + IP 限流、64 KiB 请求体上限、常量时间摘要校验、脱敏拒绝统计助排障、一键轮换/停用隔离单源；必要时可在 IM 服务端关闭公网 Webhook 路由开关止血，不影响节点本地监听与既有聊天。
- **本地监听插件异常或路径含空格/元字符**：强制结构化 `command` + `args[]` 与 `shell: false`、独立进程组 5s 有界强杀、单源输出限流与指数退避；持续失败时主动向主人私聊去重告警。
- **提示注入借外部事件越权**：DSH 侧硬拒 `external_event` 回合调用 `propose_event_source` + IM 核验 `source_message_id` 属 `owner_id` + `NanoApproval` 与 `bindWorker` 强制 fail-closed（禁 `unattendedFallback === 'allow'`）+ PA 独立披露审核排除外部事件正文，多层纵深防御。
- **Gmail 配额、`historyId` 过期或授权失效**：429 指数退避、404 重置基线不回放旧信、`invalid_grant` 立即停轮询并主动向所有者私聊发送去重重连提醒。
- **回退方案**：纯增量新表、新路由、新页签与独立工具，无旧数据破坏性改写；回退只需回滚该 PR 并在 IM 停用事件源，不影响既有聊天、外部 Channel、Task Graph 或 Heartbeat/Cron。

## 一次性部署迁移

无。所有新表、节点本地 SQLite 与前端入口均向后兼容增量新增，首次启动自动建表，无历史存量数据迁移。（部署启用 M2 Gmail OAuth 时配置 Google OAuth Client 环境变量即可；未配置时 Gmail 接入入口优雅提示服务端尚未配置 Google OAuth，不影响通用推送与本地监听。）

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（`im-server` + `node` + Web 前端） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily`（隔离端口、配置与本地 mock Google OAuth+Gmail 替身） | `curl -fsS "$E2E_IM_URL/im/v1/auth/me"` 或核对 `.e2e-daily.json` 中节点 `online` 状态 |

**Review 驱动方式**：
- 组 1 通过 `pnpm test`、相关包单测、`pytest tests/contract/test_runtime_dependency_contract.py`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`、缓存前缀验证与脱敏 LLM Context 日志核验正确性与安全边界。
- 组 2 在单套隔离栈上用真实浏览器驱动 Web IM（`events` 页签、编辑态、一次性令牌弹窗、私聊确认卡及主动故障私聊提醒），用 `curl` 测 `/hooks/events/:source_id`（受权/拒权/脱敏统计/幂等/断线补投/停用清队），挂测试 NDJSON 脚本测子进程监听与重启/退出回收，用本地 mock Google OAuth+Gmail 测 M2 全流程；iOS 在本机 Xcode Simulator 实测 `AgentEventSourcesView.swift` 与聊天提案降级卡。

**验收前置**：
- **M1**：无仓库外外部凭据前置；iOS 实测需本机可用 Xcode Simulator（若环境缺失须在 `review.md` 明示未实测边界）。
- **M2**：默认使用随测本地 mock Google OAuth 2.0 + Gmail API 替身服务确定性覆盖授权、三态分流、404 基线重置、`invalid_grant` 停轮询与私聊提醒重连；若环境配置真实 Google OAuth Client 环境变量，可追加人工真实 Gmail 冒烟（不作为阻断门禁）。

## Milestones

> 注：`M1-event-sources-core` 与 `M2-gmail-event-source` 为同一 unit 内的顺序实施阶段，完成后合并于同一 PR 交付至 `develop`（满足 `check_platform_parity.py` 五端同步校验）。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-event-sources-core` | 通用事件源底座、外部推送与本地监听插件、Event Inbox / 安全唤醒与五端管理闭环 | 无 | seq-1 | `packages/product-contracts/src/`、`packages/channels/src/channel-credentials.ts`、`packages/personal-assistant/src/`、`packages/personal-assistant/assets/skills/nano-event-source-development/`、`packages/dsh-integration/src/`、`apps/node/src/`、`apps/im-server/src/`、`src/IM/frontend/src/`、`src/IM/ios/NanoIM/` | `[reviewer]` **M1-R1**：仅 `global` 模式 PA 与普通数字员工支持多实例事件源（`single_thread` 明确拒绝且不显示入口），严格遵守既有 `owner_id` 与私人/公司空间隔离，空态呈现清晰双入口引导；<br>`[reviewer]` **M1-R2**：Web/Desktop `events` 页签与私聊确认卡兑现全部 M1 原型 `must-match`（列表、状态、近期事件区分静默入箱/及时唤醒、节点离线全写操作禁用含对话协助入口、编辑态锁定类型与凭据保留/替换、设置页与聊天页共用一次性令牌弹窗、支持 `local_plugin` 确认卡展示命令/参数/工作目录并一键确认启动、取消零变更、非主人 `source_message_id` 被拒、凭据不入聊天明文）；<br>`[reviewer]` **M1-R3**：静默入箱不触发额外日间唤醒，后续追问可由 `events` 拉取，且在 `proactive_review`、`proactive_nightly`（含零聊天日）、`heartbeat`、`schedule` 四路均准确呈现 1 行未读摘要（0 未读零注入）；及时唤醒空闲即醒、忙时不中断工具调用、重复幂等、Agent 停用清队且重启用不补跑积压；<br>`[reviewer]` **M1-R4**：公网 Webhook 校验有效/无效/轮换/停用凭据、记录脱敏拒绝统计并支持断线补投；节点受管子进程（`shell: false`）按源级过滤输出、异常退避并向主人私聊发送去重故障提醒、节点重启恢复且退出/停用/删除无孤儿进程；用户发任意产品 SDK 文档后，Agent 可按随包 `nano-event-source-development` Skill 编写本地监听脚本、发起确认挂载接收事件，并通过 `events(action: 'sources')` 只读查看运行状态与脱敏报错摘要协助排障修复；<br>`[reviewer]` **M1-R5**：含提示注入的外部事件（及其派生 Worker）强制 fail-closed（即便开启 `unattendedFallback === 'allow'` 亦不放行）、不计入主人授权、不绕过 PA 披露审核，且 DSH 侧硬拒外部事件回合调用 `propose_event_source`；<br>`[reviewer]` **M1-R6**：iOS 原生 `AgentEventSourcesView`（挂于 `PersonalAgentManagementView` 与 `AgentsView`）及聊天提案降级卡在模拟器实测布局、状态展示、启停删除与 Web 引导达标（或如实记录环境缺口）；<br>`[worker]` **M1-W1**：覆盖多实例调和、`ChannelKey` 事件源信封、`EventInboxStore`、`events(action: 'sources')` 只读脱敏诊断、幂等、停用代际清理、永久删除回收、子进程结构化启动/强杀与 Webhook 鉴权/限流/持久中继的单元与集成测试全绿；<br>`[worker]` **M1-W2**：Context 专项测试证明 `external_event` 在 `unattendedFallback === 'allow'` 下仍 fail-closed、不进入 `humanInputs()`、DSH 侧硬拒 `propose_event_source`、`nano-event-source-development` 仅向 `global` Agent 默认可发现且不抖动缓存前缀、四路未读摘要（含零聊天日夜间筹划）精确生效，并通过缓存前缀稳定性检查；<br>`[worker]` **M1-W3**：`tests/contract/test_runtime_dependency_contract.py` 与跨包构建/类型检查全绿；<br>`[worker]` **M1-W4**：隔离真栈 E2E 跑通 Webhook 推送、断线补投、停用重启用不回放、Agent 按随包 Skill 编写自定义本地监听并经确认卡挂载收事件与只读自查状态/报错、以及故障私聊提醒，并保留脱敏 LLM Context 日志定位；<br>`[worker]` **M1-W5**：Web 前端测试与 build 全绿，保存 Desktop 1280px 与 Mobile 390px 真实产品截图及原型对照结论（含 `local_plugin` 聊天确认卡）；<br>`[worker]` **M1-W6**：iOS `AgentEventSourcesView.swift`（含 `gmail` / `auth_expired` 状态预置）与聊天提案降级卡通过 Swift 编译与契约单测。 |
| `M2-gmail-event-source` | 首个内置官方事件源 Gmail 与 OAuth 授权闭环 | `M1-event-sources-core` | seq-2 | `packages/product-contracts/src/`、`packages/personal-assistant/src/`、`apps/node/src/`、`apps/im-server/src/`、`src/IM/frontend/src/` | `[reviewer]` **M2-R1**：用户可通过 Web `events` 页签或私聊确认卡发起 Gmail OAuth 2.0 授权并完成接入（未配置服务端 OAuth Client 时优雅提示），接入后促销广告被源级忽略、普通账单静默入箱可被后续拉取/复盘消费、命中关注条件的改签邮件立即唤醒助手提醒或建待拍板事项；<br>`[reviewer]` **M2-R2**：当 Gmail 上游返回授权失效/撤销时，节点立即停止无效轮询，IM 向所有者私聊发送去重失效提醒，Web `events` 页签兑现原型 `auth_expired` 自然语言诊断条（含折叠技术详情）与「重新授权 Gmail」直达操作，重新授权后无需重建即可恢复监听；<br>`[worker]` **M2-W1**：覆盖 OAuth state 防重放、Refresh Token X25519 零知识封装、节点 `historyId` 增量游标、404 基线重置、429 退避、源级过滤规则与 `invalid_grant` 即停轮询及主动提醒去重的单元与集成测试全绿；<br>`[worker]` **M2-W2**：基于本地 mock Google OAuth 2.0 + Gmail API 服务的隔离真栈 E2E 跑通完整授权、三态分流、提示注入邮件拦截、重启断点续拉与失效重连闭环；<br>`[worker]` **M2-W3**：Web 前端 Gmail 配置表单、OAuth 状态反馈与失效重连真实截图对照原型并归档验证记录，且全量 PR 通过 `scripts/check_platform_parity.py` 与 `scripts/docs_check.py`。 |
