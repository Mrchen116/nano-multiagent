# Delta Spec: IM - iOS Client (`docs/specs/im/ios-client.md`)

## MODIFIED Requirements

### Requirement: iOS 独立客户端保持 IM 业务与权限契约

#### Scenario: 聊天输入和身份延续 Web 体验（补充 @ 提及选择器异常态胶囊）
- **WHEN** 用户在原生 iOS 群聊主视图（`ConversationView`）或群话题视图（`ThreadView`）输入 `@` / `＠` 唤起成员候选面板，且群内存在处于 `.degraded`（异常）或其他非 `.online` 状态的 Agent
- **THEN** 成员候选行除既有头像状态点外，对 `.degraded` Agent 以暖色状态胶囊展示「异常」（英文 `Degraded`），并对 `.offline`、`.stopping`、`.disabled` 等非在线状态统一展示对应语义状态胶囊（复用既有 `SettingsPresentation` / `CrewdenStatusPill` 口径），并随 `agent.status_changed` 实时更新，使 iOS 与 Web/Desktop 在发送前对异常 Agent 具有一致的可见性
