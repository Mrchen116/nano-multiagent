# Delta Spec: im/ios-client

## Target

- Canonical spec: `docs/specs/im/ios-client.md`

## ADDED Requirements

### Requirement: iOS 原生客户端就地处理会话改名事件且不打断当前阅读

iOS 原生客户端在收到 `conversation.updated` 时直接更新本地会话标题，不将其当作权限或成员变更处理。

#### Scenario: 群聊或私聊改名时就地刷新标题并持久化
- **GIVEN** 用户正在 iOS 客户端查看某会话或停留在聊天列表
- **WHEN** 实时流收到该会话的 `conversation.updated`（含新 `title`）
- **THEN** 客户端就地更新列表与当前打开会话（含话题页）的标题并写回本地持久化存储，不触发访问复核遮罩、不重置消息流与当前阅读位置
