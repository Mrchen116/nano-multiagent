# Delta Spec: gateway / personal-agent

> Target: [`docs/specs/gateway/personal-agent.md`](../../../../../specs/gateway/personal-agent.md)
> Change Unit: `feat-928-pa-agent-presence`

## MODIFIED Requirements

### Requirement: 主 PA 按主人明确指令查看与修改名下其他独立 Agent

#### Scenario: 随时查看已有独立 Agent 的电脑、工作目录、配置与职责
- **WHEN** 主人向主 PA 询问名下已有独立 Agent 的运行电脑、工作目录、当前配置或职责约定（或在创建新 Agent 时要求沿用某已有 Agent 的电脑与工作目录）
- **THEN** 主 PA 通过独立固定工具 `agent_management` 直接查询主人名下非 PA 独立 Agent 的列表与详情（跨机器、无需共同群聊），只读查询无需额外确认即可放行
- **AND** 每名助手的当前状态与界面三态一致，节点在线与否使用界面头像和发送回执相同的节点状态记录：该记录不是在线时为离线（即使健康记录仍为运行异常，也说明离线并展示已知离线只读信息）；记录为在线但最近一轮处理最终失败时为运行异常，并说明对应失败类别；其余为在线
- **AND** 失败信息只提供失败类别，不提供该次失败记录中的模型名、上游报错原文、内部轮次、连续失败次数或失败时间；常规配置中的默认模型、备用模型和能力目录保持可查看
- **AND** 主 PA 只在只有主人能看见的会话里向主人说明运行异常和失败类别；不是主人在问，或会话里还有其他人时，不在该会话转述这些运行细节、工作目录或私有配置

#### Scenario: 按分级确认引导执行常规配置与职责更新
- **WHEN** 主人在直接面向 PA 的对话中明确要求修改名下某个独立 Agent 的常规配置或职责约定（`ROLE.md`）
- **THEN** 主 PA 通过 `agent_management` 配合随包 `nano-agent-management` 指导按局部 patch 与当前版本提交修改，并使用 Inbox 返回的消息短引用作为指令来源由节点还原原消息 ID 交 IM 核验
- **AND** 明确的常规小改动（如改名、换模型/推理强度、开关单个技能/工具/特性、调 Worker 策略）直接执行并汇报结果与设置页链接；涉及放宽隐私/权限边界（如从私有改为团队公开、改审批模式）或大改/清空 `ROLE.md` 时，由随包指导引导 PA 先用简短人话说明影响并获确认后再提交（不增设服务端二次确认状态机）；对删除、跨电脑迁移与修改已有工作目录明确告知不支持并给出设置页入口

#### Scenario: 独立工具开关与安全边界
- **WHEN** 主人在 PA 配置页开启或关闭 `agent_management` 工具，或普通 Agent / 内部子 Agent / Worker 尝试访问该能力
- **THEN** 新建 PA 默认启用 `agent_management`，主人可在 PA 配置页独立关闭或重新开启；关闭后宿主与工具面均禁止调用，即使上下文残留相关 Skill 正文也不可绕过
- **AND** 普通 Agent、内部子 Agent 与所有外部 CLI Worker 均不可见也不可调用 `agent_management`；`agent_creation` 继续专注创建职责，不承载已有 Agent 的查改动作
