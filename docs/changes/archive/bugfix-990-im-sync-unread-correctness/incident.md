# bugfix-990: IM 实时同步、未读计数与服务端投影正确性专修

## Relations

- Related: `bugfix-987-web-composer-mention`, `feat-988-multiplatform-chat-ux-polish`

## 原始报告

- 用户请求：
  - 「然后再看看是不是有一些周边还出现bug的，成体系的检查下我的IM」
  - 「符合商业IM的常识，或者直接是bug的东西不用对齐。ABC三批中哪些要对齐的，跟我对齐」
  - 「进只读态直接清空草稿。」（对应后续批次 B/C 规则；本 unit 聚焦 0 歧义的批次 A 高危同步与未读/已读正确性缺陷）

## 澄清记录

- Q1: 批次 A（实时同步、未读/已读与 IM 服务端投影正确性）是否存在产品策略分歧需要前置对齐？
  A: 全部为客观正确性 Bug，符合商业 IM 既定契约，无需额外产品对齐，按标准直接修复。

## 现象与复现

在最新 `develop`（`f7aae9bb1`）全栈体检中，定位到 9 项高危 IM 同步、未读计数与元数据广播缺陷（5 个 P1 + 4 个 P2）：

1. **[P1] 断线重连 `message.delta` 回放重复拼接流式回复正文**
   - 复现：正在接收 Agent 流式回复时网络闪断，断线期间服务端收到新 delta 并写入 `messages.content` 与 `conversation_events`；重连后 `user-stream-runtime` 先走 REST 拉取已含增量文本的快照，再发 `resume(after_event_id)` 回放历史 `message.delta`，前端 `chat-stream-reducer` 无偏移/去重校验直接 `m.content + ev.delta_text`，流式气泡出现双份重复正文（直到 `message.completed` 才覆盖）；或消息已终态后仍被陈旧 `message.delta` 污染。
2. **[P1] 客户端 cursor 超前于服务端 `MAX(event_id)` 后永久静默丢弃全部新实时事件**
   - 复现：本地持久化的 `cursor` 大于服务端 `conversation_events` 当前 `MAX(event_id)`（如服务端重建库、切回旧快照或开发/恢复场景）时，连接发 `resume(cursor)`；`gateway.ts` 未发送 `resync_required(reason: "cursor_ahead_of_event_store")`，客户端 `user-stream-runtime` 将所有 `eventId <= cursor` 静默丢弃，实时通道永久失效。
3. **[P1] 跨端已读 + `locallyUnreadConversationIds` 产生清不掉的幽灵未读 `1`**
   - 复现：A 设备在非活跃会话收到新消息后标记 `locallyUnreadConversationIds`，随后 A 断网/后台期间 B 设备已读该会话（`conversation.read` 不落 `conversation_events`）；A 重连恢复时服务端权威返回 `unread_count: 0, main_unread_count: 0, unread_thread_count: 0`，但 `use-global-message-toast.ts` 的 `onRecovery` 未清理恢复前本地未读兜底，侧栏仍显示红点 `1`；右键「标为已读」调用 `markConversationAllRead` 因 `main_unread_count === 0 && unread_thread_count === 0` 跳过接口且 `handleSidebarMarkRead` 未调用 `clearLocalUnreadFeedback(target.id)`，幽灵 `1` 永远清不掉。
4. **[P1] Agent 隐私变更或移出群时删除运行中空消息未回滚 `unread_count`**
   - 复现：Agent 正在回复（空占位 `delivery_status='running'` 主消息，已使其他成员 `unread_count + 1`），此时调整 Agent 协作范围（如改私有/项目受限）或将其移出群；`collaboration.ts:cleanupRevokedConversationsInTx` 删除空消息并回滚摘要，但遗漏回滚 `conversation_participants.unread_count`，留下服务端永久幽灵未读。
5. **[P1] 丢弃临时消息留下悬空 `last_read_message_id`，后续上报已读可把水位线倒退**
   - 复现：`MessageRecords.discard()` 删除一条恰好作为某成员 `conversation_participants.last_read_message_id`（或 `thread_follows.last_read_message_id`）的消息后，未将该字段回退到前一条仍存在的消息；后续 `markConversationRead` / `markThreadRead` 的 `coalesce((SELECT rowid FROM messages WHERE id=last_read_message_id), 0)` 退化为 `0`，允许旧消息 ID 倒退已读水位线并重新产生虚假未读。
6. **[P2] 单聊（1v1）话题回复通知丢失 `thread_root_message_id` 与 `?thread=` 路由**
   - 复现：非外部 1v1 私聊内发送话题回复，`notification-projector.ts` 硬编码仅 `convType === 'group'` 才附加 `thread_root_message_id` 和 `?thread=` 路由，导致 Web / Desktop / iOS 点击 1v1 话题通知只跳主聊天不开话题栏。
7. **[P2] `patchConversationPreview` 在 `permission.request` / `message.completed` 上双重递增 `main_unread_count`**
   - 复现：非活跃会话已有未读 Agent 主消息（`unread_count: 1, main_unread_count: 1`），随后同一条消息触发 `permission.request` 或 `message.completed`（服务端 `hint.conversation_unread` 仍为 `1`）；前端仍无条件 `item.main_unread_count + 1` 变成 `2`（超过总 `unread_count`），且 `permission.request` 未触发会话列表刷新。
8. **[P2] 仅修改会话/群聊标题时广播 `conversation.membership_changed`，导致所有在线成员重建消息流**
   - 复现：成员修改群名或私聊名（`b.title !== undefined && b.visibility === undefined`），服务端调用 `s.membership(...)` 广播 `conversation.membership_changed`，强制所有在线浏览该会话的 Web/iOS 客户端进入成员权限复核遮罩、清掉预览缓存与滚动上下文。
9. **[P2] Web 侧栏「标为已读」失效了不存在的 query key，且侧栏/群设置 Pin/Mute 未同步 `conversation-detail` 缓存**
   - 复现：`handleSidebarMarkRead` 失效了项目中并不存在的 `["chat", "unread-threads", target.id]`，未同步刷新 `["chat", "messages", target.id]` 与活跃会话 `unreadThreads`；侧栏与群设置改置顶/静音以及 `conversation.preference_updated` / `conversation.read` 未同步更新 `["chat", "conversation-detail", id]` 缓存。

## 影响范围

- **影响对象**：全部 IM 服务端部署与 Web / Desktop / iOS 客户端。
- **严重度**：P1 数据/状态正确性缺陷（流式回复双份乱码、实时通道静默失效、跨端/撤销后的永久幽灵未读、已读水位线倒退）+ P2 通知路由与缓存一致性缺陷。
- **数据损坏**：服务端悬空 `last_read_message_id` 与未回滚 `unread_count` 会持久化到 SQLite；其余为运行时投影/事件通道错误。

## 根因分析（RCA）

1. **`message.delta` 缺少位置偏移契约且 reducer 未防终态/重叠拼接**：服务端只在 DB 侧按 `idempotency_key` 去重，下发给客户端的 `message.delta` 未携带追加前的字符偏移 `offset`，客户端又在 REST 恢复与 WS replay 交叠时盲目字符串拼接。
2. **`gateway.replay` 漏判 `cursor > top`**：客户端 `user-stream-runtime` 与 `user-stream.test.ts` 已实现 `resync_required(reason: "cursor_ahead_of_event_store")`，但共享契约 `userResync.frame` 与服务端 `gateway.replay` 未发出该原因。
3. **本地未读兜底缺少恢复收口与主动已读清理**：`locallyUnreadConversationIds` 只在打开会话或收到实时 `conversation.read` 时清除，忽略了离线重连权威恢复和侧栏「标为已读」入口。
4. **丢弃消息的 SQL 逻辑在 `message-records.ts` 与 `collaboration.ts` 重复手写**：`collaboration.ts` 漏写了主时间线未读回滚；两处（以及 `threads.ts:discardThreadUnread`）都遗漏了把指向被删消息的 `last_read_message_id` 安全回退到前一条存活消息。
5. **1v1 话题支持上线后 `notification-projector.ts` 未同步放开 `convType === 'group'` 守卫**。
6. **`patchConversationPreview` 未利用服务端权威 `explicitUnread` 与 `unread_thread_count` 反推 `main_unread_count`**。
7. **标题修改与权限/成员变更复用了同一个重型事件 `conversation.membership_changed`**，缺少轻量的元数据更新事件 `conversation.updated`。
8. **侧栏快捷动作与详情缓存 query key 漂移**：`["chat", "unread-threads", id]` 已不再作为独立 query 使用，且详情缓存 `["chat", "conversation-detail", id]` 未随偏好/已读更新同步。

## 修复方向

- **共享契约（`packages/product-contracts`）**：
  - `userResync.frame` 支持 `'cursor_ahead_of_event_store'`；
  - `message.delta` 支持可选非负整数 `offset`（追加前 UTF-16 字符长度）；
  - 新增 `conversation.updated` 状态事件（`{ conversation_id, title }`）并重新生成 iOS `NativeHTTPValidation.js`。
- **IM 服务端（`apps/im-server`）**：
  - `gateway.replay` 在 `cursor > top` 时发出 `userResync.frame('cursor_ahead_of_event_store')`；
  - `MessageRecords.appendDelta` 原子返回追加前 `offset` 并随 `message.delta` 下发；
  - 抽取统一的事务内丢弃投影函数 `discardMessageProjectionInTx`（供 `MessageRecords.discard` 与 `collaboration.ts:cleanupRevokedConversationsInTx` 共用），并同步在 `discardThreadUnread` 中回退悬空 `last_read_message_id`；
  - `notification-projector.ts` 对非外部会话（含 1v1 与群聊）统一透传 `thread_root_message_id` 与 `?thread=` 路由；
  - `messaging.ts` 仅修改标题时广播 `conversation.updated`，仅在 `visibility` 变化时广播 `conversation.membership_changed`。
- **Web / Desktop 前端（`src/IM/frontend`）**：
  - `chat-stream-reducer.ts` 按 `offset` 幂等合并 `message.delta`（已覆盖直接跳过、部分重叠仅追加尾部），且忽略已终态（`completed`/`failed`）消息的 `message.delta`；
  - `use-global-message-toast.ts`：`onRecovery` 按每会话代次快照精准清理恢复前的本地未读兜底；`patchConversationPreview` 保留既有话题未读回复总条数（`inferredThreadUnreadSum = (item.unread_thread_count ?? 0) === 0 ? 0 : Math.max(0, item.unread_count - item.main_unread_count)`）并以 `max(0, explicitUnread - inferredThreadUnreadSum)` 推导 `main_unread_count`，在 `permission.request` 时同步刷新会话列表；处理 `conversation.updated` 就地更新列表、详情缓存（含 4 元组活跃详情与 3 元组 toast 兜底）及 `["work-conversation-names"]`，并在 `conversation.read`/`conversation.preference_updated` 时前缀匹配同步更新 `conversation-detail`；
  - `chat-workspace-page.tsx`：`handleSidebarMarkRead` 清理本地未读兜底并刷新 `["chat", "conversations"]`、`["chat", "conversation-detail", id]`、`["chat", "messages", id]` 及活跃会话 `unreadThreads`；`renameMutation` 及侧栏/`GroupSettings` 的 Pin/Mute 同步更新 `conversation-detail` 缓存。
- **iOS 原生端（`src/IM/ios`）**：
  - `ChatStore.swift` 在 `consume(_:)` 无 `event_id` 守卫之前消费 `conversation.updated`，就地更新内存 `conversations`、当前打开的 `inspectedConversation?.title` 与本地库标题（不触发 `verifyAccess` 或中断当前阅读），保持与 Web 一致；`resync_required` 已有自动重置游标重连逻辑，补充对应回归单测。

## 验收标准

### Requirement: 实时流重连与游标超前恢复保持幂等无重复、无静默丢事件
#### Scenario: 重连快照与 `message.delta` 回放交叠时不重复拼接正文
- **GIVEN** 一条 `running` Agent 消息已通过 REST 快照加载了部分或全部增量正文
- **WHEN** 同一批或部分重叠的 `message.delta` 事件经 WS 回放或重投到达前端
- **THEN** 气泡正文按 `offset` 幂等合并，不出现任何重复字符；对已 `completed`/`failed` 消息的迟到 `message.delta` 忽略不变

#### Scenario: 客户端游标超前于服务端事件库时触发显式重建
- **GIVEN** 客户端发出的 `resume(after_event_id)` 大于服务端 `MAX(event_id)`
- **WHEN** 服务端处理该 `resume`
- **THEN** 服务端下发 `resync_required(reason: "cursor_ahead_of_event_store")`，客户端将游标重置为权威 `maxEventId` 并正常接收后续新事件

### Requirement: 服务端与客户端未读计数及已读水位线在撤销、丢弃与跨端已读后保持准确
#### Scenario: 跨端已读后重连或侧栏标为已读彻底清除本地未读红点
- **GIVEN** A 端非活跃会话收到新消息记了本地未读兜底，随后 B 端已读该会话或用户在 A 端右键「标为已读」
- **WHEN** A 端恢复连接或点击侧栏「标为已读」
- **THEN** 本地未读兜底被清除，侧栏不再残留无法消除的未读 `1`，且对应会话详情/消息/活跃未读话题状态同步更新

#### Scenario: 协作范围收缩/移出群清理空占位消息及 `discard` 不遗留幽灵未读或悬空已读水位线
- **GIVEN** 一条 `running` 空占位主消息被 `cleanupRevokedConversationsInTx` 或 `MessageRecords.discard()` 删除，或某成员 `last_read_message_id`（含主消息与话题消息）恰好指向被删消息
- **WHEN** 服务端事务提交后查询成员未读数或再次上报旧消息为已读
- **THEN** `unread_count` 准确回滚至删除前状态，且 `last_read_message_id` 安全回退至前一条存活消息，后续旧消息 ID 无法让已读水位线倒退

#### Scenario: `permission.request` 与 `message.completed` 不虚高 `main_unread_count`
- **GIVEN** 非活跃会话已有 `unread_count: 1, main_unread_count: 1, unread_thread_count: 0`
- **WHEN** 同一消息的 `permission.request` 或 `message.completed` 携带 `conversation_unread: 1` 到达
- **THEN** `main_unread_count` 保持 `1` 而不被错误累加为 `2`

### Requirement: 1v1 话题通知路由与会话改名体验不退化
#### Scenario: 非外部 1v1 单聊话题回复通知携带话题路由
- **GIVEN** 非外部 1v1 单聊内某话题收到新回复
- **WHEN** 服务端生成 `notification_hint`
- **THEN** 提示包含 `thread_root_message_id` 与 `/chat/<id>?thread=<root>` 的 `target_route`，点击可直达该话题

#### Scenario: 仅修改会话标题就地同步，不打断在线成员浏览
- **GIVEN** 在线成员正在浏览某群聊或私聊
- **WHEN** 有人仅修改会话标题（未改可见性或成员）
- **THEN** 服务端广播 `conversation.updated` 而非 `conversation.membership_changed`，Web 与 iOS 就地更新标题且不触发权限复核遮罩或重置消息流
