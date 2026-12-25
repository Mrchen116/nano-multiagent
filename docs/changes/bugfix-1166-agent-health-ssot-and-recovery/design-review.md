# bugfix-1166: 统一 Agent 运行健康态单一事实源与新轮次早恢复 — Design Review

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `a8165618-2246-4296-903e-289aa7994535`)
- **Review Target**: `docs/changes/bugfix-1166-agent-health-ssot-and-recovery/`（`incident.md`、`design.md`、`M1-health-ssot/.gitkeep`）at commit `5a5894c2ba1a997968552142ff88aae0b8e322c4`
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整核对现状断言、生产接线、设计决定、用户约束、五端对齐矩阵、审查安排/录屏、delta-spec 与 milestone。
- **started_at**: `2026-12-25T16:50:34+09:00`
- **completed_at**: `2026-12-25T16:57:00+09:00`
- **duration**: `6m 26s`

### Verdict

**Issues Found** — **3 CRITICAL**, **5 WARNING**, **2 Recommendations**

---

### Coverage 与证据

#### 1. 现状与生产接线核对

已逐一核对目标 worktree（`5a5894c2ba1a997968552142ff88aae0b8e322c4`）中的实际源码与装配入口：

- `packages/personal-assistant/src/inbox.ts`：确认为 `InboxStore`（而非 `design.md` 所称 `GlobalInbox`）；`agent_health_outbox`（L118）与 `saveHealthReport` / `pendingHealthReports` / `confirmHealthReport`（L606–L627）存在，删除清理在 `purgeAgent`（L335、L352，而非 `deleteAgent`）；`onJournalAppended` 监听模式位于 L380。
- `packages/personal-assistant/src/global-agent.ts`：主轮次投影入口为 `projectRootPage`（L2272，而非 `drainWork`），且对**全部 `mode === 'global'` 的 Agent（含 DSH 与外部 CLI）**执行；`drainReceiptQueue('im')`（L532–L598）确实存在 `agent.health.report` 瞬时失败且 `deferred.length === 0` 时未安排退避重试的问题；`scheduleReceipts()` 为 public（L510）。
- `packages/cli-runtime/src/runtime/cli-main-runtime.ts`：`confirmTurnModelOutput`（L1910–L1935）负责维护 `slot.activeTurnHasModelOutput` 并调用 `ledger.recordTurnModelOutput`；`handleTurnFailure`（L1831–L1895）通过 `confirmCliAuth` 零 Token 探针裁决 `cli_auth_required` / `cli_rate_limited` 后触发 `onHealthSignal` 并设置 `slot.state = 'degraded_paused'`，同时仍写入 `turn/end (error)` 到 `HostEventLedger`。
- `apps/node/src/main.ts`、`runtime-hosts.ts`、`local-node-service.ts`、`local-work-hub.ts`、`relay-session.ts`、`runtime-product-bridge.ts`、`agent-configuration-service.ts`、`agent-lifecycle-host.ts`、`runtime-recovery.ts`：确认 `cliDegradedAgents` 分布在 `runtime-hosts.ts`（L132/143/516）、`local-node-service.ts`（L54/188）、`runtime-product-bridge.ts`（L58/108/385/463）、`agent-configuration-service.ts`（L98/127/560–561）、`agent-lifecycle-host.ts`（L73/172）、`main.ts`（L231/366）；`createRuntimeHosts` / `createHostSchedule` / `createNodeClock` 当前均未注入 `inbox: InboxStore`；`relay-session.ts:197-202` 重连恢复回调未显式触发 `globalProduct.scheduleReceipts()`。
- `apps/im-server/src/agent-health.ts`、`gateway-agent-messages.ts`、`gateway-user-events.ts`、`work.ts`：确认 `upsertAgentHealth` 已有基于 `occurred_at`（ISO 字符串）的单调防倒退、`health_epoch` 推进与 `agent.status_changed` 推送；`work.ts` 的 `view`（L601）与 `activity`（L622）已投影 `health`。
- `packages/product-contracts/src/desktop-local-wire.ts:272` 与 `apps/desktop/src/generated_desktop_local.rs:978`：确认 `work_event.event` 为 `z.json()` 透传，Rust 宿主无需破坏性协议变更；`packages/product-contracts/src/index.ts:4` 已 re-export `agent-health.ts`（`packages/personal-assistant` 可直接复用 `AgentHealthSummary` 而不触碰 `test_runtime_dependency_contract.py` 白名单）。
- `src/IM/frontend/src/desktop/desktop-work-stream.ts`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-stream.ts`、`sidebar-agent-work-view.tsx`、`identity-card-popover.tsx` 与 `src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift`、`AgentWorkProgress.swift`、`src/IM/ios/Tests/AgentStatusParityTests.swift`：已核对真实渲染条件与事件订阅。发现 `identity-card-popover.tsx` 放宽 `progress` 时的 `quiet` 泄漏、`sidebar-agent-work-view.tsx` 在 `degraded + running` 下的绿点/文案/横幅矛盾，以及 `sidebar-agent-work-stream.ts:898` 实际已监听 `agent.status_changed` 刷新。

#### 2. 架构判断与职责复用

- **核心方向成立**：将节点健康态收口到既有 SQLite `agent_health_outbox`（复用 `InboxStore` 与 `GlobalAgent.drainReceiptQueue`），彻底删除进程内 `cliDegradedAgents` `Set` 与 CLI 裸发 `relay.request('agent.health.report')`，并通过 `onHealthChanged -> LocalWorkHub` 与 `inbox.readAgentHealth` 统一服务 Desktop 本机直连，在分层边界（符合 `AGENTS.md` 红线，不触碰 DSH 内部、不引入新 HTTP 服务）和已有能力复用上是正确架构方向。
- **未闭合的关键架构缝隙**：
  1. **写入主权未收口（DSH vs 外部 CLI 双写冲突）**：把 `isCliPausedDegraded` 派生自 `agent_health_outbox` 后，`GlobalAgent.projectRootPage` 与 `CliMainRuntime.onHealthSignal` 会同时对外部 CLI Global Agent 写入 `agent_health_outbox`，且前者使用纯正则 `classifyAgentFailure` 绕过了后者的零 Token `confirmCliAuth` 探针（见 `R1-C1`）。必须由单一模块裁决外部 CLI 的健康写入，或明确分工使 `projectRootPage` 尊重 `CliMainRuntime` 的探针裁决而不二次升格。
  2. **早恢复事件投影与持久化守卫未闭合**：`occurred_at` 写成数值而非 ISO 字符串会直接被 SQLite 单调比较静默丢弃；`projectRootPage` 对开放轮次按 `replayFrom` 全量重放旧事件且未收口同批次 `assistant/message -> turn/end (failed)` 的中间态广播（见 `R1-C2`）。
  3. **重连补发与接线缺口**：需明确把 `inbox` 注入 `apps/node` 各调度/宿主模块，并在 `relay-session.ts` 重连恢复显式调用 `globalProduct.scheduleReceipts()`（见 `R1-W3`），同时避免每次正常完成轮次无差别触发 `onHealthChanged` 与重复 `agent.health.report`（见 `R1-W5`）。

#### 3. 需求覆盖、用户约束、原型边界、审查安排与五端矩阵

- **用户约束**：符合用户 Q1 回答（无强偏好，只要看到工具在调用就不要长时间还显示运行异常）；`incident.md` 的核心场景已映射到技术决策，但 `R1-C1`/`R1-C2` 与 `R1-W2` 尚未在方案细节闭合。
- **原型边界（`frontend-experience-review` 设计模式）**：本次界面改动属于既有身份名片、工作栏与 iOS 近况卡内的局部状态文案/可见条件修复，不新增页面、布局或交互控件，符合 `prototype-and-runbook.md` 免生成 `prototype.html` 的边界（不因无原型阻断）。但仍存在需要修复的呈现逻辑缺陷（见 `R1-W2`）。
- **审查安排与录屏**：`design.md` 漏选 `product-journey-review`，且 `Runbook for Reviewer` 将跨组件状态收敛与已选中的 `frontend-experience-review` 全部降级为无常驻服务的纯单测/静态检查，触发 `CRITICAL` 阻断（见 `R1-C3`）；可见状态修复旅程写“不录”与 `docs/development/journey-recording.md` 不相称，记 `WARNING`（见 `R1-W1`）。
- **五端对齐矩阵**：5 行平台名称与处置方式（`Web: native-sync`, `Desktop (macOS): shared`, `Desktop (Windows): shared`, `iOS: native-sync`, `Node (macOS / Windows / Linux): native-sync`）格式合规，`python3 scripts/docs_check.py` 已实跑通过（260 maintained Markdown sources, 77 required routes）。
- **Delta-spec 与 Milestone**：`docs/specs/im/gateway-relay.md` 判定 `no spec delta` 核实成立（`upsertAgentHealth` 与 `agent.status_changed` 已有单调时间戳与 `health_epoch` 支持）；但 `docs/specs/im/web-chat-ux.md` 的 delta 锚点标题在 canonical spec 中不存在，且 `global-agent.md` / `ios-client.md` 的 MODIFIED 条款与保留 Scenario 需收紧锚定（见 `R1-W4`）。`M1-health-ssot` 范围完整、无并行冲突，但在 `R1-C3` 补齐真实产品旅程验收后须同步更新 `[reviewer]` 退出标准。
- **一次性部署迁移**：本次复用现有 `agent_health_outbox` 表，无破坏性 schema 或配置迁移，“无”判定成立。

---

### 历史问题闭环

无（Round 1 首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] 外部 CLI Global Agent 存在 `CliMainRuntime` 与 `GlobalAgent.projectRootPage` 双写冲突，且绕过零 Token 认证探针误停后台调度

- **位置**：`design.md` §架构总览、§关键决策 #2、§接口与数据流 #1/#2/#3/#4；对应源码 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:1831-1895`、`packages/personal-assistant/src/global-agent.ts:2272-2388`、`packages/product-contracts/src/agent-health.ts:129-158`。
- **证据**：
  1. `GlobalAgent.projectRootPage`（`global-agent.ts:2272, 2345-2373`）对**所有 `mode === 'global'` 的 Agent**（含外部 CLI 主引擎）处理 `turn/end` 并写入 `agent_health_outbox`，其故障分类调用的是纯正则函数 `classifyAgentFailure({ code, message, model, mainRuntime })`（`agent-health.ts:144`），在外部 CLI 下将任意命中 401/403 正则的错误文本直接归类为 `cli_auth_required`。
  2. 而 `CliMainRuntime.handleTurnFailure`（`cli-main-runtime.ts:1834-1848`）对疑似 `cli_auth_required` 会执行零 Token 认证探针 `confirmCliAuth(runtime)`；若探针确认本机 CLI 仍处于 `authenticated`（例如只是工具调用或远端接口返回 401），则 `healthCategory` 为 `undefined`，不进入 `degraded_paused` 也不触发 `onHealthSignal`——但第 1852 行仍会向 `HostEventLedger` 追加 `turn/end (error)`。
  3. 改造前 `cliDegradedAgents` 仅由 `onHealthSignal` 维护，因此不会被误暂停；改造后 `inbox.isCliPausedDegraded(agentId)` 直接读取 `agent_health_outbox` 的 `failure_category in ('cli_auth_required', 'cli_rate_limited')`，导致 `projectRootPage` 的无探针正则归类直接覆盖 SSOT 并误停 `hostScheduler` / `cliDreamingRunner` / `heartbeat` / `proactive`，违反 `docs/specs/gateway/global-agent.md:675` 契约。
  4. 当探针确实确认 `cli_auth_required` / `cli_rate_limited` 或新轮次早恢复时，`CliMainRuntime.onHealthSignal` 与 `GlobalAgent.projectRootPage` 还会对同一个外部 CLI Global Agent **并发双写 `agent_health_outbox`**，产生时间戳竞态、元数据覆盖与重复 `onHealthChanged` / `agent.health.report`。
- **未修后果**：外部 CLI Global Agent 遭遇普通下游 401/403 失败时会被误判为本机 CLI 未登录并永久暂停定时提醒/Dreaming/Heartbeat/Proactive；真实故障与恢复时存在双写竞态与重复广播。
- **修订方向**：明确单点健康写入主权——例如在 `projectRootPage` 中对外部 CLI 主引擎不按纯正则二次升格为 `cli_auth_required` / `cli_rate_limited`（仅认 `modelRuns` / `turn/end` 中已由 `CliMainRuntime` 经探针确认写入的 `code === 'cli_auth_required' | 'cli_rate_limited'`，或由单一写入路径承接外部 CLI 的健康写入，避免 `onHealthSignal` 与 `projectRootPage` 对同一 Global Agent 重复落库）。

#### `R1-C2` [CRITICAL] `GlobalAgent` 早恢复设计的 `occurred_at` 类型与 SQLite 单调守卫不兼容，且未处理开放轮次 `workSuffix` 重放与同批次闪绿

- **位置**：`design.md` §接口与数据流 #2；对应源码 `packages/personal-assistant/src/inbox.ts:606-613`、`packages/personal-assistant/src/global-agent.ts:2272-2388`、`packages/personal-assistant/src/work-projection.ts:127-146`。
- **证据**：
  1. `design.md` 规定：“立即以 `event.time ?? this.clockNow()` 调用 `inbox.saveHealthReport(binding.agentId, { state: 'healthy', occurred_at })`”。实际 `event.time` 与 `this.clockNow()` 均为毫秒时间戳 **number**，而现有 `turn/end`（`global-agent.ts:2353`）写入的是 ISO 字符串 `new Date(event.time ?? this.clockNow()).toISOString()`。`inbox.ts:611` 使用 SQLite `WHERE coalesce(json_extract(excluded.payload,'$.occurred_at')>=json_extract(agent_health_outbox.payload,'$.occurred_at'),1)`；SQLite 中任意 `INTEGER` 严格小于任意 `TEXT`，写入数值型 `occurred_at` 会使该 `WHERE` 条件恒为假，导致 DSH 早恢复被静默丢弃（且 IM Server `gateway-agent-messages.ts:24` 也校验 `typeof p.occurred_at === 'string'`）。
  2. `global-agent.ts` 实际投影入口是 `projectRootPage`（非 `drainWork`），它在开放轮次中通过 `workSuffix` 从 `prior.replayFrom`（当前轮次 `turn/start`）重放该轮全部事件。若按设计直接在 `for (const event of events)` 循环里见到 `assistant/message | tool/call | tool/result` 即调用 `saveHealthReport('healthy')` 并即时触发 `inbox.onHealthChanged -> LocalWorkHub.publishHealth`：
     - 未限定只处理新增区间（`event.seq > (prior?.throughSeq ?? -1)`）会反复重评旧事件；
     - 当 catch-up / 重连投影单批次同时包含“中途 `assistant/message` + 同一轮次随后的 `turn/end (failed)`”时，会在本机直连上先广播 `healthy` 再广播 `degraded`，制造虚假恢复闪烁。
- **未修后果**：DSH 早恢复在真实 SQLite 中完全不生效；合并批次投影时本机直连视图出现 `degraded -> healthy -> degraded` 闪绿。
- **修订方向**：明确 `occurred_at` 统一格式化为 ISO-8601 字符串 `new Date(event.time ?? this.clockNow()).toISOString()`；并在 `projectRootPage` 中仅针对本次新推进事件（`event.seq > (prior?.throughSeq ?? -1)`）且在收口当前页/当前轮次最终健康结论后再写入 `saveHealthReport`（同一轮次在当前批次已以 `turn/end (failed)` 终结时不先发中间态 `healthy`）。

#### `R1-C3` [CRITICAL] 审查安排漏选 `product-journey-review`，且将跨组件状态旅程与前端体验验证降级为无真实服务的纯单测/静态检查

- **位置**：`design.md` §本次审查安排、§Runbook for Reviewer、§Milestones（`M1-health-ssot` `[reviewer]` 退出标准）。
- **证据**：
  1. 本单核心交付是一条跨组件实时用户旅程（`Node DSH/CLI 运行态 → SQLite SSOT → IM Server + Desktop 本机直连 LocalWorkHub → Web/Desktop 身份名片与右侧工作栏同屏实时收敛`），且已选中 `frontend-experience-review` 覆盖可见 UI 修改（`identity-card-popover.tsx`、`sidebar-agent-work-stream.ts` / `sidebar-agent-work-view.tsx`、`AgentActivityView.swift`）。
  2. 但 `## 本次审查安排` 未纳入 `product-journey-review`，且 `## Runbook for Reviewer` 填写“无常驻服务 / 不需起全栈服务”，仅以单测、Vitest 与静态契约日志作为全部证据方法。
  3. 这同时违反：
     - `change-design-reviewer` 强制阻断红线：涉及跨组件用户旅程却漏选 `product-journey-review` 或将证据方法降级为纯静态读码、单测、受控桩或内部 RPC 驱动的，必须作为 `CRITICAL` 打回修订；
     - `frontend-experience-review` 与 `docs/development/frontend-experience.md` 实测底线：Web/Desktop 界面状态改动需在真实入口观察实际画面与状态转换，DOM/CSS/单测仅作补充，缺真实运行入口与画面观察将在 Stage 4 必然 `Blocked (Inconclusive)`。
- **未修后果**：Stage 4 审查无法验证跨进程实时链路（Node → IM / `local_direct` → 真实浏览器/桌面 UI）的真实收敛与视觉一致性，并因缺少可启动现场与实际画面直接阻塞交付。
- **修订方向**：在 `## 本次审查安排` 补入 `product-journey-review`（与 `frontend-experience-review` 共享同一次隔离运行现场与观察证据），在 `## Runbook for Reviewer` 补齐按 `docs/development/worktree-runtime.md` 使用 `./scripts/e2e-up.sh` / `./scripts/e2e-down.sh`（或隔离 Node+IM+Frontend 栈）的启停命令、健康检查与 Web/Desktop 真实入口驱动步骤，并同步写入 `M1-health-ssot` 的 `[reviewer]` 退出标准（iOS 沿用 `frontend-experience.md`：简单条件与文案绑定由编译与 `AgentStatusParityTests` 验证即可，无需强制双端模拟器）。

---

#### `R1-W1` [WARNING] `关键旅程录屏` 声称“不录”与本次可见状态修复旅程不相称

- **位置**：`design.md` §本次审查安排 `**关键旅程录屏**`；对照 `docs/development/journey-recording.md`。
- **证据**：`docs/development/journey-recording.md` 明确将“聊天中可见的 Agent 行为（失败反馈与重试）”（样例 `feat-926`）归为需要关键旅程录屏，将“截图拍不出的状态闪烁/小范围界面与文案修正”归为需要短前后对照。本次修复的核心验收是用户在真实界面观察到「故障降级 → 首调重试提示 / 无闪绿 → 首个有效输出即时收敛正常、名片与工作栏一致」，属于典型可见动态旅程，写成“不录”与项目录屏规则不符。
- **未修后果**：交付缺少可复查的动态状态转换录屏证据，无法直观核对“不闪绿且实时收敛”的视觉体验。
- **修订方向**：改为在隔离验收现场录制一条短关键旅程（或前后对照）片段，覆盖「故障异常态 → 新轮次启动/重试 → 首包早恢复后名片与右侧工作栏实时收敛为正常」，并按 `docs/development/journey-recording.md` 保存到 `~/.cache/nano-evidence/journeys/bugfix-1166-agent-health-ssot-and-recovery/`。

#### `R1-W2` [WARNING] 前端展示细则遗漏 `identity-card-popover.tsx` 的 `quiet` 泄漏与 `sidebar-agent-work-view.tsx` 在 `degraded + running` 下的视觉冲突

- **位置**：`design.md` §现状分析、§接口与数据流 #4/#5；对应源码 `src/IM/frontend/src/features/chat/components/identity-card-popover.tsx:435-516`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx:1714-1798`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-stream.ts:894-905`。
- **证据**：
  1. `identity-card-popover.tsx:435-440` 中 `const waiting = retry || progress?.quiet`。若仅按 `design.md` 把 `progress` 放宽为 `activityDisplayStatus === "online" || activityDisplayStatus === "degraded"`，则在 `degraded + running + !retry + quiet` 时会在「运行异常」下方误显 `N 分钟未收到新进展`；应显式限制 `degraded` 态仅展示 `retry`（`waiting = retry || (activityDisplayStatus === "online" && progress?.quiet)`）。
  2. `sidebar-agent-work-view.tsx` 存在三处与本单目标直接冲突的展示逻辑未被设计覆盖：
     - L1732：`saw-status-dot${isWorking && !isOffline ? " is-working" : isOffline || isDegraded ? " is-warn" : ""}` 在 `isDegraded && isWorking` 时仍点亮绿色 `is-working` 脉冲点，与 L1719「运行异常」及 L1790 橙黄异常横幅冲突；
     - L1719：`statusText` 在 `isDegraded && view?.progress?.phase === "retrying"` 时只显示「运行异常」而非「正在重试」，与身份名片和 iOS 不一致；
     - L1790：`(isOffline || isDegraded)` 未排除 `isDisabled || isStopping`，停用中/已停用且曾异常时仍会挂出「运行异常」横幅。
  3. 现状断言偏差：`sidebar-agent-work-stream.ts:894-905` 在 IM 模式下**已经**订阅 `agent.status_changed` 并调用 `scheduleRefresh()`，并非“不消费 `agent.status_changed`”。若要进一步消除 280ms 防抖或立即应用 `event.payload.health`，应在设计中准确表述现状与增量。
- **未修后果**：身份名片与右侧工作栏在 `degraded + running` 窗口内仍出现绿点配警告横幅、文案口径不一致或 `quiet` 泄漏。
- **修订方向**：在 `design.md` §接口与数据流 #5 补齐 `identity-card-popover.tsx` 的 `quiet` 隔离条件与 `sidebar-agent-work-view.tsx` 的圆点/重试文案/横幅优先级修正，并修正 `sidebar-agent-work-stream.ts` 现状描述。

#### `R1-W3` [WARNING] 节点重连未无条件触发 `agent_health_outbox` 外发，且 `InboxStore` 注入链路与多处源码符号命名未闭合

- **位置**：`design.md` §现状分析、§架构总览、§接口与数据流 #1/#4；对应源码 `apps/node/src/main.ts:142-235,366`、`apps/node/src/runtime-hosts.ts:75-155`、`apps/node/src/relay-session.ts:197-205`、`apps/node/src/runtime-product-bridge.ts:34-115,349-470`、`apps/node/src/agent-configuration-service.ts:65-135,555-565`、`apps/node/src/agent-lifecycle-host.ts:73,172`、`packages/personal-assistant/src/global-agent.ts:532-598,1110-1120`。
- **证据**：
  1. **重连补发缺口**：`drainReceiptQueue('im')`（`global-agent.ts:539`）在 `relay.ready === false` 时跳过 `pendingHealthReports()` 且因 `deferred.length === 0` 不设重试定时器。重连 `ready` 后，`relay-session.ts:197-202` 的 `recoverAfterReady('relay-registration', ...)` 未调用 `globalProduct.scheduleReceipts()`，仅间接依赖各分区的 `recoverForAgent(agentId)`——而 `recoverForAgent` 在 `!store.lifecycle.allowed(agentId)` 或 `recoveryHolds.has(agentId)` 时早退，且 `ordinary` 分区在 `lazyOrdinaryDsh` 休眠时不启动。若断网期间写入了健康记录且重连时触发上述条件，记录会滞留在 `agent_health_outbox`。
  2. **生产接线未写全 `inbox` 注入与所有 `cliDegradedAgents` 迁移点**：`createRuntimeHosts`、`createHostSchedule`、`createNodeClock`、`createAgentConfigurationService` 目前均不接收 `inbox: InboxStore`；彻底移除 `cliDegradedAgents` 需明确将 `inbox`（或健康读写端口）注入以上模块，并逐一覆盖 `main.ts:366`（proactive）、`runtime-product-bridge.ts:58/108/385/463`（`hostScheduler`/`cliDreamingRunner`/`heartbeat`/`startDreamingWatch`）、`agent-configuration-service.ts:127/560-561`（`recoverAssistant` 与 `operations.apply`）及 `agent-lifecycle-host.ts:172`（删除时复用 `inbox.purgeAgent`）。
  3. **多处源码符号命名与实际不符**：`GlobalInbox` 实为 `InboxStore`；`deleteAgent(agentId)` 实为 `purgeAgent(agentId, sessionIds)`；`GlobalAgent.drainWork` 实为 `projectRootPage`；`local-node-service.ts` `work.view()` 实为 `work.snapshot(...)`；`agent-configuration-service.ts` `recoverRoot` 实为 `recoverAssistant` + `operations.apply`。
- **未修后果**：断网重连在休眠分区或受限生命周期边界下可能漏发已落盘的 `agent_health_outbox` 记录；实施时在 `apps/node` 装配边界易漏改消费点或误造符号。
- **修订方向**：在 `relay-session.ts` 重连恢复回调中显式调用 `globalProduct.scheduleReceipts()`；在 §接口与数据流 #4 明确 `inbox` 注入路径与全部 `cliDegradedAgents` 替换落点，并校准上述类/方法名。

#### `R1-W4` [WARNING] Delta-spec 存在错误锚点（`web-chat-ux.md`）且未明确保留的既有 Scenario 边界

- **位置**：`design.md` §契约层增量 (delta-spec)；对照 `docs/specs/im/web-chat-ux.md:973,1153,1295,1335`、`docs/specs/gateway/global-agent.md:609,630`、`docs/specs/im/ios-client.md:589,732`。
- **证据**：
  1. `design.md` 在 `docs/specs/im/web-chat-ux.md` 下写的“**MODIFIED** 统一身份名片与右侧工作记录状态约定”在 canonical spec 中**不存在对应 Requirement 标题**。实际受影响的 canonical Requirement 为：
     - `### Requirement: Web 聊天可从头像、顶栏、群成员与任务负责人查看统一轻量身份名片`（L973）
     - `### Requirement: 聊天界面用头像状态点与轻量系统消息呈现助手故障`（L1153）
     - `### Requirement: 按需解释主执行等待`（L1295）
     - `### Requirement: 聊天右侧并行工作台支持打开只读实时 Agent Work 标签页并与 Artifact 多标签共存`（L1335）
  2. `docs/specs/im/ios-client.md` 中除 L589 的故障 Requirement 外，L732 `### Requirement: 原生私聊、名片和工作记录同步反映等待` 也直接涉及名片展示重试等待语义，需核对是否同步增量或注明不冲突。
  3. `docs/specs/gateway/global-agent.md:609` 的 `MODIFIED` 仅给了段落摘要，未写明保留既有 Scenario（如备用模型成功切换不上报异常、幂等重试回传 `completed` 回执、协作 Agent `send_message` 对端状态提示与异步失败通知）以及 `turn/end (completed)` 仍作为兜底恢复。
- **未修后果**：实施归档写回 canonical spec 时无法对齐准确标题，且有漏改或误覆盖既有 Scenario 的风险。
- **修订方向**：把 delta-spec 全部锚定到 canonical spec 中精确存在的 `### Requirement:` 标题，并在 MODIFIED 项下明确保留仍适用的既有 Scenario 与本次增补的新 Scenario。

#### `R1-W5` [WARNING] `InboxStore.saveHealthReport` 触发 `onHealthChanged` 与重发 `agent.health.report` 的幂等去重条件未明确

- **位置**：`design.md` §接口与数据流 #1/#2；对应源码 `packages/personal-assistant/src/inbox.ts:606-627`、`packages/personal-assistant/src/global-agent.ts:2355-2356`。
- **证据**：
  - 当前 `global-agent.ts:2356` 在**每一个**正常 `turn/end (completed)` 都无条件调用 `inbox.saveHealthReport(binding.agentId, { state: 'healthy', occurred_at })`。
  - 由于 `occurred_at` 随每轮递增，若 `saveHealthReport` 仅按 SQLite `changes > 0` 就触发 `onHealthChanged` 并将 `confirmed` 重置为 `0`，那么原本就处于已确认 `healthy` 态的 Agent 在每轮正常结束时都会触发冗余写盘、`LocalWorkHub.publishHealth` 广播与 `agent.health.report` RPC。
  - 同时需要区分“首次冷启动 `null -> healthy`（可顺带自愈升级前 IM 遗留的旧 CLI `degraded` 态）”与“已确认 `healthy -> healthy`（无需重复广播与发包）”。
- **未修后果**：每个正常轮次结束都产生多余的 SQLite 事务、本机直连推送和 IM RPC 流量。
- **修订方向**：在设计中明确：`saveHealthReport` 仅当投影后的健康摘要发生实质变化（例如 `state` 变更或 `degraded` 故障元数据变化）时触发 `onHealthChanged`；对于已处于已确认 `healthy` 的记录再次写入 `healthy`，跳过无意义的 `confirmed=0` 重置与外发（保留冷启动 `null -> healthy` 一次落库外发以兼容升级前状态）。

---

### Recommendations

#### `R1-R1` 评估将 DSH `assistant/attempt` 的 `first_output_ms` 纳入早恢复判据

- **说明**：`packages/dsh-integration/src/work-page.ts:16-22` 与 `packages/personal-assistant/src/work-retry-summary.ts:41` 已通过 `hasModelOutput` 在 `assistant/attempt` 上产出 `first_output_ms`（排除空心跳与仅工具名）。当前方案使用 `assistant/message | tool/call | tool/result` 已能覆盖所有工具调用及单步完成场景；若希望长纯文本输出（单步流式几十秒且无工具调用）也在首 token 即收敛，可在后续评估纳入 `assistant/attempt`（`typeof data.first_output_ms === 'number'`），注意同时检查 `global-agent.ts:2299-2304` 的 retry-only fast-path。

#### `R1-R2` 在 `CliMainRuntime.recoverAgent` 中顺带复位 `slot.state === 'degraded_paused'`

- **说明**：核查 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:530-561` 发现，当 CLI Agent 进入 `degraded_paused` 后，若管理者触发重启/恢复（`recoverAssistant -> recoverAgent`），SSOT 健康态虽被清为 `healthy`，但内存中的 `slot.state` 仍保留 `'degraded_paused'`，直到下一次新轮次完成才会切回 `idle_warm`/`hibernated`，期间第 2051 行的 `!degraded_paused` 条件会继续抑制后台 Worker 回报入队。建议在 `recoverAgent`（或恢复清健康态时）同步将 `degraded_paused` 复位为 `hibernated`/`idle_warm`。


### Author Resolutions (Round 1)

| Issue ID | 处置 | 证据与修改位置 |
|---|---|---|
| `R1-C1` | `accepted` | 确立外部 CLI 单一写入主权：Global Agent 终态降级由 `GlobalAgent.projectRootPage` 唯一落盘且不传 `mainRuntime` 给 `classifyAgentFailure`，仅信任 `CliMainRuntime.handleTurnFailure` 经零 Token 探针写入 `error.code` 的 `cli_auth_required`/`cli_rate_limited`；SingleThread CLI 由 `onHealthSignal` 唯一写入；Global CLI 仅在首次模型输出且 SSOT 为 `degraded` 时早恢复。详见 `design.md` §架构总览、§关键决策 #2、§接口与数据流 #2/#4。 |
| `R1-C2` | `accepted` | 明确所有 `occurred_at` 统一格式化为 ISO-8601 字符串 `new Date(...).toISOString()`；`projectRootPage` 仅评估 `event.seq > prevThroughSeq` 新增事件，并在单页循环收口后一次性写入最终健康结论（同一页早恢复后又 `turn/end (failed)` 直接落盘 `degraded`，杜绝中间态闪绿）。详见 `design.md` §关键决策 #1、§接口与数据流 #1/#2。 |
| `R1-C3` | `accepted` | 在 `design.md` §本次审查安排补入 `product-journey-review`（与 `change-code-review` / `frontend-experience-review` 共享同一隔离运行现场），在 §Runbook for Reviewer 补齐 `./scripts/e2e-up.sh` / `./scripts/e2e-down.sh` 启停与真实浏览器驱动步骤，并同步写入 `M1-health-ssot` `[reviewer]`/`[worker]` 退出标准。 |
| `R1-W1` | `accepted` | 在 `design.md` §本次审查安排改为交付 1 条桌面 Web 关键旅程短录屏（`~/.cache/nano-evidence/journeys/bugfix-1166-agent-health-ssot-and-recovery/`），覆盖降级 → 首调重试 → 早恢复实时收敛。 |
| `R1-W2` | `accepted` | 在 `design.md` §现状分析、§关键决策 #4、§接口与数据流 #5 补齐：`identity-card-popover.tsx` 在 `degraded` 下隔离 `progress.quiet`；`sidebar-agent-work-view.tsx` 修正 `isDegraded` 排除停用/停用中、`degraded + retrying` 文案与 `saw-status-dot` 警告优先；准确反映 `sidebar-agent-work-stream.ts:898` 既有 `agent.status_changed` 监听并补充原地合并 `health`。 |
| `R1-W3` | `accepted` | 在 `design.md` §现状分析、§关键决策 #3、§接口与数据流 #4 补齐 `relay-session.ts` 重连恢复回调显式调用 `scheduleReceipts()`、列出 `InboxStore` 向 `createRuntimeHosts`/`createHostSchedule`/`createNodeClock`/`createAgentConfigurationService`/`createLocalNodeService` 的全量注入与全部 6 处 `cliDegradedAgents` 替换点，并全部校准为实际源码符号（`InboxStore`、`purgeAgent`、`projectRootPage`、`work.snapshot`、`recoverAssistant`、`operations.apply`）。 |
| `R1-W4` | `accepted` | 在 `design.md` §契约层增量 (delta-spec) 将所有条目精确锚定到 canonical spec 真实 `### Requirement:` 标题（`global-agent.md` L609/L630、`web-chat-ux.md` L973/L1153/L1295/L1335、`ios-client.md` L589/L732），并明确保留既有 Scenario 与 `turn/end (completed)` 兜底。 |
| `R1-W5` | `accepted` | 在 `design.md` §关键决策 #3、§接口与数据流 #1 明确 `InboxStore.saveHealthReport` 幂等去重语义：已确认 `healthy -> healthy` 短路无操作；冷启动 `null -> healthy` 落盘外发一次自愈；仅实质状态或故障元数据变化时触发 `onHealthChanged`。 |
| `R1-R1` | `accepted` | 采纳：在 `projectRootPage`（含 L2299–L2305 retry/stream-only fast-path）纳入 `assistant/attempt` 的 `data.first_output_ms` 作为 DSH 早恢复信号。 |
| `R1-R2` | `accepted` | 采纳：在 `CliMainRuntime.recoverAgent` 同步复位内存中的 `slot.state === 'degraded_paused'` 为 `'hibernated'`。 |

---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `a8165618-2246-4296-903e-289aa7994535`)
- **Review Target**: `docs/changes/bugfix-1166-agent-health-ssot-and-recovery/`（`incident.md`、`design.md`、`M1-health-ssot/.gitkeep`）at commit `28a7b44421085054dd3abf50ec0bf6a826834522`
- **review_mode**: `delta`
- **mode_reason**: 本轮围绕 Round 1 提出的 3 CRITICAL、5 WARNING 与 2 Recommendations 对 `design.md` 进行了有界修订（外部 CLI 写入主权拆分、早恢复单页收口与 ISO 时间戳、去重语义、节点重连补发与接线、前端/iOS 展示细则、审查安排/录屏/Runbook、delta-spec 精确锚点与 milestone 退出标准），未改变 `incident.md` 原始需求与整体分层架构，采用 `delta` 模式重点核实全部变更、波及范围与历史问题闭环，未受影响项引用 Round 1 证据。
- **started_at**: `2026-12-25T17:21:16+09:00`
- **completed_at**: `2026-12-25T17:24:00+09:00`
- **duration**: `2m 44s`

### Verdict

**Approved** — **0 CRITICAL**, **0 WARNING**, **0 Recommendations**

---

### Coverage 与证据

#### 1. 本轮变更与波及范围核实

- **外部 CLI 单一写入主权与探针保留**：已复核 `packages/cli-runtime/src/runtime/cli-main-runtime.ts`（L771–L776、L1831–L1895）、`packages/cli-runtime/src/ledger/event-ledger.ts`（L571–L586 `workRootPage` 返回 `modelRuns`）、`packages/personal-assistant/src/global-agent.ts`（L2348–L2373）与 `packages/product-contracts/src/agent-health.ts`（L129–L158）。`CliMainRuntime.handleTurnFailure` 经零 Token 探针裁决后将 `healthCategory ?? state` 写入 `modelRuns.attempts[0].error.code`，`workRootPage` 完整回传 `modelRuns`；`projectRootPage` 对 `!dsh` 调用 `classifyAgentFailure({ code, message, model })`（不传 `mainRuntime`）可精确保留探针确认的 `cli_auth_required` / `cli_rate_limited`，并将未探针确认的下游 401 降归 `auth_failed`，绝不误触发 `isCliPausedDegraded`。Global Agent 降级与 SingleThread CLI 写入职责无重叠。
- **DSH / CLI 早恢复、ISO 时间戳与去重闭环**：`occurred_at` 统一为 ISO-8601 字符串，满足 `inbox.ts:611` SQLite `TEXT` 单调守卫与 `apps/im-server/src/agent-health.ts` 校验；`projectRootPage` 限定 `event.seq > prevThroughSeq` 并按单页最终结论 `pendingHealthReport` 一次性落盘，覆盖 L2299–L2305 fast-path 的 `first_output_ms`；`InboxStore.saveHealthReport` 的 `{ changed, queued }` 幂等短路兼顾已确认 `healthy` 零噪音与冷启动 `null -> healthy` 自愈。
- **节点接线与重连补发**：`InboxStore` 注入路径、`apps/node/src/` 全部 6 处 `cliDegradedAgents` 替换落点及 `relay-session.ts` 重连回调显式触发 `scheduleReceipts()` 已闭合，所有核心源码符号已校准。
- **前端展示一致性**：`identity-card-popover.tsx` 隔离 `degraded` 下 `progress.quiet` 并限定 `latest_tool` 仅 `online`；`sidebar-agent-work-view.tsx` 修正 `isDegraded` 优先级（排除停用/停用中/离线）、`degraded + retrying` 文案及 `saw-status-dot` 警告优先；`sidebar-agent-work-stream.ts` 准确承接现有 `agent.status_changed` 订阅并增加原地合并 `health` 与 `local_direct` `{ kind: 'health' }`。
- **审查安排、录屏与 Runbook**：已补齐 `product-journey-review` 与 `change-code-review` / `frontend-experience-review` 共享隔离运行栈，核实 `scripts/e2e-up.sh`（支持 `--profile daily`）与 `scripts/e2e-down.sh` 存在可执行，关键旅程录屏计划（1 条桌面 Web 短录屏至 `~/.cache/nano-evidence/journeys/bugfix-1166-agent-health-ssot-and-recovery/`）与可见状态变化相称，`M1-health-ssot` 退出标准已同步更新。
- **Delta-spec 与文档完整性**：所有 `MODIFIED` 条目均已逐字核对精确匹配 canonical spec 的 `### Requirement:` 标题（`global-agent.md` L609/L630、`web-chat-ux.md` L973/L1153/L1295/L1335、`ios-client.md` L589/L732），并保留既有 Scenario 与兜底语义；`python3 scripts/docs_check.py` 实跑通过（261 maintained Markdown sources, 77 required routes）。

#### 2. 未受影响项（`retained_from: Round 1`）

- `incident.md` 原始需求与澄清约束：`retained_from: Round 1`（文件未变更）。
- `docs/specs/im/gateway-relay.md` `no spec delta` 判定：`retained_from: Round 1`（IM Server `upsertAgentHealth` 与 `agent.status_changed` 语义未变）。
- 五端对齐矩阵结构与 `Desktop` `work_event` `z.json()` 透传边界：`retained_from: Round 1`（矩阵 5 行处置方式不变，`docs_check.py` 复验通过）。
- 原型免生成判定与一次性部署迁移“无”判定：`retained_from: Round 1`（界面改动范围仍限定既有卡片/工作栏状态与文案，无 schema/配置迁移）。

---

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | 核对 `design.md` §架构总览、§关键决策 #2、§接口与数据流 #2/#4 及源码 `cli-main-runtime.ts:1831-1895`、`event-ledger.ts:571-586`、`agent-health.ts:129-158`：Global Agent 终态写入收口至 `projectRootPage` 且 `!dsh` 不传 `mainRuntime`，仅信任探针确认写入 `error.code` 的 `cli_auth_required`/`cli_rate_limited`；SingleThread 由 `onHealthSignal` 独占；Global CLI 仅早恢复且去重，无双写竞态。 | `closed` |
| `R1-C2` | `accepted` | 核对 `design.md` §关键决策 #1、§接口与数据流 #1/#2：所有 `occurred_at` 统一 ISO-8601 字符串并在 `InboxStore.saveHealthReport` 规范化；`projectRootPage` 仅评估 `event.seq > prevThroughSeq` 并以单页 `pendingHealthReport` 收口提交，同批次早恢复后失败直接写 `degraded` 不闪绿。 | `closed` |
| `R1-C3` | `accepted` | 核对 `design.md` §本次审查安排、§Runbook for Reviewer、§Milestones 及 `scripts/e2e-up.sh`/`scripts/e2e-down.sh`：已纳入 `product-journey-review` 与 `frontend-experience-review` 共享隔离实栈，明确启停、健康检查、真实浏览器驱动、禁止提前清栈与 `[reviewer]`/`[worker]` 退出标准。 | `closed` |
| `R1-W1` | `accepted` | 核对 `design.md` §本次审查安排 `**关键旅程录屏**`：改为交付 1 条桌面 Web（`1280x800`）短关键旅程录屏至 `~/.cache/nano-evidence/journeys/bugfix-1166-agent-health-ssot-and-recovery/`，与 `docs/development/journey-recording.md` 相称。 | `closed` |
| `R1-W2` | `accepted` | 核对 `design.md` §现状分析、§关键决策 #4、§接口与数据流 #5：`identity-card-popover.tsx` 隔离 `degraded` 下 `progress.quiet` 并限定 `latest_tool` 仅 `online`；`sidebar-agent-work-view.tsx` 修正 `isDegraded` 优先级、重试文案与 `saw-status-dot`；`sidebar-agent-work-stream.ts` 现状描述与增量已校准。 | `closed` |
| `R1-W3` | `accepted` | 核对 `design.md` §现状分析、§关键决策 #3、§接口与数据流 #4：`relay-session.ts` 重连恢复回调显式触发 `scheduleReceipts()`；明确 `InboxStore` 注入全部 5 个宿主工厂与全部 6 处 `cliDegradedAgents` 替换点；`InboxStore`/`purgeAgent`/`projectRootPage`/`work.snapshot`/`recoverAssistant`/`operations.apply` 符号名均已校准。 | `closed` |
| `R1-W4` | `accepted` | 逐条对照 canonical specs 核实 `design.md` §契约层增量：`global-agent.md`（L609/L630）、`web-chat-ux.md`（L973/L1153/L1295/L1335）、`ios-client.md`（L589/L732）锚点标题完全精确且明确保留既有 Scenario。 | `closed` |
| `R1-W5` | `accepted` | 核对 `design.md` §关键决策 #3、§接口与数据流 #1：`InboxStore.saveHealthReport` 明确 `{ changed, queued }` 语义，已确认 `healthy -> healthy` 短路，冷启动 `null -> healthy` 落盘外发一次，仅实质摘要变化触发 `onHealthChanged`。 | `closed` |
| `R1-R1` | `accepted` | 核对 `design.md` §关键决策 #1、§接口与数据流 #2：DSH `assistant/attempt` `first_output_ms` 已纳入早恢复（含 L2299–L2305 fast-path），与 `work-page.ts:16-22` 一致。 | `closed` |
| `R1-R2` | `accepted` | 核对 `design.md` §关键决策 #2、§接口与数据流 #3：`CliMainRuntime.recoverAgent` 同步复位 `slot.state === 'degraded_paused'` 为 `'hibernated'`。 | `closed` |

---

### Issues

无。

### Recommendations

无。
