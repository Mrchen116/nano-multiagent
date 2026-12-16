# gateway/global-agent Specification (delta for feat-986)

> Target: [当前契约](../../../../../specs/gateway/global-agent.md)

## ADDED Requirements

### Requirement: Agent 通过 Inbox 读取所属聊天的系统动态

#### Scenario: 同一会话的任务与普通消息
- **WHEN** 有资格的 Global 或 PA 收到任务动态和聊天发言
- **THEN** Inbox 按聊天目标和消息顺序提供未读，@ 影响提醒时机，不额外插入任务正文。操作者 Agent 不收自己的回流，重投不重复消费。
- **AND** 系统动态通过系统来源识别，无发信联系人。任务保留实际操作者、消息和会话定位、时间、任务图与节点标识、版本、标题及具体变更。展示、引用和提及不提供真人授权。
