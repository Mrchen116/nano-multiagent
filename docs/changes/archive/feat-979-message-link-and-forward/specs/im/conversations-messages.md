## ADDED Requirements

### Requirement: 按当前查看者源会话读权限批量解析站内消息引用预览

IM 服务端 SHALL 提供只读批量解析接口 `POST /im/v1/messages/previews`（仅限有效人类登录会话调用），依据当前查看者对各源会话的实时读权限返回被引用消息的结构化预览或受限降级状态，不复制源消息正文或受保护附件，也不向无权查看者泄露任何源会话或源消息信息；同时在生成 `last_message_preview` 执行长度截断前将正文中的当前 IM 裸消息链接净化为紧凑占位标记，避免会话列表暴露截断后的残缺 URL。

#### Scenario: 具备源会话读权限时返回按查看者投影的紧凑预览
- **GIVEN** 当前登录人类用户对请求中的一个或多个源会话具备读权限，且目标消息为已发送或已完成的普通消息（主时间线消息或话题内回复）
- **WHEN** 客户端调用 `POST /im/v1/messages/previews` 提交最多 20 条 `{ conversation_id, message_id }` 引用
- **THEN** 服务端返回对应条目的 `status: "available"` 预览，包含按当前查看者投影的 `conversation_title`、`conversation_type`、数据库权威 `thread_root_message_id`、沿用既有 `actor` 投影（含 `avatar_id`、`avatar_variant`、`avatar_version` 以隔离外部阴影发送者头像）的 `sender`、解析 mention 后的有界 `content_excerpt`、`created_at` 与源消息既有受保护附件元数据
- **AND** 若源消息为 Agent 交互回复，预览仅提供静态摘要并标记 `is_interactive: true`，不下发可交互表单状态；附件 URL 保持原源会话受保护路径，不复制到其他会话

#### Scenario: 无源会话读权限或源会话不存在时统一受限且零泄露
- **GIVEN** 请求包含私聊、未加入私密群、查看者已被移出的群或不存在的 `conversation_id`
- **WHEN** 查看者调用 `POST /im/v1/messages/previews`
- **THEN** 服务端对该条目统一返回 `{ conversation_id, message_id, status: "restricted" }`，不区分无权与会话不存在，且不返回会话标题、发送者、消息正文或任何附件信息

#### Scenario: 有会话读权限但目标消息不可分享或已不存在
- **GIVEN** 查看者具备源会话读权限，但目标 `message_id` 不存在、属于 `sender_type === 'system'` 系统消息、带有 `system_notice`、关联了 `credential_requests` 记录或未落库完成
- **WHEN** 查看者调用 `POST /im/v1/messages/previews`
- **THEN** 服务端返回 `{ conversation_id, message_id, status: "unavailable" }`
- **AND** 请求包含空引用数组或超过 20 条引用时返回 `400` 拒绝；非人类登录身份（如 Gateway 令牌）调用被拒绝

#### Scenario: 会话列表摘要在服务端截断前净化裸消息链接
- **GIVEN** 某会话最新消息仅包含一条当前 IM 裸消息链接（如长话题消息 URL），或包含附言加尾部裸消息链接且总长度超过 120 字符
- **WHEN** 服务端计算该会话的 `last_message_preview`
- **THEN** 服务端在 120 字符截断前将裸消息链接替换为紧凑的中性占位标记（保留附言文本），供各端本地化展示为友好摘要，不向客户端下发被拦腰截断的残缺 URL

#### Scenario: 转发与消息链接不赋予 Agent 跨会话越权读取
- **GIVEN** 用户向包含 PA 或 Global Agent 的会话发送包含附言与站内消息链接的转发消息
- **WHEN** Agent 接收该消息并尝试沿源会话与消息定位读取原文
- **THEN** Agent 具备源会话读权限时可沿既有消息读取接口获取原文及上下文；不具备源会话读权限时仍被服务端拒绝，不借转发或消息链接获得源消息内容或附件访问权
