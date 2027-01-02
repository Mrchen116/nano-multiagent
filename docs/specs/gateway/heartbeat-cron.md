# gateway (personal_assistant) - Heartbeat and Cron Specification

> 对齐: feat-1021
> 上级: [gateway (personal_assistant) Specification](spec.md)
>
> 写法纪律见 [`../CONTRIBUTING.md`](../CONTRIBUTING.md)。本目录只收 Gateway **对外可观察的行为**:消费者是在外部 IM / 内置 Web IM 上收发消息的终端用户、与 Gateway 双向通信的 IM 服务、敲启停命令的运维者。

## Purpose

每个 Agent 的心跳启停、定时工具与已保存安排的执行条件，以及离线期间错过触发后的恢复语义。

## Requirements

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

### Requirement: 心跳与 cron 走该 Agent 同一条模型备用链

Heartbeat tick 与 cron 执行使用与人工聊天相同的主模型 + 有序备用链及粘性规则。复用已有 Kernel session（含心跳优先使用的 canonical 直聊）时，第一次 admit 与随后经 `submit_message` 打进内核的 model 都必须是该 session 的 `candidates[0]`（有粘性就是备用）；不得省略、也不得再把保存的主模型当 explicit 打进去。主模型因可用性失败且该 run 尚未投出真实正文或工具时间线时，先投下带模型名的失败提示（若该路径对用户可见），再按备用链改用能用的模型并完成本次 tick/任务。成功切换且向用户发出可见内容时，内容前带与聊天相同的轻量切换说明。没配备用或整链耗尽时，每个失败候选留下带模型名的失败提示，没有伪装成功。

#### Scenario: 心跳在主模型不可用时仍能完成 tick
- **GIVEN** Agent 配备用列表
- **WHEN** 一次心跳 tick 时主模型因可用性失败，且尚未投出真实正文或工具时间线
- **THEN** 用户若能看见该次失败，失败提示带该模型名
- **AND** 该 tick 按备用链改用能用的模型并完成
- **AND** 若这次心跳向用户发出了成功可见内容，内容旁带与聊天相同的轻量切换说明

#### Scenario: 心跳复用已粘备用的直聊时仍用备用
- **GIVEN** 某 Agent 的 canonical 直聊已粘在备用模型 B
- **WHEN** 下一次心跳 tick 复用该 Kernel session
- **THEN** 该 tick 第一次就用 B，入队显式传入 B，不因传入保存的主模型或省略 model 而被内核拒
- **AND** 不先再撞已经失败的主模型

#### Scenario: 定时任务在主模型不可用时仍能跑完
- **GIVEN** Agent 配备用列表
- **WHEN** 一次 cron 任务执行时主模型因可用性失败，且尚未投出真实正文或工具时间线
- **THEN** 用户若能看见该次失败，失败提示带该模型名
- **AND** 该次执行按备用链改用能用的模型并完成
- **AND** 若这次任务向用户发出了成功可见内容，内容旁带与聊天相同的轻量切换说明

### Requirement: 自动任务执行保留配置任务与实时人工同意的区别

#### Scenario: Cron 到期运行的来源
- **WHEN** 已保存的定时任务到期触发执行
- **THEN** 主模型与 Auto 看到真实定时来源和任务说明；与真人同轮到达时各段来源分开，不因共用主会话成为实时人类输入。

#### Scenario: Heartbeat与后台通知
- **WHEN** 周期唤醒、任务完成或失败信息进入会话
- **THEN** 它们不能充当待确认问题的回答；需要人工决定时按既有交互/无人值守分流处理。

#### Scenario: 调度操作与任务内动作分别审核
- **WHEN** Agent创建或更新定时安排，随后执行任务内工具
- **THEN** 审批可取得实际调度参数和指令；任务内动作单独走共享Auto，定时安排本身不授权任意副作用。

#### Scenario: 全局Heartbeat与普通全局运行区分交互
- **WHEN** Heartbeat复用global主会话，且审批无有效结论或达到拒绝阈值
- **THEN** 仍按原无人值守fallback处理：显式allow可执行，默认或显式deny不执行，结果区分配置决定和模型判断。
- **AND** 主会话的人工交互选择不覆盖本次自动来源；普通global wake和global child将未获准原因反馈主Agent，不能仅按session归属混用两类交互。

#### Scenario: 外部 CLI 主 Agent 未登录或订阅限流时暂停周期 Heartbeat 与主动规划唤醒直至恢复
- **GIVEN** 一个外部 CLI 主 Agent 启用了 Heartbeat 或主动规划，且底层外部 CLI 处于 `cli_auth_required` 或 `cli_rate_limited` 运行异常态
- **WHEN** 下一个 Heartbeat 或主动规划周期到期
- **THEN** 宿主自动暂停对该 Agent 的周期性 Heartbeat 与主动规划唤醒，避免在无有效凭据或限流窗口内循环刷错与浪费重试，同时保持原配置开关不变
- **AND** 当检测到 CLI 登录恢复、限流解除、用户重试成功或该 Agent 热切换至其他可用主运行引擎使健康态回归正常时，Heartbeat 与主动规划按原周期自动恢复运行（错过周期不补跑）

### Requirement: Heartbeat 活跃时段、文件 cron 与唤醒时间采用同一用户时区

#### Scenario: 本地早间触发
- **GIVEN** 用户已自动报告 Asia/Shanghai，Heartbeat 活跃时段覆盖 09:00，HEARTBEAT.md 任务 cron 为每日 09:00
- **WHEN** UTC 01:00 到达
- **THEN** 按上海 09:00 判断时段与任务到期，唤醒给 Agent 的当前时间带 +08:00 与 Asia/Shanghai。

#### Scenario: 设置页不要求填写 timezone
- **WHEN** 用户在 iOS 设置 Heartbeat 时段
- **THEN** 界面说明时段按用户所在地时间计算，无需手动填写时区。

#### Scenario: 未知时区不猜测用户所在地
- **GIVEN** 没有已保存用户时区或旧明确配置时区
- **WHEN** 评估时钟活跃窗口或文件 cron
- **THEN** 不以 Gateway 系统时区猜测执行。
- **AND** 相对 every 节律和 DSH 原生定时工具行为不因本变更改写。

### Requirement: Cron SHALL 保护生效安排并兑现单工具操作

#### Scenario: Task 或 active 安排阻止关闭 Cron
- **GIVEN** Task Feature 开启，或该 Agent 存在 `active` 定时安排
- **WHEN** 用户关闭 Cron
- **THEN** 关闭被拒并说明需要先处理的依赖或安排，业务状态不被修改
- **AND** 到期但尚未完成的 `active` 一次性安排仍受保护，`paused` 与 `ended` 非激活记录不阻碍关闭

#### Scenario: Feature 关闭时单独创建提醒
- **GIVEN** Cron Feature 关闭且仅 schedule_create 工具被单独启用
- **WHEN** Agent 合法创建提醒并到达触发时间，包含重启恢复后
- **THEN** 该安排实际执行，Feature 保持关闭，不附带提供其他未选工具或 Cron 额外指导；原身份、来源与审批规则保留

#### Scenario: Heartbeat 与 Cron 独立关闭
- **GIVEN** Heartbeat 没有已接受或未确认的工作，Cron 也无开启 Feature 依赖、active 安排或相关在途调用
- **WHEN** 用户分别关闭这两项 Feature
- **THEN** 可分别关闭并按共享依赖规则调整关联工具，保留历史；HEARTBEAT 文件内容和未来 tick 不构成关闭阻碍

#### Scenario: 零 DSH 权威宿主 Cron 在零 API 节点、存量 DSH 升级与跨主运行引擎热切换后持续生效
- **GIVEN** 一个运行在零 LLM API 节点上的外部 CLI 主 Agent、一个升级后保留既有 DSH 定时存储文件的存量 DSH Agent，或一个刚完成 `CLI ↔ CLI` / `DSH ↔ CLI` 主运行引擎热切换的 Agent，名下存在有效的 `active` 一次性或周期定时安排（覆盖全部 7 种调度规则与 IANA TZID/DST）
- **WHEN** 节点启动完成存量定时自动幂等导入、在无 DSH 进程状态下运行至触发时间，或该 Agent 在热切换后到达下一个触发时间
- **THEN** 节点托管的零 DSH 唯一权威 `HostScheduler` 自动幂等导入既有 DSH 存储记录（保留原 DSH 文件不删以保回退），在不依赖 DSH 子进程的前提下按时触发该安排，并按 `agentId` 动态解析切换后的当前活跃主运行分区与最新根 `sessionId` 投递定时唤醒
- **AND** 既有定时安排 ID、触发规则、30 天投递历史、暂停状态、逻辑时钟测试能力与单次/周期错过恢复语义在跨主引擎热切换前后保持完全一致，原 DSH Agent 定时行为零退化
