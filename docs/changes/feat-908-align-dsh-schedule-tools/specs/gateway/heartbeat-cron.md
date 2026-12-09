# Delta Spec: Gateway Heartbeat and Cron (`feat-908`)

> 目标契约: `docs/specs/gateway/heartbeat-cron.md`

## MODIFIED Requirements

### Requirement: Heartbeat 由 Feature 启停，Cron 按有效工具与已保存安排执行

> 同 Requirement 下其余未列出 Scenario 保持不变；移除原 `立即运行与执行历史` Scenario（`schedule_run` 与 `schedule_history` 模型工具已下线，最近一次触发回执由 `schedule_list`/`schedule_view` 的 `lastDelivery` 返回）。

Heartbeat 保留当前主上下文、配置节律、HEARTBEAT 任务选择、活跃时段、忙时跳过和无事静默行为。Cron 全面对齐 DSH 0.2.2 原生四工具定时范式（`schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`，统一采用 RFC 5545 日历重复规则 `rrule`、统一查看详情含最近投递信息及编辑/暂停/恢复/删除，并随任务返回本地时区触发时间），同时严格绑定在创建它的主会话中到期执行并沿用上下文，不为每个任务或每次运行建立独立新会话，也不跨无关会话暴露或修改安排；不再暴露 `schedule_run` 与 `schedule_history` 模型工具。Heartbeat 由对应 Feature 控制；Cron Feature 提供功能指导和完整工具依赖（`schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`），定时工具与必要执行服务由有效工具及已保存安排保障，不以 Feature 作为额外调用门槛；IM 不是调度源。

#### Scenario: 关闭两项 Feature 且无调度工具或待处理安排
- **GIVEN** 某 Agent 的 Heartbeat 与 Cron 均关闭，也未选择调度工具、没有 active 安排或已接收调度工作
- **WHEN** 调度 tick 到达
- **THEN** 不创建对应运行；重新启用按各自错过时间规则恢复。

#### Scenario: 配置与任务管理即时生效
- **WHEN** 用户通过既有配置入口合法启停主动能力，或主 Agent 通过对齐后的 4 项定时工具创建（含一次性、日常及复杂日历规律）、列出、查看详情、修改、暂停、恢复或删除当前主会话任务
- **THEN** 管理结果反映实际生效状态与下次本地触发时间，其他 Agent 及其他无关会话的任务不受影响
- **AND** 暂停后的任务在暂停期间到期不触发，恢复后按新的未来发生点继续；恢复已无未来触发点的已暂停任务且未提供新规则时被明确拒绝；删除走产品统一清理链路、停止未来触发且不冒充撤回已入队输入

### Requirement: 自动任务执行保留配置任务与实时人工同意的区别

> 同 Requirement 下其余未列出 Scenario 保持不变；下方 `Cron 到期运行的来源` 替换原 `Cron及手动运行的来源` Scenario。

#### Scenario: Cron 到期运行的来源
- **WHEN** 已保存的定时任务到期触发执行
- **THEN** 主模型与 Auto 看到真实定时来源和任务说明；与真人同轮到达时各段来源分开，不因共用主会话成为实时人类输入。

### Requirement: Cron SHALL 保护生效安排并兑现单工具操作

> 同 Requirement 下其余未列出 Scenario 保持不变。

#### Scenario: Task 或 active 安排阻止关闭 Cron
- **GIVEN** Task Feature 开启，或该 Agent 存在 `active` 定时安排
- **WHEN** 用户关闭 Cron
- **THEN** 关闭被拒并说明需要先处理的依赖或安排，业务状态不被修改
- **AND** 到期但尚未完成的 `active` 一次性安排仍受保护，`paused` 与 `ended` 非激活记录不阻碍关闭
