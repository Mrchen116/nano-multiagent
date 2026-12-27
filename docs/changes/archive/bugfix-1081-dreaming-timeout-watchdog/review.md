# bugfix-1081-dreaming-timeout-watchdog: Review

## 范围与版本

- 本次问题与修复记录：[fix.md](fix.md)
- Reviewed HEAD：`d31ac2f723e053d5feea61ad5e7812bcbfedd7bb`
- 基线范围：`origin/develop`（`a651e4a5f`）.. `d31ac2f723e053d5feea61ad5e7812bcbfedd7bb`（内容等价于独立审查所审的 `9088db43e` 工作区 diff；仅 fast-forward 合入无关提交 `bugfix-1078-work-sync-403-isolation`）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| DSH Dreaming 1 小时总超时看门狗、`whenIdle()` 有界等待、`forceSettle()` 锁释放与 `UpdateBarrier` / `proactive_nightly` 解阻塞、防迟到篡改与 `extract()` 单次终态收口 | `change-code-review`（独立只读 subagent `82020c93-3109-4bd9-abea-e7cbf705328e`，Round 2 复审通过） | `pass` | `packages/dsh-integration/src/knowledge/dreaming.ts` 与 `dreaming-agent.ts`：`DEFAULT_DREAMING_TIMEOUT_MS = 60 * 60 * 1000`、`timeoutMs`/`abortGraceMs` 可注入；`forceSettling` 确保唯一终结权；`childWork.runPublished` 与 `extract()` post-await 守卫消除双结算；`no_eligible_increment` / `deferred_below_min_volume` / `commitProgress` / `model()` / `opened` 前均已防复活与防 `maintenance` 泄漏；`awaitWhenIdleOrAbort()` 边界覆盖循环内与 `finally`。`dreaming-timeout-watchdog.test.ts` 7/7、`dreaming-recovery.test.ts` 8/8、`dreaming-scheduling.test.ts` 2/2、`dreaming-runtime.test.ts` 6/6、`dreaming-incomplete-runtime.test.ts` 12/12 全部通过。 |
| 外部 CLI Dreaming 1 小时总超时看门狗与共享 `AbortSignal` 链路（`openCliWorker` / `canPublish` / `apply` / `remove` / 有界关闭 / 终态回执） | `change-code-review`（独立只读 subagent `82020c93-3109-4bd9-abea-e7cbf705328e`，Round 2 复审通过） | `pass` | `packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts`：`DEFAULT_CLI_DREAMING_TIMEOUT_MS = 60 * 60 * 1000`、预中止 `request.signal` 直接返回 `skipped / cancelled` 不启动定时器、`runController.signal` 透传 `openCliWorker` 与 `apply`/`remove`、`openTimedOut` 关闭迟到子进程、`isFinalized` 拦截滞后事件写入、`!rolloutSummary && !canPublish()` 正确报告 `dreaming_timeout`、手动中止区分记为 `cancelled`。`cli-dreaming-timeout-watchdog.test.ts` 6/6 及既有 CLI Dreaming 4 个测试文件（14/14）全部通过。 |
| 构建、类型检查与架构依赖契约 | 主会话本地验证 | `pass` | `tsc` 构建 `product-contracts`、`channels`、`personal-assistant`、`cli-runtime`、`dsh-integration` 及 `apps/node --noEmit` 全部 0 错误；`tests/contract/test_runtime_dependency_contract.py` 16/16 通过。 |
| Current Spec 核对（`docs/specs/gateway/personal-agent.md`、`global-agent.md`、`agent-capabilities.md`、`docs/specs/im/agent-work.md`） | `change-code-review`（独立只读 subagent `82020c93-3109-4bd9-abea-e7cbf705328e`） | `no spec delta` | 1 小时总超时属可靠性看门狗保护；超时推进 `owner.failures` / `retryAt` 并释放 `active`、沙箱中止不推进游标与写入权威 `dreaming-receipt` 终态均与既有规格一致，无需修改规格文档。 |

## Findings 与关闭

- **Round 1 阻塞项（4 项，已在 Round 2 全部核实关闭）**：
  1. `dreaming.ts`：`execute()` 在 `forceSettle()` 异步落盘期间提前返回 `undefined` 抢占 `finish()` -> 已通过 `forceSettling` 唯一终结权关闭。
  2. `dreaming.ts`：`extract()` 将 `childRunPublished` 写到 `childWork` 导致双结算且缺少 `atomicWrite` / `summaries.put` 后守卫 -> 已统一检查 `childWork.runPublished` 并补齐 post-await 守卫。
  3. `dreaming.ts` / `dreaming-agent.ts`：`forceSettle()` 后仍可能修改共享 `owner`、执行 `commitProgress`、泄漏 `this.maintenance` 或将 run 状态写回 `running` -> 已在全部相关分支及 `model()` / `agents.create()` 返回处补齐守卫与 `maintenanceId` 清理。
  4. `cli-dreaming-runner.ts`：`!rolloutSummary && !await canPublish()` 漏检 `runState.timedOut` -> 已补齐 `failed / dreaming_timeout` 返回。
- **Round 2 非阻塞备注（0 项阻塞）**：
  - `fix.md` 中 `dreaming-agent.ts` 行号引用已修正为 `:230` 与 `:289-291`，并已补记复跑后的 `dreaming-runtime.test.ts`（6/6）与 `dreaming-incomplete-runtime.test.ts`（12/12）结果。
  - `dreaming-agent.ts` 在 `options.opened(handle)` 后若命中中止会提前触发 `handle.dispose()`（幂等，无副作用）；`cli-dreaming-runner.ts` `forwardAbort()` 保留防御性分支；`cli-dreaming-timeout-watchdog.test.ts` 可后续按需补充 `partial` 场景与假定时器断言，不阻塞本单交付。

## 流程收口

- 重要目标和关键修复覆盖：DSH 与外部 CLI 两条 Dreaming 路径均已接入默认 1 小时（3,600,000 ms）总超时看门狗、可注入测试选项、超时中止/兜底强结算与锁释放、`dreaming_timeout` 终态回执/日志及定时器清理。
- 开放问题：无
- 临时测试资源回收：所有单测临时目录均已在用例 `finally`/`afterEach` 中自动清理，无遗留隔离服务或进程。
- 交付范围与剩余事项：归档 `docs/changes/archive/bugfix-1081-dreaming-timeout-watchdog/`，推送分支 `unit/bugfix-1081-dreaming-timeout-watchdog` 并创建目标为 `develop` 的 PR，等待用户评审与合入；worktree 按合入后清理规则保留至 PR 合入。
