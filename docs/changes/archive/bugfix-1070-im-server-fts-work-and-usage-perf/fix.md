# bugfix-1070-im-server-fts-work-and-usage-perf: IM Server 流式 FTS、Work 性能与 Usage 一致性修复

Platform-Parity-Exempt: Pure IM Server internal SQLite performance, ring-buffer throttling, query batching, and Usage worker/team-consent consistency fixes under `apps/im-server/src/`; zero wire schema, HTTP route, or client UI changes across Web, Desktop, iOS, or Node.

## 问题与根因

1. **[P1, A4] 流式增量 `appendDelta()` 每包全量重建 FTS**：`MessageRecords.appendDelta()` 在每个流式 delta 同步调用 `syncMessageFts(this.db, messageId)`，反复删除并重新分词（含中文 2-gram）整条累积文本，造成 $O(L^2)$ 同步事件循环阻塞。
2. **[P2, B2] `Work.append()` 每次同步裁剪 ring buffer 且 `WorkRecords.revision()` 全表 MAX 扫描**：`Work.append()` 对每批写入的每个 root 同步执行 `pruneAgentRingBuffer()`；同时 `WorkRecords.revision()` 每次读取都执行 `SELECT COALESCE(MAX(COALESCE(canonical_seq, revision)), 0) FROM agent_work_events WHERE root_agent_id = ?`。
3. **[P2, B3] Work items 与 PA `Work.query()` 存在 N+1 SQL 查询**：`workExecutionLinks()` 对每个 tool item 至少执行 2 次 SQL（即便普通工具无子会话）；`WorkRecords.items()` / `enrichNodeItem()` 逐条查 `exactChild` 与 `childWorker`；`Work.query()` 的 `projectItem()` 逐条调用 `s.message(id)`、`conversations().find(...)`、`SELECT * FROM conversations`、`conversationAccess()` 与全量 `sourceFacts()`。
4. **[P2, B4] `usage.ts` 源码态误回退旧 `../lib/usage-worker.js` 且 `usage-team.ts` 无文件源状态不一致**：从 `src/usage.ts` 运行时因同目录不存在 `usage-worker.js` 而静默加载可能过期的 `../lib/usage-worker.js`；`TeamUsage.consent()` 在 `source` 为 `undefined` 或 `:memory:` 时写入合成 baseline 使 `state()` 返回 `team_enabled: true`，而 `sample()` 恒返回 `undefined`。

## 修复方案

1. **A4 — 流式 FTS 仅在终态同步**：
   - 移除 `MessageRecords.appendDelta()` 内的 `syncMessageFts()` 调用。
   - 核查并补齐所有终态/编辑路径的 FTS 同步：`insert()`、`complete()`、`discard()`（删除触发器 `trg_messages_fts_delete`）、watchdog 超时失败、外部终态对账，以及新增补齐 `AgentLifecycles.interruptMessages()`、`cleanupRevokedConversationsInTx()` 与 `gateway.ts` 失败提示文案更新路径的 `syncMessageFts()`。
2. **B2 — 按 root 节流 ring-buffer 裁剪 + `revision()` 走 `agent_work_revisions` 水位**：
   - `WorkRecords.append()` 返回各 root 本批新增事件数 `appliedCountsByRoot` 与是否包含终态事件 `terminalRoots`，并在同一事务内原子更新 `agent_work_revisions`。
   - `Work.append()` 按 root 维护节流状态（记入 `edgeRingBuffer` 标记以覆盖跨批次 HTTP skeleton 后的 `turn_end`），仅在终态事件、累计 64 条事件或距上次裁剪满 30 秒时触发 `pruneAgentRingBuffer()`；显式调用 `work.pruneAgentRingBuffer()` 立即执行并重置节流状态。
   - `WorkRecords.revision()` 优先按主键读取 `agent_work_revisions.max_revision`（$O(1)$ 单次查询）；仅当旧库尚未建立水位行时回退扫描 `agent_work_events` 并在 `n > 0` 时一次性回填水位。
   - `pruneAgentRingBuffer()` 合并 `active_at` 到 `turns` 查询，消除逐会话查询。
3. **B3 — 批量预加载 Work 执行链接与 `Work.query()` 消息/会话投影**：
   - 在 `work-execution-links.ts` 新增 `preloadWorkExecutionLinks()` 与 `WorkExecutionLinkCache`，以 `json_each` 批量预取整页工具项的 `session_linked` 事件、子会话、`operationEvidence`、目标会话与首/指定 turn，消除 `WorkRecords.items()` 和 `enrichNodeItems()` 的逐项 N+1 查询，保持与单条 `work.item()` 输出完全一致。
   - 在 `pa-principal.ts` 新增 `agentMessageSourcesBatch()`，在 `personal-agent.ts` 新增 `createQuerySourceFactsResolver()`，并在 `Work.query()` 批量调用 `messagesByIds()`、批量加载会话行、按请求缓存标题与 `owner_can_read` 及批量写入 `pa_source_reads`。
4. **B4 — 消除 `../lib/usage-worker.js` 静默回退并统一 `TeamUsage` 无源语义**：
   - 在 `usage.ts` 新增 `resolveUsageWorkerSpec()`：编译产物目录存在 `./usage-worker.js` 时直接加载；源码目录存在 `./usage-worker.ts` 时通过相对模块路径解析的 `tsx` loader 加载 `./usage-worker.ts`；缺失时 fail-closed 抛出 `usage_worker_not_found`，不再回退 `../lib/usage-worker.js`。
   - 在 `usage-team.ts` 统一 `hasSource`（`Boolean(this.source && this.source !== ':memory:')`）：无文件源时 `consent()` 不写入合成 baseline（个人同意仍可正常成功），`state()` 返回 `team_enabled: false`，与 `sample()` 返回 `undefined` 严格一致。

## 验证计划

- 构建：`pnpm --filter @nano/im-server... build` 与 `pnpm --filter @nano/im-server typecheck`。
- 单元测试与回归测试：`apps/im-server/tests/im-fts-work-and-usage-perf.test.ts`、`lexical-message-search.test.ts`、`im-sqlite-fts-and-pa-guard-perf.test.ts`、`work-ring-buffer.test.ts`、`work-sync.test.ts`、`work-edge-relay.test.ts`、`e2e/work-item-preview.test.ts`、`e2e/work-summaries.test.ts`、`usage-telemetry.test.ts`、`usage-http.test.ts`、`windows-sqlite-and-loopback.test.ts` 等。
- 独立代码审查（`change-code-review`）与 5 项仓库门禁脚本全部通过。
