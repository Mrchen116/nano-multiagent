# bugfix-1281-sqlite-storage-pruning-and-wal 独立审查报告

- **受审版本**：`58eabe79d8ffba8d2020f89f1732eb39860dcc08`（基线 `origin/develop` `8f013da75`）
- **审查范围**：`packages/personal-assistant/src/{sqlite,inbox,node-work-store,store,global-agent}.ts`、`apps/im-server/src/{db,sqlite-maintenance,work-records,work-sync,work,personal-actions,startup-error,main}.ts`、配套回归测试、`fix.md` 与 `deployment-prompt.md`
- **整体结论**：Approved

## 审查结果

| 审查维度 | 判断 | 证据与说明 |
|---|---|---|
| SQLite WAL/死页回收与并发安全 | pass | 核实 `PRAGMA auto_vacuum=INCREMENTAL` 位于 `journal_mode=WAL` 之前且设置 `journal_size_limit=67108864`；`reclaimSqliteSpace()` 入口守卫 `db.isTransaction`，同步句柄临时切 `busy_timeout=0` 并在 `finally` 无条件恢复，独立测试验证并发读事务下非阻塞且不漏恢复 |
| `journal` 与 `runtime_events` 裁剪死锁修复 | pass | `purgeAgent` 保留 `observed_at`、`NodeWorkStore.prune()` 解开历史 `work_redacted` 空时间戳栅栏且保留非脱敏空值/损坏 JSON/乱序/连续前缀/水位线不变量；5,000 行分块迁移单调推进；`resolveUnsourcedPublicationPruneGuard` 以 3 天窗口与 `protectedBeforeSeq` 保护活跃未溯源发布同时解开历史 `unknown` 死锁 |
| IM 无界表收口、旧表清理与启动日志 | pass | `pruneWorkSyncRedactions` 严守活跃删除与重试窗口；`compactExpiredPaOperations` 仅压缩超期终态 `evidence_json` 并已核对 `personal-actions.ts` / `pa-publication.ts` / `migrate-pa-permissions.ts` 全部读取方；`work.ts` 维护定时器 `unref()` 并在 `onClose` 清理；退役表全仓零引用；`formatStartupError` 补全时间戳、errcode 与堆栈 |
| 一次性部署提示词与迁移实演 | pass | `deployment-prompt.md` 满足 `docs/changes/README.md` 全部条款；独立审查者已在临时 WAL `auto_vacuum=0` 库实测提示词中的离线 `VACUUM` 序列（2.05 MB → 217 KB，`auto_vacuum: 0 -> 2`，`freelist: 450 -> 0`，`quick_check=ok`） |
| 规范与 Delta 校对 | no spec delta | 属于存储层内部死锁修复、空间回收与启动错误日志改进，未改变产品对外行为契约 |

## Findings

PR #1088 复审（`v2`）发现的 5 项工程与运维手册问题均已核实并完成根因修复与回归覆盖：
1. **Blocking-1（已修复）**：`pruneWorkSyncRedactions` 旧日志裁剪改为仅清理已在 `agent_work_journals` 中存在且 `old.rowid < MAX(latest.rowid WHERE through_seq > 0)` 的旧日志墓碑，避免误删刚 rollover 尚未完成首同步的新 journal 墓碑。
2. **Major-1（已修复）**：`InboxStore` `journal.observed_at` 分块回填改为在 `metadata` 原子记录 `journal_observed_at_backfill_cursor` 与 `journal_observed_at_backfill_v1=done`，支持断点续跑与半回填历史库自愈。
3. **Major-2（已修复）**：`reclaimSqliteSpace()` 内置按 `DatabaseSync` 实例 5 分钟节流（支持 `{ force: true }` 与可注入时钟），并将 `WorkRecords.pruneAgentRingBuffer()` 的空间回收下沉至 `slimLegacyBatch()` / 10 分钟常驻维护定时器，消除热路径同步 `F_FULLFSYNC` 风险。
4. **Minor-1（已修复）**：`deployment-prompt.md` 统一为单一无歧义停服 `VACUUM` 顺序，并补充 `SQLITE_TMPDIR` 临时空间防 `SQLITE_FULL` 要求。
5. **Minor-2（已修复）**：`pruneWorkSyncRedactions` 增加默认 1,000 行单批上限，`schema.sql` 增加 `pa_operations_compaction` 部分索引并使 `compactExpiredPaOperations` 命中索引检索。

## 流程收口

- **最终结论**：Approved
- **开放问题**：无
- **验证状态**：`pnpm build && pnpm typecheck`、`docs_check.py`、`change_unit_ids.py check`、`test_runtime_dependency_contract.py`（17 passed）、14 个核心测试文件 215 用例及独立复跑 12 用例 + 离线 `VACUUM` 演练全部通过
