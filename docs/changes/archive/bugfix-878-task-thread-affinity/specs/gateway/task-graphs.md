# gateway - Task Graphs Delta Specification

> Target: [`docs/specs/gateway/task-graphs.md`](../../../../specs/gateway/task-graphs.md)
> Unit: `bugfix-878-task-thread-affinity`

## MODIFIED Requirements

### Requirement: 任务工具公布动作与参数契约

#### Scenario: Agent 获取任务工具定义

- **WHEN** 已启用任务工具的 Agent 获取模型可见的 `task_graph` 定义
- **THEN** 工具及参数描述明确五动作字段归属：`create` 默认创建轻量独立单卡根（`mode: "none"`），同时支持显式建立 `dag` 或 `explore` 根并可选附带初始原子 `operations`；支持 `proposed`、`backlog` 等九种状态、提议说明元数据以及可选关联原生 `schedule` 或记录待决问题的 `waiting` 参数
- **AND** `update`（`apply`）支持在保留原节点标识与记录的前提下将无子节点的 `mode: "none"` 节点原位展开为 `dag` 或 `explore`；变更说明字段必填，普通修改允许空说明，重新开启已完成工作仍要求原因
- **AND** 批内节点定义与引用、仅引用此前定义的节点，以及依赖 `from` 为前置、`to` 为后续的方向有就近说明与可用示例
- **AND** 描述不改变资源归属、权限、原子修改或幂等；图依赖不自动调度后继，直接分配给 Agent 的节点新进入 `doing` 时按边沿事件触发一次执行唤醒，`proposed`、`todo` 与 `backlog` 绝不自动触发开工

#### Scenario: 任务工具支持统一会话与 Thread 目标

- **WHEN** 已启用任务工具的 Agent 获取 `task_graph` 定义或调用 `create` / `apply` / `delete`
- **THEN** `target` 接受与消息工具一致的会话目标（`<chat_id>`）或话题目标（`<chat_id>:<root_id>`，SingleThread 含 `current:<root_id>`）
- **AND** `create` 传入话题目标时将任务归属固定到所属会话并轻量关联该 Thread；`apply` / `delete` 传入话题目标时安全解析所属会话作为讨论来源，不改变原任务归属与既有 Thread 关联
- **AND** 返回的任务摘要、详情、反馈与执行快照在保留固定会话归属的同时，以与会话引用前缀一致的稳定短引用提供默认投递目标

### Requirement: Task 等待与结果反馈 SHALL 交付到固定所属聊天

将“交付到固定所属聊天”细化为“保持在固定所属会话内，默认尊重关联 Thread 且不强行将同聊天 Thread 对话拉回主时间线”：

#### Scenario: 跨聊天与 Agent 派发

- **WHEN** Task 成功进入 `waiting` 或提交结果
- **THEN** 反馈保持在 Task 固定所属会话内，有有效关联 Thread 时默认交付至该 Thread（否则交付至所属聊天或用户当前所在同聊天 Thread）；等待说明包含实际进展、阻塞、已尝试路径与所需协作（关联了原生 `Schedule` 时一并说明下次检查时间，无定时器静默等待时说明待谁答复或何种外部条件而不虚构检查时间）；Global 以 `send_message` 实际交付
- **AND** 相同已确认反馈不重复发送；发送失败/未知不伪造送达、不改变真实 `waiting`，其他独立工作继续

#### Scenario: 已关联 Thread 的任务汇报、等待提问与换窗后继续推进

- **GIVEN** 任务已关联所属会话内的某个有效 Thread
- **WHEN** Agent 汇报阶段进展、提交结果、进入 `waiting` 提出待决问题，或在上下文换窗、任务 `doing` 唤醒、定时复查后继续对外交付
- **THEN** Agent（含 Global 与 SingleThread）默认向该关联 Thread 投递，不因任务属于顶层会话而跳回主时间线；若原关联 Thread 失效则平滑退回所属会话主时间线

#### Scenario: 同聊天 Thread 讨论未关联任务或用户改位发言时顺应当前位置

- **WHEN** 任务未关联 Thread，但用户在同一聊天的某个 Thread 内围绕该任务发言推进
- **THEN** Agent 的回复与追问留在用户当前所在的 Thread 中，不强行拉回主时间线；不同聊天之间的隔离边界继续生效，不会跨聊天串台
- **WHEN** 任务已关联 Thread A，但用户主动在所属会话的主时间线或 Thread B 中询问或补充该任务
- **THEN** Agent 可顺应用户当前发言所在位置回复，不被死锁在旧 Thread

#### Scenario: SingleThread 已确认显式交付

- **WHEN** SingleThread 本轮 `send_message` 已确认送达本轮绑定聊天（含向其关联 Thread 显式投递），模型以 `NO_REPLY` 收尾
- **THEN** 不公开哨兵；其他聊天、未确认发送或可见审批不被该交付标记吞掉

#### Scenario: 直聊 Task 系统通知的静默收尾

- **WHEN** SingleThread 一轮仅处理宿主生成的 Task 系统通知，模型以 `NO_REPLY` 收尾且没有可见审批
- **THEN** 静默结束，不把哨兵显示成聊天正文；实际任务照常处理，有意义的正文仍可交付
- **AND** 不将真人消息或其他来源仅凭相同文案识别为 Task 系统通知

#### Scenario: 停止优先于旧排队输入

- **WHEN** 真人 `/stop` 已暂停 Task，但原生 inbox 仍有停止前收到的答复或定时输入
- **THEN** 解除停止隔离前将受信停止事实持久化，并保证首次后续模型步可见；模型与独立审批均区分原消息时序，旧输入不能被视为停止后的恢复授权
- **AND** 停止后新的明确真人恢复仍可作用于对应 Task；通知持久化失败保持 stop pending，不伪报完成
