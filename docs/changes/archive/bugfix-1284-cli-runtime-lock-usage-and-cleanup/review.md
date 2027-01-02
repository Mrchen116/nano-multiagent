# bugfix-1284-cli-runtime-lock-usage-and-cleanup 独立审查报告

- **受审版本**：`671de5ea80385170a1cf9e3ebd9ac953c6a3b0c3`（初审 `2581f18bb`，基线 `origin/develop` `8f013da75`）
- **审查范围**：`packages/cli-runtime/src/{drivers/{cli-process,error-classification,drivers}.ts,runtime/cli-main-runtime.ts}`、`packages/personal-assistant/src/presentation.ts`、`apps/im-server/src/{gateway-delivery-receipts,db}.ts`、测试清理 helper 与配套回归测试及 `fix.md`
- **整体结论**：Approved

## 审查结果

| 审查维度 | 判断 | 证据与说明 |
|---|---|---|
| Codex 写锁并发隔离与错误诊断 | pass | 复审确认 `slot.trackedPids` / `trackedSessionPids` 升级为 `Map<number, CliProcess \| undefined>`，`proc.exited === true` 时即刻剪枝不再误杀系统复用 PID；`reapTrackedPids` 原始 `process.kill` 仅在 `!this.options.terminateTree && pid > 1` 触发；`already has an active writer` 走指数退避且 `cli_writer_lock` 透传至 `modelRun.attempts[].error.code` 不误触发认证降级或重水合 |
| 被动 `attention=0` 群消息 relay 结案 | pass | 复审确认 `gateway-delivery-receipts.ts` 与 `db.ts` 迁移均严格限定 `conversations.type === 'group'` 且排除 `failure_bounce`、`failure-bounce:*`、`retry:*`、`task_context` 与 `addressed_to_agent === true`；`message_receipts` stage-1/stage-2 保持完整，历史 DM 与 `failure_bounce` 回归测试全过 |
| CLI Main Agent `context_used` / `context_window` | pass | `normalizeTurnUsage` 完整保留 `contextUsed` 与 `contextWindow`；`presentation.ts` 优先使用显式 `contextUsed` 且维持 DSH / Worker 与 `request/context` 既有优先级不变 |
| 测试子进程组清理安全性 | pass | 复审确认 `obj.parent` 仅限 `win32`，全路径强制 `pid > 1` / `pgid > 1`，`safeKill` 拒绝 `0`/`1`/`-1` 并保护自身与祖先链（并顺手修正祖先链循环前预置 `process.ppid` 提前 break 的 1 行微调），确认 0 僵尸测试进程残留 |
| 规范与 Delta 校对 | no spec delta | 属于运行时锁容错、被动回执终态修正、统计字段保真与单测清理加固，未改变产品对外契约 |

## 历史问题闭环

1. **Finding 1（`failure_bounce` 与非群聊 relay 误结案）**：`closed` — 已限定 `conversations.type === 'group'` 并显式排除 `failure_bounce`/`retry:*`/`task_context`/`addressed_to_agent === true`，补齐 DM 与 `failure_bounce` 回归测试。
2. **Finding 2（测试清理 helper POSIX `kill(-1)` / 祖先进程风险）**：`closed` — 已限 `win32` 解析 `obj.parent`、强守 `pid > 1` / `pgid > 1`、保护祖先链（含收尾时将 `process.ppid` 回退加入移至循环之后）并补单元测试。
3. **Finding 3（裸 PID 追踪存在 OS PID 复用误杀风险）**：`closed` — 改为 `Map<number, CliProcess | undefined>` 并在 `proc.exited === true` 时安全剪枝，补复用 PID 回归测试。
4. **Finding 4（`reapTrackedPids` 丢失 `code: 'cli_writer_lock'`）**：`closed` — 已经 `handleTurnFailure` 透传至 `modelRun.attempts[].error.code` 并补断言。

## 流程收口

- **最终结论**：Approved
- **开放问题**：无
- **验证状态**：`pnpm build && pnpm typecheck`、`test_runtime_dependency_contract.py`（17 passed）、PA 80 文件 644 用例、`apps/node` 89 文件、`cli-runtime` & `im-server` 21 核心文件及复审 9 文件 35 用例全部通过
