# Delta Spec: gateway / agent-capabilities

> Target: `docs/specs/gateway/agent-capabilities.md`
> Change Unit: `feat-925-pa-agent-management`

## MODIFIED Requirements

### Requirement: PA 内置 skill 启动自举

Gateway 随包提供 PA 产品说明书与当前产品定义的完整 Lark skill bundle。启动时，Gateway 以当前安装包原子同步至独立托管目录 `~/.nanoassistant/builtin-skills/`，按消费角色与门控边界分为 `root/`（7 个仅主 Agent 可见的管家/治理类：`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）、`shared/`（其余领域/执行类，主 Agent 与所有 Worker 共享）、`personal/`（PA 根会话专属：`nano-pa-ecosystem` 与 `nano-agent-management`，仅 PA 根会话可见、对所有 Worker 与非 PA Agent 隐藏）与 `computer/`（`computer_use` Feature 门控的专属内置 Skill `nano-computer-use`）；不再将随包内置 Skills 复制写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`。这些目录是产品托管资源，本地修改和旧版本额外文件（含旧随包 `tripai-skill`）不保留；用户自己的全局 Skill 位于 `~/.agents/skills/` 完全不受影响。新建与默认发现中，除随角色/模式及 Feature 门控声明为默认关闭的内置 Skill（如 `nano-computer-use`、非 PA 下的 `nano-pa-ecosystem` 与 `nano-agent-management`）外，其余随包内置 Skills 继续保持默认启用（`default_on`）并在设置页归入全局分组。资源刷新与飞书渠道调和均不改变 Agent 已保存的 Skill 禁用名单。绑定 Feishu channel 的 Agent 按单一禁用名单语义发现未被禁用的 Lark bundle，并默认沿用 Gateway 所在机器已登录的 Lark 用户身份；只有各 skill 的既有规则明确要求时才使用其他身份。

#### Scenario: 内置 Computer Use Skill
- **WHEN** Gateway 完成内置 Skill 刷新，且某 Agent 的「电脑操作」运行特性处于关闭状态（含新建普通 Global / SingleThread 助手、未启用电脑操作的存量配置及手动关闭后的 PA）
- **THEN** 随包托管目录不再包含旧的 `cua-driver` 文档包，取而代之的是位于独立托管分区 `computer/` 的精简专属内置 Skill `nano-computer-use`
- **AND** 主 Agent、内置 DSH Worker 与全部外部 CLI Worker（含 Claude 目录挂载）均不会发现、挂载或加载 `nano-computer-use`（无额外禁用提示词噪音），且工作区或用户全局的同名目录不能遮蔽该内置 Skill
- **AND** 节点启动不再主动向通用命令搜索路径注入本机桌面驱动应用内部目录，受控电脑操作工具仍可通过固定应用路径正常调用本机桌面驱动
- **WHEN** 该 Agent 开启「电脑操作」运行特性（含新建 PA 默认开启态与存量兼容推导为开启的配置）
- **THEN** 主 Agent 与全部运行时 Worker 均可发现并按需加载随包的 `nano-computer-use` Skill，获得覆盖日常/隔离浏览器、配对恢复引导、本机桌面窗口消歧、剪贴板边界及高频动作速查的统一指导

#### Scenario: 新安装发现产品说明书与完整 Lark bundle
- **WHEN** Gateway 使用一个没有 PA 内置 skill 的全局 root 启动
- **THEN** Agent capabilities 和会话可发现产品说明书与完整 Lark skill bundle

#### Scenario: 升级刷新全部随包内置 skills
- **GIVEN** 全局 root 中已有旧版或本地改写的 PA 内置 skill 目录
- **WHEN** 新版本 Gateway 启动
- **THEN** 当前包仍声明的每个内置名称都呈现包内完整内容，旧版额外文件不残留

#### Scenario: 非内置用户 skill 保持不变
- **GIVEN** 全局 root 中存在名称不属于 PA 随包内置集合的用户 skill
- **WHEN** Gateway 刷新内置 skills
- **THEN** 该用户 skill 的目录和内容保持不变

#### Scenario: 刷新失败保留旧完整目录并继续启动
- **GIVEN** 某个内置 skill 在 staging 或切换时失败，且目标已有旧完整目录
- **WHEN** Gateway 执行启动刷新
- **THEN** 该名称恢复旧完整目录、其他名称继续刷新，Gateway 继续启动并暴露失败原因

#### Scenario: backup 清理失败不遮蔽已切换的新版本
- **GIVEN** 某个内置 skill 已成功切换到当前包版本，但旧 backup 的清理失败
- **WHEN** Agent 发现或读取该名称的 skill
- **THEN** Agent 仍只发现 canonical 新版本，旧 backup 不参与 skill discovery
- **AND** Gateway 暴露 cleanup 失败原因并可继续启动

#### Scenario: 共享全局 root 的并发 Gateway 刷新保持完整版本
- **GIVEN** 两个使用不同 config 的 Gateway 共享同一个用户全局 skill root
- **WHEN** 两个 Gateway 并发刷新随包内置 skills
- **THEN** 两次完整 bundle 刷新按顺序执行，不逐 skill 交错
- **AND** 先成功的刷新不被另一失败刷新回滚，Agent 不会发现混合版本 bundle

#### Scenario: 禁用名单不因资源刷新或飞书渠道调和改变
- **GIVEN** 某普通 Agent 或绑定飞书渠道的 Agent 已保存禁用名单（关闭了部分或全部内置 / Lark skills）
- **WHEN** Gateway 刷新内置资源、连接或重连 IM，或启动/调和静态与托管的飞书渠道
- **THEN** 该 Agent 已保存的禁用名单保持不变，不会重置为空，也不会被物化为白名单

#### Scenario: 绑定飞书渠道的 Agent 默认发现完整 Lark bundle
- **GIVEN** 绑定飞书渠道的 Agent 未禁用 Lark bundle 技能
- **WHEN** Gateway 启动或调和该飞书 channel
- **THEN** 该 Agent 按单一禁用名单语义直接发现完整 Lark skill bundle，无需物化额外启用名单

#### Scenario: 用户明确请求独立 Lark 事件监听
- **WHEN** 用户要求飞书绑定 Agent 监听并处理一种 Lark 事件
- **THEN** Agent 可使用内置 Lark event skill 建立独立监听
- **AND** 普通 Gateway Feishu 对话的入站与回复所有权不转交给该独立监听

#### Scenario: 升级自动收敛旧随包携程 Skill 且不残留重复入口
- **GIVEN** 节点托管目录 `~/.nanoassistant/builtin-skills/personal/` 中遗留旧版随包 `tripai-skill`
- **WHEN** 新版本 Gateway 启动完成内置 Skill 刷新
- **THEN** 托管目录 `personal/` 保留当前随包 PA 专属 Skills（`nano-pa-ecosystem` 与 `nano-agent-management`），旧随包 `tripai-skill` 自动清除，用户全局 `~/.agents/skills/` 中的自建 Skill 保持不变

#### Scenario: 7 个管家类内置 Skill 与 PA 专属内置 Skills 均自动对所有 Worker 隐藏且独立目录可执行脚本
- **GIVEN** 一个 Global 主 Agent（含 PA）以及由其派出的 DSH 或外部 CLI Worker
- **WHEN** 检查主 Agent 与 Worker 可见的内置 Skills，并在 Worker 中读取内置共享 Skill 的参考文档或执行其脚本
- **THEN** `builtin-skills/root/` 下的 7 个管家类内置 Skill 对所有 Worker 均不可见，`builtin-skills/personal/` 下的 PA 专属 `nano-pa-ecosystem` 与 `nano-agent-management` 仅对 PA 根会话可见、对所有 Worker 与非 PA Agent 均不可见；`builtin-skills/shared/` 对主 Agent 与所有 Worker 均可见
- **AND** 不再向 `~/.nanoassistant/skills/` 或 `~/.agents/skills/` 写入任何随包内置 Skill 副本，脚本可从 `~/.nanoassistant/builtin-skills/` 直接执行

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
- **GIVEN** 当前 Agent 已启用某 Nano 插件工具，存在项目/全局 `.agents/skills/` 与 `~/.nanoassistant/builtin-skills/shared/` 中的 Skill，且主 Agent 拥有 IM 聊天、正式记忆与高权管理等专属工具
- **WHEN** 主 Agent 将任务分别派给 `dsh`、`codex`、`claude` 或 `antigravity` 一级 Worker
- **THEN** 所有 runtime 的 Worker 在 Agent 开启 `computer_use` 且由主人授权触发时均由宿主自动激活 `computer_use`（无需主 Agent 在派工参数中手工开关）、均能调用当前 Agent 已启用的 Nano 插件工具（不含 `dsh-agent-context` 上下文工具）并走宿主审批、均能发现与读取项目/全局标准 Skill 与 `builtin-skills/shared/` 内置共享 Skill（外部 CLI 原生扫描 `.agents/skills/` 时通过指令声明配合 `explicit_denylist` 边界），并均获得对等的通用端到端闭环职责引导（自行方案、执行、核验与按需组织自身内部帮手/独立复核，不写入针对单一沙箱报错的特化补丁）
- **AND** 主 Agent 专属三类工具（IM 聊天与发言、正式记忆与角色、`agent_creation`/`agent_management`/`events`/`propose_event_source`/`plugin_manager`/`workflow`/`task_graph`/`schedule_*` 以及通用根工具 `external_credential`/`dynamic_mcp`）、7 个 `root_only` 内置 Skill 与 PA 根会话专属的 `builtin-skills/personal/`（含 `nano-pa-ecosystem` 与 `nano-agent-management`）对所有 Worker 统一不可见且不可通过派工参数开启
