# feat-1146: 外部 CLI 一级 Worker 分层热驻留池与优雅空闲生命周期 — 技术方案

> 对齐 [spec.md](spec.md) · 基线 `origin/develop@2178374a0`

## Changelog

- 2026-12-24（Round 2 修订，响应 Gate 2 Round 2 审查 F9）：
  - **F9**：将 `AsyncLocalStorage<string>` 升级为带活跃令牌的 `AsyncLocalStorage<{ rootId: string; active: boolean }>`（每次 `runRootCommand` 创建独立 `token = { rootId, active: true }` 并在 `finally` 置 `token.active = false`），彻底阻断 Node.js `setTimeout` 继承 `AsyncLocalStorage` 上下文导致的锁旁路；同时将 `reason: WorkerWarmEvictionReason` 传入 `evictWarmWorker`，对 `reason === 'idle_timeout'` 强制走 `await this.runRootCommand(victimRootId, evictLocked)`（绝不原地旁路）。
- 2026-12-24（Round 1 修订，响应 Gate 2 独立设计审查 F1–F8）：
  - **F1**：弃用实例级 `Set<string>`，改用 `AsyncLocalStorage<string>`（`commandRootContext`）精确绑定当前异步调用栈持有的 `rootId`，彻底消除定时器与跨 root 淘汰时的锁旁路并发与 ABBA 死锁。
  - **F2**：在 `LocalWorkers.control(action='stop')` 补齐 `await this.close(id)`，并在 `this.close(id)` 入口统一 `this.warmPool.cancel(id)`，消除空闲热 Worker 停止后遗留已 `abort` 僵尸 `Active` 的漏洞。
  - **F3**：严格区分 **idle 态复用**（全量漂移重建：含 `cli.ended`、`hasThread`、`acpSignature`、`pluginSignature`、`hasComputer && !nextRelease`、`!hasComputer && syncWorkerAuthOnly() === true`）与 **running/starting 态 steer**（不强杀已运行中的自定义 ACP 或电脑会话，守住 `global-agent.md` L607）；`LocalCliWorkers` 在写 `worker.state = 'running'` 前先捕获 `wasRunning`；新增 `pluginSignature` 覆盖插件增/删/改全场景。
  - **F4**：在 `LocalWorkers.onEnd`（`active.hasThread === isStillDelegated`）与 `LocalCliWorkers.finish`（`runtimeFingerprint?.hasThread === Boolean(worker.thread)`）增加线程模式一致性准入条件，防止运行中 `undelegate`/`releaseThread` 后把残留 `nano-thread` 进程纳入热池。
  - **F5**：封闭 `LocalWorkers` 四处边界：`releaseComputerSeat()` 移入 `runRootCommand(root.id, ...)` 锁内二次校验后执行；`reportDeliveryFailed` 按 `turnActivationId` + `bridge` 身份判定强制关闭；`control('send')` 中 `activate()` 抛错或取消后 fail-closed 清理已摘池 `live`（`LocalCliWorkers.send()` 在 `bind()` 成功后、`try` 内再摘池）；`ctx.effect` 停机首行调用 `this.warmPool.dispose()`。
  - **F6**：明确共享 `WorkerWarmPool` 按条目注册 `onEvict: (reason) => Promise<void> | void`、同步摘池并 `clearTimeout` 后再执行异步淘汰、`prepareForLaunch()` `await` 淘汰结果而 `LocalCliWorkers.finish()` 保持非阻塞触发防 `events.finished` 死锁；补齐 `CliMainRuntime.recoverAgent()`（`switching=true`）与 `update.prepare`（返回 `{ ready: true }` 前）调用 `slot.workers?.closeIdle()`。
  - **F7**：修正 active unit 阶段相对链接层级为 3 层（归档移动至 `docs/changes/archive/` 时再同步调整并通过 `docs_check.py` 校验）。
  - **F8**：`acpSignature` 与 `pluginSignature` 均采用规范化 JSON 的 SHA-256 哈希（严禁在内存中明文缓存 `acpLaunch.env` 密文），重建时刷新 `ensureWorkerRedactor`；补全 `thread-delegated-workers-cli.test.ts` Turn 3 热保留与 `shutdown()` 清理覆盖。
- 2026-12-24：初版技术方案，建立共享 `WorkerWarmPool` 并统一接入 `LocalCliWorkers`（`cli-runtime`）与 `LocalWorkers`（`dsh-integration`）。

## 现状分析

### 涉及范围与精确代码落点

| 位置 | 现状实现 | 缺陷与影响 |
|---|---|---|
| [cli-workers.ts](../../../../packages/cli-runtime/src/runtime/cli-workers.ts) L198、L488–493 | `finish()` 无条件调用 `closeWorkerRuntime()`；`onActivity` 在 `driverRef.ended && handle.thread && handle.state === 'completed'` 时直接调用 `finish(handle, 'failed', ...)` | ① 每次回合结束 0 秒强杀 CLI 与其子进程树（本地预览当场死链、每次多轮对话都冷启动）；② 若进程处于空闲态并自行退出，会误拆仍可通过 `cliSessionId` 恢复的直交话题 |
| [cli-main-runtime.ts](../../../../packages/cli-runtime/src/runtime/cli-main-runtime.ts) L513–540、L676–681、L2062–2095、L2554–2567 | 每个 `LiveSessionSlot` 各自持有独立 `LocalCliWorkers`，无跨会话热 Worker 上限；`hibernateSession()` 调用 `slot.workers?.closeIdle()`，但 `recoverAgent(switching=true)` 与 `update.prepare` 未释放空闲热 Worker | `CliMainRuntime` 主引擎已有 15 分钟 `idle_warm`，但下属一级 Worker 无统一热池与上限治理，切引擎或更新准备阶段也可能遗留热进程 |
| [manager.ts](../../../../packages/dsh-integration/src/local-workers/manager.ts) L347–353、L1220–1254、L1558–1565、L1665–1671、L1877–1913 | `onEnd` `finally` 无条件 `this.close(row.workerId)`；`control('stop')` 未对已 `completed` Worker 调用 `this.close(id)`；`activate()` 复用 `live` 时未校验 `live.cli.ended`、`hasComputer` 被撤权（`!nextRelease`）、插件增删（`pluginSignature`）及自定义 ACP 配置变更；未监听 `onActivity` 清理空闲死进程 | ① DSH 主引擎侧同样 0 秒强杀外部 CLI Worker；② 启用热驻留后若不补全 `stop` 清理、`activate()` 漂移校验与无死锁并发淘汰，会产生僵尸 `Active`、陈旧工具面或并发竞态 |

### 既有约束

- **依赖边界红线（[SPEC.md](../../../../SPEC.md)、[test_runtime_dependency_contract.py](../../../../tests/contract/test_runtime_dependency_contract.py)）**：`packages/cli-runtime` 严禁 import `@deepseek-ai/*`、PA、Channels、IM 或 Node；`packages/dsh-integration` 可通过公开导出 `@nano/cli-runtime` 复用共享策略。
- **运行中自定义 ACP Worker 保护（[global-agent.md](../../../specs/gateway/global-agent.md) L607）**：节点或 Agent 配置缩减、编辑或删除本地自定义 ACP 引擎时，已在运行中的既有 Worker 不得被强行中止，`delegate_worker(send/stop)` 与 `read_worker` 继续正常工作。
- **进程树清理与防泄漏**：被回收的 CLI 进程仍通过 `CliProcess.close()` → `terminateRuntimeTree(pid)` 彻底回收整棵子进程树与临时 `mcp.json` / 私有 socket，绝不放任僵尸后台进程长期残留。
- **测试文件 400 行红线（[test_test_naming_and_size_contract.py](../../../../tests/contract/test_test_naming_and_size_contract.py)）**：新增测试文件严格控制在 400 行以内，使用行为命名。
- **零 Prompt / 工具契约漂移**：本单元不修改任何模型系统提示词、工具 schema 或 IM/Web/Desktop/iOS 协议，不破坏既有 Prompt Cache 前缀与 `perf-1026-tool-schema-budget`。

### 可复用能力

- `packages/dsh-integration/src/local-workers/drivers.ts` 已直接 `export * from '@nano/cli-runtime'`，在 `@nano/cli-runtime` 新增 `WorkerWarmPool` 与指纹工具函数可同时服务两条运行时路径而无重复实现。
- `LocalWorkers.activate()`（L1220–1254）已有热复用雏形（支持 `hasThread`、`hasPlugins`、`syncWorkerAuthOnly` 检查与 `setPermission` / `setPluginApproval` 刷新），可直接扩展为严格区分 idle 与 running 的完整漂移判定。
- `CliProcess.ended` / `Cli.ended` 已在 `codex`、`claude`、`acp-driver` 统一暴露。

## 架构总览

```mermaid
flowchart TD
  END["Worker 回合结束 (onEnd / finish)"] --> LOCK_END["持锁校验 bridge 身份与 state === completed<br/>未 handback / 未交付失败 / !cli.ended<br/>有 cliSessionId 且 hasThread === isDelegated"]
  LOCK_END -- 否 --> CLOSE_NOW["warmPool.cancel(id) + 立即 close()<br/>(fail-closed / terminateRuntimeTree)"]
  LOCK_END -- 是 --> SEAT["锁内释放空闲 computer_use 独占席位<br/>(保留 CLI 与私有桥接)"]
  SEAT --> ADMIT["WorkerWarmPool.admit({ workerId, runtime, tier, onEvict })<br/>thread: codex/claude 10m, agy/acp 15m<br/>background: 2m · maxWarmIdle=3"]
  ADMIT -- "被拒 (pool=0 / TTL=0 /<br/>thread满池拒background)" --> CLOSE_NOW
  ADMIT -- "入池 (unref timer)" --> EVICT_LRU["同步摘池并 clearTimeout 最老低优 victim<br/>(先 background 后 thread) 后触发 onEvict"]
  EVICT_LRU --> CLOSE_VICTIM["AsyncLocalStorage 精确分流:<br/>同 root 原地 await / 跨 root 非阻塞入队 / 定时器 await 串行"]

  NEXT["下轮 send / deliverThread / launch"] --> CANCEL["绑定校验后 warmPool.cancel(workerId)"]
  CANCEL --> STATE{"是否 idle 复用?"}
  STATE -- "running/starting steer" --> STEER["仅 cli.ended 重建; 保留既有 hasThread/0->N 拒回<br/>绝不强杀运行中 ACP/computer 会话"]
  STATE -- "idle 复用" --> DRIFT{"!cli.ended 且 hasThread / pluginSignature /<br/>acpSignature / model / effort / computer 授权均无漂移?"}
  DRIFT -- 是 --> FAST["零冷启动直接复用<br/>刷新权限与 computer 席位"]
  DRIFT -- 否 --> PREP["关闭旧句柄 + await warmPool.prepareForLaunch()<br/>(满池先同步摘池并 await 淘汰 1 席)"]
  PREP --> OPEN["openCliWorker(sessionId) 冷恢复/新开"]
```

## 关键决策

### 1. 共享 `WorkerWarmPool` 分层策略、优先 LRU 与跨槽位异步淘汰契约（`packages/cli-runtime/src/runtime/worker-warm-pool.ts`）

- **默认参数**（集中常量导出，支持构造参数与环境变量覆盖，非法值忽略回退默认值，`0` 表示关闭对应热保留）：
  - `DEFAULT_MAX_WARM_IDLE_WORKERS = 3`（环境变量 `NANO_WORKER_MAX_WARM_IDLE`）
  - `DEFAULT_THREAD_WORKER_IDLE_MS = 10 * 60 * 1000`（10 分钟，覆盖 `codex` / `claude` 直交话题；环境变量 `NANO_WORKER_THREAD_IDLE_MS`）
  - `DEFAULT_ACP_THREAD_WORKER_IDLE_MS = 15 * 60 * 1000`（15 分钟，覆盖 `antigravity` 与自定义 `acp:*` 直交话题，与 `CliMainRuntime` `DEFAULT_CLI_IDLE_TIMEOUT_MS` 对齐；环境变量 `NANO_WORKER_ACP_IDLE_MS`）
  - `DEFAULT_BACKGROUND_WORKER_IDLE_MS = 2 * 60 * 1000`（2 分钟，覆盖普通后台 Worker 瞬时跟进修订，与 T3 Code `DEFAULT_IDLE_TIMEOUT_MS` 对齐；环境变量 `NANO_WORKER_BACKGROUND_IDLE_MS`）
- **两级优先级准入与淘汰**：
  - `tier` 分为 `'thread'`（直交话题持有中）与 `'background'`（普通后台 Worker）。
  - **禁止低优驱逐高优**：当热池已达 `maxWarmIdle` 且全部槽位均为 `'thread'` 时，新完成的 `'background'` Worker 直接返回 `{ retained: false, evictedIds: [] }` 由调用方即时关闭，绝不驱逐活跃直交话题。
  - **淘汰选型**：需要腾出槽位时（`admit` 超限或 `prepareForLaunch` 满池预腾挪），先按 `lastUsedMs` 升序（同时间戳按入池先后）在 `'background'` 中选最老者；若无 `'background'` 再在 `'thread'` 中选最老者。
- **跨槽位按条目 `onEvict` 与同步摘池契约（解决 F6）**：
  - `admit(entry)` 接收按条目绑定的 `onEvict: (reason: WorkerWarmEvictionReason) => Promise<void> | void`（使跨多个 `LocalCliWorkers` 共享同一池的 `CliMainRuntime` 能精确回调各自所属 `LocalCliWorkers` 与 `(driver, bridge)` 身份）。
  - 每次选中 `victim`（无论 `admit` 超限、`prepareForLaunch`、`evict` 或 `idle_timeout`），**同步**先 `clearTimeout(victim.timer)` 并 `this.entries.delete(victim.workerId)`，再调用 `victim.onEvict(reason)`；保证并发 `prepareForLaunch()` 绝不会选中同一个 `victim` 重复淘汰。
  - `prepareForLaunch(launchingWorkerId?)` 在选中并同步摘池 1 个最低优 `victim` 后 **`await` `victim.onEvict('pre_launch_capacity')`**（异常安全隔离），确保同 root/单运行时旧进程真实释放后再 `openCliWorker`；`admit()` 同样可返回 `Promise<{ retained, evictedIds }>`（调用方在 `TurnEvents.onEnd` 内以非阻塞 `void` 触发，绝不在 `onEnd` 内 `await driver.close()`，避免与 `drivers.ts` 中 `close()` 等待 `events.finished` 死锁）。
  - `dispose()` 同步清除全部定时器并清空 `entries`（不触发 `onEvict`，由调用方停机流程自行 `closeAll()` / 关闭 `this.active`）。
- **密文卫生指纹工具（解决 F8）**：
  - 在 `worker-warm-pool.ts` 导出 `hashAcpLaunchSignature(acpLaunch, executableOverride?)`：将 `{ command, args, mode, display_name, env(按键排序), executableOverride }` 规范化序列化后用 `node:crypto` `createHash('sha256').update(...).digest('hex')` 生成不可逆摘要，内存句柄中永不存明文 `acpLaunch.env`。

### 2. `LocalWorkers`（DSH 主引擎）精确锁归属、无死锁淘汰与全量漂移防护

- **基于带活跃令牌的 `AsyncLocalStorage` 精确锁归属（解决 F1 & F9）**：
  - 新增 `private readonly commandRootContext = new AsyncLocalStorage<{ rootId: string; active: boolean }>()` 与私有封装 `runRootCommand<T>(rootId: string, fn: () => Promise<T>): Promise<T>`：在 `this.serialize(this.commands, rootId, async () => { const token = { rootId, active: true }; try { return await this.commandRootContext.run(token, fn); } finally { token.active = false; } })` 中执行所有 root 串行命令。即使 `setTimeout` 或延迟微任务在 `commandRootContext.run(...)` 内部创建并继承了 `AsyncLocalStorage` 上下文，当原始 `runRootCommand` 结束后 `token.active` 已置为 `false`，绝不会误判为仍持有该锁。
  - 淘汰回调 `evictWarmWorker(workerId, expectedBridge, victimRootId, reason)` 同时校验 `reason` 与活跃令牌：
    - 若 `reason === 'idle_timeout'`：无条件走 `await this.runRootCommand(victimRootId, evictLocked)`（定时器到期绝不走原地分支）；
    - 否则读取 `const store = this.commandRootContext.getStore(); const heldRootId = store?.active ? store.rootId : undefined;`：
      - `heldRootId === victimRootId`：当前活跃调用栈确凿持有 `victimRootId` 锁 → 原地 `await evictLocked()`（零死锁且同 root 预腾挪确定性等待退出）；
      - `heldRootId !== undefined && heldRootId !== victimRootId`：当前持有另一 root 的锁 → 非阻塞调度 `void this.runRootCommand(victimRootId, evictLocked).catch(...)`（既严格串行在 `victimRootId` 锁下防并发篡改，又彻底消除 `rootA <-> rootB` ABBA 锁序死锁）；
      - `heldRootId === undefined` → `await this.runRootCommand(victimRootId, evictLocked)`（严格串行在 `victimRootId` 锁下，绝不旁路互斥）。
- **`control(action='stop')` 与 `close(id)` 对齐（解决 F2）**：
  - `this.close(id)` 入口首行调用 `this.warmPool.cancel(id)`。
  - `LocalWorkers.control(action='stop')` 在 `active.revoke()` / 释放 `computer_use` 授权与按需 `active.cli.stop()` 后，无条件补齐 `await this.close(id)`（与 `stopThreadWorker` L1846 一致），彻底清除空闲热 Worker 及其已 aborted `Active` 句柄。
- **严格区分 idle 态漂移重建与 running 态 steer（解决 F3 & F8）**：
  - 在 `Active` 新增 `acpSignature: string`、`pluginSignature: string`（基于排序后导出插件工具名 + schema 的 SHA-256 摘要）与 `releaseComputerSeat: () => void`（仅释放 `release?.(); release = undefined;`，不中止 `lifetime`）。
  - `activate()` 入口先保存 `const wasWarm = this.warmPool.cancel(row.workerId)`，若本函数内后续步骤在复用或重建成功前抛错且 `live` 已被摘池，在 `catch` 中对 `idle` 态且仍指向原 `live` 的句柄 fail-closed `await this.close(row.workerId)`（解决 F5.3）。
  - `const isBusy = ['running', 'starting'].includes(row.state)`：
    - **若 `live.cli.ended`**：无论状态如何，先 `await this.close(row.workerId)` 再冷恢复。
    - **若 `isBusy`（running / starting 态 steer）**：仅保留既有 `live.hasThread !== wantsThread` 与 `initialPlugins.length > 0 && !live.hasPlugins` 拒回错误；保留 `live.hasComputer` 席位刷新（`bindWorker` 失败时已由 `ComputerHost` 撤销席位 fail-closed，不强杀运行中会话）与 `!live.hasComputer` 延迟授权逻辑；**绝不因 `acpSignature` 或 `pluginSignature` 变化强杀运行中 Worker**（完全满足 `global-agent.md` L607）。
    - **若 `!isBusy`（idle 热复用）**：按序检查 `live.hasThread !== wantsThread`、`live.acpSignature !== currentAcpSignature`、`live.pluginSignature !== currentPluginSignature`；若 `live.hasComputer` 则 `const nextRelease = await bindWorker(...)`，若 `!nextRelease`（授权被撤）→ `await this.close(row.workerId)` 重建；若 `!live.hasComputer` 则 `syncWorkerAuthOnly(...)` 返回 `true`（新增授权）→ `await this.close(row.workerId)` 重建；全部通过则刷新 `setPermission` / `setPluginApproval`（及 `setComputerRelease`）并直接返回 `{ cli: live.cli }` 零冷启动复用。
  - 当需要真正 `openCliWorker(...)` 时，先 `await this.warmPool.prepareForLaunch(row.workerId)`，再刷新 `ensureWorkerRedactor(row.workerId, acpLaunch?.env)` 并启动新进程。
- **`onEnd` 锁边界、运行中解绑校验、`reportDeliveryFailed` 与停机清理（解决 F4 & F5）**：
  - `onEnd` 记录 `let reportDeliveryFailed = false`（在 `try` 内 `catch (error) { reportDeliveryFailed = true; throw error; }`），并在 `finally` 中通过 `void this.runRootCommand(root.id, async () => { ... })` 执行收口：
    - 复核 `const live = this.active.get(row.workerId); if (!live || live.bridge !== bridge) return;`
    - 读取 `latest = (await this.domain).table('workers').get(row.workerId)`。
    - 若 `reportDeliveryFailed`：只要 `latest?.activationId === turnActivationId`（未进入更新轮次）即立即 `await this.close(row.workerId)`（即使 `notify` 在落库前抛错也不漏关）。
    - 否则要求 `latest?.state === state`：
      - 判定 `const isStillDelegated = this.isThreadDelegated(row.workerId)`；
      - 判定热入池资格：`const canKeepWarm = state === 'completed' && !suppressedHandback && !live.cli.ended && Boolean(latest.sessionId) && live.hasThread === isStillDelegated;`（覆盖运行中 `undelegate`/`releaseThread` 导致的 `hasThread` 不一致，F4）；
      - 若 `!canKeepWarm`：立即 `await this.close(row.workerId)`；
      - 若 `canKeepWarm`：在**锁内**先调用 `live.releaseComputerSeat()` 释放独占电脑席位，再 `const res = await this.warmPool.admit({ workerId: row.workerId, runtime: row.runtime, tier: isStillDelegated ? 'thread' : 'background', onEvict: (reason) => this.evictWarmWorker(row.workerId, bridge, root.id, reason) })`；若 `!res.retained` 则立即 `await this.close(row.workerId)`。
  - `openCliWorker` 绑定 `onActivity`：若 `cliRef && this.active.get(row.workerId)?.cli === cliRef && cliRef.ended`，异步走 `runRootCommand(root.id, ...)` 在 `latest?.state === 'completed'` 且仍指向 `cliRef` 时静默 `await this.close(row.workerId)`，不拆话题委派。
  - `ctx.effect` 停机清理首行先调用 `this.warmPool.dispose()`，再 `await Promise.allSettled([...this.commands.values()])`、释放 `dshSeats` 与关闭全部 `this.active`。

### 3. `LocalCliWorkers` & `CliMainRuntime`（外部 CLI 主引擎）共享热池、漂移指纹与优雅空闲退出

- **跨会话共享池与收口点（解决 F6）**：
  - `CliMainRuntime` 持有单个 `this.workerWarmPool = new WorkerWarmPool({ policy: options.workerWarmPoolPolicy, nowMs: this.nowMs })`，注入到每个 `LiveSessionSlot` 创建的 `LocalCliWorkers`（`LocalCliWorkers` 独立实例化时默认创建自带 `WorkerWarmPool`）。
  - 在 `CliMainRuntime.recoverAgent()`（当 `switching === true` 释放 slot 驱动时）与 `update.prepare`（判定 `!busy` 准备返回 `{ ready: true }` 前）补齐 `await slot.workers?.closeIdle()`，避免热切主引擎或自动更新准备时遗留空闲热 Worker。
  - `CliMainRuntime.shutdown()` 关闭全部 slot 后调用 `this.workerWarmPool.dispose()`。
- **能力与配置指纹 + `wasRunning` 保护（解决 F3、F4、F5.3、F8）**：
  - `ManagedWorkerHandle` 在 `openWorkerRuntime` 记录 `runtimeFingerprint: { hasThread, hasComputer, model, reasoningEffort, acpSignature }`（`acpSignature` 使用 `hashAcpLaunchSignature`）。
  - `send()` 在 `await this.bind(...)` 成功之后、`try` 块内部捕获 `const wasRunning = worker.state === 'running' || worker.state === 'starting'` 再修改 `worker.state = 'running'` 并传入 `ensureWorkerDriver(worker, wasRunning)`，防止 `rebind` 被拒时错误摘池。
  - `deliverThread()` 同样先捕获 `const wasRunning = worker.state === 'running' || worker.state === 'starting'`，进入 `try` 后调用 `ensureWorkerDriver(worker, wasRunning)`。
  - `ensureWorkerDriver(worker, wasRunning)` 入口先 `this.warmPool.cancel(worker.workerId)`：
    - 若 `worker.driver && !worker.driver.ended`：在 `wasRunning` 为真时直接复用运行中驱动（不强杀运行中 steer）；在 `!wasRunning`（idle 复用）时核对当前 `computeRuntimeFingerprint(worker)` 与 `worker.runtimeFingerprint` 完全一致才直接复用，否则先 `closeWorkerRuntime(worker)`，再 `await this.warmPool.prepareForLaunch(worker.workerId)` 后 `openWorkerRuntime(worker, true)`。
    - 若 `ensureWorkerDriver` 或 `driver.send` 抛错，`catch` 块继续执行 `await this.closeWorkerRuntime(worker)`（fail-closed，无孤立热进程）。
- **非阻塞 `finish()` 与优雅空闲退出（解决 F4 & F6）**：
  - `finish()` 判定 `const canKeepWarm = state === 'completed' && !worker.pendingHandback && Boolean(worker.driver && !worker.driver.ended) && Boolean(worker.cliSessionId) && worker.runtimeFingerprint?.hasThread === Boolean(worker.thread)`。
  - 若 `canKeepWarm`：以非阻塞微任务（`void Promise.resolve().then(async () => { ... })`）确认 `worker.driver === settledDriver && worker.state === 'completed'` 后调用 `this.warmPool.admit(...)`（若 `!retained` 则 `closeWorkerRuntime`），确保绝不在 `TurnEvents.onEnd` 内同步阻塞等待 `events.finished`；否则立即 `this.warmPool.cancel(worker.workerId)` 并调用既有 `void this.closeWorkerRuntime(worker, settledDriver, settledBridge)`。
  - `onActivity`：当 `driverRef && handle.driver === driverRef && driverRef.ended && handle.state === 'completed'` 时，若有 `handle.cliSessionId` 则静默 `this.warmPool.cancel(handle.workerId)` + `void this.closeWorkerRuntime(handle, driverRef, bridge)`，保留 `completed` 与 `handle.thread` 不触发 `onThreadTerminated`；仅无 `cliSessionId` 且持有 `handle.thread` 时按失败终止。
  - `closeWorkerRuntime()` 入口统一先 `this.warmPool.cancel(worker.workerId)`；`closeIdle()` 仅取消并关闭本 `LocalCliWorkers` 实例内非 `starting`/`running` 的 Worker，不误伤同共享池中其他 slot 的热 Worker。

## 接口与数据流

| 文件 | 变更内容 |
|---|---|
| `packages/cli-runtime/src/runtime/worker-warm-pool.ts`（新增） | 导出 `WorkerWarmTier`、`WorkerWarmPoolPolicy`、`WorkerWarmEvictionReason`、`WorkerWarmEntrySnapshot`、默认常量、`resolveWorkerWarmPoolPolicy()`、`isHeavyColdStartRuntime()`、`resolveWorkerIdleTimeoutMs()`、`hashAcpLaunchSignature()` 与 `WorkerWarmPool` 类（全部公开 API 遵循 Google 风格 docstring） |
| `packages/cli-runtime/src/index.ts` | 导出 `./runtime/worker-warm-pool.js` |
| `packages/cli-runtime/src/runtime/cli-workers.ts` | `LocalCliWorkersOptions` 支持可选 `warmPool` / `warmPoolPolicy` / `nowMs`；`finish()` 接入非阻塞分层热入池与 `hasThread` 一致性校验；`send()`/`deliverThread()` 捕获 `wasRunning`；`ensureWorkerDriver()` 接入 `cancel` + idle 指纹漂移重建 + `prepareForLaunch`；`onActivity` 优雅处理有 `cliSessionId` 的空闲退出 |
| `packages/cli-runtime/src/runtime/cli-main-runtime.ts` | `CliMainRuntimeOptions` 支持可选 `workerWarmPoolPolicy`；维护共享 `workerWarmPool` 并注入 `LocalCliWorkers`；在 `recoverAgent(switching=true)` 与 `update.prepare` 补齐 `closeIdle()`；停机时 `dispose()` |
| `packages/dsh-integration/src/local-workers/manager.ts` | 接入 `@nano/cli-runtime` `WorkerWarmPool`、`AsyncLocalStorage` `runRootCommand` 与无死锁淘汰、`control('stop')` 补齐 `close(id)`、`Active.releaseComputerSeat()`、`pluginSignature`/`acpSignature` 哈希、严格区分 idle/running 的 `activate()` 漂移校验与 `prepareForLaunch`、`onEnd` 锁内席位释放与 `turnActivationId` / `hasThread` 校验、`onActivity` 空闲死进程清理、`ctx.effect` 首行 `dispose()` |
| `packages/cli-runtime/tests/worker-warm-pool.test.ts`（新增，≤400 行） | 覆盖 `WorkerWarmPool` 分层 TTL、双层优先 LRU、防低优驱逐高优、`prepareForLaunch` 同步摘池与 `await`、环境变量覆盖、SHA-256 指纹、`LocalCliWorkers` 热复用/idle 漂移重建/运行中 steer 不误杀/运行中 `undelegate` 关进程/空闲退出自愈/交还即关/失败即关、以及 `CliMainRuntime` 跨会话共享上限与 `update.prepare`/`recoverAgent` 清理 |
| `packages/cli-runtime/tests/thread-worker-rebind.test.ts` | 更新原 0 秒强杀计数断言以对齐热复用 + `handback` 即关 + `rebind` 模式切换重建行为 |
| `packages/dsh-integration/tests/local-worker-warm-pool.test.ts`（新增，≤400 行） | 覆盖 `LocalWorkers` 分层热驻留、同/跨 root LRU 淘汰与并发定时器互斥无死锁、`control('stop')` 关闭空闲热 Worker、空闲释放 `computer_use` 席位与撤权/新增授权重建、`pluginSignature`（N→N+1 / N→0）与 `acpSignature` 漂移重建、运行中编辑/删除 ACP 引擎不断开 steer、运行中 `undelegate` 回合末即关、空闲退出自愈、主时间线 `stopRoot({ keepThreadDelegated: true })` 保留直交热 Worker |
| `packages/dsh-integration/tests/thread-delegated-workers-cli.test.ts` | 更新端到端真实子进程断言：验证 Turn 1 后热进程跨 `session.cancel` 存活并直接承接 Turn 2、`thread_handback` 后立即退出且清理 `mcp.json`、Turn 3 `rebind` `--resume` 冷恢复后保持热驻留并在 `client.shutdown()` 彻底清理 |

### Context 与离线底座核对

- **Agent Context**：本单元不新增或修改任何面向模型的提示词、工具 schema、Inbox 注入或随包内置 Skill，零 Prompt Cache 影响。
- **离线评测底座**：不修改 `runtime-assembly.ts`、`apps/node/src/main.ts`、`apps/im-server/src/evaluation.ts` 或 `packages/dsh-integration/src/evaluation/`。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无前端 UI、状态或协议变更；外部 CLI Worker 热池完全属于节点侧运行时生命周期管理 |
| Desktop (macOS) | platform-exempt | 无桌面端原生壳或 WebView 改动；通过内置受管 Node 共享生效 |
| Desktop (Windows) | platform-exempt | 无桌面端原生壳或安装包改动；通过内置受管 Node 共享生效 |
| iOS | platform-exempt | 无 iOS 原生代码或 IM 协议变更 |
| Node (macOS / Windows / Linux) | shared | 跨平台共享 `@nano/cli-runtime` 与 `@nano/dsh-integration` 纯 Node 定时、`AsyncLocalStorage` 与 `CliProcess` 生命周期实现；由 `@nano/cli-runtime`、`@nano/dsh-integration` 单测、真实子进程端到端测试及架构/命名契约测试验证 |

## 本次审查安排

| 分组 | 能力与阶段 | 决定性证据 |
|---|---|---|
| S1–S5（热驻留策略、优先 LRU、并发防死锁、能力漂移重建、fail-closed 即关、空闲退出自愈） | `change-code-review`（独立审查者，实施后） | 审查最终 diff、`WorkerWarmPool` / `LocalCliWorkers` / `LocalWorkers` 新增与更新单测（含真实子进程端到端复用与 `handback` 清理）、`pnpm --filter @nano/cli-runtime test`、`pnpm --filter @nano/dsh-integration test`、`pnpm typecheck`、`pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py` 与 `docs_check.py` / `check_platform_parity.py`；本次无 UI、产品入口流程与模型 Context/Prompt 改动，无需 `frontend-experience-review`、`product-journey-review` 或 `agent-context-review` |

## 契约层增量 (delta-spec)

将 [specs/gateway/global-agent.md](specs/gateway/global-agent.md) 归并至 [docs/specs/gateway/global-agent.md](../../../specs/gateway/global-agent.md)，并同步更新 [docs/specs/gateway/spec.md](../../../specs/gateway/spec.md) 的 `Global Agent` Requirement 计数与对齐信息，明确外部 CLI 一级 Worker 的分层热驻留、有界优先 LRU 回收、fail-closed 终态即关与空闲退出无损冷恢复契约。

## 风险与回退

- **风险 1（内存占用回升）**：若用户本机同时跑 7–8 条高负载话题。
  - **缓解**：默认硬顶 `maxWarmIdle = 3`（跨同分区所有会话共享）且在冷启动新进程前预腾挪 1 个低优空闲槽位；同时保留环境变量 `NANO_WORKER_MAX_WARM_IDLE=0` 一键退回 0 秒即关，无需改代码。
- **风险 2（空闲定时器与新回合竞态、锁旁路或同/跨 root 死锁）**：
  - **缓解**：`activate`/`deliverThread`/`send` 入口在校验后 `warmPool.cancel`，淘汰回调入锁后二次校验 `bridge` 身份与状态；通过带活跃令牌的 `AsyncLocalStorage<{ rootId: string; active: boolean }>`（`finally` 置 `active = false`）并结合 `reason === 'idle_timeout'` 强制串行，精确判定当前活跃栈持有的 `rootId`，同 root 原地 `await`、跨 root 非阻塞入目标 root 队列、定时器走目标 root 串行锁，彻底杜绝定时器上下文继承导致的锁旁路与 ABBA 死锁。
- **风险 3（热进程遗留旧权限/旧电脑席位/旧工具面或误杀运行中 steer）**：
  - **缓解**：锁内释放空闲 `computer_use` 席位；仅对 idle 态执行全量漂移重建（`ended`/`hasThread`/`pluginSignature`/`acpSignature`/`computer_use`/`model`/`effort`），运行中 steer 不强杀既有自定义 ACP 或电脑会话；失败/中断/交还/停止/运行中解绑一律即时关闭。
- **回退**：纯运行时生命周期代码变更，无持久化 schema 迁移，还原提交或设置 `NANO_WORKER_MAX_WARM_IDLE=0` 即可瞬时回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

在 unit worktree 根目录（`.worktrees/feat-1146-worker-warm-pool`）执行：

```bash
pnpm --filter @nano/cli-runtime test
pnpm --filter @nano/dsh-integration test
pnpm typecheck
python3 -m pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py
python3 scripts/docs_check.py
python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/feat-1146-worker-warm-pool
```

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 共享 `WorkerWarmPool` 与双运行时接入、测试及契约归并 | 无 | G1（单项） | `packages/cli-runtime/src/runtime/worker-warm-pool.ts`、`packages/cli-runtime/src/{index.ts,runtime/cli-workers.ts,runtime/cli-main-runtime.ts}`、`packages/dsh-integration/src/local-workers/manager.ts`、对应新增与更新测试、`docs/specs/gateway/{global-agent.md,spec.md}` | [worker] 完成全部实现与 ≤400 行新增测试，`@nano/cli-runtime` 与 `@nano/dsh-integration` 测试、`pnpm typecheck`、架构/测试大小契约测试、`docs_check.py` 与 `check_platform_parity.py` 全部通过。[reviewer] 独立完成 `change-code-review`，确认 S1–S5、无死锁、无权限/席位泄漏及 delta-spec 对齐，所有 Findings 关闭且 `review.md` 为 `Approved`。 |
