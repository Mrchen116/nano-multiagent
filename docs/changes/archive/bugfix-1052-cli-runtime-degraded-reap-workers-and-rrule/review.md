# bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule: Review

## 范围与版本

- 本次问题与需求位置：`docs/changes/archive/bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule/fix.md`（`@nano/cli-runtime` `CLI-7`、`CLI-8`、`CLI-9` 修复）
- 实际 `executed_base` / `validated_at`：`773e252c16f0a97f12421c27328f0bc380b24c0d`（`origin/develop`） / `ca2d9188a66748958f890d1560eeee30023073d5`
- 最终 `effective_base` / `effective_through` 与保留依据：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `HEAD`（自 `validated_at` 起仅新增本归档 `review.md` 并移入 `docs/changes/archive/`，无任何源码或测试变更）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 证据与说明 |
|---|---|---|---|
| `CLI-7` `cli_auth_required` / `cli_rate_limited` 降级子进程回收与重登会话续接 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | 受审版本 `ca2d9188a66748958f890d1560eeee30023073d5`：`cli-main-runtime.ts` 在分类为 `cli_auth_required` / `cli_rate_limited` 时调用 `detachDriver(slot)` 销毁残留子进程与 `HostMcpGateway`，同时保留 `slot.cliSessionId` 供重登后新进程恢复原会话；`degraded-reap-and-workers.test.ts` 通过 |
| `CLI-8` 委派 Worker 回合结束后进程/桥接及时回收、`hibernateSession` `closeIdle` 与 `cliSessionId` 多轮续跑 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | `cli-workers.ts` 在 worker turn 结算后微任务延迟执行 `closeWorkerRuntime` 避免 `TurnEvents.onEnd` 死锁与单次会话退出误报，并在后续 `send` / `thread_target` 改绑 / `deliverThread` 时经 `ensureWorkerDriver` 以 `cliSessionId` 重新拉起（保留 `hadThreadOrigin` 与 `rebind_failed` 回滚语义）；`degraded-reap-and-workers.test.ts`、`thread-worker-rebind.test.ts`、`main-engine-recovery.test.ts` 全部通过 |
| `CLI-9` `YEARLY` + `BYWEEKNO` RFC 5545 §3.3.10 日期匹配与序数 `BYDAY` 拒绝 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | `recurrence.ts` 实现 `week1StartOffset` 与 `dayMatchesByWeekNo`，按 `WKST` 首周至少 4 天规则支持正负周号、53 周跨年边界与 `BYDAY`/`BYMONTH`/`BYMONTHDAY`/`BYYEARDAY` 组合，并拒绝序数 `BYDAY` 与 `BYWEEKNO` 混用；`rrule-byweekno.test.ts` 与 `host-scheduler.test.ts` 与 `rrule` 基线对齐 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `no spec delta` | `test_runtime_dependency_contract.py`（16 passed）、`GITHUB_BASE_REF=develop test_test_naming_and_size_contract.py`（2 passed）、`docs_check.py` 与 `check_platform_parity.py` 全部通过，行为修复与现有 `cli-runtime` 契约一致 |

## Findings 与关闭

无存活 findings（独立代码审查 0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：3 项 CLI 运行时问题（`CLI-7`、`CLI-8`、`CLI-9`）及新增回归单测均已覆盖并通过独立审查。
- 开放问题：无
- 最终 delta 校对：内部子进程生命周期与日历规则计算修复，无公开契约、随包 Skill 或 `docs/specs/` 增量（`no spec delta`）。
- 版本变化后保留 / 补验的判断与依据：`validated_at`（`ca2d9188a66748958f890d1560eeee30023073d5`）之后仅归档本 unit 文档，无源码或测试改动，原验证结论完整有效。
- 关键旅程录屏：不适用，纯后端 `@nano/cli-runtime` 子进程回收、委派 Worker 会话恢复与日历规则过滤修复，无客户端 UI 变更。
- 测试资源回收结果：单测创建的临时目录与模拟子进程均在 `afterEach` / `finally` 中自动清理，无遗留后台进程；开发 worktree `.worktrees/bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule` 按规则在 PR 合入前保留。
- 交付范围与剩余事项：归档后推送 `unit/bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule` 并创建指向 `develop` 的 PR，交由维护者审查合入。
