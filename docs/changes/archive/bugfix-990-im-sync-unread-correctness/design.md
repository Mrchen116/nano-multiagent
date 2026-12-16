# bugfix-990: IM 实时同步、未读计数与服务端投影正确性专修 — 技术方案

> 对齐: incident.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享协议契约（`packages/product-contracts/src/` & 生成产物）**：
  - `im-chat-frames.ts`：`userResync.frame` 补充 `'cursor_ahead_of_event_store'`。
  - `chat.ts`：`ChatEvent` 的 `message.delta` 载荷补充 `offset?: number`。
  - `im-user-events.ts`：新增状态事件 `conversation.updated`（`{ conversation_id, title }`）；`message.delta` 校验允许可选非负整数 `offset`。
  - 通过 `scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **IM 服务端（`apps/im-server/src/`）**：
  - `gateway.ts`：`replay()` 在 `cursor > top` 时发送 `userResync.frame('cursor_ahead_of_event_store')`（与 `gap_too_large` / `replay_window_expired` 同构，不早退，继续对齐 `b.cursor = top; b.ready = true` 并回放 `contacts.changed` 与 presence）。
  - `message-records.ts`：`appendDelta()` 返回 `{ appended, offset }`（追加前 UTF-16 长度）；抽取事务内辅助 `discardMessageProjectionInTx(db, id, sanitizePreview?)`，对全部参与者修复指向被删消息的 `conversation_participants.last_read_message_id`，并对受未读影响的成员（`p.user_id !== row.sender_user_id || externalPeer === 1`）准确重算 `unread_count`。
  - `chat-streaming.ts`：`message_delta` 写入事件时携带 `offset`。
  - `threads.ts`：`discardThreadUnread()` 在删除话题消息前修复指向被删消息的 `thread_follows.last_read_message_id`。
  - `collaboration.ts`：`cleanupRevokedConversationsInTx()` 复用 `discardMessageProjectionInTx()` 替代手写删消息 SQL，消除主时间线未读回滚遗漏。
  - `notification-projector.ts`：当 `Boolean(conv && !conv.external_source)` 时，非外部会话（含 `direct` 与 `group`）的 `threadRoot` 统一输出 `thread_root_message_id` 与 `?thread=` `target_route`。
  - `messaging.ts`：`PATCH /conversations/:id` 仅改标题时通过 `'conversation-readers'` 广播 `conversation.updated`（覆盖成员与直聊观察者），仅在 `visibility` 变化时广播 `conversation.membership_changed`。
- **Web / Desktop 前端（`src/IM/frontend/src/`）**：
  - `features/chat/chat-types.ts` & `chat-stream-reducer.ts`：`message.delta` 支持可选 `offset`，按偏移幂等合并（含缺口降级追加）并忽略非 `running` 终态消息上的 `message.delta`。
  - `features/notifications/local-unread-feedback.ts` & `features/chat/hooks/use-global-message-toast.ts`：本地未读兜底改为按每会话写入代次（`Map<string, number>`）跟踪，`onRecovery` 仅清理代次未递增的条目；`patchConversationPreview` 按 `inferredThreadUnreadSum` 推导 `main_unread_count`，`permission.request`（含旧流无 hint 分支）同步触发列表刷新；消费 `conversation.updated` 使用前缀匹配 `setQueriesData` / `patchPendingChatReads` 就地更新 `["chat", "conversations"]`、`["chat", "conversation-detail", cid]`（同时命中 4 元组活跃详情与 3 元组 toast 兜底）并失效 `["work-conversation-names"]`；消费 `conversation.read` / `conversation.preference_updated` 亦前缀匹配同步更新 `["chat", "conversation-detail", cid]`（并保留 `is_pinned` 排序不破坏 `use-membership-cache.ts`）。
  - `features/chat/chat-workspace-page.tsx`：`handleSidebarMarkRead` 清理本地未读兜底并失效 `["chat", "conversations"]`、`["chat", "conversation-detail", target.id]`、`["chat", "messages", target.id]`（命中活跃会话时同步清空 `unreadThreads`）；`renameMutation.onSuccess`、`handleSidebarTogglePin`、`handleSidebarToggleMute` 与 `GroupSettings.onPreferenceChange` 直接用返回值前缀更新 `["chat", "conversation-detail", id]` 缓存。
- **iOS 原生端（`src/IM/ios/NanoIM/`）**：
  - `Features/Chat/ChatStore.swift`：在 `consume(_:)` 的 `guard let eventID` 之前消费 `conversation.updated`，就地更新 `conversations[index].title`、当前打开的 `inspectedConversation?.title`（若 `id == chat`）并调用 `persistConversation` 写回本地库，不触发 `verifyAccess`；验证 `resync_required` 恢复行为。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：不引入 DSH import；共享事件类型只在 `packages/product-contracts` 声明并经脚本同步到 iOS `NativeHTTPValidation.js`；不新增 HTTP 端点，不破坏旧版客户端对可选字段的向后兼容。
- **既有测试与契约保护**：
  - `user-stream-runtime.ts` 重连恢复继续保留既有 cursor 语义（满足 `user-stream.test.ts:316, 329, 429`），`message.delta` 幂等通过 `offset` + 终态守卫保证，不依赖跳过 replay。
  - `chat-stream-reducer.test.ts:847-871` 既有测试用默认 `completed` 夹具测试 `message.delta`，启用终态守卫后同步修正该测试夹具为 `delivery_status: "running"`。
  - `local-unread-feedback.test.tsx` 既有契约不变：单次普通列表刷新仍保留本地兜底，仅在 `onRecovery`（权威重连恢复且代次未变）、打开会话、收到 `conversation.read` 或右键「标为已读」时清除。
  - `conversation.membership_changed` 仍严格用于成员增删、群创建/解散与 `visibility` 变更等访问边界变动场景，不削弱撤权安全清理。
  - Desktop Rust 宿主（`apps/desktop/src/notifications.rs:256-290, 1550-1584`）已原生消费 `resync_required` 与 `conversation.updated({ conversation_id, title })`，保持契约字段精确一致。
  - 遵循新建测试文件不超过 400 行的仓内 CI 约束。

### 可复用能力

- `user-stream-runtime.ts:241` 已具备 `reason === "cursor_ahead_of_event_store"` 时的 `replaceCursor(userId, result.maxEventId)` 逻辑；`ChatStore.swift:1033` 已具备 `resync_required` 时重置 `cursor = nil` 并重连的逻辑。
- `gateway.ts:285` 的 `broadcast('conversation-readers', frame)` 已封装 `conversationReaderIds`，可直接覆盖全部合法成员与直聊观察者（`directAgentOwners`）。
- `MessageRecords.discard()` 已有完整的 `listUnread()` 水位线重算逻辑，抽成 `discardMessageProjectionInTx()` 后可直接被 `collaboration.ts` 复用。
- `use-global-message-toast.ts`、`use-membership-cache.ts` 与 `ChatStore.swift` 均已有就地 patch `conversations` 与 `patchPendingChatReads` 机制。

### 相关历史

- `feat-988-multiplatform-chat-ux-polish`：引入了侧栏右键「置顶/静音/标为已读」，暴露了 `handleSidebarMarkRead` 失效旧 key、未清 `localUnreadFeedback` 以及未同步 `conversation-detail` 的联动问题。
- 此前 `bugfix` 系列已为 `user-stream-runtime` 补齐 `cursor_ahead_of_event_store` 客户端处理，本次补齐服务端触发侧形成闭环。

## 架构总览

```mermaid
flowchart LR
  subgraph Contracts["packages/product-contracts"]
    C1["userResync: +cursor_ahead_of_event_store\nchat.ts + im-user-events.ts: message.delta +offset?\n+conversation.updated({conversation_id, title})"]
  end

  subgraph Server["apps/im-server"]
    S1["gateway.replay: cursor > top -> resync_required (不早退)"]
    S2["appendDelta -> UTF-16 offset -> message.delta"]
    S3["discardMessageProjectionInTx + discardThreadUnread\n(共享未读回滚 + last_read_message_id 修复)"]
    S4["notification-projector: conv && !external_source 透传 thread route"]
    S5["PATCH /conversations: 仅改标题 -> broadcast('conversation-readers', conversation.updated)"]
  end

  subgraph Clients["Web / Desktop + iOS"]
    W1["chat-stream-reducer: offset 幂等合并 + 缺口降级 + 终态跳过"]
    W2["local-unread-feedback(代次Map) + use-global-message-toast + chat-workspace-page:\nonRecovery精准清理 / inferredThreadUnreadSum推导 /\nsetQueriesData同步4元组conversation-detail"]
    I1["iOS ChatStore: consume前置处理 conversation.updated\n(更新 conversations + inspectedConversation + SQLite)\n+ NativeHTTPValidation.js 同步"]
  end

  Contracts --> Server
  Contracts --> Clients
  Server --> Clients
```

## 关键决策

1. **`message.delta` 幂等采用服务端 UTF-16 `offset` + 前端终态守卫，缺口场景降级追加不卡死**
   - **理由**：`user-stream-runtime` 在重连时通过 `resume(priorCursor)` 保留了离线事件补齐与 `cursor_ahead_of_event_store` 检测语义；在 `appendDelta` 事务内直接读取追加前的 `String(existing.content ?? '').length` 作为 `offset`（JS UTF-16 长度，避免 SQLite `length()` 在 emoji 代理对上的码点偏差）随事件持久化并下发，并在 `packages/product-contracts/src/chat.ts` 与 `im-user-events.ts` 同步声明 `offset?: number`。
   - **合并规则**：
     - 若目标消息 `m.delivery_status !== 'running'`（已 `completed` / `failed` 终态），直接忽略 `message.delta`；
     - 若 `typeof ev.offset === 'number'`：
       - `m.content.length >= ev.offset + ev.delta_text.length` → 已完全覆盖，幂等跳过；
       - `m.content.length >= ev.offset` → 部分重叠或紧邻衔接，仅追加 `ev.delta_text.slice(m.content.length - ev.offset)`；
       - `m.content.length < ev.offset` → 发生中间缺口，降级追加 `ev.delta_text`（由 `message.completed` 最终权威收敛，避免后续全部 delta 被丢弃导致流式永久停滞）；
     - 若 `ev.offset === undefined`（旧事件/历史单测）保持原有 `m.content + ev.delta_text` 兼容。
   - **iOS**：iOS `ChatStore` 不在本地拼接 `message.delta` 正文（而是触发权威刷新），天然不受双份拼接影响。

2. **`gateway.replay` 在 `cursor > top` 时同构下发 `resync_required(cursor_ahead_of_event_store)` 且不早退**
   - **理由**：`gateway.ts:470` 将判断扩展为 `if (cursor > top || heads.length > 2000 || expired)`，当 `cursor > top` 时发出 `userResync.frame('cursor_ahead_of_event_store')`，**不提前 `return`**，继续执行 L504-517 设置 `b.cursor = top; b.ready = true` 并发送 `contacts.changed`、`node.status_changed` 与 `sendAgentStatuses({kind:'replay'})`。Web `user-stream-runtime.ts:241` 收到后重置 cursor 并复用连接接收后续事件及在线状态补偿，iOS `ChatStore.swift:1033` 收到后清空 cursor 重连。

3. **主时间线与话题丢弃统一走事务内投影回滚 + 悬空 `last_read_message_id` 回退（严格守卫未读扣减对象）**
   - **主时间线**：在 `message-records.ts` 抽取 `discardMessageProjectionInTx(db, id, sanitizePreview?)`，在 `DELETE FROM messages` 前查询 `prevMain = SELECT id, rowid FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND rowid<? ORDER BY rowid DESC LIMIT 1`，删行后遍历该会话全部 `conversation_participants`：
     - **水位线修复（全部成员生效）**：若 `p.last_read_message_id === id`，将 `nextLastRead = prevMain?.id ?? null`；
     - **未读重算（仅 `affectsUnread = p.user_id !== row.sender_user_id || externalPeer === 1` 生效）**：对 `affectsUnread === true` 的成员按 `watermark = p.last_read_message_id === null ? null : p.last_read_message_id === id ? (prevMain ? Number(prevMain.rowid) : Number(row.row_id)) : p.read_row_id` 计算 `nextUnread`（`watermark === null ? Math.max(p.unread_count - 1, 0) : listUnread(db, row.conversation_id, p.user_id, watermark)`）；对非 `affectsUnread` 的发送者本人绝不扣减 `unread_count`；
     - 仅当 `nextLastRead !== p.last_read_message_id || nextUnread !== p.unread_count` 时执行单条 `UPDATE`。
     - `MessageRecords.discard()` 与 `collaboration.ts:cleanupRevokedConversationsInTx()` 共用该函数。
   - **话题时间线**：`threads.ts:discardThreadUnread()` 在删行前查询该话题 `rowid < deleted.rowid` 的上一条存活回复 `prevReply`，除扣减未读外将 `thread_follows.last_read_message_id = id` 回退为 `prevReply?.id ?? null`。

4. **本地未读兜底改为每会话写入代次（`Map<string, number>`），消除 `handleResync` 竞态误清**
   - `local-unread-feedback.ts` 内部将 `Set<string>` 升级为 `Map<string, number>`（记录每会话最后一次 `markLocalUnreadFeedback` 时的单调递增代次）：
     - `markLocalUnreadFeedback(conversationId)` 每次调用递增并写入最新代次（即使该会话已在 Map 中）；
     - 新增 `snapshotLocalUnreadFeedback(): Map<string, number>` 与 `clearLocalUnreadFeedbackIfUnchanged(snapshot: ReadonlyMap<string, number>)`（仅删除当前代次仍等于 `snapshot.get(id)` 的条目，若 `onRecovery` 异步等待期间同会话又来了新实时消息则代次已变、安全保留）。
   - `use-global-message-toast.ts` 的 `onRecovery` 在 `invalidateQueries(["chat", "conversations"])` 前取 `snapshot`，刷新完成后调用 `clearLocalUnreadFeedbackIfUnchanged(snapshot)`。
   - `chat-workspace-page.tsx` 的 `handleSidebarMarkRead` 无论服务端 `unread_count` 是否为 0，在开始/完成时调用 `clearLocalUnreadFeedback(target.id)`，并失效 `["chat", "conversations"]`、`["chat", "conversation-detail", target.id]`、`["chat", "messages", target.id]`；命中当前活跃会话时同步清空本地 `unreadThreads`。

5. **`main_unread_count` 保留既有话题未读回复总条数反推，`permission.request` 双路径刷新列表**
   - `patchConversationPreview` 仅在主时间线事件（`!threadRootId`）触发，不改变话题未读回复总条数。依据 `apps/im-server/src/threads.ts:138-148` 的 `unread_count = main_unread_count + thread_unread_sum` 契约：
     - `const inferredThreadUnreadSum = (item.unread_thread_count ?? 0) === 0 ? 0 : Math.max(0, item.unread_count - item.main_unread_count);`
     - 当 `typeof explicitUnread === 'number'` 时：`nextMainUnread = explicitUnread === 0 ? 0 : Math.max(0, explicitUnread - inferredThreadUnreadSum)`；
     - 仅当 `explicitUnread === undefined`（旧流无 hint）时回退 `markUnread ? item.main_unread_count + 1 : item.main_unread_count`。
   - `use-global-message-toast.ts` 在 `hint` 分支与旧流无 `hint` 分支均对 `event.eventType === "permission.request"` 触发列表刷新（话题内走 `scheduleChatList`，主时间线 `invalidateQueries(["chat", "conversations"])`）。

6. **仅改标题经 `'conversation-readers'` 广播 `conversation.updated`，Web 用前缀 `setQueriesData` 同步 4 元组详情，iOS 同步 `inspectedConversation`**
   - `packages/product-contracts/src/im-user-events.ts` 在 `stateEvents` 中新增 `'conversation.updated': conversation.extend({ title: id })`。
   - `apps/im-server/src/messaging.ts` 的 `PATCH /im/v1/conversations/:id`：
     - `b.visibility !== undefined` 时继续调用 `s.membership(id, s.members(id).map(u => u.id))`；
     - 仅 `b.title !== undefined`（`b.visibility === undefined`）时调用 `ctx.gateway.broadcast('conversation-readers', { op: "event", event_type: "conversation.updated", conversation_id: id, data: { conversation_id: id, title: updated.title } })`。
   - **Web 端**：
     - `use-global-message-toast.ts` 消费 `conversation.updated`：就地更新 `["chat", "conversations"]`（含 `patchPendingChatReads`），用前缀匹配 `queryClient.setQueriesData<Conversation>({ queryKey: ["chat", "conversation-detail", cid] }, ...)` + `patchPendingChatReads(queryClient, { queryKey: ["chat", "conversation-detail", cid] }, ...)` 同步 4 元组活跃详情与 3 元组 toast 兜底，并失效 `["work-conversation-names"]`；
     - `use-global-message-toast.ts` 消费 `conversation.read` / `conversation.preference_updated` 同步用前缀匹配更新 `["chat", "conversation-detail", cid]`（并注意不在 `conversation.preference_updated` 中破坏 `use-membership-cache.ts` 的置顶排序）；
     - `chat-workspace-page.tsx` 的 `renameMutation.onSuccess(updated)`、`handleSidebarTogglePin`、`handleSidebarToggleMute` 与 `GroupSettings.onPreferenceChange` 直接复用接口返回的 `updated` 对象调用 `setQueriesData<Conversation>({ queryKey: ["chat", "conversation-detail", updated.id] }, ...)` 更新详情缓存。
   - **iOS 端**：
     - `ChatStore.swift` 在 `consume(_:)` 的 L1753 `guard let eventID` 之前消费 `conversation.updated`：若 `conversations` 命中该会话则就地更新 `title` 并 `persistConversation`；若 `inspectedConversation?.id == chat` 则同步就地更新 `inspectedConversation?.title = title`，绝不触发 `verifyAccess`。

7. **1v1 话题通知路由严格判空非外部会话**
   - `notification-projector.ts` L332 与 L376 统一使用 `const tracksThread = Boolean(threadRoot && conv && !conv.external_source);` 控制 `targetRoute` 的 `?thread=` 参数与 `baseFields.thread_root_message_id`。

## 接口与数据流

### `message.delta` 断线重连幂等合并时序

```mermaid
sequenceDiagram
  participant Node as Node / Agent
  participant IM as IM Server (SQLite + Gateway)
  participant Web as Web Client (user-stream + reducer)

  Note over Web: 断线前 cursor=10, content="Hello"
  Node->>IM: message_delta(" world", key=k2)
  IM->>IM: appendDelta -> offset=5, content="Hello world" (event 11)
  Web->>IM: 重连: GET /sync (maxEventId=11) + GET /messages
  IM-->>Web: REST 快照 content="Hello world"
  Web->>IM: WS resume(after_event_id=10)
  IM-->>Web: replay event 11: message.delta(delta_text=" world", offset=5)
  Web->>Web: content.length(11) >= offset(5)+6 -> 幂等跳过
  Node->>IM: message_delta("!", key=k3)
  IM->>IM: appendDelta -> offset=11, content="Hello world!" (event 12)
  IM-->>Web: live event 12: message.delta(delta_text="!", offset=11)
  Web->>Web: content.length(11) == offset(11) -> 追加 "!" -> "Hello world!"
```

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 修改 `chat-stream-reducer.ts`、`local-unread-feedback.ts`、`use-global-message-toast.ts`、`chat-workspace-page.tsx`，修复 `message.delta` 幂等合并、代次本地未读恢复/标已读清理、`main_unread_count` 推导、`conversation.updated` 就地改名与 4 元组 `conversation-detail` 同步；由 M1 Vitest + 隔离实栈旅程验证 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend/src/` 全部修复，且 Rust 原生宿主 `apps/desktop/src/notifications.rs` 已原生支持 `resync_required` 与 `conversation.updated({ conversation_id, title })`，无需宿主原生改动 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 复用前端修复与既有 Rust 宿主处理 |
| `iOS` | `native-sync` | `ChatStore.swift` 在无 `event_id` 守卫前消费 `conversation.updated` 同步更新 `conversations`、`inspectedConversation` 与本地库标题，同步重新生成 `NativeHTTPValidation.js`，并在 `ChatConversationPreferenceTests.swift` 覆盖 `conversation.updated` 与 `resync_required` 回归；`message.delta` 拼接由服务端刷新驱动无需本地 delta 合并 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次不修改 `apps/node` 协议发送端（`offset` 由 IM 服务端在 `appendDelta` 内权威计算），节点三系统零改动 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1 · 代码正确性与契约审查 | 1. 9 项 P1/P2 缺陷是否在契约、服务端、Web 与 iOS 闭环修复且无回归；2. `packages/product-contracts`（含 `chat.ts`）与 `NativeHTTPValidation.js` 是否一致；3. delta-spec 与最终实现一致 | `change-code-review`（Gate 4） | 阅读全部 diff 与 delta-spec，核验 `product-contracts` / `im-server` / Web Vitest / iOS `build.sh unit-test` / `docs-check` / `check_platform_parity` / CI 契约单测真实运行输出 |
| Group 2 · 跨组件真实产品旅程审查 | 1. 真实 `im-server` + 真实 Chromium 下，在线查看会话期间对端仅改群名时是否就地刷新顶栏与侧栏标题且无权限复核遮罩/时间线重置；2. 侧栏右键「标为已读」与置顶/静音是否实时同步当前会话详情与设置抽屉并彻底清除本地未读红点；3. 非外部 1v1 单聊话题回复通知点击是否直达 `?thread=` 面板 | `product-journey-review`（Gate 4） | 基于 `./scripts/e2e-up.sh` 隔离实例与真实 Playwright/Chromium 驱动完整跨组件旅程并检查实时 WS 帧、页面状态与关键旅程录屏（待独立审查者完成观察并收口后再执行 `./scripts/e2e-down.sh`） |

**关键旅程录屏**: 交付 1 段隔离实栈桌面端 `1440×900` 关键旅程录屏（保存至 `~/.cache/nano-evidence/journeys/bugfix-990-im-sync-unread-correctness/01-sync-unread-journey.mp4`），覆盖「在线改群名不中断阅读与标题就地同步 → 侧栏标为已读/偏好同步详情抽屉 → 非外部 1v1 话题通知点击直达话题栏」连续路径；iOS 原生端通过真模拟器的 `build.sh unit-test` 确定性覆盖 `conversation.updated` 与 `resync_required` 状态机。

## 契约层增量 (delta-spec)

- `im/conversations-messages`: [specs/im/conversations-messages.md](specs/im/conversations-messages.md) — 增补 `cursor_ahead_of_event_store` 重建触发、`message.delta` `offset` 幂等、丢弃消息回滚未读与修复 `last_read_message_id`、1v1 话题通知路由及 `conversation.updated` 轻量改名事件。
- `im/web-chat-ux`: [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md) — 增补 Web 重连与侧栏标已读清理本地未读兜底、`main_unread_count` 权威推导及改名/偏好缓存同步。
- `im/ios-client`: [specs/im/ios-client.md](specs/im/ios-client.md) — 增补 iOS 就地处理 `conversation.updated` 保持阅读连续性。

## 风险与回退

- **旧客户端兼容性**：`message.delta.offset` 为可选字段，旧客户端忽略未知字段；`conversation.updated` 为新增非持久状态事件，旧客户端对未知事件保持安全忽略，Desktop Rust 宿主已原生支持。
- **回退方案**：单 PR 可完整 `git revert`；无 DB schema 迁移，零数据格式回退成本。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E IM Server + Web Frontend（worktree 独占端口与数据目录） | `./scripts/e2e-down.sh`（在 `.worktrees/bugfix-990-im-sync-unread-correctness` 内执行；待所有依赖该现场的独立审查者收口后回收） | `./scripts/e2e-up.sh`（由脚本分配隔离端口并输出 `.e2e-ports.env`） | `curl -sf http://127.0.0.1:<im_port>/health` 返回 200 且浏览器可打开 Web 入口 |

**Review 驱动方式**:
1. 自动化测试：`pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/im-server test`、`pnpm --dir src/IM/frontend test -- --run`、`./src/IM/ios/scripts/build.sh unit-test`
2. 仓内门禁：`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`、`pytest tests/contract/test_ci_change_scope_contract.py`
3. 跨组件实栈旅程（Group 2）：在活着的隔离 worktree 实例上通过真实浏览器核验在线改群名就地同步、侧栏标已读与偏好联动详情面板、非外部 1v1 话题通知点击直达 `?thread=`，并复核录屏产物。

**验收前置**: 本机已安装 Node/pnpm、Playwright Chromium 与 Xcode iOS Simulator 环境，隔离端口与临时运行目录均由 `scripts/e2e-up.sh` 自动隔离创建并在收口后由 `scripts/e2e-down.sh` 回收。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-sync-unread-correctness` | 契约、服务端、Web 与 iOS 实时同步及未读正确性闭环修复 | 无 | - | `packages/product-contracts/src/`、`apps/im-server/src/`、`src/IM/frontend/src/`、`src/IM/ios/NanoIM/` 及对应测试 | `[reviewer]` 9 项 P1/P2 缺陷全部闭环且无新回归，五端矩阵与 delta-spec 一致，隔离实栈下在线改群名不中断阅读、侧栏标已读/偏好同步详情抽屉、1v1 话题通知直达 `?thread=` 全部验证通过；`[worker]` 每项缺陷先有可复现失败单测再变绿，`product-contracts` / `im-server` / Web Vitest / iOS `unit-test` / `NativeHTTPValidation.js` 同步、隔离实栈旅程录屏与仓内门禁全绿 |
