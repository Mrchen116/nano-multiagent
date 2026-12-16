# im/web-chat-ux Specification (delta for feat-986)

> Target: [当前契约](../../../../../specs/im/web-chat-ux.md)

## ADDED Requirements

### Requirement: Web 与共用该视图的桌面端区分任务动态与聊天发言

#### Scenario: 查看任务变化和原消息
- **WHEN** 用户在聊天或既有话题查看动态，或通过该端已有原消息入口返回
- **THEN** 以系统样式区分操作人与真实提及，可按权限打开任务和查看操作者。定位时滚动并高亮，无法访问时有明确提示。
- **AND** 系统消息没有普通消息操作菜单，不提供引用或新话题入口，保留已有专属操作。
