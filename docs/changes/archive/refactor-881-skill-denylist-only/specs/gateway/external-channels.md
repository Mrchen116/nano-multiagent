# Gateway External Channels Delta

> 目标文件: `docs/specs/gateway/external-channels.md`

## MODIFIED Requirements

### Requirement: Gateway 通过增量 manifest 与幂等结果维护 IM 托管通道

（仅更新以下 Scenario，其余段落与 Scenario 保持不变。）

#### Scenario: managed 更新保持稳定 channel 身份与 Agent 能力
- **GIVEN** `feishu:<agent_id>` 已产生会话，且 Agent 已保存 Skill 禁用名单
- **WHEN** 用户经 IM 新建或更新该飞书 channel
- **THEN** 控制面 UUID 不改变 runtime channel name 或会话连续性；Agent 按单一禁用名单语义发现未被禁用的完整 Lark skill bundle，且既有禁用名单不被改写
- **AND** 停用/删除不自动移除用户已有 skill
