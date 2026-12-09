# Gateway Personal Agent Delta Specification

> 目标: `docs/specs/gateway/personal-agent.md`

## ADDED Requirements

### Requirement: PA 收件来源提供原会话链接并在汇报时克制附带

#### Scenario: 服务端按权限向 PA 收件透出原会话入口
- **WHEN** PA 通过 `inbox read` 读取除主人专属私聊外的其他会话消息
- **THEN** 页级来源元信息包含由 IM 服务端权威判定的 `owner_can_read`；当 `owner_can_read` 为真时附带可直达该原会话的 `conversation_url`，当 `owner_can_read` 为假或属于主人专属私聊时不附带 `conversation_url`。

#### Scenario: 向主人汇报对外沟通时克制附链
- **WHEN** PA 向主人首次汇报某段外部沟通结果或需要拍板的事项，或该外部沟通隔阶段出现新的实质进展需要核查细节
- **THEN** 当来源 `owner_can_read=true` 时，PA 顺手附带一次 `conversation_url` 供主人一键翻查原会话；在主人围绕同一事项连续追问的后续轮次中不反复粘贴同一链接，对 `owner_can_read=false` 的来源不暗示主人可打开链接。
