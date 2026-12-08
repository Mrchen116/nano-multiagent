# Design Review — refactor-893-shared-pa-runtime-assembly

## Round 1

- **reviewer_target**: `change-design-reviewer` (independent subagent `c8a0f49b-9074-4266-8fe0-1a4a5312ac2f`)
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review; full verification of factual claims, architectural seams, interface closure, user constraints, delta-spec, review plan, and milestone scope against the worktree codebase.
- **started_at**: `2026-12-08T14:28:28+09:00`
- **completed_at**: `2026-12-08T14:34:42+09:00`
- **duration**: `6m14s`

### Verdict

**Issues Found** (`0 CRITICAL` / `3 WARNING` / `3 Recommendations`)

### Coverage 与证据

1. **现状断言与真实代码核对**
   - `apps/node/src/main.ts`：已通读 L1–1298。确认 `tasks`（L902）、`globalProduct`（L934）、`taskContext`（L958，传 `relay` 而非 `external`）、`proactiveCoordinator`（L1059）、`logicalClock` 及 `useClock` / `tickNode`（L1070–1090）、`startExpiryWatcher` / `proactiveCoordinator.start`（L1250–1252）、停机顺序（L1271 `stopExpiryWatcher`/`proactiveCoordinator.stop` 早于 L1272 `runtime.shutdown()`，L1279 `globalProduct.stop()` 晚于 `runtime.shutdown()`）、`task.execution.changed`（L473）与 `task.wait.validate`（L735）均与 `design.md` 现状描述一致。
   - 核实将 `workSync` 移至 `assemblePersonalAssistantRuntime` 之前不存在未初始化变量访问（`config`/`agents`/`store`/`inbox`/`runtime`/`relay`/`external`/`eventInbox`/`managedEventSources`/`productCalls`/`updateHolding` 均在 L902 前就绪，`GlobalAgent`/`TaskContext`/`TaskExecution`/`ProactiveCoordinator` 构造器无同步回调副作用）。
   - `apps/im-server/src/evaluation.ts`（L1–658）：确认 `EvaluationChat` 仅在构造期读取 `options.onGatewayFrame` / `options.taskRuntimeHooks`（L25–45, L138–159）；`TaskWaitInspection`（`packages/product-contracts/src/task-execution.ts:5–13`）与 `EvaluationChatOptions['taskRuntimeHooks']['validateWait']` 返回类型结构兼容。
   - `evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts` 与全仓检索（`rg "new (GlobalAgent|TaskContext|TaskExecution|ProactiveCoordinator)\("`）：确认非测试代码中上述 3 个评测文件 + `apps/node/src/main.ts` 为全部 PA 运行时装配点，无其他遗漏生产/评测入口。
   - `evals/memory/plan.ts:67` 与 `evals/memory/cli.test.ts:34`：确认 `adapterHash` 动态对 `owner-chat-product.ts` 计算哈希，保留文件路径与 `createOwnerChatProduct` 签名即可保持契约兼容。
   - **发现现状与契约表述偏差**：`evals/memory/README.md` 位于 `tests/contract/test_eval_suite_readme_contract.py:24–32` 的 `_LEGACY_UNMIGRATED_SUITES`，并无 9 节模板的 §5/§9 章节（详见 `R1-W1`）。

2. **关键决定与接口闭合核对**
   - 共享装配位于 `packages/personal-assistant/src/runtime-assembly.ts` 并经 `@nano/personal-assistant` 导出，完整遵守 `tests/contract/test_runtime_dependency_contract.py` 边界（PA 仅依赖 `@nano/channels` 与 `@nano/product-contracts`，不反向依赖 `apps/im-server` 或 DSH）。
   - `proactive: false | { ... }` 必填决策可将隐式漏接转化为编译期显式声明；分离 `clockNow` 初始读时钟与 `useClock` 逻辑时钟接管，避免生产壁钟模式误设 `hostClock = true`（已核对 `packages/personal-assistant/src/task-execution.ts:185–200` 与 `proactive-coordinator.ts:148–174`）；拆分 `stopWatchers()` 与 `stop()` 保持 Node 停机顺序。
   - **发现两处接口/契约未完全收口点**：`handleTaskExecutionChanged` 缺少 `reset` 语义（对比 HALO L384 显式 `changed(targetAgentId, false)` 与 `packages/dsh-integration/src/task-execution.ts:394–414, 440–445`）且 `tickLogicalClock` 默认选项未写明（详见 `R1-W2`）；`test_evaluation_worker_wire.py` 扫描范围在 L193 与 L227 不一致（详见 `R1-W3`）。

3. **用户约束与克制目标核对**
   - 目标 1（共享装配收口 + `EvaluationChat.attachTaskRuntimeHooks` + 轻量合约守卫）与目标 2（`docs/development/change-workflow.md` 紧邻《随包内置 Skill 同步》补充克制精简小节，不引入新重型矩阵/独立门禁脚本/人工豁免样板）均完整对齐 `motivation.md` 原始诉求。

4. **五端对齐矩阵、delta-spec、原型边界与审查安排核对**
   - 在 worktree 实跑 `./scripts/docs-check`（通过：249 Markdown / 75 routes）与 `python3 scripts/check_platform_parity.py --head-ref unit/refactor-893-shared-pa-runtime-assembly --changed-files ...`（通过：9 files），五端矩阵与 `apps/im-server/src/evaluation.ts` 触发条件闭合。
   - `gateway` / `im` 声明 `no spec delta` 核实准确：未改变任何对外协议、命令语义、用户可见交互、模型可见提示词或评测评分口径。
   - 无 UI/交互变更，不需要原型；审查编组 G1（`change-code-review`）覆盖目标充分，无需 `agent-context-review` / `frontend-experience-review` / `performance-review`；无一次性部署迁移。

5. **架构与职责独立判断**
   - 将 PA 运行时装配收敛到 `@nano/personal-assistant` 具有最强代码局部性（与被装配的 4 个核心类同包），复用全部既有核心类、`EvaluationChat` 和 `tests/contract/test_evaluation_worker_wire.py`，不引入第二套状态机或多余间接层；唯一需要补齐的是一处 README 现状事实、两处共享接口默认值/语义约定及合约扫描口径统一。

6. **Milestone 核对**
   - 单 Milestone `M1` 范围完整、内聚，无并行冲突，`M1-shared-pa-runtime-assembly/.gitkeep` 就位；退出标准同时覆盖 `[reviewer]` 与 `[worker]` 验证命令。

### 历史问题闭环

无（Round 1 首审）。

### Issues

#### R1-W1 (WARNING): `evals/memory/README.md` 不属于 9 节契约且无 §5/§9 章节，设计与流程指引存在事实冲突

- **位置**：`design.md` §现状分析·涉及范围（L16）、§既有约束（L27）、§关键决策 #5（L95）（及 `motivation.md` L89 同期表述）。
- **证据**：
  - `design.md:16, 27` 要求“在受影响评测 README §5/§9 留存接线记录”、“改动评测接线时同步更新对应 `evals/<suite>/README.md` §5 与 §9，且保持 9 个二级标题顺序不变”。
  - 核查真实仓库：`tests/contract/test_eval_suite_readme_contract.py:24–32` 将 `"memory"` 列入 `_LEGACY_UNMIGRATED_SUITES`；`evals/memory/README.md`（L1–119）并无 `## 5.` 或 `## 9.` 章节，其实际接线描述位于 `## 与真实 PA 的一致性及保留差异`（L37）和 `## 边界与维护位置`（L109，L112 明确提及 `nano-product.ts` 与 `GlobalAgent`/`InboxStore`/`NodeStore` 组合）。
- **未修后果**：
  - M1 实施者按 `design.md` 更新 `evals/memory/README.md` §5/§9 时将找不到目标章节；若擅自将其改写为 9 节模板但未改范围外的 `test_eval_suite_readme_contract.py`，`test_legacy_unmigrated_eval_suites_allowlist_stays_minimal` 会直接失败。
  - `docs/development/change-workflow.md` 新增《离线评测底座同步》若笼统要求所有套件更新 §5/§9，也会对 `_LEGACY_UNMIGRATED_SUITES` 套件给出错误指引。
- **修订方向**：在 `design.md` 明确区分：`evals/halo/README.md` 与 `evals/dolphinbench/README.md` 按 9 节契约更新 §5/§9；`evals/memory/README.md` 仍属 legacy 格式，仅在其既有《与真实 PA 的一致性及保留差异》/《边界与维护位置》中简明更新共享装配说明，不迁 9 节模板。`change-workflow.md` 同步规则同样写为“更新受影响评测 README 的接线说明（已采用 9 节契约的套件同步 §5/§9）”。

#### R1-W2 (WARNING): `handleTaskExecutionChanged` 缺少 `reset` 语义且 `tickLogicalClock` 默认选项未收口，存在行为偏移与误用风险

- **位置**：`design.md` §接口与数据流（L153–164, L189–191）。
- **证据**：
  - 核查现有实现：
    - `apps/node/src/main.ts:473` 调用 `tasks.recover([String(payload.agent_id)])`（内部调 `tasks.changed(agentId)`，默认 `reset = true`）；
    - `evals/halo/service.ts:384` 显式调用 `taskExecution.changed(targetAgentId, false)`（`reset = false`）；
    - `packages/dsh-integration/src/task-execution.ts:394–414, 440–445` 中 `reset` 直接决定 `poke(agent, reconsider)`：`reset = true` 会在 `interrupted` 或 `agent.inbox` 非空时强制重评，而 `reset = false` 仅在常规空闲态刷新。
  - `design.md:164` 仅定义 `handleTaskExecutionChanged(agentId: string, options?: { recover?: boolean })`，未写明 `recover: false`（或省略 `options`）是否透传 `reset = false`（若调用方或实现者误用 `tasks.changed(agentId)` 默认 `true`，将改变 HALO 运行语义）。
  - `design.md:153–160, 189` 中 `tickLogicalClock(nowMs, options?)` 的 `runProactive?` / `runBackground?` 未声明默认值，且 L189 “若 `runProactive && proactive`” 字面易被实现为默认 `false`，与 HALO 既有 `advanceLogicalClock(targetMs, runProactive = true)` 及“默认推进完整逻辑时钟链路”的防漂移初衷相悖。
- **未修后果**：
  - 实现 `handleTaskExecutionChanged` 时若对非 `recover` 分支沿用 `tasks.changed(agentId)`（`reset = true`），会静默改变 HALO 收到 `task.execution.changed` 帧时的唤醒边界，破坏“行为不变”约束。
  - 实现 `tickLogicalClock` 时若将 `runProactive` 默认为 `false`，后续新接入的宿主直接调用 `paRuntime.tickLogicalClock(nowMs)` 会静默跳过 `proactive.tick(nowMs)`。
- **修订方向**：
  - 在 `design.md` 明确 `handleTaskExecutionChanged(agentId, options?: { recover?: boolean; reset?: boolean })`：`recover` 默认 `false`；`recover: true` 调用 `tasks.recover([agentId])`，否则调用 `tasks.changed(agentId, options?.reset ?? false)`（与 HALO 现有 `changed(targetAgentId, false)` 完全一致）。
  - 明确 `tickLogicalClock` 默认值：`runProactive` 默认 `true`（仅显式传 `false` 跳过），`runBackground` 默认 `false`（HALO 传 `true`，Node 传 `beforeProactive`）。

#### R1-W3 (WARNING): 合约测试防旁路扫描范围在 `design.md` 内前后不一致，按窄口径将漏拦非 `service.ts` 评测宿主

- **位置**：`design.md` §接口与数据流（L192–195） vs §风险与回退·风险 3（L226–227）。
- **证据**：
  - L193 限定扫描“`apps/node/src/main.ts`、`evals/owner-chat-product.ts` 与 `evals/*/service.ts`”；
  - L227 描述为“明确的生产装配入口 `apps/node/src/main.ts` 与 `evals/` 下的非测试运行时装配文件（排除 `*.test.ts` / `tests/`）”。
  - 核查真实 `evals/` 目录：`evals/memory/`（`nano.ts`、`nano-product.ts`）与 `evals/pa_disclosure_review/`（`run.ts`）等套件均不采用 `service.ts` 命名，未来新评测也可能使用 `worker.ts` / `host.ts` / `product.ts`。
- **未修后果**：若 M1 按 L193 仅扫描 `evals/*/service.ts`，后续新增非 `service.ts` 评测宿主（或在 `evals/memory/nano-product.ts` 中直接构造 `GlobalAgent`）可绕过合约测试，使防旁路守卫出现明显缺口。
- **修订方向**：在 `design.md` 统一 L193 与 L227 为明确的两层断言：① 扫描 `apps/node/src/main.ts` 及 `evals/` 下全部非测试脚本（`.ts`/`.tsx`/`.js`/`.mjs`，排除 `*.test.*` 与 `tests/`），剥离单行/块注释后禁止裸实例化 `new GlobalAgent(` / `new TaskContext(` / `new TaskExecution(` / `new ProactiveCoordinator(`；② 显式断言 4 个已知 PA 宿主入口（`apps/node/src/main.ts`、`evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts`）均调用 `assemblePersonalAssistantRuntime(`。

### Recommendations

- **R1-R1（`EvaluationChat.attachTaskRuntimeHooks` 按字段合并）**：建议 `attachTaskRuntimeHooks` 仅覆盖调用方显式传入的字段，并对 `taskRuntimeHooks` 做浅合并（`{ ...this.taskRuntimeHooks, ...hooks.taskRuntimeHooks }`），避免后置绑定 `validateWait` 时无意清除构造期已传入的 `taskRuntimeHooks.state`。
- **R1-R2（`proactive` 返回类型收窄与 `stop()` 幂等兜底）**：建议为 `assemblePersonalAssistantRuntime` 提供按 `proactive: false` vs 配置对象区分的重载（或泛型返回类型），让 `apps/node/src/main.ts` 与 `evals/halo/service.ts` 直接拿到非空 `ProactiveCoordinator` 而无需 `!` 断言；同时让 `paRuntime.stop()` 幂等先调 `await stopWatchers()` 再调 `await globalAgent.stop()`，在 100% 保持 Node 两段式停机顺序的同时防止仅调用 `stop()` 的宿主遗漏 watcher 停止。
- **R1-R3（`evals/owner-chat-product.ts` 对齐 `InboxStore` 时钟源）**：迁移 `evals/owner-chat-product.ts` 时建议将 `let currentTurnTime = options.startTime;` 声明提前并传给 `new InboxStore(join(directory, 'inbox.sqlite'), () => currentTurnTime)`（与 `evals/dolphinbench/service.ts:84` 一致），使 `InboxStore`、`EvaluationChat` 与 `paRuntime.useClock` 完全共享同一逻辑时钟。


### Author Resolutions

- **R1-W1**: `accepted` — 已核实 `evals/memory/README.md` 位于 `tests/contract/test_eval_suite_readme_contract.py` 的 `_LEGACY_UNMIGRATED_SUITES`。已修订 `motivation.md` §影响范围与 `design.md` §涉及范围 / §既有约束 / §关键决策 #5，明确 `halo` 与 `dolphinbench` 同步 §5/§9，`memory` 仅在既有接线章节更新说明且不迁 9 节模板，`change-workflow.md` 同步规则兼容 legacy 套件。
- **R1-W2**: `accepted` — 已修订 `design.md` §接口与数据流，明确 `handleTaskExecutionChanged(agentId, { recover = false, reset = false })`（`recover: true` 调 `tasks.recover([agentId])`，否则调 `tasks.changed(agentId, options?.reset ?? false)`，完整保留 HALO `reconsider=false` 语义）以及 `tickLogicalClock(nowMs, { runProactive = true, runBackground = false, beforeProactive })` 的显式默认值；`evaluationGatewayHooks` 同步补齐 `resetOnChange?: boolean`（默认 `false`）。
- **R1-W3**: `accepted` — 已修订 `design.md` §接口与数据流与 §风险与回退·风险 3，统一合约扫描口径为两层断言：① 扫描 `apps/node/src/main.ts` 与 `evals/` 全部非测试 `.ts`/`.tsx`/`.js`/`.mjs`（排除 `*.test.*` 与 `tests/`，剥离注释）禁止裸实例化 4 个 PA 核心类；② 显式断言 4 个 PA 宿主入口均调用 `assemblePersonalAssistantRuntime(`。
- **R1-R1**: `accepted` — 已采纳并写入 `design.md` §`EvaluationChat` 增量接口，`attachTaskRuntimeHooks` 按字段浅合并，不覆盖构造期已配置的 `taskRuntimeHooks.state`。
- **R1-R2**: `accepted` — 已采纳并写入 `design.md` §新增接口，为 `assemblePersonalAssistantRuntime` 增加按 `proactive` 参数收窄返回类型的重载，并明确 `stop()` 幂等先 `await stopWatchers()` 再 `await globalAgent.stop()`。
- **R1-R3**: `accepted` — 已采纳并写入 `design.md` §关键决策 #4，在 `evals/owner-chat-product.ts` 同步将 `() => currentTurnTime` 传入 `new InboxStore(...)`。


## Round 2

- **reviewer_target**: `change-design-reviewer` (independent subagent `c8a0f49b-9074-4266-8fe0-1a4a5312ac2f`)
- **review_mode**: `delta`
- **mode_reason**: Re-review following Round 1 `Issues Found`; changes are bounded to closing R1-W1/R1-W2/R1-W3 and incorporating R1-R1/R1-R2/R1-R3 (README legacy distinction, `handleTaskExecutionChanged`/`tickLogicalClock` defaults, contract scan scope unification, `attachTaskRuntimeHooks` merge semantics, `assemblePersonalAssistantRuntime` overloads + idempotent `stop()`, and `owner-chat-product.ts` `InboxStore` clock). Core architecture, dependency boundaries, 5-platform parity matrix, delta-spec, review plan, and M1 scope are unchanged.
- **started_at**: `2026-12-08T14:37:06+09:00`
- **completed_at**: `2026-12-08T14:37:56+09:00`
- **duration**: `50s`

### Verdict

**Approved** (`0 CRITICAL` / `0 WARNING` / `0 Recommendations`)

### Coverage 与证据

1. **本轮变更面核对（delta）**
   - **README 契约分层**（`motivation.md:89`、`design.md:16, 27, 95`）：已明确区分采用 9 节契约的 `evals/halo/README.md`、`evals/dolphinbench/README.md`（同步 §5/§9）与位于 `_LEGACY_UNMIGRATED_SUITES` 的 `evals/memory/README.md`（仅在既有《与真实 PA 的一致性及保留差异》/《边界与维护位置》更新说明，不迁 9 节模板）；`docs/development/change-workflow.md` 同步条款保持同样兼容口径，不再触发 `test_legacy_unmigrated_eval_suites_allowlist_stays_minimal` 风险。
   - **共享装配接口与重载/默认值**（`design.md:114–195, 210–214`）：
     - 核对 TypeScript 签名（在 `tsconfig.base.json` `strict: true` + `declaration: true` + `verbatimModuleSyntax: true` 约束下）：`PersonalAssistantProactiveOptions`、`PersonalAssistantRuntimeOptions<TProactive>`、`PersonalAssistantRuntime<TProactive>` 与 3 条 `assemblePersonalAssistantRuntime` 重载对 `proactive: { ... }`（收窄为 `ProactiveCoordinator`）、`proactive: false`（收窄为 `undefined`）及联合类型调用方均精确解析，无歧义且保持 `proactive` 必填决策约束。
     - `handleTaskExecutionChanged(agentId, { recover?: boolean; reset?: boolean })` 与 `evaluationGatewayHooks({ defaultAgentId?, recoverOnChange?, resetOnChange?, onError? })` 明确 `recover` 默认 `false`、非 recover 分支透传 `options?.reset ?? false`，与 `apps/node/src/main.ts:473`（`recover: true`）和 `evals/halo/service.ts:384`（`changed(targetAgentId, false)`）完全等价。
     - `tickLogicalClock(nowMs, options?)` 明确 `runProactive = true`、`runBackground = false`，调用顺序 ① `expireDueEventCues` → ② `runBackground === true` 时 `tickBackground` → ③ `beforeProactive` → ④ `runProactive !== false && proactive` 时 `proactive.tick`（及 `runBackground === true` 补一次 `tickBackground`），分别精确匹配 Node（`beforeProactive: heartbeat.tick`）与 HALO（`runBackground: true`）。
     - `stop()` 幂等先 `await stopWatchers()` 再 `await globalAgent.stop()`，核对 `TaskExecution.stopExpiryWatcher` 与 `ProactiveCoordinator.stop` 均为幂等操作，既 100% 保持 Node 两段式停机顺序，也防止单阶段宿主遗漏 watcher 停机。
   - **`EvaluationChat.attachTaskRuntimeHooks` 与 `owner-chat-product.ts` 时钟对齐**（`design.md:91, 200–206`）：明确按字段合并与 `taskRuntimeHooks` 浅合并（保护构造期 `state` 钩子）；`evals/owner-chat-product.ts` 的 `InboxStore` 同步接入 `() => currentTurnTime`。
   - **合约守卫两层口径**（`design.md:215–218, 250`）：两处描述已完全统一为“全域非测试 `evals/` + `apps/node/src/main.ts` 去注释禁裸实例化 + 4 个 PA 宿主入口必调 `assemblePersonalAssistantRuntime(`”，无非 `service.ts` 漏拦缺口。
   - **文档完整性复验**：实跑 `./scripts/docs-check` 通过（`249 maintained Markdown sources, 75 required routes`）。

2. **未受影响部分继承声明**
   - 架构总览、依赖红线与职责放置、Node 初始化与停机顺序、五端对齐矩阵、本次审查安排、`no spec delta`、一次性部署迁移、Runbook 与 M1 Milestone 范围及退出标准均未发生实质变化：`retained_from: Round 1`（见 Round 1 Coverage 第 1、4、5、6 项证据）。

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-W1` | `accepted` | `motivation.md:89` 与 `design.md:16, 27, 95` 已精确区分 `halo`/`dolphinbench`（§5/§9）与 legacy `memory`（既有接线章节，不迁 9 节模板），与 `test_eval_suite_readme_contract.py:24–32` 一致。 | `closed` |
| `R1-W2` | `accepted` | `design.md:157–184, 212, 214` 已显式收口 `handleTaskExecutionChanged` 的 `recover = false` / `reset = false` 语义、`evaluationGatewayHooks.resetOnChange` 及 `tickLogicalClock` 的 `runProactive = true` / `runBackground = false` 默认值，完整保留 Node 与 HALO 行为不变性。 | `closed` |
| `R1-W3` | `accepted` | `design.md:215–218, 250` 已统一两层静态合约断言口径，覆盖 `evals/` 全部非测试 JS/TS 脚本与 4 个 PA 宿主入口。 | `closed` |
| `R1-R1` | `accepted` | `design.md:206` 已明确 `attachTaskRuntimeHooks` 按字段浅合并，不覆盖构造期 `taskRuntimeHooks.state`。 | `closed` |
| `R1-R2` | `accepted` | `design.md:114–123, 149–156, 169–170, 186–195` 已补齐 `assemblePersonalAssistantRuntime` 三条重载及 `stop()` 幂等兜底。 | `closed` |
| `R1-R3` | `accepted` | `design.md:91` 已纳入 `evals/owner-chat-product.ts` 的 `InboxStore` 逻辑时钟对齐。 | `closed` |

### Issues

无。

### Recommendations

无。
