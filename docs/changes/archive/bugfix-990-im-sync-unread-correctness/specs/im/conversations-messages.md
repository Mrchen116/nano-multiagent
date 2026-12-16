# Delta Spec: im/conversations-messages

## Target

- Canonical spec: `docs/specs/im/conversations-messages.md`

## ADDED Requirements

### Requirement: 实时流事件同步在游标超前、流式增量重放与轻量改名时保持幂等与连贯

IM 服务端与客户端在 `/im/ws/user` 上执行游标恢复与事件投递时，须保证游标异常可自愈、流式增量可幂等合并，且纯标题修改不触发成员权限重构。

#### Scenario: 客户端游标超前于事件存储时下发 `cursor_ahead_of_event_store`
- **GIVEN** 客户端发送 `resume(after_event_id)` 且 `after_event_id` 大于服务端 `conversation_events` 的 `MAX(event_id)`
- **WHEN** 服务端执行 `replay`
- **THEN** 服务端立即下发 `op: "resync_required", reason: "cursor_ahead_of_event_store"` 并将连接游标对齐至当前 `MAX(event_id)`，客户端经 `/im/v1/sync` 重置游标后继续正常消费后续实时事件

#### Scenario: `message.delta` 携带追加前字符偏移以支持重连与快照幂等合并
- **GIVEN** 一条 `running` Agent 消息在服务端追加文本增量
- **WHEN** 服务端持久化并广播 `message.delta`
- **THEN** 事件携带追加前正文的 UTF-16 字符偏移 `offset`；客户端在 REST 快照已覆盖该区间或消息已进入 `completed`/`failed` 终态时幂等跳过，部分重叠时仅追加未覆盖尾部，不产生重复正文

#### Scenario: 仅修改会话标题广播轻量 `conversation.updated`
- **GIVEN** 成员通过 `PATCH /im/v1/conversations/:id` 仅修改 `title`（未改变 `visibility`）
- **WHEN** 服务端更新成功并广播实时事件
- **THEN** 服务端向该会话的全部合法读取者（成员与直聊观察者）广播 `conversation.updated`（含 `conversation_id` 与新 `title`）而非 `conversation.membership_changed`，在线浏览者就地刷新标题且不重建时间线；在 `PATCH /im/v1/conversations/:id` 中仅当提交 `visibility` 变更时继续广播 `conversation.membership_changed`

### Requirement: 丢弃临时消息与撤销清理原子回滚未读计数并修复悬空已读水位线

无论由 `message_discarded` 还是由协作范围收缩/移出群触发的空运行消息清理，服务端删除消息行时均须保持未读计数与 `last_read_message_id` 一致性。

#### Scenario: 协作范围变更或移出群删除运行中空主消息后回滚未读计数
- **GIVEN** 一条 `running` 空占位主消息在协作范围收缩或移出群时被 `cleanupRevokedConversationsInTx` 删除
- **WHEN** 事务提交后查询其他成员的会话未读数
- **THEN** `conversation_participants.unread_count` 准确回滚，不残留永久幽灵未读

#### Scenario: 删除恰好被 `last_read_message_id` 引用的消息时不留下悬空水位线
- **GIVEN** 某成员的 `conversation_participants.last_read_message_id` 或 `thread_follows.last_read_message_id` 恰好指向被丢弃的消息
- **WHEN** 该消息被删除且后续客户端上报更早的消息为已读
- **THEN** 删除事务同步将 `last_read_message_id` 回退至该时间线/话题内前一条存活消息（无前一条时为 `NULL`），后续旧消息 ID 不得让已读水位线倒退

### Requirement: 非外部 1v1 单聊话题回复通知携带话题直达路由

非外部 1v1 单聊与群聊在话题通知投影上保持一致，点击通知可直接打开对应话题栏。

#### Scenario: 非外部 1v1 单聊话题回复生成带 `?thread=` 的 `notification_hint`
- **GIVEN** 非外部 1v1 单聊内一条话题收到新回复
- **WHEN** 服务端生成该事件的 `notification_hint`
- **THEN** `notification_hint` 包含 `thread_root_message_id` 且 `target_route` 为 `/chat/<conversation_id>?thread=<thread_root_message_id>`
