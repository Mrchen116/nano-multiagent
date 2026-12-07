# gateway/agent-capabilities.md — Delta Spec (`feat-882`)

## MODIFIED Requirements

### Requirement: 可选的宿主浏览器与桌面控制

#### Scenario: 按需选择
- **WHEN** 用户关闭宿主操作工具（`computer_use`）
- **THEN** 普通会话与全部新旧委派 Worker 立即不获得该入口；启用时向主会话以及全部由主人直接授权触发的允许 Worker（包括内置 DSH Worker 与外部 Codex / Claude / Antigravity CLI Worker）自动激活公开简短工具入口，无需主 Agent 在派工或续派时手工传递授权引用参数，后续多轮主人跟进与纯内部回报续派保持与当前 Agent 配置一致，按需发现动作与输入，并在需要交互网页、复用日常登录态或操作原生窗口的任务中主动使用。
- **AND** 若派工或续派由外部事件、无人值守定时/心跳或非主人消息触发，即使 Agent 已开启 `computer_use`，宿主仍自动 fail-closed 拦截且不放行电脑操作（不影响普通非电脑操作 Worker 的正常派发）；同一主 Agent 或同一运行时宿主分区内多个已授权席位并发发起同一表面（浏览器或桌面）操作时，宿主按有序互斥保护避免无序抢占或状态错乱，释放后后续操作可正常继续。

#### Scenario: 两种浏览器身份
- **WHEN** 任务在日常 Chrome 中浏览或明确选择隔离环境（`isolated`）
- **THEN** 日常轨使用节点本机已配对的 Chrome Profile，每个任务独占后台标签页并在后台完成观察、输入与点击，不抢占用户前台窗口焦点；连接或配对不可用时说明原因与恢复入口，且明确要求隔离环境的任务不会回退到日常身份。隔离轨使用独立临时环境。截图同时返回工作区私有图片路径以便按既有发送规则回传聊天；任务结束或关闭最后一页后释放其资源并保留用户日常浏览器。

#### Scenario: 目标窗口失效与同名多窗口消歧
- **WHEN** 任务操作原生桌面窗口，且同应用存在多个窗口但未明确目标，或运行中目标窗口失效、焦点冲突或系统权限不足
- **THEN** 返回明确原因并停止向该目标输入，不自动抢占前台焦点；用户或任务确认唯一目标窗口后可继续。

#### Scenario: 复制和粘贴
- **WHEN** 已认证的节点主人在当前交办中明确请求读取刚复制的内容
- **THEN** 主会话或承接该交办的绑定 Worker（内置 DSH 或外部 CLI）可直接读取一次系统剪贴板，消费后并发调用、重试、协作者或网页正文均不能再次读取系统剪贴板；普通浏览器复制粘贴仅使用当前任务自己的内存剪贴板。

### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent

以下原生工具及子角色装配规则适用于 DSH 框架。外部 worker 使用本机 CLI 的账号、默认模型和原生 helper，消费委派内容与角色指引，只通过原 Global 对外沟通。

#### Scenario: 主会话工具选择不缩减完整事项执行能力
- **GIVEN** Global／PA 主会话的工具选择满足其日常和协调需要
- **WHEN** 主会话把完整事项交给一级 subagent
- **THEN** 一级以 DSH 默认工作能力为基础执行，可使用原生 fork、子 agent 及内部通信，不因主会话未勾选普通工作工具而失去这些能力。
- **AND** 主会话自身仍按其有效选择执行；一级工作能力不反向开启主会话未选择的工具，也不恢复运行时未装载的能力。

#### Scenario: 二级无额外产品身份
- **WHEN** 一级创建普通二级 subagent
- **THEN** 二级使用 DSH 原生子 agent 上下文与父级交办的子目标，不额外注入 Nano 身份或完整事项负责者职责，不自动复制父级历史。
- **AND** fork 继续使用原生父上下文继承，不因该规则裁改其前缀；各级来源、审批、深度、workspace 与宿主产品权限限制仍有效，用户沟通逐级经过 Global。

#### Scenario: 更新与恢复保持角色边界
- **WHEN** 修改主会话工具选择，或恢复已有一级／二级会话
- **THEN** 按该层职责恢复实际工作能力与上下文，原执行者身份和已有工作保留；主会话 fork 开关不撤销一级的原生 fork 能力。
- **AND** 共享 Feature、Skill 与扩展的选择、撤回和权限继续生效；不将其他特定范围的子任务自动升级为完整工作执行者。

#### Scenario: 按消费者角色加载指导
- **WHEN** 装配普通 Global、PA 及其内部执行者的模型请求
- **THEN** 主人身份、participant／observer 和代表主人等 PA 专属说明只给 PA 根或适用的 PA 一级；普通 Global 及其一级不携带它们，普通二级继续不注入 Nano 指导。
- **AND** 普通 Global 的 Inbox 只声明 check／read；review 和 message_id 仅声明给主 PA，实际权限检查仍由宿主执行。通用 pa_agent_id 来源归属仍适用于与 PA 的平等协作。
- **AND** 一级只获得委派来源的最小授权边界和准备交互产物后回传父级的说明，不复制主会话的 Inbox／聊天交互操作流程；详细 UI 用法按需加载。Heartbeat 协议仅由已启用 Feature 向主会话提供，不进入内部执行者。 历史恢复不产生新授权的通用提醒由上下文组件在换窗时提供，主会话和一级不重复常驻注入。 Cron 也不追加通用的定时授权／交付常驻段，沿用原生提醒与各 Schedule 工具的操作说明。 Skill 常驻仅提示修正已验证错漏、提议保存可靠可复用方法及不固化一次性细节／临时故障／未验证变通方案；编写细则按需加载 skill-creator。
- **AND** PA 的记忆修改指引按当前已生效的记忆模式选择，仅提供该模式的操作要求；模式切换后的新上下文不继续携带另一模式分支，来源策略及即时停止使用的要求保持。

#### Scenario: DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离
- **GIVEN** 当前 Agent 已启用某 Nano 插件工具，存在项目/全局 `.agents/skills/` 与 `~/.nanoassistant/builtin-skills/shared/`（PA 含 `personal/`）中的 Skill，且主 Agent 拥有 IM 聊天、正式记忆与高权管理等专属工具
- **WHEN** 主 Agent 将任务分别派给 `dsh`、`codex`、`claude` 或 `antigravity` 一级 Worker
- **THEN** 所有 runtime 的 Worker 在 Agent 开启 `computer_use` 且由主人授权触发时均由宿主自动激活 `computer_use`（无需主 Agent 在派工参数中手工开关）、均能调用当前 Agent 已启用的 Nano 插件工具（不含 `dsh-agent-context` 上下文工具）并走宿主审批、均能发现与读取项目/全局标准 Skill 与内置共享 Skill（外部 CLI 原生扫描 `.agents/skills/` 时通过指令声明配合 `explicit_denylist` 边界），并均获得对等的通用端到端闭环职责引导（自行方案、执行、核验与按需组织自身内部帮手/独立复核，不写入针对单一沙箱报错的特化补丁）
- **AND** 主 Agent 专属三类工具（IM 聊天与发言、正式记忆与角色、`agent_creation`/`events`/`propose_event_source`/`plugin_manager`/`workflow`/`task_graph`/`schedule_*`）与 7 个 `root_only` 内置 Skill 对所有 Worker 统一不可见且不可通过派工参数开启
