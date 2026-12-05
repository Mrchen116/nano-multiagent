# im - Task Graphs Delta Specification

> Target: [`docs/specs/im/task-graphs.md`](../../../../specs/im/task-graphs.md)
> Unit: `bugfix-878-task-thread-affinity`

## MODIFIED Requirements

### Requirement: 任务访问范围由资源空间与固定所属会话决定

在保留原有资源空间资格与固定所属会话访问边界不变的前提下，任务图可轻量记录一个所属会话内的可选关联 Thread（软关联），作为任务状态变更系统通知与快捷回聊的默认落点：

- 权限、可见范围、焦点台与「本群任务」列表聚合仍完全由固定所属会话决定；Thread 不构成独立权限边界或独立归属分组。
- 创建任务时若显式指定关联 Thread，该 Thread 须为同一非外部会话内有效的顶层消息；跨会话或无效标识被拒绝。
- 关联 Thread 有效时，该任务产生的状态变更系统通知默认写入该关联 Thread，不刷屏主时间线，也不产生额外未读轰炸；若原关联 Thread 后续失效，任务读写不受影响，通知平滑回退至所属会话主时间线。

#### Scenario: 关联 Thread 的任务通知落入原 Thread 且权限仍按所属会话聚合
- **GIVEN** 成员或 Agent 在私聊或群聊的某条顶层消息 Thread 中讨论事项并创建关联该 Thread 的任务
- **WHEN** 该任务创建、状态变更、更新结果或被暂停/恢复
- **THEN** 任务在「与我有关」与「本群任务」中仍按所属聊天归属与鉴权
- **AND** 该任务产生的状态变更系统通知落入该关联 Thread，不覆写主时间线最新预览或刷屏主对话

#### Scenario: 无效或后续失效的关联 Thread 安全处理与退化
- **WHEN** 创建任务时传入跨会话、外部会话或非顶层消息的 Thread 标识
- **THEN** 服务端拒绝该无效关联，不产生跨会话引用
- **WHEN** 已关联 Thread 的任务在原 Thread 根消息失效后发生更新
- **THEN** 任务读写与协作正常完成，系统通知平滑回退至所属会话主时间线

### Requirement: 群任务视图记录本群创建及编辑的节点

补充同聊天内快捷回聊与引用回聊的 Thread 定位行为（跨群协作原有行为保持不变）：

#### Scenario: 从关联 Thread 的任务回聊或引用回聊直接定位原 Thread
- **GIVEN** 任务关联了其所属会话内的某个 Thread
- **WHEN** 用户在 Web、Desktop 或原生 iOS 任务详情中触发回聊或「回聊天讨论并引用」，且目标聊天为该任务所属会话
- **THEN** 客户端打开该聊天并直接定位到关联 Thread；引用回聊时将任务引用追加到该 Thread 的草稿区而不自动发送
- **AND** 若节点最后编辑于另一个群（跨群协作），回聊仍进入最后编辑群且不错误附加源群的 Thread 标识
