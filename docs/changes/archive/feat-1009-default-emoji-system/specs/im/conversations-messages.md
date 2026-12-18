# Delta Spec: IM - Conversations and Messages

> Target: `docs/specs/im/conversations-messages.md`

## ADDED Requirements

### Requirement: 内置默认贴纸消息仅限真人发送并同步支持引用、话题、fork、预览与搜索

IM SHALL 支持来自内置官方默认贴纸目录的结构化贴纸消息（`sticker: { pack_id, sticker_id }`）。贴纸消息仅限真人用户身份在可写会话或话题中发送；Gateway 或 Agent 身份提交贴纸消息 MUST 被明确拒绝（403），未知贴纸或夹带正文/附件/卡片的非法贴纸请求 MUST 返回 422，相同幂等键提交不同贴纸 MUST 触发 409 冲突。已持久化的贴纸消息在历史分页（含摘要视图）、实时流、话题回复与摘要、引用回复、会话 fork、消息引用预览卡片与会话列表预览（含 `last_message_sticker` 与可读预览兜底，以及撤回 Agent 临时气泡后不清空前序贴纸预览）中保持完整；桌面已读历史复核对纯贴纸消息投影可读贴纸文本而不跳过条目；全文检索与字面回退检索均可按贴纸中英文名称或关键词命中并返回可读片段。

#### Scenario: 真人发送合法官方贴纸并完整同步历史、引用、话题、预览与搜索
- **GIVEN** 真人用户是可写单聊或群聊的成员
- **WHEN** 用户在主时间线或群话题发送一枚官方目录中的默认贴纸（可携带 `reply_to_message_id`）
- **THEN** IM 持久化该贴纸消息并实时推送给有权限的会话成员，历史读取（含摘要视图）、话题读取与摘要、fork 与消息引用预览卡片均保留 `sticker` 信息，桌面已读历史复核保留可读贴纸文本
- **AND** 会话列表返回 `last_message_sticker` 与可读预览兜底（即使随后有 Agent 静默撤回临时气泡也不清空），全文检索与单字回退检索均可命中该贴纸消息并返回非空可读片段

#### Scenario: 非真人发送贴纸、非法负载或幂等冲突被拒绝
- **WHEN** Gateway 或 Agent 身份向消息接口提交 `sticker` 字段，或任意调用方提交不在内置目录中的 `sticker`、同时携带正文/附件的贴纸请求，或以同一 `Idempotency-Key` 提交另一枚不同贴纸
- **THEN** 非真人贴纸提交返回 403 且不入库；非法目录 ID 或混合负载返回 422 且不入库；同幂等键不同贴纸返回 409
