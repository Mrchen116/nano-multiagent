# Delta Spec: gateway / heartbeat-cron

> Target: `docs/specs/gateway/heartbeat-cron.md`
> Change Unit: `feat-1021-task-managed-schedules-and-waiting-notices`

## MODIFIED Requirements

### Requirement: Heartbeat 由 Feature 启停，Cron 按有效工具与已保存安排执行

Heartbeat 保留当前主上下文、配置节律、HEARTBEAT 任务选择、活跃时段、忙时跳过和无事静默行为。Cron 全面对齐 DSH 0.2.2 原生四工具定时范式（`schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`，统一采用 RFC 5545 日历重复规则 `rrule`、统一查看详情含最近投递信息及编辑/暂停/恢复/删除，并随任务返回本地时区触发时间），同时严格绑定在创建它的主会话中到期执行并沿用上下文，不为每个任务或每次运行建立独立新会话，也不跨无关会话暴露或修改安排；不再暴露 `schedule_run` 与 `schedule_history` 模型工具。Heartbeat 由对应 Feature 控制；Cron Feature 提供功能指导和完整工具依赖（`schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`），定时工具与必要执行服务由有效工具及已保存安排保障，不以 Feature 作为额外调用门槛；IM 不是调度源。由 `task_graph` 自动创建并托管的定时提醒受强单入口保护，`schedule_edit` 拒绝绕过修改或删除任务托管提醒并引导回到 `task_graph`，非托管的独立定时提醒保持完全可编辑。

#### Scenario: 原主对话到期执行
- **GIVEN** 主Agent在single_thread聊天或global主工作会话创建定时任务
- **WHEN** 任务到期
- **THEN** 定时输入进入创建它的同一会话并沿用上下文；结果按该模式的产品发言/路由规则交付，后续可追问。
- **AND** 不把旧隔离上下文的结果再次回灌到主会话。

#### Scenario: 主对话重启后继续定时任务
- **WHEN** 节点恢复一个有待触发任务的主会话
- **THEN** 任务使用该数字人的有效模型、工具、Skill、身份与审批规则执行，不因冷恢复退回默认配置。

#### Scenario: 关闭两项 Feature 且无调度工具或待处理安排
- **GIVEN** 某 Agent 的 Heartbeat 与 Cron 均关闭，也未选择调度工具、没有 active 安排或已接收调度工作
- **WHEN** 调度 tick 到达
- **THEN** 不创建对应运行；重新启用按各自错过时间规则恢复。

#### Scenario: 配置与任务管理即时生效
- **WHEN** 用户通过既有配置入口合法启停主动能力，或主 Agent 通过对齐后的 4 项定时工具创建（含一次性、日常及复杂日历规律）、列出、查看详情、修改、暂停、恢复或删除当前主会话中的独立非托管定时任务
- **THEN** 管理结果反映实际生效状态与下次本地触发时间，其他 Agent 及其他无关会话的任务不受影响
- **AND** 暂停后的任务在暂停期间到期不触发，恢复后按新的未来发生点继续；恢复已无未来触发点的已暂停任务且未提供新规则时被明确拒绝；删除走产品统一清理链路、停止未来触发且不冒充撤回已入队输入

#### Scenario: 独立定时编辑入口拒绝绕过修改任务托管提醒
- **GIVEN** 某条定时提醒是由 `task_graph` 自动创建并托管的任务提醒
- **WHEN** 主 Agent（无论内置 DSH 引擎或外部 CLI 引擎）调用 `schedule_edit` 尝试直接修改、暂停、恢复、触发或删除该提醒
- **THEN** 操作被拒绝并返回明确错误（`task_managed_schedule`）及对应任务标识，提示通过 `task_graph` 调整时间、取消等待或结束任务
- **AND** 原定时提醒与关联任务卡状态均保持不变，独立非托管提醒的管理不受影响

#### Scenario: 过期一次性任务恢复后补发
- **GIVEN** 一次性提醒在节点停止期间到期
- **WHEN** 服务恢复并成功恢复绑定主会话
- **THEN** 按原生行为补发该提醒，不再采用旧的过期跳过策略。

#### Scenario: 周期任务错过多个周期不刷屏回填
- **WHEN** 节点恢复错过多个周期的任务
- **THEN** 每个周期任务仅投递最近一次到期内容，不逐次补齐积压；同一主会话的到期周期任务可按原生方式合批。

#### Scenario: 定时任务不获得实时人工同意
- **WHEN** 定时输入在主会话中触发执行，或主会话此前正在等待人工确认
- **THEN** 该输入仍是定时来源，不成为新的人类授权或待确认问题的回答；任务内工具照常接受Auto及无人值守规则约束。

#### Scenario: 新会话不静默改绑旧安排
- **WHEN** 用户在single_thread聊天创建新上下文
- **THEN** 已有定时安排仍绑定创建时的会话，不静默迁移到新上下文；任务管理和结果仍有明确的原聊天归属。

#### Scenario: Heartbeat有事才在正确上下文冒泡
- **WHEN** 已启用Heartbeat到点且助手空闲、处于活跃时段并有可行动任务
- **THEN** single_thread使用owner canonical直聊上下文，global使用数字人主上下文处理，并按原规则反馈。

#### Scenario: Heartbeat忙碌、窗口外和无事静默
- **WHEN** Heartbeat评估时助手正忙、处于activeHours外或没有可行动任务
- **THEN** 跳过或以HEARTBEAT_OK静默，不生成用户可见噪声；错过多个周期不逐次补跑。

#### Scenario: Heartbeat节律和任务内容来源不变
- **WHEN** 配置声明顶层节律，HEARTBEAT文件声明任务及可选子节律
- **THEN** 按配置顶层节律及activeHours运行，文件负责内容与任务子节律，文件顶层every不覆盖配置。

#### Scenario: 自动工作沿用模型备用策略
- **WHEN** Heartbeat或Cron遇到主模型可用性失败，且尚未产生真实公开输出
- **THEN** 沿用Agent有序备用链、粘性和切换说明；配置变化可重置，整链失败如实说明，不伪装执行成功。
