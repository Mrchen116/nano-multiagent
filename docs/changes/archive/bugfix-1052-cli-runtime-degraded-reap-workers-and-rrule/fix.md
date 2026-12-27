# bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule: 修复 CLI 主引擎降级进程回收、委派 Worker 闲置回收与多轮续连及 RRULE BYWEEKNO 周过滤

## Relations

- Related: `feat-932-cli-main-agent-runtimes`, `feat-948-cli-main-parity`, `feat-788-agy-worker-runtime`, `feat-1003-thread-worker-rebind`

## 原始报告

代码审计（`CLI-7`、`CLI-8`、`CLI-9`）发现 `@nano/cli-runtime` 在主引擎健康降级、一级外部 CLI Worker 生命周期及 `HostScheduler` RRULE 日历计算中存在 3 个跨平台缺陷：

1. **`CLI-7`**：`CliMainRuntime.handleTurnFailure` 在识别出 `cli_auth_required` 或 `cli_rate_limited`（`healthCategory`）后提前返回，既未调用 `detachDriver(slot)` 回收已失活/未登录的 CLI 子进程，也未启动空闲休眠定时器；导致该子进程永久驻留泄漏，且用户在终端完成 `codex login` / `claude login` 重新登录后发送新消息时，仍复用旧进程内存中的过期未认证状态而持续失败。
2. **`CLI-8`**：`LocalCliWorkers` 在委派 Worker 回合结束后从不关闭 `worker.driver` 与 `workerReportBridge` 套接字/临时目录，`CliMainRuntime.hibernateSession` 休眠主会话时也忽略了 `slot.workers`，造成长期运行后残留大量闲置 CLI 进程；同时对于每轮自动退出的 `antigravity`（`agy acp --process-per-session`，回合结束后 `driver.ended === true`）或已回收的 Worker，后续 `delegate_worker(action="send")` 与话题用户回复 `deliverThread()` 直接报 `Worker <id> is unavailable in this session` 或 `{ delivered: false }`，未像 `dsh-integration` 的 `LocalWorkers` 那样通过 `worker.cliSessionId` 重新打开会话。
3. **`CLI-9`**：`HostScheduler` 的 `recurrence.ts` 在 `parseRRule()` 中解析并接受了 `FREQ=YEARLY;BYWEEKNO=...`，且 `daysOfYearMatching()` 在存在 `byWeekNo` 时清除了默认月份限制，但漏掉了按 RFC 5545 §3.3.10 周序号过滤候选日期，导致年度 `BYWEEKNO` 定时任务每年误触发 12 次至 52+ 次而非仅在指定周触发。

Platform-Parity-Exempt: Backend-only @nano/cli-runtime subprocess health reaping, delegated worker session lifecycle, and HostScheduler RFC 5545 BYWEEKNO recurrence filtering; no client protocol, contract, or UI surface changes.

## 现象 / 复现

- **重新登录后外部 CLI 主助手仍报未登录且旧进程不退出（`CLI-7`）**：当 `codex` / `claude` / `acp:*` 主助手因凭据过期或限流进入 `degraded_paused` 后，原 CLI 子进程一直存活；用户在终端重新执行登录命令后再发消息，仍命中旧子进程并继续失败。
- **委派 Worker 子进程与桥接套接字永久泄漏、Antigravity 多轮委派断连（`CLI-8`）**：外部 CLI 主助手每调用一次 `delegate_worker`，子进程和 `nano-w-*` 桥接服务在任务完成后仍常驻不退（即使主会话 15 分钟休眠也不释放）；使用 `antigravity` 作为话题或后台多轮 Worker 时，第二轮 `send` 或话题追问直接失败。
- **`BYWEEKNO` 年度日程高频误触发（`CLI-9`）**：创建 `DTSTART:20260101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=10` 或带 `BYDAY=MO` 的日程时，不会只年第 10 周触发，而是退化为全年每月 1 日或全年每周一触发。

## 根因

1. **`CLI-7`（源自 `feat-932-cli-main-agent-runtimes`）**：
   - **原始设计意图与不变量**：`degraded_paused` 用于暂停后台自动调度与主动唤醒并向宿主上报 `onHealthSignal`，同时保留磁盘上的 `cliSessionId` 以便用户修复登录或恢复配额后无缝续接原会话。
   - **缺陷原因**：`handleTurnFailure` 在 `if (healthCategory)` 分支提前 `return` 跳过了 `finishTurnToIdleOrNext(slot)`，漏调 `detachDriver(slot)`；下一轮 `ensureLiveDriver()` 看到 `slot.driver && !slot.driver.ended` 直接复用了旧进程。
2. **`CLI-8`（源自 `feat-932` / `feat-788` / `feat-1003-thread-worker-rebind`）**：
   - **原始设计意图与不变量**：与 `packages/dsh-integration/src/local-workers/manager.ts` 对齐——Worker 在单轮结束后立即释放空闲 CLI 子进程与临时 `workerReportBridge`，仅保留 `cliSessionId`、原话题直连来源标记与累计用量账本；后续父 Agent `send`（含 `thread_target` 显式重绑）或话题用户直投 `deliverThread` 时，使用同一 `cliSessionId` 重新拉起进程并挂载新桥，重绑失败仍通过 `thread_delegation.undelegate(reason: 'rebind_failed')` 补偿回滚。
   - **缺陷原因**：`LocalCliWorkers` 初版假设子进程永久常驻，`finish()` 未关闭 `driver`/`bridge`，`hibernateSession()` 未清理 `slot.workers`，`send()` 与 `deliverThread()` 遇到 `!driver || driver.ended` 直接拒绝而非按 `cliSessionId` 重开。
3. **`CLI-9`（源自 `feat-948-cli-main-parity`）**：
   - **原始设计意图与不变量**：零 DSH 纯 TypeScript `recurrence.ts` 须与 `@deepseek-ai/dsh-util-time`（RFC 5545 子集）语义完全一致，包括 `WKST` 周起始日、正负周序号（`1..53` / `-53..-1`）、跨年周边界日（同一年内可包含相邻周历年第 1 周或最后一周的日期）以及禁止 `BYDAY` 序数与 `BYWEEKNO` 组合。
   - **缺陷原因**：`parseRRule()` 已解析 `byWeekNo` 并拒绝 `BYDAY` 序数与 `BYWEEKNO` 混用，但 `daysOfYearMatching()` 仅把 `months` 置为 `undefined`，未实现 `BYWEEKNO` 的周历年归属计算与日期展开/过滤分支。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core-review`（`@pr-reviewer-core`） | 1. `handleTurnFailure` 在 `healthCategory` 分支断开旧 driver 后，是否立即回收失活子进程并在下一轮通过原 `cliSessionId` 拉起新进程恢复对话？<br>2. `LocalCliWorkers` 在回合结束与 `hibernateSession` 时是否无死锁地关闭闲置 `driver` 与 `bridge`，且在 `send()` / `rebind` / `deliverThread()` 时串行等待旧句柄关闭后以原 `cliSessionId` 重开，同时保住 `feat-1003` 的交还门禁与重绑失败补偿不变量？<br>3. `recurrence.ts` 的 `BYWEEKNO` 正负周号、`WKST`、跨年边界日、与 `BYDAY`/`BYMONTH`/`BYMONTHDAY`/`BYYEARDAY` 组合及 `BYDAY` 序数拒绝是否符合 RFC 5545 并与 `@deepseek-ai/dsh-util-time` 一致？ | `change-code-review` | `packages/cli-runtime/tests/degraded-reap-and-workers.test.ts`、`rrule-byweekno.test.ts`、`thread-worker-rebind.test.ts`、`main-engine-recovery.test.ts`、`host-scheduler.test.ts` 及全量单测、`typecheck`、架构依赖与测试规模契约测试 |

**关键旅程录屏**: 不录：纯后端 `@nano/cli-runtime` 子进程生命周期与日历规则计算修复，无界面改动。

## 修复

- **`packages/cli-runtime/src/runtime/cli-main-runtime.ts`（`CLI-7` & `CLI-8`）**：
  - 在 `handleTurnFailure` 的 `if (healthCategory)` 分支（`cli_auth_required` / `cli_rate_limited`）中调用 `await this.detachDriver(slot).catch(() => {})` 立即回收已失活/未登录的 CLI 子进程与 `HostMcpGateway`，同时保留磁盘上的 `cliSessionId`，确保用户重新登录后下一轮消息拉起全新进程加载新凭据并无缝续接原会话；
  - `detachDriver()` 使用 `.finally()` 清理 `slot.closing`，防止单次关闭超时污染后续会话恢复与进程停机；
  - `hibernateSession()` 同步调用 `slot.workers?.closeIdle()`，在主会话空闲休眠时一并回收所有无在途轮次的委派 Worker 子进程与桥接服务。
- **`packages/cli-runtime/src/runtime/cli-workers.ts`（`CLI-8`）**：
  - 新增 `closeWorkerRuntime()`、`openWorkerRuntime()`、`ensureWorkerDriver()` 与 `closeIdle()`：每个 Worker 回合结束（`finish()`）后在下一微任务自动关闭已结算的 `driver` 与 `workerReportBridge`（避免阻塞 `TurnEvents.onEnd` 自身 `events.finished` 结算），消除闲置子进程和临时桥接套接字泄漏，并防止 `--process-per-session` 的 `antigravity` 正常退出被误判为话题异常中断；
  - 在 `ManagedWorkerHandle` 上保留 `cliSessionId`、`hadThreadOrigin`、`requestedModel`、`requestedReasoningEffort` 与串行 `closing` 屏障；后续 `send()`（含 `thread_target` 显式重绑）与 `deliverThread()` 在旧句柄未存活时自动等待上一轮关闭完成后，通过原 `cliSessionId` 重新拉起 CLI 会话与桥接服务，重绑失败仍通过 `thread_delegation.undelegate(reason: 'rebind_failed')` 完整回滚。
- **`packages/cli-runtime/src/scheduler/recurrence.ts`（`CLI-9`）**：
  - 实现符合 RFC 5545 §3.3.10 与 `@deepseek-ai/dsh-util-time` 语义的 `week1StartOffset()` 与 `dayMatchesByWeekNo()`（按 `rule.wkst` 计算首周至少含本年 4 天的周历年归属，支持 `1..53` 与 `-53..-1` 正负周序号、53 周年份及跨年周边界日），并在 `daysOfYearMatching()` 中完成 `BYWEEKNO` 的展开及与 `BYDAY`、`BYMONTH`、`BYMONTHDAY`、`BYYEARDAY` 的组合过滤，保留 `parseRRule()` 对 `BYDAY` 序数与 `BYWEEKNO` 组合的拒绝校验。
- **`packages/cli-runtime/tests/`**：新增 `degraded-reap-and-workers.test.ts`（`CLI-7`、`CLI-8`）与 `rrule-byweekno.test.ts`（`CLI-9`）覆盖全部回归场景，并同步更新 `thread-worker-rebind.test.ts`、`main-engine-recovery.test.ts` 与 `fixtures/recovery-cli.mjs` 对齐回合结束即回收 Worker 进程的新生命周期。

## 验证

- `pnpm exec vitest run --maxWorkers=2 packages/cli-runtime/tests`：22 个测试文件全部通过（含新增 `degraded-reap-and-workers.test.ts`、`rrule-byweekno.test.ts`、`thread-worker-rebind.test.ts` 6/6 通过、`main-engine-recovery.test.ts` 38/38 通过、`host-scheduler.test.ts` 4/4 通过）。
- `pnpm --filter @nano/cli-runtime typecheck`：通过（0 错误）。
- `NANO_TEST_BASE_REF=origin/develop pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py`：18 passed。
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule`：通过。
