## ADDED Requirements
### Requirement: 主引擎遵守每个 Global 和 PA 的架构
#### Scenario: 直接工作与委派
- **WHEN** 助手处理聊天和后续消息
- **THEN** Native 由主引擎直接负责和自主使用可用的原生子 Agent，无 Nano Worker 指令、工具或接管。Super 保留一级 Worker、后台跟进和话题移交。两者均遵守原有消息和权限边界。
#### Scenario: 切换保护
- **WHEN** 主人切换架构
- **THEN** 有进行中的工作或话题移交时拒绝且不打断，空闲时以新执行上下文承接近期背景和未读消息，历史仍可查。失败不启用新架构。
