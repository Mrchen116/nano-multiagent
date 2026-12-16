# im/conversations-messages Specification (delta for feat-986)

> Target: [当前契约](../../../../../specs/im/conversations-messages.md)

## ADDED Requirements

### Requirement: 系统动态可定位但不接受消息回复

#### Scenario: 读取原系统动态
- **WHEN** 从有权访问的记录请求查看原系统消息
- **THEN** 可定位所属聊天或话题中的目标。已删除或失权时明确提示，不展示受限内容。

#### Scenario: 尝试回复
- **WHEN** 用户或 Agent 尝试引用系统消息或用它作话题根
- **THEN** 不允许。仍能在原聊天或既有话题正常发言，已有系统操作入口保持。
