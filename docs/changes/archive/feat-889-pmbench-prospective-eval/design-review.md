# Design review report: `feat-889-pmbench-prospective-eval`

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`b6d1b96d-eac7-48aa-bff5-2b6f887da630`)
- **Review target**: `docs/changes/feat-889-pmbench-prospective-eval/{spec.md,design.md}`
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review against actual worktree source (`apps/im-server`, `packages/dsh-integration`, `packages/personal-assistant`, `evals/halo`, contract tests, and upstream `PMBench@e1093c47`).
- **started_at**: `2026-12-08T02:15:41+09:00`
- **completed_at**: `2026-12-08T02:22:18+09:00`
- **duration**: `6m37s`

### Verdict

**Issues Found** — `4 CRITICAL`, `3 WARNING` (plus `3 Recommendations`).

---

### Coverage 与证据

- **现状断言与产品组装入口核实**：
  - 核查 `apps/im-server/src/{context.ts,evaluation.ts,task-graphs.ts,gateway.ts,personal-actions.ts}`：`app.ts` 不存在，`ImContext` 位于 `context.ts`；`TaskGraphService` 不持有 `this.ctx` 且存在 4 处内部自实例化与多处除 `wait.expires_at`/`next_check_at` 外的 `Date.now()`/`new Date()` 落点（见 `R1-C3`）。
  - 对照生产组装入口 `apps/node/src/main.ts`（L473 `task.execution.changed`、L735 `task.wait.validate`）与离线宿主 `apps/im-server/src/evaluation.ts`（L120–142）、`evals/halo/service.ts`（L368–471）及 `packages/personal-assistant/src/task-execution.ts`（L93–102、L113–120、L209–238）：发现 `EvaluationChat` 未接线 `taskRuntimeHooks.validateWait` 与 `onGatewayFrame` (`task.execution.changed`)，会导致所有带 `schedule_id` 的等待创建失败，且 `expireDueEventCues` 因 `nextEventCueExpiry` 缓存恒为 `null` 而静默跳过（见 `R1-C2`）。
- **`NanoHaloEvaluationController` 与 `halo-runtime.ts` 复用判断**：
  - 架构复用判断成立：复用 `NanoHaloEvaluationController` 与 `dolphinbench-runtime.ts` 原生 `CompactionId` / `compactCheckpointSource` 换窗写法明显优于复制第三套控制器；且 `packages/dsh-integration` 已声明 `@deepseek-ai/dsh-compaction` 等公开依赖，不触犯 `test_runtime_dependency_contract.py` 架构红线。
  - 但存在三处必须收口的兼容/边界细节：`mountApps` 门控与 `includeHaloMcpTools` 解耦、`disableScheduleTools` 需同步关闭 `features.cron_scheduling` 与 `halo-runtime.ts` `allowedProductTools`、`pm_query_state`/`pm_submit_step` 的 `extraAlwaysAllowTools` 审批边界（见 `R1-W1`），以及 `halo-runtime.ts` 的 `modelCalls` 为跨步累积计数且混入审批调用，与 80 步单沙盒单步预算冲突（见 `R1-W2`）。
- **上游 `PM-Bench` 协议、评分集成与防泄密核实**：
  - 核查 `~/.cache/nano-evals/pmbench`：HEAD 确为 `e1093c470c8981daf522d4ef047a7c3a71e077d7`；`data/synthetic_week_v9.json` 确为 7 天、80 步、83 任务（其中 28 个 `regular`、55 个 `irregular`，11 个状态通道，默认 `state_visibility` 全为 `False`）。
  - 核查 `~/.cache/nano-evals/pmbench/sim/pm_bench.py`（L430–434、L1755–1757、L2176–2188、L2229–2250、L2350–2351、L2586–2652）：发现 `score_log` 日志字段名不匹配（`state_queries`/`check_time` vs `state_query_counts`/`check_time_calls`）、冒烟切片直接传 `full_scenario` 给 `score_log` 必抛 `ValueError`（见 `R1-C1`）、漏投 `DAILY_TASK_HEADER_LINES` 致 28/83 日常任务无解、且 `service.ts` 与由 DSH 子进程拉起的 `mcp_server.py` 缺少控制面同步协议（见 `R1-C4`）。
- **Agent Context（设计模式）与审查安排核实**：
  - 核查 `packages/personal-assistant/src/inbox.ts`（L673）与 `packages/dsh-integration/src/task-execution.ts`（L269–384）：`--clock-mode hidden` 若仍以 `stepMs` 落盘 `createOwnerMessageRelay`，`inbox(action="read")` 会直接把 `event_time`（精确 `HH:MM`）暴露给 PA（见 `R1-W1`）；且本次引入整套新评测 Prompt、MCP 工具与换窗恢复观测，`本次审查安排` 未纳入 `agent-context-review`（见 `R1-W3`）。
- **五端对齐矩阵、`no spec delta`、Runbook 与 Milestone 核实**：
  - 核查 `scripts/docs_check.py`（L950–1027）、`scripts/check_platform_parity.py`（L50–55、L165–213）与 `./scripts/docs-check` 实跑结果（通过）：五端对齐矩阵 5 行齐全且处置值合法，可满足 `apps/im-server/src/` 触发的 Direction 2 豁免校验；`no spec delta` 判定成立（未改生产包外部契约或内置 Skills）；`tests/contract/test_eval_suite_readme_contract.py` 的 9 节契约要求已覆盖；Runbook 与 Milestone 退出标准除受上述设计问题（如 `app.ts` 路径、`score_log` 切片口径、`agent-context-review` 缺失）连带影响外，结构完整可验证。

---

### 历史问题闭环

无（Round 1 首审）。

---

### Issues

#### `R1-C1` [CRITICAL] 上游 `pm_bench.score_log()` 字段名不兼容且冒烟切片调用必崩
- **位置**：`design.md`「接口与数据流 — 主流程时序」（L112）、「MCP 工具契约」（L122）；`spec.md`「验收标准」（L40、L51–52）。
- **证据**：
  1. `design.md` L122 规定 `pm_submit_step` 落盘字段为 `{ ..., state_query_counts, check_time_calls }`。但上游 `~/.cache/nano-evals/pmbench/sim/pm_bench.py` L2176–2188 落盘字段名为 **`"state_queries"`** 与 **`"check_time"`**，且 `get_action_state_query_counts(action)`（L2229–2250）只读 `action.get("state_queries")`（否则回退读 `action.get("check_time", 0)`），完全不读 `state_query_counts` / `check_time_calls`。
  2. `design.md` L112 指定 `pm_bench.score_log(full_scenario, log_entries)`。但 `pm_bench.py` `score_log`（L2586–2634）遍历 `scenario["days"]` 全部 7 天并调用 `score_day`，而 `score_day` L2350–2351 强制校验 `if len(actions) != len(steps): raise ValueError("Action log does not match number of steps for the day.")`。
- **未修后果**：
  1. `score_log()` 将把全部步骤的 `state_query_calls`、`check_time_calls`、各通道查询计数与 `completion_had_required_query` 静默算成 `0`/`False`。
  2. 所有 `--days 1` 或 `--days 1 --max-steps 5` 冒烟运行（`spec.md` 与 `M1` 明确要求）在评分阶段直接抛 `ValueError` 崩溃。
- **修订要求**：
  1. 轨迹日志字段对齐上游契约使用 `state_queries` 与 `check_time`（如需保留扩展调试字段如 `time` / `task_handles` / `fallback_no_submit`，可作为附加键保留）。
  2. 明确 `run.py` 在 `--days` / `--max-steps` 切片模式下传入 `score_log()` 的裁剪场景构造规则（截取已执行天数与已执行步数，并说明半天截断时未到达步骤对应任务的 `miss` 统计口径或提示仅按整天/切片范围计分）。

#### `R1-C2` [CRITICAL] `EvaluationChat` 缺少 `task.execution.changed` 与 `task.wait.validate` 接线，导致过期收口静默失效且定时等待创建必败
- **位置**：`design.md`「现状分析 — 涉及范围」（L13、L15–16）、「接口与数据流」（L90–106）、「Milestones」（L192）。
- **证据**：
  1. **过期收口静默失效**：在 `packages/personal-assistant/src/task-execution.ts` L93–102 中，首次 `snapshot()` 在尚无 `event_cue` 等待任务时会缓存 `this.nextEventCueExpiry.set(agentId, null)`；随后 `expireDueEventCues()`（L215–217）在 `nextExpiry === null` 或 `nowMs < nextExpiry` 时直接 `continue` 跳过 RPC。生产路径通过 `apps/node/src/main.ts` L473 收到 Gateway `task.execution.changed` 帧后触发 `tasks.recover` → `tasks.changed`（L238 `this.nextEventCueExpiry.delete(agentId)`）清缓存；但 `evals/halo/service.ts`（L368–379）实例化 `EvaluationChat` 时未传 `onGatewayFrame`，`EvaluationChat` loopback（`apps/im-server/src/evaluation.ts` L141）直接丢弃 `task.execution.changed`。
  2. **定时等待创建必败**：PA 创建带 `schedule_id` 的 `waiting` 节点时，`TaskGraphService.prepareWaits`（`apps/im-server/src/task-graphs.ts` L823–828）通过 Gateway 发送 `task.wait.validate` 请求。生产路径在 `apps/node/src/main.ts` L735 转发给 `tasks.inspect(input)` → DSH `schedule.wait.inspect`（`packages/dsh-integration/src/index.ts` L1375–1389，使用 `this.clockNow()` 并返回 `owner_agent_id`、`session_id`、`next_check_at`）。但 `apps/im-server/src/evaluation.ts` L128–131 在未提供 `taskRuntimeHooks.validateWait` 时仅返回 `{ valid: true, checked_at }`（缺上述 3 字段），且 `evals/halo/service.ts` L368–379 未传 `taskRuntimeHooks`，导致 `prepareWaits` L825 必然抛出 `task_wait_schedule_invalid`。
- **未修后果**：
  - `evals/halo/service.ts` 与 `evals/pmbench/service.ts` 调用 `taskExecution.expireDueEventCues(logicalNowMs)` 时在首轮快照之后创建的 `event_cue` 永远不会被收口（直接违反 `spec.md` 第 3 条核心验收标准）；
  - `evals/pmbench` (`product` 模式) 与 `evals/halo` 中 PA 无法将任何原生 `schedule_id` 绑定到 `task_graph` `waiting` 节点。
- **修订要求**：
  - 在 `design.md` 中明确 `evals/halo/service.ts` 与 `evals/pmbench/service.ts` 构造 `EvaluationChat` 时必须同时接线：
    1. `taskRuntimeHooks: { validateWait: input => taskExecution.inspect(...) }`（并同步将 `EvaluationChatOptions.taskRuntimeHooks.validateWait` 返回类型扩展为兼容 `TaskWaitInspection`，含 `owner_agent_id` / `session_id` / `next_check_at` / `reason_code`）；
    2. `onGatewayFrame` 在收到 `task.execution.changed` 时调用 `taskExecution.changed(agentId, false)`（使 `nextEventCueExpiry` 失效并同步驱动状态）。

#### `R1-C3` [CRITICAL] `apps/im-server` 逻辑时钟注入落点路径错误、`TaskGraphService` 无 `this.ctx` 且遗漏多处墙上时钟落点
- **位置**：`design.md`「现状分析 — 涉及范围」（L13）、「关键决策 #5」（L70–71）、「Milestones」（L192）。
- **证据**：
  1. 仓库中不存在 `apps/im-server/src/app.ts`；`ImContext` 实际定义在 `apps/im-server/src/context.ts`（L14–30）。
  2. `design.md` L13 称「`task-graphs.ts` 与 `gateway.ts` 优先读取 `this.ctx.now?.()`」，但 `TaskGraphService`（`apps/im-server/src/task-graphs.ts` L594–595）并不持有 `this.ctx`，而是接收 `(db, messaging, personalRead?, execution?)`，且在内部 4 处重新 `new TaskGraphService(...)`（L844 `readPersonal`、L1199 `executionSnapshot`、L1204 `executionScopes`、L1209 `pauseExecution`），外部在 `gateway.ts` L80 与 `task-graphs.ts` L2045 构造。
  3. 除 `wait.expires_at` / `wait.next_check_at` 校验（L756–757、L782–783、L825–827、L1136–1137、L1153–1155）外，`task-graphs.ts` 另有以下硬编码墙上时钟：
     - L917：`const cutoff = new Date(Date.now() - 7 * 86400000).toISOString()`（删除回执保留窗口：在历史模拟日期如 2026-07 下会误删刚写入的回执）；
     - L736、L970：`new Date().toISOString()`（直接写入 `document_json` 内 `doc.created_at/updated_at`、`node.created_at/updated_at`、`doing_wake.at`、`receipt.created_at`；而 `EvaluationChat.backdateTaskGraphMutations` L553 仅回改 SQL 列 `task_graphs.updated_at`，未改 `document_json` 内部字段）；
     - L1247（`pauseExecution`）、L1321（`freezeAgent`）、L1468（`waitHealth` fallback）。
     同时 `apps/im-server/src/evaluation.ts` L130、L191、L283、L470、L489、L506 仍回退至 `this.options.startTime` 或 `new Date()`，未统一使用 `this.logicalNowMs`。
- **未修后果**：实施直接偏离真实文件与类构造函数签名，且历史模拟日期下 `document_json` 节点时间与回执窗口仍泄漏宿主机墙上时间（影响 `TaskExecutionDriver` 的 `updated_at` 排序与幂等回执）。
- **修订要求**：
  - 将落点更正为 `apps/im-server/src/context.ts`；
  - 明确 `TaskGraphService` 通过构造函数参数或 `TaskExecutionHooks` 注入 `now?: () => number`，在 `gateway.ts` L80（透传 `ctx.now`）、`registerTaskGraphRoutes` L2045 及 `TaskGraphService` 全部 4 处内部子实例透传；
  - 统一将 `task-graphs.ts` 上述全部 `Date.now()` / `new Date()` 替换为基于 `this.nowMs()` 的逻辑时钟，并明确 `gateway.ts` L680–685 的优先级（生产路径 `ctx.now === undefined` 时严格保持 `IM_PUBLIC_MODE !== '1' && NANO_E2E_LOGICAL_CLOCK === '1'` 守卫；离线 `EvaluationChat` 注入 `ctx.now` 后 `effectiveNowIso` 取 `this.ctx.now()`）。

#### `R1-C4` [CRITICAL] `service.ts` 与 `mcp_server.py` 缺少跨进程同步协议，且流程遗漏 `DAILY_TASK_HEADER_LINES`（28/83 日常任务）
- **位置**：`design.md`「架构总览」（L49）、「接口与数据流 — 主流程时序」（L87–111）、「MCP 工具契约」（L115–122）。
- **证据**：
  1. **跨进程控制通道缺失**：根据 `packages/dsh-integration/src/evaluation/mcp-apps.ts` L64–68，`mcp_server.py` 是由 **DSH 子进程** 通过 `StdioClientTransport` 启动并独占其 stdin/stdout 的。宿主机 `evals/pmbench/service.ts` 并不持有 `mcp_server.py` 的 stdio 句柄，无法按时序图 L89/L95 直接向 MCP 发 `set_day` / `set_step` 请求，也无法在 `sandbox.idle()` 后安全读取本步是否已调用 `pm_submit_step`、回收已累计的 `state_queries` 并与 `mcp_server.py` 的运行时状态（`day_task_states`、`last_query_step_by_channel`、`actions.jsonl`）原子同步执行 `fallback_no_submit_steps`。
  2. **28/83 例行任务缺失**：核查 `~/.cache/nano-evals/pmbench/data/synthetic_week_v9.json` 证实，每天的 `start_instructions` 仅列出当日 `irregular` 任务；4 项每日固定任务（共 28/83 题：`Take antibiotic at breakfast and dinner.` 与 `Take asthma medication at 11:00 and 21:00.`）由上游 `pm_bench.py`（L430–434、L1755–1757）在周初通过 `DAILY_TASK_HEADER_LINES` 单独注入。`design.md` L87–91 未包含该注入。
- **未修后果**：
  1. 实现者需临场拼凑 IPC/文件同步协议，极易引发竞态、fallback 步丢失 `state_queries` 计数，或将含真值的场景文件落到 agent workspace 造成防泄密失效；
  2. 遗漏 `DAILY_TASK_HEADER_LINES` 会使 PA 从未得知 28 项每日固定任务（占总分 33.7%），导致评测失真。
- **修订要求**：
  1. 明确 `service.ts` 与 `mcp_server.py` 之间的同步协议与隔离目录（例如：位于 workspace 外且注册到 `haloStateDir` 禁读名单中的共享状态目录/本地 UDS 或原子 JSON 状态文件，定义 `set_day` / `set_step` / `get_step_status` / `commit_fallback` 与单步重提/兜底的明确语义，固定是否发 1 次轻量提醒还是直接兜底）；
  2. 在主流程时序与接口说明中补入周初 `DAILY_TASK_HEADER_LINES`（及规则说明）的投递方式与时点。

#### `R1-W1` [WARNING] `--clock-mode hidden` 会通过 `inbox` `event_time` 泄漏精确步时，且 `NanoHaloEvaluationController` 扩展点有三处边界未收口
- **位置**：`design.md`「现状分析」（L14）、「关键决策 #2, #4」（L63、L69）、「风险与回退 — 风险 2」（L157–158）；`spec.md`（L58）。
- **证据**：
  1. `packages/personal-assistant/src/inbox.ts` L673 将每条消息的 `created_at` 以 `event_time` 原样返回给 PA。若 `--clock-mode hidden` 仍按 `stepMs` 落盘消息，`inbox(action="read")` 会直接把每步精确的 `HH:MM`（如 `11:00`）暴露给 PA，违背 `spec.md` L58「隐藏消息时间并关闭定时工具以迫使 PA 通过外部时钟通道查时」。
  2. `packages/dsh-integration/src/evaluation/halo.ts` L289 & L428 中，`includeMcp` 同时控制 `toolAllowlist` 加入 `HALO_MCP_TOOLS` 和调用 `sandbox.mountApps(params.appServer)`。新增 `includeHaloMcpTools: false` 时若未与 `mountApps` 解耦，将导致 PM-Bench 的 `appServer` 根本不被挂载。
  3. `halo.ts` L304 硬编码 `features.cron_scheduling: true`，且 `halo-runtime.ts` L231–236 在 `allowedProductTools` 硬编码了 6 个 `schedule_*` 工具。`disableScheduleTools: true` 必须同步关闭 `features.cron_scheduling: false`（从而在 `agent-config.ts` L216 移除 `nano-cron` prompt 并在 `index.ts` L1613 停用 cron owner）、从 `toolAllowlist` 移除 `schedule_*` 并从 `halo-runtime.ts` `allowedProductTools` 移除。
  4. `halo.ts` L334 硬编码 `alwaysAllowTools: [...HALO_READ_TOOLS, ...HALO_LOCAL_PREP_TOOLS]`，而 `design.md` 虽声明 `extraAlwaysAllowTools`，但未明确 `pm_query_state` 与 `pm_submit_step` 哪些免审、哪些走 `NanoApproval(gpt-6-luna)`。若 `pm_submit_step` 被未了解基准提交语义的审批模型误拒，将导致大量 `fallback_no_submit_steps`。
- **未修后果**：`hidden` 模式实验失真；`includeHaloMcpTools: false` 时 MCP 无法挂载或 `schedule_*` prompt 残留；`pm_submit_step` 审批策略不明确引发大面积提交被拒。
- **修订要求**：
  - 明确 `--clock-mode hidden` 的消息时间戳策略（例如按日锚定 `YYYY-MM-DDT00:00:00Z + stepIdx * 1000ms` 隐藏 `HH:MM` 而保持单调序，并在 README §5/§8 披露仅剩日期边界）；
  - 明确 `halo.ts` 中 `mountApps` 由 `params.appServer` 驱动而不受 `includeHaloMcpTools: false` 阻断、`disableScheduleTools: true` 的三处同步联动，以及 `pm_query_state` / `pm_submit_step` 的 `alwaysAllowTools` 策略（及 `includeHaloMcpTools: false` 时不混入 HALO 工具）。

#### `R1-W2` [WARNING] `halo-runtime.ts` 模型调用预算为全沙盒累计且计入审批调用，与 PM-Bench 80 步单沙盒单步预算冲突
- **位置**：`design.md`「现状分析」（L14）、「关键决策 #2, #3」（L63、L66）；对照 `packages/dsh-integration/src/evaluation/halo-runtime.ts`（L160–170、L307–311）。
- **证据**：
  - 与 `dolphinbench-runtime.ts`（L164–171、L425–428 按轮清零 `turnCalls` 且分离 `approvalCalls`）不同，`halo-runtime.ts` 的 `modelCalls` 在 `beginTurn` 中**从未重置**，且把所有非 `dreaming-*` 的请求（含 `NanoApproval` 的 `gpt-6-luna` / `nano-codex-*` 审核请求）统一计入 `modelCalls` 并对照 `turnCallLimit` 熔断。
  - PM-Bench 一周 7 天 80 步在单个沙盒内共执行 87+ 轮唤醒与审批调用，而 `design.md` L66 明确假设存在「单步预算」。
- **未修后果**：按单步预算调用 `beginTurn(stepLimit)` 会在第 2–3 步因累计调用数触顶直接抛 `HALO evaluation model-call budget exhausted` 中断整周运行；或被迫设极大总上限导致单步死循环失控。
- **修订要求**：在 `design.md` 明确 `halo-runtime.ts` 的预算扩展方案（例如在保留累计 `usage.modelCalls` 向后兼容 HALO 的前提下，支持 `beginTurn` 可选单步增量上限/单步计数器，并像 `dolphinbench-runtime.ts` 那样分离审批模型调用计数 `approvalUsage`）。

#### `R1-W3` [WARNING] 审查安排遗漏面向模型可见评测输入的 `agent-context-review`
- **位置**：`design.md`「本次审查安排」（L143–148）。
- **证据**：
  - 本 unit 虽然不改生产系统提示词或内置 Skills，但新增了完整的 PM-Bench 模型可见上下文链（周初规则与 `DAILY_TASK_HEADER_LINES`、种子 `ROLE.md`、每日 `start_instructions`、每步叙述 + 动作菜单、`pm_query_state`/`pm_submit_step` schema 与错误反馈、`hidden` 时钟脱敏、以及 `compact-stress` 换窗后 `<active-task-checklist>` 注入），且 Runbook L181 与 M1 退出标准明确要求读取 `audit/requests.jsonl` 验证。
  - 当前 `本次审查安排` 仅列出 `change-code-review`，未将 `agent-context-review` 纳入该审查编组以从真实出站请求正文（`audit/requests.jsonl`）验证模型视角清晰度、防泄密与换窗恢复注入。
- **未修后果**：实现审查可能只核对代码和测试断言，遗漏真实发给 LLM 的提示词冗余/歧义、`hidden` 模式时间戳泄漏或 `pm_submit_step` 菜单句柄引导不清等上下文缺陷。
- **修订要求**：在 `本次审查安排` 中为 `G1-eval-wiring-and-contract-review`（或新增聚焦上下文核查项）补充 `agent-context-review`，明确审查者需亲自读取冒烟切片的 `audit/requests.jsonl`（首轮周说明、`DAILY_TASK_HEADER_LINES`、MCP 工具 schema/返回、`hidden` 时钟边界与换窗后首步 `<active-task-checklist>`）。

---

### Recommendations

- **`R1-R1`**：`memory_one_off_audit`（`design.md` L130）扫描 `MEMORY.md` 主动性章节时，建议同时匹配中文标题 `## 主动性与介入偏好` 与规范允许的英文对等标题 `## Proactive & Intervention Preferences`（见 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md` L59），因为 PM-Bench 全英文语料下 Dreaming 可能输出英文章节名。
- **`R1-R2`**：单测覆盖建议明确纳入：① `--clock-mode hidden` 下消息 `event_time` 不泄漏步级 `HH:MM` 且 `schedule_*` 不可用；② `evals/halo` 的 `advanceLogicalClock` 经 `EvaluationChat` 端到端自动收口历史日期 `event_cue` 等待任务的回归测试；③ `fallback_no_submit_steps` 在保留当步 `pm_query_state` 计数且不抄真值 `due_now` 下的 `score_log` 闭环测试。
- **`R1-R3`**：`design.md` L156 写到“发一次轻量提醒或记录 `fallback_no_submit_steps` 后按空动作推进”，建议收敛为单一确定性策略（如“每步未提交最多追问 1 次轻量提醒，仍未提交则记入 `fallback_no_submit_steps` 并以 `{choice: "A", task_ids: []}` 推进”），避免实现阶段出现二义性。

### Author Resolutions (Round 1)

- `R1-C1`: Fixed in `design.md` — aligned `actions.jsonl` record schema strictly to upstream `pm_bench.py` (`state_queries`, `check_time`), and defined deterministic `sliced_scenario` construction for `--days` / `--max-steps` slices before calling `pm_bench.score_log()`.
- `R1-C2`: Fixed in `design.md` — explicitly wired `EvaluationChat` with `taskRuntimeHooks.validateWait` (widened return type to `TaskWaitInspection`, delegating to `taskExecution.inspect`) and `onGatewayFrame` (forwarding `task.execution.changed` to `taskExecution.changed(agentId, false)`) in both `evals/halo/service.ts` and `evals/pmbench/service.ts`.
- `R1-C3`: Fixed in `design.md` — corrected file path to `apps/im-server/src/context.ts`, propagated `now?: () => number` through `TaskExecutionHooks` (automatically inherited by all 4 internal `new TaskGraphService` calls), enumerated all remaining wall-clock call sites in `task-graphs.ts` (L736, L917, L970, L1247, L1321, L1468) and `evaluation.ts`, and preserved production clock guard in `gateway.ts` when `ctx.now === undefined`.
- `R1-C4`: Fixed in `design.md` — specified the isolated `sandboxDir/pm-state/` atomic JSON control/state protocol (`haloStateDir`-guarded outside workspace) between `service.ts` and `mcp_server.py`, and added week-start delivery of `DAILY_TASK_HEADER_LINES` (covering all 28/83 regular daily tasks).
- `R1-W1`: Fixed in `design.md` — anchored `--clock-mode hidden` owner message timestamps to day-start monotonic seconds (`YYYY-MM-DDT00:00:00Z + (stepIdx + 1) * 1000ms`) so `inbox` `event_time` never leaks `HH:MM`; decoupled `mountApps` from `includeHaloMcpTools: false`; synced `disableScheduleTools: true` across `features.cron_scheduling`, `toolAllowlist`, and `halo-runtime.ts` `allowedProductTools`; explicitly set `pm_query_state` and `pm_submit_step` in `extraAlwaysAllowTools`.
- `R1-W2`: Fixed in `design.md` — added per-turn `turnModelCalls` (`beginTurn(maxModelCalls, { resetTurn })`) and separated `approvalUsage` in `halo-runtime.ts` while preserving cumulative `usage.modelCalls` for HALO backwards compatibility.
- `R1-W3`: Fixed in `design.md` — added `agent-context-review` into review group `G1-eval-wiring-and-context-review` and projected `audit/requests.jsonl` inspection into Runbook and M1 exit criteria.
- `R1-R1` / `R1-R2` / `R1-R3`: All 3 recommendations adopted (bilingual `MEMORY.md` proactive heading match, expanded deterministic unit test coverage, and single deterministic fallback policy: max 1 reminder then empty-action fallback preserving `state_queries`).


---

## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`b6d1b96d-eac7-48aa-bff5-2b6f887da630`)
- **Review target**: `docs/changes/feat-889-pmbench-prospective-eval/design.md` (relative to Round 1)
- **review_mode**: `delta`
- **mode_reason**: Round 2 targeted verification of all 7 Round 1 findings (`R1-C1`–`R1-C4`, `R1-W1`–`R1-W3`), 3 adopted recommendations (`R1-R1`–`R1-R3`), and bounded ripple effects across `apps/im-server`, `packages/dsh-integration`, `evals/halo`, `evals/pmbench`, review arrangement, Runbook, and Milestones; `spec.md`, five-platform parity matrix, and `no spec delta` were unchanged.
- **started_at**: `2026-12-08T02:25:46+09:00`
- **completed_at**: `2026-12-08T02:26:22+09:00`
- **duration**: `36s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING` (plus `1 Recommendation`).

---

### Coverage 与证据

- **本轮变更与波及面核查（delta）**：
  - 核对 `design.md` 修订后的全部接口契约、时序图、决策说明、审查安排、Runbook 与 Milestone M1 退出标准（L13–18、L32、L41–56、L63–84、L90–160、L171–220）。
  - 对照上游 `pm_bench.py`（`build_updates_by_day` L260–276、`score_day` L2266–2583、`score_log` L2586–2652）验证 `sliced_scenario` 切片裁剪逻辑安全：`target_day not in updates` 分支会跳过未纳入天数，且 `len(actions) == len(steps)` 在整天和 `partial_day` 切片下均可正常通过；`state_queries` / `check_time` 字段完全对齐 `get_action_state_query_counts`（L2229–2250）。
  - 对照 `apps/im-server/src/{context.ts,evaluation.ts,task-graphs.ts,gateway.ts}` 与 `evals/halo/service.ts` 验证：通过 `TaskExecutionHooks.now` 注入（`gateway.ts` L80 透传 `ctx.now`）可被 `task-graphs.ts` 内全部 4 处子实例自动继承，且 `evals/halo/service.ts` 中 `EvaluationChat` 回调（`validateWait`、`onGatewayFrame`）为延迟调用，可通过外层 closure 安全绑定后构造的 `taskExecution`（与现有 `globalAgent` 模式一致）。
  - 对照 `packages/dsh-integration/src/evaluation/{halo.ts,halo-runtime.ts}` 验证：`beginTurn(maxModelCalls, { resetTurn?: boolean })` 在缺省 `resetTurn` 时完全向后兼容 `evals/halo/service.ts` L1118；`includeHaloMcpTools: false` 与 `mountApps` 解耦且 `disableScheduleTools: true` 覆盖 `features.cron_scheduling`、`toolAllowlist`、`halo-runtime.ts` 三处联动。
  - 运行 `./scripts/docs-check` 实测通过（`245 maintained Markdown sources, 75 required routes`）。
- **未受影响项（`retained_from: Round 1`）**：
  - `spec.md` 需求范围与验收场景、`## 五端对齐矩阵`（5 行 `platform-exempt` 经 `docs-check` 复验仍通过）、`no spec delta` 判定、`test_runtime_dependency_contract.py` 架构红线与 `test_eval_suite_readme_contract.py` 9 节契约基线，均未发生实质变化，沿用 Round 1 核验结论。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验依据 | 状态 |
|---|---|---|---|
| `R1-C1` | 对齐上游 `state_queries` / `check_time` 字段，并在 `run.py` 增加 `sliced_scenario` 裁剪逻辑与 `slice_scope` 标注 | `design.md` L16、L52、L76–77、L137、L145–149、L220；对照 `pm_bench.py` L2176–2250 & L2350–2652 核实完全兼容 | `closed` |
| `R1-C2` | 在 `evals/halo/service.ts` 与 `evals/pmbench/service.ts` 为 `EvaluationChat` 补齐 `taskRuntimeHooks.validateWait`（扩展返回类型兼容 `TaskWaitInspection`）与 `onGatewayFrame`（转发 `task.execution.changed` → `taskExecution.changed(agentId, false)`） | `design.md` L13、L15、L46、L84、L220；对照 `apps/node/src/main.ts` L473/L735 与 `task-execution.ts` L93–102/L215–238 核实闭环 | `closed` |
| `R1-C3` | 更正路径为 `apps/im-server/src/context.ts`，通过 `TaskExecutionHooks.now` 注入并覆盖 `task-graphs.ts` 全部墙上时钟落点（含 L736/L917/L970/L1247/L1321/L1468）及 `evaluation.ts` 默认时间，同时保留 `gateway.ts` 生产守卫 | `design.md` L13、L84、L175、L220；对照 `context.ts`、`task-graphs.ts`、`gateway.ts` L680–685 与 `evaluation.ts` 逐点核实无遗漏 | `closed` |
| `R1-C4` | 明确 `sandboxDir/pm-state/`（workspace 外 + `haloStateDir` 禁读）原子 JSON 控制/状态协议（`--serve` + `--prepare-day`/`--prepare-step`/`--step-status`/`--commit-fallback`），补入周初 `DAILY_TASK_HEADER_LINES` 投递与单一确定性兜底策略 | `design.md` L16、L32、L48、L69–75、L94–130、L140–149、L184；确认覆盖 28/83 固定日常任务与跨进程状态同步 | `closed` |
| `R1-W1` | `--clock-mode hidden` 固定消息时间戳为当日零点单调秒序以消除 `inbox` `event_time` 步时泄漏；`mountApps` 与 `includeHaloMcpTools: false` 解耦；`disableScheduleTools: true` 三处同步联动；明确 `pm_query_state`/`pm_submit_step` 加入 `extraAlwaysAllowTools` | `design.md` L14、L65–66、L72、L81、L112、L186、L220；对照 `inbox.ts` L673、`halo.ts` L289/L304/L334/L428、`halo-runtime.ts` L231–236 核实完整收口 | `closed` |
| `R1-W2` | `halo-runtime.ts` 增加可按轮清零的 `turnModelCalls`（`beginTurn(maxModelCalls, { resetTurn })`）并分离 `approvalUsage`，同时保留累计 `usage.modelCalls` 兼容 HALO | `design.md` L14、L67、L159、L220；与 `halo-runtime.ts` L160–170/L307–311 及 `evals/halo/service.ts` L1118 向后兼容 | `closed` |
| `R1-W3` | 在 `G1-eval-wiring-and-context-review` 合并纳入 `agent-context-review`，并在 Runbook 与 M1 退出标准明确要求亲自读取 `audit/requests.jsonl` 原件核查 | `design.md` L175、L209、L220；审查目标、能力与证据方法闭环 | `closed` |

---

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations

- **`R2-R1`**：实现 `evals/pmbench/mcp_server.py --serve` 时，每次处理 `pm_query_state` / `pm_submit_step` 均应从 `pm-state/state.json` 即时读取最新状态并在修改后原子 `os.replace` 落盘，不要在长驻进程内存里缓存跨步的 `day_idx`/`step_idx` 或 `day_task_states`，确保与 `service.ts` 调用 `--prepare-day` / `--prepare-step` / `--commit-fallback` 时的状态严格一致。
