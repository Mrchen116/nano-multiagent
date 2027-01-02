# feat-1278: 让 PA 感知主人有权获知的产品事件并按工作影响决定是否提醒 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `packages/product-contracts/src/`:
  - `im-gateway-inputs.ts` / `im-gateway-results.ts`: 新增主机侧产品事件线索拉取与确认方法（`pa.product_signals.read` / `pa.product_signals.ack`）及类型契约。
  - `task-graphs.ts`: 在 `ProactiveSyncObservationsResult` 中新增可选 `product_clues?: string`，使定时汇总（scheduled turns）同步附带待处理产品线索。
  - `crewden-tool.ts` / `capabilities.ts`: 导出始终生效的共享常量 `productEventCluesGuidance`（不以 `crewden` 是否在 `toolAllowlist` 为前提），供内置 DSH 与外部 CLI PA 共同复用。
- `apps/im-server/src/`:
  - `schema.sql`: 新增 `pa_product_signals` 持久化表（外键 `REFERENCES personal_agent_bindings(binding_id) ON DELETE CASCADE`），按 `(binding_id, object_key)` 合并同一对象状态。
  - `pa-product-signals.ts`（新模块）: 负责两类产品事件（`node.offline`、`team.join_requests`）的写入、按对象合并、状态收敛、任务影响评估、管理员权限过滤、过期/恢复自动消解及 `read` / `ack` 投影。
  - `gateway.ts`: 在 `publishNodeStatus` 统一入口处（2–3 行轻量挂载，保持 `gateway.ts` 远低于 800 行上限）将节点在线/离线/吊销变更同步到 `PaProductSignals`。
  - `team-administration.ts`: 在 `publishApplications` 与 `changeMember(..., 'suspend')` 处同步团队加入申请线索与即时管理员权限撤回。
  - `task-graphs.ts`: 在任务节点创建/更新后触发对已离线节点的轻量重评钩子，覆盖「节点先离线、后创建/改派高影响任务」场景。
  - `agent-deletion.ts`: 在永久删除 PA 时显式清理 `pa_product_signals`，保证重建 PA 零旧态继承。
  - `personal-agent.ts` / `evaluation.ts`: 接入 `pa.product_signals.read` / `pa.product_signals.ack`、`retryObservations()`（含到期/未通知紧急信号复查与截止窗口跨入重评）以及 `EvaluationChat` 评测桩支持。
- `packages/personal-assistant/src/`:
  - `store.ts`: 新增 `pa_product_signals` 本地持久化表及 PA 删除清理。
  - `product-signals.ts`（新模块）: 节点本地持久化线索状态、单调版本抗乱序/去重、宽限期调度、模型可见 `<product-event-clues>` 渲染（按已启用工具裁剪核实指引、带本地时区 `local_time` 与 `owner_target`）以及单次紧急唤醒门控。
  - `global-agent.ts` / `proactive-coordinator.ts` / `runtime-assembly.ts` / `index.ts`: 将产品线索接入（1）正常 Inbox 唤醒（独立于 `InboxStore.notification()` 缓存之外附加，避免 `inbox.restrict()` 重放旧线索）；（2）`<proactive-review-wake>` 与 `<proactive-nightly-wake>`（校验 `accepted && durable` 并服从外层静默/晨报交接规则）；（3）定时汇总 `syncObservations()`；（4）`armBackground` / `tickBackground` / `session.status === 'idle'` / `restoreRoot` / `tickLogicalClock()` 统一驱动宽限到期与紧急单次唤醒。
  - `assets/skills/nano-proactive-care/SKILL.md` & `assets/skills/nanoassistant-docs/references/skills-tools-memory.md`: 同步补充产品事件线索（`<product-event-clues>`）的实时核实、已恢复静默、晨报交接与零授权边界说明。
- `packages/dsh-integration/src/`:
  - `personal-security.ts`: 在常驻 PA 系统提示词中注入 `productEventCluesGuidance`（不依赖 `crewden` allowlist）。
  - `index.ts`: 在 `product.proactive.sync_observations` 注入 `<schedule-observation-sync>` 时透传可选 `product_clues`。
- `packages/cli-runtime/src/runtime/prompt-builder.ts`: 在 PA 系统边界段注入同一 `productEventCluesGuidance`（保证外部 CLI 与内置 DSH 语义一致）。
- `docs/specs/gateway/personal-agent.md` & `docs/specs/im/personal-agent.md`: 归档前同步长期契约。

### 既有约束

- **架构红线 (`AGENTS.md` / `SPEC.md`)**: `packages/personal-assistant` 不得 import DSH；节点与 IM 走既有 relay/RPC 契约；不得破坏 `tests/contract/test_runtime_dependency_contract.py`。
- **零授权边界 (`docs/specs/gateway/personal-agent.md`)**: 任何系统通知或事件线索均不构成主人原始授权（`ownerMessage`），不得用于自动批准 `team.approve` / `team.reject`、修改节点/助手配置或绕过独立披露审核。
- **用户停用保护 (`docs/specs/gateway/personal-agent.md`)**: 绝不唤醒或拉取已停用（`lifecycle.desired !== 'enabled'`）的 PA。
- **源码与测试体积上限**: 非存量生产源码文件 `<= 800` 行；新增测试文件 `< 400` 行。
- **时钟权威与离线评测对齐**: IM 侧统一使用服务端 `ctx.now?.() ?? Date.now()`（不接受客户端在生产 RPC 伪造时间戳）；Node/PA 侧统一使用 `clockNow()` / `useClock()`，并由 `runtime-assembly.ts` 的 `tickLogicalClock()` 默认推进。

### 可复用能力

- **IM 事件源头**:
  - `Gateway.publishNodeStatus()` (`apps/im-server/src/gateway.ts:294`): 已覆盖 `register`（上线）、`heartbeat`（状态变化）、`disconnect`（离线）与 `revokeNode`（`reason = 'authority_revoked'`），**直接复用**。
  - `publishApplications()` (`apps/im-server/src/team-administration.ts:12`): 已汇总全部入队申请提交、审批、拒绝与成员状态变更，**直接复用**。
- **PA 实时只读核实工具**:
  - `crewden(action="query", ...)`（feat-1274 / PR #1078）已提供 `team.members`、`team.overview`、`task.focus`、`task.nodes`，`node_management(action="list"|"get")` 已提供电脑实时状态与助手摘要，**直接复用，不新增重复工具**。
- **PA 唤醒与随行链路**:
  - `GlobalAgent.submitWake()`、`ProactiveCoordinator.tickAgent()`、`ProactiveCoordinator.syncObservations()`、`GlobalAgent.armBackground()` / `tickBackground()`、`session.status === 'idle'` 与 `restoreRoot()` 已具备幂等 `inputId` 和 `session.submit` 持久化回执，**直接复用**。
- **PA 观察唤醒帧**:
  - `pa.observations.available` 与 `recoverPersonalObservations()`、`retryObservations()` 已覆盖重连补拉，**复用同一帧类型**，但数据模型独立于追加型 `pa_source_events`。

### 相关历史

- `feat-1274-pa-operation-parity` (#1078): 为 PA 补齐 `crewden` 按需查询与带审批卡代办，确立「只读查询不需主人新指令，写操作必须核验直接主人指令与审批卡」。
- `feat-1277-prospective-reminder-problems` (#1082) & `feat-1248-event-extensions-reliability` (#1053): 确立事件与唤醒解耦、单调版本防重放与零风暴的工程范式。

## 架构总览

将「产品事件产生」「PA 线索合并与唤醒门控」「PA 实时核实与私聊汇报」三层彻底解耦：

```mermaid
flowchart LR
  subgraph IM["apps/im-server"]
    N["Gateway.publishNodeStatus\n(online / offline / revoked)"] --> S["PaProductSignals\n(SQLite: pa_product_signals)"]
    T["team-administration\n(publishApplications / suspend)"] --> S
    TG["task_graphs + agent_profiles\n(live impact & late-assign hook)"] --> S
    ID["users.is_company_admin\n+ membership_status"] -. live auth filter .-> S
  end

  S -- "pa.observations.available\n(at t0 when urgent; heartbeat only if due or unseen)" --> GA
  GA["GlobalAgent + ProductSignalStore\n(packages/personal-assistant)"] -- "pa.product_signals.read / ack\n(live verify before wake/inject)" --> S

  subgraph Delivery["Two Strictly Separated Delivery Paths"]
    P["Piggyback Path\n(Inbox wake / proactive_review /\nproactive_nightly / schedule sync)"]
    U["Selective Urgent Wake\n(1x per offline episode after grace_ms\nONLY if live impacted tasks > 0)"]
  end

  GA --> P
  GA --> U
  P --> RT["PA Root Session\n<product-event-clues>"]
  U --> RT
  RT -. "live read-only verify\n(crewden / node_management)" .-> IM
  RT -. "optional private DM / morning brief\n(zero auto-exec / zero auto-approve)" .-> DM["Owner PA Private DM"]
```

**Before**: IM 仅向浏览器 WebSocket 推送 `node.status_changed` / `team.join_requests_changed`；PA 对产品内部状态无主动线索，只能等主人询问后才查询。
**After**: IM 按 `(binding_id, object_key)` 持久化并合并产品事件线索；普通变化仅在 PA 下次正常运行、主动筹划或定时汇总时随行附带；仅当主人名下其他电脑持续离线超过宽限期且当前确实影响正在进行或临近时限的任务时，经实时复核后才触发至多 1 次紧急唤醒。

## 关键决策

1. **独立的按对象合并表 `pa_product_signals`（置于 `schema.sql`），不复用追加型 `pa_source_events`**
   - 理由：产品状态变化是可覆写、可自动恢复的对象状态（多次申请变动应合并为 1 条 `team:join_requests`；电脑恢复上线或申请被他管清零应直接标记 `resolved` 并消除未消费线索），追加型表会产生积压与过期回放。
   - 外键与清理：DDL 声明 `REFERENCES personal_agent_bindings(binding_id) ON DELETE CASCADE`，并在 `apps/im-server/src/agent-deletion.ts` 与 Node 侧 PA 永久删除路径显式清理对应行，确保重建 PA 不继承旧线索。
   - 拒绝备选：向 `pa_source_events` 追加多行 `kind='product.signal'`（易造成重复唤醒与已恢复残留）。

2. **`team.join_requests` 按待审申请人集合指纹精准合并，绝不逐条唤醒或泄露失权信息**
   - `object_key = 'team:join_requests'`，固定 `wake_policy = 'piggyback'`（不主动推送 `pa.observations.available`，不额外触发模型唤醒）。
   - **集合指纹去噪**：在 `payload_json` 记录当前待审申请人排序后的 ID 集合指纹（`pending_fingerprint`）与 `pending_count`。`publishApplications()` 在公开直加、邀请直加等未改变待审集合的场景下为纯 no-op（不递增 `signal_version`，不重开已确认线索）；仅当待审集合实际变化且 `pending_count > 0` 时（含 2 人中 1 人通过同时 1 名新申请人提交导致的集合变化）才更新行、累加 `coalesced_changes` 并递增 `signal_version`。
   - **他管处理自动收敛**：当 `pending_count === 0` 时，若该对象此前为 `open`，立即转为 `resolved` 并递增 `signal_version`；节点下次同步直接清除本地缓存，不再作为待办呈现。
   - **管理员失权即时撤回**：`changeMember(..., 'suspend')` 立即删除对应 `team:join_requests` 行；同时 `pa.product_signals.read` 每次均实时复核 `users.membership_status='active' AND is_company_admin=1`，失权时立即删行并返回 `revoked_object_keys: ['team:join_requests']`，节点立即销毁本地缓存且不返回任何申请计数或详情。

3. **`node.offline` 严格三态分流、排除范围与多周期状态机**
   - **排除范围**：以下节点永不触发 `node.offline` 线索：
     1. PA 自身所在节点（`node_id === binding.node_id`）；
     2. 已吊销节点（`nodes.revoked_at IS NOT NULL` 或 `disconnect` 原因 `authority_revoked` -> 若曾有 open 行则立即转为 `resolved` / 删除）；
     3. 仅状态为 `degraded` 的在线节点（仅 `status === 'offline'` 开启离线周期，`status === 'online'` 立即收敛为 `resolved`）。
   - **有效受影响任务定义**：仅扫描满足以下全部条件的任务节点：
     - 所属会话在主人当前允许范围（`pa.sourceAllowed(b, graph.conversation_id)`）；
     - 指派给运行在该离线节点上的有效助手（`agent_profiles.node_id = offline_node_id AND is_stale = 0`，且不在 `agent_deletions` 进行中/已清除，且 `agent_lifecycle.desired = 'enabled'`）；
     - 属于「正在进行或临近时限」：
       - `status === 'doing'`；或
       - `status === 'waiting'` 且 `wait.expires_at` 有效且 `<= now + urgentDeadlineHorizonMs`（默认 `24 * 60 * 60_000` ms）；或
       - `status === 'waiting'` 且 `wait.schedule_id != null` 且（无 `wait.next_check_at` 或 `wait.next_check_at <= now + urgentDeadlineHorizonMs`）。
     - 普通 `todo` 或远期 `waiting`（超出时限窗口）不计为高影响任务（`impacted_tasks = []`），确保「持续离线但无正在进行或临近时限任务」保持安静。
   - **三态行为与多周期状态机**：
     - 状态转移表：
       | 转移 | 条件 | `status` | `signal_version` | `episode_id` | 动作 |
       |---|---|---|---|---|---|
       | `none/resolved -> open` | 有效非 PA 节点转 `offline` | `open` | `+1` | 新 UUID，记录 `episode_started_at = now`、`eligible_at = now + graceMs`（默认 5m） | 若此刻已有高影响任务，设 `wake_policy='urgent'` 并立即向在线 PA 节点发一次 `pa.observations.available`（使节点拉取 `next_eligible_at` 定时）；否则设 `wake_policy='piggyback'`、不发唤醒 |
       | `open -> open`（后置影响） | 节点仍 `offline`，`task_graphs` 新建/更新指派高影响任务，或 `retryObservations` 时既有任务进入 24h 窗口 | `open` | `+1`（仅当 `wake_policy` 升为 `urgent` 或受影响任务集合变化） | 保持原 `episode_id` 与 `episode_started_at` | 若新升为 `urgent` 且尚未推过本版本，发一次 `pa.observations.available` |
       | `open -> resolved` | 节点恢复 `online` 或被吊销 | `resolved` | `+1` | 清空 `episode_started_at`/`eligible_at` | 若恢复早于 `eligible_at`（或早于 PA 实际提交唤醒）：0 次唤醒、0 条线索、0 条消息 |
       | `resolved -> open` | 同一节点日后再次 `offline` | `open` | `+1` | 新 UUID（`episode 2`） | 允许新离线周期独立走一次宽限与最多 1 次紧急唤醒 |
   - **防心跳风暴 (`retryObservations`)**：IM 在 `pa_product_signals` 维护 `notified_version`；`PersonalAgents.retryObservations(c)` 仅当存在 `lifecycle.desired === 'enabled'` 且 `wake_policy === 'urgent'` 且 `status === 'open'` 且（`signal_version > notified_version` 或 `eligible_at <= now AND acked_version < signal_version`）时才推送 `pa.observations.available`（并推进 `notified_version`），避免 5 分钟宽限期内每次心跳重复推送。

4. **节点侧随行附带（Piggyback）与紧急唤醒（Urgent Wake）的精确接线**
   - **防 `InboxStore.notification()` 缓存污染**：`GlobalAgent.submitWake()` 保持 `this.options.inbox.notification(...)` 只渲染纯聊天快照；在构建 `session.submit` 的 `content` 数组时，单独调用 `prepareProductClues(config, 'inbox')` 将 `<product-event-clues>` 作为**第二段独立文本**附加；仅在 `session.submit` 返回 `accepted && durable` 后才推进本地 `delivered_version` 并调用 `pa.product_signals.ack`。因此 `inbox.restrict()` 或通知重试绝不会重放已过期/已失权的旧线索。
   - **`ProactiveCoordinator` (`review` / `nightly`)**：在 `ProactiveCoordinatorOptions` 新增可选 `collectProductClues(agent, mode)` 与 `ackProductClues(agent, receipts)`。`submitWake` 在获得 `submitted.accepted && submitted.durable` 后再推进 watermark 并 ack 线索。
   - **定时汇总 (`syncObservations`)**：`ProactiveCoordinator.syncObservations()` 拉取待附带线索并随 `ProactiveSyncObservationsResult.product_clues` 返回给 `dsh-integration`，合并入 `<schedule-observation-sync>`，且在同步完成时记录 `delivered_version` / ack。
   - **紧急单次唤醒状态机 (`wakeProductSignals`)**：
     - 驱动点：`armBackground()` 纳入 `productSignals.nextEligibleAt(agentId)`；`tickBackground()`、`session.status === 'idle'`、`restoreRoot()`、`recoverInterruptedWake()` 及 `runtime-assembly.ts` 的 `tickLogicalClock()`（即使 `runBackground: false`）均检查到期紧急线索。
     - 唤醒前必做 IM 实时复核（`pa.product_signals.read`）：若节点已恢复、任务已完成、或 PA 已停用，直接跳过（0 次唤醒）。
     - 幂等提交：使用 `inputId = "product-signal:${config.agentId}:${signal.object_key}:${signal.episode_id}"`，提交前执行 `session.lookup`，使用 `mode: 'followup'`、`onlyIfIdle: true`、`channel: 'product-signal'`；PA 忙碌时 `onlyIfIdle: true` 返回 `accepted: false`，保留待发状态待 `session.status === 'idle'` 时自然重试；获得 `accepted && durable` 后记录 `woken_episode_id` + `delivered_version` 并调用 `pa.product_signals.ack`，确保同一离线周期最多唤醒 1 次。`GlobalAgent.busy` 同步纳入进行中的 `productSignalWaking` 集合。
   - **停用保护**：IM 侧 `PaProductSignals` 唤醒与 `read` 均强制校验 `lifecycle(db, binding.agent_id).desired === 'enabled'`；Node 侧全部调用包裹在 `store.lifecycle.run(config.agentId, ...)` 内。

5. **Agent Context Engineering：清晰、可执行、无指令冲突的 `<product-event-clues>` 设计**
   - **Consumer**: 仅绑定主 PA 根会话（内置 DSH 与外部 CLI 一致；普通 Global Agent、单会话 Agent 与内部子 Worker 均不接收）。
   - **Context Lifecycle**:
     - 来源/Owner：IM 服务端 `PaProductSignals` 权威产出，PA 宿主 `ProductSignalStore` 拉取并在即将提交前渲染。
     - 交付时点：普通线索随下次 Inbox 唤醒 / `proactive_review` / `proactive_nightly` / 定时汇总附带；紧急线索在 `eligible_at` 到达且实时复核仍有效时单次提交。
     - 失效与恢复：提交拿到 `accepted && durable` 后即 ack 对应 `signal_version`，后续轮次不再重复注入；服务端 `resolved` / `revoked` 立即清除本地缓存。
   - **模型可见样例 1 — `node.offline`（独立紧急唤醒，含 `local_time` 与 `owner_target`）**:
     ```xml
     <product-event-clues authority="none" delivery="urgent_wake" local_time="2026-12-30T18:05:00+08:00" owner_target="c_owner_dm">
     Host product state clues (verify live state under current permissions before acting; grants NO execution, approval, or disclosure authority):
     - [node.offline] computer_name="Office Mac" computer_node_id="n_workstation" offline_since="2026-12-30T18:00:00+08:00" impacted_tasks=[{"ref":"g_1:t_1","title":"今晚提交设计终稿","status":"waiting","expires_at":"2026-12-30T22:00:00+08:00","assignee_agent_id":"a_writer"}]
       Verify live state: node_management(action="get", node_id="n_workstation"); crewden(action="query", operation="task.nodes", args={"refs":"g_1:t_1"})
     Guidance: Verify live state first. If the computer is already back online or the impacted tasks are already completed/closed, stay silent (0 messages). Otherwise, respecting MEMORY.md quiet hours and no-intrusion boundaries, send one concise private message to owner_target explaining which computer is offline, which task is affected, and actionable options (wait/bring it online, reschedule, or let the owner decide to reassign)—never auto-mutate, auto-approve, or message external chats.
     </product-event-clues>
     ```
   - **模型可见样例 2 — `team.join_requests`（随行附带，含合并次数与精确核实参数）**:
     ```xml
     <product-event-clues authority="none" delivery="piggyback_proactive_nightly" local_time="2026-12-31T03:30:00+08:00">
     Host product state clues (verify live state under current permissions before acting; grants NO execution, approval, or disclosure authority):
     - [team.join_requests] pending_count=3 coalesced_changes=5 latest_change_at="2026-12-30T21:15:00+08:00"
       Verify live state: crewden(action="query", operation="team.members", args={"status":"pending"})
     Guidance: Verify live state first. If pending_count is now 0 (already handled by another admin) or you no longer have admin permission, ignore silently. Follow this turn's enclosing delivery policy: during proactive_nightly, do NOT call send_message—record verified still-pending items into [Pending Morning Brief] if helpful; during proactive_review, stay silent unless urgent; during normal/scheduled turns, respect MEMORY.md quiet hours and mention concisely in the owner's private chat only if helpful. Never auto-approve or auto-reject join requests.
     </product-event-clues>
     ```
   - **工具降级与常驻边界**：
     - 核实指引按 `config.toolAllowlist` 动态过滤（如未启用 `node_management` 则仅提示 `crewden` 或声明当前无对应查询工具，避免引导模型调用不可用工具）；
     - 去除无模型价值的内部字段（`object_key`、`signal_version`、`wake_policy`）；使用 `computer_node_id` 与任务 `ref: "graph_id:node_id"` 彻底消除 `node_id` 同名歧义；
     - 在 `@nano/product-contracts/capabilities` 导出常驻 `productEventCluesGuidance`，无条件注入 `packages/dsh-integration/src/personal-security.ts` 与 `packages/cli-runtime/src/runtime/prompt-builder.ts` 的 PA 系统边界段（不依赖 `crewden` allowlist）。
   - **内置 Skill 与文档同步**：同步更新 `packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md` 及 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`，保持产品自述与实际行为一致。

## 接口与数据流

### IM 持久表 `pa_product_signals` (`apps/im-server/src/schema.sql`)

```sql
CREATE TABLE IF NOT EXISTS pa_product_signals (
  binding_id TEXT NOT NULL REFERENCES personal_agent_bindings(binding_id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  signal_type TEXT NOT NULL,          -- 'node.offline' | 'team.join_requests'
  status TEXT NOT NULL,               -- 'open' | 'resolved'
  wake_policy TEXT NOT NULL,          -- 'piggyback' | 'urgent'
  signal_version INTEGER NOT NULL DEFAULT 1,
  notified_version INTEGER NOT NULL DEFAULT 0,
  acked_version INTEGER NOT NULL DEFAULT 0,
  episode_id TEXT,
  episode_started_at TEXT,
  eligible_at TEXT,
  coalesced_changes INTEGER NOT NULL DEFAULT 1,
  latest_event_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (binding_id, object_key)
);
```

### 主机侧 RPC 契约 (`packages/product-contracts`)

1. **`pa.product_signals.read`**（仅 PA 主机调用，不暴露为模型工具；时间统一取服务端 `ctx.now?.() ?? Date.now()`）:
   - 输入: `personal`（复用现有 `binding_id` / `agent_id` / `node_id` / `epoch` 权威鉴权，无客户端伪造时钟参数）。
   - 服务端逻辑：
     - 校验 `lifecycle(db, b.agent_id).desired === 'enabled'`（停用 PA 直接返回空集合且不推进状态）。
     - 遍历该 `binding_id` 的行并执行实时复核：
       - `team:join_requests`: 复核 `owner_user` 当前 `membership_status='active' AND is_company_admin=1`；失权时立即 `DELETE` 该行并加入 `revoked_object_keys`；否则复核 `pendingRequestCount()`，为 `0` 时转 `resolved` 并加入 `resolved_object_keys`；仅 `pending_count > 0` 且 `signal_version > acked_version` 时输出。
       - `node:<node_id>`: 若为 PA 自身节点、已吊销或已恢复 `online`，立即转 `resolved` 并加入 `resolved_object_keys`；若仍 `offline`，实时扫描受影响任务并更新 `wake_policy`；若 `impacted_tasks.length === 0` 则不作为待注入线索输出（保持静默）；若 `wake_policy === 'urgent'` 且 `now < eligible_at`，记录到 `next_eligible_at`（不提前交付线索）；若 `now >= eligible_at` 且 `signal_version > acked_version`，输出完整线索。
   - 返回:
     ```ts
     {
       signals: ProductSignalView[];
       resolved_object_keys: string[];
       revoked_object_keys: string[];
       next_eligible_at: string | null;
     }
     ```
2. **`pa.product_signals.ack`**（仅 PA 主机调用）:
   - 输入: `{ ...personal, receipts: Array<{ object_key: string; signal_version: number }> }`
   - 语义：事务内单调更新 `acked_version = MAX(acked_version, signal_version)`（抗乱序与重复确认）。

### 主流程时序图

```mermaid
sequenceDiagram
  participant WorkerNode as Owner Worker Node
  participant IM as IM Server (PaProductSignals)
  participant PANode as PA Node (GlobalAgent + ProductSignalStore)
  participant LLM as PA Root Session

  WorkerNode->>IM: disconnect (status = offline)
  IM->>IM: live check impacted tasks -> wake_policy = urgent, eligible_at = t0 + 5m, version++
  IM-->>PANode: pa.observations.available (notified_version = version)
  PANode->>IM: pa.product_signals.read (at t0)
  IM-->>PANode: signals=[], next_eligible_at = t0 + 5m
  Note over PANode: armBackground schedules timer for t0 + 5m
  alt Reconnects before t0 + 5m
    WorkerNode->>IM: register (status = online)
    IM->>IM: mark node:<id> status = resolved, version++
    PANode->>IM: pa.product_signals.read (at t0 + 5m)
    IM-->>PANode: signals=[], resolved_object_keys=[node:<id>] (0 wake, 0 msg)
  else Still offline at t0 + 5m & impacted tasks still open
    PANode->>IM: pa.product_signals.read (at t0 + 5m, live re-check)
    IM-->>PANode: signals=[node.offline (urgent, impacted_tasks=[g_1:t_1])]
    PANode->>LLM: session.submit(inputId=product-signal:..., onlyIfIdle=true, <product-event-clues>)
    PANode->>IM: pa.product_signals.ack(object_key, signal_version)
    LLM->>IM: node_management(get) + crewden(query: task.nodes)
    LLM->>IM: send_message(owner_target: explains impacted task & options)
  end
```

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 不新增前端页面或 HTTP 接口；PA 在主人私聊发送的产品提醒复用既有聊天消息与任务卡渲染，经前端契约检查与既有测试确保无回归 |
| Desktop (macOS) | platform-exempt | 共用 Web UI 与 Node 侧能力，不新增原生桌面桥接或接口；经共享契约检查确保无回归 |
| Desktop (Windows) | platform-exempt | 共用 Web UI 与 Node 侧能力，不新增原生桌面桥接或接口；经共享契约检查确保无回归 |
| iOS | platform-exempt | 不新增原生界面或 iOS HTTP 路由；PA 主人私聊提醒复用既有消息列表与渲染，经 `check:client-contracts` 与 `check_platform_parity.py` 验证无回归 |
| Node (macOS / Windows / Linux) | shared | IM Server 与 Node/PA 共享核心实现（`PaProductSignals`、`ProductSignalStore`、DSH 与外部 CLI 提示词及 `nano-proactive-care` Skill），在三端跨平台逻辑一致，经 TypeScript 构建、契约校验与隔离全链路测试验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A（设计审查） | 方案是否完整覆盖 Issue #1072 全部场景、三层解耦、抗乱序/去重/重连、停用保护、Context 清晰度与五端矩阵？ | `change-design-reviewer` + `agent-context-review`（设计模式，Gate 2） | 审阅 `spec.md`、`design.md`、真实 IM/PA/DSH/CLI 接线与 `scripts/docs_check.py` 校验 |
| B（代码、Context 与产品旅程独立审查） | （1）代码实现、权限撤回、状态机、合并/去重/乱序/重连及 delta-spec 是否正确？（2）真实模型消费 `<product-event-clues>`、系统指导与 `nano-proactive-care` 后，能否正确调用实时核实工具、在已恢复/他管已处理/无任务时静默、在高影响离线时向主人私聊解释任务与选项且零越权副作用？（3）跨进程产品旅程（Worker Node + IM Server + PA Node + 主人私聊）是否闭环？ | `change-code-review` + `agent-context-review`（实施模式）+ `product-journey-review`（Gate 4，同组共享隔离运行栈与轨迹/请求原件） | 在 worktree 审阅完整 diff，运行 IM/PA/DSH/CLI 自动化与契约测试，并在隔离栈（`./scripts/e2e-up.sh` 或隔离 IM+Node+DSH 进程）中以代表性真实模型验证上述旅程并亲读实际出站请求正文、工具调用与主人私聊消息；若当前环境缺少真实 LLM API 凭证无法执行真实模型验收，按 `agent-context-review` 规则如实返回 `Blocked (Inconclusive)` 并由用户决定补配或显式 `User-Waived`，严禁以受控桩冒充真实模型通过 |

**关键旅程录屏**: 不录。依据：本次变更无 Web/Desktop/iOS 视觉或页面交互改动，所有用户可观察结果均表现为既有 PA 私聊中的文字提醒与静默控制，通过隔离实测消息记录、唤醒计数与出站模型请求原件验证。

## 契约层增量 (delta-spec)

- `docs/specs/gateway/personal-agent.md` (**ADDED** Requirement `PA 感知主人有权获知的产品内部事件并按工作影响决定静默、随行或唤醒`):
  - **Scenario: 电脑短暂离线恢复与持续离线无高影响任务保持安静**：PA 自身节点、已吊销节点与仅 `degraded` 节点不触发离线提醒；其他电脑离线在宽限期内恢复，或持续离线但无主人可见的正在进行/临近时限任务时，不触发额外唤醒，主人不收到打扰消息。
  - **Scenario: 电脑持续离线影响正在进行或临近交付任务时触发有界单次唤醒**：超过宽限期且经实时复核仍离线、仍存在受影响未完成任务时，同一离线周期最多触发一次 PA 唤醒（忙碌时待空闲交付），PA 结合 `MEMORY.md` 免打扰偏好先实时核实再在主人专属私聊说明影响与可选措施；若已恢复或任务已完成则静默。
  - **Scenario: 团队加入申请按对象合并随行交付并遵循实时状态与管理员权限**：多次申请变更合并为单条对象线索，仅在下次常规运行、主动筹划（遵循夜间静默与晨报交接）或定时汇总时附带，不逐条额外唤醒；他管已处理完时自动收敛静默；失去管理员资格时立即清除并不再向模型暴露受限内容。
  - **Scenario: 抗重复、抗乱序、重连收敛与零授权边界**：单调版本保证重复/乱序/重连收敛至最新状态且不重复提醒；产品事件线索绝不授予审批、配置修改或对外披露权限，已停用 PA 不被唤醒。
  - **Non-regression**: 既有 Requirement「PA 观察聊天即时可读并按十分钟合并通知」与「系统维护 PA 默认服务指导与 Skill 协作」不受影响。
- `docs/specs/im/personal-agent.md` (**ADDED** Requirement `IM 按实时权限与工作影响向 PA 投影产品内部事件线索`):
  - **Scenario: 节点状态与任务变化驱动按对象合并投影**：IM 持久化按 `(binding_id, object_key)` 合并 `node.offline` 与 `team.join_requests` 线索，支持任务后置指派/进入时限窗口时的影响重评、管理员失权即时删除及永久删除 PA 时一并清理，读取与确认均校验 PA 启用态与当前权限。

## 风险与回退

- **风险 1（离线判定噪音）**: 电脑短时休眠或网络抖动可能频繁断线。**缓解**: 默认 5 分钟宽限期 + 唤醒前向 IM 实时二次核验 + 无高影响活跃任务静默 + 同一离线周期最多唤醒 1 次 + 心跳仅针对未通知/已到期紧急信号触发。
- **风险 2（管理员失权信息泄露）**: 主人降权/停用前本地可能已缓存 `team:join_requests`。**缓解**: IM 停用时即刻删行 + `pa.product_signals.read` 每次实查 `is_company_admin=1 AND membership_status='active'` 并返回 `revoked_object_keys` + 节点注入前必同步并清除本地缓存 + `crewden` 查询与操作自带实时鉴权。
- **风险 3（离线评测与双引擎漂移）**: 离线评测使用逻辑时钟，外部 CLI 使用独立提示词构造器。**缓解**: IM 走 `ctx.now`、Node/PA 走 `clockNow()` 且纳入 `tickLogicalClock()`；提示词常量由 `@nano/product-contracts/capabilities` 单点维护并同时接入 DSH 与 CLI。
- **回退方案**: 全部逻辑收敛在新表与新模块，直接 revert 本 PR 即可安全回退，不影响既有聊天观察与 `crewden` 能力。

## 一次性部署迁移

无。IM 侧 `pa_product_signals`（`schema.sql`）与 Node 侧 `pa_product_signals`（`store.ts`）均在启动时幂等建表，对既有数据零破坏。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node 栈（用于 Gate 4 `product-journey-review` 与真实模型 `agent-context-review`） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh`（或独立隔离端口启动 `apps/im-server` + `apps/node`） | 检查隔离 IM `/healthz` 与节点注册在线状态 |

**Review 驱动方式**:
1. 自动化与契约门禁：`pnpm build && pnpm typecheck && pnpm run check:client-contracts`，运行新增及受影响的 IM/PA/DSH/CLI Vitest 套件（含受控时钟逻辑推进、三态离线对照、团队申请合并/他管处理/失权、重复/乱序/重连、零越权副作用断言及出站请求快照检查），并运行 5 项 Python 治理与契约脚本。
2. 真实模型与产品旅程验收：在隔离栈（`./scripts/e2e-up.sh`）配置代表性真实 LLM 模型后执行三态电脑离线与团队申请闭环旅程，亲自核对实际出站请求日志（`llm_logs` / DSH trajectory）、工具调用序列、唤醒次数与主人私聊消息；结束后执行 `./scripts/e2e-down.sh` 回收全部临时资源。若当前机器未配置真实 LLM API 凭证，审查者须如实标注 `Blocked (Inconclusive)` 并列明已验证范围与唯一环境缺口，不得降级冒充通过。

**验收前置**: 真实模型 `agent-context-review` / `product-journey-review` 需要本机配置可用 LLM API 凭证（检查 `python3 scripts/dev_host.py check` 与对应 provider API key）；自动化单测/集成测试无外部依赖。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1 | — | A | `packages/product-contracts/src/{im-gateway-inputs,im-gateway-results,task-graphs,crewden-tool,capabilities}.ts`, `apps/im-server/src/{schema.sql,pa-product-signals,gateway,team-administration,task-graphs,agent-deletion,personal-agent,evaluation}.ts`, `packages/personal-assistant/src/{store,product-signals,global-agent,proactive-coordinator,runtime-assembly,index}.ts`, `packages/personal-assistant/assets/skills/{nano-proactive-care/SKILL.md,nanoassistant-docs/references/skills-tools-memory.md}`, `packages/dsh-integration/src/{personal-security,index}.ts`, `packages/cli-runtime/src/runtime/prompt-builder.ts`, `docs/specs/{gateway,im}/personal-agent.md`, 对应测试文件 | `[reviewer]` 全部 `spec.md` Scenario 均有直接证据覆盖（电脑短暂离线恢复静默、持续离线无高影响任务静默、持续离线影响正在进行/临近交付任务单次唤醒并解释措施；团队申请多次合并随行附带、他管已处理静默、失权零受限内容；重复/乱序/重连收敛、已停用 PA 不唤醒与零未授权副作用）；亲自核查实际出站请求中的 `<product-event-clues>`、双引擎系统提示及 `nano-proactive-care` 消费行为（按 `agent-context-review` 与 `product-journey-review` 证据门槛执行）。 `[worker]` `pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、全部新增及受影响 Vitest 套件与 Python 契约测试全绿，新测试文件 `< 400` 行、非存量生产源码 `<= 800` 行，5 项治理检查全通过。 |
