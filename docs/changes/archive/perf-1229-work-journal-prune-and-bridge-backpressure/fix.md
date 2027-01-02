# perf-1229 Node Work Journal 定期清理与本地桥接背压治理（R2-P09 + R2-P11）

## 原始问题

在稳定性与性能审计第二轮中定位到两项 Node 侧常驻高风险隐患：

1. **R2-P09（Node 每 10 分钟 Work journal 清理阻塞事件循环 + `node_work_event_dedup` 全表扫描）**：
   - `apps/node/src/main.ts` 每 10 分钟调用 `inbox.pruneWorkStorage()`；`packages/personal-assistant/src/node-work-store.ts` 在 `prune()` 中执行 `SELECT seq, json_extract(event,'$.observed_at') AS obs FROM journal WHERE seq<=? ORDER BY seq` 并 `.all(throughSeq)`，将 3 天内全部已 ACK 的 raw journal（单行最高 64 KiB JSON）一次性物化进 JS 数组，再在 JS 循环里遇到首条未过期行即 `break`。稳态无过期行时仍做 O(N) 全表 JSON 解析与内存分配，阻塞主事件循环并长时间占用 SQLite 写锁。
   - 同时 `DELETE FROM node_work_event_dedup WHERE durable=0 AND observed_at<?` 缺少 `(observed_at) WHERE durable=0` 局部索引，每 10 分钟执行一次全表扫描。
2. **R2-P11（本地 IPC 执行详情流慢消费无界 Promise 队列 + 并发 `sendChunked` 分片交错）**：
   - `apps/node/src/local-bridge.ts` 原先使用裸 `writeChain` 串联 `socket.write`，当本地消费端变慢或写回调挂起时，每次推送都会持续挂载 Promise 闭包并持有完整事件帧，导致堆内存无界增长。
   - `sendChunked` 在 `writeChain` 之外 `for..await` 逐片调用 `sendFrame`，多个大帧并发推送时会产生 `trajectory-fragment` 分片交错。

## 根因与约束

### R2-P09 约束与根因

- `journal` 表原先只有 `(seq, event_id, event)` 三列，缺乏独立的标量时间戳列，导致 `prune()` 只能对 `event` 做 `json_extract` 并全量拉回 JS 判断连续前缀。
- 必须严格守住既有语义边界：
  - `journal.seq` 仅允许删除严格连续的过期前缀，绝不留空洞（`work-sync.ts` 会检测 gap）；
  - 乱序 `observed_at`、`work_redacted`（`purgeAgent` 覆写事件不含 `observed_at`）、空字符串 `observed_at` 与 `rolloverJournal` 重播的 `session_registered` 均为合法 barrier；
  - 损坏 JSON 不得导致迁移或清理抛 SQLite 异常；
  - `journal_seq` 与 `journal_floor` 的单调推进规则必须保持不变。

### R2-P11 根因与决策 D4

- 既定决策 **D4**（零契约变更、无破坏性改动）：
  1. 在 `apps/node/src/local-bridge.ts` 用显式有界 FIFO 写队列替换裸 `writeChain`，并将 `encodeTrajectoryValue(frame)` 的全部分片作为一个原子条目连续入队，彻底消除并发分片交错；同时允许空闲连接上单次大响应（如 >16 MiB 轨迹页）正常流式写出。
  2. 为每条连接维护精确的 `pendingFrames` 与 `pendingBytes`（计入队列字节、当前活跃帧剩余字节与 `Math.max(inFlightChunkBytes, socket.writableLength)`），提供可注入的软/硬水位（默认硬上限 `512` 帧 / `4 MiB`，软水位默认各为硬上限的一半）。
  3. 在 `apps/node/src/local-bridge-streams.ts` 的 `workEvent` 回调中，处于软背压水位时直接跳过可替换瞬态帧（`stream` / `progress`）；触达硬上限（或 `journal` / `health` 等持久帧积压超限）时，立即清空写队列、同步退订 `activeWorkObservers` 与 `activeObservers` 并调用 `socket.destroy()` 释放堆内存。Desktop `work.rs` 随之退出循环并关闭 WS，前端 `sidebar-agent-work-stream.ts` 既有 `onClose -> fallbackToIm()` 自动拉取 IM 权威快照无损恢复。
  4. 慢消费连接的处理完全与 Agent 主执行流及 `LocalWorkHub` 上的其他健康观察者隔离。

## 多端说明

Platform-Parity-Exempt: 本次修复仅作用于 Node 与 `@nano/personal-assistant` 内部 SQLite 存储清理与本地 IPC 写队列背压控制，不涉及任何 Web / Desktop / iOS 前端代码、IM 服务端逻辑或共享协议变更；Desktop（macOS / Windows）与 Web 端既有断连回退链路（`work.rs` 关闭 WS -> `sidebar-agent-work-stream.ts` `onClose -> fallbackToIm()`）已原生支持本地流断开后的权威快照恢复，无需客户端改动。

## 修复

### 子任务 A（R2-P09）

- **`packages/personal-assistant/src/inbox.ts`**：
  - 为 `journal` 表新增标量列 `observed_at TEXT`；启动时通过 `PRAGMA table_info(journal)` 检测旧库，自动执行 `ALTER TABLE journal ADD COLUMN observed_at TEXT` 并以 `CASE WHEN json_valid(event) AND json_type(event, '$.observed_at') = 'text' THEN json_extract(event, '$.observed_at') ELSE NULL END` 安全一次性回填。
  - 将 `append`、`rolloverJournalLocked` 的 `INSERT INTO journal` 改为显式列名 `INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)` 并写入 `observed_at ?? null`；在 `purgeAgent` 覆写 `work_redacted` 时同步置 `observed_at = NULL`。
  - 同步将 `packages/personal-assistant/tests/work-sync.test.ts` 与 `apps/im-server/tests/e2e/work-registration-recovery.test.ts` 中的原始位置式 `INSERT INTO journal VALUES(...)` 更新为显式列名 `INSERT INTO journal(seq,event_id,event) VALUES(...)`。
- **`packages/personal-assistant/src/node-work-store.ts` & `apps/node/src/main.ts`**：
  - 在 `NodeWorkStore` 建表时新增部分索引 `CREATE INDEX IF NOT EXISTS node_work_event_dedup_ephemeral ON node_work_event_dedup(observed_at) WHERE durable=0`。
  - 将 `NodeWorkStore.prune()` 的 raw journal 清理重构为 SQL O(1) 稳态快速路径 + 标量 barrier 定位：先以 `LIMIT 1` 检查最旧已 ACK 行，若为空、无 `observed_at` 或未过期则立即返回（仅读 1 行、0 数组分配、0 JSON 解析）；仅当存在可删前缀时再通过 `observed_at IS NULL OR observed_at='' OR observed_at>?` 定位首个 barrier，并支持可选 `maxJournalDeleteRows` 单次删除上限。
  - 在 `apps/node/src/main.ts` 每 10 分钟定时清理处传入 `{ maxJournalDeleteRows: 5_000 }`，避免多日离线恢复后单次删除数万行卡顿事件循环；默认直接调用 `pruneWorkStorage()` 仍保持一次删清语义。

### 子任务 B（R2-P11）

- **`apps/node/src/local-bridge-writer.ts` & `apps/node/src/local-bridge.ts`**：
  - 将有界 FIFO 写队列与分片写出器拆分为独立模块 `apps/node/src/local-bridge-writer.ts`（导出 `createBridgeFrameWriter`、`DEFAULT_BRIDGE_MAX_PENDING_FRAMES`（`512`）、`DEFAULT_BRIDGE_MAX_PENDING_BYTES`（`4 MiB`）、`BridgeFrameWriter` 与 `LocalBridgeBackpressureOptions`），并由 `apps/node/src/local-bridge.ts` re-export 保持对外兼容（同时使 `local-bridge.ts` 保持在 621 行，满足 800 行源码上限）。
  - `LocalNodeBridgeOptions` 支持注入 `backpressure` 配置，并提供 `attachSocket(socket: Duplex)` 便于服务端接管与单测直接注入可控 `Duplex`。
  - 使用显式有界 FIFO 队列与防重入迭代 `drain()` 循环替换 `writeChain`，将 `sendChunked` 产生的全部分片作为单个原子队列条目连续写出，彻底消除分片交错。
  - 触达硬水位时同步清空队列、触发幂等 `cleanup()` 退订全部 `activeWorkObservers` / `activeObservers` 并销毁 `socket`。
- **`apps/node/src/local-bridge-streams.ts`**：
  - 在 `LocalBridgeStreamContext` 增加 `isBackpressured: () => boolean`，并在 `handleWorkPrepare` 的 `workEvent` 订阅回调中于软背压水位跳过瞬态 `stream` / `progress` 帧。

## 验证

- 构建与类型检查：
  - `pnpm --filter @nano/personal-assistant --filter @nano/node build` 通过；
  - `pnpm --filter @nano/personal-assistant --filter @nano/node typecheck` 通过；
  - `pnpm --filter @nano/im-server build` 通过。
- 新增回归测试（均严格控制在 400 行以内）：
  - `packages/personal-assistant/tests/node-work-store-prune.test.ts`（326 行，4/4 通过）：覆盖 2,500+ 条未过期记录 O(1) 稳态空清理、`EXPLAIN QUERY PLAN` 验证 `node_work_event_dedup_ephemeral` 部分索引命中、乱序时间 / `work_redacted` / 空字符串 barrier、旧库自动迁移与损坏 JSON 防护、`maxJournalDeleteRows` 批量上限、rollover `observed_at` 保留与 30 天 ephemeral dedup 清理。
  - `apps/node/tests/local-bridge-backpressure.test.ts`（300 行，4/4 通过）：覆盖慢消费 Duplex 写回调阻塞下 120×32 KiB 持久 `work_event` 触发硬上限同步退订并销毁连接、软水位跳过瞬态 `stream`/`progress` 同时保留持久 `journal`/`health`、同 `LocalWorkHub` 健康观察者完全隔离不受影响、以及并发大帧 `sendChunked` 零分片交错。
- 相关回归全套通过（11 个测试文件，60/60 通过）：
  - `packages/personal-assistant/tests/node-work-store-prune.test.ts`
  - `packages/personal-assistant/tests/node-work-store.test.ts`
  - `packages/personal-assistant/tests/work-sync.test.ts`
  - `packages/personal-assistant/tests/work-sync-classification.test.ts`
  - `packages/personal-assistant/tests/work-retry-summary.test.ts`
  - `packages/personal-assistant/tests/knowledge.test.ts`
  - `apps/node/tests/local-bridge-backpressure.test.ts`
  - `apps/node/tests/local-work-direct.test.ts`
  - `apps/node/tests/desktop-local-bridge.test.ts`（含 18 MiB 大轨迹流式回归验证）
  - `apps/node/tests/work-progress.test.ts`
  - `apps/im-server/tests/e2e/work-registration-recovery.test.ts`
