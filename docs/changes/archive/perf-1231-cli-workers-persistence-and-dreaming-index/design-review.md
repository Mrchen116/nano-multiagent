# perf-1231 设计审查

## Round 1

- reviewer: Delivery Engineer（设计核查，覆盖 R2-P13 决策 D5 与 R2-P14 六大语义边界）
- target: `b6c61c924`，`spec.md`、`design.md`
- review_mode: full
- mode_reason: 首轮完整设计审查，核对隔离表结构、分页游标、热驱逐时机与 Dreaming 增量剪枝不变量

### Coverage 与证据

- 核对 `packages/product-contracts/src/runtime-rpc-work.ts` 与 `packages/personal-assistant/src/global-agent.ts:2615-2689`：现有协议与调用方已完整消费 `session.work.children` 的 `afterId`/`next` 与 `session.work.child` 的 `afterSeq`/`more`，且通过 `prior.throughSeq === child.throughSeq` 短路；将 `cli_workers.head_seq` 与 0-based `seq`（无事件 `-1`）对齐后可修复既有 off-by-one 缺陷且无需修改共享契约。
- 核对四表隔离设计：`cli_workers`、`cli_worker_events`、`cli_worker_reports`、`cli_worker_turns` 完全独立于 `sessions`/`events`，避免 Worker 事件进入 Dreaming 扫描范围；mock `ledger` 自动回退内存模式，保留既有单测兼容。
- 核对 Dreaming 增量索引：`events CROSS JOIN sessions` 强制以 `events.rowid > scanned_rowid` 主键推进，避免 SQLite 选错索引路径；仅在全键进入单调 `dreaming_consumed` 或不可逆 `dreaming_withdrawn` 或无有效内容时剪枝，完整守住迟到 `tool/result`、PA 资格切换、可恢复 `inputs.status='withdrawn'`、`excludeTaskContextIds`、32KB 截断、手动 `request` 区分 `already_processed` 与 `taskReads` 去膨胀等 6 大边界。
- 核对活动时间优化：`sessions.last_business_event_time` 与覆盖索引 `idx_sessions_agent` 配合 `ensureSession` 的 `ON CONFLICT DO UPDATE` 与 `appendEvent` 同事务更新，彻底消除 `events` 全表 `json_extract`；`tickInternal()` 前置 `dueAt` 检查并由 `runtime-product-bridge.ts` 改调 `getLiveLastActivityAtForAgent()`，消除未到期查询与双次 SQLite 查询。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

无。

### Verdict

Approved（0 CRITICAL / 0 WARNING）
