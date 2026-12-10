# Delta Spec: gateway/global-agent

Target: `docs/specs/gateway/global-agent.md`

## MODIFIED Requirements

### Requirement: 聊天工具提供连续的查询到发送路径

#### Scenario: 已知群聊查询成员并沟通
- **WHEN** 全局Agent查询指定聊天信息并使用返回身份私信或群内提及
- **THEN** 得到完整成员及可直接使用的身份，消息到达选定对象

#### Scenario: 未读与历史辨认同一发送者
- **WHEN** Agent读取同一聊天的未读和历史
- **THEN** 发送者身份、聊天类型与内容表达一致，历史查询不消费Inbox

#### Scenario: 外部聊天发送者没有 IM 身份映射
- **WHEN** 读取外部来源消息，现有记录未关联真实 IM 用户
- **THEN** 明确显示外部来源身份，不将代记账号作为可私信发送者；平台身份已知时保留该身份，未知历史只保留已知显示名，回复仍发往原聊天

#### Scenario: Crewden 站内消息回链仅限站内有权限对话使用
- **WHEN** Agent 通过历史消息读取、检索或会话上下文获得 Crewden 站内会话或消息链接（`.../chat/<conversation_id>` 与 `.../chat/<conversation_id>?message_id=<message_id>`），并在 Crewden 站内对话或外部系统工具中引用该会话或消息内容
- **THEN** 在 Crewden 站内私聊或群聊中，仅当当前接收方有权访问原会话或原消息时可附上站内链接；不得把接收方无权查看的私密会话链接跨权限贴入公开或他人对话
- **AND** 向任何外部系统工具输出正文或参数（包括外部文档创建/编辑、外部邮件、PR 评论、外部 CRM 备注及第三方外部聊天）时，严禁包含 Crewden 站内会话或消息链接，改用自然语言说明时间、人物与事实背景
