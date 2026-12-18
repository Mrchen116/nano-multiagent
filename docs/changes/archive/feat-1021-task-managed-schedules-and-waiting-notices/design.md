# feat-1021: 任务托管定时提醒单入口与等待变更通知 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

| 落点 | 当前职责与本次改动 |
| --- | --- |
| `packages/product-contracts/src/{runtime-product-call.ts,im-gateway-inputs.ts,im-gateway-results.ts}` | **内部节点/运行时与网关 RPC 契约扩展（不改动客户端 HTTP 契约 `im-task-http.ts`）**。在 `runtime-product-call.ts` 的 `productCalls` 枚举注册 `'schedule.guard'`（校验 `{ id }` 请求与 `{ allowed, code?, graph_id?, node_id?, message? }` 响应），供 DSH 与 CLI 双运行时通过 stdio `product.call` 强校验；在 `im-gateway-inputs.ts` 为 `pa.action.commit` 补充可选 `resolved_managed_schedules` 与 `force_wait_inspect_node_ids`，为 `task_graph.command` 补充可选 `force_wait_inspect_node_ids`；在 `im-gateway-results.ts:72` 的 `'pa.action.prepare'` 响应联合新增 `z.object({ state: z.literal('pure_owner_private_allowed'), proposal_ref: id, verdict_ref: id, conversation_id: id })`。 |
| `packages/personal-assistant/src/{task-managed-schedules.ts,store.ts,global-agent.ts,personal-assistant.ts,task-execution.ts,runtime-assembly.ts,proactive-coordinator.ts}` | **核心编排、持久归属与上下文同步层**。新增 `TaskManagedSchedules` 共享编排模块；在 `NodeStore` 新增 `task_managed_schedules`（含 `conversation_id`）与 `task_managed_schedule_ops` 两张表，在 `store.purgeAgent` 同步清理两张新表，并新增 `rebindManagedSchedules` 覆盖 Global 与 SingleThread 引擎热切换的全量会话映射；在 `GlobalAgent.call` / `GlobalAgent.execute`（`packages/personal-assistant/src/global-agent.ts:1494,1828`）接入 `task_graph` 托管编排（拦截子 Agent `call.sessionId !== call.rootSessionId` 传入 `wait.schedule`、统一校验调度能力门禁、纯文案修订回填既有托管 `schedule_id`）并新增 `schedule.guard` 处理；在 `PersonalAssistantClient.task` / `executeReviewed` 中闭合共享群（审核 `allow` 后再物化本地闹钟）与非自身私聊纯主人私有会话（`pure_owner_private_allowed` 免 LLM 审但复用同一 `commit` 物化/回滚路径）两条通道；在 `TaskExecution.changed` 与节点重连恢复接入按 `mode` 区分的 `reconcileAgent`（含 `store.lifecycle.allowed` 守卫、`single_thread` 按 `conversation_id` 分组对账与 `prepared` 崩溃恢复晋升/回收）；更新 `proactive-coordinator.ts:103-104` 安静记账引导改由 `task_graph` 维护任务托管定时；经 `assemblePersonalAssistantRuntime` 共享装配使生产与离线评测宿主自动继承。 |
| `packages/dsh-integration/src/{features/task-graph-schema.ts,features/task-graphs.ts,features/cron.ts,task-execution.ts}` | **DSH 内置运行时工具面、守卫与唤醒提示**。在 `taskGraphParameters` 的 `wait` 描述中新增 `schedule` 托管输入（`{ at?, rrule?, title?, prompt? } \| null`），同步精简 `nano-task-graphs` 系统提示词；在 `cron.ts` 的 `EDIT_DESCRIPTION` 明示任务托管提醒须经 `task_graph` 调整，并在 `schedule_edit`（`update` 与 `delete`）前置调用 `child.nanoProduct.call('schedule.guard', { id })` 强阻断绕过；更新 `task-execution.ts:178` `schedulePrompt` 定时唤醒文案为经 `task_graph` 原地改期，不再诱导另建 `Schedule`。 |
| `packages/cli-runtime/src/{mcp/task-graph-schema.ts,mcp/host-gateway.ts,runtime/prompt-builder.ts}` | **外部 CLI 运行时工具面、守卫与系统提示**。在 `task-graph-schema.ts` 的 Zod `wait` schema 中同步允许 `schedule`（`{ at?, rrule?, title?, prompt? } \| null`）并校验互斥与范围；在 `host-gateway.ts:346` 更新 `schedule_edit` 工具描述，并在 `executeToolBody` 的 `schedule_edit` 全 5 种 `action`（`update`/`delete`/`pause`/`resume`/`trigger`）前置调用 `onProductCall('schedule.guard', { id })` 且由 `toolResultFailed` 将 `code === 'task_managed_schedule'` 标为 `isError: true`；同步更新 `prompt-builder.ts:94-95` 的外部 CLI 任务指引。 |
| `apps/im-server/src/{personal-actions.ts,task-graphs.ts,task-notifications.ts,gateway.ts}` | **IM 审核提交合并、原地改期强制实核、读时实时投影与等待通知**。在 `PersonalActions.preparePureOwnerPrivate` 对含 `wait.schedule`（对象或 `null`）的纯主人私有会话任务返回免审许可 `state: 'pure_owner_private_allowed'`（不提前调 `prepareWaits`/`executeDelegated`，保留 `pa_operations` 审计记录，且幂等命中 `previous.state === 'allowed'` 时复返同一 `{ state: 'pure_owner_private_allowed', proposal_ref, verdict_ref, conversation_id }`）；在 `PersonalActions.commitChecked` / `commit` 中对 `evidence.pure_owner_private === true` 走专用纯主人私有提交校验 `validatePureOwnerPrivate`（校验 `requireLifecycle`、`isPureOwnerPrivateConversation`、`destination` 与 `verdict_ref`，避免调用面向共享群审核证据的 `this.validate(b, op)` 触发 409），并按确定 `nodeKey` 编码处理冻结提案中的 `wait.schedule`（对象替换为 `resolved_managed_schedules[nodeKey]`，`null` 剥离 `schedule` 并清除 `schedule_id`），不改写 `payload_digest`；在 `TaskGraphService.prepareWaits` 接收内部 `forceRefreshNodeIds` 集合，对原地改期节点取消 `preserved: true` 静默降级、强制在线核实刷新最新 `next_check_at`；在 `waitHealth` 详情查活时将节点返回的实时 `proof.next_check_at` 投影到返回节点（不写库、不改 revision）；在 `taskNotices` 补齐 `waiting` 实质编辑与改派的 `@Agent` 提及。 |
| `apps/node/src/main.ts` 与 `evals/{pa-eval-rig.ts,owner-chat-product.ts,dolphinbench/service.ts}` | **宿主接线与离线评测继承**。在 `apps/node/src/main.ts`：节点重连/启动恢复调用 `paRuntime.reconcileManagedSchedules()`；真人经宿主删除 Schedule（`actor.kind === 'user'`）成功后清理对应 `task_managed_schedules` 行；Global 与 SingleThread 引擎热切换（`apps/node/src/main.ts:1886-1917`）同步调用 `store.rebindManagedSchedules`。离线评测宿主（`evals/pa-eval-rig.ts:828-835`、`evals/owner-chat-product.ts:95`、`evals/dolphinbench/service.ts:127`）均透传 `task_graph` 与 `schedule.guard` 至共享 `GlobalAgent.call` 并复用 `assemblePersonalAssistantRuntime`，无需手抄第二套编排。 |
| `packages/personal-assistant/assets/skills/{nano-ongoing-work,nano-proactive-care}/SKILL.md` 与 `nanoassistant-docs/references/{automation,skills-tools-memory}.md` | **随包内置 Skill 与产品说明同步**。更新建卡、改期、结项与取消提醒的指导为“经 `task_graph` 的 `wait.schedule` 一步托管，不再先手工调 `schedule_create`、也不需结项后再手工调 `schedule_edit(delete)`”，明确独立闹钟与任务托管提醒的边界。 |

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：不 fork、不 patch、不 private import DSH；`packages/personal-assistant` 与 `apps/im-server` 不 import DSH；`IM 不是调度源`（`docs/specs/gateway/heartbeat-cron.md`），底层 Schedule 继续由 Node 本地调度器执行。
- **契约分层边界**：面向客户端的 HTTP 契约（`packages/product-contracts/src/im-task-http.ts` 与生成的 `NativeHTTPValidation.js` / `GeneratedContracts.swift` / `generated_contracts.rs`）**保持不变**，Web / Desktop / iOS 无需改表单控件或 HTTP schema；仅扩展节点/运行时/网关内部 RPC 契约（`packages/product-contracts/src/{runtime-product-call.ts,im-gateway-inputs.ts,im-gateway-results.ts}`）。
- **历史兼容与幂等边界**：存量手动绑定的 `schedule_id`（不在 `task_managed_schedules` 中）继续正常可读、可查活、可由既有路径运行，绝不被误删或误锁。IM `task-graphs.ts:975` 按 `(actor_key, request_key)` 校验 `operation_hash`（基于 `action` 与 `args`），因此 Node 自动生成 `schedule_id` 时若遇到 `write_outcome_unknown` 重试，必须复现同一 `schedule_id`。
- **PA 安全边界**：多人共享群任务写入必须先完成 `pa.action.prepare` + 独立审核 `allow`，不得在审核前创建、修改或删除任何本地 Schedule，不得破坏冻结 `payload_digest` 校验；非自身私聊的纯主人私有会话继续遵守 `gateway.ts:947-954` 的受控提交流程与提交期原子 `isPureOwnerPrivateConversation` 复核。
- **KV Cache 与通知边界**：修改工具 schema、系统提示词与随包内置 Skill 不引入每轮动态前缀抖动；`taskNotices` 保持 `actor === assignee` 自操作不 `@` 自身，防止自唤醒循环。

### 可复用能力

| 能力 | 处理 | 依据 |
| --- | --- | --- |
| `RuntimePort` `schedule.command`（`create`/`view`/`edit`/`delete`） | **用** | `packages/dsh-integration/src/index.ts:1388-1428`（含逻辑时钟 E2E 模式）与 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:1190` 已实现跨双运行时统一 RPC，零新增运行时通道。 |
| `GlobalAgent.call` / `GlobalAgent.execute`（`packages/personal-assistant/src/global-agent.ts:1494,1828`） | **改** | DSH `nanoProduct.call` 与 CLI `host-gateway.ts:806` `onProductCall` 共用同一产品入口，在此编排 `task_graph` 与 `schedule.guard` 自动覆盖两种运行引擎与 `global`/`single_thread` 双模式。 |
| `NodeStore` SQLite WAL 持久化（`packages/personal-assistant/src/store.ts`） | **改** | 已有 `schedule_deletions`、`thread_delegations`、`rotateAgentSessions` 与 `purgeAgent` 模式，适合新增 `task_managed_schedules` 与 `task_managed_schedule_ops`，完全独立于 DSH 存储。 |
| `TaskGraphService.prepareWaits` / `notifyChange` / `waitHealth`（`apps/im-server/src/task-graphs.ts:780-859,1477-1504`） | **改** | `prepareWaits` 新增 `forceRefreshNodeIds` 阻断原地改期静默降级旧时间；`notifyChange` 已在提交后向新旧负责人发 `task.execution.changed`；`waitHealth` 补实时 `next_check_at` 投影。 |
| `TaskExecution.changed` 与 `task.execution.snapshot`（`packages/personal-assistant/src/task-execution.ts`） | **改** | `task.execution.snapshot` 在 `global` 模式支持不传 `conversation_id` 跨会话读取，在 `single_thread` 模式（`task-graphs.ts:919`）要求传入 `conversation_id`；配合 `task_managed_schedules.conversation_id` 与 `store.lifecycle.allowed(agentId)` 守卫即可全模式精准对账。 |
| `assemblePersonalAssistantRuntime`（`packages/personal-assistant/src/runtime-assembly.ts`） | **改** | 生产 `apps/node/src/main.ts` 与离线评测宿主共享装配入口，符合 `test_evaluation_worker_wire.py` 自动防旁路校验。 |

### 相关历史

- `feat-635`：确立 `waiting` 状态与原生 `Schedule` 关联校验基线，当时将工具交互留待后续斟酌。
- `feat-885`：确立 `TaskWait` 4 类正交字段、过期 `event_cue` 自动收口与 Web/iOS 编辑等待条件，但 `taskNotices` 仅对 `doing` 改要求触发 `@Agent`，漏掉 `waiting` 实质编辑通知。
- `feat-1018`：修复前瞻提醒错投、拒收丢失、删除复发与改期早关（含 SingleThread `/new` 后切引擎迁提醒与运行中不早关），并暴露出“Agent 操作同一时间意图却被迫手工同步 `schedule` 与 `task_graph` 两处”的体验根源。

## 架构总览

本方案在**节点侧（`packages/personal-assistant`）**新增 `TaskManagedSchedules` 编排层，使 `task_graph` 成为所有任务托管定时提醒的唯一 Agent 操作入口；底层仍完全复用本地原生 `schedule.command` 执行，IM Server 仍只做任务图持久化、在线验活、PA 审核提交与通知分发（不成为调度源）。

```mermaid
flowchart LR
  subgraph Agent["Root Agent (DSH / External CLI)"]
    TGTool["task_graph(wait.schedule)"]
    SETool["schedule_edit(id)"]
  end

  subgraph Node["Node / Personal Assistant"]
    TMS["TaskManagedSchedules\n· 拒绝子 Agent / 统一调度能力门禁\n· 转换 at -> one-shot rrule\n· 纯文案 apply 回填既有 schedule_id\n· create/edit/delete + 失败回滚\n· request_key 幂等复用 & 崩溃晋升/回收\n· 按模式/会话对账清理"]
    DB[("NodeStore SQLite\ntask_managed_schedules(+conversation_id)\ntask_managed_schedule_ops")]
    GUARD["schedule.guard\n(runtime-product-call 强校验)"]
    SCHED["Local Scheduler\n(DSH ScheduleService /\nCLI HostScheduler)"]
    TMS <--> DB
    GUARD --> DB
    TMS -->|"schedule.command"| SCHED
  end

  subgraph IM["IM Server"]
    TGS["TaskGraphService\n· prepareWaits(forceRefreshNodeIds)\n· waitHealth 实时 next_check_at 投影"]
    PA["PersonalActions\n· 共享群 prepare -> review -> commit\n· 纯主人私有会话 pure_owner_private_allowed -> commit"]
    NOTIF["taskNotices\n· waiting 实质编辑/改派 @Agent\n· 仅改标题不打扰"]
  end

  subgraph Clients["Web / Desktop / iOS"]
    UI["任务详情与编辑器\n(只改任务语义/状态，不增闹钟控件)"]
  end

  TGTool --> TMS
  SETool -->|"前置守卫"| GUARD
  GUARD -->|"非托管放行"| SCHED
  TMS -->|"私聊/普通群 task_graph.command"| TGS
  TMS -->|"PA 共享群 / 纯主人私有会话"| PA
  PA --> TGS
  TGS -->|"task.wait.validate"| SCHED
  TGS -->|"task.execution.changed"| TMS
  UI --> TGS
  TGS --> NOTIF
```

- **Before**：Agent 创建带定时提醒的等待任务需先调 `schedule_create` 再调 `task_graph`；改期需手工同步改 `schedule_edit` 与 `task_graph`，极易漏改一侧或遗留重复闹钟；结项/关单需手工再调 `schedule_edit(delete)`；真人在 Web/iOS 修改 `waiting` 的等待条件或截止时间不会 `@Agent` 通知，关闭/删除后本地闹钟也不自动清理。
- **After**：Agent 创建、改期、取消提醒与结束等待任务全经 `task_graph` 一步完成，返回结果附带 `managed_schedules` 明确告知托管结果；`schedule_edit` 强阻断绕过修改任务托管提醒；PA 共享群严守“过审后再动本地闹钟”，纯主人私有会话走免 LLM 审的同源 `commit` 路径；任务离开 `waiting` 或被删除（含真人 UI 操作，覆盖 Global 与 SingleThread 全模式）后自动清理托管闹钟；真人在 Web/iOS 修改 `waiting` 实质内容立刻 `@Agent` 通知核对。

## 关键决策

1. **在 `task_graph` 工具的 `wait` 输入上新增 `schedule: { at? | rrule?, title?, prompt? } | null` 作为任务托管定时提醒的单入口，客户端 HTTP 契约 `im-task-http.ts` 保持零改动，仅扩展内部 `product.call` 与网关输入契约。**
   - **理由**：一次性时间点直接传 ISO `at` 可避免模型手拼 RFC 5545 `DTSTART + RRULE:FREQ=DAILY;COUNT=1` 出错；周期复查仍可通过 `rrule` 表达；传 `null` 显式取消托管提醒同时保持 `waiting`；纯文本修订省略 `schedule` 且未清 `schedule_id` 时，由 Node 主动从 `task_managed_schedules` 回填既有 `schedule_id`（避免 `task-graphs.ts:424,1188` 整对象替换清除 `schedule_id` 进而误删闹钟）。Node 在转发 IM 前物化为 `schedule_id`，客户端零破坏。
   - **拒绝备选**：在 IM Server 增加反向调用 Node 创建/修改 Schedule 的新协议（违背“IM 不是调度源”边界）；或取消 `schedule_*` 独立工具（破坏每日早报等无任务卡独立提醒）。
   - **风险**：同时传入 `wait.schedule` 与 `wait.schedule_id`、由内部子 Agent 调用 `wait.schedule`、或关闭调度能力后调用 `wait.schedule` 会造成歧义或越权。应对：入口统一严格校验——互斥报 `invalid_arguments`、子 Agent（`call.sessionId !== call.rootSessionId`）报 `subagent_session`、当 `cron_scheduling === false` 且 `toolAllowlist` 未含 `schedule_create` 时报 `schedule_disabled`（生产与逻辑时钟评测统一口径）。

2. **在 `NodeStore` 新增 `task_managed_schedules`（含 `conversation_id`）与 `task_managed_schedule_ops`，覆盖失败回滚、跨重试幂等、崩溃晋升/回收、引擎热切换全会话重绑与 `purgeAgent` 清理，零 DSH 侵入。**
   - **理由**：不修改 DSH 内部 `ScheduleRecord` 即能权威识别归属；持久化 `conversation_id` 使 `single_thread` 对账能按会话满足 `task-graphs.ts:919` 的 `conversation_id` 必传约束；按 `(agent_id, request_key)` 持久化已物化映射保证 `write_outcome_unknown` 重试复现同一 `schedule_id`（匹配 IM `operation_hash`）；崩溃恢复对账对已落入 IM 活跃任务的 `prepared` 记录**晋升回填**至 `task_managed_schedules`、对超时未落库的才回收孤儿闹钟；Global 与 SingleThread 切引擎同步调 `rebindManagedSchedules`，`purgeAgent` 同步清理两张新表。
   - **拒绝备选**：把托管标记塞进 Schedule 标题前缀（脆弱且污染展示）；或仅用内存 Map（重启即丢失归属与幂等性）。
   - **风险**：原地改期 IM 提交失败回滚时，原一次性闹钟若恰在网络往返期间过期会导致回滚 `edit` 报 `not_future`。应对：回滚失败记告警日志并吞掉二次异常，保证始终向模型返回原始 IM 业务错误（同时后续对账保底一致性）。

3. **在 `packages/product-contracts/src/runtime-product-call.ts` 注册 `schedule.guard`，并在 DSH（`cron.ts`）与 CLI（`host-gateway.ts`）的 `schedule_edit` 全部动作入口前置拦截，同时同步全部 4 处模型可见提示面。**
   - **理由**：`product.call` 经 stdio `checkProductCall` 强枚举校验，必须先注册 `schedule.guard` 才能编译与运行期放行；DSH（`update`/`delete`）与 CLI（`update`/`delete`/`pause`/`resume`/`trigger`）共用同一守卫查询，拒绝时返回 `{ code: 'task_managed_schedule', id, graph_id, node_id, message }`（CLI 标 `isError: true`）；同时同步更新 DSH/CLI `schedule_edit` 描述、DSH `task-execution.ts` 定时唤醒提示、CLI `prompt-builder.ts` 与 `proactive-coordinator.ts`，避免旧提示诱导模型走两步弯路。
   - **拒绝备选**：仅靠 Skill 文本软约束不加工具守卫（长对话易飘移分裂）；或允许 `schedule_edit` 绕过后再异步回刷 IM（破坏任务卡语义一致性与 PA 审核边界）。
   - **风险**：真人经宿主定时管理入口手动删除 Schedule（`actor.kind === 'user'`）不应被 Agent 守卫误拦。应对：`schedule.guard` 仅拦 Agent 工具调用，真人删闹钟成功后同步清理 `task_managed_schedules` 对应行。

4. **PA 共享群与非自身私聊的纯主人私有会话统一走 `pa.action.commit` 合并 `resolved_managed_schedules`，共享群严守“先审后动”，纯主人私有会话免 LLM 审但复用同一物化与原子提交路径。**
   - **理由**：共享群在 `pa.action.prepare` 冻结含 `wait.schedule` 意图的 `task` 提案，独立审核者直读人类可读时间，审核未通过则本地零副作用；非自身私聊的纯主人私有会话（`preparePureOwnerPrivate`）当 `args.task` 含 `wait.schedule`（对象或 `null`）时，不再于 `prepare` 期提前执行 `prepareWaits`/`executeDelegated`，而是落盘 `pa_operations(state='allowed', verdict_ref=..., evidence_json={pure_owner_private:true, lifecycle_revision})` 并返回 `{ state: 'pure_owner_private_allowed', proposal_ref, verdict_ref, conversation_id }`（已在 `im-gateway-results.ts` 注册返回 schema，且幂等命中 `previous.state === 'allowed'` 时原样复返）。Node 跳过 LLM 审核直接物化本地闹钟后走 `pa.action.commit`，`commitChecked` / `commit` 对 `evidence.pure_owner_private === true` 走专用 `validatePureOwnerPrivate`（核验 `requireLifecycle`、`isPureOwnerPrivateConversation`、`destination` 与 `verdict_ref`，不调用共享群审核专用的 `this.validate(b, op)`），两种路径共用确定性 `nodeKey` 替换、`wait.schedule: null` 剥离与失败回滚，零弱化 `gateway.ts:947-954` 边界。
   - **拒绝备选**：放松 `gateway.ts:949` 允许 PA 直写任意私有群 `task_graph.command`（绕过 `pa_operations` 审计记录）；或在 `prepare` 前抢先建本地闹钟（违反 Q2 决定）。
   - **风险**：`commit` 阶段遇到 `task_revision_changed` 409 或私有群突然加入第三方导致原子复核失败。应对：Node 在 `commit` 非 `confirmed` 时立即执行本地闹钟回滚。

5. **IM `prepareWaits` 对原地改期节点强制在线实核（禁用 `preserved: true` 静默降级），`reconcileAgent` 按 `mode` + `lifecycle` 守卫自动清理真人 UI 离态/删卡闹钟，`taskNotices` 对齐 `waiting` 实质编辑 `@Agent` 通知，且 `waitHealth` 投影实时 `next_check_at`。**
   - **理由**：原地改期（`old.wait.schedule_id === n.wait.schedule_id`）若允许 `task-graphs.ts:787-844` 静默回退 `preserved: true` 保留旧 `next_check_at`，会造成 IM 与本地调度器时间分裂；通过内部 `force_wait_inspect_node_ids` 强制实核，核验失败直接报错触发 Node 回滚。`reconcileAgent` 先守卫 `store.lifecycle.allowed(agentId)`，Global 单次查全量、SingleThread 按 `conversation_id` 分组查询，仅对返回 `ok: true` 的会话执行清理且跳过在途节点，彻底闭合 `single_thread` 与停用态误删风险。
   - **拒绝备选**：在 IM 新增第二套主动删闹钟 RPC（离线仍需对账，双通道冗余）；或省略 `force_wait_inspect_node_ids`（原地改期异常时静默漂移）。
   - **风险**：`task.execution.snapshot` 对离线/停用 Agent 行为不同。应对：入口与 `await` 后双检 `store.lifecycle.allowed(agentId)`，任何查询错误直接跳过不删。

## 接口与数据流

### 1. 内部契约扩展与工具输入/返回契约

- **内部 RPC 契约（`packages/product-contracts`）**：
  - `packages/product-contracts/src/runtime-product-call.ts`：在 `productCalls` 新增：
    ```ts
    'schedule.guard': rpc(
      z.object({ id }),
      z.object({ allowed: bool, code: text.optional(), graph_id: id.optional(), node_id: id.optional(), message: text.optional() }),
    ),
    ```
  - `packages/product-contracts/src/im-gateway-inputs.ts`：为 `pa.action.commit` 新增可选 `resolved_managed_schedules: z.record(z.string(), z.string()).optional()` 与 `force_wait_inspect_node_ids: z.array(z.string()).optional()`；为内部 `task_graph.command` 新增可选 `force_wait_inspect_node_ids: z.array(z.string()).optional()`。
  - `packages/product-contracts/src/im-gateway-results.ts`：在 `'pa.action.prepare'` 响应联合（line 72）新增 `z.object({ state: z.literal('pure_owner_private_allowed'), proposal_ref: id, verdict_ref: id, conversation_id: id })`，使 `checkGatewayReply` 合法放行纯主人私有会话延迟提交许可。
- **DSH（`packages/dsh-integration/src/features/task-graph-schema.ts`）与 CLI（`packages/cli-runtime/src/mcp/task-graph-schema.ts`）**：
  在 `wait` 对象中新增可选字段 `schedule`（不改动 `packages/product-contracts/src/im-task-http.ts`）：
  ```ts
  interface TaskManagedScheduleInput {
    at?: string;       // ISO 8601 时间（须含时区偏移或 Z，严格未来且 <= 180 天）；与 rrule 互斥
    rrule?: string;    // RFC 5545 DTSTART + RRULE（首触发严格未来且 <= 180 天）；与 at 互斥
    title?: string;    // 可选，默认取任务节点 title（截断至 MAX_TITLE_LENGTH）
    prompt?: string;   // 可选，省略时仅基于节点 title、wait.reason（与可选 wait.condition）生成，不依赖 create 期尚未生成的 graph_id
  }
  // wait.schedule?: TaskManagedScheduleInput | null
  ```
  - **转换规则**：提供 `at` 时，Node 使用无参 getter `store.ownerTimezone`（若有效 IANA 时区则用 `DTSTART;TZID=<iana>:<YYYYMMDDTHHMMSS>\nRRULE:FREQ=DAILY;COUNT=1`，否则用 UTC `DTSTART:<YYYYMMDDTHHMMSS>Z\nRRULE:FREQ=DAILY;COUNT=1`），并在本地校验严格晚于 `nowMs()` 且不超过 `MAX_TASK_WAIT_MS`（180 天）。到期唤醒时 `packages/dsh-integration/src/task-execution.ts:156-180` 自动注入完整 `graph_id`/`node_id` 责任快照，因此默认 `prompt` 无需引用未生成的 `graph_id`。
  - **前置门禁**：
    - `call.sessionId !== call.rootSessionId`（内部子 Agent）传入 `wait.schedule`（对象或 `null`）→ 拒绝 `{ code: 'subagent_session' }`；
    - `config.features?.cron_scheduling === false && config.toolAllowlist && !config.toolAllowlist.includes('schedule_create')` 时传入非空 `wait.schedule` → 拒绝 `{ code: 'schedule_disabled' }`；
    - 同时传入非空 `wait.schedule` 与 `wait.schedule_id` → 拒绝 `{ code: 'invalid_arguments' }`；
    - 同一批 `operations` 对同一节点重复声明多个 `wait.schedule` → 拒绝 `{ code: 'invalid_arguments' }`。
  - **省略 vs `null` 语义（含 `apply` 纯文案修订防误删）**：
    - 建卡/进入 `waiting` 传 `wait.schedule: { at | rrule, ... }` → 自动创建托管闹钟并注入 `schedule_id`；
    - 已有托管闹钟的 `waiting` 节点做 `apply`（`update_task` 带 `patch.wait`）：
      - 传 `wait.schedule: { at | rrule, ... }` → 原地 `schedule.command(action='edit', action='update')`，并将该 `node_id` 加入 `force_wait_inspect_node_ids`；
      - 传 `wait.schedule: null` 或显式 `wait.schedule_id: null`（无非空 `schedule`）→ 剥离 `schedule`、清除 `schedule_id`，IM 确认成功后删除本地托管闹钟；
      - **既未传 `schedule` 也未传 `schedule_id`**（纯改 `reason`/`condition`/`expires_at`/`source_message_ids`）→ Node 查 `task_managed_schedules` 自动回填 `patch.wait.schedule_id = existingRow.schedule_id`（直写与 PA 路径均在发往 IM 前回填），防止 `task-graphs.ts:424,1188` 清除 `schedule_id` 导致对账误删闹钟。
  - **确定性 `nodeKey` 编码（用于 `resolved_managed_schedules` 与 `task_managed_schedule_ops`）**：
    - `action === 'create'` 根节点：`'root'`（提交后映射为 `'n1'`）；
    - `create` 或 `apply` 的 `operations[i]`（`add_task` 或 `update_task`）：`'op:' + i`（提交后 `add_task` 通过 IM 返回的 `result.client_refs[op.client_ref]` 解析为真实 `node_id`，`update_task` 使用 `op.node_id` 或先解析 `@client_ref`）。
  - **工具返回反馈**：`GlobalAgent.execute('task_graph')` 在提交成功后，若本次涉及托管提醒的创建、更新或删除，在返回 `result` 附加只读字段：
    ```ts
    managed_schedules?: Array<{
      node_id: string;
      action: 'created' | 'updated' | 'deleted';
      schedule_id: string;
      scheduled_at?: string;
      scheduled_at_local?: string;
    }>;
    ```

### 2. Node 侧持久表、PA 审核提交与主流程时序

在 `NodeStore`（`packages/personal-assistant/src/store.ts`）新增（并在 `purgeAgent(agentId)` 中同步删除对应 `agent_id` 行，在 `rebindManagedSchedules(agentId, sessionMap)` 中同步更新 Global 与 SingleThread 全部轮换会话的 `session_id`）：
```sql
CREATE TABLE IF NOT EXISTS task_managed_schedules (
  schedule_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  graph_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(agent_id, graph_id, node_id)
);
CREATE TABLE IF NOT EXISTS task_managed_schedule_ops (
  agent_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  state TEXT NOT NULL,           -- 'prepared' | 'committed' | 'rolled_back'
  entries_json TEXT NOT NULL,    -- [{ node_key, op_kind, conversation_id, graph_id?, node_id?, schedule_id, session_id, previous_snapshot? }]
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(agent_id, request_key)
);
```

- **PA `PersonalActions.commitChecked` / `commit` 合并与双分支校验规则（`apps/im-server/src/personal-actions.ts`）**：
  - 同时服务于共享群（`state === 'allowed'`，经独立审核，沿用 `this.validate(b, op)`）与非自身私聊纯主人私有会话（`preparePureOwnerPrivate` 落盘 `state === 'allowed'` + `evidence_json = { pure_owner_private: true, lifecycle_revision }` 并返回 `state: 'pure_owner_private_allowed'`；若幂等命中 `previous.state === 'allowed'` 则直接复返已存 `{ state: 'pure_owner_private_allowed', proposal_ref: previous.operation_id, verdict_ref: previous.verdict_ref, conversation_id: previous.conversation_id }`）。
  - 当 `JSON.parse(op.evidence_json)?.pure_owner_private === true` 时，`commitChecked` 与 `commit` 走专用 `validatePureOwnerPrivate(b, op, args.lifecycle_revision)`（校验 `requireLifecycle`、`isPureOwnerPrivateConversation(this.db, op.conversation_id, b.owner_id, b.agent_id)`（若准备与提交间有第三方入群则抛 `409 audience_changed`）、`this.destination(b, op.conversation_id, frozen)` 与 `op.state === 'allowed' && op.verdict_ref === args.verdict_ref`），不调用面向共享群审核证据的 `this.validate(b, op)`。
  - 遍历冻结 `payload.task` 的 `'root'` 与 `operations[i]`（`'op:' + i`）：
    - 若冻结节点 `wait.schedule === null`：从瞬时提交参数中剥离 `schedule` 键并删除 `schedule_id`（不要求 `resolved_managed_schedules` 条目）；
    - 若冻结节点 `wait.schedule` 为非空对象：要求 `resolved_managed_schedules[nodeKey]` 为非空字符串，剥离 `schedule` 并注入 `wait.schedule_id = resolved_managed_schedules[nodeKey]`；若缺失或 `resolved_managed_schedules` 含未在冻结提案声明非空 `wait.schedule` 的键，直接拒绝 `422 invalid_managed_schedule_binding`；
  - 将瞬时替换后的 `arguments` 交给 `prepareWaits(..., forceRefreshNodeIds)`（触发 `task.wait.validate` 实核）与 `executeDelegated`，全程不改写 `pa_operations.payload_json` 与 `payload_digest`。

主流程时序（覆盖普通直写、PA 共享群先审后动与 PA 纯主人私有会话免审提交）：

```mermaid
sequenceDiagram
  participant LLM as Root Agent
  participant TMS as Node (TaskManagedSchedules)
  participant SCHED as Local Scheduler
  participant IM as IM Server (TaskGraph / PA)

  Note over LLM,IM: 路径 A：普通聊天 / PA 自身私聊一步创建或改期
  LLM->>TMS: task_graph(create/apply, wait.schedule={at: 12:30})
  TMS->>TMS: 子 Agent/能力/互斥校验 + 纯文案回填 + 查 request_key 账本
  TMS->>SCHED: schedule.command(create / view+edit)
  SCHED-->>TMS: schedule_id + scheduledAt / scheduledAtLocal
  TMS->>IM: task_graph.command (剥离 wait.schedule, 注入 schedule_id + force_wait_inspect_node_ids)
  IM->>SCHED: task.wait.validate (强制实核归属/未来时间/next_check_at)
  alt IM 提交成功
    IM-->>TMS: ok + graph_id/node_id/conversation_id
    TMS->>TMS: 落盘 task_managed_schedules(+conversation_id) + 清理待删旧闹钟
    TMS-->>LLM: ok + result + managed_schedules[]
  else IM 校验失败 / 409 冲突
    IM-->>TMS: error
    TMS->>SCHED: 回滚(删新建闹钟 或 恢复编辑前快照; 原闹钟过期 not_future 容错)
    TMS-->>LLM: 原始 IM error（零孤儿闹钟）
  end

  Note over LLM,IM: 路径 B：PA 多人共享群 / 非自身私聊纯主人私有会话
  LLM->>TMS: task_graph(create/apply, target=共享群或私有群, wait.schedule={at: 12:30})
  TMS->>IM: pa.action.prepare (冻结含 wait.schedule 的 task 提案; 纯文案已回填 schedule_id)
  alt 共享群需审核
    TMS->>TMS: 独立审核 review(proposal.evidence)
    Note right of TMS: 审核拒绝/needs_owner -> 直接返回，本地零闹钟变动
  else 纯主人私有会话
    IM-->>TMS: state=pure_owner_private_allowed + verdict_ref（免 LLM 审）
  end
  TMS->>SCHED: schedule.command(create / view+edit)
  TMS->>IM: pa.action.commit(proposal_ref, verdict_ref, resolved_managed_schedules, force_wait_inspect_node_ids)
  IM->>SCHED: task.wait.validate (替换冻结 wait.schedule 为 schedule_id 后实核)
  IM-->>TMS: confirmed（若失败则立即回滚本地闹钟）
  TMS-->>LLM: ok + result + managed_schedules[]
```

### 3. 真人 UI 操作的通知、全模式对账清理与实时投影

- **`apps/im-server/src/task-notifications.ts`**：
  - 在 `taskNotices` 中，除既有 `doing` 分支外新增 `waiting` 提及规则：
    - 当 `n?.status === 'waiting'` 且 `old?.status === 'waiting'` 时，若 `assignmentChanged` 则同时 `add(old.assignee)` 与 `add(n.assignee)`；若 `old.description !== n.description` 或 `wait.reason` / `wait.condition` / `wait.expires_at` 任一变更，则 `add(n.assignee)`。
    - 既有 `add()` 已自动排除 `actor === ref`（Agent 自身编辑不自 `@`），且仅改 `title` 不触发 `add(n.assignee)`。
- **全模式托管闹钟对账清理与崩溃晋升（`TaskManagedSchedules.reconcileAgent(agentId)`）**：
  - 触发点：`TaskExecution.changed(agentId)`（承接 IM `task.execution.changed`）以及 `apps/node/src/main.ts` 节点启动/重连恢复。
  - **停用态防误删守卫**：入口及每次 `await` 之后均检查 `store.lifecycle.allowed(agentId)`，非 enabled 直接返回（防止 `task-graphs.ts:920` 停用态返回空数组 `{ items: [] }` 误清记录）。
  - **按模式查询权威快照**：
    - `rows = store.listManagedSchedules(agentId)` 与 `pendingOps = store.listPreparedManagedScheduleOps(agentId)` 均为空时直接返回（零额外 RPC）。
    - `config.mode === 'global'`：发一次 `task.execution.snapshot`（`conversation_id: undefined`），构建全量活跃 `waiting` 映射 `activeByScheduleId` 与 `activeByNodeKey`。
    - `config.mode === 'single_thread'`：收集 `rows` 与 `pendingOps` 中的去重 `conversation_id` 集合，按每个 `conversation_id` 分别发 `task.execution.snapshot({ conversation_id })`；仅对返回 `ok === true` 的会话进入清理/晋升，单个会话拉取失败只跳过该会话，绝不误删。
  - **崩溃恢复晋升与孤儿回收**：
    - 遍历 `pendingOps`（跳过内存 `inFlight` 的 `request_key`）：若某条 `entry.schedule_id` 已出现在权威快照的活跃 `waiting` 节点上，将其**晋升回填**入 `task_managed_schedules` 并标记 op `'committed'`；若未出现且超过宽限期（如 60 秒），对 `op_kind === 'create'` 删除本地孤儿闹钟并标记 `'rolled_back'`，对 `op_kind === 'update'` 标记 `'rolled_back'`。
  - **离态/删卡托管清理**：
    - 遍历已提交 `rows`（跳过内存 `inFlight` 节点）：凡所在会话已取得权威快照且 `(graph_id, node_id)` 不再是 `status === 'waiting' && wait?.schedule_id === row.schedule_id`，调用 `schedule.command(action='delete', { id: row.schedule_id })` 并删除 `task_managed_schedules` 行。
- **详情读时实时 `next_check_at` 投影（`apps/im-server/src/task-graphs.ts`）**：
  - `waitHealth()` 在 `proof.valid && proof.owner_agent_id === node.assignee.id && proof.session_id === node.wait.session_id && proof.next_check_at` 时，将 `node.wait = { ...node.wait, next_check_at: proof.next_check_at }` 投影到本次响应对象（不写库、不递增 revision）。

### 4. Agent Context 设计与影响说明

- **Consumer**：DSH 内置主会话 Root Agent（Global、PA、SingleThread）、外部 CLI 主会话 Root Agent（经 `host-gateway` MCP 工具面与 `prompt-builder.ts`）、安静记账唤醒轮（`proactive-coordinator.ts`）以及独立 PA 共享群审核器（消费冻结提案中的 `wait.schedule`）。
- **Context Lifecycle**：
  - 静态前缀层（窗口起始固定，保 KV Cache 稳定）：
    1. `task_graph` 工具 JSON Schema（DSH `task-graph-schema.ts` + CLI `task-graph-schema.ts` 新增 `wait.schedule`）；
    2. `schedule_edit` 工具描述（DSH `cron.ts:94-95` `EDIT_DESCRIPTION` + CLI `host-gateway.ts:346` 明示任务托管提醒须经 `task_graph` 修改/取消）；
    3. 系统提示段（DSH `nano-task-graphs` + CLI `packages/cli-runtime/src/runtime/prompt-builder.ts:94-95`）；
    4. 随包内置 Skills（`nano-ongoing-work`、`nano-proactive-care`、`nanoassistant-docs`）。
  - 周期/唤醒注入层：
    5. DSH 定时到期唤醒提示（`packages/dsh-integration/src/task-execution.ts:178` `schedulePrompt`）改为引导经 `task_graph(wait.schedule)` 原地改期；
    6. 安静记账唤醒提示（`packages/personal-assistant/src/proactive-coordinator.ts:103-104`）改为引导任务关联定时走 `task_graph`、独立日程走 `schedule_*`。
  - 工具回执与聊天通知层（按事件触发）：
    7. `task_graph` 成功回执附带 `managed_schedules` 摘要；`schedule_edit` 拦截托管闹钟返回 `task_managed_schedule` 错误与 `graph_id`/`node_id`；
    8. 真人修改 `waiting` 实质字段后产生的 `@Agent` 任务动态经既有 Inbox / SingleThread 路径入队，无需发言时沿用静默收尾。
- **Before / After（模型可见变化）**：
  - Before：工具 schema、系统提示、定时唤醒提示、安静记账提示与内置 Skill 均要求模型先调 `schedule_create` 再传 `schedule_id`，改期无统一指引，结项需另调 `schedule_edit(delete)`。
  - After：全部 6 类静态/唤醒提示面与工具描述统一收敛为“带定时提醒的任务直接经 `task_graph` 的 `wait.schedule` 一步创建与改期，离态/关单自动清理，禁止用 `schedule_edit` 绕过任务托管闹钟”；模型单步即可完成同语义动作，并在回执看到明确的 `managed_schedules` 结果。
- **Interactions**：与 `ToolReferences` 短引用投影正交（`wait.source_message_ids`、`wait.asked_user_id` 照常短引用投影，`wait.schedule` 不引入裸 UUID）；不改变 `compact-checkpoint` 换窗恢复清单时机，不影响前缀缓存；`create` 默认 `prompt` 仅用 `title` 与 `wait.reason`/`condition`，不产生未定义 `graph_id` 占位。
- **Validation**：通过隔离 `--profile daily` 真模型（`codexOAuth:gpt-6.2-sol`）实测并解压检查 `.dsh-runtime` 原始 `.zstd` 模型请求轨迹，核实模型自然语言建卡/改期是否一步使用 `wait.schedule`、回执是否可见 `managed_schedules`、误调 `schedule_edit` 时是否准确受阻并改走 `task_graph`、真人 UI 改等待条件后模型是否正确收到 `@Agent` 通知并合理静默/行动；同时以 CLI 单元测试与集成测试核验 `prompt-builder.ts` 与 `host-gateway.ts` 全 5 种 `schedule_edit` 动作守卫。

## 五端对齐矩阵

> 契约范围说明：面向客户端的 HTTP 契约（`packages/product-contracts/src/im-task-http.ts` 与生成产物 `NativeHTTPValidation.js` / `GeneratedContracts.swift` / `generated_contracts.rs`）本单零改动；仅扩展 Node/Runtime/Gateway 内部 RPC 契约（`runtime-product-call.ts`、`im-gateway-inputs.ts`、`im-gateway-results.ts`）。

| 平台 | 处置方式 | 说明与验证投影 |
| --- | --- | --- |
| `Web` | `shared` | 消费既有 `im-task-http.ts` 与聊天系统通知；按 Q4 不新增直接操控本地闹钟的表单控件，详情与列表自动展示更新后的 `next_check_at` 与 `waiting` 实质编辑 `@Agent` 通知；纳入真实 Web（`1280×800`）端到端验收与录屏。 |
| `Desktop (macOS)` | `shared` | 复用 Web IM WebView 界面与 Node 守护进程，无 macOS 桌面原生壳或系统 IPC 变更。 |
| `Desktop (Windows)` | `shared` | 复用 Web IM WebView 界面与 Node 守护进程，无 Windows 桌面原生壳或系统 IPC 变更。 |
| `iOS` | `shared` | `im-task-http.ts`、`GeneratedContracts.swift` 与原生 Swift 源码无变化（仅随 `generate-client-contracts.ts` 重新生成 `NativeHTTPValidation.js` 中的内部网关契约校验片段）；原生任务详情与聊天继续消费既有 `wait.next_check_at` 与任务系统通知，按 Q4 不新增直接改闹钟控件；通过 `check:client-contracts` 与 `check_platform_parity.py` 回归核对。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 承载 `TaskManagedSchedules`、`NodeStore` 两张新表与 `purgeAgent`/`rebindManagedSchedules`、DSH + CLI 双运行时 `schedule.guard`、PA 共享群与纯主人私有会话提交编排及全模式 `reconcileAgent` 自动清理，三系统共用同一 TypeScript / Node SQLite 实现。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
| --- | --- | --- | --- |
| 编组 1（代码与架构契约审查） | 编排边界是否遵守“IM 不是调度源”与零 DSH 侵入？`runtime-product-call.ts` / `im-gateway-inputs.ts` / `im-gateway-results.ts` 强校验、失败回滚（含原闹钟过期 `not_future` 容错）、`request_key` 幂等重试与崩溃晋升/回收、PA 共享群“先审后动”与纯主人私有会话 `pure_owner_private_allowed` + `validatePureOwnerPrivate` 闭合、纯文案 `apply` 回填与原地改期 `forceRefreshNodeIds`、CLI 全 5 动作/DSH 双端 `schedule.guard`、Global+SingleThread 切引擎重绑与 `purgeAgent`、离线评测底座自动继承及 delta-spec 是否完全闭合？ | `change-code-review`（M1 实施后） | 独立审阅最终 diff、定向单测/集成测试、全仓 typecheck、`check:client-contracts`、`test_runtime_dependency_contract.py`、`test_client_contract_parity.py`、`test_evaluation_worker_wire.py` 与 delta-spec 对照。 |
| 编组 2（真实上下文与端到端旅程审查） | 真实模型是否自然一步用 `wait.schedule` 完成建卡与改期且不再多调 `schedule_create`？返回 `managed_schedules` 与 `schedule_edit` 守卫报错在模型上下文中是否清晰有效？真人在真实 Web 界面修改 `waiting` 条件/截止时间是否触发 `@Agent` 通知并正确唤醒（改标题不打扰），以及界面关闭任务后本地托管闹钟是否自动清理？ | `agent-context-review` + `product-journey-review`（M1 实施后，共享同一隔离栈） | 基于 `./scripts/e2e-up.sh --profile daily`（全员 `codexOAuth:gpt-6.2-sol`）隔离栈运行完整真模型 + 真实 Web（`1280×800`）旅程；独立审查者直接核对活栈状态、`.e2e-daily.json`、解压后的 `.dsh-runtime` `.zstd` 原始模型轨迹与 Web 界面截图/录屏；审查收口后再回收隔离栈。 |

**关键旅程录屏**: 录制 Web `1280×800` 完整旅程视频（覆盖：自然语言一步建带提醒等待任务 → 一步改期后详情与列表时间同步更新 → 真人在 Web 界面编辑等待条件触发 `@Agent` 通知 → 真人在 Web 界面关闭任务后托管提醒自动清理，不做修前/修后双录，因属新增单入口交互能力而非单纯视觉回归）；基于同一隔离 `--profile daily` 栈在 `e2e-down.sh` 前录制，产物保存至 `~/.cache/nano-evidence/journeys/feat-1021-task-managed-schedules-and-waiting-notices/`（不入仓、不写入 PR 正文）。

## 契约层增量 (delta-spec)

- `gateway/task-graphs`: `docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/specs/gateway/task-graphs.md` -> 对应 canonical `docs/specs/gateway/task-graphs.md`（MODIFIED：`任务工具公布动作与参数契约`、`waiting SHALL 支持可选原生定时安排或静默待人并允许主动恢复`、`Agent 从所属聊天获知任务变化并核对最新责任`）。
- `gateway/heartbeat-cron`: `docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/specs/gateway/heartbeat-cron.md` -> 对应 canonical `docs/specs/gateway/heartbeat-cron.md`（MODIFIED：`Heartbeat 由 Feature 启停，Cron 按有效工具与已保存安排执行`，保留全部 12 条既有 Scenario 并新增 `schedule_edit` 强阻断绕过修改任务托管提醒 Scenario）。
- `im/task-graphs`: `docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/specs/im/task-graphs.md` -> 对应 canonical `docs/specs/im/task-graphs.md`（MODIFIED：`任务协作通知使用所属会话的一条系统消息`，保留全部 10 条既有 Scenario 并补充 `waiting` 任务修改要求/等待原因/条件/截止时间及改派时的提及规则）。
- `gateway/personal-agent`: no spec delta（PA 共享群对外审核前置纪律与纯主人私有会话免审边界均属既有“独立披露检查限定于对外行为”保证在任务托管闹钟上的实现闭合，已在 `gateway/task-graphs` 对应 Scenario 覆盖）。

## 风险与回退

- **风险 1：过渡期或旧习惯仍先调 `schedule_create` 再传 `schedule_id`**：保留 `wait.schedule_id` 向下兼容（非托管模式），避免存量数据与过渡期调用崩溃；通过全部 6 处静态/唤醒提示面与随包内置 Skill 引导模型优先使用 `wait.schedule` 一步完成，并以真模型 E2E 实测验证。
- **风险 2：IM 提交超时（`write_outcome_unknown`）后节点崩溃重启**：由 `task_managed_schedule_ops` 记录 `(agent_id, request_key)`，重试确定性复用同一 `schedule_id`；重连对账对已落入 IM 活跃任务的 `prepared` 项晋升回填至 `task_managed_schedules`，对超时未落库的孤儿新建闹钟执行安全回收。
- **风险 3：PA 共享群与纯主人私有会话 `commitChecked` 瞬时替换 `resolved_managed_schedules`**：IM 侧严格限定仅替换冻结 `payload.task` 中显式声明了非空 `wait.schedule` 的目标 `nodeKey`，并剥离 `wait.schedule: null`，替换后仍须通过 `prepareWaits(..., forceRefreshNodeIds)` → `task.wait.validate` 实核真实归属与时间范围；纯主人私有会话在 `commit()` 事务内二次原子核验 `isPureOwnerPrivateConversation`。
- **回退策略**：本单所有改动均为增量表与向后兼容扩展，不修改既有 SQLite 列结构或 `im-task-http.ts`；若需回退，直接 revert 本 PR 即可无损恢复旧两步行为，既有闹钟与任务图继续可读可运行。

## 一次性部署迁移

无。新增 `NodeStore` SQLite 表使用 `CREATE TABLE IF NOT EXISTS` 自动初始化；历史存量手动绑定的 `schedule_id` 不在 `task_managed_schedules` 中，自动按非托管提醒兼容运行，无需一次性历史数据迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
| --- | --- | --- | --- |
| 隔离 E2E 全栈（IM Server + Node + Web 前端，独立端口与临时目录） | `./scripts/e2e-down.sh --wt <e2e_dir>` | `./scripts/e2e-up.sh --profile daily --wt <e2e_dir>` | `curl -sf http://127.0.0.1:<im_port>/healthz` 且 `.e2e-daily.json` 中节点与 Agent 均在线 |

**Review 驱动方式**:
- 代码与契约审查：直接核对目标提交 diff、定向 Vitest（`packages/product-contracts`、`packages/personal-assistant`、`packages/dsh-integration`、`packages/cli-runtime`、`apps/im-server`、`apps/node`、`evals/`）与 Python 契约测试。
- 真实模型上下文与用户旅程审查：在实施方交付的活着 `--profile daily` 隔离栈上直接核查真实 Web（`1280×800`）界面、自然语言建卡/改期/拒绕过/UI 编辑唤醒/UI 关闭清闹钟证据、`.dsh-runtime` 解压后的 `.zstd` 模型请求轨迹与旅程录屏；审查收口后再执行 `e2e-down.sh`。

**验收前置**: 本机可用 `codexOAuth:gpt-6.2-sol`（与 Auto Gate `codexOAuth:gpt-6-luna`）凭据、Node 24.22.1 LTS、`.venv` Python 环境及 Playwright Chromium（按 `python3 scripts/dev_host.py check` 核验）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
| --- | --- | --- | --- | --- | --- |
| M1 | 任务托管定时提醒单入口、双运行时守卫、PA 审核/纯私聊提交与等待变更通知 | 无 | P1 | `packages/product-contracts/src/{runtime-product-call.ts,im-gateway-inputs.ts,im-gateway-results.ts}`、`packages/personal-assistant/src/{task-managed-schedules.ts,store.ts,global-agent.ts,personal-assistant.ts,task-execution.ts,runtime-assembly.ts,proactive-coordinator.ts}`、`packages/dsh-integration/src/{features/task-graph-schema.ts,features/task-graphs.ts,features/cron.ts,task-execution.ts}`、`packages/cli-runtime/src/{mcp/task-graph-schema.ts,mcp/host-gateway.ts,runtime/prompt-builder.ts}`、`apps/im-server/src/{personal-actions.ts,task-graphs.ts,task-notifications.ts,gateway.ts}`、`apps/node/src/main.ts`、`evals/` 回归验证、`packages/personal-assistant/assets/skills/{nano-ongoing-work,nano-proactive-care,nanoassistant-docs}/` 与对应测试 | `[reviewer]` 1) 真模型在真实栈中一步通过 `task_graph` 建卡与改期带提醒等待任务，回执可见 `managed_schedules`，Web `1280×800` 展示最新时间且旧时间不响、新时间准时触发；2) 对任务托管闹钟调用 `schedule_edit`（修改/删除）被强阻断并指引回 `task_graph`，非托管独立闹钟不受影响；3) PA 共享群审核被拒时不提前创建或改动本地闹钟，通过后同步生效；PA 纯主人私有会话走免审路径正常一步创建/改期；4) 任务经工具或 Web UI 离开 `waiting`/删除时自动清理托管闹钟（覆盖 Global 与 SingleThread），不误删独立或历史非托管闹钟；5) 真人在 Web 界面改 `waiting` 实质内容触发 `@Agent` 通知并唤醒核对（仅改标题不打扰），界面不新增直控闹钟控件；6) 交付 Web `1280×800` 旅程录屏与 `.zstd` 真模型轨迹证据。<br>`[worker]` 1) 定向 Vitest 覆盖：DSH 与 CLI 双运行时（含 CLI `schedule_edit` 全部 5 种 `action` 拦截且 `isError: true`）、子 Agent 拒绝与调度能力关闭门禁、纯文案 `apply` 回填不误删闹钟、原地改期强制 `inspect` 失败触发回滚与原一次性闹钟过期 `not_future` 回滚容错、`request_key` 幂等重试与崩溃 `prepared` 晋升/回收、PA 共享群审核拒绝/通过与纯主人私有会话 `pure_owner_private_allowed` + `validatePureOwnerPrivate`（含第三方入群 409 回滚与 `previous.state === 'allowed'` 幂等复返）、Global 与 SingleThread UI 离态/删卡对账清理与停用态防误删、Global+SingleThread 切引擎重绑与 `purgeAgent`、`taskNotices` `waiting` 通知与 `waitHealth` 投影；2) 全仓构建、`pnpm run typecheck`、`pnpm run check:client-contracts`、五端对齐检查、`./scripts/docs-check`、`test_runtime_dependency_contract.py`、`test_client_contract_parity.py`、`test_evaluation_worker_wire.py` 全绿；3) 随包内置 Skill 同步测试全绿且离线评测宿主自动继承验证通过。 |
