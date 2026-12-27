# Delta Spec: IM - Conversations & Messages

> Target: `docs/specs/im/conversations-messages.md`
> Change Unit: `bugfix-1029`

## MODIFIED Requirements

### Requirement: 聊天附件支持复用原消息话题的七类结构化锚点批注、原子批量提交与消息局部摘录引用

IM 消息协议与中心存储 SHALL 同时支持可选局部引用摘录 `reply_quoted_text`（上限 1200 个 UTF-16 代码单元，冻结写入 `reply_to.quoted_text` 并纳入幂等指纹与 `forkConversation` 保留）与针对非外部原生会话 IM 附件的结构化锚点批注（单条 `attachment_annotation` 或原子多条 `attachment_annotations[]`，复用 `attachment_annotation_json` 存储且零表结构迁移）；批注严格复用原附件所在宿主消息的话题（首次批注主消息附件自动创建以该主消息为根的话题，批注话题回复内附件则复用同一宿主话题，严禁创建嵌套话题），并按宿主消息作者身份在既有协作范围内自动寻址与恢复关注。顶层 `content` 为空的批量批注消息在话题摘要、`threadRelayMetadata`、引用回复 `reply_to.content`、消息链接预览 `content_excerpt`、历史回读投影及全文/字面消息检索中均自动回退或索引其结构化批注可读文本。

#### Scenario: 局部引用摘录持久化、防孤立与幂等冲突校验
- **GIVEN** 成员在可写会话（主聊天或话题内）针对一条可回复消息选中部分片段发起引用回复
- **WHEN** 客户端携带 `reply_to_message_id` 与 `reply_quoted_text`（上限 1200 个 UTF-16 代码单元）提交消息，或误携带孤立 `reply_quoted_text`、与 `interaction_reply` 混用、或复用同一 `Idempotency-Key` 但更换摘录内容
- **THEN** 合法请求将摘录冻结写入 `reply_to.quoted_text` 并随历史摘要与 `forkConversation` 原样保留；超过 1200 UTF-16 代码单元、孤立 `reply_quoted_text` 或与 `interaction_reply` 混用返回 `422`；同 `Idempotency-Key` 变更摘录返回 `409`

#### Scenario: 七类封闭锚点校验、原子批量提交、检索摘要回退、按附件过滤查询、外部影子会话拒写与宿主作者自动寻址
- **GIVEN** 成员在非外部原生会话中对一条含附件消息发起单条 `attachment_annotation` 或原子多条 `attachment_annotations[]`（1..50 项，每项 `comment` 1..4000 字且允许顶层 `content` 为空）批注（锚点类型为封闭集合 `lines`、`md-section`、`csv-rows`、`html-region`、`image-region`、`pdf-page`、`media-timestamp`，摘录上限 400 字、行/列号上限 `1,000,000` 且跨度 `<= 10,000`，`image-region` 归一化 `[0, 1]`，`pdf-page` 页码 `1..10,000`）
- **WHEN** 服务端校验每项 `attachment_message_id` 与 `attachment_url` 确属同会话宿主消息且 `thread_root_message_id` 等于该宿主消息的话题根，或客户端调用批注列表、消息搜索、引用回复、消息链接预览与历史回读接口
- **THEN** 服务端忽略客户端伪造元数据并权威派生 `file_name` / `content_type` 写入 `attachment_annotation_json`（对象表示单条，数组表示整批；纳入幂等指纹，且话题摘要、`threadRelayMetadata`、`reply_to.content`、消息链接预览 `content_excerpt` 与 `readHistoryItems` 在空 `content` 时均自动回退至包含文件名与评论的可读批注摘要，全文检索与字面回退检索均可按批注评论或文件名命中且同一批量消息多处匹配仅返回一条消息），同时对外部影子会话、非宿主附件、越界锚点、错误话题根、空数组、同时携带单条与批量或与 `interaction_reply` 混用返回 `422`
- **AND** 只读查询端点返回包含该 `(attachment_message_id, attachment_url)` 的单条与批量批注消息及 `thread_root_message_id`（不混入同话题普通聊天或其他附件批注）；若任一宿主消息作者为具备当前会话权限的 Agent，服务端将其纳入自动寻址与话题关注（含退订后重新唤醒，批量消息仅产生一次中继投递），严格遵守 `owner_only` / `project` 既有协作范围边界
