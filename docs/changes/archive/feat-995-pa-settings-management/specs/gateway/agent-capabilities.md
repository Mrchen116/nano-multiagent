# Delta Spec: Gateway Agent Capabilities (`docs/specs/gateway/agent-capabilities.md`)

> 归属 unit：`feat-995-pa-settings-management`

## MODIFIED Requirements

### Requirement: PA 内置 skill 启动自举

（保留既有全部 Scenarios，并增量更新 `personal/` 托管目录清单：）

#### Scenario: PA 专属管理 Skill 隔离加载
- **WHEN** Node 同步内置 Skills 并为 PA 与普通 Agent / Worker 解析可见 Skill 目录
- **THEN** `builtin-skills/personal/` 包含 `nano-node-management`（与既有 `nano-agent-management` 同口径），且在 `isDefaultOnBuiltinSkill` 中仅对绑定 PA 默认开启（`!!agent?.personal`）；普通 Global/SingleThread Agent 与所有 Worker 均不可见该 Skill

### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent

（保留既有全部 Scenarios，并增量更新主 Agent 专属工具边界：）

#### Scenario: `node_management` 严格限于主 PA 根会话
- **WHEN** 装配 DSH 或外部 CLI 的主 Agent 与子 Agent / Worker 工具集合
- **THEN** `node_management` 纳入 `MAIN_AGENT_EXCLUSIVE_TOOLS`、子 Agent/Worker `disabled` 集合、以及外部 CLI `externalCliSupportedTools` / `personalOnlyCliTools`（含 iOS 客户端模型过滤同步），确保仅主 PA 根会话可用
