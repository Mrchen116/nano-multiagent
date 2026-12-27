# feat-1146-worker-warm-pool: Review

## 范围与版本

- `actual executed_base`：`origin/develop`（merge-base `2178374a0a9e0f094558edb2c19f74f7389302f1`）
- `validated_at` / `Reviewed HEAD`：`b64df39a5b803add43415888e50498a08b8d93f4`
- `effective_base`：`79443b452284e189f9f9aae550e3c6de5cd0d483`（`2178374a0..79443b452` 变更 103 文件与本分支 `2178374a0..b64df39a5` 19 文件零重叠）
- `effective_through`：`b64df39a5b803add43415888e50498a08b8d93f4`
- 独立审查者：Round 1–2 `Stage 4 Independent Code Reviewer (8cea3734-f714-49e2-999e-71a9a2f68b0e)`；Round 3 `Stage 4 Independent Delta Code Reviewer (4bc925a4-0da0-4827-86ef-6a094c605f01)`
- 审查范围：`spec.md`、`design.md`、`design-review.md`、`specs/gateway/global-agent.md`，以及 `2178374a0..b64df39a5` 全部 19 个变更文件（含 Round 1 `7b5e2284b` 全量源码审查、Round 2 `7b5e2284b..85bc38a91` 闭环复审，以及 Round 3 `4de1731eb..b64df39a5` 增量闭环审查）
- 整体结论：**Approved**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| S1：正常回合结束后分层热驻留（`codex`/`claude` 10m、`antigravity`/`acp:*` 15m、`background` 2m）、`.unref()` 定时器、零冷启动复用与空闲释放 `computer_use` 席位 | `change-code-review`（独立审查者，源码审查 + 复审实测） | Pass | 核对 `worker-warm-pool.ts` L56–L142 / L283–L286、`cli-workers.ts` L274–L303 / L321–L336、`manager.ts` L1685–L1705 / L1318–L1339；Round 2 复审验证 5 个测试文件 17 项单测、两包 `tsc --noEmit` 与宿主机 `thread-delegated-workers-cli.test.ts` 全部通过；Round 3 `@b64df39a5` 未改动热驻留主逻辑并重跑 5 个热池单测文件 18/18 与两包 `tsc --noEmit` 全绿。 |
| S2：有界双层优先 LRU（默认 `maxWarmIdle = 3`）、禁止后台驱逐满池直交话题、启动前同步摘池并 `await` 预腾挪、跨 root 防 ABBA 死锁与 F9 定时器锁串行 | `change-code-review`（独立审查者，源码审查 + 复审实测） | Pass | 核对 `WorkerWarmPool.admit()`/`prepareForLaunch()` 同步摘池与两级优先选型、`LocalWorkers.commandRootContext`（`AsyncLocalStorage<{ rootId: string; active: boolean }>`）及 `reason === 'idle_timeout'` 强制 `runRootCommand`；`cli-main-worker-warm-pool.test.ts` 实证 `CliMainRuntime` 跨双会话共享 `maxWarmIdle = 1` 预腾挪；`local-worker-warm-pool.test.ts` L334–L357 实证 `rootA` 持锁挂起期间触发 `idle_timeout` 时 `closeCalls` 保持为 `0`、放锁后才串行关闭为 `1`。 |
| S3：失败/中断/交付失败/`thread_handback`/`undelegate`/`stop`/话题 `/stop`/`releaseThread`/`agent.disable`/`hibernateSession`/`update.prepare`/`recoverAgent(switching=true)`/停机即时 fail-closed 关闭，且主时间线 `stopRoot({ keepThreadDelegated: true })` 豁免直交话题 | `change-code-review`（独立审查者，源码审查 + 复审实测） | Pass | 核对 `LocalWorkers.control('stop')` 补齐 `close(id)`、`onEnd` 校验 `hasThread === isStillDelegated` 与 `reportDeliveryFailed` + `turnActivationId`、`ctx.effect` 首行 `warmPool.dispose()`、`CliMainRuntime.recoverAgent(switching=true)` 与 `update.prepare` 调用 `closeIdle()`；`cli-main-worker-warm-pool.test.ts` L138–L161、`local-worker-warm-pool.test.ts` L289–L332 / L359–L384 与宿主机 `thread-delegated-workers-cli.test.ts`（`thread_handback` 立即退出并删除 `mcp.json`、`shutdown()` 彻底清理 Turn 3）均已通过。 |
| S4：复用前区分 idle 全量漂移重建（`ended`/`hasThread`/`pluginSignature`/`acpSignature`/`computer_use`/模型与推理强度）与 running steer 保护（不误杀运行中自定义 ACP 与电脑会话） | `change-code-review`（独立审查者，源码审查 + 复审实测） | Pass | 核对 `LocalWorkers.activate()` 与 `LocalCliWorkers.ensureWorkerDriver()` 严格拆分 idle 漂移重建与 running steer 保护，`hashAcpLaunchSignature` 与 `hashPluginSchemas` 均为 SHA-256（无明文 env 留存）；`local-cli-workers-warm-pool.test.ts` L187–L225 实证 `computer_use` + `default_model` + `reasoning_effort` 漂移重建；`local-worker-warm-pool.test.ts` L221–L269 实证运行中移除 ACP 不误杀 steer、空闲 ACP/插件 `N → N+1` 与 `N → 0`（`options.plugins === undefined`）/`computer_use` 撤权均干净重建。 |
| S5：空闲热进程在回合间自行退出（有 `cliSessionId`）静默清理并保留委派供下轮冷恢复；运行中崩溃或无 `cliSessionId` 才终止回流 | `change-code-review`（独立审查者，源码审查 + 复审实测） | Pass | 核对 `cli-process.ts` L214 异常退出触发 `onActivity`，`LocalCliWorkers` L611–L621 与 `LocalWorkers` L1481–L1491 静默清理并保留委派；`local-cli-workers-warm-pool.test.ts` L158–L180 / L228–L251 与 `local-worker-warm-pool.test.ts` L270–L284 完整覆盖有 `cliSessionId` 静默自愈冷恢复与无 `cliSessionId` 触发 `onThreadTerminated`。 |
| Round 3 Delta（`4de1731eb..b64df39a5`）：`CliWorkerWorkRecorder` 与 `sanitizeWorkerStructuredValue` 行为等价抽取及源码/测试行数合规 | `change-code-review`（独立审查者，逐行 diff 审查 + 沙箱实测） | Pass | 逐行核对 `b64df39a5`：`cli-worker-work.ts`（160 行 ≤800）完整等价承接 `appendEvent`、`sanitizeWorkerStructuredValue`（`redactJson` 优先于 `redact` 递归遍历）、`recordDetail`（`turn_started` 按 `worker.launchedTurns` 去重发 `launch`、原样投影 `user/message` 与 `assistant/message`）、`emitChange`、`listWorkChildren` 与 `workChildPage`；仅依赖 `node:crypto`、`@nano/product-contracts` 类型与 `../ledger/event-ledger.js` 类型（零 DSH/PA/Channels/IM/Node 泄漏）；全部公开类型/函数/类/方法具 Google 风格 docstring；`cli-workers.ts` 降至 748 行（≤800），`worker-warm-pool.test.ts` 增至 192 行（≤400）；沙箱内 `tsc -p packages/cli-runtime/tsconfig.json --noEmit`、`tsc -p packages/dsh-integration/tsconfig.json --noEmit` 与 `vitest run`（4 个 `@nano/cli-runtime` 热池/rebind 测试 14/14、`local-worker-warm-pool.test.ts` 4/4 及 `degraded-reap-and-workers.test.ts` 2/2）全部通过。 |
| Delta-spec 对齐与规范合规（`docs/specs/gateway/global-agent.md`、`docs/specs/gateway/spec.md`、docstring、源码/测试大小、无私密信息泄漏） | `change-code-review`（独立审查者，逐行比对 + 脚本核验） | Pass | `docs/specs/gateway/global-agent.md` L682–L731 已完整复原 `Global 和个人助手可隔离恢复当前主引擎` 全部 4 个 Scenario，并在文件末尾独立追加 `### Requirement: 外部 CLI 一级 Worker 采用有界分层热驻留与 fail-closed 回收机制`（与 delta-spec 逐字一致，总 Requirement 数 `32` 与 `docs/specs/gateway/spec.md` 一致）；公开 API 均具 Google 风格 docstring；`cli-workers.ts`（748 行）、`cli-worker-work.ts`（160 行）、`worker-warm-pool.ts`（424 行）均 ≤800 行，新增测试文件分别为 192 / 299 / 163 / 385 行（全部 ≤400 行）；无真实用户 ID 或 secret 泄漏；Round 2 宿主机 `pytest` 契约测试（18/18）、`docs_check.py` 与 `check_platform_parity.py` 已全绿，Round 3 仅纯重构抽取且零规范/边界越界。 |

## Findings 与关闭

| ID | 级别 | 状态 | 位置 | 问题描述与决定性证据 | 闭环验证（Round 2 `@85bc38a91`） |
|---|---|---|---|---|---|
| F1 | **Blocking** | **Closed** | `docs/specs/gateway/global-agent.md` L682–L731 | Round 1 发现新 Requirement 被错插进既有 `外部 CLI 失联与长时间无输出` 句子中间，截断 L686 并错归 3 个 Scenario。 | 已完整复原 L686 原句与 L688–L701 三个 Scenario，新 Requirement 完整置于 L710–L731，与 delta-spec 逐字一致且总 Requirement 计数为 `32`。 |
| F2 | **Important** | **Closed** | `packages/cli-runtime/tests/{worker-warm-pool,local-cli-workers-warm-pool,cli-main-worker-warm-pool}.test.ts` | Round 1 发现缺少 `CliMainRuntime` 接线单测、存在 L324–L326 无效空桩，且缺 `LocalCliWorkers` `computer_use`/模型漂移及无 `cliSessionId` 空闲退出断言。 | 已拆分为 3 个 ≤400 行测试文件（Round 2 147 / 299 / 163 行，Round 3 192 / 299 / 163 行）；补齐 `CliMainRuntime` 跨会话共享池、`update.prepare`、`recoverAgent(switching=true)` 单测；替换空桩为真实 `computer_use` + `default_model` + `reasoning_effort` 漂移断言，并补齐无 `cliSessionId` 空闲退出触发 `onThreadTerminated` 单测；独立复测全部通过。 |
| F3 | **Important** | **Closed** | `packages/dsh-integration/tests/local-worker-warm-pool.test.ts` L253–L260 / L334–L384 | Round 1 发现缺少 F9 并发持锁 `idle_timeout` 验证、F3 插件 `N → 0` 移除、F5.2 `reportDeliveryFailed` 及 F5.3 `activate()` 摘池后抛错清理单测。 | 已在 385 行（≤400 行）内补齐上述全部 4 项确定性回归单测（含 `bindWorker` 阻塞 `rootA` 期间推进 fake timer 验证互斥排队、插件清空后 `options.plugins === undefined`、`report` 抛错即时 `close()`、`control('send')` 进 `activate()` 抛错即时 `close()`）；独立复测全部通过。 |
| F4 | **Minor** | **Closed** | 全量宿主机 Runbook 验证 | Round 1 沙箱内无法执行 loopback 端到端测试与 `.venv` Python 契约/文档脚本。 | 实施方已在 `85bc38a91` 宿主机完整跑通 Runbook（`tsc --noEmit` 0 错误、目标 vitest 含真实子进程 `thread-delegated-workers-cli.test.ts` 全绿、`pytest` 18/18、`docs_check.py` 与 `check_platform_parity.py` 全部通过），Round 2 与 Round 3 独立复审均在沙箱交叉复跑核心单测与两包 `tsc --noEmit` 确认。 |

Round 3（`4de1731eb..b64df39a5`）增量闭环审查未发现新问题。

## 流程收口

- 开放问题 / pending：无
- 最终 delta-spec 校对：**Aligned**——`docs/specs/gateway/global-agent.md` L710–L731 与 `docs/changes/archive/feat-1146-worker-warm-pool/specs/gateway/global-agent.md` 逐字对齐，且 `docs/specs/gateway/spec.md` `Global Agent` 摘要与 Requirement 计数（`32`）一致；Round 3 未修改规范文档。
- 测试资源回收确认：本次 Round 3 复审未启动任何持久化或 worktree E2E 服务，未修改任何源码或测试文件，仅更新本 `review.md`。
