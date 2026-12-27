# perf-1033: IM Server SQLite 索引、FTS rowid 绑定、PA 授权指纹缓存与服务端缩略图落盘缓存 — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

- `apps/im-server/src/schema.sql`：定义 IM 业务表、索引、`messages_fts` 虚拟表及 `trg_messages_fts_delete` 触发器；由 `db.ts` 在每次 `openDatabase()` 时幂等执行。
- `apps/im-server/src/lexical-search.ts`：持有 `MESSAGE_FTS_TOKENIZER_VERSION`、`syncMessageFts`、`syncMessagesFts` 与 `ensureMessageFtsIndex`，维护 `messages` + `message_interactive` 到 `messages_fts` 的分词同步。
- `apps/im-server/src/message-records.ts`：持久化与投影聊天消息，已在 `loadHistory()` 中使用 `json_each` 批量预取 `HistoryFacts`，但未暴露跨会话按 ID 列表批量水合入口。
- `apps/im-server/src/messaging.ts`：持有 `GET /im/v1/messages/search` 路由、`mentionedUsers` 解析及 `deleteDirectConversation` 私聊硬删除。
- `apps/im-server/src/personal-agent.ts`：持有 `PersonalAgents.sourceFacts`、`directOwnerMessage`、`messageEvidence` 与 `authorizationGuard`，在每次 PA 外发 `prepare` / `review` / `commit` 时计算主人直接授权消息的 SHA-256 指纹。
- `apps/im-server/src/node-updates.ts`：管理受管节点升级门控、等待提示广播（`publish`）与门控解除后的待发中继重放（`replay`）。
- `apps/im-server/src/media.ts`：处理聊天图片与通用附件上传、容量统计、实时会话鉴权下载及 `?view=thumbnail` 480px WebP 缩略图生成。

### 既有约束

- **文件范围与跨包边界**：仅修改上述 `apps/im-server/src/` 7 个文件与 `apps/im-server/tests/` 测试文件，不修改 `server.ts`、`gateway.ts`、`node-rpc.ts`、`task-graphs.ts` 或 `packages/product-contracts/`，严格遵守 `AGENTS.md` 跨包依赖契约。
- **受保护媒体安全头不可放宽**：`docs/specs/im/conversations-messages.md` 与 `apps/im-server/tests/media.test.ts` 要求受保护附件与预览响应头必须保持 `Cache-Control: private, no-store` 与 `X-Content-Type-Options: nosniff`，每次请求均须经过 `ctx.messaging.access` 实时校验会话读取资格。
- **实时授权零陈旧不变量**：`PersonalAgents.authorizationGuard(b)` 计算出的 SHA-256 必须与逐条全量计算逐字节相等；任何可能影响主人直接授权证据的写入（含测试中直接通过 `db.prepare(...).run()` 执行的原地 SQL 修改，以及事务 `ROLLBACK`）均不得命中陈旧缓存。
- **存量 SQLite 平滑升级**：`db.ts:openDatabase()` 先执行 `schema.sql`，再在末尾调用 `ensureMessageFtsIndex(db)`；`schema.sql` 中触发器变更需先 `DROP TRIGGER IF EXISTS` 再重建，以确保存量数据库打开时更新触发器定义。

### 可复用能力

- **用**：`MessageRecords.loadHistory()`（`message-records.ts:308-325`）的 `FROM json_each(?) page CROSS JOIN messages m ON m.id=page.value` + `HistoryFacts` 批量存在性子查询模式——抽取为跨会话通用的 `MessageRecords.messagesByIds(ids)`，同时供 `messaging.ts` 搜索水合与 `personal-agent.ts` 授权证据水合复用。
- **用**：`RelayDelivery.drain(nodeId)`（`relay-delivery.ts:21-71`）——已内置 `relay_tasks_pending_node` 索引分页、单节点 32 并发窗口与资格复核，`NodeUpdates.replay(nodeId)` 直接调用即可避免全量 `SELECT * FROM relay_tasks`。
- **改**：`ensureMessageFtsIndex()` 的 `MESSAGE_FTS_TOKENIZER_VERSION` 版本检查机制——将版本号从 `'v2'` 升至 `'v3'`，复用既有版本不匹配自动重建分支一次性完成存量库 `rowid` 绑定迁移。
- **不用**：不引入持久化外部缓存服务或 HTTP ETag/浏览器长缓存（避免破坏 `private, no-store` 会话撤权即时失效保证）。

### 相关历史

- 近期 FTS 双语检索与批注索引升级曾将 `MESSAGE_FTS_TOKENIZER_VERSION` 从 `'v1'` 升至 `'v2'`（见 `apps/im-server/tests/ux-probe.test.ts:161-164` 与 `lexical-message-search.test.ts:206-215`），验证了通过 bump `MESSAGE_FTS_TOKENIZER_VERSION` 触发存量库重建的既定模式。

## 架构总览

本次优化全部收敛在 `apps/im-server` 数据访问与本地文件缓存层，对外 HTTP/WebSocket 协议零变化：

- **SQLite 索引与 FTS `rowid` 层（`schema.sql` + `lexical-search.ts`）**：补齐 `messages_by_sender`、`task_graphs_conversation`、`relay_tasks_active_node` 三条 B-tree 索引；将 `messages_fts.rowid` 显式绑定到 `messages.rowid`，使 FTS 单行删除与启动缺行检查全部从 `O(N)`/`O(N^2)` 虚拟表全扫变为 `O(log N)`/`O(N)` docid 点查。
- **查询批处理与 PA 授权指纹记忆化层（`message-records.ts` + `messaging.ts` + `personal-agent.ts` + `node-updates.ts`）**：以 `messagesByIds` 消除搜索结果 N+1 水合；在 `PersonalAgents` 中消除重复 `sourceFacts`、按会话缓存参与度与权限事实，并通过连接级 `TEMP` 触发器维护的内存修订号实现 `authorizationGuard` 精确记忆化。
- **媒体缩略图磁盘缓存层（`media.ts` + `messaging.ts`）**：设置 `sharp.cache({ files: 0 })`，将首次编码的 480px WebP 原子重命名落盘为 `${storage_name}.thumb480.webp`，后续请求鉴权后流式读取，并在所有底层媒体清理路径同步回收。

## 关键决策

1. **显式将 `messages_fts.rowid` 绑定为 `messages.rowid`，同时保留 `message_id UNINDEXED` 列并将 `MESSAGE_FTS_TOKENIZER_VERSION` 升至 `'v3'`。**
   - 理由：FTS5 内置按 `rowid`（docid）的主键 B-tree，`DELETE FROM messages_fts WHERE rowid = ?` 与 `NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.rowid = m.rowid)` 均走 `O(log N)` 点查；同时保留 `message_id UNINDEXED` 列使 `message-search.ts` 的 `JOIN messages m ON m.id = messages_fts.message_id` 及既有测试无需改动；升级版本号 `'v3'` 让所有既有 `'v2'` 库在启动时自动在单事务内重建对齐 `rowid`。
   - 拒绝备选：改用 FTS5 `content='messages'` 外部内容表。外部内容表无法直接存储分词后的双语 2-gram `content_tokens` 与跨表 `message_interactive.search_text` 投影。
   - 风险：旧库若保留旧版 `trg_messages_fts_delete`（按 `message_id` 删除），删除消息仍会慢扫；因此在 `schema.sql` 中显式 `DROP TRIGGER IF EXISTS trg_messages_fts_delete` 后重建按 `OLD.rowid` 删除的触发器。

2. **使用 SQLite 连接级 `TEMP` 触发器 + `db.function` 维护内存递增 `authInputRevision`，结合会话级预筛与批量水合优化 `PersonalAgents.authorizationGuard(b)`。**
   - 理由：单靠在 TypeScript 业务方法内手动失效缓存，无法覆盖测试或迁移直接通过 `db.prepare(...).run()` 修改 SQLite 表的场景；而使用 `TEMP` 触发器监听授权相关表的增删改并回调内存计数器，既实现零磁盘写入、不污染持久 `sqlite_master`，又能 100% 捕获直接 SQL 写入。同时仅在 `!this.db.isTransaction` 时写入记忆化表，彻底规避未提交事务 `ROLLBACK` 留下脏缓存的风险；冷算路径通过会话级参与/权限预筛、消除重复 `sourceFacts` 及 `messagesByIds` 批量水合将冷算 SQL 数降低两个数量级以上。
   - 拒绝备选：使用 SQLite `total_changes()` 作为缓存键。`pa.action.prepare` 与 `pa.action.review` 自身会写入 `pa_operations`，且后台流式输出会高频写入 `agent_work_*` / `conversation_events` / Agent `messages`，会导致 `commit` 阶段缓存频繁误失效。
   - 风险：若遗漏某张影响 `authorizationGuard` 的表会导致陈旧命中；因此触发器完整覆盖 `messages`（用户消息插入/更新及任意消息删除）、`pa_delegated_messages`、`message_interactive`、`provider_message_facts`、`conversations`（非预览元数据列）、`conversation_participants`（成员关系列）、`conversation_participation_history`、`conversation_historical_readers`、`thread_follows`（关注状态列）、`pa_policies`、`pa_contact_blocks`、`personal_agent_bindings`、`pa_binding_scopes`、`agent_profiles`、`agent_channels`、`users`（身份与状态列）、`company_initialization`、`team_settings` 与 `agent_deletions`，并用回归测试逐类验证失效。

3. **在 `media.ts` 启用 `sharp.cache({ files: 0 })` 并以原子临时文件重命名持久化 `${storage_name}.thumb480.webp`，严格保持 `Cache-Control: private, no-store`。**
   - 理由：`sharp.cache({ files: 0 })` 关闭 libvips 路径文件描述符缓存，避免 Windows 下图片文件被长期占用（`EBUSY`/`EPERM`）；`.thumb480.webp` 以 `.${storage_name}.thumb480.webp.<uuid>.tmp` 写入后原子 `rename`，并用内存 `inflightThumbnails` Map 合并同一资源的并发冷请求；每次请求仍先校验会话读权限与原图文件存在性，不向 `attachment_storage` 计入衍生缓存字节，保持用户配额不变。
   - 拒绝备选：修改 `Cache-Control` 允许浏览器缓存。违反受保护会话媒体登出/撤权即刻不可读的安全契约。
   - 风险：孤儿缩略图残留；因此在 `registerMediaRoutes` 启动预留清理与孤儿扫描、上传失败回滚、读取时发现原图缺失及 `Messaging.deleteDirectConversation` 删除无其他会话引用的附件记录时，统一调用 `removeCachedThumbnail` 清理。

## 接口与数据流

### 1. SQLite 索引与 FTS `rowid` 契约（`schema.sql`、`lexical-search.ts`）

- `schema.sql` 新增索引与更新触发器：
  - `CREATE INDEX IF NOT EXISTS task_graphs_conversation ON task_graphs(conversation_id,updated_at DESC,graph_id DESC);`
  - `CREATE INDEX IF NOT EXISTS relay_tasks_active_node ON relay_tasks(target_node_id,message_id,conversation_id,status) WHERE status IN ('queued','sent','accepted');`
  - `CREATE INDEX IF NOT EXISTS messages_by_sender ON messages(sender_user_id,sender_type);`
  - `DROP TRIGGER IF EXISTS trg_messages_fts_delete;` + `CREATE TRIGGER trg_messages_fts_delete AFTER DELETE ON messages BEGIN DELETE FROM messages_fts WHERE rowid = OLD.rowid; END;`
- `lexical-search.ts`：
  - `MESSAGE_FTS_TOKENIZER_VERSION = 'v3'`。
  - `syncMessageFts(db, messageId)` / `syncMessagesFts(db, messageIds)`：查询 `m.rowid AS row_id, m.id, ...`；若行存在，执行 `DELETE FROM messages_fts WHERE rowid = ?` 与 `INSERT INTO messages_fts(rowid, message_id, content_tokens, interactive_tokens) VALUES(?, ?, ?, ?)`；若行已不存在，兜底 `DELETE FROM messages_fts WHERE message_id = ?`。
  - `ensureMessageFtsIndex(db)`：版本不匹配时在事务内清空并按 `m.rowid` 全量重建、写入 `'v3'`；版本匹配时以 `WHERE NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.rowid = m.rowid)` 增量补齐缺行。

### 2. 批量消息水合与搜索/中继路径（`message-records.ts`、`messaging.ts`、`node-updates.ts`）

- `MessageRecords.messagesByIds(ids: readonly string[]): ChatMessage[]`：
  - 空数组直接返回 `[]`（零 SQL 查询，保持搜索空命中开销不变）。
  - 非空时对去重后的 ID 列表执行 1 次 `HistoryFacts` 批量查询与 1 次 `messages` 批量查询（`FROM json_each(?) page CROSS JOIN messages m ON m.id=page.value`），复用 `this.projectMessage(m, loaded)` 按输入顺序返回完整 `ChatMessage[]`（缺失任一 ID 抛 `404 message not found`，与 `message(id)` 语义一致）。
- `messaging.ts`：
  - `searchMessages` 路由先对 `matches.slice(0, limit)` 批量调用 `s.records.messagesByIds(...)`，再通过 `s.searchConversationSummaries(...)` 复用 `listMembers` 一次性批量投影去重后的会话标题与成员，避免逐会话重复查询。
  - `mentionedUsers(conversationId, content)`：若正则未提取到任何 `target_id`（`targets.size === 0`），直接返回 `[]`，跳过 `this.members(conversationId)` SQL 查询。
- `node-updates.ts`：
  - `NodeUpdates.replay(nodeId)` 简化为 `this.ctx.messaging.delivery.drain(nodeId);`。

### 3. PA `authorizationGuard` 冷算收敛与精确记忆化（`personal-agent.ts`）

- `directOwnerMessage(b, message, precomputedFacts?)` 与 `messageEvidence(b, message, precomputedFacts?, preloadedOriginal?)` 支持传入已计算的 `facts` 与批量水合的 `ChatMessage`，避免同一消息重复执行 `sourceFacts()` 与单条 `messaging.message()`。
- `authorizationGuard(b)`：
  - 通过每个 `DatabaseSync` 实例绑定一次的 `TEMP` 触发器组追踪 `authInputRevision`；缓存键包含 `binding_id`、绑定核心属性快照、`policy.revision` 与 `authInputRevision`。
  - 缓存未命中时：利用 `messages_by_sender` 索引按 `rowid` 顺序扫描主人 `sender_type='user'` 消息；先按 `conversation_id` 缓存会话级资格（`sourceAllowed(b, cid)`、PA 是否为当前参与者、直聊是否为 `ownerConversation`），直接跳过不可能成为 `directOwnerMessage` 的旁观/无关会话；对候选消息单次计算 `sourceFacts`，筛选通过后用 `messagesByIds` 一次批量水合 `ChatMessage` 并按原 `rowid` 顺序拼入 SHA-256。
  - 仅当 `!this.db.isTransaction` 时更新记忆化缓存。

### 4. Windows 安全 `sharp` 配置与缩略图磁盘缓存（`media.ts`、`messaging.ts`）

- 模块加载时执行 `sharp.cache({ files: 0 })`。
- `media.ts` 导出 `thumbnailStoragePath(directory, storageName)` 与 `removeCachedThumbnail(directory, storageName)`：
  - `?view=thumbnail`：通过会话鉴权、确认原图文件存在且为光栅图片后，优先尝试 `readFile(thumbPath)` 读取已落盘的缓存字节并返回（避免在客户端中断时残留打开的 Windows 文件句柄，且响应头保持 `Cache-Control: private, no-store`）；若 `ENOENT` 则复用 `inflightThumbnails` Promise 编码 480px WebP（`quality: 76`），原子写入 `${storage_name}.thumb480.webp` 后返回 Buffer。
  - 清理闭环：① `registerMediaRoutes` 启动清理 `state='reserved'` 记录时同步删除 `.thumb480.webp`，并扫描 `message-images/` 清理残留 `.thumb480.webp.*.tmp` 临时文件与原图已不存在的孤儿 `.thumb480.webp`；② 上传异常 `finally` 回滚同步删除；③ 读取附件发现数据库记录存在但原图文件缺失时同步删除；④ `Messaging.deleteDirectConversation` 提交删除后，对不再被任何 `message_images` 行引用的 `storage_name` 调用 `removeCachedThumbnail`。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 纯 IM Server 内部 SQLite 索引、查询批处理、PA 授权指纹缓存与服务端缩略图文件缓存，HTTP/WebSocket 协议、状态码与响应头（含 `Cache-Control: private, no-store`）零变更 | M1 `[worker]` `apps/im-server/tests/` 搜索与缩略图契约回归 |
| `Desktop (macOS)` | `platform-exempt` | 无桌面原生宿主或前端改动，本机受管 Solo IM 自动继承服务端启动与查询性能收益 | M1 `[worker]` `@nano/im-server` 测试与类型检查 |
| `Desktop (Windows)` | `platform-exempt` | 无 `apps/desktop` 改动；IM Server 内 `sharp.cache({ files: 0 })` 与原子重命名缩略图缓存在服务端内部消除 libvips 文件句柄驻留 | M1 `[worker]` `im-search-batch-and-thumbnail-cache.test.ts` 验证 `sharp.cache()` 配置与缩略图清理 |
| `iOS` | `platform-exempt` | 无共享契约或客户端接口变化，原生 SwiftUI 客户端无需改动 | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 无 `apps/node` 或 Gateway RPC 协议改动，`NodeUpdates.replay` 复用既有 `RelayDelivery.drain` 投递语义不变 | M1 `[worker]` `node-updates.test.ts` 与新增回归测试 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 代码与性能合一审查 | 1. 5 项优化（`IM-9`、`IM-10`、`IM-11`、`IM-12b`、`IM-13`）是否真实消除全表扫描、N+1 查询与重复缩略图编码且满足目标指标？<br>2. FTS `'v2' -> 'v3'` 升级重建、PA `authorizationGuard` 指纹逐字节等价性与全路径失效（含直接 SQL 变更与事务回滚）、`Cache-Control: private, no-store` 安全头与缩略图孤儿清理是否严密无回归？ | `change-code-review` + `performance-review`（Stage 4 独立审查） | 审查 `origin/develop...HEAD` diff，复核 `apps/im-server/tests/im-sqlite-fts-and-pa-guard-perf.test.ts` 与 `apps/im-server/tests/im-search-batch-and-thumbnail-cache.test.ts` 中的 `EXPLAIN QUERY PLAN`、`StatementSync` 查询计数与冷/温耗时基准，以及 `@nano/im-server` 全量单测与 typecheck 输出 |

**关键旅程录屏**: 不录：本次为纯 IM Server 内部存储索引、查询批处理与服务端磁盘缓存优化，无任何前端/客户端视觉或交互变化。

## 契约层增量 (delta-spec)

- IM Server (`docs/specs/im/`): `no spec delta` — 本单元仅优化 SQLite 索引、FTS `rowid` 物理关联、内部查询批处理与服务端缩略图磁盘缓存，所有对外 HTTP/WebSocket 接口字段、权限判定、`owner_guard` 指纹值及 `Cache-Control: private, no-store` 消费者保证均已在现行 `docs/specs/im/conversations-messages.md`、`docs/specs/im/personal-agent.md`、`docs/specs/im/task-graphs.md` 与 `docs/specs/im/gateway-relay.md` 中完整涵盖且保持不变。

## 风险与回退

- **风险 1：存量库中存在孤立或重复 FTS 行导致 `rowid` 主键冲突**。`ensureMessageFtsIndex` 在检测到 `tokenizer_version !== 'v3'` 时先执行 `DELETE FROM messages_fts` 清空全表再按 `SELECT m.rowid ... FROM messages m`（主键唯一）单次插入，正常增量路径先 `DELETE FROM messages_fts WHERE rowid = ?` 再插入，不会出现 `rowid` 冲突。
- **风险 2：缩略图写入期间磁盘满或只读失败**。缓存写入采用 `try/catch` 最佳努力并清理 `.tmp` 文件，编码完成的内存 `Buffer` 仍正常返回给本次请求，不因缓存落盘失败导致缩略图读取报 500。
- **回退方案**：单 commit/PR 级纯服务端内部改动，直接 revert PR 即可无损回退，无需回滚数据库迁移。

## 一次性部署迁移

无（数据库索引与 FTS `'v3'` 重建由 `openDatabase()` 启动时幂等自动完成，无需外部一次性部署动作）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（通过 Vitest 进程内 Fastify `app.inject` 与真实 `node:sqlite` 临时库验证） | N/A | N/A | N/A |

**Review 驱动方式**: 在本 unit worktree 下运行 `pnpm exec vitest run apps/im-server/tests && pnpm --filter @nano/im-server typecheck`，重点核验 `apps/im-server/tests/im-sqlite-fts-and-pa-guard-perf.test.ts` 与 `apps/im-server/tests/im-search-batch-and-thumbnail-cache.test.ts` 的 `EXPLAIN QUERY PLAN` 断言、PA `authorizationGuard` 等价性与缓存失效断言、缩略图缓存/清理与 `Cache-Control: private, no-store` 断言及前后基准对比数据。

**验收前置**: 无（仅依赖仓库内置 Node v24 `node:sqlite` 与已安装的 `sharp`/`vitest`）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | IM Server SQLite 索引、FTS rowid 绑定、PA 授权指纹缓存、搜索批量水合与缩略图落盘缓存 | 无 | P1 | `apps/im-server/src/{schema.sql,lexical-search.ts,message-records.ts,messaging.ts,personal-agent.ts,node-updates.ts,media.ts}`, `apps/im-server/tests/{im-sqlite-fts-and-pa-guard-perf,im-search-batch-and-thumbnail-cache}.test.ts` | `[reviewer]` 双语全文搜索、旧库 FTS 升级、PA 外发授权复核与失效、会话任务/节点升级重放、受保护缩略图预览（保持 `Cache-Control: private, no-store`）及删除清理行为与变更前完全一致。<br>`[worker]` 1. `EXPLAIN QUERY PLAN` 验证 `messages_fts` `rowid` 点查、`messages_by_sender`、`task_graphs_conversation`、`relay_tasks_active_node` 全部消除全表扫描与临时排序树；2. 基准与回归测试证明 `ensureMessageFtsIndex` 温校验、`appendDelta`、`authorizationGuard` 冷/温调用、`GET /im/v1/messages/search?limit=50` 水合查询数及 `?view=thumbnail` 温读取达到目标指标且 `sharp.cache().files.max === 0`；3. `pnpm exec vitest run apps/im-server/tests && pnpm --filter @nano/im-server typecheck`、`./scripts/docs-check` 与 `check_platform_parity.py` 全部通过。 |
