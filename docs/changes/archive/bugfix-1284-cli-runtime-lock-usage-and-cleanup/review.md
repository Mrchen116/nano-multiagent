# bugfix-1284-cli-runtime-lock-usage-and-cleanup 独立审查报告

- **受审版本**：`b4479ae9a03b0a6da7d6546f3af84e60a21adf17`（前序提交 `2581f18bb` → `671de5ea8` → `6218e1bfb`，基线 `origin/develop` `8f013da75`）
- **审查范围**：`packages/cli-runtime/src/{drivers/{cli-process,error-classification,drivers}.ts,runtime/cli-main-runtime.ts}`、`packages/product-contracts/src/agent-health.ts`、`packages/personal-assistant/src/presentation.ts`、`apps/im-server/src/{agent-health,gateway-delivery-receipts,db}.ts`、`tests/process-cleanup.ts` 与配套回归测试及 `fix.md`
- **整体结论**：Approved

## 审查结果

| 审查维度 | 判断 | 证据与说明 |
|---|---|---|
| Codex 写锁并发隔离与错误诊断 | pass | `detachDriver()` 在 `close()` 超时后强制收割失败时以 `reapError`（`code: 'cli_writer_lock'`，原超时挂 `cause`）保留诊断码；`finishTurnToIdleOrNext()` 纳入 `hasLiveTrackedPid(slot)` 且不重复启动后台 detach；`drivers.ts` 遇 `proc.ended` 立刻返回 `codexActiveWriterRetriesUsed` 交由外层按剩余退避预算重启，不再翻倍重试；`classifyAgentFailure` 为 `cli_writer_lock` 保持 `execution_failed` 并输出中文写锁提示 |
| 被动 `attention=0` 群消息 relay 结案 | pass | 实时回执与 `db.ts` 迁移共享 `isPassiveUnaddressedGroupRelay`，统一排除 `addressed_to_owner === true`（PA `@owner`）、实时 `task_graph` 通知、`task_context`、`failure_bounce` 与已寻址消息；对 `passive_observed` 结案行放行后续 `'failed'` 回执进入 `settleGlobalFailure`，确保 `agent_health` 降级且不发多余公共失败卡片 |
| CLI Main Agent `context_used` / `context_window` | pass | `normalizeTurnUsage` 保真 `contextUsed` 与 `contextWindow`，且仅上报 `{ context_window }` 无 token/用量时返回 `undefined` 避免虚假 `0%`；`presentation.ts` 维持 DSH / Worker 与 `request/context` 既有优先级不变 |
| 测试子进程组清理安全性与测试规模契约 | pass | 收拢为唯一共享 `tests/process-cleanup.ts`（删除两份分叉副本），POSIX 下校验 `markerPaths` 防历史 PID 复用误杀、`ps` 失败时禁杀负 `-pgid` 与未校验历史 PID、Windows 解析 `SystemRoot\System32\taskkill.exe`、`SIGSTOP` 测试均补 `try/finally`；原 670 行单测拆分为 3 份均 `<= 400` 行的新测试并通过 `test_test_naming_and_size_contract.py` |
| 规范与 Delta 校对 | no spec delta | 属于运行时锁容错、被动回执终态修正、统计字段保真与单测清理加固，未改变跨端 wire/product 契约（`test_client_contract_parity.py` 与 `test_runtime_dependency_contract.py` 全绿） |

## 历史问题闭环

1. **首轮复审 Finding 1–4（`failure_bounce`/DM 误结案、祖先链保护、复用 PID 剪枝、`reapTrackedPids` 诊断码）**：`closed` — 已于 `671de5ea8` / `6218e1bfb` 修复。
2. **PR #1091 v2 Blocking-1（`codex-writer-lock-and-usage.test.ts` 670 行超 400 行上限）**：`closed` — 已拆分为 `codex-writer-lock-retry.test.ts`（293 行）、`cli-tracked-pid-reap.test.ts`（271 行）、`cli-usage-and-cleanup.test.ts`（179 行），`test_new_test_files_under_400_lines` 通过。
3. **PR #1091 v2 Major-1（`detachDriver()` `close()` 超时后再 `reapTrackedPids()` 失败丢弃 `cli_writer_lock`）**：`closed` — 已拆分 try/catch、用 `reapError` 覆盖并保留 `cause`，补单测验证。
4. **PR #1091 v2 Major-2（被动群回执漏判 PA `@owner` 与实时 `task_graph` 通知，且吞掉后续 `'failed'` 回执）**：`closed` — 已抽共享 `isPassiveUnaddressedGroupRelay` 覆盖实时与迁移，放行 `passive_observed` 后续 `'failed'` 进入 `settleGlobalFailure`，补齐 3 类回归测试。
5. **PR #1091 v2 Major-3（`process-cleanup.ts` 历史 PID 复用误杀、`ps` 失败保护退化、双份分叉、`SIGSTOP` 缺 `try/finally`）**：`closed` — 已统一至 `tests/process-cleanup.ts` 并补复用 PID、`ps` 失败与 Windows `taskkill` 路径单测。
6. **PR #1091 v2 Minor 1–5（`finishTurnToIdleOrNext` 残留 PID、中途退出二次重试、仅 `context_window` 合成 `0%`、`cli_writer_lock` 中文提示、`fix.md` 相对路径与 `review.md` 版本锚点）**：`closed` — 已全部修复并补测与同步归档文档。

## 流程收口

- **最终结论**：Approved
- **开放问题**：无
- **验证状态**：`pnpm build && pnpm typecheck`、`python3 scripts/check_source_size.py`、`pytest tests/contract/{test_test_naming_and_size_contract,test_runtime_dependency_contract,test_client_contract_parity}.py`（31 passed）、`change_unit_ids.py check`、`docs_check.py`、`check_change_unit_archived.py` 及 20 个受影响 Vitest 测试文件全部通过
