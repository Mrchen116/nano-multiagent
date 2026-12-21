# perf-1033: IM Server SQLite 索引、FTS rowid 绑定、PA 授权指纹缓存与服务端缩略图落盘缓存

## 原始诉求

消除 IM Server（含 Crewden Desktop 受管本机团队 Solo 模式与多成员中心服务）在高频路径上的五处主事件循环同步 SQLite 全表扫描 / N+1 查询及重复图像编解码瓶颈（审计项 `IM-9`、`IM-10`、`IM-11`、`IM-12b`、`IM-13`）：

1. **`IM-9`**：`messages_fts` 未将 `messages_fts.rowid` 与 `messages.rowid` 绑定（`message_id UNINDEXED`），导致启动时 `ensureMessageFtsIndex()` 执行 `O(N^2)` 相关子查询全表扫描，且每次流式 `message.delta`（`appendDelta` → `syncMessageFts`）在主事件循环执行 `O(N)` FTS 全表扫描。
2. **`IM-10`**：`messages` 缺少以 `sender_user_id` 为前导列的索引，且 `PersonalAgents.authorizationGuard()` 在每次 PA `prepare` / `review` / `commit` 时全表扫描主人历史消息并逐条重复执行 `sourceFacts()` 与单条消息水合查询（单次调用上万次同步 SQL）。
3. **`IM-11`**：`task_graphs` 缺少 `conversation_id` 索引（按会话加载任务活动或关闭任务时全表扫描最高 2 MiB `document_json` 行），`relay_tasks` 的部分索引未覆盖 `NodeUpdates` 活跃中继查询，且 `NodeUpdates.replay()` 先全量 `SELECT *` 再交由 `deliverRelays` 调用 `delivery.drain(nodeId)`。
4. **`IM-12b`**：`GET /im/v1/messages/search` 对命中的每条消息逐条调用 `s.message(row.id)`，单次 `limit=50` 搜索触发约 440 次同步 SQLite 查询。
5. **`IM-13`**：`GET /im/v1/conversations/:id/(images|attachments)/:resource_id?view=thumbnail` 每次查看均重新解码最高 10 MiB 原图并实时重编码 480px WebP，且未设置 `sharp.cache({ files: 0 })`（Windows 下 libvips 文件路径缓存可能持有已打开文件句柄）。必须在**保持 `Cache-Control: private, no-store` 响应头不变**的前提下增加服务端 `.thumb480.webp` 磁盘缓存与清理闭环。

## 澄清记录

- Q1: `IM-13` 是否修改聊天媒体接口的 `Cache-Control: private, no-store` 响应头？
  A: 不修改。按 `docs/specs/im/conversations-messages.md` 与 `apps/im-server/tests/media.test.ts` 安全基线，受保护聊天媒体与缩略图必须保持 `Cache-Control: private, no-store`，防止登出或被移出会话后浏览器磁盘缓存残留受保护资源；仅启用 `sharp.cache({ files: 0 })` 与服务端受鉴权保护的 `.thumb480.webp` 落盘缓存及生命周期清理。
- Q2: 本单元是否改变任何 HTTP/WebSocket 对外协议结构或多端客户端代码？
  A: 不改变任何 HTTP/WebSocket 字段、状态码、权限语义或客户端实现，五端矩阵全部为 `platform-exempt`。

## 现状痛点

在 `origin/develop`（`04a90a67d`，macOS arm64 / Node.js v24.22.1 `node:sqlite`）上对各目标路径执行可复现基线测量（含 `EXPLAIN QUERY PLAN`、同步 `StatementSync` 调用计数与墙钟耗时）：

| 热点项 | 基线负载条件 | 基线 `EXPLAIN QUERY PLAN` / 机制证据 | 基线实测数据 |
|---|---|---|---|
| `IM-9` FTS 启动校验与流式增量更新 | `2,500` 条消息已建索引后温启动调用 `ensureMessageFtsIndex(db)`；对流式回复连续追加 `100` 次 `appendDelta` | `NOT EXISTS (... WHERE f.message_id = m.id)` 触发 `CORRELATED SCALAR SUBQUERY` + 每行 `SCAN f VIRTUAL TABLE INDEX 0:`（`O(N^2)`）；`DELETE FROM messages_fts WHERE message_id = ?` 触发 `SCAN messages_fts VIRTUAL TABLE INDEX 0:`（`O(N)`） | 温启动无缺行校验耗时 **`1,698.29 ms`**（`10,000` 条消息下约 `27 s` 同步阻塞启动）；`100` 次流式 delta 耗时 **`97.26 ms`** |
| `IM-10` PA `authorizationGuard()` 与按发送者检索 | `500` 条主人消息（`250` 条 PA 私聊 + `250` 条旁观群）+ `1,500` 条其他成员消息 | `SELECT * FROM messages WHERE sender_user_id=? AND sender_type='user' ORDER BY rowid` 触发 `SCAN messages`；`authorizationGuard()` 逐条重复查询会话、成员、`sourceFacts()`（双倍调用）与 `messaging.message()`，且跨 `prepare`/`review`/`commit` 无记忆化 | 单次冷调用 **`14,751` 次同步 SQL / `357.50 ms`**；未发生任何授权输入变更时的连续第二次温调用仍为 **`14,751` 次同步 SQL / `374.23 ms`** |
| `IM-11` 会话任务图与节点更新中继查询 | 按 `conversation_id` 查询 `task_graphs`；按 `target_node_id` 查询活跃 `relay_tasks` | `task_graphs` 触发 `SCAN task_graphs` + `USE TEMP B-TREE FOR ORDER BY`；`NodeUpdates.publish()` 触发 `SCAN relay_tasks USING INDEX relay_tasks_message` + `USE TEMP B-TREE FOR DISTINCT` | 会话任务与节点升级状态广播随历史总任务数与历史总中继记录数线性退化 |
| `IM-12b` 消息全文搜索结果水合 | `5` 个可读群聊共命中 `50` 条消息，请求 `GET /im/v1/messages/search?q=searchtarget&limit=50` | `messaging.ts:1841` 对每条命中循环调用 `s.message(row.id)`，逐条单独查询用户、Agent 资料、委托、回执、提案、凭据请求与互动卡片 | 单次 HTTP 搜索请求执行 **`441` 次同步 SQL / `60.88 ms`** |
| `IM-13` 图片附件缩略图重复读取与句柄保留 | `1600×1200` PNG（`161,462 B`），首次冷请求与随后 `20` 次 `?view=thumbnail` 请求 | 每次 GET 均由 `sharp(filePath)` 全量解码原图并重新编码 480px WebP，且未配置 `sharp.cache({ files: 0 })` | 首次冷请求 **`52.23 ms`**，`20` 次重复请求累计 **`698.38 ms`**（平均每次 **`34.92 ms`**） |

不改的后果：随着团队或桌面本机模式（Solo）聊天历史、任务图和大图附件累积，IM Server 启动阻塞至数秒乃至数十秒，流式输出、PA 外发审核与消息搜索长时间占满 Node.js 主事件循环，Windows 下图片读取还可能因 libvips 缓存文件句柄引发清理或迁移锁冲突。

## 目标状态

在不改变任何对外 HTTP/WebSocket 契约、权限边界、排序规则、SHA-256 授权指纹语义及 `Cache-Control: private, no-store` 安全响应头的前提下：

1. **`IM-9`**：`messages_fts.rowid` 与 `messages.rowid` 严格一对一绑定，通过 tokenizer 版本号升级（`v2` → `v3`）在既有数据库打开时自动原子重建 FTS 索引；`ensureMessageFtsIndex()` 温启动缺行校验消除相关全表扫描（`2,500` 条消息下从 `~1,700 ms` 降至 `< 25 ms`），单次 `syncMessageFts` 删除与删除触发器均走 FTS `rowid` 点查（`100` 次流式 delta 在 `2,500` 条历史下 `< 40 ms`）。
2. **`IM-10`**：新增 `messages_by_sender(sender_user_id, sender_type)` 索引消除按发送者全表扫描；消除 `directOwnerMessage` / `messageEvidence` 重复 `sourceFacts()` 调用，在 `authorizationGuard()` 内按会话预筛并批量水合消息，同时基于全部授权输入表的实时变更修订号对 `authorizationGuard(b)` 进行精确记忆化（`500` 条主人消息下冷算 SQL 次数从 `14,751` 降至 `< 50` 次，无授权输入变更时的温命中为 `0` 次消息扫描、耗时 `< 1 ms`，且所有消息/成员/策略/屏蔽变更及事务回滚均零陈旧缓存）。
3. **`IM-11`**：新增 `task_graphs_conversation(conversation_id, updated_at DESC, graph_id DESC)` 与 `relay_tasks_active_node(target_node_id, message_id, conversation_id, status) WHERE status IN ('queued','sent','accepted')` 覆盖索引，`EXPLAIN QUERY PLAN` 均走 `SEARCH ... USING [COVERING] INDEX` 且无临时排序树；`NodeUpdates.replay(nodeId)` 直接复用 `this.ctx.messaging.delivery.drain(nodeId)`。
4. **`IM-12b`**：`MessageRecords` 提供批量消息水合方法 `messagesByIds(ids)`，`GET /im/v1/messages/search`（`limit=50`）同步 SQL 次数从 `~441` 次降至 `< 35` 次，空命中保持零额外水合查询。
5. **`IM-13`**：启用 `sharp.cache({ files: 0 })` 消除 Windows 文件句柄驻留；`?view=thumbnail` 首次生成后原子落盘为 `${storage_name}.thumb480.webp`，后续请求经实时会话鉴权后直接流式返回缓存文件（`20` 次温请求平均单次 `< 5 ms`），保持 `Cache-Control: private, no-store` 不变，并在未完成预留清理、上传失败回滚、源文件缺失及删除私聊孤儿资源时同步清理 `.thumb480.webp` 缓存文件。

## 用户侧验收标准（不变性）

现在用户与 Agent 通过 Web、Desktop 与原生 iOS 客户端进行日常收发消息、流式阅读 Agent 回复、双语全文搜索（含正文、贴纸、互动卡片可见文本与附件批注）、查看会话任务活动、由 Personal Agent 执行预审与外发提交、以及浏览聊天图片缩略图与下载原图。本次性能优化完成后，所有上述用户可观察行为、权限隔离与安全响应头均必须与变更前严格一致。

### Requirement: 双语全文检索、流式增量同步与存量数据库自动升级保持一致

#### Scenario: 流式回复、编辑完成、删除与旧库升级后的消息检索结果不变
- **GIVEN** 会话中存在历史消息、互动卡片、贴纸、附件批注，或从旧版 FTS 元数据（`v1` / `v2`）升级打开的存量数据库
- **WHEN** Agent 流式追加回复（`message.delta`）、完成回复、删除/丢弃消息，且用户或 Agent 执行关键词检索与分页
- **THEN** 命中集合、相关性/时间排序、高亮摘要窗口与游标分页结果与变更前一致；已删除或无权限会话的消息不会出现在检索结果中。

### Requirement: Personal Agent 主人授权指纹与外发复核安全性保持不变

#### Scenario: 主人直接指令变更立即阻断陈旧提案而旁观与无关资料更新不误伤
- **GIVEN** Personal Agent 已基于当前主人直接授权消息完成外发提案 `prepare` 与 `review`
- **WHEN** 主人在 PA 私聊或已参与群聊中发出新的直接指令、撤回/变更会话成员资格或调整来源排除策略后尝试 `commit`，或仅发生旁观群无关发言与用户头像更新后尝试 `commit`
- **THEN** 主人直接授权输入或策略变化时服务端仍拒绝提交并返回 `owner_authorization_changed`（或对应策略冲突），旁观群无关发言与头像更新时提案正常提交成功，计算出的 SHA-256 `owner_guard` 与变更前逐字节一致。

### Requirement: 会话任务查询与电脑升级期间的消息中继恢复保持一致

#### Scenario: 会话任务加载与电脑升级恢复后的待发消息投递不变
- **GIVEN** 会话关联了多个任务图，或绑定电脑在升级等待（`relay_gated`）结束后恢复或取消升级
- **WHEN** 用户查看本会话任务活动，或电脑退出升级门控触发待发消息重放与等待状态广播
- **THEN** 会话任务按更新时间倒序完整返回，`node.update_wait_changed` 状态通知与恢复后的 `relay.message` 投递行为与变更前一致。

### Requirement: 受保护图片缩略图预览、鉴权与不落盘响应头保持一致

#### Scenario: 有权成员重复查看缩略图与原图、越权访问拒绝及底层清理
- **GIVEN** 会话中已上传光栅图片附件
- **WHEN** 有当前会话读取资格的成员首次及重复请求 `?view=thumbnail` 与原图地址，无权限用户请求同一缩略图地址，或私聊会话被删除/底层原图不存在
- **THEN** 有权成员始终获得 `200 image/webp`（最长边 480px 且不放大）缩略图与未修改原图字节，所有响应继续携带 `Cache-Control: private, no-store` 与 `X-Content-Type-Options: nosniff`；无权用户或原图缺失时稳定返回 `404`，且底层资源清理后不残留孤立缩略图文件。

## 影响范围

- `apps/im-server/src/schema.sql`：新增 `messages_by_sender`、`task_graphs_conversation`、`relay_tasks_active_node` 索引；更新 `trg_messages_fts_delete` 按 `OLD.rowid` 删除。
- `apps/im-server/src/lexical-search.ts`：`MESSAGE_FTS_TOKENIZER_VERSION` 升至 `'v3'`，`syncMessageFts`、`syncMessagesFts`、`ensureMessageFtsIndex` 绑定 `messages_fts.rowid = messages.rowid` 并事务化批量重建。
- `apps/im-server/src/message-records.ts`：抽取批量水合方法 `messagesByIds(ids)`。
- `apps/im-server/src/messaging.ts`：`searchMessages` 路由改用 `s.records.messagesByIds` 批量水合；`mentionedUsers` 无 `<mention` 时短路跳过成员查询；`deleteDirectConversation` 清理无引用 `.thumb480.webp` 缓存文件。
- `apps/im-server/src/personal-agent.ts`：`directOwnerMessage` / `messageEvidence` 复用已算好的 `sourceFacts`，`authorizationGuard(b)` 增加会话级预筛、批量消息水合及基于 SQLite `TEMP` 触发修订号的零陈旧记忆化。
- `apps/im-server/src/node-updates.ts`：`NodeUpdates.replay(nodeId)` 直接调用 `this.ctx.messaging.delivery.drain(nodeId)`。
- `apps/im-server/src/media.ts`：初始化 `sharp.cache({ files: 0 })`，实现 `.thumb480.webp` 原子落盘缓存、并发去重流式读取与全路径清理（保持 `Cache-Control: private, no-store` 不变）。
- `apps/im-server/tests/`：新增索引查询计划、FTS 升级/同步、PA 指纹等价性与失效、搜索批量水合与缩略图缓存/清理回归及性能基准测试。

## 迁移与回滚策略

- **自动平滑升级**：`openDatabase()` 启动时自动执行 `schema.sql` 创建幂等索引（`CREATE INDEX IF NOT EXISTS`）与更新后的 `trg_messages_fts_delete`，随后 `ensureMessageFtsIndex(db)` 检测到 `messages_fts_meta.tokenizer_version`（旧值 `'v2'`）与 `'v3'` 不一致，在单个事务内清空并以 `rowid = messages.rowid` 重建 `messages_fts`，无需人工或一次性外部部署脚本。
- **回滚安全性**：新增 B-tree 索引、服务端 `.thumb480.webp` 旁路缓存文件及 `messages_fts` 衍生分词表均不改变业务主表行格式或持久化字段语义；若回退至旧版本，旧版 `messages_fts` 按 `message_id` 读写仍兼容，`.thumb480.webp` 不计入 `attachment_storage` 配额且互不干扰。
