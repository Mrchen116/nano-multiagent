## ADDED Requirements

### Requirement: 主时间线与话题首屏查询暴露查看者权威首次未读标识并支持已读回执解耦

主时间线首屏历史读取（`GET /im/v1/conversations/:id/messages` 不带 `before_message_id`）与话题首屏读取（`GET /im/v1/conversations/:id/threads/:root_id` 不带 `before` 且不带 `from_cursor`）SHALL 为已认证的真人成员暴露个人已读水位线（`viewer_last_read_message_id`）与权威首条未读消息标识（`first_unread_message_id`），并在 `POST /im/v1/conversations/:id/read` 兼容可选 `receipt_message_ids` 参数，以支撑多端打开有未读会话或话题时精准停在第一条未读顶部，且个人未读收敛不误改未露面消息的对外已读回执（`message_receipts`）。

#### Scenario: 存在未读时返回精确首条未读消息 ID 并正确处理空水位线
- **GIVEN** 真人成员在某会话主时间线（按纯主时间线未读数 `main_unread_count > 0` 门控，不与话题未读混淆）或某已关注话题中存在 1 条及以上未读消息（含普通会话、外部影子会话对端入站消息以及新入群成员 `last_read_message_id IS NULL` 场景）
- **WHEN** 客户端发起该会话主时间线或话题的首屏读取请求
- **THEN** 响应返回精确的 `first_unread_message_id`（主时间线在水位线非空时取水位线后最早合格主消息，水位线为空时按合格主消息倒序取第 `main_unread_count` 条；话题按 `thread_deliveries.unread=1` 最早一条计算）及 `viewer_last_read_message_id`
- **AND** 当查看者无主未读（即便存在未读话题）、未关注该群话题、或为只读观察者/非成员时，`first_unread_message_id` 返回 `null`
- **AND** 客户端调用 `POST /conversations/:id/read` 显式传入 `receipt_message_ids: []` 时仅推进个人未读水位线而不更新 `message_receipts`；旧客户端省略该字段时保持既有行为
