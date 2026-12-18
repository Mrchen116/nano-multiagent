# Delta Spec: IM - Web Chat UX (`docs/specs/im/web-chat-ux.md`)

## MODIFIED Requirements

### Requirement: 群聊 @ 候选列表展示可读身份而非内部 ID

#### Scenario: 输入 @ 唤起群成员候选并清晰展示 Agent 异常及非在线状态
- **WHEN** 用户在群聊或群话题输入框输入 `@` 唤起候选列表（以及列表打开前后收到 `agent.status_changed` 实时事件）
- **THEN** 候选列表排除当前登录用户本人，真人候选副信息展示 `@username`，Agent 候选副信息展示归属或角色（如「林夏的个人助手」「由林夏管理」「我管理」），不再默认暴露原始内部 `user_id`
- **AND** 当候选 Agent 处于 `degraded` 异常态时，候选行头像展示琥珀色异常状态点，名称旁以暖色警示标签展示「异常」（英文 `Degraded`），与在线（无异常标签）及离线/停用（中性灰状态标签）清晰区分；待该 Agent 恢复 `healthy` 后实时收敛为在线展示
