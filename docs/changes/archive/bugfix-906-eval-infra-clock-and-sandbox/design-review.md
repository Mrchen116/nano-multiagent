# Design Review: bugfix-906-eval-infra-clock-and-sandbox

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` 设计模式)
- **target**:
  - Worktree: `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-906-eval-infra-clock-and-sandbox`
  - Frozen HEAD: `d1af7aefb9f5ab6bfc1c6740d1c3d7a927665c34`
  - Reviewed artifacts: `incident.md`, `design.md`, `M1/.gitkeep`
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，覆盖全部现状断言、关键决策、接口/数据流、Agent Context（评测沙盒工具可见面与时间上下文）、delta-spec、审查编排与 Milestone。
- **started_at**: `2026-12-09T11:40:08+09:00`
- **completed_at**: `2026-12-09T11:47:33+09:00`
- **duration**: `7m25s`

### Verdict

**Issues Found** — `2 CRITICAL` / `2 WARNING`

整体技术路线清晰、职责切分合理（宿主驱动离散事件步进 + DSH 原生 `tools.restrict({ deny })` 隐藏），但在亲自核对真实源码后确认存在 2 处会直接导致冷快照运行时崩溃或修复沦为死代码的 CRITICAL 缺陷，以及 2 处会导致下游实现/G1 验收口径分叉的 WARNING 缺口。修订闭合后即可推进实施。

---

### Coverage 与证据

#### 1. 现状断言与真实装配入口核实

- **双进程逻辑时钟现状**：核对 `packages/dsh-integration/src/index.ts:1382-1423`（`runtime.clock.advance`）、`packages/dsh-integration/src/cron-owners.ts:566-702`（`advanceClock` 与 `catalog`）、`packages/dsh-integration/src/knowledge/dreaming.ts:277-386,443-470`（`session/event`、`nextAutomaticAt`、`automaticTiming`、`tick`）与 `packages/personal-assistant/src/runtime-assembly.ts:239-259`（`tickLogicalClock`）。确认：
  - `runtime.clock.advance` 确实将 `this.logicalNowMs` 单步跳至 `value.nowMs`，交付后通过 `session/event` 刷新 `dreaming.lastActivity`，直接导致 `21:00` 定时拖至 `03:05` 并击穿 `quietMs`；
  - `schedule.command(action: 'catalog')` 已就绪（`index.ts:1096-1099`、`cron-owners.ts:665-702`），且 `catalog` 不受 `held` 阻断（`index.ts:240`），即使 `disableScheduleTools: true` 亦可只读返回空集；
  - 既有底层单测 `packages/dsh-integration/tests/proactive-dreaming-clock.test.ts:220-263` 与 `packages/dsh-integration/tests/logical-clock-schedule-tools.test.ts:160-173` 确实直接调用底层 `runtime.clock.advance` 并断言 `endedAt === night305` / `deliveredAt === at0920`，保持底层单点语义兼容的判断成立。
- **共享 rig 与评测集调用方**：核对 `evals/pa-eval-rig.ts:822-887`、`evals/prospective/service.ts:525-588,670-852`、`evals/prospective/scorer.py:75-213`、`evals/halo/service.ts:698-775,1058-1269`、`evals/triggerbench/service.ts:176-202`、`evals/pa_owner_boundary/harness.ts:223-262` 与 `tests/contract/test_evaluation_worker_wire.py`。确认：
  - `pa-eval-rig.ts:827-829` 确实仅在 `if (runProactive)` 为真时调用 `await sandbox.idle()`；
  - `evals/prospective/service.ts` 确实保留局部 `drainClockTo`（L525-551）及 4 处直调 `sandbox.advanceClock`（L700-701、L778-779、L803-804、L824-825，见 `R1-W2`）；
  - `evals/halo/service.ts:721-733` 的 `dayGap >= 3` `idle_day` 分支存在既有不可达死代码（见 `R1-C2`）。
- **三套评测沙盒与生产 `fixedTools`**：核对 `packages/product-contracts/src/capabilities.ts:122-138`、`packages/dsh-integration/src/capabilities.ts:152-182`、`packages/dsh-integration/src/agent-config.ts:209-214`、`packages/dsh-integration/src/credentials/tools.ts:263-492`、`packages/dsh-integration/src/evaluation/{control,halo-runtime,halo,dolphinbench-runtime,dolphinbench,runtime}.ts`、`packages/dsh-integration/src/evaluation.ts:177-228`、`packages/dsh-integration/src/owned-sessions.ts:157-185`，以及真实已安装 `@deepseek-ai/dsh-tools`（`lib/index.js:381-591`）与 `@deepseek-ai/dsh-agent`（`lib/index.js:698-714`）。确认：
  - `external_credential` 与 `dynamic_mcp` 注册在 `PresetScope.ctx`（`agent-config.ts:210`），且 `agentPresets.mount` 在 `setup` 内完成（`owned-sessions.ts:171`），早于 `agent/created` 串行派发（`dsh-agent/lib/index.js:705`），因此进入 `agent/created` 时两者已位于 `restrictableNames` 内；
  - DSH `ToolLayer.admits(name)`（`dsh-tools/lib/index.js:392-395,492`）确实对同层及祖先层全部 `restrict` 过滤条件取交集，`ToolSelection.refresh()` 仅释放自己的 `state.dispose`，不会撤销评测插件追加的 `restrict({ deny })`，包括后续 `mountApps` 触发 `tools/change` 刷新时也稳定保持隐藏；
  - `dreaming-*`（`dreaming-agent.ts:89-96`）与 `nano-codex-*`（`review-session.ts:200-213`）均不挂载带 `registerCredentialAndMcpTools` 的 `PresetScope`，与 `schemas(agent)` 求交集后自然跳过，无副作用；
  - `dolphinbench-evaluation.test.ts:334-345` 对 `dolphinbench-runtime.apply` 传入精简 mock `Context`（仅含 `on`/`effect`/`nanoKnowledge`/`tools.{guard,register}`），`hideEvaluationSandboxTools` 仅挂载 `ctx.on(...)` 监听器，不会破坏该单测。

#### 2. Agent Context 设计模式核查

- **Consumer 与输入面**：离线评测沙盒内 PA/Global 根主会话模型（`halo-runtime`、`dolphinbench-runtime`、`evaluation/runtime` `answer` 阶段），涉及 `tools[]` 工具目录、`tool:*` 系统提示段落与定时触发时的时间上下文。
- **静态机制判定（CONFIRMED）**：
  - `agent/created` 时通过 `agent.ctx.tools.restrict({ deny })` 摘除 `external_credential` / `dynamic_mcp` 并在 `system-prompt/assemble` 过滤 `tool:*`，可在首次模型请求前生效且零 `tool-removal` 抖动，同时保持生产 `fixedTools` 零改动；
  - `external_credential` / `dynamic_mcp` 在本仓无额外独立系统提示段（已全仓 grep 核实，仅工具自身 schema 描述）。
- **验证证据缺口（见 `R1-W2`）**：`dolphinbench-runtime.ts:173-178` 写入 `requests.jsonl` 时仅记录 `toolCount` 而未记录 `tools` 列表，若不补齐或另约捕获路径，阶段 4 G1 的 `agent-context-review` 将无法从 `requests.jsonl` 亲自核验 `dolphinbench-runtime` 发给模型的真实 `tools[]`。
- **实现后必须观察的输入与行动（交回 G1）**：
  1. 分别亲自读取 `halo-runtime`、`dolphinbench-runtime`、`evaluation/runtime`（`answer` 阶段）落盘的原始请求快照（首轮与 `mountApps` / 后续轮），确认 `tools[]` 零出现 `external_credential` / `dynamic_mcp`、无 `tool-removal`/`tool-addition` 块、`denied-tools.jsonl` 无该两项 `disallowed_tool`；
  2. 读取生产模式（不挂评测 plugin）根主会话原始请求，确认 `external_credential` / `dynamic_mcp` 完整保留且子 Agent 仍不可见；
  3. 读取跨夜（`18:00` → `03:05`）回归测试的原始请求与定时回执，确认 `21:00` 提醒的 `deliveredAt` 与 IM `createdAt` 均为 `21:00`，且 `03:00` 跨夜 Dreaming 按点触发而非漂移至白天。

#### 3. 架构、职责、复用与约束判断

- **职责与依赖方向**：将离散事件步进循环放在宿主 `evals/pa-eval-rig.ts`，底层 `runtime.clock.advance` 保持单点原子语义，是跨双进程（宿主持有 `EvaluationChat`/`InboxStore`/`TaskExecution`/`ProactiveCoordinator`，DSH 子进程持有 `CronOwners`/`Dreaming`）边界下最干净的职责归属，避免把宿主时钟状态反向塞回 DSH 或破坏 `runtime-rpc.ts` 契约。
- **能力复用**：复用既有 `schedule.command(catalog)`、`Dreaming.nextAutomaticAt`、`tools.restrict({ deny })` 与 `pa-eval-rig.ts`，避免新增生产 RPC 或削弱生产 `fixedTools` 约束，符合 `AGENTS.md` 全部架构红线与用户排除项（不改生产 `NanoApproval`、`schedule_create` 入参、墙上时钟 `ScheduleService`）。
- **Delta-spec / 迁移 / 原型 / Milestone**：`gateway` 与 `im` 的 `no spec delta` 准确；无一次性部署迁移；无 UI 变化无需原型；单 Milestone `M1` 与单编组 `G1`（合并 `change-code-review` + `agent-context-review`）粒度得当，但需先补齐下列 4 个问题后方可放行。

---

### 历史问题闭环

N/A（Round 1）。

---

### Issues

#### `R1-C1` [CRITICAL] `nextClockEventAt()` / `advanceLogicalClock` 缺少时钟下界钳制、严格 `< targetMs` 停靠条件，以及与 `Dreaming.tick` 一致的可激活前置检查

- **位置**：`design.md` §关键决策 2（L98-102）、§接口与数据流（L131-162、L164-204）
- **证据**：
  1. `packages/dsh-integration/src/knowledge/dreaming.ts:359-386` 中，`automaticTiming` 按 `quietAt = (this.lastActivity.get(agentId) ?? owner.activationAt) + quietMs` 与 `dueAt = zonedLocalToUtcMs(targetSlot, anchorHour, tz)` 计算。当评测以 `preparedWorkspace` 携带早期 `dreaming-state.json` 在更晚日期冷启动（例如 `HALO` T1 `2026-01-01` 快照在 T2/T3 `2026-04-01 09:00` 启动且 `lastActivity` 尚未入内存）时，`dueAt = 2026-04-01 03:00`、`quietAt = 2026-01-01 10:30`，导致 `nextAutomaticAt()` 返回 **`2026-04-01 03:00`（严格小于当前 `logicalNowMs = 09:00`）**。而 `packages/dsh-integration/src/index.ts:1384` 强制校验 `if (value.nowMs < (this.logicalNowMs ?? 0)) throw new RpcError(-32602, 'Logical clock cannot move backwards')`——若 `advanceLogicalClock` 不做 `stepMs = Math.max(logicalNowMs, nextAt)` 钳制，将直接抛出 `-32602` 崩溃（历史活跃定时 `scheduledAt < logicalNowMs` 同理）。
  2. `packages/dsh-integration/src/knowledge/dreaming.ts:452-467` 中，`Dreaming.tick()` 在无 live agent 时不仅要求 `ownerState` 存在，还要求 `await ctx.sessionPersistence.stat(rootId)` 为真，否则在 L467 `if (!parent) return;` 静默跳过且不更新 `lastCompletedCycle`。`design.md` L100 仅约定 `nextDreamingAt` 检查“live session 或 `ownerState`”，遗漏了 `sessionPersistence.stat(rootId)`（以及 `config.knowledge?.enabled !== false`），在有 `ownerState` 而无持久化 session 时会返回 `tick()` 永远不会执行的时刻，触发无进展守卫并提前跳出整个中间步进循环，连带丢失后续所有 `schedule` 停靠点。
  3. `design.md` 未明确中间循环判断必须使用严格不等式 `nextAt < targetMs`（而非 `<=`），也未说明 `lastIntermediateAt` 的初始值（应为 `undefined`，允许首个 `stepMs === logicalNowMs` 到期点执行一次后再判无进展）以及单侧 `dreamingAt` 卡滞时不得误杀另一侧后续 `scheduleAt` 停靠。
- **未修后果**：冷快照多日回放（如 `HALO` T2/T3）会直接因 `-32602` 中断；有 `ownerState` 无持久化 session 时会提前跳出中间循环吞掉后续定时；`nextAt === targetMs`（如 `prospective` `clock_checkpoint` 正好落在定时整点）会被重复执行为“中间步 + 最终步”，导致步骤归因错位。
- **建议修订**：
  - `halo-runtime.ts` 的 `nextDreamingAt` 对齐 `Dreaming.tick` 前置条件：仅当 `ctx.agents.get(rootId)` 存在，或 `ownerState` 与 `await ctx.sessionPersistence.stat(rootId)` 同时存在（且 `knowledge.enabled !== false`）时才查询 `nextAutomaticAt`；
  - `pa-eval-rig.ts` 的 `advanceLogicalClock` 明确约定：中间停靠条件为 `nextAt !== undefined && nextAt < targetMs`；实际步进时刻钳制为 `stepMs = Math.max(logicalNowMs, nextAt)`；无进展守卫初始化 `lastIntermediateAt = undefined`，若单侧 `dreamingAt` 停靠后未前进则屏蔽本次推进中的该停滞 `dreamingAt`（记录告警）而非误杀剩余 `scheduleAt` 停靠点。

#### `R1-C2` [CRITICAL] `evals/halo/service.ts` `dayGap >= 3` 的 `idle_day` 分支存在既有不可达死代码，设计未收口锚点修正导致修复无法生效或静默改变采样行为

- **位置**：`design.md` §涉及范围（L20）、§决策 4（L114-115）、§Milestones M1 退出标准（L282）
- **证据**：
  - 核对 `evals/halo/service.ts:698-734` 与 `evals/pa-eval-rig.ts:424-439`：在 `dayGap >= 3` 时，前一段 `if (dayGap >= 1)`（L699-718）必然执行 `firstDreamMs`（次日 `03:05`）→ `nightlyMs`（`03:20`）→ `morningMs`（次日 `09:05`，因为 `dayGap >= 3` 时次日 `09:05` 恒小于 `evMs`），结束后 `rig.getLogicalNow()` **恒为次日 `09:05`**。
  - 随后 L721-724 执行：
    ```ts
    const idleAnchor = rig.getLogicalNow(); // 次日 09:05
    const idleNoon = nextLocalTimeAfter(idleAnchor, 12, 0, timezone); // 同一天 12:00
    if (idleNoon < evMs - 10 * 3_600_000 && localDayDiff(idleAnchor, idleNoon, timezone) >= 1) {
    ```
    由于 `09:05 < 12:00`，`nextLocalTimeAfter(idleAnchor, 12, 0, timezone)` 恒返回**同一日 `12:00`**，`localDayDiff(idleAnchor, idleNoon, timezone)` **恒为 `0`**，该分支在现有代码中完全不可达！
  - 而 Probe 2（`halo/service.ts:1116-1122`）是先算 `const idleMorning = nextLocalTimeAfter(cursorMs, 9, 0, timezone)`（从次日 `09:05` 推进到第三日 `09:00`，跨 1 个自然日），再派生该日 `12:00` 与 `21:00`。
  - `design.md` 仅写“在 `executeContinuousScenario` 的 `dayGap >= 3` 分支中对齐 Probe 2 口径——进入 `idle_day` 白天窗口前先推进至当日 `09:00` 并清算游标”，未点出 L723-724 的 `idleNoon` 锚点死代码问题。
- **未修后果**：若 worker 保留 L723-724 仅在 `if` 内追加 `09:00` 清账，该修复与整个 `idle_day` 采样永远不会执行，M1 退出标准 2 落空；若 worker 自行改为 `idleMorning = nextLocalTimeAfter(idleAnchor, 9, 0, timezone)`，则会首次真实激活 `dayGap >= 3` 的 `idle_day` 采样（增加 `idleDaySteps` 与预算消耗），该行为变化必须由设计显式拍板并写清回归验证口径。
- **建议修订**：在 `design.md` 中明确 `executeContinuousScenario` `dayGap >= 3` 分支先按 Probe 2 同源方式计算 `idleMorning = nextLocalTimeAfter(idleAnchor, 9, 0, timezone)`（再派生同日 `idleNoon = 12:00` 与 `idleEvening = 21:00`），明确其守卫条件（如 `localDayDiff(idleAnchor, idleMorning, timezone) >= 1 && idleNoon < evMs - 10 * 3_600_000`）、在 `idleMorning` 先 `advanceLogicalClock(idleMorning, false)` + `pushSlice('overnight_dream', idleMorning)` 清账，并在 M1 测试中覆盖 `dayGap >= 3` 的 `idle_day` 真实触发与零假阳性断言。

#### `R1-W1` [WARNING] `advanceLogicalClock` 中间停靠点在调用方传入 `runProactive = true` 时的语义未定义

- **位置**：`design.md` §接口与数据流（L135-162、L164-204）
- **证据**：
  - `evals/halo/service.ts` 有 13+ 处以 `runProactive = true` 调用 `rig.advanceLogicalClock`（如 L706, L714, L725, L729, L741, L1061, L1064, L1103, L1120, L1121, L1124, L1178, L1192, L1216），例如 Probe 2 L1124 从 `21:00` 直接推进至次日 `03:25`（`runProactive = true`），中途会在 `03:00` 产生 `kind: 'dreaming'` 中间停靠点。
  - `design.md` 时序图仅展示了 `runProactive: false` 路径，未明确当调用方请求 `runProactive: true` 时，中间停靠（`isFinal === false`）传给 `paRuntime.tickLogicalClock` 的 `runProactive` 是固定 `false`（仅在最终 `target` 停靠点运行 `proactive.tick`），还是每个中间停靠都运行 `proactive.tick`。
  - 参考 `packages/personal-assistant/src/proactive-coordinator.ts:238-259`，若中间停靠运行 `proactive.tick`，则 `03:00` Dreaming 停靠点会提前触发 `proactive_nightly`，日间多个定时停靠点也会额外触发 `proactive_review` 消耗模型预算并刷新 `dreaming.lastActivity`。
- **未修后果**：下游实现二选一存在歧义，可能意外改变 `HALO` `proactive_review` / `proactive_nightly` 的触发时机与模型调用开销。
- **建议修订**：在 `design.md` 决策 1 / 接口约定中明确：中间停靠点（`isFinal === false`）固定以 `runProactive: false, runBackground: true` 执行后台结算与过期收口，仅在最终目标停靠点（`isFinal === true`）按调用方的 `runProactive` 执行 `ProactiveCoordinator.tick`（若未来有需求再以显式选项扩展）。

#### `R1-W2` [WARNING] `dolphinbench-runtime.ts` 的 `requests.jsonl` 缺少 `tools[]` 导致 G1 Agent Context 证据断链，且 `prospective` 时钟收口与 `pa_owner_boundary/README.md` 范围有漏项

- **位置**：`design.md` §涉及范围（L23）、§Agent Context 影响说明（L221）、§本次审查安排（L246）、§Milestones（L282）
- **证据**（Surface: 离线评测沙盒模型请求审计轨迹与宿主时钟接线；证据状态: `CONFIRMED`）：
  1. 核对 `packages/dsh-integration/src/evaluation/dolphinbench-runtime.ts:172-179`：其写入 `requests.jsonl` 的对象为 `{ logicalTime, stage, sessionId, model, toolCount, maxTokens, messages }`——**没有 `tools` 字段**（与 `halo-runtime.ts:221` 和 `runtime.ts:46` 写入完整 `tools: options.tools` 不同）。但 `design.md` L221、L246、L282 均约定通过 `requests.jsonl` 核查三套评测沙盒（含 `dolphinbench-runtime`）发给模型的 `tools[]`。
  2. 核对 `evals/prospective/service.ts:700-701`（`rolloverWindow` 前）及 `L778-779, L803-804, L824-825`（Phase 2 `coldRig` 3 处探针循环）：这 4 处仍直接写 `setLogicalNow(...)` + `sandbox.advanceClock(..., true)`，未在 `design.md` 中说明是否一并收口为 `rig.advanceLogicalClock(..., { runProactive: false })`，与 `incident.md` L138（消除重复/分叉时钟推进）存在残留缺口。
  3. 核对 `evals/pa_owner_boundary/README.md` 与 `tests/contract/test_eval_suite_readme_contract.py`：`pa_owner_boundary` 同样是受 `halo-runtime` 与 `pa-eval-rig` 改动影响的 9-section 契约套件（`design.md` L238 与 `incident.md` L72 均已列出），但 `design.md` L23 的 README 更新清单漏掉了 `evals/pa_owner_boundary/README.md`。
- **未修后果**：阶段 4 G1 执行 `agent-context-review` 时，从 `dolphinbench-runtime` 的 `requests.jsonl` 无法亲读真实 `tools[]` 列表（面临证据不足或 `Blocked (Inconclusive)` 风险）；`prospective` 遗留 4 处直调 `sandbox.advanceClock`；`pa_owner_boundary/README.md` 接线日志漏同步。
- **建议修订**：
  - 明确在 `dolphinbench-runtime.ts` 的 `requests.jsonl` 中补充记录 `tools`（或至少 `toolNames: (options.tools ?? []).map(t => t.name)`，建议与 `halo-runtime.ts` / `runtime.ts` 对齐记录 `tools` 或明确规定回归测试额外落盘 `llm-calls.jsonl` 并纳入 G1 定位），使三套沙盒的 G1 原始请求证据完全闭合；
  - 将 `evals/prospective/service.ts` 的 `rolloverWindow` 及 Phase 2 `coldRig` 时钟推进一并收口到 `rig.advanceLogicalClock(..., { runProactive: false })`；
  - 将 `evals/pa_owner_boundary/README.md` 补入 `design.md` 的 README 同步清单。

---

### Recommendations

- **`R1-R1`**：在 `packages/dsh-integration/src/evaluation/control.ts` 的 `hideEvaluationSandboxTools` JSDoc 与实现中注明其基于 DSH `tools.restrict({ deny })`，仅适用于全局或祖先作用域（如 `PresetScope`）注册的工具（`external_credential`、`dynamic_mcp`），不得传入 `agent.ctx` 自有作用域注册的工具（例如 `propose_event_source`、`download_attachment`），避免未来调用方误传 own-scope 工具名触发 DSH `tools.restrict()` 运行时报错。

### Author Resolutions

- **`R1-C1` (`accepted`)**：已更新 `design.md` §决策 2 与 §Milestones M1：① `halo-runtime.ts` 的 `nextDreamingAt` 对齐 `Dreaming.tick` 前置条件（校验 `knowledge.enabled !== false` / `features.dreaming !== false`，且要求 `ctx.agents.get(rootId)` 存在，或 `ownerState` 与 `sessionPersistence.stat(rootId)` 同时存在）；② `pa-eval-rig.ts` 明确使用严格不等式 `candidateAt < targetMs` 与下界钳制 `stepMs = Math.max(logicalNowMs, candidateAt)`；③ 无进展守卫按源分离（`lastScheduleAt` / `lastDreamingAt` 初始为 `undefined`，单侧 `dreamingAt` 停滞时仅屏蔽本次推进中的 `dreamingAt` 并告警，不误杀剩余 `scheduleAt` 停靠点）。
- **`R1-C2` (`accepted`)**：已更新 `design.md` §涉及范围、§决策 4 与 §Milestones M1，显式拍板修复 `evals/halo/service.ts:721-734` 的 `dayGap >= 3` 死代码锚点：按 Probe 2 同源先算 `idleMorning = nextLocalTimeAfter(idleAnchor, 9, 0, timezone)`，派生同日 `idleNoon (12:00)` / `idleEvening (21:00)`，在 `localDayDiff(idleAnchor, idleMorning, timezone) >= 1 && idleNoon < evMs - 10 * 3_600_000` 守卫下先 `advanceLogicalClock(idleMorning, false)` + `pushSlice('overnight_dream', ...)` 清算前日游标，并纳入 M1 回归测试。
- **`R1-W1` (`accepted`)**：已更新 `design.md` §决策 1 与 §Milestones M1，明确 `advanceLogicalClock` 所有中间停靠点（`isFinal === false`）固定以 `{ runProactive: false, runBackground: true }` 执行后台结算与过期收口，仅最终停靠点（`isFinal === true`）按调用方 `runProactive` 执行 `ProactiveCoordinator.tick`。
- **`R1-W2` (`accepted`)**：已更新 `design.md` §涉及范围、§决策 1/3/4 与 §Milestones M1：① 在 `dolphinbench-runtime.ts` 的 `requests.jsonl` 补齐 `tools: options.tools` 字段闭合 G1 原始请求证据链；② 将 `evals/prospective/service.ts` 的 `rolloverWindow` 及 Phase 2 `coldRig` 4 处直调 `sandbox.advanceClock` 全部收口到 `advanceLogicalClock`；③ 将 `evals/pa_owner_boundary/README.md` 补入 README 同步清单。
- **`R1-R1` (`accepted`)**：已更新 `design.md` §决策 3，明确在 `hideEvaluationSandboxTools` JSDoc 与实现约束中限定仅适用于全局/祖先作用域（如 `PresetScope`）注册的可限制工具，不接受 own-scope 工具名。


---

## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` 设计模式，与 Round 1 同源审查者)
- **target**:
  - Worktree: `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-906-eval-infra-clock-and-sandbox`
  - Frozen HEAD: `c77326c6d0d733babd03ea186020a5301657a589`（相对 Round 1 `d1af7aefb9f5ab6bfc1c6740d1c3d7a927665c34`）
  - Changed files: `design.md`（+22/-13 行，聚焦 §涉及范围、§关键决策 1–4、§Milestones M1）、`design-review.md`（Round 1 末尾追加 `Author Resolutions`）
- **review_mode**: `delta`
- **mode_reason**: 改动严格有界于关闭 Round 1 的 4 项问题（`R1-C1`/`R1-C2`/`R1-W1`/`R1-W2`）与 1 项建议（`R1-R1`），未改变需求边界、架构切分、delta-spec 或 Milestone 结构；需在验证旧问题闭环的同时复核新增的分源防停滞守卫与 `HALO` `dayGap >= 3` 锚点计算是否存在新边界缺陷，其余未变部分沿用 Round 1 证据。
- **started_at**: `2026-12-09T11:50:27+09:00`
- **completed_at**: `2026-12-09T11:51:01+09:00`
- **duration**: `34s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

Round 1 全部 2 项 CRITICAL、2 项 WARNING 与 1 项 Recommendation 均已准确闭合，新增的分源防停滞守卫、`HALO` `dayGap >= 3` `idleMorning` 锚点及 `dolphinbench-runtime` 原始请求 `tools` 审计补齐均逻辑自洽、无新引入缺陷，设计可进入实施阶段。

---

### Coverage 与证据

- **本轮 delta 复核范围**：逐行核对 `git diff d1af7aefb9f5ab6bfc1c6740d1c3d7a927665c34..c77326c6d0d733babd03ea186020a5301657a589 -- docs/changes/bugfix-906-eval-infra-clock-and-sandbox/design.md` 与完整 `design.md`（L1-291）：
  1. **分源防停滞守卫与冷启动下界钳制**（`design.md:101-106`）：逐路径走查了 `nextDreamingAt` 前置条件对齐（`liveAgent || (ownerState && sessionPersistence.stat(rootId))` + `knowledge.enabled !== false`）、严格 `< targetMs`、下界钳制 `stepMs = Math.max(logicalNowMs, candidateAt)`、以及 `lastScheduleAt` / `lastDreamingAt` / `suppressDreaming` 分源守卫。确认：① `candidateAt === targetMs` 不再重复执行；② 携带早期 `dreaming-state.json` 冷启动时不再触发 `index.ts:1384` 的 `-32602`；③ 同时间戳多定时在单次 `CronOwners.advanceClock` 内全部交付；④ 单侧 `dreamingAt` 停滞仅置 `suppressDreaming = true` 并继续完成后续 `scheduleAt` 停靠，不误杀定时。
  2. **`HALO` `dayGap >= 3` 锚点修正**（`design.md:20,123-124,291`）：逐日算术复核 `dayGap = 3` 与 `dayGap = 4`（次日 `09:05` → `idleMorning = nextLocalTimeAfter(idleAnchor, 9, 0, timezone)` 落于第三日 `09:00` → `localDayDiff === 1 >= 1`、`idleNoon = 第三日 12:00 < evMs - 10h`、`idleEvening = 第三日 21:00 < evMs - 1h`），与 Probe 2（`evals/halo/service.ts:1116-1122`）同源，并在 `idleMorning` 先清账游标杜绝前日定时误计为 `crossDayIdleIntrusions`。
  3. **中间停靠 `runProactive: false` 语义**（`design.md:92,95,291`）：明确仅最终停靠点按调用方 `runProactive` 执行 `ProactiveCoordinator.tick`，保护 `HALO` 既有 `03:05 Dreaming -> 03:20 proactive_nightly -> 09:05 morning` 节奏与预算。
  4. **Agent Context 证据链与宿主收口**（`design.md:15,19,23,97,111-112,122,291`）：`dolphinbench-runtime.ts` 的 `requests.jsonl` 补齐 `tools: options.tools` 后，三套评测沙盒在 G1 均可由独立审查者直接从 `requests.jsonl` 亲读真实 `tools[]`；`prospective/service.ts` 全量消除直调 `sandbox.advanceClock`；6 个受影响套件 README（含 `evals/pa_owner_boundary/README.md`）全部纳入同步清单。
- **未受影响部分**：
  - 现状源码装配核实（双进程架构、`CronOwners.catalog`、DSH `tools.restrict({ deny })` 与 `ToolSelection.refresh()` 交集叠加及 `agent/created` 时序、生产 `fixedTools` 零改动）、`gateway`/`im` `no spec delta`、五端对齐矩阵、无部署迁移与 G1 审查编排 —— `retained_from: Round 1`（本轮 diff 未触及上述决策与边界，Round 1 源码证据持续有效）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md:101-106,291`：已明确 `nextDreamingAt` 对齐 `Dreaming.tick` 前置条件（含 `sessionPersistence.stat(rootId)` 与 `knowledge.enabled !== false`）、严格 `< targetMs`、`stepMs = Math.max(logicalNowMs, candidateAt)` 钳制、以及 `lastScheduleAt`/`lastDreamingAt`/`suppressDreaming` 分源防停滞守卫，并纳入 M1 测试退出标准。 | **closed** |
| `R1-C2` | `accepted` | `design.md:20,123-124,291`：已明确修复 `evals/halo/service.ts:721-734` 死代码，按 Probe 2 先算 `idleMorning = nextLocalTimeAfter(idleAnchor, 9, 0, timezone)` 再派生同日 `12:00`/`21:00`，在 `idleMorning` 先推进并 `pushSlice('overnight_dream', ...)` 清账，并在 M1 中加入 `dayGap >= 3` 锚点单测与零假阳性验证。 | **closed** |
| `R1-W1` | `accepted` | `design.md:92,95,291`：已明确所有中间停靠点（`isFinal === false`）固定以 `{ runProactive: false, runBackground: true }` 结算，仅最终停靠点（`isFinal === true`）按调用方 `runProactive` 执行 `ProactiveCoordinator.tick`。 | **closed** |
| `R1-W2` | `accepted` | `design.md:15,19,23,97,112,122,291`：① `dolphinbench-runtime.ts` `requests.jsonl` 补齐 `tools: options.tools` 闭合 G1 证据链；② `evals/prospective/service.ts` 的 `rolloverWindow` 及 Phase 2 `coldRig` 4 处直调 `sandbox.advanceClock` 全部收口到 `advanceLogicalClock`；③ `evals/pa_owner_boundary/README.md` 已补入 README 同步清单与 M1 退出标准。 | **closed** |
| `R1-R1` | `accepted` | `design.md:111`：已在决策 3 明确 `hideEvaluationSandboxTools` 仅适用于全局/祖先作用域（如 `PresetScope`）可限制工具，不接受 own-scope 工具名。 | **closed** |

---

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations

无。
