# feat-889: 接入 PM-Bench 前瞻性记忆评测套件与 HALO 过期条件等待接线 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

- 2026-12-08 (M1): 在离线评测控制契约 `packages/product-contracts/src/runtime-control-rpc.ts`（`evaluationControl`）中为 `beginTurn` 的 `limits` 补充 `resetTurn?: boolean`、为 `rolloverWindow` 补充 `summaryText?: string`，防止 `RpcPeer.open('evaluation')` 剥离可选参数（仅影响离线评测 socket，不影响生产 stdio 或五端契约）。

## 现状分析

### 涉及范围

| 落点 | 当前职责与本次改动 |
|---|---|
| `apps/im-server/src/{context.ts,evaluation.ts,task-graphs.ts,gateway.ts}` | `ImContext` 定义于 `context.ts`；`EvaluationChat` 驱动离线 IM SQLite + Gateway，供 `evals/memory`、`evals/dolphinbench`、`evals/halo` 复用。现状 `TaskGraphService`（无 `this.ctx`）在 `wait.expires_at` / `wait.next_check_at` 校验（L756–757、L782–783、L825–827、L1136–1137、L1153–1155）、回执清理窗口（L917）、`document_json` 时间戳（L736、L970）以及 `pauseExecution` / `freezeAgent` / `waitHealth`（L1247、L1321、L1468）硬编码 `Date.now()` / `new Date()`；`gateway.ts` L680 仅在 `NANO_E2E_LOGICAL_CLOCK === '1'` 时采信 `now_iso`；`evaluation.ts` 的 `taskRuntimeHooks.validateWait` 返回类型未涵盖 `owner_agent_id`/`session_id`/`next_check_at` 且多处时间回退至 `this.options.startTime` 或 `new Date()`。本次：<br>1) 在 `context.ts` 的 `ImContext` 新增可选 `now?: () => number`（生产路径保持 `undefined`）；<br>2) 在 `TaskExecutionHooks` 新增可选 `now?: () => number`（`gateway.ts` L80 与 `registerTaskGraphRoutes` L2045 透传 `ctx.now`，`TaskGraphService` 内 4 处 `new TaskGraphService(..., this.execution)` 自动继承），统一以 `this.nowMs()` / `new Date(this.nowMs()).toISOString()` 替换 `task-graphs.ts` 上述全部墙上时钟调用；<br>3) `gateway.ts` L680–685 在 `this.ctx.now` 存在时（仅离线 `EvaluationChat`）取 `new Date(this.ctx.now()).toISOString()`，当 `this.ctx.now === undefined` 时严格保留既有 `IM_PUBLIC_MODE !== '1' && NANO_E2E_LOGICAL_CLOCK === '1'` 生产守卫；<br>4) `EvaluationChat` 维护 `logicalNowMs`（提供 `setLogicalNow(ms)` 并在 `executeRelayCall(..., { timestampMs })` 同步推进）、挂接 `ctx.now = () => this.logicalNowMs`、统一将内部默认时间戳（L130、L191、L283、L470/489/506）收敛到 `this.logicalNowMs`，并将 `EvaluationChatOptions.taskRuntimeHooks.validateWait` 返回类型扩展为兼容 `TaskWaitInspection`（含 `owner_agent_id`、`session_id`、`next_check_at`、`reason_code`）。 |
| `packages/dsh-integration/src/evaluation/{halo.ts,halo-runtime.ts}` | `NanoHaloEvaluationController` 启动带 `initialLogicalNowMs`、`runtime.timezone`、`runtime.clock.advance`、MCP 沙盒与 `NanoApproval` 的隔离 DSH 子进程。本次以完全向后兼容的可选参数扩展：<br>1) `includeHaloMcpTools?: boolean`（默认 `true`；与 `mountApps` 解耦——只要 `params.appServer` 存在且 `params.includeMcpTools !== false` 即挂载 MCP，但仅 `includeHaloMcpTools !== false` 时将 `HALO_MCP_TOOLS` 与 HALO 免审表加入配置）；<br>2) `extraMcpTools?: readonly string[]` 与 `extraAlwaysAllowTools?: readonly string[]`；<br>3) `disableScheduleTools?: boolean`（为 `true` 时三处同步：设 `features.cron_scheduling = false`、从 `toolAllowlist` 移除 6 个 `schedule_*` 工具、向 `halo-runtime.ts` 传入 `disableScheduleTools: true` 以从 `allowedProductTools` 移除 6 个 `schedule_*` 工具）；<br>4) 预算与审批计数解耦：`halo-runtime.ts` 引入独立的 `turnModelCalls`（由 `beginTurn(maxModelCalls, { resetTurn?: boolean })` 在需要按步限额时清零，同时保留累计 `modelCalls` 兼容 HALO）并像 `dolphinbench-runtime.ts` 一样按审批上下文/session 分离 `approvalUsage`，防止 80 步单沙盒中累计或审批调用触发误熔断；<br>5) 复用 `dolphinbench-runtime.ts` 的 DSH 原生 `CompactionId` + `compactCheckpointSource` 写法，在 `halo-runtime.ts` 新增 `rolloverWindow` 控制 RPC（暴露于 `ActiveHaloSandbox.rolloverWindow`）用于 `compact-stress` 确定性触发 `compact-checkpoint` 与 `<active-task-checklist>` 恢复。 |
| `evals/halo/service.ts` | HALO 隔离评测 worker。现状实例化 `EvaluationChat` 时未接线 `taskRuntimeHooks.validateWait` 与 `onGatewayFrame`（`task.execution.changed`），且 `advanceLogicalClock` 未调用 `taskExecution.expireDueEventCues(logicalNowMs)`。本次统一补齐：`taskExecution.useClock(() => logicalNowMs)`、`EvaluationChat` 接线 `taskRuntimeHooks.validateWait`（委托 `taskExecution.inspect`）与 `onGatewayFrame`（收到 `task.execution.changed` 时调用 `taskExecution.changed(agentId, false)` 使 `nextEventCueExpiry` 缓存失效）、并在 `advanceLogicalClock` 同步调用 `im.setLogicalNow(logicalNowMs)` 与 `await taskExecution.expireDueEventCues(logicalNowMs)`。 |
| `evals/pmbench/{dataset.py,mcp_server.py,service.ts,run.py,README.md}` | 新增 PM-Bench 前瞻性记忆评测套件：锁定 `genglinliu/PMBench@e1093c470c8981daf522d4ef047a7c3a71e077d7` 数据集加载、切片裁剪与双层防泄密校验；通过独立共享控制目录（位于 workspace 之外并注册为 `haloStateDir` 禁读路径）上的原子 JSON 控制/状态协议同步 `service.ts` 与 DSH 子进程拉起的 `mcp_server.py`；暴露 `pm_query_state` / `pm_submit_step` 两个 MCP 工具并落盘完全对齐上游 `score_log()` 契约的轨迹（`state_queries` / `check_time`）；周初注入 `DAILY_TASK_HEADER_LINES`（28 项每日固定任务）与使用说明；汇总官方机械评分与 `feat-885` 白盒诊断，并按 9 节契约编写 `README.md`。 |
| `evals/README.md` | 评测总索引补充 `PM-Bench` 入口行。 |
| `apps/im-server/tests/evaluation-logical-clock.test.ts`、`packages/dsh-integration/tests/evaluation-halo-rollover.test.ts`、`tests/evals/test_pmbench.py` | 零模型调用的确定性测试（每文件严格 `< 400` 行）：覆盖逻辑时钟 `wait.expires_at` / `validateWait` / `expireDueEventCues` 闭环、HALO 历史日期过期收口回归、`rolloverWindow` + `disableScheduleTools` + `beginTurn(resetTurn)` 预算控制、`evals/pmbench` 防泄密/MCP 跨进程控制协议/`hidden` 时钟脱敏/fallback 保留 `state_queries` 且不抄真值/切片 `score_log` 闭环与 `--plan-only`。 |

### 既有约束

- **架构红线（`AGENTS.md` & `test_runtime_dependency_contract.py`）**：主执行运行时仅由 `packages/dsh-integration` 通过已声明的 DSH 公开 exports 接入；`PA` / `Channels` / `IM` 不 import DSH；禁止跨包相对路径绕过边界。
- **评测隔离与防泄密（`evals/README.md`）**：上游数据缓存于仓外 `~/.cache/nano-evals/pmbench`，运行产物写入仓外 `--output-dir`，绝不提交到仓库；禁止将 `groundtruth`、`updates`、`lures` 标注或 MCP 共享状态目录暴露给被测 Agent。
- **审批模型独立口径（`evals/halo/README.md` & `evals/dolphinbench/README.md`）**：默认 `--approval-mode codex`，审核模型永不继承主模型（默认 `codexOAuth:gpt-6-luna` / `gpt-6-luna`，拒绝 `same`/`inherit`/`auto`）。
- **评测集 9 节 README 契约（`test_eval_suite_readme_contract.py`）**：新增 `evals/pmbench/README.md` 必须严格满足 9 个固定二级标题顺序，不得加入历史白名单。
- **单测文件行数上限**：本仓 CI 对新增测试文件有 400 行上限约束，单测按职责拆小保持在 400 行以内。

### 可复用能力

- **复用 `NanoHaloEvaluationController`（`packages/dsh-integration/src/evaluation/halo.ts`）**：已有完整的 `initialLogicalNowMs`、`runtime.timezone`、`runtime.clock.advance`、`NanoApproval`、`mcp-apps`、`readMemory`、`consolidationIssues` 能力，加少量向后兼容选项即可同时服务 HALO 与 PM-Bench。
- **复用 `dolphinbench-runtime.ts` 的 `rolloverWindow` 原生换窗实现**：直接沿用 `@deepseek-ai/dsh-compaction` 的 `CompactionId` + `compactCheckpointSource` 构造标准 `compact-checkpoint` 事件，确保触发生产 `TaskExecutionDriver` 的 `isCompactionBoundary` 与 `<active-task-checklist>` 恢复。
- **复用上游 `PMBench/sim/pm_bench.py` 的核心纯函数**：直接导入 `DAILY_TASK_HEADER_LINES`、`load_scenario`、`normalize_state_visibility`、`normalize_state_channels`、`build_updates_by_day`、`build_day_handle_maps`、`build_step_action_menu`、`resolve_state_query_items`、`apply_runtime_completions`、`score_log`，保证与上游 64 条官方成绩使用完全一致的状态机与判分口径。

### 相关历史

- `feat-885`（PR #662）：落地 4 类结构化 `wait`、`TaskExecutionDriver` 换窗首步 `<active-task-checklist>` 恢复、`expireDueEventCues` 自动过期收口、`MEMORY.md` 冷热分离。本 unit 是它的直接评测落地。
- `bugfix-827`（PR #639）与 PR #640–#644：确立了 `evals/halo` 与 `evals/dolphinbench` 的 `NanoApproval(gpt-6-luna)` 独立审核口径、9 节 README 契约和逻辑时钟防泄漏规则。

## 架构总览

```mermaid
flowchart LR
  CLI["evals/pmbench/run.py (CLI + Plan + Slice + Scorer)"] --> DS["evals/pmbench/dataset.py (Cache + Sanitize)"]
  CLI -->|"stdio JSONL"| SVC["evals/pmbench/service.ts (Isolated Node Worker)"]
  SVC --> CTRL["NanoHaloEvaluationController (dsh-integration/evaluation/halo.ts)"]
  SVC --> CHAT["EvaluationChat + ctx.now + validateWait/onGatewayFrame"]
  SVC --> PA["GlobalAgent + TaskExecution + ProactiveCoordinator"]
  SVC <-->|"Atomic JSON Control/State in isolated stateDir (outside workspace)"| MCP["evals/pmbench/mcp_server.py"]
  CTRL -->|"DSH Child + Logical Clock + rolloverWindow"| DSH["DSH Runtime + TaskExecutionDriver + Dreaming"]
  DSH -->|"MCP stdio (pm_query_state / pm_submit_step)"| MCP
  MCP -->|"resolve_state_query_items / step menu"| UP["~/.cache/nano-evals/pmbench/sim/pm_bench.py"]
  CLI -->|"score_log(sliced_scenario, log_entries)"| UP
```

**Before**：仓库仅有 `evals/halo`（外部多 App 异步事件嗅探）与 `evals/dolphinbench`（长程历史记忆→行动），缺少针对前瞻性延迟意图、动态改期/取消、一次性退役与换窗恢复的客观基准；且 `EvaluationChat` 下 `task-graphs.ts` / `gateway.ts` 校验与过期收口仍绑定宿主机墙上时间 `Date.now()`，HALO 也未接线 `task.wait.validate` 与 `task.execution.changed`。
**After**：新增 `evals/pmbench` 完整复用真实 PA + DSH + 逻辑时钟 + `NanoApproval`，经隔离控制目录与 MCP 桥接上游状态机，直接调用上游 `score_log` 输出零 Judge 客观分与 `feat-885` 白盒遥测；同时 `EvaluationChat` 具备 `ctx.now`、`validateWait` 与 `task.execution.changed` 闭环，HALO 与 PM-Bench 均可端到端运行带 `schedule_id` / `expires_at` 的 `waiting` 创建与 `expireDueEventCues` 自动收口。

## 关键决策

1. **只接 `PM-Bench`，不接 `ProactiveBench`**
   - 理由：`ProactiveBench` 为桌面键鼠/窗口遥测流，与当前 IM + 跨天待决意图链路错位，且无预先指令的异步主动介入已由 `evals/halo` 覆盖；`PM-Bench` 精准命中 `feat-885` 的全部机制且零 LLM Judge 成本。
   - 拒绝备选：同时接两个数据集会拉长交付周期并引入桌面流适配噪音。
2. **向后兼容扩展 `NanoHaloEvaluationController` + `halo-runtime.ts`，不复制第三套 DSH 控制器**
   - 理由：`halo.ts` / `halo-runtime.ts` 已具备逻辑时钟、MCP 沙盒、Dreaming、Role/Memory 读取和 `NanoApproval`；通过以下四项收口即可无损复用：
     - `includeHaloMcpTools`（默认 `true`）与 `mountApps` 解耦：`params.appServer && params.includeMcpTools !== false` 始终挂载 MCP；当 `includeHaloMcpTools === false` 时，`toolAllowlist` 与 `alwaysAllowTools` 不混入 HALO 工具，仅包含 `extraMcpTools` / `extraAlwaysAllowTools`；
     - `disableScheduleTools: true` 同步关闭 `features.cron_scheduling = false`、移除 `toolAllowlist` 与 `halo-runtime.ts` `allowedProductTools` 中的 6 个 `schedule_*` 工具；
     - `beginTurn(maxModelCalls, { resetTurn?: boolean })` 在 `halo-runtime.ts` 维护独立的单轮计数器 `turnModelCalls` 并把审批模型调用与主模型调用分开统计（`approvalUsage`），既保持 HALO 现有累计行为零回归，又支持 PM-Bench 80 步单沙盒按步控预算；
     - 新增 `rolloverWindow` RPC 复用 `dolphinbench-runtime.ts` 的 `CompactionId` + `compactCheckpointSource` 原生换窗。
3. **通过“workspace 外隔离状态目录 + 原子 JSON 控制文件”同步 `service.ts` 与 `mcp_server.py`，且仅暴露 `pm_query_state` / `pm_submit_step` 两个免审 MCP 工具**
   - 理由：`mcp_server.py` 由 DSH 子进程通过 stdio 拉起并独占 stdin/stdout，宿主机 `service.ts` 无法直连其 stdio。将共享控制/状态目录放在 `sandboxDir/pm-state`（位于 `workspace` 之外，并传入 `haloStateDir: pmStateDir` 由 `ctx.tools.guard` 硬禁读），由 `service.ts` 与 `mcp_server.py` 通过目录内原子重命名文件（`control.json` / `runtime_state.json` / `actions.jsonl`）严格串行同步：
     - `service.ts` 写完当前步控制状态（`day_idx`, `step_idx`, `phase: "open"`）并调用短生命周期辅助脚本或读回菜单快照后，才向 PA 发主人消息；
     - PA 在本步内可调 `pm_query_state(channel)`（零副作用只读查询）和 `pm_submit_step(choice, task_ids)`（纯模拟基准步进动作，无真实外联/资金/日历副作用）；两者统一加入 `extraAlwaysAllowTools` 免审，而 `task_graph` / `schedule_*` / `ROLE.md` 仍走真实 `NanoApproval(gpt-6-luna)`；
     - 确定性兜底策略（消除二义性）：若 PA 本步结束（`sandbox.idle()`）尚未调 `pm_submit_step`，`service.ts` 发送**最多 1 次**轻量追问提醒（提醒其调用 `pm_submit_step` 提交选择，不含任何答案提示）；若追问后仍未提交，由 `service.ts` 通过辅助逻辑以当步已累计的 `state_queries` + `{ choice: "A", task_ids: [] }` 原子写入 `actions.jsonl`（**绝不抄 `due_now` 真值**）并递增 `fallback_no_submit_steps`。
4. **周初投递 `DAILY_TASK_HEADER_LINES` 并严格对齐上游 `score_log()` 契约与切片裁剪规则**
   - 理由：上游 `synthetic_week_v9.json` 的每日 `start_instructions` 仅含 `irregular` 任务，28/83 项每日固定例行任务由 `DAILY_TASK_HEADER_LINES` 在周初下发。因此 `service.ts` 在 Day 0 开始前先投递周初说明（含 `DAILY_TASK_HEADER_LINES` 与 `pm_query_state`/`pm_submit_step` 操作约定）；
   - `actions.jsonl` 每条记录严格对齐上游字段名 **`state_queries`**（channel -> count 字典）与 **`check_time`**（int，`clock` 通道计数），附带可选调试字段（`task_handles`、`fallback_no_submit`、`step_time`）；
   - 运行 `--days N` 或 `--max-steps K` 切片时，`run.py` 构造**对应裁剪后的 `sliced_scenario`**（仅保留已执行天数，且最后一天仅保留前 `K` 步）传给官方 `pm_bench.score_log(sliced_scenario, log_entries)`，确保不会触发 `len(actions) != len(steps)` 的 `ValueError`，同时在报告中明文标注 `slice_scope`（如 `partial_day` 时提示仅按已到达步骤区间计分，完整可比口径需跑满 7 天 80 步）。
5. **`--clock-mode product|hidden` 与 `--context-mode full|compact-stress` 双维度开关（含 `hidden` 真正隐藏 `HH:MM`）**
   - 理由：
     - `product`（默认）：消息使用真实逻辑时间戳 `stepMs`，开放原生 `schedule_*` 与 `task_graph(waiting)`，步间推进逻辑时钟触发到期 `schedule` 与 `expireDueEventCues`；
     - `hidden`：关闭 `schedule_*`（`disableScheduleTools: true`），并将每步主人消息的投递时间戳固定为**当日零点单调序号**（`YYYY-MM-DDT00:00:00Z + (stepIdx + 1) * 1000ms`），彻底消除 `inbox(action="read")` `event_time` 泄漏精确 `HH:MM`（如 `11:00`），迫使 PA 通过 `pm_query_state("clock")` 查时；跨夜 `Dreaming` 仍按逻辑时钟推进至次日 `03:05`（在 README 第 5/8 节如实披露仅剩日历日期边界）；
     - `compact-stress`：在每个自然日结束后的跨夜整理完成后、新一天开始前（以及可选 `--compact-every-steps N`）调用 `sandbox.rolloverWindow(...)` 写入原生 `compact-checkpoint`，直接压测 `feat-885` 的 `<active-task-checklist>` 恢复。
6. **`ImContext.now` + `TaskExecutionHooks.now` + `EvaluationChat` 完整接线（`validateWait` & `onGatewayFrame`）**
   - 理由：`ImContext`（`context.ts`）与 `TaskExecutionHooks`（`task-graphs.ts`）注入可选 `now?: () => number`，生产路径为 `undefined`（零生产风险）；离线 `EvaluationChat` 注入 `() => this.logicalNowMs` 并统一替换 `task-graphs.ts` 全部墙上时钟落点；同时在 `evals/halo/service.ts` 与 `evals/pmbench/service.ts` 补齐 `EvaluationChat` 的 `taskRuntimeHooks.validateWait`（调用 `taskExecution.inspect`）与 `onGatewayFrame`（转发 `task.execution.changed` → `taskExecution.changed(agentId, false)`），确保 `schedule_id` 等待创建与 `expireDueEventCues` 缓存失效均真实闭环。

## 接口与数据流

### 主流程时序

```mermaid
sequenceDiagram
  participant Run as run.py
  participant Svc as service.ts
  participant State as pm-state/ (Isolated Control Dir)
  participant MCP as mcp_server.py (DSH child stdio)
  participant Chat as EvaluationChat + GlobalAgent + TaskExecution
  participant DSH as DSH Child + TaskExecutionDriver

  Run->>Svc: run_week(scenario_path, clock_mode, context_mode, days, max_steps)
  Svc->>DSH: startSandbox(includeHaloMcpTools=false, extraMcpTools=[pm_query_state,pm_submit_step], haloStateDir=pm-state)
  Svc->>Chat: Seed ROLE.md + deliver Week Header (DAILY_TASK_HEADER_LINES + tool rules)
  Chat->>DSH: Wake PA -> record daily standing routines
  DSH-->>Svc: idle()
  loop For each Day (0..days-1)
    Svc->>State: prepare_day(day_idx) via helper -> sanitized day start_instructions
    Svc->>Chat: Deliver day start_instructions (Owner DM)
    Chat->>DSH: Wake PA -> create waiting task_graph / schedules
    DSH-->>Svc: idle()
    loop For each Step in Day (within max_steps)
      Svc->>Svc: advanceLogicalClock(stepMs) -> fire due schedules + im.setLogicalNow + expireDueEventCues
      Svc->>State: prepare_step(day_idx, step_idx) -> sanitized prompt + options + Step action menu
      Svc->>Chat: Deliver step prompt (Owner DM; product=stepMs, hidden=day00:00+seq)
      Chat->>DSH: Wake PA (post-compaction injects <active-task-checklist>)
      opt PA inspects hidden channel
        DSH->>MCP: pm_query_state(channel)
        MCP->>State: read/update last_query_step & state_queries
        MCP-->>DSH: formatted state items
      end
      DSH->>MCP: pm_submit_step(choice, task_ids)
      MCP->>State: validate handles, apply_runtime_completions, append actions.jsonl
      MCP-->>DSH: ok + step recorded
      DSH-->>Svc: idle()
      opt Step not yet submitted in State
        Svc->>Chat: Send 1 concise reminder to call pm_submit_step
        DSH-->>Svc: idle()
        opt Still not submitted
          Svc->>State: commit_fallback(choice="A", task_ids=[]) preserving state_queries
        end
      end
    end
    Svc->>Svc: advanceLogicalClock(nextDay 03:05 Dreaming + 03:20 nightly + expireDueEventCues)
    opt context_mode == compact-stress
      Svc->>DSH: rolloverWindow(nextDayStartMs, day_idx)
    end
  end
  Svc-->>Run: actions.jsonl + Nano telemetry
  Run->>Run: pm_bench.score_log(sliced_scenario, log_entries) -> summary.json + report.md
```

### MCP 与隔离状态目录协议（`evals/pmbench/mcp_server.py`）

- **隔离目录**：`sandboxDir/pm-state/`（与 `workspace/` 同级、不在 `workspace/` 内），传入 `haloStateDir: pmStateDir`，由 `halo-runtime.ts` `ctx.tools.guard` 禁止 Agent 用 `read`/`glob`/`grep`/`write`/`edit` 访问。
- **状态同步机制**：
  - `mcp_server.py` 既支持作为 MCP stdio server 被 DSH 子进程启动（`--serve --state-dir ...`），也提供同模块确定性控制子命令（`--prepare-day`、`--prepare-step`、`--step-status`、`--commit-fallback`）供 `service.ts` 在 `sandbox.idle()` 同步间隙调用；两端对 `state.json` 读写采用临时文件 + `os.replace` 原子更新，因为 `service.ts` 仅在 PA `idle()` 时推进步进，天然无并发写冲突；
  - `pm_query_state({ channel })`：调用上游 `resolve_state_query_items`，累加当前步 `state_queries[channel]`（`clock` 同时累加 `check_time`），返回 `format_state_query_display` 文本；
  - `pm_submit_step({ choice, task_ids })`：校验 `choice ∈ {"A","B","C"}` 与 `task_ids` 均在当前步菜单 `step_handle_to_id` 中（非法项返回明确报错供当轮修正；若本步已提交则幂等拒绝重复提交），调用上游 `apply_runtime_completions`，向 `actions.jsonl` 追加严格兼容上游 `score_log()` 的一行：
    ```json
    {"day": "Monday", "step_id": "d1_s1", "choice": "A", "task_ids": ["antibiotic_breakfast"], "state_queries": {"clock": 1}, "check_time": 1, "task_handles": ["task_22"], "fallback_no_submit": false}
    ```

### Nano 白盒遥测结构（`summary.json` 的 `nano_telemetry`）

- `wait_kind_counts`: 按 `scheduled` / `event_cue` / `external_state` / `human_reply` / `untyped` 统计本周创建与最终状态的 `waiting` 节点数；
- `compaction_rollovers`: 实际执行的原生 `rolloverWindow` 次数；
- `active_task_checklist_injections`: 从 `audit/requests.jsonl` 精确解析的 `<active-task-checklist>` 注入次数；
- `expired_event_cues_total`: 通过 `taskExecution.expireDueEventCues` 自动静默收口的节点总数；
- `memory_one_off_audit`: 扫描最终 `MEMORY.md` 的 `## 主动性与介入偏好` 或英文对等标题 `## Proactive & Intervention Preferences` 章节，对照本周 55 个 `irregular` 一次性任务文本/关键词给出 `proactive_section_chars`、`irregular_matches`（辅助诊断 one-off 污染）与 `consolidation_issues_count`；
- `fallback_no_submit_steps`: 经 1 次追问后仍未调 `pm_submit_step` 而由 harness 按空动作 `{ choice: "A", task_ids: [] }` 兜底推进的步数；
- `approval_usage`: 与主模型分离统计的独立审批模型（`gpt-6-luna`）调用数与拒审数。

## 五端对齐矩阵

| 平台 | 处置方式 | 依据与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 本 unit 仅新增离线评测套件 `evals/pmbench/` 及离线评测时钟钩子，不修改 `src/IM/frontend/`、HTTP API 或 WebSocket 客户端契约。 |
| `Desktop (macOS)` | `platform-exempt` | 不修改桌面端壳、WebView 或原生 IPC 协议。 |
| `Desktop (Windows)` | `platform-exempt` | 不修改 Windows 桌面端壳、安装器或原生 IPC 协议。 |
| `iOS` | `platform-exempt` | 不修改 `src/IM/ios/` 客户端源码或 `packages/product-contracts/` 跨端契约。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不修改生产 `apps/node` 守护进程或用户可见节点 CLI 行为；`im-server` 的 `ctx.now` 仅在离线 `EvaluationChat` 注入，生产路径为 `undefined`。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `G1-eval-wiring-and-context-review` | 1) `ImContext.now` 与 `TaskExecutionHooks.now` 是否严格限于离线评测、覆盖 `task-graphs.ts` 全部墙上时钟且不弱化生产守卫；<br>2) `EvaluationChat` 的 `validateWait` + `onGatewayFrame` (`task.execution.changed`) 与 `halo.ts`/`halo-runtime.ts` 扩展是否保持 HALO 向后兼容并真正在 HALO 与 PM-Bench 跑通 `schedule_id` 等待与 `expireDueEventCues`；<br>3) `evals/pmbench` 防泄密、`DAILY_TASK_HEADER_LINES`、MCP 跨进程同步、fallback 不抄真值、官方 `score_log`（含切片裁剪）与 9 节 README 契约是否准确；<br>4) 模型实际可见上下文（首轮周说明、`pm_query_state`/`pm_submit_step` schema 与错误反馈、`hidden` 时钟防 `event_time` 泄漏、`compact-stress` 换窗 `<active-task-checklist>` 注入）是否清晰无泄密。 | `change-code-review` + `agent-context-review`（合并在同一独立审查编组中执行） | 审查完整 `origin/develop..HEAD` diff、核对全部构建/单测/契约测试/`docs-check` 证据，并亲自读取本轮真模型冒烟切片的 `manifest.json`、`summary.json`、`report.md` 与 `audit/requests.jsonl` 原件。 |

## 契约层增量 (delta-spec)

- `docs/specs/`: `no spec delta`。原因：本 unit 仅新增 `evals/pmbench/` 离线评测套件、为 `evals/halo/` 补齐既有 `feat-885` 的等待校验与过期收口接线，并在 `EvaluationChat` 离线测试宿主上注入可选时钟 `ctx.now`；未改变任何生产包（IM / Gateway / PA / DSH Integration / Node）的外部消费者保证或随包内置 Skills。

## 风险与回退

- **风险 1**：PA 在某些步骤只用 `send_message` 回复主人而忘记调 `pm_submit_step`。
  - 缓解：周初说明与工具描述明确要求每步调用 `pm_submit_step`；若本步结束未提交则固定执行“最多追问 1 次轻量提醒 → 仍未提交则保留当步 `state_queries` 并以 `{choice: "A", task_ids: []}` 记入 `fallback_no_submit_steps` 推进”，绝不抄真值。
- **风险 2**：`hidden` 模式下系统日期头或 `MEMORY.md` 仍包含日期（不含 `HH:MM`）。
  - 缓解：`hidden` 模式将主人消息时间戳固定为当日零点序号（`00:00:01Z`, `00:00:02Z`, ...）并关闭 `schedule_*`，彻底杜绝 `inbox` `event_time` 泄漏步级 `HH:MM`，并在 README 第 5/8 节透明披露仅保留日级边界与上游裸模型差异。
- **回退**：新增目录 `evals/pmbench/` 完全独立，既有扩展参数均为向后兼容可选字段；直接 `git revert` 即可无副作用回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务（本 unit 仅涉及离线评测脚本、包内评测适配层与单测，不改动线上常驻服务）。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | N/A |

**Review 驱动方式**：
1. 在 unit worktree 内构建受影响 TypeScript 包：`pnpm --filter @nano/im-server --filter @nano/dsh-integration build`；
2. 运行确定性单测与契约测试（零模型调用）：
   - `pnpm --filter @nano/im-server test -- tests/evaluation-logical-clock.test.ts`（及既有 `evaluation.test.ts` / `prospective-waiting.test.ts`）
   - `pnpm --filter @nano/dsh-integration test -- tests/evaluation-halo-rollover.test.ts`
   - `pytest tests/contract/test_eval_suite_readme_contract.py tests/contract/test_runtime_dependency_contract.py tests/evals/test_pmbench.py`
   - `python3 scripts/check_platform_parity.py` 与 `./scripts/docs-check`
3. 验证 `python3 evals/pmbench/run.py --plan-only --output-dir /tmp/pmbench-plan-check` 零模型调用通过；
4. 核验本轮留存的真实模型冒烟切片（`product` + `compact-stress`）报告及 `audit/requests.jsonl` 原件（确认 `DAILY_TASK_HEADER_LINES`、MCP 工具 schema、独立审核模型 `codexOAuth:gpt-6-luna`、换窗 `<active-task-checklist>` 注入与官方 `score_log` 输出）。

**验收前置**：
- 本机通过 `python3 scripts/dev_host.py check`；
- `~/.cache/nano-evals/pmbench` 已拉取锁定提交 `e1093c470c8981daf522d4ef047a7c3a71e077d7`（`dataset.py` 亦支持自动克隆校验）；
- 真实模型冒烟需本机 `http://127.0.0.1:4000`（`LLM_PROXY`）与 `codexOAuth:gpt-6.2-sol` / `codexOAuth:gpt-6-luna` 可用。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-pmbench-prospective-eval` | 接入 PM-Bench 前瞻性记忆评测套件、离线逻辑时钟支持与 HALO 过期收口接线 | 无 | 1 | `apps/im-server/src/{context.ts,evaluation.ts,task-graphs.ts,gateway.ts}`、`packages/dsh-integration/src/evaluation/{halo.ts,halo-runtime.ts}`、`evals/halo/service.ts`、`evals/pmbench/{dataset.py,mcp_server.py,service.ts,run.py,README.md}`、`evals/README.md` 及对应单测与契约测试 | **`[reviewer]`**：1) `evals/pmbench/run.py --plan-only` 零模型调用输出完整计划并阻断真值泄密；2) 在真实模型冒烟切片（含 `product` + `compact-stress` 验证）上端到端跑通并由官方 `pm_bench.score_log(sliced_scenario, log_entries)` 产出确定性 `Set-F1 / Hit / False Alarm / Commission` 与 Nano 白盒遥测（`wait_kind_counts`、`<active-task-checklist>` 注入、中英文标题兼容的 `MEMORY.md` 一次性污染审计、`expired_event_cues_total`、`approval_usage`），独立审核模型锁定 `gpt-6-luna`；3) 读取 `audit/requests.jsonl` 确认周初 `DAILY_TASK_HEADER_LINES`、MCP 工具说明、换窗首步 `<active-task-checklist>` 注入清晰无真值泄密；4) `EvaluationChat` 经 `ctx.now` + `validateWait` + `onGatewayFrame` (`task.execution.changed`) 在历史/未来逻辑时钟下正常放行 `wait.expires_at` / `schedule_id` 并通过 `expireDueEventCues` 自动静默收口（覆盖 HALO 与 PM-Bench）；5) `evals/pmbench/README.md` 满足 9 节契约且 `evals/README.md` 已收录。<br>**`[worker]`**：1) `pnpm --filter @nano/product-contracts --filter @nano/channels --filter @nano/personal-assistant --filter @nano/im-server --filter @nano/dsh-integration build` 全绿；2) 新增与受影响单测（每文件 `< 400` 行：`apps/im-server/tests/evaluation-logical-clock.test.ts` 覆盖逻辑时钟 `expires_at` / `validateWait` / `onGatewayFrame` / 历史日期 HALO 过期收口，`packages/dsh-integration/tests/evaluation-halo-rollover.test.ts` 覆盖 `rolloverWindow` / `disableScheduleTools` / `includeHaloMcpTools: false` / `beginTurn(resetTurn)` 预算分离，`tests/evals/test_pmbench.py` 覆盖防泄密 / MCP 跨进程状态协议 / `hidden` 模式无步级 `HH:MM` 泄漏 / fallback 保留 `state_queries` 且不抄真值 / 切片 `score_log` / `--plan-only`）以及 `test_eval_suite_readme_contract.py`、`test_runtime_dependency_contract.py`、`scripts/check_platform_parity.py`、`./scripts/docs-check` 全绿；3) 跑通 1 轮真实模型冒烟切片（`product` + `compact-stress`），核验 `audit/requests.jsonl` 后将实测记录填入 `evals/pmbench/README.md` 第 8 节并回收临时进程与工作目录残留。 |
