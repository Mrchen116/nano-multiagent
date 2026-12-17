# Delta Spec: gateway (personal_assistant) - Routing and Delivery

> Target: `docs/specs/gateway/routing-delivery.md`

## ADDED Requirements

### Requirement: Agent 可完整读取真人发送的默认贴纸与内置小表情语义，不具备发送贴纸能力

Gateway（`personal_assistant`）在将真人消息送入 `single_thread`、`global` / Personal Agent Inbox、`read_messages`、引用上下文、话题直交 Worker 与 PA 入站审核时，SHALL 对官方默认贴纸消息投影其规范中英文名称与明确语义说明（避免模型收到空正文），并对含内置默认小表情的消息在保留用户原话的前提下提供去重后的情绪/语气说明；普通不含贴纸与内置小表情的消息保持原样不增加冗余上下文。Agent 产品投递工具（`send_message`、`thread_reply`、`send_user_message`）SHALL NOT 提供发送官方贴纸的能力。

#### Scenario: 真人向单线程或全局 Agent 发送官方贴纸或内置小表情
- **GIVEN** 真人在私聊、群聊或话题向单线程 Agent 或全局 Agent / Personal Agent 发送一枚官方大贴纸（如「收到！」或「摸鱼中」），或包含内置小表情的文本（如「行吧 [狗头]」）
- **WHEN** Gateway 将该消息送入对应 Agent 的会话输入、Inbox、`read_messages` 结果、引用上下文或话题 Worker 上下文
- **THEN** Agent 获得贴纸的名称与清晰语义说明（非空）以及内置小表情的语气/含义提示，并可据此给出贴合语境的普通文字回复
- **AND** 普通无贴纸/无内置小表情的消息不附加额外表情说明；Agent 产品工具不暴露贴纸发送参数
