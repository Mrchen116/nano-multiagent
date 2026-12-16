# Delta Spec: im/web-chat-ux

## Target

- Canonical spec: `docs/specs/im/web-chat-ux.md`

## ADDED Requirements

### Requirement: Web 侧栏未读反馈、偏好与标题缓存在重连和快捷操作后与服务端权威一致

Web / Desktop 客户端在断线重连恢复、右键标为已读、收到权限请求/完成事件及收到标题/偏好事件时，须保持会话列表、会话详情与活跃消息状态一致，不残留幽灵未读或虚高计数。

#### Scenario: 重连恢复或侧栏右键标为已读清除本地未读兜底并同步相关缓存
- **GIVEN** 非活跃会话在本地标记了未读兜底，随后其他设备已读该会话并触发本端重连恢复，或用户在本端侧栏点击「标为已读」
- **WHEN** 恢复同步或「标为已读」动作完成
- **THEN** 恢复前记录的本地未读兜底被清除，不再强制显示幽灵未读 `1`；侧栏「标为已读」同步刷新会话列表、会话详情及该会话消息缓存，并在命中当前活跃会话时清空本地 `unreadThreads`

#### Scenario: `permission.request` 与 `message.completed` 不重复累加 `main_unread_count`
- **GIVEN** 非活跃会话存在未读主消息（无论是否同时包含含多条未读回复的话题）
- **WHEN** 同一消息的 `permission.request` 或 `message.completed` 携带服务端权威 `conversation_unread` 到达
- **THEN** 侧栏缓存保留既有话题未读回复总条数，推导出的 `main_unread_count` 不因同一消息的重复事件累加且不超过 `conversation_unread`；`permission.request` 同步刷新会话列表

#### Scenario: 侧栏偏好修改与 `conversation.updated` 同步更新列表、详情与设置面板
- **GIVEN** 用户或同会话成员修改了会话标题，或用户通过侧栏/群设置切换了置顶或静音
- **WHEN** 对应事件（`conversation.updated` / `conversation.preference_updated` / `conversation.read`）或操作响应到达
- **THEN** 会话列表、当前会话详情（含查看者维度缓存与设置抽屉）同步更新，且仅改标题时当前消息流不重置、不弹出权限复核遮罩
