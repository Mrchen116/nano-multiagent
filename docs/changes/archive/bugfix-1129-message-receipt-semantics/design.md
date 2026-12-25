# bugfix-1129 按严格语义全面修复 Agent 与真人消息回执设计

对应 [incident](incident.md) 全部四个 Requirement 及场景。

## Changelog

- 2026-12-23 根据 Gate 2 Round 1 独立审查意见（C1–C7、W1–W5）修订：`syncCursor` 与 `sync` 均返回 `pending_receipt_message_ids` 并覆盖 Web/Desktop/iOS 三端；DSH 直答消费改由 `LocalWorkers` 的 `llm/stream` 按 `threadTargets` + `message.source.rpcId` 匹配；CLI `host-gateway` 补 `inbox.image`、轻量 trace 摘要块与 `InboxStore.prepareRead` 脱敏兼容；`CliMainRuntime` 修正为 `source.kind === 'system'` 并处理合批与 Codex `steer` 顺序；SingleThread 群聊通过 `runtime-rpc` `source` 显式透传回执门控标志并修正 CLI `lookupInput`；补齐 `desktopUpstreamHttp.receipts` 契约注册与 `notifications.rs` 非阻塞 401 刷新队列；修正 `message-records.ts` `WHERE` 过滤 `is_stale=0` / PA 排除会话与 `replyDelegatedThread` 防误标兜底边界；收敛文件拆分以满足 800 行门禁。

## 现状分析

### 涉及范围

- **共享契约与生成物**：
  - `packages/product-contracts/src/im-chat-http.ts`（`markConversationRead`、`chatRelayHttp.receipts`、`chatRelayHttp.sync` 与 `chatRelayHttp.syncCursor`）
  - `packages/product-contracts/src/desktop-http.ts`（`desktopUpstreamHttp.receipts`）
  - `packages/product-contracts/src/runtime-rpc.ts`（`source.trackReceipt?: boolean`）、`packages/product-contracts/src/runtime-product-call.ts`（`inbox.prepare` `redacted?: boolean`）与 `packages/product-contracts/src/runtime-notification.ts`（`worker.thread.consumed`）
  - 同步运行 `tsx scripts/generate-client-contracts.ts` 与 `tsx scripts/generate-desktop-http.ts` 更新生成的客户端/Swift/Rust 契约与 `NativeHTTPValidation.js`
- **IM 服务端**：`apps/im-server/src/messaging.ts`（`markConversationRead`、`receipts`、`sync`、`removeParticipant`）、`apps/im-server/src/message-records.ts`（`trackReceipts`）、`apps/im-server/src/gateway-delivery-receipts.ts`（保持 Agent 仅由 `sent` / `read` 推进，验证幂等与边界）。
- **Agent / Node 运行时**：
  - `packages/personal-assistant/src/global-agent.ts`、`packages/personal-assistant/src/inbox.ts`、`packages/personal-assistant/src/thread-delegations.ts`、`packages/personal-assistant/src/single-thread.ts`
  - `packages/dsh-integration/src/local-workers/manager.ts`、`packages/dsh-integration/src/index.ts`、`packages/dsh-integration/src/chat-scope.ts`
  - `packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`packages/cli-runtime/src/runtime/cli-workers.ts`、`packages/cli-runtime/src/ledger/event-ledger.ts`、`packages/cli-runtime/src/mcp/host-gateway.ts`
- **Web 与 Desktop 前端**：`src/IM/frontend/src/realtime/user-stream/delivery-receipts.ts`、`index.ts`、`user-stream-runtime.ts`、新增 `realtime/user-stream/read-receipts.ts`、`src/IM/frontend/src/features/chat/chat-api.ts`、`chat-workspace-page.tsx`、`use-chat-stream.ts`、`chat-stream-reducer.ts`、`components/use-message-read-boundary.ts`、新增 `components/use-visible-read-receipts.ts`、`components/message-pane.tsx`、`components/thread-column.tsx`、`components/message-bubble.tsx`。
- **Desktop 原生宿主（macOS / Windows 共用 Rust 源码）**：`apps/desktop/src/notifications.rs` 与生成的 `apps/desktop/src/generated_desktop_http.rs`。
- **iOS 原生客户端**：`src/IM/ios/NanoIM/Features/Chat/ChatReadReceipts.swift`、`ChatEventProcessor.swift`、`ChatThreadReading.swift`、`ChatTimelineReader.swift`、`ChatConnectionCoordinator.swift`、`ChatAccessRecovery.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatMessageView.swift`、`ChatModels.swift` 及生成的 `GeneratedContracts.swift`。

### 既有约束

- 严守 `AGENTS.md` 架构红线：`apps/node` 仅经 `@nano/dsh-integration/client` 通信，PA/Channels/IM 不 import DSH；主执行运行时仅通过已声明的 DSH 公开 exports 接入。
- 严格遵循用户 J 最终确认的语义：
  - **Agent**：模型上下文存在对应收件提醒（或话题直答消息正文进入直答模型上下文）并获有效响应才算「已送达」；模型实际拿到正文才算「已读」。保持 `accepted` 不提前推进 `message_receipts.status=1`。
  - **真人**：至少一台设备确认同步到该消息即「已送达」；消息在前台且获焦/未遮挡的聊天窗口可见区域出现过才算「已读」。
- 兼容滚动升级：旧客户端调用 `POST /im/v1/conversations/:id/read` 省略 `receipt_message_ids` 时保持旧水印行为；旧客户端仅发 `{ message_ids }` 给 `POST /im/v1/message-receipts` 时保持兼容。
- 遵守本仓 800 行新建/达标生产文件大小门禁（`scripts/check_source_size.py`）：特别注意 `message-pane.tsx`（740 行）与 `cli-workers.ts`（694 行），新增逻辑拆入独立小模块，确保不触发 800 行超限。

### 可复用能力

- `apps/im-server` 的 `message_receipts(message_id, recipient_id, status)` 本身已是逐消息逐收件人主键表，且已有索引 `message_receipts_recipient(recipient_id, status, message_id)`（`schema.sql:292`），天然支持按可见消息 ID 集合精确推进 `status=2` 以及 `O(k)` 查询 `status=0` 待确认 ID。
- `packages/dsh-integration/src/inbox-delivery.ts` 已基于 DSH 公开事件 `ctx.on('llm/stream', ...)` 与 `hasModelOutput(chunk)` 实现模型送达证明，DSH 直答子会话可复用同样的 `llm/stream` + `hasModelOutput(chunk)` 模式（按 `LocalWorkers.threadTargets` 路由并匹配 `subagents.prompt` 写入的 `source.rpcId`）。
- `packages/cli-runtime/src/ledger/event-ledger.ts` 已预留 `recordInboxDelivered` / `confirmInboxDelivered` / `workRootPage.inboxDelivered` 字段，只需补齐 SQLite 持久化与接线。
- Web `desktop-history-view.tsx` 已有 `document.visibilityState === "visible" && document.hasFocus()` 的成熟判据；`delivery-receipts.ts` 已有带退避重试的批量队列模式，可复用于可见已读队列。

## 架构总览

```mermaid
flowchart LR
  subgraph Server["IM Server (apps/im-server)"]
    MR["message_receipts (0=sent, 1=received, 2=read)"]
    SYNC["GET /im/v1/sync & syncCursor (+ pending_receipt_message_ids)"]
    RCPT["POST /im/v1/message-receipts (message_ids, read_message_ids)"]
    READ["POST /conversations/:id/read (+ optional receipt_message_ids)"]
    GW["Gateway node.delivery_receipt (sent->1, read->2)"]
  end

  subgraph AgentNode["Node / PA / DSH / CLI"]
    GA["GlobalAgent (normal + delegated thread)"]
    DSH["DSH InboxDelivery + ChatScope + LocalWorkers llm/stream"]
    CLI["CliMainRuntime + CliWorkers + HostGateway"]
    ST["SingleThread"]
  end

  subgraph Clients["Web / Desktop / iOS"]
    DELIV["Delivery ACK Queue (WS + HTTP pages + sync/syncCursor + Desktop Rust)"]
    VIS["Foreground + Focus/Unoccluded + Viewport Read Queue"]
    UI["Main + Thread Live Refresh on message.receipts_changed"]
  end

  DSH --> GA
  CLI --> GA
  ST --> GW
  GA --> GW
  GW --> MR
  SYNC --> DELIV
  DELIV --> RCPT
  VIS --> RCPT
  VIS --> READ
  RCPT --> MR
  READ --> MR
  MR -. "message.receipts_changed" .-> UI
```

## 关键决策

### 1. 解耦“清读者未读红点”与“逐条可见已读回执”

- **服务端接口**：
  1. `POST /im/v1/conversations/:conversation_id/read` 请求体新增可选字段 `receipt_message_ids?: string[]`（上限 100）：
     - 若显式传入数组（含空数组 `[]`）：`last_read_message_id` 仍按原逻辑推进 `conversation_participants.last_read_message_id` / `unread_count` 与 `thread_follows.unread_count`，但 `message_receipts.status = 2` **仅**更新 `message_id IN receipt_message_ids` 且属于该会话/话题作用域的消息（同时校验 `c.is_member` 为真，防止已退群用户以公开群访客身份改写历史 `message_receipts`）。
     - 若省略（`undefined`，兼容旧客户端）：在 `c.is_member` 为真时保留原有 `rowid <= m.rowid` 水印更新逻辑。
  2. `POST /im/v1/message-receipts` 请求体保持 `message_ids: string[]` 必填（上限 100，推进 `0 -> 1`；仅报已读时传 `[]`），新增可选字段 `read_message_ids?: string[]`（上限 100，推进 `< 2 -> 2`）：
     - 服务端校验每个 ID 所属会话的当前用户成员资格（`conversation_participants`），在事务内原子更新 `status=1`（对 `message_ids`）与 `status=2`（对 `read_message_ids`），并对所有发生变化的会话发出 `message.receipts_changed`。
     - iOS 侧对 `/read` 与 `/im/v1/message-receipts` 使用显式 `Encodable & IMHTTPBody` 结构体（避免 `[String: String]` 无法编码混合数组），并同步更新 `NativeHTTPValidation.js` 与 `GeneratedContracts.swift`。
     - 用独立重试队列发 `read_message_ids`，解决三类问题：① 向上翻看历史未读或跳转定位（`MessageContext`）无需篡改 `last_read_message_id` 水印即可逐条标「已读」；② 瞬时断网/401/5xx 自动退避重试，不再因 `lastReadRef` 锁死而丢已读；③ 列表「标为已读」传 `receipt_message_ids: []` 仅清读者红点，绝不误报「已读」。

### 2. 冷启动 / 离线重连 / Desktop 后台的真人「已送达」覆盖

- **`syncCursor` 与 `sync` 同步返回待确认 ID**：
  - 在 `packages/product-contracts/src/im-chat-http.ts` 的基础 schema `syncCursor`（`sync` 继承自 `syncCursor`）新增可选字段 `pending_receipt_message_ids?: string[]`（上限 500）。
  - IM 服务端 `GET /im/v1/sync`（无论是否带 `view=cursor`）利用既有索引 `message_receipts_recipient(recipient_id, status, message_id)` 查询当前用户作为成员且 `status = 0` 的未送达消息 ID（按消息最新优先 `LIMIT 500`；在线正常用户通常返回 0 行或极少行，保持 `view=cursor` 轻量）。
  - 三端均在**真正解码并应用** sync 响应后将 `pending_receipt_message_ids` 投入送达确认队列（绝不在服务端 `GET /im/v1/sync` 内直接改库）：
    - Web：`src/IM/frontend/src/realtime/user-stream/index.ts` 的 `sync()` 解码 `syncCursor` 后调用 `confirmMessageDeliveryIds(snapshot.pending_receipt_message_ids)`；
    - Desktop Rust：`apps/desktop/src/notifications.rs` 的 `sync_conversations_and_cursor()` 解码后投递到非阻塞送达确认通道；
    - iOS：`ChatConnectionCoordinator.swift` 与 `ChatAccessRecovery.swift` 解码 `SyncSnapshot` 后调用 `receipts.confirmMessageDelivery(sync.pending_receipt_message_ids ?? [], client: client)`。
- **补齐所有 HTTP 拉取与 Desktop 托盘后台入口**：
  - Web：`ThreadColumn.readPage`、`getMessageContext`、`getMessageDetail`、`searchMessages` 全部补调 `confirmMessageDelivery`。
  - iOS：`readThreadPage`、`refreshThreadRoot`、`locate`、`readMessageContext`、`loadChat`（补齐 `|| isExternalPeer`）、去掉 `ChatEventProcessor` WS 送达确认的 `shouldNotify` 过窄门控，并将 `confirmMessageDelivery` 4xx 排除集合改为 `![401, 408, 429]`。
  - Desktop Rust 契约与后台送达：
    - 在 `packages/product-contracts/src/desktop-http.ts` 的 `desktopUpstreamHttp` 新增 `receipts: upstream('/im/v1/message-receipts', 'POST', 'fast_api')`，经 `scripts/generate-desktop-http.ts` 生成 `desktop_http::RECEIPTS`（满足 `scripts/contract-inventory/desktop-http.ts` 门禁）。
    - 在 `apps/desktop/src/notifications.rs` 拆出独立异步送达确认任务（通过 unbounded/bounded mpsc channel 接收来自 WS `message.created`（`receipts_requested == true && sender_user_id != self_user_id`）及 `sync_conversations_and_cursor` 的消息 ID），在独立 tokio task 中批量去重（每批最多 100 条）、复用带 401 token 刷新的上游请求能力并做指数退避重试，**绝不阻塞 WS `select!` 循环，也绝不调用 `/read`**。

### 3. IM 服务端回执分母卫生

- `removeParticipant`（`apps/im-server/src/messaging.ts`）在移除成员事务内同步执行 `DELETE FROM message_receipts WHERE recipient_id=? AND status=0 AND message_id IN (SELECT id FROM messages WHERE conversation_id=?)`；若 `changes > 0` 则广播 `message.receipts_changed`（已达 `received` / `read` 的历史记录保留）。
- `message-records.ts` 创建 `message_receipts` 时在 `WHERE` 子句中显式过滤（**不**放进 `LEFT JOIN` 以免失效 Agent 退化为 `a.agent_id IS NULL` 真人）：
  - `AND (u.username NOT LIKE 'agent:%' OR (a.agent_id IS NOT NULL AND a.is_stale = 0))`
  - `AND (a.agent_id IS NULL OR NOT EXISTS (SELECT 1 FROM personal_agent_bindings b JOIN pa_policies pp ON pp.binding_id=b.binding_id WHERE b.agent_id=a.agent_id AND EXISTS (SELECT 1 FROM json_each(pp.excluded_json) ex WHERE ex.value=c.id)))`

### 4. Agent 严格模型上下文送达与正文读取回执

- **话题直接委派直答**：
  1. **持久化顺序**：在 `GlobalAgent.receiveAdmitted` / `ingestDelegatedMessage` 中，普通直答消息（非 `/stop`、非停词）先执行 `store.threadDelegations.enqueuePendingMessage(...)` 写入 SQLite，再执行 `inbox.acceptDelegatedRelay(saved)` 与 `scheduleReceipts()`，消除崩溃窗口假接单。
  2. **`InboxStore.markDelegatedDeliveredAndRead(agentId, messageIds)`**：
     - 对匹配 `(agent_id, message_id)` 且 `confirmed >= 0 AND status != 'skipped'` 的 `relay_receipts` 行：
       - 若 `status = 'accepted'`，推进 `status = 'sent', confirmed = 0`；
       - 若 `read_pending = 0 AND json_extract(input, '$.metadata.agent_receipt') = 1`，推进 `read_pending = 1`（**严格守卫 `read_pending = 0`**，绝不把已确认的 `read_pending = 2` 回退重发）。
  3. **真实模型消费证明（禁止在 `worker.thread.deliver` 刚入队/写 stdin 时就报已读）**：
     - 在 `packages/product-contracts/src/runtime-notification.ts`（并由 `runtime-rpc.ts` re-export）新增内部通知 `worker.thread.consumed`：`{ agentId, sessionId, workerId, threadTarget, bindingCreatedAt?, messageIds: string[] }`。
     - **DSH 直答子会话**：在 `packages/dsh-integration/src/local-workers/manager.ts` 注册 `ctx.on('llm/stream', ...)` 监听（拆小辅助函数）：通过 `this.threadTargets.get(options.sessionId)` 识别受委派 DSH 子会话；扫描 `options.messages` 中 `message.role === 'user' && message.source?.kind === 'user' && typeof message.source.rpcId === 'string'` 且匹配 `^thread:(.+):user_message$` 的未确认 `messageId`（严格排除 `fallback_notice`）；在 `!options.signal?.aborted && hasModelOutput(chunk)` 时记录已消费集合并发出 `worker.thread.consumed` 通知。
     - **External CLI 直答 worker**：
       - 在 `packages/cli-runtime/src/runtime/cli-main-runtime.ts` 与 `cli-workers.ts` 补齐 `deliverThread` 透传 `messageId`、`mode` 与 `images`；
       - 在 `LocalWorkers`（`dsh-integration`）与 `CliWorkers`（`cli-runtime`，按 800 行门禁将消费追踪提取到轻量 helper 如 `thread-consumption.ts`）维护每个 `workerId` 的 `pendingThreadReadIds`（仅在 `mode === 'user_message'` 时加入），在 `cli.send(text)` **之后**的首次有效模型输出（assistant delta / message / tool call）或成功 `turn_completed` 时触发 `worker.thread.consumed` 并清空对应集合（崩溃/异常失败绝不触发）。
     - **受控兜底不变量**：在 `GlobalAgent.replyDelegatedThread`（调用前记录 `replyStartedAt`，`thread_reply` 成功发布后）：仅对① 已被 `reply_to_message_id` 显式引用的消息，或② 已由 `worker.thread.consumed` 确认的消息，或③ `delivered_at IS NOT NULL AND delivered_at <= replyStartedAt` 且不存在更新一轮消费隔离风险的早先已投递消息（同时排除在 `reply_to` 处理期间新到达的消息）补调 `markDelegatedDeliveredAndRead`；若 worker 在模型收到前崩溃并走 `releaseDelegationAndReplayToMain` 或 2 分钟 fallback 回退主 Inbox，则绝不调用，改由主会话 Inbox 正常推进。
- **External CLI 主引擎（Codex / Claude / Antigravity / ACP）**：
  1. **`inboxDelivered` 持久化与接线**：
     - 在 `packages/cli-runtime/src/ledger/event-ledger.ts` 新增轻量表 `pending_inbox_delivered(session_id TEXT NOT NULL, input_id TEXT NOT NULL, PRIMARY KEY(session_id, input_id))` 替代纯内存 Map，确保进程重启不丢待上报的 `sent` 回执。
     - 在 `packages/cli-runtime/src/runtime/cli-main-runtime.ts`：识别 `source.kind === 'system' && ['inbox', 'inbox-background'].includes(source.channel)` 的所有入站输入（覆盖 `startQueuedTurn` 多条合批中的所有 `inputId`）；对 Codex 运行中 `mode === 'steer'` 注入的 `inputId`，记录独立的 `afterSendSteerInboxIds` 队列（仅在 `driver.send` **之后**产生新的有效模型输出或 `outcome.state === 'completed'` 时才调用 `ledger.recordInboxDelivered` 并发出工作变化通知，避免被注入前的旧输出误确认；turn 失败/中断时不确认）。
  2. **`host-gateway.ts` `inbox(action="read")` 图片加载、轻量 trace 与脱敏兼容**：
     - 当 `toolName === 'inbox' && args.action === 'read'` 成功返回时，`host-gateway.ts` 遍历结果中含光栅图片 MIME 的内容项，调用 `onProductCall('inbox.image', { url, message_id }, callId, signal)`（与 `dsh-integration/src/global-mode.ts:391-405` 对齐）。
     - 返回给 CLI MCP 的 `content` 包含脱敏后的文本块与实际图片块（或 CLI 所需图片数据）；传给 `onProductCall('inbox.prepare', { content: traceContent, redacted: didRedact }, callId, signal)` 与 `onToolTrace(phase='end', content: traceContent)` 的 `traceContent` 使用一致的轻量图片摘要块（保留 `{ type: 'image', mediaType, name, sha256 }` 而非数 MB base64），避免撑爆 `EventLedger` SQLite 并保证 `commitRead` digest 精确一致。
     - 在 `packages/personal-assistant/src/inbox.ts` 的 `prepareRead` 中：未脱敏时保留 `content[0].text === row.body` 严格校验；当宿主显式声明 `redacted: true` 时，验证文本为有效非空 JSON（保留消息 ID 列表与结构完整，防止截断）并核对 `image` 块数量与 `imageReferences(session, call).length` 一致后写入 `read_content` digest；同步在 `read_messages` 脱敏场景（若触发脱敏）通过一致 digest 允许正常提交。
- **SingleThread 群聊防提前误报「已读」**：
  1. 在 `packages/product-contracts/src/runtime-rpc.ts` 的 `session.submit` `source` 联合体上新增可选字段 `trackReceipt?: boolean`（仅用于主机内部投递事实核验，不暴露给模型）。
  2. `packages/personal-assistant/src/single-thread.ts` 在向 `session.submit` 提交任意群聊消息（包括主人内部群与团队群，只要 `metadata.agent_receipt` 为真）时设置 `trackReceipt: true`。
  3. `packages/dsh-integration/src/chat-scope.ts` 与 `index.ts:session.lookup`：凡 `nanoTeamChat === true` 或 `trackReceipt === true` 的消息均受 `ChatScope`（`llm/stream` `hasModelOutput(chunk)`）门控，返回真实 `providerDelivered`。
  4. `packages/cli-runtime/src/ledger/event-ledger.ts:lookupInput`：跟踪每个 `(sessionId, turn)` 是否已有有效模型输出（`hasModelOutput`）：
     - `!endRow`（`pending: true`）时返回 `providerDelivered: hasModelOutput`（无有效输出前显式 `false`，不再为 `undefined`）；
     - `endRow` 存在（`pending: false`）时返回 `providerDelivered: kind === 'completed' || hasModelOutput`（调用失败且无有效输出时为 `false`）。

### 5. Web / Desktop 与 iOS 严格前台可见区域已读与刷新

- **Web / Desktop**：
  - 新增 `src/IM/frontend/src/realtime/user-stream/read-receipts.ts`（复刻 `delivery-receipts.ts` 的去重、每批 100 条、401/408/429/5xx/网络指数退避重试队列，调用 `chatRelayHttp.receipts` 传 `{ message_ids: [], read_message_ids: ids }`）和 `src/IM/frontend/src/features/chat/components/use-visible-read-receipts.ts`（`IntersectionObserver` + `document.visibilityState === "visible" && document.hasFocus() && !occluded` + `focus`/`blur`/`visibilitychange` 复查）。
  - **遮挡与历史上下文边界**：移动端打开话题抽屉或全屏预览时主时间线视为 `occluded = true`；桌面端宽屏左右并排（主聊天 + 话题抽屉）两者均 `occluded = false`；历史上下文模式（`canTrackLiveReading === false`）下可见已读队列照常运行（仅受 `is_member !== false && is_observer !== true && !isOffline` 门控）。
  - `chat-workspace-page.tsx` 的 `onReadMessage` 改为返回 `Promise<boolean>`（不再吞错），`use-message-read-boundary.ts` 与 `ThreadColumn` 的未读水位线调用传 `receipt_message_ids: []` 且仅在请求成功后更新 `lastReadRef`（并在 `focus` / `visibilitychange` / 重连时重试）；主时间线与话题抽屉共同挂载 `useVisibleReadReceipts` 精准上报真实可见消息。
  - `markConversationAllRead` 传入 `receipt_message_ids: []`。
  - 修复 `chat-stream-reducer.ts:231`：保留 `current.receipts` 不再依赖 `current.agent_handling`；修复 `message-bubble.tsx` 的 `MessageReceipt`：关闭浮层时重置 `fetched`，`cached` 变更（如成员移出删行）时以服务端最新 `fetched` 或当前 `cached` 成员集为准，不残留已移出成员。
- **iOS**：
  - `ChatReadReceipts.swift`：新增 `confirmMessageRead(_ ids: [String], client: IMClient)` 重试队列（发 `{ message_ids: [], read_message_ids: batch }`），与 `confirmMessageDelivery` 统一改为仅放弃 `![401, 408, 429]` 的 4xx；`submitReadBoundary` 新增 `receiptMessageIDs: [String]?` 参数，`markConversationAllRead` 固定传 `[]`。
  - `ConversationView.swift`：补齐 `phase == .active`、`threadRoot == nil`、无遮挡 sheet/fullScreenCover（记录呈现态）、扣除底部输入框高度的可视矩形计算、以及 `is_observer != true && is_member != false` 门控；逐条可见消息入 `confirmMessageRead`（含 `history != nil` 上下文模式），水位线调用传 `receiptMessageIDs: []`；在 `phase -> .active`、关闭话题/弹窗或 `selectedID` 就绪时重新扫描当前可见行。
  - `ThreadView.swift`：新增 `@Environment(\.scenePhase) private var phase` 与逐行 `.onGeometryChange` 可见区追踪（扣除底部输入框高度，同样校验未遮挡），彻底替换“打开即标 `window.tailID` 全话题已读”；话题水位线清未读传 `receiptMessageIDs: []`，可见消息走 `confirmMessageRead`。
  - `ChatEventProcessor.swift` & `ChatMessageView.swift`：当 `message.receipts_changed` 命中当前会话（无论是否携带 `event_id` 或 `thread_root_message_id`），同步递增 `threadRevision` 刷新 `ThreadView`；回执浮层在 `cached` / `threadRevision` 更新时重新拉取最新详情并以服务端收件人列表为准。

## 接口与数据流

1. **HTTP 契约增量（`packages/product-contracts/src/im-chat-http.ts` & `desktop-http.ts`）**：
   - `chatHttp.markConversationRead` body：`{ last_read_message_id: string, receipt_message_ids?: string[] }`
   - `chatRelayHttp.receipts` body：`{ message_ids: string[], read_message_ids?: string[] }`
   - `chatRelayHttp.syncCursor` / `chatRelayHttp.sync` response：新增 `pending_receipt_message_ids?: string[]`
   - `desktopUpstreamHttp.receipts`：`upstream('/im/v1/message-receipts', 'POST', 'fast_api')`
2. **Runtime 契约增量（`packages/product-contracts/src/runtime-rpc.ts` & `runtime-notification.ts`）**：
   - `runtime-rpc.ts` `session.submit` `source` 新增可选 `trackReceipt?: boolean`
   - `runtime-notification.ts` 新增内部通知 `worker.thread.consumed`：`{ agentId, sessionId, workerId, threadTarget, bindingCreatedAt?, messageIds: string[] }`
3. **生成物与清单校验**：改动 `packages/product-contracts` 后运行 `tsx scripts/generate-client-contracts.ts` 与 `tsx scripts/generate-desktop-http.ts`，验证 `pnpm run check:client-contracts`、`pnpm run inventory:contracts` 与 `python3 scripts/check_source_size.py`。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | native-sync | 修改 `src/IM/frontend/src/` 补齐聚焦+可见区逐条已读、话题/上下文/`syncCursor` 送达确认、列表清红点不发已读与 reducer/浮层修复；通过前端 Vitest 单元/集成测试与隔离真实收发验证。 |
| Desktop (macOS) | native-sync | 共享 Web 前端可见性与聚焦判据，同时注册 `desktopUpstreamHttp.receipts` 并修改 `apps/desktop/src/notifications.rs` 在托盘/后台 WS `message.created` 及 `sync_conversations_and_cursor` 时非阻塞上报「已送达」而不上报「已读」；通过 `cargo test` 与前端测试验证。 |
| Desktop (Windows) | native-sync | 与 macOS 共用 `apps/desktop/src/notifications.rs` 跨平台 Rust 后台送达确认与 Web 前端，统一覆盖托盘后台送达确认与失焦防误报已读；通过 Rust 单测与跨平台契约检查验证。 |
| iOS | native-sync | 修改 `src/IM/ios/NanoIM/Features/Chat/` 及重新生成 `GeneratedContracts.swift`，补齐 `scenePhase`/遮挡/输入框扣除/逐行可见区已读、话题与 `sync` 送达确认、401 重试、列表清红点不发已读与 `ThreadView` `message.receipts_changed` 实时刷新；通过 iOS 编译与单元测试验证。 |
| Node (macOS / Windows / Linux) | shared | 改动位于跨平台共享运行时包 `packages/personal-assistant`、`packages/dsh-integration`、`packages/cli-runtime`，覆盖话题直答模型消费回执、External CLI `inboxDelivered` 与 `inbox.prepare`（含图片与脱敏）、SingleThread 群聊真实模型消费门控；通过跨包 Vitest 与隔离实栈验证。 |

## 本次审查安排

| 问题 | 能力与阶段 | 共享证据 |
|---|---|---|
| 跨端回执语义、协议兼容性、防误报/漏报与 delta-spec 一致性 | change-code-review（独立审查，含全量与复验） | 隔离环境实测日志、各包单测/集成测试输出、Rust/iOS 编译与测试结果、契约与文件大小门禁输出、最终 diff 与更新后的 current specs |

无新增页面/视觉布局、无新增模型工具或随包内置 Skill 变化，无需 `frontend-experience-review`、`agent-context-review` 或旅程录屏。

## 契约层增量 (delta-spec)

1. **`docs/specs/im/conversations-messages.md`（更新 `Requirement: 真人发送的普通聊天消息提供逐人回执`）**：
   - 明确 Agent「已送达」覆盖普通 Inbox 提醒进入模型上下文（含 DSH 与 External CLI 主引擎）以及话题直接委派直答进入 worker 模型上下文并获有效模型响应；「已读」覆盖模型完整取得正文（含带光栅图/脱敏消息与直答正文进入模型）；SingleThread 群聊同样要求真实模型响应后才推进「已读」。
   - 明确真人「已送达」覆盖实时事件、分页/话题/上下文拉取、离线重连 `sync`/`syncCursor` 同步及桌面后台托盘同步；真人「已读」严格要求消息在前台且获焦/未遮挡窗口的可见区域出现过，仅推送、失焦、被遮挡、长未读落底屏幕上方未露面消息以及列表手动「标为已读」均不推进「已读」（后者仅清读者未读红点）。
   - 明确移除群成员时清理其未送达（`status=0`）回执行，失效或 PA 排除的 Agent 不计入分母；各端主时间线与话题页在收到 `message.receipts_changed` 时实时刷新。
2. **`docs/specs/im/gateway-relay.md`**：
   - 同步说明话题直接委派直答路径与 External CLI 主引擎遵循与普通 Global Inbox 一致的 `sent`/`read` 模型事实推进约束，不跳步遗漏，也不提前把入队或传输 ACK 当作模型送达/读取。
3. **`docs/specs/gateway/global-agent.md`**：
   - 补充话题直接委派直答的持久化顺序与真实模型消费回执约束，以及 External CLI 主引擎 `inbox(read)` 图片加载与脱敏准备提交约束。

## 风险与回退

- **风险 1（iOS / Web 几何可见性边界抖动）**：`IntersectionObserver` / SwiftUI `onGeometryChange` 在快速滚动、键盘弹起或低高度容器下可能偶发漏触发。缓解：除初始观察外，在 `focus`、`visibilitychange`、`scenePhase -> .active`、关闭话题/弹窗时主动复查当前可见元素；队列自动重试并按 message ID 去重。
- **风险 2（旧版客户端兼容）**：旧版 Web / iOS 调用 `POST /read` 不传 `receipt_message_ids` 时须保持兼容，避免升级窗口期旧端无法标已读。缓解：服务端显式区分 `undefined`（沿用旧水印）与 `[]`/数组（严格按可见 ID）。
- **风险 3（External CLI worker 模型输出事件形态差异与并发回复）**：Codex / Claude / Antigravity / ACP 事件流不同，且回复途中可能有新消息到达。缓解：统一在 `LocalWorkers` / `CliWorkers` 监听驱动层已标准化的 assistant delta / tool / turn completion 回调，仅对已确认消费或 `reply_to`/早先已投递（`delivered_at <= replyStartedAt`）消息兜底，绝不误标回复途中新到达的消息。
- **回退方案**：无不可逆服务端数据库 schema 迁移（`message_receipts` 表结构不变，仅 CLI 本地 ledger 新增轻量表），可整体回退本分支代码，无需生产数据迁移。

## Runbook for Reviewer

1. 在 worktree 根目录验证共享契约、生成物与大小门禁：`pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`pnpm typecheck`、`python3 scripts/check_source_size.py`。
2. 运行后端与 Agent 回归：IM 服务端回执/退群/同步/逐条已读测试、`packages/personal-assistant`（话题直答、Inbox、SingleThread）、`packages/dsh-integration`（DSH 直答子会话与 SingleThread 群聊 `providerDelivered`）、`packages/cli-runtime`（`inboxDelivered` 含合批与 `steer`、`host-gateway` `inbox.prepare` 图片与脱敏、CLI worker 消费通知）。
3. 运行 Web/Desktop 前端 Vitest 测试（失焦不标已读、长未读落底仅标可见、向上翻看/跳转标已读、列表清红点不发已读、话题/`syncCursor` 送达确认、失败重试、`message.reconciled` 保留回执、浮层移出成员不残留）与 `apps/desktop` Rust `cargo test`（后台通知流与 sync 非阻塞送达确认）。
4. 运行 iOS 编译与单元测试（`ChatReadReceipts`、`ChatEventProcessor` 话题刷新、`ConversationView` / `ThreadView` 语义）。
5. 运行隔离端到端实测脚本验证 Agent（话题直答 + 普通对照 + 崩溃回退 + CLI 主引擎）与真人（离线重连 + 失焦防误报 + 可见区逐条已读 + 列表清红点 + 退群清理）完整收发链路。
6. 归档前运行 `scripts/docs-check`、`scripts/check_platform_parity.py`、`scripts/check_change_unit_archived.py`。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-contracts-im | 共享契约与 IM 服务端回执语义解耦 | 无 | G1 | `packages/product-contracts`（含 `desktop-http.ts`、`runtime-notification.ts`、`runtime-rpc.ts`）、`apps/im-server`（`/read`、`receipts`、`sync`/`syncCursor`、`removeParticipant`、`trackReceipts`）及生成客户端/Swift/Rust 契约 | [worker] 新旧契约兼容、逐条已读与清红点解耦、离线 `sync`/`syncCursor` 待确认 ID、退群清理、非成员防改写与单测全绿。[reviewer] 核对向后兼容、权限校验与跨端生成物一致。 |
| M2-agent-receipts | Agent 全路径严格模型送达与已读回执 | M1-contracts-im | G2 | `packages/personal-assistant`、`packages/dsh-integration`、`packages/cli-runtime`（话题直答 DSH/CLI 消费、External CLI `inboxDelivered` 合批/`steer` 与 `inbox.prepare` 图片/脱敏、SingleThread 群聊） | [worker] 四类 Agent 缺陷全部修复并补齐单测与隔离实测。[reviewer] 核对崩溃窗口、并发新消息不误标、回退不误报与架构红线。 |
| M3-web-desktop | Web 与 Desktop 真人可见性已读与后台送达 | M1-contracts-im | G2 | `src/IM/frontend/src/`（聚焦+可见区队列、话题/`syncCursor` 送达、列表清红点、reducer/浮层修复）、`apps/desktop/src/notifications.rs` | [worker] 前端 Vitest 与 Rust `cargo test` 覆盖所有误报/漏报场景。[reviewer] 核对失焦/遮挡/重试边界、托盘 401 刷新与 800 行门禁。 |
| M4-ios-sync | iOS 原生回执语义与话题实时刷新 | M1-contracts-im | G2 | `src/IM/ios/NanoIM/Features/Chat/` 与 `GeneratedContracts.swift` | [worker] iOS 前台未遮挡可见区已读、话题/`sync` 送达、401 重试、列表清红点与 `ThreadView` 实时刷新完成并通过编译与单测。[reviewer] 核对五端行为对称。 |
| M5-verify-close | 隔离全链路实测、文档同步与归档交付 | M2-agent-receipts, M3-web-desktop, M4-ios-sync | G3 | 隔离实测、更新 `docs/specs/`、独立代码审查、归档与提交 PR（不合入不部署） | [worker] 全部检查与隔离收发实测通过、current specs 同步、归档检查全绿。[reviewer] 独立代码审查与门禁零阻塞。 |
