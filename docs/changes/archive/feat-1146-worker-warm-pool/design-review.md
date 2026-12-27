# feat-1146: Design Review

> 独立审查者：`Gate 2 Independent Design Reviewer (80393909-021e-4490-97f5-41edee43a48d)` · 对齐 [spec.md](spec.md) 与 [design.md](design.md)

## Round 1

### Findings

#### [Blocking]

1. **`LocalWorkers.activeCommandRoots` (`Set<string>`) 无法区分“当前调用栈持锁”与“其他并发协程持锁”，会导致锁旁路并发破坏互斥**
   - **依据**：[design.md](design.md#L72-L77) 计划用实例级 `activeCommandRoots = new Set<string>()` 在 `runRootCommand` 的 `try/finally` 内登记与移除，并在淘汰 `victim` 时以 `this.activeCommandRoots.has(victim.rootId)` 判断是否“当前调用栈已持有 `victim.rootId` 的命令锁”而原地直接执行 `evictLocked(victim)`。
   - **真实竞态路径**：
     1. **同 root 定时器撞上在途命令**：`rootA` 进入 `runRootCommand('rootA', ...)`（如 `deliverThreadMessage` / `control('send')` / `start`）并在 `await openCliWorker` 或 `await product().call(...)` 处挂起，此时 `activeCommandRoots` 含 `'rootA'`。同一时刻 `'rootA'` 另一热 Worker 的 `idle_timeout` 定时器触发，检查 `activeCommandRoots.has('rootA')` 为 `true`，误判自己持有 `'rootA'` 锁而**绕过 `this.serialize(this.commands, 'rootA', ...)` 直接并发执行 `evictLocked`**。
     2. **跨 root 淘汰撞上目标 root 在途命令**：`rootB` 正在执行 `prepareForLaunch()` 选中 `'rootA'` 的 `victim`，而 `'rootA'` 恰好同时在执行命令（`'rootA'` 在 `activeCommandRoots` 中）。`rootB` 检查 `activeCommandRoots.has('rootA')` 同样为 `true`，直接**无锁闯入**并并发篡改 `'rootA'` 的 `this.active` / `close()`。
     3. **无关 root 忙碌影响定时器等待**：`rootA` 忙碌时 `activeCommandRoots.size > 0`，导致 `rootC` 的 `idle_timeout` 误走非阻塞分支。
   - **修改要求**：弃用实例级 `Set<string>` 推断持锁状态，改为在调用链中显式传递 `heldRootId?: string`（或使用 `AsyncLocalStorage<string>` 绑定当前异步上下文持有的 `rootId`）：
     - `heldRootId === victim.rootId` → 原地 `await evictLocked(victim)`；
     - `heldRootId !== undefined && heldRootId !== victim.rootId` → 非阻塞调度 `void this.runRootCommand(victim.rootId, () => evictLocked(victim)).catch(...)`（既防 ABBA 死锁，又严格串行在 `victim.rootId` 锁下）；
     - `heldRootId === undefined`（如 `idle_timeout`）→ `await this.runRootCommand(victim.rootId, () => evictLocked(victim))`。

2. **`LocalWorkers.control(action='stop')` 对空闲热 Worker 既不 `close()` 也不取消热池，还会遗留已 `abort` 的僵尸 `Active`**
   - **依据**：核对真实代码 `packages/dsh-integration/src/local-workers/manager.ts` L1665–1671：
     ```ts
     if (action === 'stop') {
       const active = this.active.get(id);
       active?.revoke();
       this.ctx.nanoComputer.releaseWorkerSeat?.(id, { clearAuth: true });
       if (active && ['running', 'starting'].includes(row.state)) await active.cli.stop();
       return { workerId: id, state: (await this.domain).table('workers').get(id)?.state };
     }
     ```
   - **影响**：引入热池前，`completed` 态 Worker 不会留在 `this.active`；引入热池后，空闲热 Worker 仍留在 `this.active` 与 `this.warmPool`。此时调用 `delegate_worker(action="stop")` 会执行 `active.revoke()`（将 `lifetime` 置为 aborted），因 `row.state === 'completed'` 跳过 `cli.stop()`，**既不取消热池也不关闭进程与桥接**，直接违反 [spec.md](spec.md#L67-L70) S3；且在 TTL 到期前若再次 `control('send')`，`activate()` 会复用该 `live`，但 `lifetime.signal` 已 aborted，导致后续全部 `computer_use` / `plugin` / `thread` 桥接调用报错。
   - **修改要求**：在 `LocalWorkers.control(action='stop')`（对照 `stopThreadWorker` L1846）补齐 `await this.close(id)`，并在 `this.close(id)` 入口统一先 `this.warmPool.cancel(id)`。

3. **`activate()` / `ensureWorkerDriver()` 的漂移重建策略同时存在“运行中 steer 误杀”与“插件工具面增量/减量漏检”两个缺陷**
   - **依据**：[design.md](design.md#L80)、[design.md](design.md#L86) 对照 `packages/dsh-integration/src/local-workers/manager.ts` L1219–1254、`packages/cli-runtime/src/drivers/drivers.ts` L522–532 / L615–618、`packages/cli-runtime/src/runtime/cli-workers.ts` L238–244 / L553–556，以及 `docs/specs/gateway/global-agent.md` L607 与 [spec.md](spec.md#L72-L75) S4。
   - **缺陷 A（与既定契约 `global-agent.md` L607 冲突）**：`design.md` L80 对 ④ `live.acpSignature !== currentAcpSignature` 和 ⑥ `live.hasComputer && !nextRelease` 未区分 `row.state` 是否处于 `running`/`starting`。若自定义 ACP 引擎在 Worker **运行中**被编辑或删除，随后主 Agent `delegate_worker(send)` 追问，直接关闭重建会强杀在途回合（删除后还会因 `acpLaunch` 缺失直接报错），违背 `global-agent.md` L607（“编辑或删除本地自定义 ACP 引擎，此前已启动并运行中的 Worker 不被强行中止，`delegate_worker(send/stop)` 继续正常工作”）；同理，运行中 `live.hasComputer` 在 `bindWorker` 返回 `undefined` 时 `ComputerHost` 已撤销其 `Seat`（`callWorker` 自动 fail-closed），不应强杀在途回合。`LocalCliWorkers` 侧 `send()` / `deliverThread()` 也在调用 `ensureWorkerDriver()` **之前**就把 `worker.state` 改成了 `'running'`，须先记录 `wasActive` 再判定是否允许漂移重建。
   - **缺陷 B（S4 插件工具面漏检）**：`design.md` L80 ⑤ 仍沿用 `initialPlugins.length > 0 && !live.hasPlugins`，仅覆盖 `0 → N`。但 Claude 在启动 argv 固化了 `--allowedTools mcp__nano-tools__<name>`，Codex 在 `thread/start` 固化了 `mcp_servers.nano-tools.tools`，当热进程已挂载 1 个插件工具（`live.hasPlugins === true`）而空闲期间**新增第 2 个插件**或**移除/全部禁用插件**时，该判断为 `false`，会复用陈旧工具面的热进程，违反 S4。
   - **修改要求**：
     - 在 `LocalWorkers` 的 `Active` 上记录 `pluginSignature`（按排序后的导出插件工具名与 schema 哈希）；
     - 严格区分 **idle 态复用**（`!['running', 'starting'].includes(row.state)`：对 `cli.ended`、`hasThread`、`acpSignature`、`pluginSignature`、`hasComputer && !nextRelease`、`!hasComputer && syncWorkerAuthOnly()===true` 一律关闭重建）与 **running/starting 态 steer**（仅 `cli.ended` 重建，保留 `hasThread` / `0→N plugins` 既有拒回，不强杀已运行中的 `acpLaunch` / `computer` 会话）；
     - `LocalCliWorkers` 在 `send()` / `deliverThread()` 改写 `worker.state = 'running'` 前先捕获 `wasRunning`，仅从 idle 启动新轮时执行 `runtimeFingerprint` 漂移重建。

#### [Important]

4. **运行中触发 `undelegate` / `releaseThread` 后回合正常结束时，两条路径均会误将残留 `nano-thread` 桥接的 Worker 纳入热池**
   - **依据**：`packages/dsh-integration/src/local-workers/manager.ts` L1727（`undelegate`）、L1870（`releaseThreadBinding`）及 `packages/cli-runtime/src/runtime/cli-workers.ts` L277（`delegate('undelegate')`）在 Worker 仍处于 `running`/`starting` 时仅清除线程绑定、不立即关闭进程。当该在途回合随后以 `state === 'completed'` 结束时，`isDelegated` / `worker.thread` 已为假、`suppressedHandback` / `pendingHandback` 也为假，按 [design.md](design.md#L36) 当前准入条件会被误判为合法 `background` Worker 纳入热池，留下已解绑但仍挂载 `nano-thread` MCP 与 `mcp.json` 的热进程，违反 S3。
   - **修改要求**：在 `LocalWorkers.onEnd` 增加 `active.hasThread === isDelegated`、在 `LocalCliWorkers.finish` 增加 `worker.runtimeFingerprint?.hasThread === Boolean(worker.thread)` 作为热入池必要条件；不一致时按 fail-closed 立即关闭。

5. **`LocalWorkers` 的 `onEnd` 锁边界、`reportDeliveryFailed` 关闭条件、`control('send')` 失败清理及 `ctx.effect` 停机顺序未封闭**
   - **依据**：`packages/dsh-integration/src/local-workers/manager.ts` L347–353、L1516–1566、L1673–1696 与 [design.md](design.md#L38-L41)、[design.md](design.md#L79-L81)。
   - **具体缺口**：
     1. **`releaseComputerSeat()` 必须在 `runRootCommand` 锁内二次校验后执行**：`onEnd` 主体不在 `commands` 锁内；若在加锁前就调用 `releaseComputerSeat()`，在 `change(completed)` 与 `finally` 拿锁之间抢先启动的第 2 轮新席位会被误释放。须在锁内确认 `this.active.get(row.workerId)?.bridge === bridge && latest?.state === 'completed'` 后再释放席位并入池。
     2. **`reportDeliveryFailed` 可能跳过关闭**：若 `notify()` 在更新 DB 状态前抛错（例如 `workers` 表查找失败或 `change` 抛错），`latest?.state` 仍为 `'running'`，仅靠 `latest?.state === state` 会漏关。应记录本次 `turnActivationId`，当 `reportDeliveryFailed` 且 `this.active.get(row.workerId)?.bridge === bridge && latest?.activationId === turnActivationId` 时强制关闭，避免既漏关又不误伤新轮。
     3. **`control('send')` 中 `activate()` 抛错可能泄漏未托管热进程**：`manager.ts` L1673 `this.activate(...)` 在内层 `try/catch` 之外。若 `activate()` 入口已 `warmPool.cancel(row.workerId)`，随后 `bindWorker` / `resolvePermission` / `signal.throwIfAborted()` 抛错，现有 `live` 将脱离 `warmPool` 永驻 `this.active` 且无定时器回收。须在 `activate()` 或 `control('send')` 失败路径对已摘池的 `live` 执行 fail-closed 关闭（同理，`LocalCliWorkers.send()` 应在 `await this.bind(...)` 成功之后、`try` 块内部再调用 `warmPool.cancel(workerId)`，防止 `rebind` 被拒时误摘掉原有热池条目却未关闭）。
     4. **`LocalWorkers` `ctx.effect` 停机缺少 `warmPool.dispose()`**：`manager.ts` L347–353 停机清理须在第一行先调用 `this.warmPool.dispose()` 取消全部热池定时器，再等待 `this.commands` 与关闭全部 `this.active`，防止停机过程中定时器反手排队。

6. **共享 `WorkerWarmPool` 的跨槽位异步淘汰契约与 `CliMainRuntime.recoverAgent()` 残留热进程需明确**
   - **依据**：[design.md](design.md#L64)、[design.md](design.md#L85-L94) 对照 `packages/cli-runtime/src/runtime/cli-main-runtime.ts` L513–540（`recoverAgent`）与 `packages/cli-runtime/src/drivers/drivers.ts` L598 / L922 / L776。
   - **具体缺口**：
     1. `CliMainRuntime` 跨多个 `LiveSessionSlot`（各自持有独立 `LocalCliWorkers`）共享单个 `WorkerWarmPool`，因此 `admit()` 须支持**按条目注册 `onEvict: (reason) => Promise<void> | void`**（绑定各自所属 `LocalCliWorkers` 与 `(driver, bridge)` 身份）；`admit()` 与 `prepareForLaunch()` 须**同步**将选中 `victim` 从池中移除并 `clearTimeout` 后再触发 `onEvict`（防止并发 `prepareForLaunch()` 选到同一 victim）；`prepareForLaunch()` 须 `await` `onEvict` 以保证旧进程真实退出后再 `openCliWorker`；而 `LocalCliWorkers.finish()`（位于 `TurnEvents.onEnd` 内）必须保持非阻塞触发淘汰与关闭（绝不可在 `onEnd` 内 `await driver.close()`，否则会与 `drivers.ts` 中 `close()` 等待 `events.finished` 死锁）。
     2. `CliMainRuntime.recoverAgent(agentId, switching=true)`（例如主运行引擎热切离 `CliMainRuntime`）在无活跃 Worker（`hasActiveWorkers() === false`）时仅调用 `interruptMain(slot)` 而未调用 `slot.workers?.closeIdle()`，会遗留空闲热 Worker 子进程；应在 `recoverAgent`（`switching` 时）及 `update.prepare` 返回 `{ ready: true }` 前补调用 `slot.workers?.closeIdle()`。

7. **`design.md` 中本地 Markdown 相对路径层级错误，在 active 状态将无法通过 `scripts/docs_check.py`**
   - **依据**：`docs/changes/feat-1146-worker-warm-pool/design.md` 位于仓库 3 层子目录下，但 [design.md](design.md#L133) 使用 `../../../specs/gateway/global-agent.md` 与 `../../../specs/gateway/spec.md`（实际解析为 `<repo-root>/specs/gateway/...`，不存在），`scripts/docs_check.py` L196/L272 对 active unit 校验必报 `[BROKEN_LINK]`；[design.md](design.md#L15-L23) 的 `../../../../packages/...`、`../../../../SPEC.md`、`../../../../tests/...` 亦多出一层 `../`（那是归档到 `docs/changes/archive/` 后的深度）。
   - **修改要求**：active 期间统一改为正确的 3 层相对路径（`../../../packages/...`、`../../../SPEC.md`、`../../specs/gateway/...`），待归档移动至 `docs/changes/archive/` 时再按常规调整。

#### [Minor]

8. **`acpSignature` 密文卫生与 `thread-delegated-workers-cli.test.ts` Turn 3 断言补全**
   - `acpSignature` 应对规范化后的 `{ command, args, mode, display_name, env(按键排序), executableOverride }` 计算 SHA-256 哈希，避免在内存对象中明文留存 `acpLaunch.env` 密文；`LocalWorkers` 因 `acpLaunch` 漂移重建时确保继续刷新 `ensureWorkerRedactor`。
   - `packages/dsh-integration/tests/thread-delegated-workers-cli.test.ts` L271 的 Turn 3（`rebind` 后无 `thread_handback`）启用热池后会保持热驻留而非立即退出，[design.md](design.md#L108) 更新测试计划时需一并覆盖 Turn 3 热保留及 `client.shutdown()` 清理验证。

---

### 合规项核对（无问题）

- **架构依赖边界（`SPEC.md` / `test_runtime_dependency_contract.py`）**：`WorkerWarmPool` 落点 `packages/cli-runtime`（零 DSH 依赖），经 `@nano/cli-runtime` 公开导出被 `packages/dsh-integration` 复用，完全合规。
- **五端对齐矩阵（`docs_check.py` / `check_platform_parity.py`）**：5 行标准平台名与处置值（4 × `platform-exempt`、1 × `shared`）及理由均符合脚本解析规范。
- **本次审查安排（`check_change_unit_archived.py`）**：能力列仅声明 `change-code-review`，与零 UI / 零产品流程 / 零 Prompt 改动范围一致，不会误触发未选 specialist 门禁。
- **delta-spec（`specs/gateway/global-agent.md`）**：与 `spec.md` S1–S5 一致，`docs/specs/gateway/global-agent.md` 现状为 31 条 Requirement（归并后 32 条）。

### Verdict

Changes Requested

---

## Round 2

### Round 1 Findings 闭环核对

| ID | 级别 | 状态 | 复核说明 |
|---|---|---|---|
| F1 | Blocking | **未完全关闭（衍生新阻塞项 F9）** | 已移除实例级 `Set<string>`，但新采用的 `AsyncLocalStorage<string>` 存在 Node.js 定时器上下文继承陷阱，见下方 F9 |
| F2 | Blocking | **Closed** | `close(id)` 首行 `warmPool.cancel(id)`，`control('stop')` 补齐 `await this.close(id)`（[design.md](design.md#L92-L94)） |
| F3 | Blocking | **Closed** | 严格拆分 idle 态全量漂移重建与 running/starting 态 steer（守住 `global-agent.md` L607），引入 `pluginSignature` 并先捕获 `wasRunning`（[design.md](design.md#L95-L102)、[design.md](design.md#L122-L128)） |
| F4 | Important | **Closed** | 两条路径均已把 `hasThread` 一致性纳入热入池准入条件（[design.md](design.md#L109-L110)、[design.md](design.md#L130)） |
| F5 | Important | **Closed** | 锁内释放席位、`turnActivationId` 保护 `reportDeliveryFailed`、`activate()`/`send()` 失败清理与 `ctx.effect` 首行 `dispose()` 全部封闭（[design.md](design.md#L97)、[design.md](design.md#L104-L114)、[design.md](design.md#L124-L128)） |
| F6 | Important | **Closed** | 明确按条目 `onEvict`、同步摘池、`prepareForLaunch` `await`、`finish()` 非阻塞微任务，以及 `CliMainRuntime.recoverAgent(switching=true)` / `update.prepare` `closeIdle()`（[design.md](design.md#L76-L80)、[design.md](design.md#L120)、[design.md](design.md#L131)） |
| F7 | Important | **Closed** | 实测全部 11 条本地 Markdown 链接均解析到仓库内真实存在文件 |
| F8 | Minor | **Closed** | 明确 `hashAcpLaunchSignature` SHA-256 密文卫生、`ensureWorkerRedactor` 刷新及 `thread-delegated-workers-cli.test.ts` Turn 3 覆盖（[design.md](design.md#L81-L82)、[design.md](design.md#L102)、[design.md](design.md#L147)） |

### Findings

#### [Blocking]

9. **`AsyncLocalStorage<string>` 会自动继承到 `admit()` 内创建的 `setTimeout` 回调中，导致所有 `idle_timeout` 淘汰全部绕过 `runRootCommand` 无锁执行**
   - **依据**：[design.md](design.md#L87-L91) 设计为在 `runRootCommand(rootId, fn)` 内运行 `this.commandRootContext.run(rootId, fn)`，在其中调用 `this.warmPool.admit(...)`（其内部注册 `setTimeout(..., ttlMs)`），并假定定时器触发时 `this.commandRootContext.getStore()` 返回 `undefined`。
   - **Node.js 实测行为**：Node.js `AsyncLocalStorage` 会在调用 `setTimeout()` 时捕获当前异步上下文并传播到定时器回调。因此在 `runRootCommand('rootA', ...)` 内入池的 Worker，10 分钟后 `idle_timeout` 触发时，`this.commandRootContext.getStore()` **实际返回 `'rootA'`**（而非 `undefined`）！此时 `heldRootId === victimRootId` 恒为 `true`，导致 **100% 的空闲超时淘汰都误判为“当前栈已持锁”而旁路 `runRootCommand('rootA', ...)`**，若恰好撞上 `rootA` 正在执行的 `deliverThreadMessage` / `control('send')` 将直接发生无锁并发竞态。
   - **修改要求**（两项一并落实，彻底杜绝上下文逃逸）：
     1. 将 `commandRootContext` 类型改为 `AsyncLocalStorage<{ rootId: string; active: boolean }>`：在 `runRootCommand` 每次进入时创建独立令牌 `const token = { rootId, active: true }`，在 `try/finally` 退出时置 `token.active = false`；淘汰时仅按 `const store = this.commandRootContext.getStore(); const heldRootId = store?.active ? store.rootId : undefined;` 判定当前栈是否仍真实持锁（已退出的历史上下文逃逸到任何定时器或延迟回调中 `active` 必为 `false`）。
     2. 将 `reason: WorkerWarmEvictionReason` 透传进 `evictWarmWorker(workerId, expectedBridge, victimRootId, reason)`：当 `reason === 'idle_timeout'` 时强制走 `await this.runRootCommand(victimRootId, evictLocked)`，绝不走原地分支。

### Verdict

Changes Requested

---

## Round 3

### Round 2 Findings 闭环核对

| ID | 级别 | 状态 | 复核说明 |
|---|---|---|---|
| F9 (原 F1 衍生) | Blocking | **Closed** | `commandRootContext` 已升级为 `AsyncLocalStorage<{ rootId: string; active: boolean }>`，每次 `runRootCommand` 创建独立 `token` 并在 `finally` 置 `active = false`，且 `evictWarmWorker(..., reason)` 对 `reason === 'idle_timeout'` 强制走 `await this.runRootCommand(victimRootId, evictLocked)`（[design.md](design.md#L88-L95)、[design.md](design.md#L116)、[design.md](design.md#L183)），彻底消除 Node.js 定时器继承 ALS 上下文导致的锁旁路 |

### Findings

无阻塞或重要问题。Round 1–2 全部 9 项问题（F1–F9）均已关闭，技术方案、并发锁边界、能力漂移与 fail-closed 语义、五端矩阵、审查安排及 delta-spec 均已对齐。

### Verdict

Approved
