# feat-1022: 对话右侧实时只读 Agent Work 侧边栏与 Desktop 本地直连 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约、代码生成与传输盘点（`packages/product-contracts/src/`、`scripts/`）**：
  - `packages/product-contracts/src/desktop-http.ts`：新增 `workPrepare`（`POST /desktop/v1/work/prepare`）、`Bodies.workPrepare = { agent_id: string }`、`workSocket`（`GET /desktop/ws/work`）与 `desktopQueries.workSocket = { required: ['ticket', 'agent_id'], optional: [] }`。
  - `packages/product-contracts/src/desktop-local-wire.ts`：在 `desktopBridgeRequests` / `desktopBridgeReplies` 扩展只读本机 Work 协议（`local.work.check`、`local.work.prepare`、`local.work.request`、`local.work.close` 及显式带 `type` 字面量的回复帧 `workCheck`、`workReady`、`workEvent`、`workResult`、`workError`），所有整数计数/分页上限字段（如 `limit`）统一使用 `z.number().int().optional()` 以满足 `scripts/render-desktop-local.ts` 校验器支持集。
  - `scripts/generate-desktop-http.ts`：登记 `workPrepare: 'handle_local_work_prepare'` 与 `workSocket: 'handle_local_work_ws'`。
  - `scripts/contract-inventory/transport-owners.ts`：在 `owners.websocket` 中登记新增的前端本机直连 WebSocket 传输模块 `src/IM/frontend/src/desktop/desktop-work-stream.ts`（与 `desktop-history-reader.ts` 保持一致的传输层归属）。
  - 运行 `scripts/generate-desktop-http.ts`、`scripts/generate-client-contracts.ts` 与 `pnpm run inventory:contracts` 同步生成 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`。
- **外部 CLI 运行时实时可见性（`packages/cli-runtime/src/`、`packages/personal-assistant/src/presentation.ts`）**：
  - `packages/cli-runtime/src/drivers/{work-details,drivers,acp-driver}.ts`：补齐外部 CLI（Claude Code `thinking` 块与 `thinking_delta`、Codex `reasoning` 项与 summary delta）的思考内容捕获与中间助手文本块传递（所有文本与推理增量及落盘推理块均统一经 `redaction.redactText(...)` 脱敏，按各引擎真实协议能力提取，不伪造流式；ACP 的 `agent_thought_chunk` 继续遵循既有隐私契约，仅作活跃信号不落盘/不透传）。
  - `packages/cli-runtime/src/runtime/cli-main-runtime.ts`：在全局模式移除 `onStreamDelta` 短路并转发 `reasoning-delta`，使外部 CLI 全局 Agent 同样发出与 DSH 同形的 `session.stream` 实时增量；`onDetail` 仅对 `cfg.mode === 'global'` 且 `role === 'assistant'` 的中间 `message`（含可选 `reasoning_content`）实时落盘 `assistant/message` 并触发 `session.work.changed`（严格不改变 `single_thread` 的 `answers.at(-1)` 语义）；`onEnd` 在 `turn/end` 事件附带 `usage: normalizedUsage`，并在已由 `onDetail` 落盘同文本的 `global` 轮次跳过重复写入 `assistant/message`。
  - `packages/personal-assistant/src/presentation.ts`：扩展 `tokenUsage(events, turn)`，当该轮无 `assistant/message` 携带 `usage` 时回退读取 `turn/end.data.usage`，保证全部外部 CLI 引擎（Codex / Claude Code / Antigravity / 自定义 ACP）的轮次 Token/缓存统计完整保留。
- **Node 本机直连 Work 通道（`apps/node/src/`、`packages/personal-assistant/src/inbox.ts`）**：
  - `packages/personal-assistant/src/inbox.ts`：公开只读 `isDeletedAgent(agentId: string): boolean`（代理既有私有 `deletedAgent`）、新增按 `root_agent_id` 倒序/增量查询本地 SQLite `journal` 的方法 `agentJournal(rootAgentId, options)`（复用既有 `journal_root_agent` 索引）与 `onAppend` 监听钩子。
  - `apps/node/src/local-work-projection.ts`（新增）：在 Node 内存将某 `root_agent_id` 的 `WorkJournalEvent[]` 投影为与 `@nano/product-contracts/im-work-http` 同构的 `WorkView` / `WorkTurn` / `WorkItem` / `WorkSession` 只读快照与分页响应；对超过 4 KiB 预览阈值的条目生成与 `apps/im-server/src/work-records.ts` 一致的 `detail_deferred: true` 预览载荷（展开时按需经 `action: "item"` 读取完整内容），并同步填入 `lifecycle_disabled` / `lifecycle_stopping` 与降级健康态。
  - `apps/node/src/local-work-hub.ts`（新增）：轻量级进程内发布订阅中心，聚合本地 `inbox` 新追加的 `WorkJournalEvent[]`（0ms 本地推送）、`runtime` 实时 `session.stream` 增量（按 ~50ms 合并节流，仅在存在本机订阅者时转发，不写 SQLite）、`ProgressPublisher` 阶段变化以及 `revokeAgent(agentId, reason)` 撤权事件（经 `work_event` 下发 `{ kind: "revoked", reason: "deleted" | "access_lost" }`）。
  - `apps/node/src/local-bridge.ts` & `apps/node/src/main.ts`：在 `LocalNodeBridge` 实现只读 `local.work.check`、`local.work.prepare`、`local.work.request`、`local.work.close` 处理器并接线 `LocalWorkHub`、`inbox`、`deletionLedger`、`agents` 配置、`lifecycle` 与实时流事件；校验 `ownerId === this.options.ownerId()` 且目标 Agent 满足 `agent.mode === 'global' && !deletionLedger.read(agentId) && !inbox.isDeletedAgent(agentId)`；在 `NodeAgentDeletions` 进入 `plan` / `purge` 与 `finalize`（`inbox.deletionWork`）时均调用 `localWorkHub.revokeAgent(agentId, 'deleted')`。
- **Desktop Rust 宿主（`apps/desktop/src/`）**：
  - `apps/desktop/src/host_server.rs` & `apps/desktop/src/lan.rs`：新增 `LocalWorkTicket`（20s 一次性、绑定 `storage_key` / `epoch` / `agent_id` / `owner_id` / `bridge_endpoint`，在全部 5 处 `trajectory_tickets` 清理点及 `host_server.rs` `replaces_active` 同源切号分支同步 `.clear()`）、`handle_local_work_prepare`（`POST /desktop/v1/work/prepare`）与 `handle_local_work_ws`（`GET /desktop/ws/work`，严格使用 `Query<desktop_http::WorkSocketQuery>` 提取器），复刻 `handle_local_trajectory_ws` 的安全校验、`session_epoch_tx` 失权即时断开与双向 WS ↔ NDJSON IPC 转发。
- **Web / Desktop 共享前端（`src/IM/frontend/src/`）**：
  - `src/IM/frontend/src/desktop/desktop-api.ts`：新增 `prepareDesktopLocalWork(agentId)` 与 `desktopWorkSocketPath({ ticket, agent_id })`。
  - `src/IM/frontend/src/desktop/desktop-work-stream.ts`（新增，已登记 `owners.websocket`）：封装 Desktop `/desktop/ws/work` 本地直连 WebSocket 客户端，供侧边栏 Hook 消费。
  - `src/IM/frontend/src/features/chat/artifacts/{artifact-types.ts,artifact-context.tsx,artifact-panel.tsx,artifact-panel.css}`：扩展 `ArtifactKind` 新增 `"agent_work"`、扩展 `ArtifactSource` 新增 `kind: "agent_work"`，新增 `openAgentWork(...)` 并在去重分支对 `agent_work` 比对 `agentName` / `sessionId` / `waitTurnId` / `workHref`（变化时原地更新目标聚焦）；在 `ArtifactPanel` 中对 `activeTab.source.kind === "agent_work"` 直接渲染 `<SidebarAgentWorkView>`（绕过 `ArtifactContentView` 的文件加载/引用/批注工具条），同步适配 `<768px` 移动端单页顶栏。
  - `src/IM/frontend/src/features/chat/components/identity-card-popover.tsx`：保留顶栏名称与配置齿轮链接；通过实际导出的 `useOptionalArtifactWorkspace()` 判断处于聊天工作台内时，将底部「工作记录」按钮与可读子执行记录点击改为调用 `openAgentWork(...)` 并 `onClose()`（无 Provider 时保留原 `<Link>` 回退兼容既有单测）。
  - `src/IM/frontend/src/features/chat/artifacts/{sidebar-agent-work-view.tsx,sidebar-agent-work-stream.ts,sidebar-agent-work.css}`（新增）：T3 Code 风格的跨引擎只读实时 Work 流组件 + 双通道统一数据 Hook（Desktop 本机直连 WS / Web & 远端 IM Work HTTP + `agent.work.updated` 透明切换），含时间正序流、可折叠思考块、紧凑工具行（图标/摘要/运行态/耗时/失败态/点击展开参数与结果）、中间 Markdown 文本、子执行原地钻取与返回面包屑、智能底部跟随与「回到底部」悬浮按钮、顶部「完整工作记录 ↗」跳转以及严格只读提示条。
  - `src/IM/frontend/src/i18n/{zh,en}.json`：补充双语词条。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：
  - `apps/desktop` 源码层不导入 Node/PA/IM/DSH，仅经 `@nano/product-contracts` 声明的本地 IPC 与回环 HTTP/WS 与 Node 通信。
  - `packages/cli-runtime` 严禁导入任何 `@deepseek-ai/*`、PA、Channels、IM 或 Node。
  - `src/IM/frontend` 与 `apps/im-server` 不导入 DSH；所有前端 HTTP 请求经 `authFetch` 与 `desktop-api.ts` 发起，新增 WebSocket 传输模块必须登记在 `scripts/contract-inventory/transport-owners.ts`（`pnpm run inventory:contracts` 自动校验）。
- **安全与权限边界**：
  - Desktop `/desktop/v1/work/prepare` 与 `/desktop/ws/work` 必须经过 `verify_capability_guard`（精确回环 `Origin` + HttpOnly `__crewden_desktop_cap` Cookie）+ `authenticate_caller`（校验登录态并提取 `caller.owner_id`）+ `lan::check` + `context_epoch`。
  - `LocalNodeBridge` 独立校验 `msg.ownerId === this.options.ownerId()` 且目标 `agent_id` 是本机未删除/非删除中的活跃全局 Agent；不匹配、远端节点、他人节点或本机离线均返回 `{ mode: "remote" }` 透明回退 IM（绝不泄露非本人数据）。
  - 侧边栏 Work 视图严格只读：不渲染任何输入框、发消息按钮、审批提交按钮或停止操作；在 `ArtifactPanel` 中绕过 `ArtifactContentView`，杜绝文件引用/上传/批注写入控件泄漏。
  - 登出、切换账号、切换 Desktop 服务/工作区时，`ArtifactWorkspaceProvider` 按 `accountKey` 立即清空所有标签（含 `agent_work`），Desktop Rust 宿主在全部 6 处边界清理 `work_tickets` 并经 `session_epoch_tx` 立即断开全部活跃 `/desktop/ws/work` 连接。
- **测试文件命名与大小门禁**：
  - 新增测试文件严格满足 `tests/contract/test_test_naming_and_size_contract.py`（每个测试文件 `<= 400` 行）。

### 可复用能力

- **复用并扩展 `ArtifactWorkspaceProvider` & `ArtifactPanel`**：既有分栏宽度持久化、宽屏/窄屏抽屉/移动端单页切换、标签滚动 `ResizeObserver`、全宽展开以及与 `ConversationTasksPanel` 互斥机制全部直接复用。
- **复用 `LocalNodeBridge`（`apps/node/src/local-bridge.ts`）与 `connect_local_bridge_ipc` / `ping_local_bridge`（`apps/desktop/src/host_server.rs`）**：无需新增本地监听端口或第二套 IPC 协议，直接复用跨 macOS/Windows 的 Unix Socket / Named Pipe 通道与分片帧机制。
- **复用 `InboxStore` 本地 SQLite `journal` 表**：`packages/personal-assistant/src/inbox.ts` 已经为所有全局 Agent（DSH + 全部外部 CLI + 子 Agent/Worker）按 `seq` 持久化完整 `WorkJournalEvent` 并建有 `journal_root_agent` 索引。
- **复用现有 Work 协议类型与工具详情渲染器**：前端复用 `@nano/product-contracts/im-work-http` 类型、`ToolDetailBody`、`ConversationToolCard`、`WorkspacePathActions`、`withVisibleReasoning`、`formatWorkerRuntimeName` 与 `WorkThreadLink`。

### 相关历史

- `feat-1010-artifact-viewer` 建立了对话右侧 `ArtifactPanel` 分栏与抽屉骨架以及 `desktop-http.ts` / `host_server.rs` 的扩展范式。
- `feat-1006-agent-wait-visibility` 与既有 `agent-work.md` 建立了跨引擎 Work 投影、等待状态与权限矩阵。
- 参考仓 `t3code`（`ReadOnlyThreadTimeline`、`WorkLog`、`TimelineWorkEntryRow`、`TimelineAssistantRows`）提供了多 harness 只读执行流的信息密度、折叠节奏与智能跟随滚动交互参考。

## 架构总览

改动前：用户点击聊天中的 Agent 头像浮层底部的「工作记录 ↗」会整页跳转至 `/settings/agents/:id?view=work` 离开聊天；并且无论是否本机 Agent，Work 均须先经 `WorkSync` 上传 IM 再由前端轮询/拉取；外部 CLI 全局 Agent 的中间文本与思考过程在轮次结束前不可见。

改动后：聊天右侧的 `ArtifactPanel` 升级为统一多标签工作区（Artifact 文件与多个 Agent Work 共存），点击头像浮层底部「工作记录」原地打开严格只读的 T3 Code 风格实时执行流；在 Desktop 打开本机节点所属 Agent 时，数据读取与实时流直接经 `WebView ↔ Desktop Loopback WS ↔ LocalNodeBridge IPC ↔ apps/node` 本地闭环（零 IM 绕道），其他场景透明回退 IM 通路。

```mermaid
flowchart LR
  subgraph ChatUI["Web / Desktop 聊天工作台 (src/IM/frontend)"]
    Popover["IdentityCardPopover\n顶部: 名称/齿轮 -> 配置页\n底部: 工作记录 -> 右侧打开"]
    Panel["ArtifactPanel 多标签侧边栏\n[Work: PA] [Work: Coder] [plan.md]"]
    WorkView["SidebarAgentWorkView (只读)\nT3 Code 风格时间流 + 智能跟随\n头部: 完整 Work 页 ↗"]
  end

  subgraph DesktopHost["Crewden Desktop 宿主 (apps/desktop)"]
    Prep["POST /desktop/v1/work/prepare\ncapability + auth + local.work.check"]
    WS["WS /desktop/ws/work\nticket + session_epoch 监听"]
  end

  subgraph LocalNode["本机 Node (apps/node + packages)"]
    Bridge["LocalNodeBridge\nUnix Socket / Named Pipe"]
    Hub["LocalWorkHub\nJournal 实时推送 + 50ms 节流 Stream Delta + Progress + Revoked"]
    Proj["LocalWorkProjection\n读取 inbox.journal 投影 WorkView"]
    Runtimes["DSH / Codex / Claude / Antigravity / ACP\n(补齐 CLI 中间文本/思考与流式增量)"]
  end

  subgraph RemoteIM["IM 中心 (apps/im-server)"]
    IMWork["GET /im/v1/agents/:id/work*\n+ WS agent.work.updated"]
  end

  Popover -->|openAgentWork| Panel
  Panel --> WorkView
  WorkView -->|Desktop 优先探测| Prep
  Prep -->|本机命中 mode=local| WS
  WS <-->|NDJSON IPC| Bridge
  Bridge --> Proj
  Bridge <--> Hub
  Runtimes --> Hub
  Runtimes --> Proj
  Prep -->|远端/离线 mode=remote| IMWork
  WorkView -->|Web 或 remote 回退| IMWork
```

## 关键决策

1. **在 `ArtifactWorkspaceProvider` 上统一扩展 `agent_work` 标签源，复用全部布局与清理契约并在 `ArtifactPanel` 严格分流渲染**
   - 理由：Artifact 与 Agent Work 共享同一右侧栏位；将 `agent_work` 作为 `ArtifactSource` 与 `ArtifactKind` 的一等成员，按 `agent_work:<agentId>` 去重，在去重分支比对 `agentName` / `sessionId` / `waitTurnId` / `workHref`（仅全部一致时保活原对象引用，变化时原地更新以支持从头像浮层切入子执行）。`ArtifactPanel` 在 `activeTab.source.kind === "agent_work"` 时直接挂载 `<SidebarAgentWorkView>`，完全绕过 `ArtifactContentView` 的文件加载/引用/批注写入工具条；移动端 `<768px` 单页顶栏显示 Agent 名称与返回聊天按钮（隐藏文件清单按钮）。
   - 拒绝备选：在 `ChatWorkspacePage` 旁另起独立的 `AgentWorkDrawer`（无法与 Artifact 多标签切换，且重复维护响应式断点）。
   - 风险：确保 `im:conversation-invalidated` 仅清理对应会话的 `im_attachment` 标签，不误关无关 `agent_work` 标签；切号/切服（`accountKey` 变更）全量清空所有标签。

2. **Desktop 本机 Agent Work 采用「本地 `owner_id` + Node 实机校验」零 IM 绕道通道，并闭合删除撤权与全部 6 处票据清理**
   - 理由：用户明确要求 Desktop 打开本机 Agent 时不经过 IM 以获得最佳实时性。当登录态已通过 `authenticate_caller`（5s 缓存）提取 `caller.owner_id`，且本机 `LocalNodeBridge` 在 `local.work.check` 中确认 `ownerId === this.options.ownerId()` 且目标 `agent_id` 满足 `agent.mode === 'global' && !deletionLedger.read(agentId) && !inbox.isDeletedAgent(agentId)` 时，owner 对本人本机 Agent 恒具 Work 查看权，可直接签发 20s 一次性 `LocalWorkTicket` 建立 `WS /desktop/ws/work ↔ LocalNodeBridge` 直连通道——首屏快照、历史翻页、工具详情与实时事件推送全程 0 次 IM 请求。
   - 若目标为他人 Agent、远端节点 Agent、本机节点停机/不可达或非 Desktop 浏览器，`prepare` 返回 `{ mode: "remote" }`，前端无缝走现有 IM Work 接口。
   - 若该 Agent 在本机进入删除流程（`NodeAgentDeletions` `plan` / `purge` / `finalize`），立即触发 `localWorkHub.revokeAgent(agentId, 'deleted')`，经 `work_event` 下发 `{ kind: "revoked", reason: "deleted" }` 并关闭对应观察者；前端收到明确 `revoked` 帧后直接展示已删除/失权态，不再误回退 IM。Desktop Rust 宿主在全部 5 处 `trajectory_tickets` 清理点及 `replaces_active` 同源切号分支同步清空 `work_tickets`。
   - 拒绝备选：每次打开或每条事件都经 IM 中心转发（受中心网络抖动和 `WorkSync` 批量延迟影响）。

3. **在 `apps/node` 实现轻量只读 `LocalWorkProjection` 与进程内 `LocalWorkHub`，统一承载耐久事件、4 KiB 预览截断与实时流增量**
   - 理由：`InboxStore` 已在本地 SQLite `journal` 表保存完整 `WorkJournalEvent`（含 DSH 与外部 CLI 及子执行）。本地投影器按 `root_agent_id` 过滤最近轮次构建标准 `WorkView` / `WorkTurnPage` / `WorkItem`（超过 4 KiB 标记 `detail_deferred: true` 并在展开时通过 `action: "item"` 按需拉取，并带出 `lifecycle_disabled` / `lifecycle_stopping` / 健康态），无需额外数据库表；`LocalWorkHub` 同时订阅：
     1. `inbox.append` 后的即时 `WorkJournalEvent[]` 回调（工具 `tool_start`/`tool_end`、中间 `message`、`turn_started`/`turn_end`、`worker_state` 零延迟直推）；
     2. `runtime` 的 `session.stream` 实时帧（`text-delta` / `reasoning-delta`，按 50ms 合并节流，仅在有本地订阅者时内存转发，绝不写 SQLite 膨胀日志）；
     3. `ProgressPublisher` 阶段变化与删除撤权通知。
   - 拒绝备选：让 Desktop 前端直接解析 DSH 专有轨迹协议（外部 CLI 无 DSH 轨迹，无法跨引擎统一）。

4. **外部 CLI 运行时补齐全局模式中间文本持久化、脱敏思考块捕获与流式增量，同时保留 `tokenUsage` 统计与 `single_thread` 语义**
   - 理由：
     - `cli-main-runtime.ts`：放开全局模式 `session.stream` 推送（`single-thread.ts:85` 严格仅消费 `mode === 'single_thread'`，不会串流）；`onDetail` 仅对 `cfg.mode === 'global' && role === 'assistant'` 的中间 `message`（含可选 `reasoning_content`）实时落盘 `assistant/message` 并触发 `session.work.changed`（完全不触碰 `single_thread` 的 `answers.at(-1)` 语义）。
     - Token 用量保真：`onEnd` 统一在 `turn/end` 事件附带 `usage: normalizedUsage`，并扩展 `packages/personal-assistant/src/presentation.ts` 的 `tokenUsage(events, turn)` 在该轮无 `assistant/message` 用量时回退读取 `turn/end.data.usage`；当 `global` 轮次已由 `onDetail` 落盘同文本助手消息时，`onEnd` 跳过重复写入 `assistant/message` 而不丢失任何 Token/缓存统计。
     - `drivers.ts` / `acp-driver.ts` / `work-details.ts`：在 Claude（`thinking` 块与 `thinking_delta`）与 Codex（`reasoning` 项摘要/内容与 summary delta）产生推理内容时，统一经 `redaction.redactText(...)` 脱敏后按引擎真实能力捕获为 `reasoning_content` / `reasoning-delta`；ACP 的 `agent_thought_chunk` 继续遵循既有隐私契约（`main-engine-recovery.test.ts`）仅作活跃信号不落盘/不透传，`agent_message_chunk` 正常实时透传与落盘中间文本。
   - 拒绝备选：在 `onEnd` 跳过 `assistant/message` 而不迁移 `usage` 承载（会导致所有外部 CLI 轮次 Token 用量归零）。

5. **侧边栏采用时间正序（最新在底）+ T3 Code 紧凑层级 + 严格只读契约**
   - 理由：与左侧 IM 聊天保持一致的阅读方向（最新进展在底部），更符合 Codex / Claude Code / T3 Code 的实时盯活心智；工具调用用单行紧凑结构避免嵌套卡片视觉轰炸，思考块默认折叠（实时生成中显示动态状态提示），中间文字直接以 Markdown 渲染；用户上滚即暂停自动跟随并浮现「回到底部」按钮。严格不渲染输入框、审批按钮或停止按钮，底部轻提示引导用户回左侧聊天纠偏。

## 接口与数据流

### 1. Desktop 契约扩展（`packages/product-contracts`）

1. **`desktop-http.ts`**：
   - `workPrepare`：`jsonRoute('POST', '/desktop/v1/work/prepare', 'json', workPrepareResponse)`
     - `Bodies.workPrepare`: `{ agent_id: string }`
     - Response：`{ mode: 'remote' } | { mode: 'local', ticket: string, node_id: string }`
   - `workSocket`：`route('GET', '/desktop/ws/work', 'none')`（Rust 处理器严格使用 `Query<desktop_http::WorkSocketQuery>` 提取器）
   - `desktopQueries.workSocket = { required: ['ticket', 'agent_id'], optional: [] }`
2. **`desktop-local-wire.ts`**（严格兼容 `scripts/render-desktop-local.ts`：`type` 字面量区分所有新增回复帧，整数字段使用 `z.number().int()`）：
   - `desktopBridgeRequests` 新增：
     - `workCheck`: `localRequest('local.work.check', { agentId: str.min(1), ownerId: str.min(1) })`
     - `workPrepare`: `localRequest('local.work.prepare', { observerId, agentId: str.min(1), ownerId: str.min(1) })`
     - `workRequest`: `localRequest('local.work.request', { observerId, requestId: str.min(1), action: z.enum(['turns', 'item']), sessionId: str.optional(), turnId: str.optional(), itemId: str.optional(), beforeTurn: str.optional(), limit: int.optional() })`
     - `workClose`: `localRequest('local.work.close', { observerId })`
   - `desktopBridgeReplies` 新增（全部携带唯一 `type` 字面量以便 `render-desktop-local.ts` 自动生成精确 `Some("...")` 匹配分支）：
     - `workCheck`: `z.object({ id, type: z.literal('work_check'), ok: z.literal(true), result: z.object({ available: bool, node_id: str, main_session_id: str.nullable().optional() }) })`
     - `workReady`: `z.object({ type: z.literal('work_ready'), observerId, snapshot: z.json() })`
     - `workEvent`: `z.object({ type: z.literal('work_event'), observerId, event: z.json() })`
       - `event` 载荷形态：
         - `{ kind: 'journal', events: WorkJournalEvent[], snapshot_patch?: { main_execution: string; main_session_id: string | null; revision: number } }`
         - `{ kind: 'stream', session_id: string, turn?: number, phase: 'start' | 'text_delta' | 'reasoning_delta' | 'end', text?: string }`
         - `{ kind: 'progress', progress: WorkProgress | null }`
         - `{ kind: 'revoked', reason: 'deleted' | 'access_lost' }`
     - `workResult`: `z.object({ type: z.literal('work_result'), observerId, requestId: str, value: z.json() })`
     - `workError`: `z.object({ type: z.literal('work_error'), observerId, requestId: str.optional(), code: str, message: str })`

### 2. Desktop 本地直连时序

```mermaid
sequenceDiagram
  participant UI as WebView (SidebarAgentWorkView)
  participant Host as Desktop Rust Host (127.0.0.1)
  participant Node as LocalNodeBridge + LocalWorkHub

  UI->>Host: POST /desktop/v1/work/prepare { agent_id }
  Host->>Host: verify_capability_guard + authenticate_caller (owner_id) + lan::check
  Host->>Node: IPC local.work.check { agentId, ownerId }
  alt 本机拥有者且 Agent 活跃未删除
    Node-->>Host: { type: "work_check", ok: true, result: { available: true, node_id } }
    Host-->>UI: 200 { mode: "local", ticket, node_id }
    UI->>Host: WS /desktop/ws/work?ticket=...&agent_id=...
    Host->>Node: IPC local.work.prepare { observerId, agentId, ownerId }
    Node-->>Host: work_ready { observerId, snapshot: WorkView }
    Host-->>UI: WS work_ready { snapshot }
    Note over Node,UI: 实时推送 (零 IM 绕道)
    Node-->>Host: work_event { event: { kind: "stream" | "journal" | "progress" | "revoked" } }
    Host-->>UI: WS work_event { ... }
    UI->>Host: WS { requestId, action: "turns" | "item", ... }
    Host->>Node: IPC local.work.request { ... }
    Node-->>Host: work_result { requestId, value }
    Host-->>UI: WS work_result { requestId, value }
  else 远端节点 / 非拥有者 / 本机离线
    Host-->>UI: 200 { mode: "remote" }
    Note over UI: 透明切换至 IM /im/v1/agents/:id/work + agent.work.updated
  end
```

### 3. 前端统一侧边栏数据源与状态机

`useSidebarAgentWork(agentId, focusedSessionId)`（`sidebar-agent-work-stream.ts`，其中 Desktop WS 传输委托给已登记 `owners.websocket` 的 `src/IM/frontend/src/desktop/desktop-work-stream.ts`）向 `SidebarAgentWorkView` 输出同一结构：
- `transport: "local_direct" | "im" | "connecting"`
- `view: WorkView | null`（主执行/指定子执行的最新视图）
- `turns: WorkTurn[]`（按 `seq` 升序排列供线性时间流展示，支持向上加载 `loadEarlier()`）
- `liveStream: { sessionId: string; turn?: number; text: string; reasoning: string; active: boolean } | null`（仅在当前轮次活跃且底层有实时增量时叠加在尾部，收到对应 durable `message` / `turn_end` 时自动清除不重复）
- `errorKind: "access_lost" | "deleted" | "offline" | "network" | null`
- `loadItemDetail(target, itemId)`（按需读取超过预览阈值的工具详情，local_direct 走 WS `action: "item"`，IM 走 `workReads.item`）

### 4. `IdentityCardPopover` 与 `ArtifactWorkspaceProvider` 交互

- `ArtifactKind` 新增 `"agent_work"`，`ArtifactSource` 新增：
  ```ts
  | {
      kind: "agent_work";
      agentId: string;
      agentName: string;
      sessionId?: string;
      waitTurnId?: string;
      workHref?: string;
    }
  ```
- `ArtifactWorkspaceContextValue` 新增 `openAgentWork(input)`（`canonicalArtifactKey` 为 `agent_work:${agentId}`；去重分支对 `agent_work` 比对 `agentName`/`sessionId`/`waitTurnId`/`workHref`，任一字段变化时原地更新目标聚焦并激活该标签）。
- `IdentityCardPopover` 使用实际导出的 `useOptionalArtifactWorkspace()`：
  - 在聊天工作台内（Provider 存在）：底部「工作记录」渲染为 `<button>`，点击调用 `openAgentWork(...)` 并 `onClose()`；展开的子执行列表项中 `hasSessionRecords(session)` 为真的记录同样调用 `openAgentWork({ agentId, agentName, sessionId: session.session_id, workHref })` 并 `onClose()`。
  - 在无 Provider 的独立路由/单测中：保留既有 `<Link>` 导航行为。
- `ArtifactPanel` 分发逻辑：当 `activeTab.source.kind === "agent_work"` 时直接渲染 `<SidebarAgentWorkView>`，绕过 `ArtifactContentView`；移动端（`<768px`）顶栏展示 Agent 名称与返回聊天按钮，不渲染无关的文件清单/下载按钮。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 浏览器端提供右侧多标签 Work 侧边栏、头像浮层侧边打开、T3 Code 风格只读时间流与跳转完整 Work 页入口，数据走既有 IM Work 通路；通过 Vitest 组件/集成测试与隔离实栈 Playwright 端到端验证。 |
| `Desktop (macOS)` | `native-sync` | 共享 `src/IM/frontend` 侧边栏 UI；在 `apps/desktop/src/host_server.rs` 与 `generated_desktop_*.rs` 新增 `/desktop/v1/work/prepare` 与 `/desktop/ws/work` 本机 Unix Socket 直连桥接，零 IM 中转；通过 `cargo test`、Desktop 契约校验与本机隔离验证覆盖。 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共用同一 `host_server.rs` 路由与跨平台 `connect_local_bridge_ipc` / `local_node_bridge_endpoint`（Windows Named Pipe），共享前端与生成契约；通过 Rust 跨平台契约与 `check:client-contracts` / `inventory:contracts` 校验。 |
| `iOS` | `platform-exempt` | 原生 SwiftUI 手机端为单栏布局，不提供桌面宽屏并列 Artifact/Work 右侧分栏，继续保留既有独立原生工作记录与派工查看契约；本次未对 iOS 消费的 IM 接口引入破坏性变更，外部 CLI 新增的中间文本与思考记录在现有 `WorkItem` 结构内向后兼容。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 扩展 `LocalNodeBridge` 只读 Work RPC、新增 `LocalWorkProjection` 与 `LocalWorkHub` 实时推送，`packages/personal-assistant` 扩展只读 `agentJournal` 查询、`isDeletedAgent` 与 `tokenUsage` 回退，`packages/cli-runtime` 补齐全局模式中间文本持久化、脱敏推理块捕获与流式增量；通过 Vitest 单测与集成测试验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：架构、契约、并发安全与代码实现审查 | 1) Desktop 本地直连（`host_server.rs` + `LocalNodeBridge` + `LocalWorkHub` + `LocalWorkProjection`）是否严格满足 `owner_id` 门禁、epoch 断连、全部 6 处 ticket 清理、删除撤权、只读边界与零 IM 绕道；2) `cli-runtime` 中间文本/思考捕获是否脱敏、无重复落盘且完整保留 `tokenUsage` 与 `single_thread` 语义；3) 前端状态隔离、多标签共存与 delta-spec 是否闭合 | `change-code-review`（交付前独立审查） | 独立审阅完整 diff、`pnpm run check:client-contracts`、`pnpm run inventory:contracts`、Rust `cargo test`、Node/PA/CLI/Frontend Vitest 全绿及 `docs_check.py` / `check_platform_parity.py` |
| 编组 2：前端视觉体验与真实端到端旅程验收 | 1) 宽屏（`1440×900`、`1280×840`、`1024×768`）与窄屏（`820×800`、`390×844`）下右侧 Work 标签与 Artifact 标签共存、T3 Code 风格思考/工具/文字排版与只读边界是否清晰无挤压；2) 真实隔离栈下点击头像浮层打开侧边栏 Work、触发真实 Agent 执行（工具调用 + 思考 + 中间文字）、观察实时更新、子执行/折叠展开、跳转完整 Work 页与切号清理全链路是否跑通 | `frontend-experience-review` + `product-journey-review`（交付前共享同一隔离现场独立验收） | 共享同一 `./scripts/e2e-up.sh` 隔离实栈（含真实模型与活 Node），在真实 Chromium 浏览器完成端到端交互、截图核查与 Desktop 本机直连桥接集成测试验证 |

**关键旅程录屏**: 需要录制关键旅程视频并交付给用户。录制范围：在隔离实栈（`1440×900` 主视口）下使用 Playwright 录制完整连续体验：① 聊天中点击 Agent 头像弹出浮层（展示保留的配置入口与底部「工作记录」）→ ② 点击「工作记录」在右侧边栏打开只读 Work 标签（保持左侧聊天不动）→ ③ 在左侧聊天发送需要工具调用的任务，实时观察右侧出现思考块、工具调用运行与完成状态、展开工具参数/结果以及中间文字输出 → ④ 同时打开 Artifact 文档标签演示多标签自由切换与缩放 → ⑤ 点击头部入口跳转完整 Agent 配置页 Work。转码为 H.264 MP4 保存至 `~/.cache/nano-evidence/journeys/feat-1022/` 并逐帧抽查确认无遮挡或白屏。

## 契约层增量 (delta-spec)

- `docs/specs/im/web-chat-ux.md`：MODIFIED — 扩展右侧并行工作区契约以支持 Artifact 文件标签与多个 Agent Work 标签统一共存；更新头像身份活动浮层契约，保留名称与配置齿轮入口，将聊天工作台内的底部「工作记录」与可读子执行记录入口改为默认在右侧边栏打开，并在侧边栏 Work 头部提供跳转完整 Agent Work 页的入口。
- `docs/specs/im/agent-work.md`：MODIFIED — 补充对话右侧只读实时 Work 流展示契约（跨引擎统一呈现思考折叠、工具调用行与展开详情、中间文字输出、子执行钻取返回、智能跟随滚动与严格只读边界），并明确外部 CLI 全局 Agent 捕获并呈现中间助手文本与引擎提供的推理内容（同时保持轮次 Token 统计完整）。
- `docs/specs/im/desktop-client.md`：MODIFIED — 新增 Desktop 本机已绑定节点所属 Agent 的侧边栏 Work 本地直读与实时流直推契约（经本机安全通道直连 `apps/node`，不经 IM 中心中转；切服/登出/切号/删除失权即时断连；远端节点或离线自动透明回退 IM）。
- `docs/specs/im/spec.md`：MODIFIED — 若子规格 Requirement 计数变更则同步更新索引表计数。

## 风险与回退

- **风险 1：本地 `LocalWorkProjection` 与 IM 服务端 `WorkRecords` 投影细节出现偏差**
  - 缓解：严格复用 `@nano/product-contracts/im-work-http` 与 `work-events.ts` 契约，编写对照单测验证同一组 `WorkJournalEvent[]` 在本地投影器产出的 `WorkTurn`/`WorkItem`（工具开始→结束合并、4 KiB 预览截断、思考/正文、子执行链接、`turn_end` 统计）与前端消费模型完全兼容。
- **风险 2：高频流式 `text-delta` / `reasoning-delta` 导致前端或 IPC 重渲染卡顿**
  - 缓解：Node 侧 `LocalWorkHub` 对同一 `(sessionId, kind)` 增量做 50ms 批合并后再下发 IPC；前端流式区独立于历史轮次列表渲染，且在收到对应 durable `message` 或 `turn_end` 时立即清空内存增量避免重复显示。
- **风险 3：Desktop 本机直连握手或运行中途异常（如本机节点重启）导致侧边栏卡死**
  - 缓解：本地直连 WS 断开或 `prepare` 失败时，自动平滑回退至 IM Work 通路继续展示与刷新（收到明确 `revoked` 帧时则直接展示已删除/失权态不误回退），保证不白屏、不卡死。
- **回退方案**：若出现严重回归，可通过移除 `IdentityCardPopover` 侧边栏打开分支与 `/desktop/v1/work/prepare` 探测回退到既有整页跳转与 IM 拉取路径，不影响既有数据库结构或消息链路。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM Server + Node + Frontend） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile default`（或 `--profile daily`） | `curl -fsS "$IM_URL/health"` 返回 `{"status":"ok"}` |
| Desktop Rust 宿主单测/校验 | 无常驻服务 | `cd apps/desktop && cargo test --lib` | 所有 Rust 单测通过 |

- 仓库外前置：本机 `e2e_config` 指向的可用模型服务（用于真实模型执行旅程验收与录屏），`ffmpeg` 与前端已安装的 `playwright` Chromium（用于录屏转码与自检）。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | `[reviewer]` 退出标准 | `[worker]` 退出标准 |
|---|---|---|---|---|---|
| `M1-sidebar-live-work` | 无 | `G1` | `packages/product-contracts/src/{desktop-http,desktop-local-wire}.ts`、`scripts/generate-desktop-http.ts`、`scripts/contract-inventory/transport-owners.ts`、`packages/cli-runtime/src/{drivers/*,runtime/cli-main-runtime.ts}`、`packages/personal-assistant/src/{inbox,presentation}.ts`、`apps/node/src/{local-work-projection,local-work-hub,local-bridge,main}.ts`、`apps/desktop/src/{host_server,lan,generated_desktop_*}.rs`、`src/IM/frontend/src/{desktop/desktop-api.ts,desktop/desktop-work-stream.ts,features/chat/artifacts/*,features/chat/components/identity-card-popover.tsx,i18n/*}` | 1) 在聊天中点 Agent 头像浮层，保留名称与配置齿轮入口，点击「工作记录」在右侧边栏打开只读 Work 标签且不离开聊天；2) 多标签可与 Artifact 文件及多个 Agent Work 共存、调宽、展开、抽屉/移动端适配且切号清空；3) 右侧时间流清晰展示思考折叠、工具调用行及参数/结果展开、中间 Markdown 文字、子执行钻取返回、智能跟随滚动、顶部跳转完整 Work 页及严格只读边界；4) Desktop 本机 Agent 走本地直连实时流（零 IM 绕道），远端/Web 透明回退 IM；5) 已交付完整 H.264 MP4 体验录屏与关键帧校验 | 1) `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts` 全绿；2) `pnpm build && pnpm typecheck` 全绿；3) 新增并通过 `cli-runtime`、`presentation` (`tokenUsage`)、Node `local-work-projection`/`local-work-hub`/`local-bridge`、Desktop Rust `cargo test --lib` 及前端 Vitest 单测（单测试文件 `<= 400` 行）；4) 通过 `docs_check.py`、`check_platform_parity.py` 与 `test_runtime_dependency_contract.py`；5) 隔离实栈真实浏览器端到端跑通并生成 H.264 MP4 录屏 |
