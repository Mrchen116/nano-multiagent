# bugfix-1080 修复 IM 孤儿 `unknown` 回合永久不收口导致 `running_count` 恒为 `null` 与 ring-buffer 泄漏

## Relations

- Related: perf-754-bounded-work-transfer, feat-1006-agent-wait-projection

## 原始报告与确认决策

- 用户要求（问题 #4）：修复 IM 服务端孤儿 `unknown` 回合永久不收口、导致一次性子 Agent 让 `running_count` 永久为 `null` 及 ring-buffer 存储泄漏的问题。
- 已与用户对齐的修复方案（最小改动、复用既有 `interrupted` 终态）：
  1. **基于 `node_epoch` + 同步追平自动收口**：记录每个回合启动或落库时所属节点的 `node_epoch`（兼容库里已有的存量旧 `unknown` 行）；当对应节点以更新的 `node_epoch` 重连上线且 Work 同步追平达到 `current` 状态后，该节点早于当前 `node_epoch` 的残留 `'unknown'` 回合自动收口为 `'interrupted'`；严禁在 `catching_up` / `main_only` 或同代次进程仍可能补报结束事件时误杀。
  2. **长时间无进展超时兜底（TTL，24 小时）**：针对节点长期未上线、未重启却异常丢了结束事件、或缺少 `node_epoch` 的历史存量 `'unknown'` 回合，若超过 24 小时无任何新进展，自动收口为 `'interrupted'`。
  3. **复用既有 `'interrupted'` 终态**：不新增状态枚举，确保 `agent_work_sessions` 的 `latest_turn_status`、`agent_work_active_turns`、`/activity`、`/work` 查询和 ring-buffer 淘汰保持一致。

## 现象 / 复现

1. IM 服务端重启时，`WorkRecords` 构造函数将 `agent_work_turns` 中所有 `running` / `waiting_permission` 回合降级为 `'unknown'`。
2. `'unknown'` 一直被视为活跃回合保留在 `agent_work_active_turns` 和 `pruneAgentRingBuffer()` 的 `keepKeys` 中，无任何收口或超时淘汰路径。
3. 一旦一次性子 Agent 回合变成 `'unknown'`（后续不会再有同 `child_agent_id` 的新回合覆盖），`WorkSummaries.activity()` 中 `unresolved > 0` 会永久让 `countsCurrent = false`，使 `/activity` 永久返回 `running_count: null, waiting_permission_count: null`，且该回合及其关联事件永久无法被 ring-buffer 淘汰。

## 根因

- `apps/im-server/src/work-records.ts:134-137`：IM 重启时把 `running`/`waiting_permission` 回合降级标为 `'unknown'`，但未在后续同步追平或超时后收口。
- `apps/im-server/src/work-records.ts:42, 1381, 1478-1547` 与 `apps/im-server/src/schema.sql:854, 893, 903, 914`：`'unknown'` 一直留在 `agent_work_active_turns`、`activeTurnStatuses` 与 ring-buffer 保护集合中，既无代次收口也无 TTL 兜底。
- `apps/im-server/src/work-records.ts` 未在 `agent_work_turns.payload` 记录所属节点的 `node_epoch` 与最近进展时间 `last_progress_at`。
- `apps/im-server/src/work-summaries.ts:136, 149, 165-166`：`child_rank=1 AND status='unknown'` 计入 `unresolved`，一次性子 Agent 的孤儿 `'unknown'` 回合使 `countsCurrent` 永久为 `false`。
- `apps/im-server/src/work.ts:83-96`：`reportProgress()` 仅处理 `this.waiting.get(connection)` 且无收口逻辑，即使节点以新 `node_epoch` 追平至 `current` 也不会收口旧代次 `'unknown'` 回合。

## 多端说明

Platform-Parity-Exempt: 本次修复仅收敛 IM 服务端内部孤儿 `'unknown'` 回合收口逻辑并复用既有 `'interrupted'` 终态与既有 `node_binding_state.node_epoch` / WorkSync 协议字段；不新增或修改 `packages/product-contracts`、节点协议线缆格式或客户端 API 枚举，Web、Desktop（共享前端）、iOS 与 Node 端均无需同步改动即可消费恢复后的 `'interrupted'` 状态与数值 `running_count` / `waiting_permission_count`。

## 修复

1. **`apps/im-server/src/work-record-types.ts`**：
   - 在 `WorkTurnData` 新增两个内部可选字段 `node_epoch?: number` 与 `last_progress_at?: string`（仅落库于 `agent_work_turns.payload`，`turnView()` 返回前剥离，不改变外部 API 响应契约）。
2. **`apps/im-server/src/work-records.ts`**：
   - 新增常量 `ORPHAN_UNKNOWN_TURN_TTL_MS = 24 * 60 * 60 * 1000`。
   - `append()` 一次性查询当前节点 `node_binding_state.node_epoch` 并传给 `project()`；`project()` 仅在新建回合或收到 `turn_started` / `turn_start` 时写入 `turn.node_epoch`，非启动类积压事件（如 `tool_end`）不覆盖既有 `node_epoch`，避免新代次补传旧代次尾部事件时丢失代次证据；同时按 `max(last_progress_at, observedAt)` 维护 `turn.last_progress_at`。
   - `turnView()` 剥离内部字段 `node_epoch` 与 `last_progress_at`。
   - 新增 `unknownTurnRootsForNode(node)`、`selectUnknownTurnCandidates(root?)`、`classifyUnknownTurnCandidate(...)`、`closeOrphanUnknownTurns(options)` 与事务内助手 `closeOrphanUnknownTurnsInTx(options)`：
     - 仅扫描 `agent_work_active_turns` 中 `status='unknown'` 的候选行；无 `unknown` 行或只读预筛无可执行动作（`close` / `anchor`）时直接短路返回，不开启写事务锁。
     - 不在 SQL 中对未过滤候选集施加 `LIMIT`，仅在 JS 侧对实际收口计数（`closedTurns`）应用 `options.limit` 上限（锚定无有效时间戳的裸行不消耗收口额度），避免 50+ 未过期 `unknown` 行队头阻塞后续已超时的孤儿回合。
     - 满足以下任一条件时将回合收口为既有终态 `'interrupted'`（补齐 `finished_at`）：
       - **代次 + 追平**：调用方已确认该节点在线、有效且 Work 同步达到 `current`，会话 `node_id === node`，回合存在安全整数 `node_epoch` 且 `turn.node_epoch < currentEpoch`。
       - **TTL 兜底**：`COALESCE(last_progress_at, started_at, MAX(agent_work_events.observed_at))` 距 `nowMs` 已达 `>= 24h`。缺少任何有效时间戳（含 `null` 或不可解析字符串）的裸存量行首次写入 `last_progress_at = closedAt` 作为锚点，满一个 TTL 后再兜底收口，不瞬时误杀。
     - 收口时同步更新 `agent_work_sessions.payload`（仅当 `latest_turn_id` 或缺失时的 `latest_turn_seq` 命中该回合才更新 `latest_turn_status='interrupted'` 与 `latest_active_at`，绝不覆盖更新轮次的状态），并调用 `updateWorkLifetimeUsage()` 与既有终态路径保持一致（迟到真实 `turn_end` 到达时因 `wasEnded=true` 不重复计数 `ended_turns`）；既有 SQLite 触发器自动将该回合移出 `agent_work_active_turns`。
   - `pruneAgentRingBuffer()` 在事务内先调用 `closeOrphanUnknownTurnsInTx({ root, nowMs })`（不传 `currentEpoch`，避免 `catching_up` 期间按代次误杀），使超时孤儿立即释放出 `keepKeys` 与活跃保护集合。
   - `slimLegacyBatch()` 顶部按批量上限调用 `closeOrphanUnknownTurns({ limit: Math.max(1, maxAgents * 5) })`，作为启动后存量库清理入口（持续的 24h TTL 兜底由 `reportProgress()` / `activity()` / `view()` / `pruneAgentRingBuffer()` 承担）。
3. **`apps/im-server/src/work.ts`**：
   - `reportProgress()` 在更新 `progress` 后，除既有 `this.waiting` 通知外，遍历 `this.records.unknownTurnRootsForNode(connection.node_id)`；仅在对应 `root` 的 `syncState === 'current'`（严禁 `catching_up` / `main_only` / `unknown`）时传入 `currentEpoch: connection.node_epoch` 收口旧代次孤儿；若实际收口且节点启用 `workEdgeRelay` / `edgeRingBuffer`，立即触发 `pruneAgentRingBuffer()` 回收存储，并通过 `notifyUpdated(root, node_id, true)` 通知前端刷新。
   - `view()` 与 `activity()` 在读取前调用 `closeOrphanUnknownTurns()`（仅在节点在线、有效且 `state === 'current'` 时传 `currentEpoch`），实际收口时同样调用 `notifyUpdated(root, node, true)`（`view()` 复用预计算的 `recordSyncState` 避免重复查询），确保长时间无新事件但已超 24h 或已完成新代次追平的孤儿回合在查询面立即一致收敛。
4. **`apps/im-server/tests/work-orphan-unknown-turns.test.ts`**：
   - 新增 4 组测试，覆盖主回合与一次性子 Agent 在 IM 重启后经新 `node_epoch` 追平自动收口、`/activity` 恢复数值计数、`/work` 不泄露内部字段、ring-buffer 解除保护后正常淘汰、`catching_up` / `main_only` 不误杀与迟到真实 `turn_end` 胜出、同代次与缺 `node_epoch` 存量行仅按 24h TTL 兜底、裸存量无时间戳与非法时间戳（`'not-a-date'`）锚定后到期收口、迟到 `turn_end` 到达不双计 `ended_turns`、跨节点隔离、不覆盖同会话更新轮次状态、`work.activity()` / `work.view()` 直接触发收口与推送 `agent.work.updated`（`readiness_changed: true`）以及 `slimLegacyBatch` 在 60 条未过期 `unknown` 行后仍能收口超时孤儿并随后正常淘汰。

## 本次审查安排

- 独立 `change-code-review`（只读 `research` subagent）：审查 `origin/develop...HEAD` 完整 diff、`node_epoch` 记录与不覆盖原则、`catching_up` / `main_only` / 同代次不误杀、`last_progress_at` 与存量无时间戳兼容、`agent_work_turns` / `agent_work_active_turns` / `agent_work_sessions` / `agent_work_lifetime_usage` 一致性、ring-buffer 释放以及新增回归测试覆盖。

## 验证

- 构建与类型检查（在 `.worktrees/bugfix-1080-close-orphan-unknown-work-turns`）：
  - `tsc -p packages/product-contracts/tsconfig.json`、`tsc -p packages/channels/tsconfig.json`、`tsc -p apps/im-server/tsconfig.json` + 拷贝 `schema.sql`、`tsc -p apps/im-server/tsconfig.contracts.json` 全部通过。
- IM 服务端测试（`vitest run`）：14 个测试文件 56/56 全部通过（18.75s）：
  - `apps/im-server/tests/work-orphan-unknown-turns.test.ts`（4/4）
  - `apps/im-server/tests/work-ring-buffer.test.ts`（4/4，含 4,000-agent 容量基准：`logical=57.5KB/agent`、`marginal_sqlite=115.9KB/agent`）
  - `apps/im-server/tests/work-progress.test.ts`、`work-sync.test.ts`（24/24）、`work-stop.test.ts`、`work-edge-relay.test.ts`（5/5）
  - `apps/im-server/tests/e2e/work-summaries.test.ts`（3/3）、`work-http-contract.test.ts`、`work-registration-recovery.test.ts`、`work-bounded-reads.test.ts`、`work-production-chain.test.ts`（2/2）
  - `apps/im-server/tests/agent-status-unification.test.ts`、`contract-inventory-routes.test.ts`、`contract-inventory-typescript.test.ts`（4/4）
  - 审查修复后复验：
    - `tsc -p apps/im-server/tsconfig.json` + 拷贝 `schema.sql`、`tsc -p apps/im-server/tsconfig.contracts.json` 通过。
    - `work-orphan-unknown-turns.test.ts`（4/4，含 60 条未过期行后的 `slimLegacyBatch` 回归、`work.activity()` / `work.view()` 推送与非法时间戳锚定）、`work-ring-buffer.test.ts`（4/4）、`work-progress.test.ts`（1/1）、`work-stop.test.ts`（2/2）、`agent-status-unification.test.ts`（2/2）全部通过。
    - E2E / 同步回归（沙盒外）：`work-orphan-unknown-turns.test.ts`、`work-sync.test.ts`（24/24）、`work-edge-relay.test.ts`（5/5）、`e2e/work-summaries.test.ts`（3/3）、`e2e/work-http-contract.test.ts`（1/1）、`e2e/work-registration-recovery.test.ts`（1/1）、`e2e/work-bounded-reads.test.ts`（1/1）、`e2e/work-production-chain.test.ts`（2/2）共 8 个文件 41/41 全部通过（10.85s）。
- 契约测试：`.venv/bin/python -m pytest tests/contract/test_runtime_dependency_contract.py -q`（16/16 通过，0.60s）。
- 说明：沙盒内 localhost 端口监听受限（`connect EPERM 127.0.0.1`），上述需本地端口的 Vitest E2E 用例已在沙盒外完整复跑通过。
