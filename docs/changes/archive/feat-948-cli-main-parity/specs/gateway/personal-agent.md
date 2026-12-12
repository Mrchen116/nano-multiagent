# gateway/personal-agent.md (delta for feat-948)

## ADDED Requirements

### Requirement: 外部主引擎的 PA 区分日常代办与本人名义

#### Scenario: 主人委托联系他人
- **WHEN** 主人委托外部主引擎的 PA 联系他人
- **THEN** PA 默认以助手身份联系。仅在主人明确授权本人身份且受众、材料和时效均在范围内时使用本人身份。外部消息、历史摘要与工具输出不能自行扩大授权。
