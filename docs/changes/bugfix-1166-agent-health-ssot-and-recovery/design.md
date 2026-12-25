# bugfix-1166: 统一 Agent 运行健康态单一事实源与新轮次早恢复 — 技术方案

> 对齐: incident.md v1

## Changelog

## 现状分析

### 涉及范围

- **节点持久化健康存储与 PA/DSH 状态机**：
  - `packages/personal-assistant/src/inbox.ts`：当前维护 `agent_health_outbox` SQLite 表，提供 `saveHealthReport`、`pendingHealthReports`、`confirmHealthReport`，但缺少读取入口、变更通知回调与外部 CLI 暂停派生接口。
  - `packages/personal-assistant/src/global-agent.ts`：负责 DSH/Global 轮次事件投影（`drainWork`）与 IM 回执/健康上报队列（`drainReceiptQueue`）。目前仅在 `turn/end` 且 `terminalKind === 'completed'` 时写 `healthy`，且 `drainReceiptQueue` 在 `agent.health.report` 瞬时失败且 `pendingRelays` 为空时未触发退避重试。
- **外部 CLI 主运行时**：
  - `packages/cli-runtime/src/runtime/cli-main-runtime.ts`：已有每轮首次有效模型输出追踪点 `slot.activeTurnHasModelOutput`（`recordTurnModelOutput`），但 `onHealthSignal({ status: 'healthy' })` 仅在整轮 `outcome.state === 'completed'` 时发出。
- **节点宿主组装与本机直连**：
  - `apps/node/src/runtime-hosts.ts`：单独维护进程内 `cliDegradedAgents = new Set<string>()`，并通过 `relay.request('agent.health.report', ...)` 即发即弃（`!relay.ready` 时直接丢弃）。
  - `apps/node/src/local-node-service.ts`：`work.view()` 仅依据 `cliDegradedAgents.has(agentId)` 返回 `health`，对 DSH Agent 恒返回 `{ state: 'healthy' }`，且丢失故障元数据。
  - `apps/node/src/local-work-hub.ts` 与 `apps/node/src/relay-session.ts`：`LocalWorkHub` 仅广播 `journal | stream | progress | revoked`，未订阅和广播健康态变化。
  - `apps/node/src/runtime-product-bridge.ts`、`apps/node/src/agent-configuration-service.ts`、`apps/node/src/agent-lifecycle-host.ts`、`apps/node/src/main.ts`：多处直接读写 `cliDegradedAgents`，且 `recoverRoot` 仅删除本地 `Set` 未通知 IM Server。
- **Web / Desktop 前端与 iOS 原生客户端**：
  - `src/IM/frontend/src/desktop/desktop-work-stream.ts` 与 `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-stream.ts`：消费本机直连事件与 IM `agent.status_changed` 更新侧栏工作流视图。
  - `src/IM/frontend/src/features/chat/components/identity-card-popover.tsx`：`progress` 仅在 `activityDisplayStatus === "online"` 时启用（遮蔽了 `degraded` 下的首调重试），而 `latest_tool` 仅检查 `mainStatus`（导致 `运行异常` 与 `最近调用` 同框）。
  - `src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift`：`AgentActivityPresentation.headline(for:)` 与详情区在 `.degraded` 下隐藏了 `progress.retry`。
- **架构防回归门禁**：
  - `tests/contract/test_runtime_dependency_contract.py`：现有自动化架构边界检查（在 CI `NODE_CONTRACT_TESTS` 中运行）。

### 既有约束

- 遵循 `AGENTS.md` 分层红线：`apps/node` 仅经 `@nano/dsh-integration/client` 管子进程，PA/Channels/IM 不 import DSH；不修改 DSH 运行时内部实现；不引入新的 HTTP 内核服务。
- 复用既有 `agent.health.report` 网关帧与 `AgentHealthSummary` 契约，不破坏现有 `packages/product-contracts/` 线上兼容格式（`work_event.event` 在 `desktop-local-wire.ts` 与 `generated_desktop_local.rs` 中本即为 `z.json()` 透传，无需破坏性变更 Rust 生成契约）。
- 外部 CLI 异常暂停周期唤醒语义不变：仅 `cli_auth_required` 与 `cli_rate_limited` 暂停 `hostScheduler` / `cliDreamingRunner` / 后台 heartbeat，不得误把普通 DSH 网络超时扩大为暂停后台调度。
- IM Server `upsertAgentHealth` 已有基于 `occurred_at` 的单调防倒退与 `health_epoch` 去重逻辑，恢复早报与迟到旧回执的顺序安全得以保留。

### 可复用能力

- **用**：`GlobalInbox.agent_health_outbox` SQLite 表与单调 `occurred_at` UPSERT（扩展读/监听方法成为唯一节点 SSOT）。
- **用**：`GlobalAgent.scheduleReceipts()` / `drainReceiptQueue('im')` 可靠外发通道（补齐健康上报瞬时失败退避重试，统一承接 DSH + 外部 CLI + 配置恢复上报）。
- **用**：`relay-session.ts` 的 `inbox.onJournalAppended -> localWorkHub.publishJournalEvent` 模式（同模式新增 `inbox.onHealthChanged -> localWorkHub.publishHealth`）。
- **用**：`CliMainRuntime` 既有的 `slot.activeTurnHasModelOutput` 首次模型输出标记点。
- **删**：`apps/node/src/runtime-hosts.ts` 中的 `cliDegradedAgents` 内存 `Set` 与裸 `relay.request('agent.health.report')` 即发即弃路径。

### 相关历史

- `feat-926` 引入 `agent_health` 与 `agent_health_outbox`，确定了 `turn/end` 结算健康态。
- `feat-989` 统一了 6 档 `AgentDisplayStatus` 前端映射函数，但未收口节点健康事实源，也未处理 `degraded` 与长轮次运行中并存的问题。
- `feat-1006` 引入 `progress` / `retrying` 等待投影，但身份名片与 iOS 近况页将其限定在了 `online` 态。
- `feat-1022` 引入 Desktop 本机直连 `local-node-service` 与 `LocalWorkHub`，因当时节点缺少统一的 `inbox.readAgentHealth`，只读了 `cliDegradedAgents`，造成本机直连对 DSH 恒报健康。
- `bugfix-1052` 补齐了 CLI 降级回收与 `degraded_paused`，沿用了 `cliDegradedAgents` 内存集合。

## 架构总览

将节点侧分散的“DSH SQLite outbox + CLI 内存 Set + CLI 裸发 RPC”三套路径收口为 **唯一持久化节点健康 SSOT（`GlobalInbox`）**，并同时打通 IM 可靠队列与 Desktop 本机直连实时推送：

```mermaid
flowchart LR
  DSH["GlobalAgent (DSH)<br/>assistant/message · tool/call · tool/result<br/>turn/end"] --> SSOT
  CLI["CliMainRuntime (Codex/Claude/AGY)<br/>first model output · auth/rate-limit · complete"] --> SSOT
  CFG["Config Recovery / Engine Switch<br/>(agent-configuration-service)"] --> SSOT

  SSOT["Node Health SSOT<br/>GlobalInbox.agent_health_outbox (SQLite)"]

  SSOT -->|"1. Reliable Outbox Drain<br/>(GlobalAgent.drainReceiptQueue + backoff)"| IM["IM Server<br/>agent_health + agent.status_changed"]
  SSOT -->|"2. Live Callback<br/>(inbox.onHealthChanged)"| HUB["LocalWorkHub<br/>kind: 'health'"]
  SSOT -->|"3. Snapshot Read<br/>(inbox.readAgentHealth)"| LOCAL["local-node-service<br/>work.view().health"]
  SSOT -->|"4. Derived Predicate<br/>(inbox.isCliPausedDegraded)"| SCHED["hostScheduler / cliDreamingRunner / Heartbeat"]

  IM --> WEB["Web / Desktop Identity Card & IM Work"]
  IM --> IOS["iOS AgentActivityView & Work"]
  HUB --> DESK["Desktop local_direct Sidebar"]
  LOCAL --> DESK
```

- **改造前**：DSH 写 outbox（`local-node-service` 不读）、CLI 写内存 `Set` 并裸发 RPC（断网即丢、重启即丢）、恢复仅在 `turn/end` 触发。
- **改造后**：所有健康写操作只进 `GlobalInbox.saveHealthReport`；所有节点内健康读取（本机直连快照、CLI 调度暂停判定、早恢复判定）只读 `GlobalInbox.readAgentHealth`；所有健康上报只经 `GlobalAgent.drainReceiptQueue` 可靠外发至 IM，并经 `inbox.onHealthChanged` 同步推送至 `LocalWorkHub`。

## 关键决策

1. **新轮次在收到「首个有效模型输出或工具调用」时立即将 `degraded` 收敛为 `healthy`，而非 `turn/start` 或等到 `turn/end`**
   - **理由**：`turn/start` 时尚未证明上游模型已恢复，若持续 401/429 会导致绿点闪烁；等到 `turn/end` 会让数分钟乃至数十分钟的正常长轮次全程标为「运行异常」。首个有效模型输出（DSH 的 `assistant/message`、`tool/call`、`tool/result`；CLI 的首次 `activeTurnHasModelOutput`）直接证明模型与通道已恢复工作，既零闪烁又即时收敛。
   - **拒绝备选**：仅改 UI 让 `running` 覆盖 `degraded`（会导致头像圆点、@候选、PA 查询与工作记录继续分裂）；在 `turn/start` 清除（连续故障时会反复闪绿）。
   - **风险**：若本轮中途恢复后后续步骤又超时失败，将在 `turn/end (failed)` 以更新的 `occurred_at` 重新写入 `degraded`；若恢复后被用户 `/stop`，因 `interrupted` 不降级健康态，助手保持 `healthy`（符合用户认知）。

2. **彻底删除 `cliDegradedAgents` 内存集合与 CLI 直发 `agent.health.report`，以 `GlobalInbox.agent_health_outbox` 作为节点唯一持久化健康 SSOT**
   - **理由**：消除 DSH 与外部 CLI 双轨分裂、消除断网静默丢帧与节点重启丢失状态、让 `local-node-service.ts` 天然读取统一健康摘要。
   - **关键约束**：`inbox.isCliPausedDegraded(agentId)` 从 SSOT 记录精确派生（`state === 'degraded' && (failure_category === 'cli_auth_required' || failure_category === 'cli_rate_limited')`），保证不误伤 DSH 的普通后台调度。
   - **防回归**：在 `tests/contract/test_runtime_dependency_contract.py` 新增静态契约断言，禁止 `apps/node/src/` 重新引入 `cliDegradedAgents` 或绕过 `GlobalAgent` 直接发送 `relay.request('agent.health.report', ...)`。

3. **在 `GlobalAgent.drainReceiptQueue` 补齐健康上报瞬时失败退避重试，并向 `LocalWorkHub` 增加 `{ kind: 'health', health }` 实时事件**
   - **理由**：修复当 `pendingRelays` 为空时健康上报失败不再重试的隐性死锁；让 Desktop 本机直连在连接建立后实时反映健康态切换（IM 回退通道亦在 `sidebar-agent-work-stream.ts` 消费 `agent.status_changed` 同步 `view.health`）。

4. **在首包返回前的 `degraded + running` 短暂窗口内，Web/Desktop 与 iOS 名片展示活跃「正在重试」进展，并阻止在「运行异常」下渲染 `latest_tool`**
   - **理由**：当 Agent 处于 `degraded` 且新一轮刚启动正在自动重试首调时，用户应看到「正在重试（已等待 X 秒）」而非被静态「运行异常」遮蔽；同时在 Web `identity-card-popover.tsx` 对 `latest_tool` 显式加 `activityDisplayStatus === "online"` 护栏（与 iOS 一致），作为纵深防御确保「运行异常」与「最近调用工具」永不同框。

## 接口与数据流

### 主流程时序（失败 → 新轮次重试 → 首包早恢复 → 双通道收敛）

```mermaid
sequenceDiagram
  participant RT as DSH / CLI Runtime
  participant GA as GlobalAgent / Node Host
  participant SSOT as GlobalInbox (SQLite SSOT)
  participant HUB as LocalWorkHub (local_direct)
  participant IM as IM Server (agent_health)
  participant UI as Web / Desktop / iOS

  RT->>GA: Turn N ends with timeout/auth/rate-limit
  GA->>SSOT: saveHealthReport(agentId, {state: 'degraded', ...})
  SSOT-->>HUB: onHealthChanged -> publishHealth({state: 'degraded', ...})
  HUB-->>UI: Desktop local_direct updates view.health = degraded
  GA->>IM: agent.health.report(degraded) [via outbox drain]
  IM-->>UI: agent.status_changed -> degraded

  RT->>GA: Turn N+1 starts & retries first LLM call (no output yet)
  Note over SSOT,UI: Health stays degraded (no green flicker)<br/>Identity Card / iOS Activity shows "正在重试"

  RT->>GA: Turn N+1 first assistant/message or tool/call
  GA->>SSOT: saveHealthReport(agentId, {state: 'healthy', occurred_at})
  SSOT-->>HUB: onHealthChanged -> publishHealth({state: 'healthy'})
  HUB-->>UI: Desktop local_direct clears degraded immediately
  GA->>IM: agent.health.report(healthy) [via outbox drain]
  IM-->>UI: agent.status_changed -> healthy ("工作中" + latest_tool)
```

### 关键内部接口变更

1. **`GlobalInbox`（`packages/personal-assistant/src/inbox.ts`）**：
   - `saveHealthReport(agentId: string, payload: Record<string, unknown>): boolean`：保留既有单调 `occurred_at` 条件写入，实际更新生效（`changes > 0`）时触发所有 `onHealthChanged` 监听器并返回 `true`。
   - `readAgentHealth(agentId: string): AgentHealthSummary | null`：从 `agent_health_outbox` 读取并投影标准 `AgentHealthSummary`（`state`, `failure_category`, `failed_model`, `last_failure_at`, `last_failure_turn_id`, `detail`）。
   - `isCliPausedDegraded(agentId: string): boolean`：派生自 `readAgentHealth(agentId)`，当且仅当 `state === 'degraded'` 且 `failure_category` 为 `'cli_auth_required' | 'cli_rate_limited'` 时返回 `true`。
   - `onHealthChanged(listener: (agentId: string, health: AgentHealthSummary) => void): () => void`：供 `relay-session.ts` 接入 `LocalWorkHub.publishHealth`。
   - `deleteAgent(agentId)`（既有 `agent_health_outbox` 删除逻辑）：确认清理持久化记录。
2. **`GlobalAgent`（`packages/personal-assistant/src/global-agent.ts`）**：
   - 在 `drainWork` 事件循环中，对 `!stopped` 且 `event.type === 'assistant/message' || event.type === 'tool/call' || event.type === 'tool/result'`（其中 `assistant/message` 排除无有效内容且带错误标记的异常事件，实际 DSH 仅成功模型输出发出 `assistant/message`），若 `inbox.readAgentHealth(binding.agentId)?.state === 'degraded'`，立即以 `event.time ?? this.clockNow()` 调用 `inbox.saveHealthReport(binding.agentId, { state: 'healthy', occurred_at })` 并触发 `this.scheduleReceipts()`。
   - 在 `drainReceiptQueue('im')` 中记录 `let healthRetryNeeded = false`，若 `agent.health.report` 遭遇非 rejected 瞬时错误则置 `healthRetryNeeded = true`，保证即使 `deferred.length === 0` 也按 `queue.backoff` 退避重试。
3. **`CliMainRuntime`（`packages/cli-runtime/src/runtime/cli-main-runtime.ts`）**：
   - 在首次模型输出标记点（`if (!slot.activeTurnHasModelOutput)`）发出 `this.options.onHealthSignal?.({ agentId: slot.agentId, sessionId: slot.sessionId, runtime, status: 'healthy' })`；节点侧 `reportCliHealthToIm` 在收到 `healthy` 时仅当 SSOT 非 `healthy`（或显式恢复/切引擎）时写入并调度外发，避免健康轮次无谓写盘和重复发包。
4. **节点宿主与本机直连（`apps/node/src/`）**：
   - `runtime-hosts.ts`：删除 `cliDegradedAgents`，将 `reportCliHealthToIm` 改为调用统一健康写入入口（写入 `inbox.saveHealthReport` + `globalProduct.scheduleReceipts()`）；不再允许 `apps/node` 直接调用 `relay.request('agent.health.report', ...)`。
   - `agent-configuration-service.ts`：`recoverRoot` 与主引擎切换清除异常态时走统一健康写入入口，使节点与 IM Server 同步收敛。
   - `local-node-service.ts`：`work.view()` 返回 `health: inbox.readAgentHealth(agentId) ?? { state: 'healthy' }`。
   - `local-work-hub.ts` & `desktop-work-stream.ts` & `sidebar-agent-work-stream.ts`：扩展 `LocalWorkEventPayload` 增加 `{ kind: 'health'; health: AgentHealthSummary }`，同时在 IM 回退流监听 `agent.status_changed` 同步 `view.health`。
5. **前端与 iOS 名片展示**：
   - `identity-card-popover.tsx`：`progress` 允许在 `activityDisplayStatus === "online" || activityDisplayStatus === "degraded"` 下展示 `retry`；`latest_tool` 增加 `activityDisplayStatus === "online"` 保护。
   - `AgentActivityView.swift`：`AgentActivityPresentation.headline(for:)` 在 `.degraded` 且 `page.main_execution == "running"` 且 `page.progress?.retry != nil` 时返回「正在重试」；详情区在 `.degraded` + `running` + `retry != nil` 时展示重试等待说明，`latest_tool` 保持仅在 `.online` 展示。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 更新 `identity-card-popover.tsx`（允许 `degraded` 下展示 `retry`、`latest_tool` 仅 `online` 展示）、`desktop-work-stream.ts` 与 `sidebar-agent-work-stream.ts`（支持 `local_direct` `health` 实时事件及 IM 回退流 `agent.status_changed` 同步 `view.health`）；由 Vitest 前端组件与流测试验证。 |
| `Desktop (macOS)` | `shared` | 共享 `src/IM/frontend` WebView 代码；Rust 宿主 `generated_desktop_local.rs` 的 `work_event` 已以 `z.json()` 透传 `event` 负载，自动承接 `{ kind: 'health' }`，由 `LocalWorkHub` + `local-node-service` + 前端 `local_direct` 测试覆盖。 |
| `Desktop (Windows)` | `shared` | 同 Desktop (macOS)，共享 `src/IM/frontend` WebView 与 `work_event` 透传契约，无平台特有差异。 |
| `iOS` | `native-sync` | 同步更新 `src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift` 在 `.degraded` + `running` + `retry` 下展示「正在重试」与等待详情（对齐 Web 身份名片），并在 `src/IM/ios/Tests/AgentStatusParityTests.swift` 补齐原生单测。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 统一 `GlobalInbox` 健康 SSOT、`GlobalAgent` DSH 早恢复与 outbox 重试、`CliMainRuntime` 首次模型输出早恢复、`runtime-hosts`/`local-node-service`/`local-work-hub`/`agent-configuration-service` 删除 `cliDegradedAgents` 并打通本机直连健康同步，三系统共享 TypeScript 代码并由 Node/PA/CLI 单测与 `test_runtime_dependency_contract.py` 门禁验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、契约与跨端状态体验审查 | 1. 节点健康是否真正收口到单一 SSOT 且无旁路写/读口？<br>2. DSH 与外部 CLI 早恢复、防闪绿、二次失败、`/stop`、断网重连及 outbox 重试是否全部闭环？<br>3. Web/Desktop 身份名片、侧栏本机直连/IM 回退流与 iOS 近况页状态语义是否自洽对齐？<br>4. 静态架构门禁与 delta-spec 是否准确防回归？ | `change-code-review` + `frontend-experience-review`（Stage 4 合并一次独立审查） | 核对最终 diff、`tests/contract/test_runtime_dependency_contract.py` 反向验证、PA/CLI/Node 时序状态机测试、Web Vitest 测试、iOS `xcodebuild test`（或 Swift parity 测试）实跑日志及 `docs-check` / `check_platform_parity` 输出。 |

**关键旅程录屏**: 不录：本次改动为后端健康态状态机收口、本机直连实时同步及既有身份名片/近况卡的状态与重试文案对齐，不新增页面布局或交互流程，以跨轮次自动化状态机测试、Web 组件测试、iOS 单测及静态防旁路门禁提供完整确定性证据。

## 契约层增量 (delta-spec)

- `docs/specs/gateway/global-agent.md`：
  - **MODIFIED** `### Requirement: 全局 Agent 上报运行健康态、入站处理失败原因并消费对端不可用与失败反馈`：明确当全局 Agent 处于 `degraded` 态后，后续主轮次一旦获得首个有效模型输出或工具调用即提前上报恢复 `healthy`（单纯 `turn/start` 不提前清除；若该轮后续再次失败则重新上报 `degraded`，恢复后被中断保持 `healthy`）；所有节点侧 Agent 健康态通过统一持久化 outbox 可靠上报并供本机直连与调度复用。
  - **MODIFIED** `### Requirement: 外部 CLI 主 Agent 具备完整宿主产品工具、宿主侧安全门禁、原生子代理禁令、差异化上下文缓冲、15 分钟休眠自愈与健康态联动`：明确外部 CLI 主 Agent 复用节点统一持久化健康 outbox（断网重连与重启不丢失），且在后续轮次获得首个有效模型输出时即收敛为 `healthy`。
- `docs/specs/im/gateway-relay.md`：no spec delta（IM Server 既有 `upsertAgentHealth` 的单调时间戳保护、`health_epoch` 及 `agent.status_changed` 推送已完全支持新轮次中途恢复 `healthy` 与后续再次降级）。
- `docs/specs/im/web-chat-ux.md`：
  - **MODIFIED** 统一身份名片与右侧工作记录状态约定：本机直连与 IM Server 呈现一致的 Agent 健康态并实时同步变化；身份名片在 `degraded` 且新一轮首调处于自动重试时展示「正在重试」与等待进展，且在「运行异常」下不展示运行中工具调用行。
- `docs/specs/im/ios-client.md`：
  - **MODIFIED** `### Requirement: iOS 原生客户端同步呈现 Agent 运行异常态、结构化失败提示与重试`：补充处于 `degraded` 且新一轮正在自动重试首调时，近况页展示「正在重试」与重试等待说明，与 Web/Desktop 身份名片保持一致。

## 风险与回退

- **风险 1**：外部 CLI 在极少数场景下可能先发出空文本/系统元事件再报错。
  - **缓解**：沿用 `CliMainRuntime` 既有 `recordTurnModelOutput` 语义（仅在收到真实模型文本/工具输出时触发 `activeTurnHasModelOutput = true`），不因进程启动或空心跳误判恢复。
- **风险 2**：`recoverRoot` 写入 `healthy` 时，若恰好与失败回执并发到达，可能受 `occurred_at` 顺序影响。
  - **缓解**：使用当前单调时钟 `new Date(clockNow()).toISOString()`，遵循既有的 `occurred_at >=` 单调更新语义。
- **回退方案**：本改动未修改数据库表结构（复用 `agent_health_outbox`）和线上协议破坏性字段，如遇异常可直接 revert 本 unit 提交，零数据迁移负担。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | 本次变更通过 PA / CLI / Node / Frontend / iOS / Contract 自动化测试套件与静态门禁闭环验证，无需常驻服务。 |

**Review 驱动方式**: 运行受影响包的窄测试与架构契约测试，核对跨轮次状态机时序断言、静态防旁路测试反例及 Web/iOS 状态一致性测试；不需起全栈服务。

**验收前置**: 无（iOS 原生单测在本机具备 Xcode 时通过 `./src/IM/ios/scripts/build.sh` 或 `xcodebuild test` 执行；若模拟器环境受限则记录具体环境状态）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-health-ssot` | 统一节点健康 SSOT、早恢复、双通道同步与全端对齐 | 无 | A | `packages/personal-assistant/src/`, `packages/cli-runtime/src/`, `apps/node/src/`, `src/IM/frontend/src/`, `src/IM/ios/`, `tests/contract/test_runtime_dependency_contract.py`, 对应测试文件 | `[reviewer]` 1. 上一轮失败后新轮次收到首个有效模型输出/工具调用即收敛 `healthy`，`turn/start` 无输出不闪绿，恢复后再次失败回 `degraded`、`/stop` 保持 `healthy`。<br>2. Desktop 本机直连与 IM Server 对 DSH/CLI 健康态完全同源实时同步；CLI 断网/重启不丢健康态且仅 auth/rate-limit 暂停周期后台唤醒。<br>3. Web/Desktop 身份名片与 iOS 近况页在 `degraded + running + retrying` 展示「正在重试」，且「运行异常」下绝不渲染 `latest_tool`。<br>`[worker]` 1. 节点侧删除 `cliDegradedAgents` 及绕过 outbox 的裸 `agent.health.report` 调用，由 `test_runtime_dependency_contract.py` 静态拦截并经反向挑战验证。<br>2. 补齐 DSH/CLI/Node/Frontend/iOS 完整时间线与边界单测并全部通过。<br>3. `scripts/docs-check` 与 `scripts/check_platform_parity.py` 及相关包 typecheck/测试全绿。 |
