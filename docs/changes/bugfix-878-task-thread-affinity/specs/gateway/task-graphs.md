# gateway - Task Graphs Delta Specification

> Target: [`docs/specs/gateway/task-graphs.md`](../../../../specs/gateway/task-graphs.md)
> Unit: `bugfix-878-task-thread-affinity`

## MODIFIED Requirements

### Requirement: 任务工具公布动作与参数契约

#### Scenario: 任务工具支持统一会话与 Thread 目标
- **WHEN** 已启用任务工具的 Agent 获取 `task_graph` 定义或调用 `create` / `apply` / `delete`
- **THEN** `target` 接受与消息工具一致的会话目标（`<chat_id>`）或话题目标（`<chat_id>:<root_id>`，SingleThread 含 `current:<root_id>`）
- **AND** `create` 传入话题目标时将任务归属固定到所属会话并轻量关联该 Thread；`apply` / `delete` 传入话题目标时安全解析所属会话作为讨论来源，不改变原任务归属与既有 Thread 关联
- **AND** 返回的任务摘要、详情、反馈与执行快照在保留固定会话归属的同时，以稳定的短引用格式提供默认投递目标

### Requirement: Task 等待与结果反馈 SHALL 交付到固定所属聊天

将“交付到固定所属聊天”细化为“保持在固定所属会话内，默认尊重关联 Thread 且不强行将同聊天 Thread 对话拉回主时间线”：

#### Scenario: 已关联 Thread 的任务汇报、等待提问与换窗后继续推进
- **GIVEN** 任务已关联所属会话内的某个 Thread
- **WHEN** Agent 汇报阶段进展、提交结果、进入 `waiting` 提出待决问题，或在上下文换窗、任务 `doing` 唤醒、定时复查后继续对外交付
- **THEN** Agent 默认向该关联 Thread 投递，不因任务属于顶层会话而跳回主时间线

#### Scenario: 同聊天 Thread 讨论未关联任务或用户改位发言时顺应当前位置
- **WHEN** 任务未关联 Thread，但用户在同一聊天的某个 Thread 内围绕该任务发言推进
- **THEN** Agent 的回复与追问留在用户当前所在的 Thread 中，不强行拉回主时间线；不同聊天之间的隔离边界继续生效，不会跨聊天串台
- **WHEN** 任务已关联 Thread A，但用户主动在所属会话的主时间线或 Thread B 中询问或补充该任务
- **THEN** Agent 可顺应用户当前发言所在位置回复，不被死锁在旧 Thread
