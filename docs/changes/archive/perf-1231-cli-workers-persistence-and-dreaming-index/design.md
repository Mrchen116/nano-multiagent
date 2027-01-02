# perf-1231 CLI Worker 历史落盘与 Dreaming 增量索引设计

> 对齐 [spec.md](spec.md)

## 现状分析

- `packages/cli-runtime/src/runtime/cli-workers.ts` 与 `cli-worker-work.ts` 将所有外置 CLI Worker 的事件数组、报告数组、turn 集合及句柄长期保存在 `LocalCliWorkers.workers` 内存 `Map` 中，`closeIdle()` 仅关闭子进程而不释放历史数据；`listWorkChildren()` 返回 `throughSeq: w.events.length` 与 0-based `seq` 偏差 1，导致 `GlobalAgent` 同步短路失效。
- `packages/cli-runtime/src/runtime/cli-main-runtime.ts` 的 `session.work.children` 忽略 `params.afterId`，且 `session.work.children` / `session.work.targets` / `session.work.child` 在冷重启或 `slot.workers` 未重建时无法回放历史 Worker。
- `packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts` 与 `apps/node/src/runtime-product-bridge.ts` 每分钟触发 `tick()` 时，未到期即查询 `lastActivityAt` 并重复调用两次 `latestBusinessEventTime`，而 `packages/cli-runtime/src/ledger/event-ledger.ts` 的 `latestBusinessEventTime` 与 `dreamingBatch` 均从头全表扫描 `events` 并执行 `json_extract` / `JSON.parse`。

## 架构总览

本变更在 `packages/cli-runtime/src/ledger/` 下新增两个独立持久化索引模块，由 `HostEventLedger` 统一初始化与托管，并在运行时与节点桥接层接通分页、缓存驱逐与低开销调度检查：

1. `worker-ledger.ts`（`CliWorkerLedgerStore`）：使用 4 张独立 SQLite 表承载 CLI Worker 全生命周期数据，与 `sessions` / `events` 彻底隔离。
2. `dreaming-index.ts`（`DreamingIncrementalIndex`）：使用 3 张增量表维护 Dreaming 扫描水位、未闭合 `tool/call` 缓存与待消费候选队列，并复用 `dreaming-sources.ts` 的统一投影规则。
3. `event-ledger.ts`：`sessions` 增量加列 `last_business_event_time` 与覆盖索引 `idx_sessions_agent`，`appendEvent()` 同事务维护，`ensureSession()` 使用 `ON CONFLICT DO UPDATE` 避免覆盖。
4. `cli-workers.ts` / `cli-worker-work.ts` / `cli-main-runtime.ts`：实现写透落盘、终态无绑定热驱逐、按需 SQLite 回读与冷重启分页回放，修正 `throughSeq` 为 0-based `head_seq`（空为 `-1`）。
5. `cli-dreaming-runner.ts` / `apps/node/src/runtime-product-bridge.ts`：前置 `dueAt` 检查并通过 `getLiveLastActivityAtForAgent()` 消除双次 SQLite 查询。

## 关键决策

- **决策 D5（独立四表 SQLite 持久化 + 热缓存驱逐）**：采用 `cli_workers`、`cli_worker_events`、`cli_worker_reports`、`cli_worker_turns` 四张独立表存放在 `<agentHome>/cli-ledger.sqlite3`，通过 `(root_session_id, created_at, worker_id)` 复合索引支持键集分页；不写入 `sessions`/`events` 以彻底避免污染 Dreaming 扫描。SQLite 支撑下热句柄不保留完整事件/报告数组，终态且已关闭进程/桥接且无 `thread` 绑定时从 `workers` Map 驱逐；若单测传入最小 mock `ledger`（无 `cliWorkers` 属性），自动回退内存实现以保持零破坏兼容。
- **0-based `throughSeq` 对齐契约**：`cli_workers.head_seq` 初始为 `-1`，每写入一条 0-based 事件递增并同步更新；`listWorkChildren` 直接输出 `headSeq`，与 `workChildPage`、`HostEventLedger.headSeq` 以及 `GlobalAgent` 短路条件完全一致。
- **Dreaming 增量水位与安全剪枝不变量**：增量扫描通过 `events CROSS JOIN sessions` 强制以 `events.rowid > scanned_rowid` 主键索引驱动，避免 SQLite 选错连接顺序退化为全表扫描；候选事件仅在全部 `[id, part]` key 已进入单调只增的 `dreaming_consumed`、或命中不可逆 `dreaming_withdrawn`、或无有效输出时才从 `dreaming_pending_events` 删除；任何因 PA `policy`、可恢复 `inputs.status='withdrawn'`、`excludeTaskContextIds` 或 32KB `full` 截断而暂未消费的候选均保留，并在 `confirmDreamingBatch` 提交后即时清理已覆盖行。手动 `request` 在 pending 未命中时定向查询单 `(session_id, turn)` 准确区分 `already_processed` 与 `invalid_request_ref`。
- **O(1) 业务活动水位与单次查询**：`sessions` 新增 `last_business_event_time` 与 `idx_sessions_agent (agent_id, last_business_event_time)`；`CliMainRuntime` 提供不触库的热内存方法 `getLiveLastActivityAtForAgent`，节点桥接改调该方法，由 `CliDreamingRunner.effectiveLastActivityAt` 仅在到期后查询一次 SQLite。

## 接口与数据流

- **Worker 写路径**：`LocalCliWorkers` 创建/更新/上报/记录 detail -> 写透 `HostEventLedger.cliWorkers`（4 表）-> 终态且 `closeWorkerRuntime` 完成后 `maybeEvictWorker` 移出热 `Map`。
- **Worker 读路径**：`read_worker` / `session.work.children(afterId)` / `session.work.targets(childId)` / `session.work.child(afterSeq)` 优先走 `cliWorkers` SQLite 分页与主键查询；`delegate(action='send')` 命中冷记录时 `hydrateWorkerFromStore` 恢复 `cliSessionId` 续跑；冷重启尚未建立 `slot.workers` 时 `CliMainRuntime` 经 `resolveLedgerForRootSession` 直接从 `cliWorkers` 回放。
- **Dreaming 路径**：`apps/node` 60s 定时器 -> `CliDreamingRunner.tickInternal` 先判 `dueAt` -> 未到期立即返回 -> 到期后单次查询 `latestBusinessEventTime` 判 `quietAt` -> `ledger.dreamingBatch` 先推进 `dreaming_scan_state.scanned_rowid` 再读取 `dreaming_pending_events` -> `confirmDreamingBatch` 原子写入 `dreaming_consumed` 并清理已覆盖 pending 行。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 仅优化 Node/cli-runtime 内部 SQLite 存储与 Dreaming 增量索引，不修改客户端协议或 Web UI |
| Desktop (macOS) | platform-exempt | 仅优化 Node/cli-runtime 内部 SQLite 存储与 Dreaming 增量索引，不修改桌面宿主或界面 |
| Desktop (Windows) | platform-exempt | 仅优化 Node/cli-runtime 内部 SQLite 存储与 Dreaming 增量索引，不修改桌面宿主或界面 |
| iOS | platform-exempt | 仅优化 Node/cli-runtime 内部 SQLite 存储与 Dreaming 增量索引，不修改 iOS 客户端或共享契约 |
| Node (macOS / Windows / Linux) | native-sync | `apps/node/src/runtime-product-bridge.ts` 与 `packages/cli-runtime` 持久化、分页、增量索引与回归测试 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 持久化、分页与增量索引正确性 | 四表隔离、热缓存驱逐、0-based `throughSeq`、冷重启分页、Dreaming 6 大语义边界与 O(1) 活动查询是否成立 | change-code-review，实施后 | 源码逐项核查、TypeScript 构建与 `cli-workers-persistence.test.ts`、`cli-dreaming-incremental-index.test.ts` 及全量回归测试结果 |

## 风险与回退

- **旧库平滑升级**：首次打开旧版 `cli-ledger.sqlite3` 时自动新增 `last_business_event_time` 并执行一次性回填，同时创建 4 张 worker 表与 3 张 Dreaming 索引表；回退旧版本时新增表与新增列均兼容忽略，不破坏既有 `sessions`/`events`/`dreaming_consumed` 数据。
- **Mock Ledger 兼容性**：所有仅提供 `recordWorkerChange` 的轻量单测自动回退内存实现，无需修改现有单测夹具（仅同步修正 `worker-warm-pool.test.ts` 中旧 `throughSeq: 1` 断言为 0-based `throughSeq: 0`）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | CLI Worker 四表落盘、热驱逐与真分页 | 无 | A | `worker-ledger.ts`、`cli-worker-work.ts`、`cli-workers.ts`、`cli-main-runtime.ts`、`cli-workers-persistence.test.ts` | 120 Worker + 450 事件驱逐后热 Map 为空，分页/0-based `throughSeq`/冷重启回放全通过 |
| M2 | Dreaming 增量水位与 O(1) 活动时间 | 无 | A | `dreaming-index.ts`、`dreaming-sources.ts`、`event-ledger.ts`、`cli-dreaming-runner.ts`、`runtime-product-bridge.ts`、`cli-dreaming-incremental-index.test.ts` | 2,400+ 已消费事件空闲扫描 0 行 0 次 `JSON.parse`，6 大边界与 O(1) 活动时间全通过 |
