# perf-1231 CLI Worker 历史落盘与 Dreaming 增量索引

## 背景与问题

长期运行的外置 CLI 主 Agent 节点在两处核心路径存在内存与 SQLite 扫描线性膨胀（审计项 **R2-P13**、**R2-P14**）：

1. **CLI Worker 历史常驻堆内存且分页/游标未接通（R2-P13）**：
   - `LocalCliWorkers` 将所有 Worker 的 `events[]`、`reports[]`、`launchedTurns`、`lastSummary` 常驻在 V8 堆内存 `Map` 中，从不落盘，子进程休眠或驱逐后也永不移出 `Map`，长时间运行内存线性增长。
   - `session.work.children` 与 `session.work.child` 忽略协议已有的 `afterId` / `next` 与 `afterSeq` / `more` 分页契约，且 `CliWorkerWorkRecorder.listWorkChildren` 将 `throughSeq` 错填为 `events.length`（与 0-based `seq` 差 1），导致 `GlobalAgent` 无法通过 `prior.throughSeq === child.throughSeq` 短路，每轮 Work 同步都重复全量拉取所有 Worker 事件。
2. **Dreaming 每分钟双次全表扫描与全历史重复解析（R2-P14）**：
   - 节点每 60 秒调用 `CliDreamingRunner.tick()`；`tickInternal()` 在 `dueAt` 判定前即计算 `effectiveLastActivityAt()`，且 `runtime-product-bridge.ts` 经 `getLastActivityAtForAgent` 查询一次 `latestBusinessEventTime` 后，`effectiveLastActivityAt()` 又重复查询一次，而 `latestBusinessEventTime` 每次都对 `events` 做全表 `json_extract` 扫描且 `sessions` 缺 `agent_id` 索引。
   - `HostEventLedger.dreamingBatch()` 每次从 `events.rowid = 1` 全表扫描并双重 `JSON.parse`，即使无新材料也全量扫描解析历史；同时将历史已消费的含 `task_graph` `tool/result` 持续塞入 `taskReads` 导致无限膨胀。

## 目标与验收标准

### R2-P13：CLI Worker 独立四表 SQLite 持久化、热缓存驱逐与真分页

- 在 `HostEventLedger` 中通过独立模块托管四张隔离表（`cli_workers`、`cli_worker_events`、`cli_worker_reports`、`cli_worker_turns`），不写入 `sessions` / `events`，绝不污染 Dreaming 扫描。
- 写透事件、报告、turn 去重与元数据；SQLite 支撑模式下热句柄不再累积完整 `events[]` / `reports[]` / `launchedTurns`；当 Worker 进入终态（`completed` / `failed` / `interrupted`）且无活跃 `driver` / `bridge` / `thread` 绑定时，自动从热 `Map` 驱逐，`closeIdle()` / `closeAll()` 后内存占用不再随历史 Worker 数量增长。
- 驱逐后 `read_worker`、`delegate(action='send')`、`deliverThread` 按需从 SQLite 读回或恢复 `cliSessionId`，且读取不重新膨胀热 `Map`；无 SQLite worker store 的最小 mock `ledger` 自动回退内存实现以兼容既有单测。
- `session.work.children` 接通 `afterId` / `next` 键集分页（默认每页 100 条），并将 `throughSeq` 修正为 0-based `head_seq`（无事件时 `-1`）；`session.work.child` 接通 `afterSeq` / `more` 分页（默认每页 200 条）；`slot` 休眠或冷重启尚未重建 `slot.workers` 时仍可通过 `resolveLedgerForRootSession` 从 SQLite 回放历史。

### R2-P14：Dreaming 活动时间 O(1) 水位与增量扫描索引

- `sessions` 表增量加列 `last_business_event_time` 并建索引 `idx_sessions_agent`，旧库打开时一次性回填；`appendEvent()` 在写入业务事件时同事务维护该列，`ensureSession()` 不覆盖该列；`latestBusinessEventTime()` 改为 O(1) 索引查询。
- `CliDreamingRunner.tickInternal()` 前置 `dueAt` 判定，未到期（`already_ran_cycle` / `not_due`）零活动查询；消除 `runtime-product-bridge.ts` 与 `effectiveLastActivityAt()` 的重复 `latestBusinessEventTime` 调用。
- 引入三张增量表（`dreaming_scan_state`、`dreaming_open_calls`、`dreaming_pending_events`），按 `events.rowid > scanned_rowid` 单调推进；严格守住 6 大语义边界：迟到 `tool/result` 跨批 O(1) 配对、PA `policy` 排除/重新启用保留、可恢复 `inputs.status='withdrawn'` 保留、`excludeTaskContextIds` 与 32KB `full` 截断保留、手动 `request` 在 pending 未命中时定向 `(session_id, turn)` 准确区分 `already_processed` 与 `invalid_request_ref`、`taskReads` 仅从待消费候选收集且不含已消费历史。
- 无新材料且无挂起候选时，`dreamingBatch()` 实现 0 行 `events` 扫描、0 次 `JSON.parse`。

## 非目标

- 不变更 `packages/product-contracts` RPC 契约、IM 服务端或 Web / Desktop / iOS 客户端行为与 UI。
- 不引入新的后台守护线程或变更 DSH 运行时实现。
