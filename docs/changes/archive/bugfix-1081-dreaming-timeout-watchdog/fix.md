# bugfix-1081 为后台知识整理（Dreaming）增加 1 小时总超时看门狗

## Relations

- Related: feat-676-role-memory-dreaming, refactor-893-shared-pa-runtime-assembly

## 原始报告与确认决策

- 用户需求与对齐设计（问题 #7）：
  1. 为后台知识整理（Dreaming）增加 **1 小时（`60 * 60 * 1000` ms）总超时看门狗（watchdog）**，覆盖 DSH 与外部 CLI 两条 Dreaming 路径；同时支持通过构造参数/选项注入较短值以便单测确定性验证。
  2. 超时触发时可靠收口：
     - 到时触发 `AbortController.abort(...)` 并带明确超时原因（`dreaming_timeout`）；
     - 确保 `whenIdle()` / 底层执行即便未即时响应 abort 也不会让 `finally` 永久卡死，必须可靠释放 `this.active`、`this.maintenance`、`finishMaintenance`、`KnowledgeRuntime.busy`（`UpdateBarrier`）和 `proactive_nightly` 门禁；
     - 将本次 Dreaming 运行标记为明确终态（超时失败，若已有部分已保存回执则保留 `partial`）并产出清晰的 `host_receipt` / 日志；
     - 正常结束或提前取消时务必 `clearTimeout`（并 `unref()`），不得遗留悬挂定时器。

## 现象 / 复现

1. 当 DSH Dreaming 单轮执行出现多步工具死循环、工具卡死或外层分页循环拖延时，维护任务永不结束。
2. 持续占用 `Dreaming.active`（阻塞后续 Dreaming 启动）、`KnowledgeRuntime.busy`（阻塞自动更新 `UpdateBarrier`）以及 `proactive_nightly` 夜间规划门禁（`nightlyStatus().completed` 为 `false` 且 `failures` 不增长）。
3. 外部 CLI Dreaming 同样缺乏总超时约束，且 `CliDreamingRunner` 未把 `AbortSignal` 传入 `openCliWorker()`。

## 根因

1. `packages/dsh-integration/src/knowledge/dreaming.ts:502` 创建的 `AbortController` 无总时长超时/看门狗，且 `execute()` / `disposeHandle()` / `publish()` 若卡死将无限持有 `this.active` 与 `this.maintenance`。
2. `packages/dsh-integration/src/knowledge/dreaming-agent.ts:167` 与 `:220`（`finally`）中的 `handle.agent.whenIdle()` 无上限等待；即便外部发出 `abort`，若底层执行未及时响应也会导致 `finally` 永久卡住。
3. `packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts` 无总时长超时/看门狗，`request?.signal` 也未透传给 `openCliWorker()` 和 `canPublish()` / `formalDocs.apply()` / `formalDocs.remove()` 统一中止链路。

## 多端说明

Platform-Parity-Exempt: 本次修复仅收敛节点后台 Dreaming 看门狗超时与锁释放（`packages/dsh-integration` 与 `packages/cli-runtime`），不修改 `packages/product-contracts`、IM Server、Web、Desktop 或 iOS 客户端代码与协议；三端共享同一后端 Dreaming 状态语义。

## 修复

1. **DSH Dreaming 看门狗与有界等待（`packages/dsh-integration/src/knowledge/dreaming.ts`、`packages/dsh-integration/src/knowledge/dreaming-agent.ts`）**：
   - 新增默认 1 小时常量 `DEFAULT_DREAMING_TIMEOUT_MS = 60 * 60 * 1000` 及构造选项 `timeoutMs?: number`、`abortGraceMs?: number`（默认 `min(5s, max(50ms, timeoutMs))`）。
   - `Dreaming.start()` 挂载 `unref()` 看门狗定时器；超时触发时记录含 `dreaming_timeout` 的告警日志、以 `Error("dreaming_timeout: ...")` 调用 `controller.abort(...)`，并在 `abortGraceMs * 3` 后兜底执行 `forceSettle()`。
   - `forceSettle()` 通过 `forceSettling` 唯一终结权防止提前返回的 `execute()` 抢占结果；先按对象身份释放 `this.active`、`this.maintenance`（含子阶段 `childWork`），再以 `abortGraceMs` 有界超时推进 `owner.failures++` / `owner.retryAt`、`saveRun()`、`publish()`（含 `dreaming-receipt` 去重追加、有界 `flush()` 与有界 `finishMaintenance()`）和异步句柄 `dispose()`，彻底避免阻塞 `KnowledgeRuntime.busy`（`UpdateBarrier`）与 `proactive_nightly` 门禁。
   - 在 `no_eligible_increment`、`deferred_below_min_volume`、`commitProgress`、`model()`、`extract()`（含 `atomicWrite` / `summaries.put` / `saveRun` 后）及 `runDreamingAgent()`（`agents.create()` 返回后、`opened`/`startMaintenance` 前）补齐 `work.finalized` / `signal.aborted` 守卫与 `maintenanceIds` 兜底清理，防止迟到恢复篡改 `owner` 缓存、回写 `completed`、重复落盘或泄漏 `this.maintenance`。
   - `dreaming-agent.ts` 通过 `awaitWhenIdleOrAbort()` 对循环内（`:230`）和 `finally`（`:289-291`）的 `handle.agent.whenIdle()` 均做有界等待，并将 `abortReasonMessage(signal)` 透传给 `handle.agent.cancel(...)`。
   - 正常结束或提前取消时在 `finish()` 中 `clearTimeout` 清理全部定时器，不触发误超时也不遗留悬挂定时器。

2. **外部 CLI Dreaming 看门狗与共享 `AbortSignal` 链路（`packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts`）**：
   - 新增默认 1 小时常量 `DEFAULT_CLI_DREAMING_TIMEOUT_MS = 60 * 60 * 1000` 及构造选项 `timeoutMs?: number`、`abortGraceMs?: number`。
   - `CliDreamingRunner.run()` 遇到已中止的 `request.signal` 直接返回 `skipped / cancelled` 不启动定时器；否则创建统一 `runController` 并透传至 `openCliWorker({ signal })`、`canPublish()`、`formalDocs.apply()` 与 `formalDocs.remove()`。
   - `runStatelessCliTurn()` 对 `openCliWorker()` 握手、`worker.send()` 与 `worker.close()` 全部实行中止竞态与 `abortGraceMs` 有界收口，超时后自动关闭迟到子进程（`openTimedOut`），并通过 `isFinalized` 守卫避免终态回执写入后补写滞后事件。
   - 覆盖 `!rolloutSummary && !canPublish()` 超时分支、 `getMemoryContext()` / `formalDocs.status()` 后的超时与取消检查、手动 `request.signal` 中止记为 `cancelled`（不误报 `dreaming_timeout`），以及 `changedPaths.length > 0` 时的 `partial` 终态摘要。
   - `watchdogTimer` 与 `forceTimer` 均调用 `unref()` 并在收口时 `clearTimeout`、移除 `request.signal` 监听，按任务对象身份安全释放 `this.inFlight` 并清理临时沙箱目录。

3. **回归单测**：
   - 新增 `packages/dsh-integration/tests/dreaming-timeout-watchdog.test.ts`（7 例）：覆盖默认 1 小时常量、`whenIdle()` 卡死超时收口/回执/`UpdateBarrier`/`nightlyStatus`/后续重启、外层 RPC 忽略 abort 兜底强结算与防驱逐新任务、正常完成与手动中止无误超时无定时器泄漏、`handle.dispose()` 卡死与 `partial` 终态保留、`agents.create()` 迟到失败防 `maintenance` 泄漏、以及 `extract()` 嵌套子阶段防双结算。
   - 新增 `packages/cli-runtime/tests/cli-dreaming-timeout-watchdog.test.ts`（6 例）：覆盖默认 1 小时常量、挂起 CLI 子进程超时终止（含 PID 退出验证）与后续运行恢复、`getMemoryContext()` 挂起强结算防污染、正常完成与手动 `request.signal` 中止无误超时、预中止信号不启动定时器与 `openCliWorker` 握手挂起超时、以及 `!rolloutSummary && !canPublish()` 超时终态报告。

## 本次审查安排

- 独立 `change-code-review`（只读 `research` subagent）：审查 `origin/develop...HEAD` diff、定时器清理、锁释放与并发竞态、超时终态与 `host_receipt` 语义及单测覆盖。

## 验证

- **编译与类型检查**：`tsc -p packages/product-contracts/tsconfig.json`、`tsc -p packages/channels/tsconfig.json`、`tsc -p packages/personal-assistant/tsconfig.json`、`tsc -p packages/cli-runtime/tsconfig.json`、`tsc -p packages/dsh-integration/tsconfig.json` 与 `tsc -p apps/node/tsconfig.json --noEmit` 全部通过（0 错误）。
- **Dreaming 超时看门狗与核心单测**（8 文件 37/37 通过）：
  - `packages/dsh-integration/tests/dreaming-timeout-watchdog.test.ts`（7/7）
  - `packages/cli-runtime/tests/cli-dreaming-timeout-watchdog.test.ts`（6/6）
  - `packages/dsh-integration/tests/dreaming-recovery.test.ts`（8/8）
  - `packages/dsh-integration/tests/dreaming-scheduling.test.ts`（2/2）
  - `packages/cli-runtime/tests/cli-dreaming-work-edge-cases.test.ts`（2/2）
  - `packages/cli-runtime/tests/cli-dreaming-sources.test.ts`（8/8）
  - `packages/cli-runtime/tests/cli-dreaming-work-recording.test.ts`（2/2）
  - `packages/cli-runtime/tests/cli-dreaming-and-rehydration.test.ts`（2/2）
- **DSH 运行时回归测试**（复审修复后已重跑，2 文件 18/18 通过）：
  - `packages/dsh-integration/tests/dreaming-runtime.test.ts`（6/6）
  - `packages/dsh-integration/tests/dreaming-incomplete-runtime.test.ts`（12/12）
- **架构契约测试**：`tests/contract/test_runtime_dependency_contract.py`（16/16 通过）。
