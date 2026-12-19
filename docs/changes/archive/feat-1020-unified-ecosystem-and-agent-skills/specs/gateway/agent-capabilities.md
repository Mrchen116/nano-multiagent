# Delta Spec: gateway/agent-capabilities

> Target: `docs/specs/gateway/agent-capabilities.md`
> Change Unit: `feat-1020-unified-ecosystem-and-agent-skills`

## REMOVED Requirements

### Requirement: PA 默认提供单一轻量国内生活生态入口 Skill，按需分层披露并按官方原生方式执行

- 原因：升级为面向 Global 与 PA 根 Agent 共用的统一生态入口 Skill（`nano-ecosystem`），纳入飞书 `lark-cli` 按需接入与三层隔离安装落点，由下方新增条款替代。

## ADDED Requirements

### Requirement: Global 与 PA 根 Agent 共用单一轻量生态入口 Skill，按需分层披露并按三层隔离落点原生执行

Gateway SHALL 随安装版本向所有 Global 与 PA 根主 Agent 默认提供单一轻量统一生态入口 Skill（`nano-ecosystem`，位于 `builtin-skills/root/`，在遗留 `single_thread` 模式下不暴露）：
- **零预装与作用域隔离**：默认仅提供极轻主目录索引，涵盖原有六项国内官方入口（高德地图、飞猪 FlyAI、携程问道、抖音官方 CLI、滴滴、美团跑腿）与飞书官方 `lark-cli` 入口的按需分层披露指引，口径面向 Global 与 PA 根 Agent 中性表述；不预装任何第三方程序、客户端仓库、外部 MCP 或共享凭据，不在 Nano 运行时封装第三方业务转发工具；所有 DSH Worker 与外部 CLI Worker 均不可见该入口 Skill；Agent 显式禁用 `nano-ecosystem`（或存量配置禁用旧名 `nano-pa-ecosystem`）在设置页、DSH 与外部 CLI 全链路归一化生效。
- **三层隔离落点、主动推荐闭环与官方原生执行**：用户只需提出业务需求，不指望用户事先知晓或点名 Skill/CLI；命中单家能力时仅加载该家指引并做最小只读探测——已就绪则直接静默执行，未就绪则由 Agent 主动介绍官方生态中可解决该需求的官方工具与配套能力并询问是否需要接入；用户确认后由 Agent 自主一次性完成安装配置、配套 Skills 落位与授权引导，就绪后自动续办原需求：
  1. **Skill 文档落点**：官方配套 Skill（如飞书 `lark-*`、抖音 `douyin-open-cli`）按需安装至当前 Agent 私有目录 `~/.nanoassistant/agents/<agentId>/skills/`（其中飞书确认接入后默认一次装齐官方全套 `lark-*` 以保证跨飞书域无缝联动，仅在用户明确要求精简时安装指定子集），不写入用户的 Git 工作目录或破坏用户既有全局 `~/.agents/skills/`，仅对当前 Agent 及其后台 Worker 生效，删除该 Agent 时随 Agent Home 一并清理；
  2. **CLI 与外部工具落点**：官方 CLI 或客户端仓库（如 `lark-cli`、`flyai`、`douyin-open-cli`、`MT-Paotui-For-Client`）安装至共享工具目录（`~/.nanoassistant/tools/` 或系统 PATH），跨同机 Agent 复用且不再散落至用户家目录根；
  3. **凭据与远程 MCP 落点**：高德/滴滴官方远程 MCP 经通用凭据卡片与动态 MCP 底座按 Agent 热挂载；携程受控 CLI 凭据优先安全复用既有本地凭证或走受控凭据卡片，且存量 PA 已绑定的旧内置携程脚本路径平滑兼容升级；凭据与登录态严禁落入工作目录或聊天正文。
- **诚实边界与安全底线**：如实区分目录可发现、本节点支持或受限、已安装配置、已授权与已验证可用五类状态；已就绪能力（含已安装并登录 `lark-cli` 的老节点）静默复用不重复安装 CLI；旅行场景飞猪与携程按需择一；抖音官方 CLI 仅承接本人作品/收藏与指定作品文本查询，扫码前必告平台与权限限制，单条公开抖音链接继续由 `nano-social-tools` 独立承接；美团跑腿不冒充通用外卖或点评；官方支持下单即在既有工具审批边界内沿用官方流程，未经用户针对具体订单明确确认前绝不产生真实扣款或履约订单；预置目录未收录的服务不冒充且不私自安装第三方包，但应主动询问用户是否需要上网调研替代方案，经用户要求和确认后可按三层落点协助评估与安装。

#### Scenario: Global 与 PA 根会话默认均具备单一轻量生态入口且零预装，Worker 与单线程不可见，显式禁用含旧名归一化
- **WHEN** 普通 Global Agent、主 PA、遗留单线程 Agent 或后台 Worker 使用默认配置启动，或存量 PA 曾显式禁用旧名 `nano-pa-ecosystem`
- **THEN** 普通 Global 与 PA 根会话均默认发现单一 `nano-ecosystem` 入口 Skill，节点不预装任何第三方 CLI/仓库/MCP/共享凭据，普通日常对话不受打扰
- **AND** 所有 DSH 与外部 CLI Worker 及遗留 `single_thread` Agent 均不可见 `nano-ecosystem`；显式禁用 `nano-ecosystem` 或存量禁用旧名 `nano-pa-ecosystem` 在设置页、DSH 与外部 CLI（含 Claude `--add-dir`）均一致生效且可正常重新开启

#### Scenario: 命中飞书或国内生态单家入口主动推荐并按三层隔离落点落地，飞书确认后默认装齐私有 Skills 且老环境平滑复用
- **WHEN** 用户在 Global 或 PA 对话中仅以自然业务语言提出飞书需求（不提及任何 Skill 名，全新环境或已安装 `lark-cli` 的老节点）或国内六家生活服务需求（含存量 PA 已保存携程受控 CLI 凭证）
- **THEN** Agent 仅加载命中的单家官方指引并先做最小只读探测；未就绪时主动向用户介绍官方方案可解决该需求、说明当前缺失项并询问是否需要接入；用户确认需要后，Agent 自主完成飞书官方全套 `lark-*` Skills 落位至当前 Agent 私有技能目录（仅当用户明确要求精简时装子集）、复用或安装 `lark-cli` 至共享工具位置并给出授权引导，不污染 Git 工作目录与其他 Agent，同会话下一轮与新会话均可直接通过 `skill` 工具发现并跨域调用；老节点检测到 `lark-cli` 与登录态就绪时无需重装 CLI
- **AND** 抖音配套 Skill 安装后收口至当前 Agent 私有技能目录且不删除用户原有全局 `douyin-open-cli`，美团跑腿仓库默认克隆至共享工具目录而非家目录根，高德/滴滴 MCP 按 Agent 隔离，存量 PA 携程受控 CLI 凭证平滑兼容新内置脚本路径

#### Scenario: 诚实区分五类就绪状态、保留抖音单链工具、严守不私装与未授权不履约边界并开放按需寻源
- **WHEN** 用户查询某入口就绪状态、触发飞书接入受阻、抖音个人作品/收藏/全站搜索/单链读取、美团跑腿、含下单能力的官方入口，或提出预置目录未收录的外部服务诉求
- **THEN** Agent 如实反馈五类就绪阶段与具体阻塞恢复步骤，不伪造查询结果；抖音对不支持的全站关键词搜索如实说明且不误导安装，扫码前完整告知平台与权限限制，单条公开抖音链接继续由 `nano-social-tools` 独立承接；美团跑腿不冒充通用外卖或点评
- **AND** 对预置目录未收录的诉求不私自安装第三方包，同时主动询问用户是否需要上网寻找官方/开源或替代方案并在用户明确确认后协助调研与隔离安装；在未经用户明确授权的任何自动化或回归验证中绝不产生真实下单、扣款或履约行为

## MODIFIED Requirements

### Requirement: PA 内置 skill 启动自举

Gateway 随包提供 PA 产品说明书、统一生态入口与产品核心内置 Skills，不再随包静态分发 27 个 `lark-*` 飞书技能包。启动时，Gateway 以当前安装包原子同步至独立托管目录 `~/.nanoassistant/builtin-skills/`，按消费角色、工作模式与门控边界分为 5 个独立分区：`root/`（7 个仅主 Agent 可见的管家/治理/生态类：`nano-ecosystem`、`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）、`shared/`（其余主 Agent 与所有 Worker 共享的领域/执行类：`nano-interactive-ui`、`nano-plugin-development`、`skill-creator`）、`personal/`（PA 根会话专属：`nano-agent-creation`、`nano-agent-management` 与 `nano-node-management`，仅 PA 根会话可见、对所有 Worker 与非 PA Agent 隐藏）、`single-thread/`（仅遗留 `single_thread` 模式挂载的 `conversation-skill-distiller`，对 Global 主 Agent、PA 与 Global 后台 Worker 物理隔离不挂载）与 `computer/`（`computer_use` Feature 门控的专属内置 Skill `nano-computer-use`）；不再将随包内置 Skills 复制写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`。这些目录是产品托管资源，本地修改和旧版本额外文件（含旧随包 `tripai-skill`、`nano-pa-ecosystem` 及旧随包 `lark-*`）不保留；用户自己的全局 Skill 位于 `~/.agents/skills/` 完全不受影响。新建与默认发现中，除随角色/模式及 Feature 门控声明为默认关闭或隐藏的内置 Skill（如 `nano-computer-use`、非 PA 下的 `nano-agent-creation`/`nano-agent-management`/`nano-node-management`、`single_thread` 下的 `nano-ecosystem`/`nano-proactive-care`/`nano-event-source-development`，以及 `global` 模式下的 `conversation-skill-distiller`）外，其余随包内置 Skills 继续保持默认启用（`default_on`）并在设置页归入全局分组。资源刷新与飞书渠道调和均不改变 Agent 已保存的 Skill 禁用名单。

#### Scenario: 内置 Computer Use Skill
- **WHEN** Gateway 完成内置 Skill 刷新，且某 Agent 的「电脑操作」运行特性处于关闭状态（含新建普通 Global / SingleThread 助手、未启用电脑操作的存量配置及手动关闭后的 PA）
- **THEN** 随包托管目录不再包含旧的 `cua-driver` 文档包，取而代之的是位于独立托管分区 `computer/` 的精简专属内置 Skill `nano-computer-use`
- **AND** 主 Agent、内置 DSH Worker 与全部外部 CLI Worker（含 Claude 目录挂载）均不会发现、挂载或加载 `nano-computer-use`（无额外禁用提示词噪音），且工作区或用户全局的同名目录不能遮蔽该内置 Skill
- **AND** 节点启动不再主动向通用命令搜索路径注入本机桌面驱动应用内部目录，受控电脑操作工具仍可通过固定应用路径正常调用本机桌面驱动
- **WHEN** 该 Agent 开启「电脑操作」运行特性（含新建 PA 默认开启态与存量兼容推导为开启的配置）
- **THEN** 主 Agent 与全部运行时 Worker 均可发现并按需加载随包的 `nano-computer-use` Skill，获得覆盖日常/隔离浏览器、配对恢复引导、本机桌面窗口消歧、剪贴板边界及高频动作速查的统一指导

#### Scenario: 新安装发现产品说明书与统一生态入口且不预置 27 个随包飞书 Skill
- **WHEN** Gateway 使用一个没有 PA 内置 skill 的全局 root 启动
- **THEN** Agent capabilities 和会话可发现产品说明书（`nanoassistant-docs`）与统一生态入口（`nano-ecosystem`），托管目录中不再包含 27 个随包 `lark-*` Skill

#### Scenario: 升级刷新自动清理旧随包飞书 Skill、旧 PA 生态目录与旧携程副本
- **GIVEN** 节点托管目录 `~/.nanoassistant/builtin-skills/` 中遗留旧版随包 `lark-*`、`personal/nano-pa-ecosystem`、`personal/tripai-skill` 或本地改写的内置目录
- **WHEN** 新版本 Gateway 启动完成内置 Skill 刷新
- **THEN** 当前包仍声明的每个内置名称呈现包内完整内容，旧随包 `lark-*`、`nano-pa-ecosystem`、`tripai-skill` 与额外文件自动清除，用户全局 `~/.agents/skills/` 中的自建 Skill 保持不变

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
- **GIVEN** 某普通 Agent 或绑定飞书渠道的 Agent 已保存禁用名单
- **WHEN** Gateway 刷新内置资源、连接或重连 IM，或启动/调和静态与托管的飞书渠道
- **THEN** 该 Agent 已保存的禁用名单保持不变，不会重置为空，也不会被物化为白名单

#### Scenario: 用户通过按需接入的飞书 Skill 建立独立 Lark 事件监听
- **WHEN** 用户在已通过统一生态按需安装飞书 Skills 的 Agent 中要求监听并处理一种 Lark 事件
- **THEN** Agent 可使用其专属目录或用户目录中的 `lark-event` Skill 建立独立监听
- **AND** 普通 Gateway Feishu 对话的入站与回复所有权不转交给该独立监听

#### Scenario: 内置 Skill 按角色与工作模式物理隔离且独立目录可执行脚本
- **GIVEN** 一个普通 Global 主 Agent、一个主 PA、由其派出的 DSH / 外部 CLI Worker（含 Claude `--add-dir`），以及一个遗留 `single_thread` Agent
- **WHEN** 检查各自可见的内置 Skills，并在 Worker 中读取内置共享 Skill 的参考文档或执行其脚本
- **THEN** `builtin-skills/root/` 下的 7 个主 Agent 专属 Skill（含 `nano-ecosystem`）对所有 Worker 不可见；`builtin-skills/personal/` 下的 3 个 PA 专属 Skill（`nano-agent-creation`、`nano-agent-management` 与 `nano-node-management`）仅对 PA 根会话可见、对所有非 PA Agent 与所有 Worker 不可见；`builtin-skills/single-thread/` 下的 `conversation-skill-distiller` 仅在遗留 `single_thread` 挂载、对 Global 主 Agent、PA 与所有 Global 后台 Worker 物理不可见；`builtin-skills/shared/` 对主 Agent 与所有 Worker 可见
- **AND** 不再向 `~/.nanoassistant/skills/` 或 `~/.agents/skills/` 写入任何随包内置 Skill 副本，脚本可从 `~/.nanoassistant/builtin-skills/` 直接执行

### Requirement: PA Agent 从有序的工作区与用户级兼容根发现 Skill

PA 为某 Agent 解析可选 Skill、prompt preview、下一轮新回复和 `skill` 时，按优先级依次搜索：
1. 该 Agent 真实 Workspace 下的 `<workspace>/.agents/skills/`（项目主标准）；
2. 该 Agent 私有专属目录 `~/.nanoassistant/agents/<agentId>/skills/`（`source: 'agent'`，按 Agent 隔离、不污染用户 Git Workspace、允许该 Agent 派出的后台 Worker 继承、在设置页归入本地 `workspace` 分组、删除 Agent 时随 Agent Home 一并清理；尚无实体 Agent 的节点级新建能力查询与提示词预览均不挂载该目录）；
3. 工作区兼容目录 `<workspace>/.claude/skills/`、`<workspace>/.codex/skills/`；
4. 用户全局 `~/.agents/skills/`（主标准）、`~/.claude/skills/`、`~/.codex/skills/`；
5. 节点独立托管的 `~/.nanoassistant/builtin-skills/` 适用子目录。

不再扫描 `<workspace>/.nanoassistant/skills/` 或 `~/.nanoassistant/skills/`。同名 Skill 只采用最先命中的版本；缺失或空的可选兼容目录不影响其他来源；Skill 运行态统计与维护元数据全部外置至 `~/.nanoassistant/agents/<agentId>/maintenance/skill-state/`，保持 `.agents/skills/` 与 `<agentHome>/skills/` 目录纯净。

#### Scenario: 工作区 Claude/Codex Skill 出现在 Agent capability 中
- **GIVEN** 某 Agent 的真实 Workspace 下 `.claude/skills/` 或 `.codex/skills/` 含有效 Skill
- **WHEN** IM 通过在线 Gateway 解析该 Agent 的 capabilities
- **THEN** 该 Skill 成为候选并携带实际命中的 location
- **AND** 同名的较低优先级副本不作为第二个候选返回

#### Scenario: Agent 私有目录 Skill 仅对所属 Agent 及其 Worker 可见且不污染 Git 工作区
- **GIVEN** 同一节点上 Agent A 与 Agent B 共存，Agent A 的工作目录指向 Git 代码仓，且在 Agent A 的 `~/.nanoassistant/agents/<agentA>/skills/` 中安装了专属 Skill（如飞书或抖音 Skill）
- **WHEN** 解析 Agent A 与 Agent B 的能力目录、启动两者的新回合、由 Agent A 派出 DSH 或外部 CLI 后台 Worker，并随后删除 Agent A
- **THEN** Agent A 及其派出的 DSH / 外部 CLI Worker 均可发现并加载该专属 Skill（在设置页归入本地 `workspace` 分组），Agent B 完全不可见该 Skill
- **AND** Agent A 的 Git 工作目录保持干净无未跟踪文件；删除 Agent A 后，其 `agentHome/skills/` 随 Agent Home 一并清理

#### Scenario: PA 新回复与 capability 使用同一同名覆盖结果
- **GIVEN** 同名 Skill 同时存在于该 Agent 的工作区、Agent 私有目录或全局 roots，且用户在 Agent 配置中未禁用该 name
- **WHEN** 用户保存配置后在既有聊天开始下一轮新回复
- **THEN** 该轮使用与 capability 中同一优先级、同一 location 的 Skill 内容

#### Scenario: 缺失兼容目录不阻断 PA Agent
- **GIVEN** Agent Workspace 未创建 `.claude/skills/` 或 `.codex/skills/`，或用户主目录未创建 `.claude/skills/`
- **WHEN** Gateway 解析 capabilities、开始新回复或处理 `skill`
- **THEN** 操作正常完成
- **AND** 其他有效 roots 中的 Skill 仍可使用

#### Scenario: 新建页只取得全局 Skill candidates
- **GIVEN** IM 正在为尚无 canonical Workspace 与 Agent Home 的新 Agent 查询 node capabilities 或 prompt preview，且 Gateway repo root 中存在工作区 Skill
- **WHEN** Gateway 返回该 node 的创建页 Skill candidates 或 preview
- **THEN** 返回的候选只来自共享全局与适用内置 roots，不包含未绑定 Workspace 或未创建 Agent 的私有目录 Skill

#### Scenario: 发现并写入标准 `.agents/skills/` 且目录无运行态脏文件
- **GIVEN** 工作区存在 `<workspace>/.agents/skills/<proj-skill>/SKILL.md`，全局存在 `~/.agents/skills/<global-skill>/SKILL.md`
- **WHEN** Agent 刷新能力目录、加载 Skill 或通过 `skill_manage` 写入 `project` / `global` Skill
- **THEN** 正常发现并写入对应 `.agents/skills/` 目录，不再扫描 `<workspace>/.nanoassistant/skills/`
- **AND** `.agents/skills/` 与 `<agentHome>/skills/` 中不产生 `.usage.json`、`.curator_state.json` 或 `.archive/` 文件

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
- **GIVEN** 当前 Agent 已启用某 Nano 插件工具，存在项目/全局 `.agents/skills/`、当前 Agent 私有目录 `~/.nanoassistant/agents/<agentId>/skills/` 与 `~/.nanoassistant/builtin-skills/shared/` 中的 Skill，且主 Agent 拥有 IM 聊天、正式记忆与高权管理等专属工具
- **WHEN** 主 Agent 将任务分别派给 `dsh`、`codex`、`claude` 或 `antigravity` 一级 Worker
- **THEN** 所有 runtime 的 Worker 在 Agent 开启 `computer_use` 且由主人授权触发时均由宿主自动激活 `computer_use`（无需主 Agent 在派工参数中手工开关）、均能调用当前 Agent 已启用的 Nano 插件工具（不含 `dsh-agent-context` 上下文工具）并走宿主审批、均能发现与读取项目/全局标准 Skill、所属 Agent 私有目录 `<agentHome>/skills/` 中的业务 Skill 与 `builtin-skills/shared/` 内置共享 Skill（外部 CLI 通过目录挂载或有界技能目录索引配合 `explicit_denylist` 边界，且批量 `lark-*` 保持低优先级不截断核心 `nano-*` 内置技能），并均获得对等的通用端到端闭环职责引导（自行方案、执行、核验与按需组织自身内部帮手/独立复核，不写入针对单一沙箱报错的特化补丁）
- **AND** 主 Agent 专属三类工具（IM 聊天与发言、正式记忆与角色、`agent_creation`/`agent_management`/`node_management`/`events`/`propose_event_source`/`plugin_manager`/`workflow`/`task_graph`/`schedule_*` 以及通用根工具 `external_credential`/`dynamic_mcp`）、7 个 `root_only` 内置 Skill（含 `nano-ecosystem`）、PA 根会话专属的 `builtin-skills/personal/`（`nano-agent-creation`、`nano-agent-management` 与 `nano-node-management`）以及位于 `builtin-skills/single-thread/` 分区的 `conversation-skill-distiller` 对所有 Global Worker 统一不可见且不可通过派工参数开启；`node_management` 同步纳入 `MAIN_AGENT_EXCLUSIVE_TOOLS`、外部 CLI `externalCliSupportedTools`/`personalOnlyCliTools` 及 iOS 客户端模型过滤，确保仅主 PA 根会话可用
