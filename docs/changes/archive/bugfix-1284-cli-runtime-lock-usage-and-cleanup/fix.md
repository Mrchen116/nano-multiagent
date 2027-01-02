# bugfix-1284: 修复 Codex Native writer 锁碰撞、被动群消息 relay 滞留、CLI 主引擎 context_used 失真与测试子进程泄漏

## Relations

- Related: [feat-932-cli-main-agent-runtimes](../feat-932-cli-main-agent-runtimes/spec.md)、[bugfix-1230-cli-main-hibernate-ownership](../bugfix-1230-cli-main-hibernate-ownership/fix.md)

## 原始报告

针对近期线上运行与本地测试暴露的 4 项关联运行时可靠性与可观测性缺陷（`OPT-14` Part 1 / Part 2、`OPT-09` `context_used` Bug、`OPT-16` 测试僵尸/孤儿进程泄漏）：

1. **Codex Native `already has an active writer` writer-lock 碰撞（`OPT-14` Part 1）**：
   - Codex 主运行引擎在休眠恢复、配置切换或异常退出后重连 `thread/resume` 时偶发 `already has an active writer`，导致会话恢复失败且缺乏定向退避与孤儿进程串行回收。
2. **`attention=0` 被动群消息 `relay_tasks` 永久滞留 `status='sent'`（`OPT-14` Part 2）**：
   - 未 `@Agent` 的被动群聊背景消息（`attention=0`）经模型通知回执 `delivery_status='sent'` 后，若模型合理选择不调用 `inbox(action="read")`，`relay_tasks` 永久停留在 `status='sent', receipt_status='sent'`（持续命中全仓 `status IN ('queued','sent','accepted')` 活跃查询）。
3. **CLI 主引擎 `context_used` / `context_window` 投影失真（`OPT-09`）**：
   - 外部 CLI 主引擎在单轮多次模型调用中返回显式当前窗口占用 `context_used` 与窗口上限 `context_window`，但 `CliMainRuntime` 落盘事件与 PA 投影链路将其丢弃并用累计 `inputTokens + cacheReadTokens` 覆盖 `context_used`，导致上下文占比失真且 `context_window` 丢失。
4. **测试子进程组清理泄漏（`OPT-16`）**：
   - `apps/node/tests/`（`nano-process-update-*`、`nano-desktop-update-*`、`cli-main-node-bootstrap`）与 `packages/cli-runtime/tests/`（`nano-delayed-reap-*`、`fake-codex*.mjs`）在异常、失败或超时路径下未能确定性回收 `detached: true` / 停驻（`T` 状态）子进程组，导致 macOS 长期累积孤儿 Node 进程。

## 现象 / 复现

1. **Codex writer-lock 碰撞**：
   - `CliProcess` 未公开 `pid`，`CliMainRuntime` 仅持有 `slot.driver` / `slot.process` 引用而未按 `(agentId, cliSessionId)` 追踪已派生的 OS PID；当上一次 `close()` 超时或提前返回而 OS 进程仍短暂存活时，`ensureLiveDriver` 可能启动第二个 `codex app-server` 并发执行 `thread/resume`，触发 Codex 返回 `already has an active writer`。
   - `drivers.ts` 的 `thread/resume` 与 `cli-main-runtime.ts` 未识别 `/already has an active writer/i`，既未对残留锁执行有界指数退避重试，也未记录清晰的 `cli_writer_lock` 诊断码。
2. **被动群消息 `relay_tasks` 永久卡在 `status='sent'`**：
   - `InboxStore.deliverNotifications()` 在模型收到未读快照并响应后将通知内消息从 `accepted` 推进为 `sent`；IM Server `gateway-delivery-receipts.ts` 先将 `message_receipts` 推进至 `1`（`received`），再直接执行 `UPDATE relay_tasks SET status='sent', receipt_status='sent'`。
   - 对于未寻址的被动群背景消息（`attention=0`），模型不会强行打开读取（不产生 `ingestions` 与 `turn/end` 的 `completed` 回执），因此 `relay_tasks` 永久滞留 `status='sent', receipt_status='sent'`。
3. **CLI 主引擎 `context_used` / `context_window` 失真**：
   - `cli-main-runtime.ts` 的 `normalizeTurnUsage()` 仅输出 `{ inputTokens, outputTokens, totalTokens, cacheReadTokens }`，剥离了驱动上报的 `context_used` 与 `context_window`。
   - `packages/personal-assistant/src/presentation.ts` 的 `tokenUsage()` 无条件以 `last.inputTokens + last.cacheReadTokens + last.cacheWriteTokens`（多步累计输入）作为 `context_used`，且仅从 `request/context` 读取 `contextWindow`（CLI 主引擎的 `request/context` 不含 `contextWindow`），导致 `context_used` 远超单次上下文窗口且 `context_window` 为空。
4. **测试子进程组泄漏**：
   - `apps/node/tests/update-process.test.ts` 的 `finally` 与 `apps/node/tests/desktop-update-fixture.ts` 的 `onTestFinished` 仅尝试 `runCli('stop')`（依赖 `.gateway-state.json` 与 `SIGTERM`），缺少无条件进程组 `SIGKILL` 兜底；`packages/cli-runtime/tests/cli-dreaming-timeout-watchdog.test.ts` 等多份测试的 `afterEach` 仅 `rmSync(tempDirs)` 而未回收仍存活/处于 `SIGSTOP` 状态的测试子进程组。

## 根因

- **原始设计意图与必须保住的不变量**：
  - **CLI 生命周期所有权（`bugfix-1230` / `cli-hibernate-ownership.test.ts`）**：在 `slot.retiring` 尚未确认关闭前必须 fail-closed 阻止启动替换进程；`CliProcess.close()` 失败/超时后允许重试而不是永久缓存 rejection；writer-lock 冲突不得误判为 `cli_auth_required` / `cli_rate_limited`（不进入 `degraded_paused`），也不得误触发 `isCliSessionLostError`（`SessionRehydration` 丢弃原 Codex thread）。
  - **IM 回执与消息状态分离（`relay-recovery.test.ts` / `inbox.test.ts`）**：`message_receipts` 的两阶段展示（`sent` -> `received`，`read` -> `read`）独立于 `relay_tasks.status`（即使 `relay_tasks.status='completed'`，后续 `read` 仍可推进 `message_receipts` 至 `2`）；`attention=1` 的单聊 / `@Agent` / 回复 / 线程追问 / 重试 relay 与 `task_context` relay 必须保留原有在途追踪（不得在 `sent` 时提前 `completed`）。
  - **DSH 与 Worker 用量兼容（`store.test.ts` / `token-usage-fallback.test.ts` / `model-fallback.test.ts`）**：DSH 原生事件不含 `contextUsed`/`contextWindow` 时，`tokenUsage()` 必须沿用 `inputTokens + cacheReadTokens + cacheWriteTokens` 计算 `context_used`，且当 `request/context` 含 `contextWindow` 时仍以 `request/context` 优先。
  - **测试清理安全边界**：清理 helper 仅回收命中当前测试唯一 `mkdtemp` 路径或显式记录 PID 的子进程树，绝不波及测试进程自身或其进程组。
- **具体代码根因**：
  1. `packages/cli-runtime/src/drivers/cli-process.ts` 未暴露 `pid`；`packages/cli-runtime/src/runtime/cli-main-runtime.ts` 的 `detachDriver()` / `ensureLiveDriver()` 未按 `(agentId, cliSessionId)` 追踪 OS PID 并做 `terminateRuntimeTree` 升级回收；`packages/cli-runtime/src/drivers/drivers.ts` 与 `error-classification.ts` 未处理 `/already has an active writer/i`。
  2. `apps/im-server/src/gateway-delivery-receipts.ts` 对 `delivery_status='sent'` 无差别落库 `relay_tasks.status='sent'`，未区分无需消费闭环的被动未寻址群消息（`!isRelayAddressedToAgent(input, sourceMsg)`）。
  3. `packages/cli-runtime/src/runtime/cli-main-runtime.ts` 的 `normalizeTurnUsage()` 丢弃了 `context_used` / `context_window`；`packages/personal-assistant/src/presentation.ts` 的 `tokenUsage()` 未读取显式 `contextUsed` / `contextWindow`。
  4. `apps/node/tests/update-process.test.ts`、`desktop-update-fixture.ts`、`cli-main-node-bootstrap.test.ts` 及 `packages/cli-runtime/tests/` 的若干 `fake-codex` / `nano-delayed-reap` 测试缺少进程组 `SIGKILL` 回收兜底。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与集成正确性 | 1) Codex writer-lock 是否同时具备 PID 串行化（绝不在旧 PID 存活时并发启动第二个 `codex app-server`，超时升级 `terminateRuntimeTree` SIGKILL）、`thread/resume` 有界指数退避重试与 `cli_writer_lock` 诊断分类，且不破坏 `cli-hibernate-ownership` / `cli-process-close-retry` 不变量？<br>2) `attention=0` 被动群消息在 `sent` 时是否结清为 `status='completed', receipt_status='sent'` 并保留 `message_receipts` 的 `received` / 后续 `read` 推进，同时零影响 `attention=1` 与 `task_context`？历史卡住行是否由幂等迁移清理？<br>3) `normalizeTurnUsage` 与 `tokenUsage` / `projectWorkEvent` 是否保真 `context_used` / `context_window` 且不破坏 DSH / Worker 用量测试？<br>4) 测试清理 helper 是否覆盖所有受影响测试且不会误杀测试进程自身？ | `change-code-review` | 独立审查者核对 diff、`pnpm build`、`pnpm typecheck`、`packages/cli-runtime` / `packages/personal-assistant` / `apps/im-server` / `apps/node` vitest 套件及 `tests/contract/test_runtime_dependency_contract.py` 全部通过结果。 |

**关键旅程录屏**: 不录：本 bugfix 仅涉及外部 CLI 运行时生命周期与用量落盘、IM 服务端回执状态收敛及 Node/CLI 自动化测试清理（无前端视觉或交互界面改动）。

## 修复

1. **Codex Native writer-lock 防撞、PID 串行化与重试诊断（`packages/cli-runtime/src/drivers/cli-process.ts`、`error-classification.ts`、`drivers.ts`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`packages/product-contracts/src/agent-health.ts`）**：
   - 在 `CliProcess` 公开只读 `pid` 属性；在 `error-classification.ts` 新增 `isCodexActiveWriterError()` 并在 `classifyCliError('codex', ...)` 中将 `/already has an active writer/i` 归类为 `{ category: null, confirmAuthWithProbe: false, diagnosticCode: 'cli_writer_lock' }`（不误入 `degraded_paused`）；在 `classifyAgentFailure()` 中显式识别 `code === 'cli_writer_lock'`，保持 `category: 'execution_failed'`（不改变跨端 `AGENT_FAILURE_CATEGORIES` 契约且防止被正则误归类），同时在 `detail` 附带中文友好提示。
   - 在 `CliMainRuntime` 按 `(agentId, cliSessionId)` 与 slot 以 `Map<number, CliProcess | undefined>` 追踪派生 PID 及其进程句柄：
     - 进程句柄 `proc.exited === true` 时立即判定已退出并剪枝，绝不对操作系统复用后的无关 PID 发起探测或 `SIGKILL`；`reapTrackedPids` 中直发 `process.kill` 兜底仅在未注入 `terminateTree` 且 `pid > 1` 的真实 POSIX 主机上触发。
     - `detachDriver()` 在退出/清理阶段检查存活追踪 PID，若优雅关闭超时或提前返回仍见进程存活，则升级 `terminateRuntimeTree`（`SIGKILL` 兜底）并等待 OS 退出后再完成回收与清理 `slot.closing`；若强制收割仍失败，则保留 `reapError`（携带 `code: 'cli_writer_lock'`，并将先前的 `close()` 超时错误挂在 `cause` 上）而非被无码 `runtimeError` 覆盖；`finishTurnToIdleOrNext()` 同步检查 `hasLiveTrackedPid(slot)`，存在未退出追踪 PID 时保持 `'idle_warm'`（且仅在尚无 `slot.retiring`/`slot.closing` 时触发一次后台 `detachDriver`）。
     - `ensureLiveDriver()` 在启动新 `codex app-server` 前先等待/回收当前 slot 与 `(agentId, cliSessionId)` 下的所有已追踪旧 PID，绝不并发启动双实例。
   - 在 `drivers.ts`（`codex()` 的 `thread/resume`）与 `cli-main-runtime.ts`（`ensureLiveDriver` 兜底）识别 `/already has an active writer/i`，按默认 `[500, 1000, 2000, 4000]` ms（测试可注入）有界指数退避重试，并在每次重试前通过 `onBeforeResumeRetry` 回收该会话下其他孤儿追踪 PID；若子进程在重试途中直接退出（`proc.ended`），`drivers.ts` 立即上抛已消耗次数 `codexActiveWriterRetriesUsed`，外层按剩余退避预算 `delays.slice(attempt)` 重启新进程而不翻倍重试；锁冲突不触发 `SessionRehydration`，重试耗尽后在 `modelRun.attempts[].error.code` 写入 `cli_writer_lock`。
2. **修复 `attention=0` 被动群消息 `relay_tasks` 永久滞留 `status='sent'`（`apps/im-server/src/agent-health.ts`、`apps/im-server/src/gateway-delivery-receipts.ts`、`apps/im-server/src/db.ts`）**：
   - 在 `agent-health.ts` 抽出统一判定 `isPassiveUnaddressedGroupRelay(payload, sourceMsg)`，严格排除 `meta.task_context`、`meta.failure_bounce`、`meta.addressed_to_agent === true`、`meta.addressed_to_owner === true`、实时 `task_graph` 系统通知（无论来自 `sourceMsg.system_notice_json` 还是 `payload.message.system_notice`）以及 `isRelayAddressedToAgent(payload, sourceMsg)` 命中的寻址消息。
   - 在 `gateway-delivery-receipts.ts` 的 `deliveryReceipt()` 中，保持原有 `message_receipts` 推进逻辑不变（`sent -> 1`、`read -> 2` 均独立于 `relay.status`）；仅对 `conversations.type === 'group'`、`targetAgent.work_mode === 'global'`、非 `retry:` / `failure-bounce:` 且满足 `isPassiveUnaddressedGroupRelay` 的被动群消息，在收到 `delivery_status='sent'` 时将 `relay_tasks.status` 收敛为 `'completed'`、`receipt_status='sent'`、`receipt_detail='passive_observed'`；同时对 `relay.status === 'completed' && relay.receipt_status === 'sent' && relay.receipt_detail === 'passive_observed'` 放行后续 `'failed'` 回执进入 `settleGlobalFailure`（触发 `agent_health='degraded'` 且遵循 Rule 1 不刷公共失败卡片）。
   - 在 `apps/im-server/src/db.ts` 增加幂等迁移 `settle-passive-sent-relays-v1`，复用 `isPassiveUnaddressedGroupRelay` 同步收口存量卡在 `status='sent', receipt_status='sent'` 的被动未寻址 Global Agent 群消息 relay（同样排除 PA `@owner` 与实时 `task_graph` 通知）。
3. **修复 CLI 主引擎 `context_used` / `context_window` 失真（`packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`packages/personal-assistant/src/presentation.ts`）**：
   - 导出并更新 `normalizeTurnUsage()`，在保留原有 `inputTokens` / `outputTokens` / `totalTokens` / `cacheReadTokens` 的同时，完整保留 `outcome.usage` 中的 `contextUsed`（`context_used`）与 `contextWindow`（`context_window`），落盘至 `assistant/message`、`turn/end` 与 `modelRun`；当驱动仅上报 `{ context_window }` 而无任何 token 计数或 `context_used` 时返回 `undefined`，避免前端渲染虚假 `0%`。
   - 更新 `presentation.ts` 的 `tokenUsage()`：存在显式非负有限 `last.contextUsed`（或 `last.context_used`）时优先作为 `context_used`，避免被多步累计 `inputTokens + cacheReadTokens` 覆盖；当 `request/context` 未提供 `contextWindow` 时，自动沿用 `last.contextWindow`（或 `last.context_window`），并经 `work-projection.ts` 完整透传到 `turn_end.payload.usage`。
4. **修复测试子进程组泄漏（`tests/process-cleanup.ts`、`apps/node/tests/{update-process.test.ts,desktop-update-fixture.ts,cli-main-node-bootstrap.test.ts,process-cleanup.test.ts}`、`packages/cli-runtime/tests/{cli-dreaming-work-recording.helpers.ts,cli-dreaming-timeout-watchdog.test.ts,cli-dreaming-work-recording.test.ts,cli-dreaming-work-edge-cases.test.ts,degraded-reap-and-workers.test.ts,cli-dreaming-schedule-and-retry.test.ts,cli-dreaming-wake-and-prelaunch.test.ts,security-gate-and-runtime.test.ts,codex-writer-lock-retry.test.ts,cli-tracked-pid-reap.test.ts,cli-usage-and-cleanup.test.ts}`）**：
   - 抽离唯一共享测试清理 helper `tests/process-cleanup.ts`（`reapTestProcesses`，消除 `apps/node` 与 `packages/cli-runtime` 的重复分叉）：仅在 Windows 解析 JSON `parent` 并经 `SystemRoot\System32\taskkill.exe` 清理；在 POSIX 侧单次调用 `ps` 构造自身及完整祖先链 PID/PGID 保护集；传入 `markerPaths` 时校验 `pidFiles`/`pids` 对应命令行命中 `markerPaths`（防止 OS PID 复用误杀无关进程）；`ps` 不可用（如沙箱 `EPERM`）时禁用负 `-pgid` 进程组强杀且不盲杀未校验历史 PID；`SIGSTOP` 测试均补 `try/finally` `SIGKILL` 兜底。
   - 在 `update-process.test.ts`、`desktop-update-fixture.ts` 记录所有派生的 detached gateway PID，并在 `finally` / `onTestFinished` 中无条件执行进程组清理；在 `cli-runtime` 相关测试的 `afterEach` / `temps.cleanupAsync()` / `finally` 中无条件执行 `reapTestProcesses` 并在 `nano-delayed-reap-*` 结束前等待 `runner.whenIdle`。

## 验证

- **编译、类型检查与静态/契约门禁**：
  - `pnpm build && pnpm typecheck`：全仓构建与类型检查通过（exit 0）。
  - `python3 scripts/check_source_size.py`：0 阻断。
  - `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py tests/contract/test_client_contract_parity.py -q`：**31 passed**（全部新增测试文件均 `<= 400` 行：`codex-writer-lock-retry.test.ts` 293 行、`cli-tracked-pid-reap.test.ts` 271 行、`cli-usage-and-cleanup.test.ts` 179 行、`process-cleanup.test.ts` 175 行）。
  - `python3 scripts/change_unit_ids.py check && python3 scripts/docs_check.py`：通过。
- **新增与修改回归测试**：
  - `packages/cli-runtime/tests/codex-writer-lock-retry.test.ts`（4 tests）：覆盖 `cli_writer_lock` 分类、真实子进程 Codex `thread/resume` 有界退避重试成功且不触发 `SessionRehydration`、锁持续失败写入 `cli_writer_lock` 且不降级、以及子进程在重试途中退出按剩余预算重启不翻倍重试。
  - `packages/cli-runtime/tests/cli-tracked-pid-reap.test.ts`（4 tests）：覆盖 `(agentId, cliSessionId)` PID 串行化与 `SIGKILL` 升级 / fail-closed、`driver.close()` 超时后再 `reapTrackedPids()` 失败保真 `code === 'cli_writer_lock'`（含 `cause`）、已退出 `CliProcess` 剪枝防复用 PID 误杀、以及 `finishTurnToIdleOrNext()` 存在残留追踪 PID 时不误报 `'hibernated'`。
  - `packages/cli-runtime/tests/cli-usage-and-cleanup.test.ts`（4 tests）：覆盖 `normalizeTurnUsage` 保真 `contextUsed`/`contextWindow` 且仅传 `{ context_window }` 返回 `undefined`、`CliMainRuntime` 落盘透传、以及 `reapTestProcesses` 清理 `SIGSTOP` 子进程组（含 `try/finally` 兜底）与祖先链保护。
  - `packages/product-contracts/tests/agent-health.test.ts`（9 tests）：覆盖 `classifyAgentFailure` 对 `code: 'cli_writer_lock'` 保持 `execution_failed` 并输出中文写锁提示。
  - `packages/personal-assistant/tests/token-usage-fallback.test.ts`（5 tests）：覆盖 `tokenUsage()` 与 `projectWorkEvent()` 优先采用显式 `contextUsed` 及 `contextWindow` 优先级。
  - `apps/im-server/tests/gateway-delivery-receipts.test.ts`（4 tests）：覆盖被动未寻址群消息 `sent` 收敛及 `1 -> 2` 已读推进、`passive_observed` 后收到 `'failed'` 放行进入 `settleGlobalFailure`、PA `@owner`（`addressed_to_owner: true`）与实时 `task_graph` 通知不误结案、以及 `settle-passive-sent-relays-v1` 存量迁移精确过滤。
  - `apps/node/tests/process-cleanup.test.ts`（5 tests）：覆盖 `SIGSTOP` 进程组清理（含 `try/finally`）、祖先链保护、历史复用 PID 命令行校验防误杀、`ps` 失败禁用负 `-pgid` 强杀、以及 Windows `SystemRoot\System32\taskkill.exe` 路径解析。
- **扩大套件回归**：
  - `packages/cli-runtime`、`packages/product-contracts`、`packages/personal-assistant`、`apps/im-server`、`apps/node`（含 `update-process.test.ts`、`cli-main-node-bootstrap.test.ts`）20 个受影响 Vitest 测试文件全部通过；`ps` 核实本轮测试产生 **0 个** 残留孤儿进程。
