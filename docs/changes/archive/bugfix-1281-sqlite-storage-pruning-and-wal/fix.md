# bugfix-1281: 解除 SQLite 存储清理死锁、约束 WAL/Freelist 膨胀与补齐 IM 启动错误日志

## Relations

- Related: [refactor-1025-edge-first-work-storage-and-relay](../archive/refactor-1025-edge-first-work-storage-and-relay/design.md)
- Related: [perf-1229-work-journal-prune-and-bridge-backpressure](../archive/perf-1229-work-journal-prune-and-bridge-backpressure/fix.md)
- Related: [refactor-655-retire-usage-rollup](../archive/refactor-655-retire-usage-rollup/design.md)
- Deployment: [deployment-prompt.md](./deployment-prompt.md)

## 原始报告

运维巡检与稳定性反馈（`OPT-11`）发现生产 IM 与多节点（Mac / Mini）SQLite 存储持续膨胀、清理链路出现结构性死锁，同时 IM 进程启动异常日志过于简陋：

1. **`global.sqlite3` `journal` 表清理永久死锁**：一旦有 Agent 被删除并执行 `purgeAgent`，其 `journal` 行被覆写为 `work_redacted` 且 `observed_at = NULL`，此后 `NodeWorkStore.prune()` 在遇到首条 `observed_at IS NULL` 时直接退出，`journal_floor` 永远停滞。
2. **WAL 与 Freelist 无上限膨胀**：旧库默认 `auto_vacuum = 0 (NONE)` 且未配置 `journal_size_limit`，同时 `InboxStore` 迁移回填 `observed_at` 在单事务内更新整表、且清理批次后未执行增量真空与 WAL 截断，导致生产库累积 ~2.95 GB freelist 与 ~906 MB WAL。
3. **Mini 节点 `node.sqlite3` `runtime_events` 清理死锁**：一条陈旧遗留的 `state='unknown', source IS NULL` 发布记录永久触发 `hasUnsourcedPending = true`，导致 `pruneGlobalRuntimeEvents()` 每次直接返回 `0`，`runtime_events` 无限增长。
4. **IM 侧剩余无界表与已退役僵尸表**：`work_sync_redactions` 墓碑与 `pa_operations.evidence_json` 大对象长期只增不减；`refactor-655` 退役的 `usage_metrics`、`usage_receipts`、`usage_reports` 僵尸表仍残留在旧库中。
5. **IM 启动失败日志缺少诊断上下文**：`apps/im-server/src/main.ts` 顶层 `catch` 仅打印 `error.message`，缺少时间戳、SQLite `code`/`errcode`/`errstr` 与调用栈。

## 现象 / 复现

1. **Journal 清理死锁**：构造已 ACK 的 `journal` 序列，当队首或前缀中存在 `purgeAgent` 写入的 `work_redacted`（`observed_at IS NULL`）时，推进时钟超过 3 天后调用 `inbox.pruneWorkStorage()`：`prunedJournalRows === 0`，`journalFloor` 不推进。
2. **WAL / Freelist 不回收**：在 `global.sqlite3`、`node.sqlite3`、`im_service.sqlite3` 写入大块数据并执行清理后，未设置 `journal_size_limit` / `auto_vacuum=INCREMENTAL` 且未在事务外执行 `incremental_vacuum` + `wal_checkpoint(TRUNCATE)`，`-wal` 文件保持非零体积且空闲页不归还操作系统。
3. **`runtime_events` 永久跳过清理**：在 `publications` 写入一条无 `source` 且长期停留在 `state='unknown'` 的记录后，`GlobalAgent.projectRootPage()` 始终传入 `hasUnsourcedPending = true`，`store.pruneGlobalRuntimeEvents()` 恒返回 `0`。
4. **IM `work_sync_redactions` 与 `pa_operations.evidence_json` 无界增长**：持续推进 `through_seq` 或跨日志滚动后，`work_sync_redactions` 不随 `work_sync_uploads` / `work_sync_identities` 一同裁剪；终态过期的 `pa_operations` 持续保留完整的重复 `payload` / `attachment_snapshots` / `sources` JSON。
5. **IM 启动报错信息缺失**：`main.ts` 仅输出 `database or disk is full`，无时间戳、`errcode=13` 或堆栈。

## 根因

- **原始设计意图与必须保住的不变量**（追溯自 `refactor-1025`、`perf-1229` 与 `refactor-655`）：
  - `journal` 清理必须严格保持连续前缀删除（绝不在 `journal.seq` 上留下空洞），稳态无过期行时保持 O(1) 快速路径不扫描/解析 JSON，遇到损坏 JSON 或非 `work_redacted` 的无时间戳行时仍作为安全 barrier 且不抛 SQLite 异常，`journal_seq` 与 `journal_floor` 保持单调不倒退。
  - `runtime_events` 清理绝不能删除 `sessionMaxSeq`（保护 `cursor()`）、绝不能触碰 `single_thread` 会话，且对**仍在恢复窗口内**的无 `source` `sending`/`unknown` 发布必须继续保护其 `tool/call` 所在 `seq`（保证 `recoverPublications()` 能无损恢复 `turn` 与原文）。
  - `work_sync_redactions` 必须保留近期重试窗口（`through_seq - imWorkSyncReceiptsKeep` 内）与进行中删除操作（`agent_deletions.state != 'deleted'`）的墓碑，以守住 `work-sync` 并发上传/重传去重不变量。
  - `pa_operations` 必须完整保留 `request_key`、`payload_json`、`payload_digest` 与 `message_id`/`result_json`，确保幂等重试不冲突且不崩溃；活跃及近期记录的 `evidence_json` 不得提前裁剪。
- **根因逐项定位**：
  1. `packages/personal-assistant/src/inbox.ts`（`purgeAgent`）覆写 `work_redacted` 时显式置 `observed_at=NULL`；`packages/personal-assistant/src/node-work-store.ts`（`prune()`）将所有 `observed_at IS NULL` 一律视为永久 barrier，未区分已 ACK 的遗留 `work_redacted` 与真正异常/无时间戳事件。
  2. `inbox.ts`（`observed_at` 迁移回填）使用单条全表 `UPDATE`，在历史大表上生成单事务巨型 WAL；`inbox.ts`、`store.ts`、`apps/im-server/src/db.ts` 均未在建表前设置 `PRAGMA auto_vacuum=INCREMENTAL`（注意 SQLite 必须在 `journal_mode=WAL` 写入 page 1 之前设置才能对新库生效）及 `PRAGMA journal_size_limit=67108864`，且各清理路径完成后缺少非阻塞的 `incremental_vacuum` + `wal_checkpoint(TRUNCATE)`。
  3. `packages/personal-assistant/src/global-agent.ts`（`projectRootPage`）仅用布尔值 `inbox.pendingPublications(sessionId).some(pub => pub.source === null)` 判断，未检查 `publications` 时效（表亦缺少 `updated_at` 列）或 `store.toolCall()` 是否仍存在于 `runtime_events`，导致一条陈旧或孤立的 `unknown` 记录永久锁死整张表。
  4. `apps/im-server/src/work-sync.ts` 在推进 `pruneFloor` 时只清理了 `work_sync_uploads` 和 `work_sync_identities`，遗漏了 `work_sync_redactions`；`apps/im-server/src/personal-actions.ts` 从未对终态/过期 `pa_operations.evidence_json` 做压缩；`refactor-655` 移除了新库建表但未对旧库执行 `DROP TABLE IF EXISTS usage_metrics/usage_receipts/usage_reports`。
  5. `apps/im-server/src/main.ts` 顶层错误处理器只输出 `error.message`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与存储不变量审查 | 1) `work_redacted`（含新建与遗留 `observed_at IS NULL`）是否既解除 `journal` 清理死锁，又不破坏连续前缀、损坏 JSON 安全屏障与 O(1) 稳态路径？<br>2) `PRAGMA auto_vacuum=INCREMENTAL` / `journal_size_limit=64 MiB` 与非阻塞 `reclaimSqliteSpace`（`busy_timeout=0` 保护）是否确保新库生效、旧库无副作用、且外部读连接存在时不卡事件循环？<br>3) `resolveUnsourcedPublicationPruneGuard` 是否在解除陈旧/无 `tool/call` `unknown` 发布死锁的同时完整保护新鲜未结发布与 `single_thread` 隔离？<br>4) `work_sync_redactions`、`pa_operations` 压缩与 `usage_*` 僵尸表清理是否守住删除并发/重传幂等与跨包依赖红线？ | `change-code-review` | 独立审查者核对 `packages/personal-assistant` 与 `apps/im-server` diff、新增单测及回归套件、`test_runtime_dependency_contract.py` 与 `deployment-prompt.md`。 |

**多端说明**: Platform-Parity-Exempt — 本次修复仅涉及 Node / `@nano/personal-assistant` 与 `@nano/im-server` 后端 SQLite 存储清理、WAL/Freelist 回收及服务端启动日志，不涉及任何 Web / Desktop / iOS 前端界面或跨端协议变更。

**关键旅程录屏**: 不录 — 无前端 UI 或交互旅程变更。

## 修复

1. **解除 `global.sqlite3` `journal` 清理死锁（`packages/personal-assistant/src/inbox.ts`、`packages/personal-assistant/src/node-work-store.ts`）**：
   - `InboxStore.purgeAgent` 覆写 `work_redacted` 时保留原有非空 `observed_at`（缺失时填充当前 ISO 时间戳 `COALESCE(NULLIF(observed_at,''), ?)`），不再将 `observed_at` 清为 `NULL`，同时保持 `work_redacted` 事件 JSON 载荷格式完全兼容既有同步契约。
   - `NodeWorkStore.prune()` 保持稳态 O(1) 快速路径（仅在 `observed_at` 为空/NULL 时对首行检查 `json_valid(event)=1` 的 `$.type`），并将 `seq <= throughSeq` 下 `observed_at` 为空/NULL 的遗留 `work_redacted` 视为可清理项，而非永久 barrier；非 `work_redacted` 的空时间戳行、损坏 JSON 与乱序新鲜时间戳仍继续作为安全 barrier 且绝不抛异常。
2. **WAL/Freelist 上界治理与可断点续跑分块迁移回填（`packages/personal-assistant/src/sqlite.ts`、`inbox.ts`、`store.ts`、`node-work-store.ts`、`apps/im-server/src/sqlite-maintenance.ts`、`db.ts`、`work-records.ts`、`work.ts`）**：
   - 在 `InboxStore`、`NodeStore`、`openDatabase` 打开 SQLite 时，先设置 `PRAGMA auto_vacuum=INCREMENTAL` 再启用 `PRAGMA journal_mode=WAL` 与 `PRAGMA journal_size_limit=67108864`（64 MiB），确保所有新库初始化为 `auto_vacuum=2`、旧库无副作用兼容（现有生产库一次性 `VACUUM` 步骤见 [deployment-prompt.md](./deployment-prompt.md)）。
   - 将 `InboxStore` 中 `journal.observed_at` 历史回填改为按 `seq` 游标每 5,000 行一个 `writeTransaction` 分块提交，并在 `metadata` 内原子持久 `journal_observed_at_backfill_cursor` 与完成标记 `journal_observed_at_backfill_v1=done`，确保中途崩溃或历史半回填库重启后可幂等断点续跑；实际更新行数大于 0 时在迁移结束后执行一次 `{ force: true }` 空间回收。
   - 新增共享辅助函数 `reclaimSqliteSpace(db, pagesOrOptions)`：仅在非事务态下执行，内置按 `DatabaseSync` 实例节流的 `WeakMap`（默认最小间隔 `SQLITE_RECLAIM_MIN_INTERVAL_MS = 5 分钟`，支持 `{ force: true }`、`minIntervalMs`、`nowMs`），先将 `PRAGMA busy_timeout` 临时切为 `0`（`finally` 恢复原值），当 `auto_vacuum === 2` 时运行 `PRAGMA incremental_vacuum(1000)` 并执行 `PRAGMA wal_checkpoint(TRUNCATE)`；既避免热路径频繁 `F_FULLFSYNC`，又在并发外部只读快照存在时毫秒级返回而不阻塞事件循环。
   - `NodeStore.pruneGlobalRuntimeEvents()` 经 `reclaimSqliteSpace` 默认 5 分钟节流回收；`WorkRecords.pruneAgentRingBuffer()` 不在实时 `POST /work-sync/.../events` HTTP 热路径同步刷盘，仅标记 `reclaimPending` 交由 `slimLegacyBatch()` 与每 10 分钟常驻维护定时器统一执行 `{ force: true }` 回收；`InboxStore.pruneWorkStorage()` 等周期性维护入口传入 `{ force: true }`。
3. **解除 Mini `node.sqlite3` `pruneGlobalRuntimeEvents` 死锁（`packages/personal-assistant/src/inbox.ts`、`global-agent.ts`、`store.ts`）**：
   - 为 `publications` 表新增 `updated_at INTEGER` 列（新旧库自动兼容），在 `preparePublication`、`settlePublication`、`cancelAgent` 时写入时钟毫秒戳，并由 `pendingPublications()` 返回 `state` 与 `updated_at`。
   - 新增并导出 `resolveUnsourcedPublicationPruneGuard()`（默认 3 天窗口 `UNSOURCED_PUBLICATION_PRUNE_HORIZON_MS`）：仅保护 `runtime_events` 中**仍存在对应 `tool/call`** 且在 3 天恢复窗口内（或尚处于尾部窗口内的无时间戳遗留 `sending`）的未结无 `source` 发布，返回精确下界 `{ protectedBeforeSeq: minSeq }`；陈旧超时、已被后续 >200 事件替代的遗留无时间戳 `unknown`、以及 `runtime_events` 中已无对应 `tool/call` 的记录均不再阻塞清理。
   - `NodeStore.pruneGlobalRuntimeEvents` 保持原有布尔参数 `hasUnsourcedPendingPublications = true` 向后兼容，同时支持 `{ protectedBeforeSeq }` 精细保护（允许继续清理 `seq < protectedBeforeSeq` 的更早事件，同时完整保留新鲜未结发布的 `tool/call`）。
4. **约束 IM 剩余无界表并清理退役僵尸表（`apps/im-server/src/work-records.ts`、`work-sync.ts`、`work.ts`、`sqlite-maintenance.ts`、`schema.sql`、`personal-actions.ts`、`db.ts`、`packages/personal-assistant/src/store.ts`）**：
   - 新增 `pruneWorkSyncRedactions(db, scope?, limit = 1000)`：单批上限默认 1,000 行（`rowid IN (SELECT ... LIMIT ?)`），避免首次清理大事务过重；在 `work-sync.ts` `POST /events` 与 `PUT /events/:seq/parts/:part` 推进 `pruneFloor = through_seq - imWorkSyncReceiptsKeep` 时同步裁剪已过重试窗口且无进行中删除（`agent_deletions.state != 'deleted'`）的墓碑；在 `slimLegacyBatch()` 与每 10 分钟常驻维护定时器中额外清理**已在 `agent_work_journals` 中存在且 `rowid` 严格早于该节点最新已同步 journal（`through_seq > 0`）**、无未提交分片且已删除完成的旧日志墓碑，严格保护刚 rollover 尚未完成首同步的新 journal 墓碑。
   - 新增 `compactExpiredPaOperations(db, options?)` 与 `schema.sql` 部分索引 `pa_operations_compaction`（覆盖未压缩终态行，避免稳态全表扫描）：将超过 7 天（`PA_OPERATION_EVIDENCE_TTL_MS`）的终态（`confirmed` / `invalidated` / `not_sent`）或已过 `expires_at` 的 `invalidated`/`not_sent` 操作中大于 128 字节的 `evidence_json` 压缩为 `{"compacted":true}`，完整保留 `payload_json`、`payload_digest` 与回执字段；同步加固 `PersonalActions.project()` 与 `review()` 对已压缩记录的幂等重试处理。
   - 在 `apps/im-server/src/db.ts` 新增幂等迁移 `drop-retired-usage-tables-v1` 删除已退役的 `usage_metrics` 与 `usage_receipts`，在 `packages/personal-assistant/src/store.ts` 初始化时执行 `DROP INDEX IF EXISTS usage_reports_pending; DROP TABLE IF EXISTS usage_reports;`（核查全仓与 `docker-migration-export` 均无任何代码或测试依赖此三表）。
5. **增强 IM 启动失败错误日志（`apps/im-server/src/startup-error.ts`、`apps/im-server/src/main.ts`）**：
   - 新增 `formatStartupError(error, timestamp)` 格式化 ISO 时间戳、SQLite/Node 错误 `code`/`errcode`/`errstr`、错误消息与完整堆栈，并兼容非 `Error` 抛出值。

## 验证

- **全仓构建与类型检查**：
  - `pnpm build` 通过（全部 9 个工作区包与 `build-node-release.mjs` 成功）。
  - `pnpm typecheck` 通过（含全部工作区包、`evals/tsconfig.json`、`scripts/contract-inventory`）。
- **新增与更新回归测试**：
  - `packages/personal-assistant/tests/node-work-store-prune.test.ts`（4/4 通过）：更新 `purgeAgent` 保留 `observed_at` 行为验证，确认非 `work_redacted` 的 `NULL` / 空字符串 / 乱序新鲜时间戳 / 损坏 JSON 仍作为安全 barrier。
  - `packages/personal-assistant/tests/sqlite-storage-pruning-wal.test.ts`（4/4 通过）：覆盖遗留 `work_redacted`（`observed_at IS NULL` / `''`）不再死锁 `journal` 清理、>5,400 行旧库分块迁移回填、`auto_vacuum=INCREMENTAL` + `journal_size_limit=64 MiB` + 清理后 WAL 截断为 0 字节及并发读快照不阻塞（<1s）、`usage_reports` 清理与陈旧/缺失 `tool/call` `unknown` 发布不再阻塞 `runtime_events` 清理（含 `GlobalAgent.recover()` 端到端验证）。
  - `apps/im-server/tests/sqlite-storage-pruning-wal.test.ts`（4/4 通过）：覆盖新库 `auto_vacuum=2` / `journal_size_limit=64 MiB` 与旧库 `usage_metrics`/`usage_receipts` 幂等删除、`work_sync_redactions` 按 `pruneFloor` 与滚动旧日志裁剪并保护进行中删除与近期窗口、`pa_operations` 终态过期 `evidence_json` 压缩及 `PersonalActions.project()` / `slimLegacyBatch()` 幂等与 WAL 截断、以及 `formatStartupError` 格式化。
- **相关回归套件与契约验收**：
  - `packages/personal-assistant` 相关 vitest（`node-work-store.test.ts`、`node-work-store-prune.test.ts`、`sqlite-storage-pruning-wal.test.ts`、`work-sync.test.ts`、`global-agent.test.ts`、`inbox.test.ts`）全部通过。
  - `apps/im-server` 相关 vitest（`sqlite-storage-pruning-wal.test.ts`、`work-sync.test.ts`、`work-ring-buffer.test.ts`、`work-orphan-unknown-turns.test.ts`、`personal-disclosure.test.ts`、`pa-pure-owner-private-matrix.test.ts`、`pa-permission-migration.test.ts`、`docker-migration-export.test.ts`）全部通过。
  - `pytest tests/contract/test_runtime_dependency_contract.py -q`：**17 passed**。
  - `scripts/docs_check.py` 与 `scripts/change_unit_ids.py check` 全部通过。
