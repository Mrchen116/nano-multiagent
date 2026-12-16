# Delta Spec: Gateway Global Agent (`docs/specs/gateway/global-agent.md`)

> 归属 unit：`feat-995-pa-settings-management`

## MODIFIED Requirements

### Requirement: 主 Agent 将完整独立事项交给单一内部执行者负责

（保留既有全部 Scenarios，并增量更新 PA 专属控制边界说明：）

#### Scenario: PA 专属控制边界提示包含 `node_management`
- **WHEN** 组装 PA 根会话的 Global 协作系统提示词与话题直交约束
- **THEN** `paExclusiveNote` 将 `node_management` 与 `send_user_message`、`personal_sources`、`agent_creation`、`agent_management` 并列声明为主 PA 专属控制能力，明确不向一级 Worker 或子 Agent 下放
