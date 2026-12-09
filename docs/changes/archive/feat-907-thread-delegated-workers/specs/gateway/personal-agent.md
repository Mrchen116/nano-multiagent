# Gateway Personal Agent Specification — Delta

> 目标: `docs/specs/gateway/personal-agent.md`
> 变更单元: `feat-907`

## MODIFIED Requirements

### Requirement: PA 复用完整 Global 执行能力

#### Scenario: 主人请求与普通工具
- **WHEN** 主人交办工作或查询历史
- **THEN** 直接进入 Global 主上下文，复用普通工具、Skills、插件、渐进式任务图、子 Agent 与调度；不增加主人输入审核或脱离既有 Global 与任务图底座的第二套独立执行引擎。
- **AND** 日常直接处理、完整独立事项的单一内部执行责任、原执行者接续及话题直交协作机制均遵循 [Global 契约](../../../../specs/gateway/global-agent.md)，不另设 PA 专属 Agent Loop。

#### Scenario: PA 话题直交限定于主人 1:1 私聊且不下放 PA 专属控制与记忆
- **GIVEN** 存在已绑定的 PA
- **WHEN** 主 PA 将主人 1:1 私聊内的一条具体话题移交给一级 Worker
- **THEN** 主人在该话题内可直接与该 Worker 多轮直连并收到同一 PA 身份的无损回复、OpenUI 卡片与附件（沿用纯主人私有域免独立披露审核边界）
- **AND** 该 Worker 不获得主 PA 的 `ROLE.md`、`MEMORY.md`、跨会话观察流读取权，也不获得任何 PA 专属高危控制（`send_user_message`、`personal_sources`、`agent_creation`、`incident_ref`）
- **WHEN** 主 PA 尝试将含外部成员的群聊话题、非主人私聊话题或主时间线移交给 Worker
- **THEN** 宿主明确拒绝移交，维持主 PA 统一出站与既有单作用域独立披露审核闭环
