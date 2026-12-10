# bugfix-923-publish-agent-duplicate-observation: Review

## 范围与版本

- 本次问题与需求位置：[fix.md](fix.md)（修复 `Messaging.publishAgent` 及卡片消息对同一 `message_id` 向 `pa_source_events` 重复写入观察记录与重复唤醒 PA 的问题，收紧 `PublishAgentCmd` 模型测试不变量为 `"exact_one"`，兼容存量 SQLite 库升级）
- 实际 `executed_base`：`d25f424573204e51eb523aa29d06e80ac742d9cd`
- 实际 `validated_at`：`2c4066e971d5c460e65afb63a80a660f6920d205`（独立代码审查 `Reviewed HEAD` 与全量 `im-server` 回归锚点）
- 最终 `effective_base`：`9b2cb7070f04688f54189a505931c64b93179556`
- 最终 `effective_through`：`0d48cb5a1e6b3452ee2e6e7442fc711f33eb85a9`（`d25f42457..9b2cb7070` 上游仅涉及 `evals/`、`tests/unit/test_triggerbench_*` 与 `bugfix-915` 归档文档，与 `apps/im-server/` 零重叠；rebase 后 `git range-diff` 无差异，且在 `0d48cb5a1` 复跑 `@nano/im-server` 构建与 `FC_NUM_RUNS=100` 模型不变量测试通过）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1) 同一 `(binding_id, message_id)` 在 `publishAgent`、流式回复、系统拆解及卡片状态流转下最多产生 1 条 `pa_source_events` 与 1 次提交后 PA 唤醒 | `change-code-review` / 独立审查子代理 `Independent Code Reviewer`（`04878ffe-6da6-42a4-af94-b32a1b53ce84`）/ `full` 模式（`d25f42457..2c4066e97`） | `pass` | 核实 `apps/im-server/src/schema.sql:551,555-558,602-627`（`dedupe_key = 'message:' \|\| NEW.message_id` 部分唯一索引 + `NOT EXISTS` 联合拦截）与 `apps/im-server/src/messaging.ts:798-824`（`publishAgent` 同事务 `publish=false` 落库 `message.completed` 后提交广播，`wakePersonalEvent` 仅对实际落表观察触发 1 次唤醒）；独立复跑 `FC_NUM_RUNS=100` `messaging-model-invariants.test.ts`（`3/3 passed`）及 `worker-permission-cards`、`credential-requests`、`event-source-proposals`、`personal-agent` 等 8 个关联套件（`33/33 passed`） |
| 2) `message.completed` WebSocket 广播与 `notification_hint` 对外契约保持无损 | `change-code-review` / 独立审查子代理 `Independent Code Reviewer`（`04878ffe-6da6-42a4-af94-b32a1b53ce84`）/ `full` 模式 | `pass` | 核实 `publishCommitted(completedFrame)` 保持原有顺序广播 `message.completed` 且帧结构零变更；独立复跑 `notification-parity.test.ts` 与 `thread-unread-navigation.test.ts` 全绿 |
| 3) 存量含历史重复行或无 `dedupe_key` 列的 SQLite 库打开与迁移安全幂等，且在途消息不产生跨升级重复观察 | `change-code-review` / 独立审查子代理 `Independent Code Reviewer`（`04878ffe-6da6-42a4-af94-b32a1b53ce84`）/ `full` 模式 | `pass` | 核实 `apps/im-server/src/db.ts:171` 在执行 `schema.sql` 建索引/触发器前幂等 `addColumn("pa_source_events", "dedupe_key", "TEXT")`，部分唯一索引 `WHERE dedupe_key IS NOT NULL` 不阻断历史 `NULL` 重复行，触发器 `NOT EXISTS` 结合 `pa_source_events_binding_message` 索引拦截在途消息后续 `message.completed`；`messaging-model-invariants.test.ts` 存量库升级单测通过 |
| 4) `messaging-model-oracle.ts` 收紧回 `"exact_one"` 后 `FC_NUM_RUNS=100` 与全量 `apps/im-server` 回归、本地门禁通过 | `change-orchestrator-simple` / 编排者验证（`validated_at: 2c4066e97`，并在 `effective_through: 0d48cb5a1` 复核） | `pass` | `apps/im-server/tests/messaging-model-oracle.ts` 已移除 `"at_least_one"`；全量 `apps/im-server/tests/` 135 个测试套件（678 项测试）、`pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`./scripts/docs-check`、`check_platform_parity.py` 及 Python 架构/命名契约测试（`17 passed`）全部通过 |
| 5) 最终契约增量校对（`no spec delta`） | `change-code-review` / 独立审查子代理 `Independent Code Reviewer`（`04878ffe-6da6-42a4-af94-b32a1b53ce84`）/ `full` 模式 | `no spec delta` | 确认修复仅恢复 `docs/specs/im/personal-agent.md` 既有单次观察与提交后唤醒语义，无对外 HTTP/WS/RPC 契约变更，无需更新 `docs/specs/` |

## Findings 与关闭

无存活 findings（独立代码审查 `0 CRITICAL / 0 MAJOR / 0 MINOR`）。

## 流程收口

- 重要目标和关键设计覆盖：已覆盖 `pa_source_events` 消息级触发器与部分唯一索引去重、`Messaging.publishAgent` 同事务落库与提交后有序广播、卡片流（如 `WorkerPermissionCards.finish()`）防 `Relay input identity conflict`、存量 SQLite 库兼容升级，以及 `PublishAgentCmd` 状态机不变量收紧为 `"exact_one"`。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（经独立 `change-code-review` 核实确认）。
- 版本变化后保留与补验依据：`origin/develop` 从 `d25f42457` 前进至 `9b2cb7070` 的 7 个提交仅修改 `evals/**`、`tests/unit/test_triggerbench_*` 与 `docs/changes/archive/bugfix-915-*`，与 `apps/im-server/**` 零交集；rebase 至 `0d48cb5a1` 后 `git range-diff` 完全一致，全量 `im-server` 回归与独立代码审查结论满足 `retained` 条件，并已在 `0d48cb5a1` 额外复跑 `@nano/im-server` 构建、`FC_NUM_RUNS=100` 模型测试与归档前本地门禁确认无退化。
- 测试资源回收结果：本轮未启动常驻 E2E 服务或后台守护进程；测试中创建的临时 SQLite 目录均已在 `afterEach` / `finally` 中自动清理；PR 打开期间按本仓约定保留隔离开发 worktree（`.worktrees/bugfix-923-publish-agent-duplicate-observation`），待 PR 合入后回收。
- 交付范围与剩余事项：代码修复、回归测试、独立审查记录与单元归档已全部完成，创建目标为 `develop` 的 PR 并等待远端 CI 绿灯。
