# feat-1278: 让 PA 感知主人有权获知的产品事件并按工作影响决定是否提醒 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `packages/product-contracts/src/`:
  - `im-gateway-inputs.ts` / `im-gateway-results.ts`: 新增主机侧产品事件线索拉取与确认方法（`pa.product_signals.read` / `pa.product_signals.ack`）及类型契约。
  - `crewden-tool.ts`: 在共享 `crewdenGuidance` 中补充 `<product-event-clues>` 的只读核实与零授权边界指引（内置 DSH 与外部 CLI PA 共同复用，避免重复维护）。
- `apps/im-server/src/`:
  - `db.ts`: 新增 `pa_product_signals` 持久化表，按 `(binding_id, object_key)` 合并同一对象状态。
  - `pa-product-signals.ts`（新模块）: 负责两类产品事件的写入、合并、状态收敛、任务影响评估、管理员权限过滤、过期/恢复自动消解及 `read` / `ack` 投影。
  - `gateway.ts` / `gateway-registration.ts`: 在 `publishNodeStatus` 统一入口处同步节点离线/上线事件到 `PaProductSignals`。
  - `team-administration.ts` / `identity.ts`: 在 `publishApplications` 与管理员权限变更（降权/停用）处同步团队加入申请线索与即时权限撤回。
  - `personal-agent.ts` / `evaluation.ts`: 接入 `pa.product_signals.read` / `pa.product_signals.ack` 路由、唤醒联动（仅紧急/达期信号触发 `pa.observations.available`）以及 `EvaluationChat` 评测桩支持。
- `packages/personal-assistant/src/`:
  - `product-signals.ts`（新模块）: 节点本地持久化线索缓存（`pa_product_signals_local`）、按对象单调版本抗乱序/去重、宽限期计算、随行附带（piggyback）消费与单次紧急唤醒门控。
  - `global-agent.ts` / `proactive-coordinator.ts` / `runtime-assembly.ts`: 将产品线索接入（1）正常 Inbox 唤醒与主动筹划唤醒（`<proactive-review-wake>` / `<proactive-nightly-wake>`）的随行附带；（2）`armBackground` / `tickBackground` 的逻辑时钟驱动宽限期到期检查与紧急单次唤醒（唤醒前强制向 IM 实时复核）。
  - `assets/skills/nano-proactive-care/SKILL.md`: 补充产品事件线索（`<product-event-clues>`）的实时核实、已恢复静默与零越权约束。
- `docs/specs/gateway/personal-agent.md` & `docs/specs/im/personal-agent.md`: 归档前同步长期契约。

### 既有约束

- **架构红线 (`AGENTS.md` / `SPEC.md`)**: `packages/personal-assistant` 不得 import DSH；节点与 IM 走既有 relay/RPC 契约；不得破坏 `runtime_dependency_contract`。
- **零授权边界 (`docs/specs/gateway/personal-agent.md`)**: 任何系统通知或事件线索均不构成主人原始授权（`ownerMessage`），不得用于自动批准 `team.approve` / `team.reject`、修改节点/助手配置或绕过独立披露审核。
- **源码体积上限 (`scripts/check_source_size.py`)**: 非存量生产源码文件不得超过 800 行；新增测试文件须 `< 400` 行。
- **离线评测与逻辑时钟对齐 (`runtime-assembly.ts`)**: 所有宽限期与唤醒判断必须走注入的 `clockNow()` / `useClock()`，支持 `tickLogicalClock()` 确定性推进，不硬编码 `Date.now()`。

### 可复用能力

- **IM 事件源头**:
  - `Gateway.publishNodeStatus()` (`apps/im-server/src/gateway.ts:294`): 已汇总 `register`（上线）、`heartbeat`（状态变化）、`disconnect`（离线）全部节点状态入口，**直接复用**。
  - `publishApplications()` (`apps/im-server/src/team-administration.ts:12`): 已汇总所有入队申请提交、审批、拒绝与成员状态变更，**直接复用**；并在 `identity.ts` 管理员降权/停用时同步撤权。
- **PA 实时只读核实工具**:
  - `crewden(action="query", ...)`（feat-1274 / PR #1078）已提供 `team.members`、`team.overview`、`task.focus`、`task.nodes`，`node_management(action="list"|"get")` 已提供电脑实时状态与助手摘要，**直接复用，不新增重复工具**。
- **PA 唤醒与随行链路**:
  - `GlobalAgent.submitWake()`、`ProactiveCoordinator.tickAgent()`、`GlobalAgent.armBackground()` / `tickBackground()` 已具备逻辑时钟定时器、幂等 `inputId` 和 `session.submit` 持久化回执，**直接复用**。
- **PA 观察唤醒通道**:
  - `pa.observations.available` 帧与 `recoverPersonalObservations()` 已处理断线重连和心跳补拉（`retryObservations`），**复用同一通知信号**，但存储与消费走独立的 `pa_product_signals` 合并表，不污染聊天消息事件流 `pa_source_events`。

### 相关历史

- `feat-1270-pa-operation-parity` (#1078): 为 PA 补齐 `crewden` 按需查询与带审批卡代办，明确「只读查询不需主人新指令，写操作必须核验直接主人指令与审批卡」。
- `feat-1277-prospective-reminder-problems` (#1082) & `feat-1248-event-extensions-reliability` (#1053): 建立了事件与唤醒解耦、单调版本防重放与零风暴的工程范式。

## 架构总览

将「产品事件产生」「PA 线索合并与唤醒门控」「PA 实时核实与私聊汇报」三层彻底解耦：

```mermaid
flowchart LR
  subgraph IM["apps/im-server"]
    N["Gateway.publishNodeStatus\n(online / offline)"] --> S["PaProductSignals\n(SQLite: pa_product_signals)"]
    T["team-administration\n(publishApplications / role change)"] --> S
    TG["task_graphs + agent_profiles\n(owner-accessible active/upcoming tasks)"] -. live impact check .-> S
    ID["users.is_company_admin\n+ membership_status"] -. live auth filter .-> S
  end

  S -- "pa.observations.available\n(only when urgent or due)" --> GA
  GA["GlobalAgent + ProductSignalStore\n(packages/personal-assistant)"] -- "pa.product_signals.read / ack\n(live verify before wake/inject)" --> S

  subgraph Delivery["Two Strictly Separated Delivery Paths"]
    P["Piggyback Path\n(Inbox wake / proactive_review / proactive_nightly)"]
    U["Selective Urgent Wake\n(1x per offline episode after grace_ms\nONLY if impacted tasks > 0)"]
  end

  GA --> P
  GA --> U
  P --> RT["PA Root Session\n<product-event-clues>"]
  U --> RT
  RT -. "live read-only verify\n(crewden / node_management)" .-> IM
  RT -. "optional private DM\n(zero auto-exec / zero auto-approve)" .-> DM["Owner PA Private DM"]
```

**Before**: IM 仅向浏览器 WebSocket 推送 `node.status_changed` / `team.join_requests_changed`；PA 对产品内部状态无主动线索，只能等主人询问后才查询。
**After**: IM 按 `(binding_id, object_key)` 持久化并合并产品事件线索；普通变化仅在 PA 下次正常运行或已有筹划时随行附带；仅电脑持续离线超过宽限期且确实影响正在执行或临近交付的任务时，经实时复核后才触发至多 1 次紧急唤醒。

## 关键决策

1. **独立的按对象合并表 `pa_product_signals`，不复用追加型 `pa_source_events`**
   - 理由：产品状态变化是可覆写、可自动恢复的对象状态（如 10 次申请变化应合并为 1 条 `team:join_requests`；电脑恢复上线或申请被他管清零应直接标记 `resolved` 并消除未消费线索），追加事件流会产生重复积压与过期回放。
   - 拒绝备选：直接向 `pa_source_events` 插入 `kind='product.signal'` 多行记录（容易引发多次唤醒、乱序覆盖与已恢复残留）。
   - 风险与缓解：多节点并发更新时统一在 IM SQLite 事务内递增 `signal_version`，并以 `signal_version` 严格约束节点本地状态单调前进。

2. **明确分离 `piggyback` 与 `urgent` 两类唤醒策略，零无意义模型调用**
   - **`team.join_requests` (`object_key = 'team:join_requests'`)**：固定 `wake_policy = 'piggyback'`。无论短时间内新增/变动多少条申请，均只更新同一行（累加 `coalesced_changes`、更新最新 `pending_count`），**不主动推送额外唤醒**；若其他管理员处理完导致 `pending_count === 0`，立即标记 `resolved` 并不再投递；若主人失去管理员资格（`is_company_admin = 0` 或 `membership_status !== 'active'`），立即删除/撤销该行并在读取时二次过滤，绝不暴露受限内容。
   - **`node.offline` (`object_key = 'node:<node_id>'`)**：
     - 离线时记录 `episode_started_at`（同一持续离线周期内不变）与 `eligible_at = episode_started_at + nodeOfflineGraceMs`（默认 `5 * 60_000` ms，可通过配置/构造参数覆盖以便确定性测试）。
     - **短暂离线恢复**：节点在 `eligible_at` 之前（或 PA 实际唤醒之前）恢复 `online`，IM 立即将行标记为 `resolved`（重置 `episode_started_at = null`）——**0 次唤醒、0 条线索、0 条消息**。
     - **持续离线但无受影响任务**：IM 实时计算该离线节点上非 stale 助手承担的、且在主人当前可访问（未排除）会话中的活跃任务（`status IN ('todo','doing','waiting')`）。当受影响任务数为 0 时，`wake_policy = 'piggyback'` 且 `suppress_when_no_impact = true`（不触发紧急唤醒，也不向 PA 推送无影响噪音；主人主动问起时仍可通过 `node_management` 查到离线状态）。
     - **持续离线且影响正在进行或临近交付的任务**：当至少存在 1 项活跃任务满足以下任一条件时判定为高影响：
       - `status === 'doing'`（正在该离线电脑上执行）；或
       - `wait.expires_at` 在时限窗口内（默认 `now + 24 * 60 * 60_000` ms，可配置 `urgentDeadlineHorizonMs`）；或
       - `wait.schedule_id` 非空（挂载了定时提醒/定时交付）。
       此时 `wake_policy = 'urgent'`。节点在 `armBackground` 调度到 `eligible_at` 时（或 IM 在重连/心跳期间发现已过 `eligible_at`）向 IM 拉取最新实时投影：仅当**此刻电脑仍离线、仍存在至少 1 项受影响未完成任务、且该 `episode_started_at` 尚未触发过紧急唤醒**时，向 PA 主会话提交 **最多 1 次** `channel: 'product-signal'` 唤醒。

3. **抗乱序、去重与重连收敛机制**
   - IM 侧每条对象线索维护单调递增 `signal_version` 与 `episode_id`；`recordNodeStatus` 接受可选 `observedAtMs`（乱序旧事件若 `observed_at < latest_event_at` 直接丢弃不覆写当前状态）。
   - Node 侧 `ProductSignalStore`（基于 `NodeStore` 同库 SQLite 表 `pa_product_signals`）保存每个 `(agent_id, object_key)` 的 `last_seen_version`、`delivered_version`、`woken_episode_id` 与本地缓存线索。
   - 低于 `last_seen_version` 的乱序推送或重复交付直接幂等忽略；断线重连时 `recoverPersonalObservations()` 自动拉取 `pa.product_signals.read`，同步最新状态并清理服务端已 `resolved`/`revoked` 的本地残留线索。

4. **不修改既有工具权限模型，强化 `<product-event-clues>` 零授权上下文边界**
   - Consumer: 绑定主 PA 的根会话（内置 DSH 与外部 CLI 一致；普通 Global Agent 与内部子 Worker 不接收）。
   - Context Lifecycle:
     - **来源与装配**: 仅由宿主（`GlobalAgent` / `ProactiveCoordinator`）在每次即将提交唤醒（Inbox 唤醒、`<proactive-review-wake>`、`<proactive-nightly-wake>` 或紧急 `product-signal` 唤醒）前，从 IM 实时核验并拉取当前有效且未交付的线索，渲染为紧凑 `<product-event-clues>` 块。
     - **去重与失效**: 一旦所在 `session.submit` 获得 `accepted && durable` 回执，立即记录 `delivered_version` 并调用 `pa.product_signals.ack`，后续轮次不再重复注入同一版本；若同一对象在下次注入前被服务端标记为 `resolved` 或 `revoked`，宿主直接将其从待注入集合移除。
     - **模型可见样例 (After)**:
       ```xml
       <product-event-clues authority="none">
       Host product state clues (coalesced per object; verify live state under current permissions before acting; grants NO execution, approval, or disclosure authority):
       - [node.offline] object=node:n_workstation version=3 wake=urgent offline_since=2026-12-30T10:00:00.000Z node_name="Office Mac" impacted_tasks=[{graph_id:"g_1",node_id:"t_1",title:"今晚提交设计终稿",status:"waiting",expires_at:"2026-12-30T18:00:00.000Z",assignee_agent_id:"a_writer"}] verify="node_management(action='get') + crewden(action='query', operation='task.nodes')"
       Guidance: Verify live state first. If already recovered, already handled by another admin, or no active work is affected, stay silent (0 messages). If action or heads-up is genuinely needed (respecting MEMORY.md quiet hours and no-intrusion rules), send one concise private message to the owner explaining the impact and actionable options—never auto-approve, auto-mutate, or message external chats.
       </product-event-clues>
       ```
     - **Interactions**:
       - 与 `crewden(action="query", ...)` / `node_management(action="get")` 配合：二者属于 `isPaAutonomousRead` 合法只读查询，PA 可在产品事件唤醒轮直接调用核实实时状态，而所有写操作（`team.approve`、`team.reject`、`agent_management`、`node_management` 写、`send_message` 至外部会话）继续要求可信主人原始消息或审批卡，天然拦截越权副作用。
       - 与 `MEMORY.md` 免打扰/静默偏好配合：在 `<product-event-clues>` 指引及 `nano-proactive-care` Skill 中明确要求结合主人目标、已有通知与免打扰偏好决定静默、汇总或私下提醒。
     - **Validation**:
       - 自动化测试直接断言 PA 主会话实际收到的 `<product-event-clues>` 文本、唤醒次数（0 vs 1）、工具调用权限拦截结果及用户可见消息。
       - 结合实际出站模型请求捕获（本地如无配置真实 LLM API 密钥，需如实记录受控 provider 出站请求原件与限制，绝不伪造真实模型结论；若具备真实 API 则执行真实模型端到端验收）。

## 接口与数据流

### IM 持久表 `pa_product_signals`

```sql
CREATE TABLE IF NOT EXISTS pa_product_signals (
  binding_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  signal_type TEXT NOT NULL,          -- 'node.offline' | 'team.join_requests'
  status TEXT NOT NULL,               -- 'open' | 'resolved'
  wake_policy TEXT NOT NULL,          -- 'piggyback' | 'urgent'
  signal_version INTEGER NOT NULL DEFAULT 1,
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

1. **`pa.product_signals.read`**（仅 PA 主机调用，不暴露为模型工具）:
   - 输入: `{ ...personal, now_ms?: number }`（`now_ms` 仅评测/单测受控时钟透传，生产使用服务端时钟）
   - 服务端执行实时投影与权限复核：
     - 对 `team:join_requests`：复核 `owner_user` 当前 `membership_status='active' AND is_company_admin=1`；若已失权则立即删除该行并从返回排除（向节点下发 `revoked_object_keys: ['team:join_requests']`）；否则实时读取 `identity.pendingRequestCount()`，若为 `0` 则自动标记 `resolved` 并返回 `resolved_object_keys`，仅当 `pending_count > 0` 且 `signal_version > acked_version` 时返回合并线索（绝不泄露申请人密码/私密字段，仅给安全计数与汇总提示）。
     - 对 `node:<node_id>`：复核该节点归属该主人且未吊销，读取 `nodes.status`；若已恢复 `online` 则自动标记 `resolved` 并返回 `resolved_object_keys`；若仍 `offline`，实时扫描主人当前有权限访问（`pa.sourceAllowed`）会话中指派给该节点非 stale 助手的活跃任务列表，计算 `impacted_tasks` 与 `wake_policy`（有高影响任务为 `urgent`，否则 `piggyback`；若 0 受影响任务则标记 `has_work_impact: false` 以便节点静默不唤醒、不注入噪音）。
   - 返回:
     ```ts
     {
       signals: ProductSignalView[];          // 当前有效、未确认且具权限的 open 线索
       resolved_object_keys: string[];        // 节点应清理的已恢复/已处理对象键
       revoked_object_keys: string[];         // 节点应立即销毁的失权对象键
       next_eligible_at: string | null;       // 尚未过宽限期的最早紧急线索到期时间（供节点 armBackground 定时）
     }
     ```
2. **`pa.product_signals.ack`**（仅 PA 主机调用）:
   - 输入: `{ ...personal, receipts: Array<{ object_key: string; signal_version: number }> }`
   - 语义：仅在 `signal_version > acked_version` 时单调推进 `acked_version`（防乱序回退）。

### 主流程时序图

```mermaid
sequenceDiagram
  participant WorkerNode as Owner Worker Node
  participant IM as IM Server (PaProductSignals)
  participant PANode as PA Node (GlobalAgent + ProductSignalStore)
  participant LLM as PA Root Session

  WorkerNode->>IM: disconnect (status = offline)
  IM->>IM: upsert node:<id> (episode_id, eligible_at = t0 + 5m, signal_version++)
  alt Reconnects before eligible_at
    WorkerNode->>IM: register (status = online)
    IM->>IM: mark node:<id> status = resolved (0 wake)
  else Stays offline past eligible_at & has impacted upcoming task
    IM-->>PANode: pa.observations.available
    PANode->>IM: pa.product_signals.read
    IM-->>PANode: next_eligible_at = t0 + 5m (not yet due)
    Note over PANode: armBackground schedules timer for eligible_at
    PANode->>IM: pa.product_signals.read (at t0 + 5m, live re-check!)
    IM-->>PANode: signals=[node:<id> wake=urgent impacted_tasks=[t_1]]
    PANode->>LLM: session.submit (1x product-signal wake with <product-event-clues>)
    PANode->>IM: pa.product_signals.ack (object_key, signal_version)
    LLM->>IM: crewden(query: task.nodes) + node_management(get)
    LLM->>IM: send_message(owner DM: explains impacted task & options)
  end
```

## 五端对齐矩阵

| 端 | 影响评估 | 本次动作 | 验收方式 |
|---|---|---|---|
| **IM Server** | 核心变更（事件捕获、按对象合并、实时任务影响与权限复核） | 新增 `pa-product-signals.ts`、表 `pa_product_signals` 及 RPC | Vitest 单元测试 + 集成测试 |
| **Node / PA Runtime** | 核心变更（本地线索去重、宽限调度、随行附带与紧急单次唤醒） | 新增 `product-signals.ts`，接入 `GlobalAgent` / `ProactiveCoordinator` / `runtime-assembly.ts` | Vitest 逻辑时钟端到端测试 + DSH 集成测试 |
| **Web 客户端** | 无新页面/新接口；PA 私聊与任务卡复用既有渲染 | 无前端代码改动 | 现有前端与契约检查不回归 |
| **Desktop 客户端** | 复用 Web UI 与 Node 侧能力，无新增原生桥接 | 无桌面代码改动 | 契约检查不回归 |
| **iOS 客户端** | 复用 PA 私聊消息展示，无新增 HTTP 路由或 SwiftUI 页面 | 无 iOS 代码改动 | `check:client-contracts` + `check_platform_parity.py` 核验 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group A（设计审查） | 方案是否满足 Issue #1072 全部场景、三层分离、零授权边界、抗乱序/去重与 Context 设计？ | `change-design-reviewer`（Gate 2） | 审阅 `spec.md`、`design.md`、涉及源码接线与契约增量 |
| Group B（实现与 Context 独立审查） | （1）代码实现、权限边界、事务并发、合并/去重/乱序/重连逻辑及 delta-spec 是否正确？（2）PA 在产品事件唤醒和随行注入时实际收到的 `<product-event-clues>` 与系统提示/Skill 是否语义清晰、无冗余噪音、无越权误导？ | `change-code-review` + `agent-context-review`（Gate 4，合并同组共享实测证据） | 在 worktree 审阅完整 diff，运行全量相关 Vitest 套件（IM/PA/DSH/CLI），并亲自检查 DSH/PA 受控出站模型请求原件（含 system prompt + `<product-event-clues>` + 工具调用与拒绝边界）；如本机无真实 LLM API 凭证则在报告中显式标注环境限制 |

**关键旅程录屏**: 不录。依据：本次变更纯后端/PA 运行时与上下文机制，不改变 Web/Desktop/iOS UI 页面或视觉交互流程，交付体验仅体现为既有 PA 私聊中的文字提醒与静默控制，通过自动化端到端断言与出站模型请求原件验证。

## 契约层增量 (delta-spec)

- `docs/specs/gateway/personal-agent.md`: 新增 Requirement「PA 感知主人有权获知的产品内部事件并按工作影响决定静默、随行或唤醒」，明确按对象合并、短暂离线宽限、无任务静默、高影响任务单次紧急唤醒、团队申请随行合并与他管处理/失权收敛、抗乱序去重及零授权边界。
- `docs/specs/im/personal-agent.md`: 新增 Requirement「IM 按实时权限与工作影响向 PA 投影产品内部事件线索」，明确 `node.status_changed` 与 `team.join_requests_changed` 的按对象合并、管理员权限撤回即刻清除与实时任务影响核验契约。

## 风险与回退

- **风险 1（离线判定噪音）**: 电脑短时休眠或网络抖动可能频繁断线。**缓解**: 默认 5 分钟宽限期 + 唤醒前向 IM 二次核验 + 无受影响活跃任务时保持静默 + 同一离线周期最多唤醒 1 次。
- **风险 2（管理员失权信息泄露）**: 主人降权前本地可能已缓存 `team:join_requests` 线索。**缓解**: IM 降权/停用时立刻删除 `pa_product_signals` 对应记录；节点每次注入/唤醒前调用 `pa.product_signals.read` 并清除 `revoked_object_keys`；`crewden` 写/读操作均按实时权限复核。
- **风险 3（离线评测时钟漂移）**: 评测环境使用逻辑时钟。**缓解**: IM 侧支持注入时钟 / `now_ms`，Node/PA 侧全部复用 `clockNow()` / `useClock()` 并纳入 `runtime-assembly.ts` 的 `tickLogicalClock()`。
- **回退方案**: 全部变更集中在新增表 `pa_product_signals`、新模块 `pa-product-signals.ts` / `product-signals.ts` 与少量接线点；若需回退，直接 revert 本 PR 即可，不影响既有聊天观察流与 `crewden` 工具。

## 一次性部署迁移

无。`pa_product_signals` 表由 `apps/im-server/src/db.ts` 与 `packages/personal-assistant/src/store.ts` 启动时通过 `CREATE TABLE IF NOT EXISTS` 自动幂等创建，对既有数据零破坏。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A（隔离单测与 in-process IM+PA+DSH 集成测试） | N/A | `pnpm build && pnpm typecheck && pnpm exec vitest run ...` |

**Review 驱动方式**: 在独立 worktree 运行 `pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、IM/PA/DSH/CLI 全量相关 Vitest 套件（含受控 HTTP provider 捕获真实 DSH 出站请求原件验证 `<product-event-clues>` 与工具边界），以及 5 项仓库治理脚本。

**验收前置**: 无外部服务依赖；如执行真实第三方 LLM 模型验收，需本机配置可用 LLM API 凭证（当前 dev host 未配置时在 `review.md` 如实标注）。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1 | — | A | `packages/product-contracts/src/{im-gateway-inputs,im-gateway-results,crewden-tool}.ts`, `apps/im-server/src/{db,pa-product-signals,gateway,team-administration,identity,personal-agent,evaluation}.ts`, `packages/personal-assistant/src/{store,product-signals,global-agent,proactive-coordinator,runtime-assembly,index}.ts`, `packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md`, `docs/specs/{gateway,im}/personal-agent.md`, 对应测试文件 | `[reviewer]` 全部 `spec.md` Scenario 有直接证据覆盖：电脑短暂离线恢复/持续离线无任务静默/持续离线影响临近交付单次唤醒并解释措施；团队申请多次合并/他管已处理静默/失权后零受限内容；重复/乱序/重连收敛与零未授权副作用；亲自检查实际出站请求中的 `<product-event-clues>` 与系统指导语义。 `[worker]` `pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、新增及受影响 Vitest 套件全绿，全部新测试文件 `< 400` 行、生产源码 `<= 800` 行，5 项治理检查全通过。 |
