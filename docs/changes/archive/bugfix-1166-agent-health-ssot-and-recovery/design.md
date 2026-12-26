# bugfix-1166: 统一 Agent 运行健康态单一事实源与新轮次早恢复 — 技术方案

> 对齐: incident.md v1

## Changelog

## 现状分析

### 涉及范围

- **节点持久化健康存储与 PA/DSH 状态机**：
  - `packages/personal-assistant/src/inbox.ts`（`InboxStore`）：当前维护 `agent_health_outbox` SQLite 表（L118），提供 `saveHealthReport`、`pendingHealthReports`、`confirmHealthReport`（L606–L627），删除清理位于 `purgeAgent`（L335、L352），另有 `onJournalAppended` 监听模式（L380）。当前缺少健康态读取、变更监听、幂等去重与外部 CLI 暂停派生接口。
  - `packages/personal-assistant/src/global-agent.ts`（`GlobalAgent`）：主轮次事件投影入口为 `projectRootPage`（L2272），对全部 `mode === 'global'` 的 Agent（含 DSH 与外部 CLI）执行，并在开放轮次中通过 `workSuffix` 从 `prior.replayFrom` 重放当前轮事件。目前仅在 `turn/end` 且 `terminalKind === 'completed'` 时无条件写入 `healthy`（L2356）；对外部 CLI 失败调用纯正则 `classifyAgentFailure({ ..., mainRuntime })` 会绕过零 Token 认证探针；且 `drainReceiptQueue('im')`（L532–L598）在 `agent.health.report` 遭遇瞬时错误且 `pendingRelays` 为空时未安排退避重试。
- **外部 CLI 主运行时**：
  - `packages/cli-runtime/src/runtime/cli-main-runtime.ts`（`CliMainRuntime`）：`confirmTurnModelOutput`（L1910–L1935）追踪每轮首次有效模型输出 `slot.activeTurnHasModelOutput` 并写入 `ledger.recordTurnModelOutput`；`handleTurnFailure`（L1831–L1895）通过零 Token 探针 `confirmCliAuth` 裁决 `cli_auth_required` / `cli_rate_limited` 后将结果写入 `ledger.upsertModelRun` 的 `error.code`（`healthCategory ?? state`）并触发 `onHealthSignal`；`recoverAgent`（L530–L561）尚未复位内存中的 `slot.state === 'degraded_paused'`。
- **节点宿主组装与本机直连**：
  - `apps/node/src/runtime-hosts.ts`（`createRuntimeHosts`）：单独维护进程内 `cliDegradedAgents = new Set<string>()`（L132），且 `reportCliHealthToIm`（L135–L165）直接 `relay.request('agent.health.report', ...)` 即发即弃（`!relay.ready` 或失败即丢）。
  - `apps/node/src/local-node-service.ts`：`work.snapshot(...)`（L188）仅依据 `cliDegradedAgents.has(agentId)` 返回 `health`，对 DSH Agent 恒返回 `{ state: 'healthy' }`，且缺失故障元数据。
  - `apps/node/src/local-work-hub.ts` 与 `apps/node/src/relay-session.ts`：`LocalWorkHub` 仅广播 `journal | stream | progress | revoked`，未订阅/广播健康变更；`relay-session.ts` 重连恢复回调 `recoverAfterReady('relay-registration', ...)`（L196–L202）未显式触发 `globalProduct.scheduleReceipts()`。
  - `apps/node/src/runtime-product-bridge.ts`（`createHostSchedule` / `createNodeClock`）、`apps/node/src/agent-configuration-service.ts`（`recoverAssistant` L127、`operations.apply` L560–L562）、`apps/node/src/agent-lifecycle-host.ts`（L73、L172）、`apps/node/src/main.ts`（L231、L366）：6 处直接读写 `cliDegradedAgents`，当前尚未统一注入 `InboxStore` 健康端口，且 `recoverAssistant` 仅删本地 `Set` 未通知 IM Server。
- **Web / Desktop 前端与 iOS 原生客户端**：
  - `src/IM/frontend/src/desktop/desktop-work-stream.ts` 与 `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-stream.ts`：IM 模式已订阅 `agent.status_changed` 触发防抖刷新（L894–L905），但未直接原地应用 `health` 补丁，且 `local_direct` 模式不支持实时健康事件。
  - `src/IM/frontend/src/features/chat/components/identity-card-popover.tsx`：`progress` 仅在 `activityDisplayStatus === "online"` 启用（L485），遮蔽了 `degraded` 下的首调重试；同时 `waiting = retry || progress?.quiet` 未按态隔离，`latest_tool`（L552）仅检查 `mainStatus` 导致「运行异常」与「最近调用工具」同框。
  - `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx`：`saw-status-dot`（L1732）在 `isDegraded && isWorking` 时仍点亮绿色 `is-working` 脉冲点；`statusText`（L1719）在 `isDegraded + retrying` 时未显示「正在重试」；异常横幅（L1790）未排除 `isDisabled || isStopping`。
  - `src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift`：`AgentActivityPresentation.headline(for:)` 与内容区在 `.degraded` 下隐藏了 `progress.retry`。
- **架构防回归门禁**：
  - `tests/contract/test_runtime_dependency_contract.py`：现有自动化架构边界检查（归属 CI `NODE_CONTRACT_TESTS`）。

### 既有约束

- 遵循 `AGENTS.md` 分层红线：`apps/node` 仅经 `@nano/dsh-integration/client` 管子进程，PA/Channels/IM 不 import DSH；不修改 DSH 运行时内部实现；不引入新的 HTTP 内核服务。
- 复用既有 `agent.health.report` 网关帧与 `@nano/product-contracts` 已导出的 `AgentHealthSummary` 类型（不修改 `packages/product-contracts/` 线上兼容契约）；`work_event.event` 在 `desktop-local-wire.ts:272` 与 `generated_desktop_local.rs:978` 已为 `z.json()` 透传。
- 外部 CLI 异常暂停周期唤醒语义不变：仅经零 Token 探针裁决的 `cli_auth_required` 与 `cli_rate_limited` 暂停 `hostScheduler` / `cliDreamingRunner` / 后台 heartbeat / proactive，不得把未探针确认的普通 401 或 DSH 超时误判为暂停后台调度。
- IM Server `upsertAgentHealth`（`apps/im-server/src/agent-health.ts`）校验 `occurred_at` 为 ISO-8601 字符串并基于 `Date.parse` 单调防倒退，所有节点侧健康写入的 `occurred_at` 必须统一为 ISO-8601 字符串。

### 可复用能力

- **用**：`InboxStore` 的 `agent_health_outbox` SQLite 表与 `onJournalAppended` 监听模式（扩展为唯一节点健康 SSOT，支持去重读写与 `onHealthChanged`）。
- **用**：`GlobalAgent.scheduleReceipts()` / `drainReceiptQueue('im')` 可靠外发通道（补齐健康上报瞬时失败退避重试与重连无条件补发）。
- **用**：`packages/dsh-integration/src/work-page.ts:16-22` 已在 `assistant/attempt` 上产出的 `data.first_output_ms`（已排除空心跳与仅工具名）及 `CliMainRuntime.confirmTurnModelOutput`（`slot.activeTurnHasModelOutput`）。
- **用**：`CliMainRuntime.handleTurnFailure` 已写入 `ledger.upsertModelRun` 的探针裁决结果 `error.code = healthCategory ?? state`。
- **删**：`apps/node/src/runtime-hosts.ts` 的 `cliDegradedAgents` 内存 `Set` 与裸 `relay.request('agent.health.report', ...)` 即发即弃路径。

### 相关历史

- `feat-926` 引入 `agent_health` 与 `agent_health_outbox`，确定了 `turn/end` 结算健康态。
- `feat-989` 统一了 6 档 `AgentDisplayStatus` 前端映射函数，但未收口节点健康事实源，也未处理 `degraded` 与长轮次运行中并存的问题。
- `feat-1006` 引入 `progress` / `retrying` / `quiet` 等待投影，但身份名片与 iOS 近况页将其限定在 `online` 态。
- `feat-1022` 引入 Desktop 本机直连 `local-node-service` 与 `LocalWorkHub`，因当时节点缺少统一的 `inbox.readAgentHealth`，只读了 `cliDegradedAgents`，造成本机直连对 DSH 恒报健康。
- `bugfix-1052` 补齐了 CLI 降级回收与 `degraded_paused`，沿用了 `cliDegradedAgents` 内存集合。

## 架构总览

将节点侧分散的“DSH SQLite outbox + CLI 内存 Set + CLI 裸发 RPC”收口为 **唯一持久化节点健康 SSOT（`InboxStore.agent_health_outbox`）**，明确 DSH / Global CLI / SingleThread CLI 的**单一写入主权**，并同时打通 IM 可靠队列与 Desktop 本机直连实时推送：

```mermaid
flowchart LR
  DSH["GlobalAgent.projectRootPage<br/>(Global DSH & Global CLI 唯一轮次写入者)<br/>first_output_ms · assistant/message · tool/call · turn/end"] --> SSOT
  CLI_ST["CliMainRuntime.onHealthSignal<br/>(SingleThread CLI 唯一写入者 +<br/>Global CLI 首包早恢复)"] --> SSOT
  CFG["Config Recovery / Engine Switch<br/>(agent-configuration-service)"] --> SSOT

  SSOT["Node Health SSOT<br/>InboxStore.agent_health_outbox (SQLite)<br/>ISO occurred_at · 去重广播"]

  SSOT -->|"1. Reliable Outbox Drain<br/>(GlobalAgent.drainReceiptQueue + backoff + reconnect)"| IM["IM Server<br/>agent_health + agent.status_changed"]
  SSOT -->|"2. Live Callback<br/>(inbox.onHealthChanged)"| HUB["LocalWorkHub<br/>kind: 'health'"]
  SSOT -->|"3. Snapshot Read<br/>(inbox.readAgentHealth)"| LOCAL["local-node-service<br/>work.snapshot().health"]
  SSOT -->|"4. Derived Predicate<br/>(inbox.isCliPausedDegraded)"| SCHED["hostScheduler / cliDreamingRunner / Heartbeat / Proactive"]

  IM --> WEB["Web / Desktop Identity Card & IM Work"]
  IM --> IOS["iOS AgentActivityView & Work"]
  HUB --> DESK["Desktop local_direct Sidebar"]
  LOCAL --> DESK
```

- **改造前**：DSH 写 outbox（`local-node-service` 不读）、CLI 写内存 `Set` 并裸发 RPC（断网即丢、重启即丢）、恢复仅在 `turn/end` 触发；外部 CLI Global Agent 存在双写与纯正则绕过探针隐患。
- **改造后**：所有健康写操作只进 `InboxStore.saveHealthReport`（带严格 ISO-8601 `occurred_at` 与状态去重）；所有节点内健康读取只读 `InboxStore.readAgentHealth`；所有 IM 上报只经 `GlobalAgent.drainReceiptQueue` 可靠外发（含失败退避与重连无条件补发），并经 `inbox.onHealthChanged` 同步推送至 `LocalWorkHub`。

## 关键决策

1. **新轮次在收到「首个有效模型输出或工具调用」时立即将 `degraded` 收敛为 `healthy`，且按页最终结论一次性提交、绝不因重放或合并批次闪绿**
   - **理由**：`turn/start` 时尚未证明上游模型已恢复，连续 401/429 时会绿点闪烁；等到 `turn/end` 会让数分钟乃至数十分钟的长轮次全程标为「运行异常」。DSH 在新增事件区间（`event.seq > prevThroughSeq`）观察到 `assistant/attempt (typeof first_output_ms === 'number')`、`assistant/message`、`tool/call` 或 `tool/result`，以及外部 CLI 在 `confirmTurnModelOutput` 首次确认有效模型输出时，直接证明模型已恢复。
   - **关键不变量**：
     - 所有 `occurred_at` 统一使用 ISO-8601 字符串 `new Date(event.time ?? this.clockNow()).toISOString()`，保证与 SQLite `TEXT` 单调比较及 IM Server 校验完全一致；
     - `projectRootPage` 仅评估 `event.seq > prevThroughSeq` 的新增事件，并在单页循环收口后仅写一次最终健康结论（若同一页同时包含早恢复事件与本轮 `turn/end (failed)`，直接落盘 `degraded`，不发出中间态 `healthy` 广播）；
     - 同步处理 `projectRootPage` L2299–L2305 的 retry/stream-only fast-path，使长纯文本流式轮次也能在首个 `first_output_ms` 到达时立即收敛。
   - **拒绝备选**：仅改 UI 覆盖 `degraded`（导致头像点、@候选、PA 查询与工作栏继续分裂）；在 `turn/start` 清除（连续报错反复闪绿）。

2. **确立外部 CLI 单一写入主权并保留零 Token 认证探针语义，彻底删除 `cliDegradedAgents` 内存集合**
   - **理由**：彻底消除 `CliMainRuntime.onHealthSignal` 与 `GlobalAgent.projectRootPage` 对外部 CLI Global Agent 的并发双写竞态，并防止普通下游 401/403 报错绕过 `confirmCliAuth` 探针误停后台调度。
   - **主权分工**：
     - **Global Agent（含 DSH 与外部 CLI）**：轮次终态降级与完成由 `GlobalAgent.projectRootPage` 唯一落盘；对外部 CLI（`!dsh`），`projectRootPage` 调用 `classifyAgentFailure({ code, message, model })`（不传 `mainRuntime`），从而**仅信任 `CliMainRuntime.handleTurnFailure` 经零 Token 探针裁决后写入 `error.code` 的 `'cli_auth_required'` / `'cli_rate_limited'`**，未探针确认的普通 401 归类为 `'auth_failed'`，绝不误触发 `isCliPausedDegraded`。
     - **SingleThread 外部 CLI（`mode !== 'global'`）**：不走 `projectRootPage`，由 `runtime-hosts.ts` 的 `onHealthSignal` 唯一写入 `InboxStore.saveHealthReport` 并调用 `globalProduct.scheduleReceipts()`。
     - **外部 CLI Global Agent 首次流式输出早恢复**：`confirmTurnModelOutput` 触发 `onHealthSignal({ status: 'healthy' })` 时，`runtime-hosts.ts` 仅当 `inbox.readAgentHealth(agentId)?.state === 'degraded'` 才写入 `healthy` 并调度外发（由于 `saveHealthReport` 具备状态去重，后续 `projectRootPage` 的 `assistant/message` 或 `turn/end (completed)` 为零开销幂等无操作，不产生重复广播或 RPC）。
     - **手动恢复闭环**：`CliMainRuntime.recoverAgent` 同步将内存中的 `slot.state === 'degraded_paused'` 复位为 `'hibernated'`（已 detach 驱动后），避免恢复后继续抑制第 2051 行的 Worker 回调入队；`agent-configuration-service.ts` 的 `recoverAssistant` 与 `operations.apply` 均通过统一健康写入入口上报 `healthy`。
   - **防回归**：在 `tests/contract/test_runtime_dependency_contract.py` 增加静态契约检查，禁止 `apps/node/src/` 出现 `cliDegradedAgents` 或直接调用 `relay.request('agent.health.report'`。

3. **健康持久化去重、瞬时失败退避重试、重连无条件外发与 `LocalWorkHub` 实时推送**
   - **理由**：
     - `InboxStore.saveHealthReport` 对“已确认 `healthy` → 再次写入 `healthy`”做幂等短路（不重置 `confirmed=0`、不触发 `onHealthChanged`、不发重复 RPC），同时保留“冷启动无记录 `null` → 首次写入 `healthy`”一次外发以自愈升级前 IM 残留态；仅在健康状态或故障元数据实质变更且单调写入生效时触发 `onHealthChanged`。
     - `GlobalAgent.drainReceiptQueue('im')` 增加 `healthRetryNeeded` 标记，解决 `pendingRelays` 为空时健康上报瞬时失败永不重试的隐性死锁。
     - `relay-session.ts` 的 `recoverAfterReady('relay-registration', ...)` 显式调用 `options.scheduleReceipts()`（在 `main.ts` 接至 `globalProduct.scheduleReceipts()`），保证重连后无论分区休眠或生命周期受限，待确认的 `agent_health_outbox` 记录都能无条件外发。
     - `relay-session.ts` 复用 `onJournalAppended` 模式注册 `inbox.onHealthChanged -> localWorkHub.publishHealth`，打通 Desktop 本机直连实时同步。

4. **Web/Desktop 身份名片、右侧工作栏与 iOS 近况页四处展示口径完全对齐**
   - **理由**：消除 `degraded + running` 短暂首调窗口内的所有视觉矛盾：
     - `identity-card-popover.tsx`：`progress` 在 `online || degraded` 下可读，但 `waiting = retry || (activityDisplayStatus === "online" && progress?.quiet)`（绝不在 `degraded` 下泄漏 `quiet` 久等文案）；`latest_tool` 显式加 `activityDisplayStatus === "online"` 护栏，杜绝「运行异常」下出现运行中工具行。
     - `sidebar-agent-work-view.tsx`：`isDegraded = !isDisabled && !isStopping && !isOffline && view?.health?.state === "degraded"`（停用/停用中不挂异常横幅）；`statusText` 在 `isDegraded && isRetrying` 时展示「正在重试」；`saw-status-dot` 优先级改为 `isOffline || isDegraded ? " is-warn" : isWorking ? " is-working" : ""`（杜绝 `degraded + running` 亮绿色工作脉冲点同时挂异常横幅）。
     - `sidebar-agent-work-stream.ts`：`local_direct` 消费 `{ kind: 'health', health }` 实时更新 `view.health`；IM 模式在既有 `agent.status_changed` 监听（L898）中直接原地合并 `event.payload.health`（消除 280ms 防抖闪跳），再沿用 `scheduleRefresh()` 补齐完整视图。
     - `AgentActivityView.swift`（iOS）：`AgentActivityPresentation.headline(for:)` 在 `.degraded` 且 `main_execution == "running"` 且 `progress?.retry != nil` 时返回「正在重试」，视图内容区在同条件下展示重试等待详情，`latest_tool` 保持仅在 `.online` 展示。

## 接口与数据流

### 主流程时序（失败 → 首调重试无闪绿 → 首包早恢复 → 双通道同源收敛）

```mermaid
sequenceDiagram
  participant RT as DSH / CLI Runtime
  participant GA as GlobalAgent / Node Host
  participant SSOT as InboxStore (SQLite SSOT)
  participant HUB as LocalWorkHub (local_direct)
  participant IM as IM Server (agent_health)
  participant UI as Web / Desktop / iOS

  RT->>GA: Turn N ends with timeout / probe-verified CLI error
  GA->>SSOT: saveHealthReport(agentId, {state: 'degraded', ..., occurred_at: ISO})
  SSOT-->>HUB: onHealthChanged -> publishHealth({state: 'degraded', ...})
  HUB-->>UI: Desktop local_direct updates view.health = degraded (warn dot + banner)
  GA->>IM: agent.health.report(degraded) [outbox drain + backoff + reconnect]
  IM-->>UI: agent.status_changed -> degraded

  RT->>GA: Turn N+1 starts & retries first LLM call (no model output yet)
  Note over SSOT,UI: Health stays degraded (zero green flicker)<br/>Identity Card / Sidebar / iOS show "正在重试" (no quiet, no latest_tool)

  RT->>GA: Turn N+1 first_output_ms / assistant/message / tool/call / confirmTurnModelOutput
  GA->>SSOT: saveHealthReport(agentId, {state: 'healthy', occurred_at: ISO})
  SSOT-->>HUB: onHealthChanged -> publishHealth({state: 'healthy'})
  HUB-->>UI: Desktop local_direct clears degraded immediately
  GA->>IM: agent.health.report(healthy) [outbox drain]
  IM-->>UI: agent.status_changed -> healthy ("工作中" + latest_tool)
```

### 关键模块与接口改动

1. **`InboxStore`（`packages/personal-assistant/src/inbox.ts`）**：
   - `saveHealthReport(agentId: string, payload: Record<string, unknown>): { changed: boolean; queued: boolean }`：
     - 校验并规范 `occurred_at` 为 ISO-8601 字符串（缺省回退 `new Date(this.clockNow()).toISOString()`）；
     - 若库内已有 `state === 'healthy'` 且 `confirmed === 1` 且新上报仍为 `healthy`，直接返回 `{ changed: false, queued: false }`；
     - 保留单调 `occurred_at >=` SQLite UPSERT；实际生效时（`changes > 0`）比较前后投影摘要，实质变化时触发所有 `onHealthChanged` 监听器；
     - `purgeAgent`（L352）继续清理 `agent_health_outbox` 记录。
   - `readAgentHealth(agentId: string): AgentHealthSummary | null`：从 `agent_health_outbox` 投影标准 `AgentHealthSummary`。
   - `isCliPausedDegraded(agentId: string): boolean`：派生自 `readAgentHealth(agentId)`，仅当 `state === 'degraded'` 且 `failure_category` 为 `'cli_auth_required' | 'cli_rate_limited'` 返回 `true`。
   - `onHealthChanged(listener: (agentId: string, health: AgentHealthSummary) => void): () => void`。
2. **`GlobalAgent`（`packages/personal-assistant/src/global-agent.ts`）**：
   - `projectRootPage`：
     - 记录 `const prevThroughSeq = prior?.throughSeq ?? -1`；
     - 在 L2299–L2305 的 retry/stream-only fast-path 中，若 `!stopped` 且 `inbox.readAgentHealth(binding.agentId)?.state === 'degraded'` 且存在 `event.seq > prevThroughSeq && event.type === 'assistant/attempt' && typeof event.data.first_output_ms === 'number'`，以 `new Date(event.data.first_output_ms).toISOString()`（取 `max(first_output_ms, event.time)` 的 ISO 串）写入 `healthy` 并 `scheduleReceipts()`；
     - 在主事件循环中仅对 `event.seq > prevThroughSeq` 追踪单页收口变量 `pendingHealthReport`：遇到早恢复事件（`assistant/attempt` 含 `first_output_ms`、`assistant/message`、`tool/call`、`tool/result`）且当前有效状态为 `degraded` 时暂存 `healthy`；遇到 `turn/end` 时按终态覆盖（`completed` → `healthy`、`interrupted` → 保留暂存态不降级、失败 → `degraded`，其中 `!dsh` 调用 `classifyAgentFailure({ code, message, model })` 不传 `mainRuntime`）；循环结束后统一调用一次 `inbox.saveHealthReport` 并在 `queued === true` 时 `scheduleReceipts()`。
   - `drainReceiptQueue('im')`：增加 `let healthRetryNeeded = false`，瞬时失败时置 `true`，退避重试条件改为 `if (!deferred.length && !healthRetryNeeded)`。
3. **`CliMainRuntime`（`packages/cli-runtime/src/runtime/cli-main-runtime.ts`）**：
   - `confirmTurnModelOutput`（L1915）：首次置 `slot.activeTurnHasModelOutput = true` 时触发 `this.options.onHealthSignal?.({ agentId: slot.agentId, sessionId: slot.sessionId, runtime, status: 'healthy' })`。
   - `recoverAgent`（L530–L561）：对受控停止并 detach 的 slot，若 `slot.state === 'degraded_paused'` 则复位为 `'hibernated'`。
4. **节点宿主全量接线（`apps/node/src/`）**：
   - 将 `inbox: InboxStore`（或只读/写入健康端口）注入 `createRuntimeHosts`、`createHostSchedule`、`createNodeClock`、`createAgentConfigurationService`、`createLocalNodeService`，**删除全部 6 处 `cliDegradedAgents`**（`runtime-hosts.ts`、`local-node-service.ts`、`runtime-product-bridge.ts`、`agent-configuration-service.ts`、`agent-lifecycle-host.ts`、`main.ts`）：
     - `runtime-hosts.ts`：`reportCliHealthToIm` 改为 `recordCliHealthSignal`：对 `mode !== 'global'`（SingleThread）读写 `degraded`/`healthy` 均经 `inbox.saveHealthReport` + `globalProduct.scheduleReceipts()`；对 `mode === 'global'` 仅在 `status === 'healthy'` 且 `inbox.readAgentHealth(agentId)?.state === 'degraded'` 时经 `inbox.saveHealthReport` + `globalProduct.scheduleReceipts()` 早恢复，不写 `degraded`（避免与 `projectRootPage` 双写）。
     - `runtime-product-bridge.ts`（L58/108/385/463）与 `main.ts`（L366）：`cliDegradedAgents.has(id)` 全部替换为 `inbox.isCliPausedDegraded(id)`。
     - `agent-configuration-service.ts`（`recoverAssistant` L127、`operations.apply` L560–L562）：若 `inbox.readAgentHealth(id)?.state === 'degraded'`，经 `inbox.saveHealthReport(id, { state: 'healthy', occurred_at })` + `globalProduct.scheduleReceipts()` 同步恢复本地与 IM。
     - `agent-lifecycle-host.ts`（L172）：删除 `cliDegradedAgents.delete(agentId)`（`inbox.purgeAgent` 已统一清理）。
     - `local-node-service.ts`（`work.snapshot` L188）：改为 `health: inbox.readAgentHealth(agentId) ?? { state: 'healthy' }`。
     - `local-work-hub.ts` & `relay-session.ts`：新增 `{ kind: 'health'; health: AgentHealthSummary }` 广播与 `publishHealth`；`relay-session.ts` 绑定 `inbox.onHealthChanged -> localWorkHub.publishHealth`，并在 `recoverAfterReady('relay-registration', ...)` 调用 `options.scheduleReceipts()`。
5. **前端与 iOS 展示（`src/IM/frontend/src/`、`src/IM/ios/`）**：
   - `desktop-work-stream.ts` & `sidebar-agent-work-stream.ts`：消费 `{ kind: 'health', health }` 实时更新 `view.health`；IM 模式在 `agent.status_changed` 回调中若携带 `health` 字段则立即原地合并到 `view.health` 并继续触发 `scheduleRefresh()`。
   - `identity-card-popover.tsx`：按决策 #4 调整 `progress`、`waiting`（隔离 `quiet`）与 `latest_tool`（仅 `online`）。
   - `sidebar-agent-work-view.tsx`：按决策 #4 调整 `isDegraded` 优先级、`statusText` 重试文案与 `saw-status-dot` 优先级。
   - `AgentActivityView.swift`：按决策 #4 调整 `AgentActivityPresentation.headline(for:)` 与重试详情展示。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 更新 `identity-card-popover.tsx`、`sidebar-agent-work-view.tsx`、`sidebar-agent-work-stream.ts`、`desktop-work-stream.ts`；由 Vitest 组件/流测试 + 隔离运行栈真实浏览器观察验证。 |
| `Desktop (macOS)` | `shared` | 共享 `src/IM/frontend` WebView 代码；Rust 宿主 `generated_desktop_local.rs:978` 的 `work_event` 以 `z.json()` 透传 `event`，承接 `{ kind: 'health' }`，由 `LocalWorkHub` + `local-node-service` + 前端 `local_direct` 测试与隔离栈验证覆盖。 |
| `Desktop (Windows)` | `shared` | 同 Desktop (macOS)，共享 WebView 与 `work_event` 透传契约，无平台特有差异。 |
| `iOS` | `native-sync` | 同步更新 `src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift` 在 `.degraded` + `running` + `retry` 展示「正在重试」与等待详情，并在 `src/IM/ios/Tests/AgentStatusParityTests.swift` 补齐单测（按 `docs/development/frontend-experience.md` 由编译与单测验证）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 统一 `InboxStore` 健康 SSOT、`GlobalAgent` 早恢复与 outbox 重试、`CliMainRuntime` 首次模型输出早恢复与 `recoverAgent` 复位、节点全量删除 `cliDegradedAgents` 并打通重连补发与 `LocalWorkHub` 推送；三系统共享 TS 源码并由单测、隔离实栈与 `test_runtime_dependency_contract.py` 门禁验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、契约、真实旅程与前端体验审查 | 1. 节点健康是否收口到唯一 SSOT 且无双写/绕过探针/旁路 RPC？<br>2. DSH 与外部 CLI 早恢复（含 `first_output_ms` / `assistant/message` / `tool/call`）、防闪绿、二次失败、`/stop`、断网重连与退避重试是否闭环？<br>3. 在真实隔离运行栈与浏览器中，身份名片与右侧工作栏在「运行异常 → 首调重试 → 首个模型输出/工具调用早恢复」全程是否画面自洽、实时收敛且无矛盾同框？<br>4. iOS 原生 parity、静态防旁路门禁与 canonical delta-spec 是否完全对齐？ | `change-code-review` + `product-journey-review` + `frontend-experience-review`（Stage 4 合并单一审查编组，共享同一隔离运行现场与原始证据） | 1. 启动隔离栈（`./scripts/e2e-up.sh` 或隔离 IM + Node + Web Frontend）在真实浏览器验证完整跨进程状态收敛旅程并保存原始日志/截图与短录屏；<br>2. 实跑 PA / CLI / Node / Frontend Vitest / iOS parity 单测及 `test_runtime_dependency_contract.py`（含反向挑战验证）；<br>3. 核对最终 diff 与 canonical spec 增量、`docs-check` 与 `check_platform_parity`。 |

**关键旅程录屏**: 录制 1 条短关键旅程录屏（桌面 Web 视口 `1280x800`，保存至 `~/.cache/nano-evidence/journeys/bugfix-1166-agent-health-ssot-and-recovery/`），覆盖「助手进入运行异常态 → 新轮次启动/首调重试（无绿点闪烁、展示正在重试、无工具行矛盾）→ 收到首个有效模型输出/工具调用后身份名片与右侧工作栏即时收敛为正常工作」。

## 契约层增量 (delta-spec)

- `docs/specs/gateway/global-agent.md`：
  - **MODIFIED** `### Requirement: 全局 Agent 上报运行健康态、入站处理失败原因并消费对端不可用与失败反馈`（L609）：保留既有 3 个 Scenario（失败上报与备用模型切换不异常、幂等重试完成闭环、协作 `send_message` 对端状态提示与异步失败通知）以及 `turn/end (completed)` 兜底恢复；增补新轮次在获得首个有效模型输出或工具调用时提前上报恢复 `healthy`（单纯 `turn/start` 不清除；同轮后续失败重新进入 `degraded`；恢复后被用户停止保持 `healthy`），以及节点健康 outbox 瞬时失败退避重试与重连补发保证。
  - **MODIFIED** `### Requirement: 外部 CLI 主 Agent 具备完整宿主产品工具、宿主侧安全门禁、原生子代理禁令、差异化上下文缓冲、15 分钟休眠自愈与健康态联动`（L630）：保留既有全部 Scenario 与零 Token 认证探针裁决边界；增补外部 CLI 复用节点统一持久化健康 outbox（断网重连与重启不丢失）、仅探针确认的 `cli_auth_required`/`cli_rate_limited` 暂停周期后台唤醒，及新轮次首个有效模型输出即收敛 `healthy`。
- `docs/specs/im/gateway-relay.md`：no spec delta（IM Server 既有 `upsertAgentHealth` 的 ISO 单调时间守卫、`health_epoch` 去重与 `agent.status_changed` 实时推送已完整支撑新轮次中途早恢复与二次降级）。
- `docs/specs/im/web-chat-ux.md`：
  - **MODIFIED** `### Requirement: Web 聊天可从头像、顶栏、群成员与任务负责人查看统一轻量身份名片`（L973）：保留既有全部 Scenario，明确名片在「运行异常」下不展示运行中工具调用行，避免与异常标题矛盾同框。
  - **MODIFIED** `### Requirement: 聊天界面用头像状态点与轻量系统消息呈现助手故障`（L1153）：保留既有全部 Scenario，明确新一轮获得首个有效模型输出或工具调用后实时收敛回在线绿点（不再滞后到整轮结束）。
  - **MODIFIED** `### Requirement: 按需解释主执行等待`（L1295）：保留既有全部 Scenario，补充处于 `degraded` 且新一轮首调处于自动重试时，名片与右侧工作栏如实展示「正在重试」与等待进展，且不向 `degraded` 态泄漏久等无进展（`quiet`）文案。
  - **MODIFIED** `### Requirement: 聊天右侧并行工作台支持打开只读实时 Agent Work 标签页并与 Artifact 多标签共存`（L1335）：保留既有全部 Scenario，补充本机直连读取节点统一持久化健康 SSOT 并实时接收健康态变更（DSH 与外部 CLI 一致），且异常态运行中不亮绿色工作脉冲点、停用/停用中不挂异常横幅。
- `docs/specs/im/ios-client.md`：
  - **MODIFIED** `### Requirement: iOS 原生客户端同步呈现 Agent 运行异常态、结构化失败提示与重试`（L589）与 `### Requirement: 原生私聊、名片和工作记录同步反映等待`（L732）：保留既有全部 Scenario，补充处于 `degraded` 且新一轮正在自动重试首调时，近况页展示「正在重试」与重试等待说明，与 Web/Desktop 身份名片保持一致。

## 风险与回退

- **风险 1**：DSH `assistant/attempt` 流式首包（`first_output_ms`）在部分上游模型下若输出空推理/心跳，需确保不误判恢复。
  - **缓解**：直接复用 `packages/dsh-integration/src/work-page.ts:16-22` 经 `hasModelOutput` 过滤后的 `first_output_ms`（已排除空心跳与仅工具名）。
- **风险 2**：外部 CLI Global Agent 若先由 `onHealthSignal(healthy)` 早恢复，再由 `projectRootPage` 遇到同轮 `turn/end (failed)`，可能出现乱序时间戳。
  - **缓解**：均使用统一 ISO-8601 单调时间戳，且 `turn/end` 发生晚于首包输出，SQLite 与 IM Server 单调比较确保后续失败准确覆盖早恢复。
- **回退方案**：未修改 SQLite 表结构与跨端 wire schema，如遇异常可直接 revert 本 unit 提交，零数据迁移负担。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM Server + Node + Web Frontend） | `cd <worktree> && ./scripts/e2e-down.sh` | `cd <worktree> && ./scripts/e2e-up.sh --profile daily`（或隔离端口单栈脚本启动 IM Server + Node + Web Frontend） | `curl -sf http://127.0.0.1:<im_port>/healthz` 与 Web 页面可打开且节点显示在线 |

**Review 驱动方式**:
1. 在受审 worktree 冻结版本下，复用已启动的隔离运行栈（或按上表启动）与浏览器工具，复核真实页面中「运行异常 → 新轮次首调重试 → 首个有效输出/工具调用后名片与右侧工作栏实时收敛」的画面与状态；同时核对关键旅程录屏文件。
2. 实跑受影响包的自动化测试（`packages/personal-assistant`、`packages/cli-runtime`、`apps/node`、`src/IM/frontend`、`tests/contract/test_runtime_dependency_contract.py` 及 iOS `AgentStatusParityTests`）。
3. **所有独立审查完成并收口前，禁止提前执行 `./scripts/e2e-down.sh` 或清理隔离目录**。

**验收前置**: Node.js / pnpm / Python 3（仓库既有环境）；如验 iOS 原生编译测试需本机 Xcode 工具链。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-health-ssot` | 统一节点健康 SSOT、早恢复、双通道同步与全端对齐 | 无 | A | `packages/personal-assistant/src/`, `packages/cli-runtime/src/`, `apps/node/src/`, `src/IM/frontend/src/`, `src/IM/ios/`, `tests/contract/test_runtime_dependency_contract.py`, 对应测试文件 | `[reviewer]` 1. 真实隔离运行栈 + 浏览器实测确认：上一轮失败后新轮次首调重试期间不闪绿、名片与侧栏一致展示「正在重试」且「运行异常」下无工具行与无 `quiet` 泄漏；收到首个有效模型输出/工具调用后立即收敛为正常工作，本机直连与 IM 口径一致。<br>2. 跨轮次状态机测试证明：`turn/start` 无输出不闪绿、恢复后再次失败回 `degraded`、恢复后 `/stop` 保持 `healthy`、外部 CLI 零 Token 探针不被绕过且断网/重启/重连不丢健康态、停用/停用中侧栏不挂异常横幅。<br>3. 交付关键旅程短录屏并核对 Web/iOS 状态与 canonical delta-spec 完全一致。<br>`[worker]` 1. 节点侧删除全部 `cliDegradedAgents` 与绕过 outbox 的裸 `agent.health.report` 调用，`test_runtime_dependency_contract.py` 静态拦截并完成反向挑战验证。<br>2. 补齐 `InboxStore`、`GlobalAgent`、`CliMainRuntime`、`apps/node`、`src/IM/frontend`、`src/IM/ios` 完整时序与边界单测并全绿。<br>3. `scripts/docs-check`、`scripts/check_platform_parity.py` 及受影响包 typecheck/测试全绿，保存隔离验收原始日志与关键旅程录屏路径。 |
