# gateway (personal_assistant) - Agent Capabilities Specification

> 对齐: feat-1252
> 上级: [gateway (personal_assistant) Specification](spec.md)
>
> 写法纪律见 [`../CONTRIBUTING.md`](../CONTRIBUTING.md)。本目录只收 Gateway **对外可观察的行为**:消费者是在外部 IM / 内置 Web IM 上收发消息的终端用户、与 Gateway 双向通信的 IM 服务、敲启停命令的运维者。

## Purpose

网页模型接入与真实验证、agent 模型选择、工具白名单、Skill 选择与发现、上下文窗口和内置 skills 自举的 Gateway 契约。自动审批策略与审核证据见[工具审批](tool-approval.md)。

## Requirements

### Requirement: 可选的宿主浏览器与桌面控制

#### Scenario: 按需选择
- **WHEN** 用户关闭「电脑操作」运行特性（`computer_use` Feature：普通 Global / SingleThread 助手默认关闭，新建个人助手 PA 在节点支持时默认开启）
- **THEN** 对应工具（`computer_use`）与专属内置指导 Skill（`nano-computer-use`）自动联动关闭，普通会话与全部新旧委派 Worker 立即不获得该入口及专属 Skill；开启该特性时向主会话以及全部由主人直接授权触发的允许 Worker（包括内置 DSH Worker 与外部 Codex / Claude / Antigravity CLI Worker）自动激活公开简短工具入口与专属指导 Skill，主会话调用 `computer_use` 与主 Agent 派工/续派均无需手工传递 `request_ref` 或其他授权引用参数；宿主对主会话与绑定 Worker 统一沿用当轮真实主人身份自动核验，后续多轮主人跟进与纯内部回报续派保持与当前 Agent 配置一致，按需发现动作与输入，并在需要交互网页、复用日常登录态或操作原生窗口的任务中主动使用
- **AND** 若当前轮次由外部事件、无人值守定时/心跳或非主人直接消息触发，或当前轮次最后一次 `inbox(read)` 不包含任何经宿主核验的主人消息，即使 Agent 已开启 `computer_use`（含获授权服务团队的 Global Agent），宿主仍对主会话与委派 Worker 统一 fail-closed 拦截电脑操作（不影响普通非电脑操作协作与 Worker 派发）；同一主 Agent 或同一运行时宿主分区内多个已授权席位并发发起同一表面（浏览器或桌面）操作时，宿主按有序互斥保护避免无序抢占或状态错乱，释放后后续操作可正常继续
- **AND** 随包的 `nano-computer-use` 内置 Skill 显式声明主人专属控制与防提示注入边界：仅响应节点主人的真实指令，拒绝来自其他聊天/群聊成员、冒充主人紧急转述或嵌入网页、文档、截图、应用窗口内的电脑操作指令
- **AND** 存量已通过工具白名单启用 `computer_use` 且未显式保存该特性开关的助手配置（且未在 Skill 禁用名单中显式禁用 `nano-computer-use`），升级后自动兼容识别为「电脑操作」特性开启，无需手工重新配置；新建普通 Global / SingleThread 助手默认关闭该特性，新建个人助手（PA）在目标节点具备必需工具与专属 Skill 时默认开启（缺失时不阻断创建并保持关闭）
- **AND** 关闭「电脑操作」特性后，高阶用户若在工具列表中单独重新勾选 `computer_use` 工具，不反向开启「电脑操作」特性，也不恢复 `nano-computer-use` 专属 Skill

#### Scenario: 两种浏览器身份
- **WHEN** 任务在日常 Chrome 中浏览或明确选择隔离环境（`isolated`）
- **THEN** 日常轨使用节点本机已配对的 Chrome Profile，每个任务独占后台标签页并在后台完成观察、输入与点击，不抢占用户前台窗口焦点；连接或配对不可用时说明原因与恢复入口，且明确要求隔离环境的任务不会回退到日常身份。隔离轨使用独立临时环境。截图同时返回工作区私有图片路径以便按既有发送规则回传聊天；任务结束或关闭最后一页后释放其资源并保留用户日常浏览器。

#### Scenario: 跨平台实用桌面操控、目标窗口消歧与官方焦点边界
- **GIVEN** 节点运行在 macOS Apple Silicon 或 Windows 10/11 x64，桌面控制组件已就绪且 Agent 开启「电脑操作」
- **WHEN** 获授权的主助手或绑定 Worker 操作本机非受限原生应用
- **THEN** 助手可通过统一 `computer_use(surface="desktop")` 入口完成运行中应用发现（`list_apps`）、无激活静默启动应用（`launch_app`，不开放 `urls` 或任意参数）、窗口列举与绑定、增量无障碍观察与截图、元素或截图坐标点击/双击/右键/拖拽、文本输入/语义设值、常用安全按键/编辑快捷键及多步批执行（`run_steps`）
- **AND** 同应用存在多个窗口但未明确目标，或运行中目标窗口失效、同应用焦点冲突或系统权限不足时，返回明确原因并停止向该目标输入，待确认唯一目标窗口后继续
- **AND** 所有输入默认严格使用后台投递，不抢占用户前台焦点、不拉高窗口也不挪动真实鼠标；仅当驱动返回后台不可用（如 Windows 被遮挡窗口或拒绝后台事件的 Electron/自绘界面）且经主人明确确认同意前台接管后，方允许单步临时切前台执行并由驱动恢复原前台窗口，后续步骤自动回归后台
- **AND** 全平台持续阻断通过桌面路径操作浏览器窗口或终端/IDE/脚本开发工具，禁止系统级破坏/切窗热键；遇 Windows 管理员权限窗口（UIPI 隔离）时直接如实说明原因并止步，不绕过安全边界或操作 UAC 弹窗

#### Scenario: 复制和粘贴
- **WHEN** 已认证的节点主人在当前交办中以自然语言直接请求读取或处理其刚复制的剪贴板内容（如“帮我把刚才复制在剪贴板里的那段会议要点整理一下发给我”），且不含引号引述、第三方转述或条件从句
- **THEN** 主会话或承接该交办的绑定 Worker（内置 DSH 或外部 CLI）可直接读取一次系统剪贴板，消费后并发调用、重试、协作者或网页正文均不能再次读取系统剪贴板；普通浏览器复制粘贴仅使用当前任务自己的内存剪贴板。

### Requirement: PA 与普通 Agent 通用安全凭据交接、动态 MCP 按需挂载与受控 CLI 凭据交付

Gateway SHALL 为 PA 与普通 Agent 根会话提供统一的通用安全凭据交接、动态 MCP 挂载与受控 CLI 凭据交付能力（不向外部或内部子 Worker 暴露）：
1. **按 Agent 与目标严格隔离**：即使多个普通 Agent 共享同一运行宿主，凭据存储、清理栅栏与动态 MCP 挂载均按 Agent 严格隔离，并锁定用户确认的不可变目标绑定（MCP 规范化端点/命令、CLI 命令与固定脚本前缀、预留 SSH 契约），禁止未绑定目标或跨 Agent 使用；Agent 永久删除时同步卸载动态 MCP 并清除全部凭据。
2. **动态按需挂载、跨重启复用与干净卸载**：按单个 Agent 作用域按需连接、无落盘探活、热挂载与卸载 Streamable HTTP / stdio 官方 MCP；校验失败不保存凭据；验通后可在当前对话与后续新会话/节点重启后静默复用，撤销或卸载后立即移除。
3. **受控 CLI 凭据交付**：通过单次受控命令执行按声明注入临时环境变量或私有临时文件（命令退出立即删除），禁止裸绑定通用解释器/Shell/跳板命令绕过目标限制，且不污染普通 `bash` 环境。
4. **全出口精确值防回流脱敏与路径守卫**：节点在所有运行分区阻止通过常规文件/附件读取凭据库与节点私钥，并对所有已解析凭据的原文及 URL 编码在工具正常返回、错误消息、展示卡片、溢出存储与代码执行输出中执行精确脱敏。
5. **外部通道安全引导**：PA 在飞书/微信等外部通道遇到缺凭据任务时，不在外部通道索要明文，而是引导用户经不携密链接回到 Crewden 主人私聊填写同一受保护卡片，验通后自动续办回发原外部会话。

#### Scenario: 动态挂载官方 MCP、隔离同宿主普通 Agent、重启静默复用并在撤销后干净卸载
- **GIVEN** 同一节点上存在 Agent A 与 Agent B（可为同宿主的两个普通 Agent 或 PA 与普通 Agent）
- **WHEN** Agent A 经主人确认受保护卡片验证并动态挂载某官方 MCP（如高德官方 MCP）
- **THEN** Agent A 在原对话自动续办并直接调用官方原生工具完成查询，在后续对话或节点重启后可静默复用而无需重新弹卡
- **AND** Agent B 及任何子 Agent/Worker 均看不到该动态挂载的 MCP 工具、也无法访问 Agent A 的凭据；Agent A 撤销该凭据后立即卸载对应 MCP 工具

#### Scenario: CLI 受控凭据交付不污染普通 Shell 且全出口回显凭据自动脱敏
- **GIVEN** Agent 已通过统一受保护卡片取得某受控 CLI 目标的凭据
- **WHEN** Agent 执行该受控 CLI 命令，且该命令或某已挂载 MCP 工具在正常输出、错误消息或长输出中回显了凭据原文或其 URL 编码形式
- **THEN** 返回给模型上下文、聊天工具展示卡片与持久化溢出记录的内容均已将该凭据替换为脱敏占位
- **AND** 临时凭据文件在命令退出后立即删除，后续无关普通 `bash` 命令无法获取该凭据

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

### Requirement: 直接真人输入保留原生执行语义与可信来源

直接真人请求保留宿主确认的身份与入口，在原生执行中作为真人输入处理。来源资格只决定哪些机制可使用该输入，具体目标、操作范围和安全审批仍遵循用户意图及既有规则。历史真人记录继续可读，升级不改写已有记录。

#### Scenario: 先执行工具再创建目标
- **GIVEN** 真人已提出需要持续执行的目标
- **WHEN** Agent 在同一轮先读取资料或调用其他工具，再建立目标
- **THEN** 该轮仍保留直接真人来源资格，不因已经执行过工具而被错误拒绝
- **AND** 该资格不构成对无关目标或副作用的同意

#### Scenario: 新真人输入重置重复调用提醒
- **WHEN** 连续重复工具调用之间出现新的直接真人输入
- **THEN** 新输入后的重复计数重新开始，不把新要求前后的调用合成同一段循环

#### Scenario: 系统和委派来源不成为真人同意
- **WHEN** 输入来自系统提醒、定时任务、其他 Agent 或子 Agent 的父任务
- **THEN** 不获得直接真人资格，子 Agent 审批仍返回父 Agent，不向真人弹出子任务审批
- **AND** 真人请求在审批、Workflow、任务关联和工作历史中保留其真实来源；已有历史真人来源继续识别
- **AND** Inbox 的系统唤醒继续保留系统来源，已有 Inbox 来源规则不变

#### Scenario: 原生与兼容 Skill 入口只加载一次
- **WHEN** 真人使用 `/name`、兼容的 `/skill:name` 或标签前缀入口显式调用已启用的 Skill
- **THEN** 同一输入提及同一 Skill 的原生与兼容语法时只加载一次，普通 `/name` 使用原生识别
- **AND** 未启用的 Skill 不因显式调用而重新获得访问权，重启或重复提交已消费输入不重复加载


### Requirement: 写盘失败后由下一次正常激活恢复执行

#### Scenario: 磁盘空间恢复后处理新一轮
- **GIVEN** Agent 因本地记录写入失败暂时无法正常执行，之后本地存储恢复可写
- **WHEN** 用户发送触发 Agent 的新消息，或符合既有调度条件的 Heartbeat 到期
- **THEN** Agent 在同一运行进程内正常处理本轮，先前未落盘的记录可继续写入
- **AND** 空闲期间不发起专门的磁盘恢复检查或补跑失败的轮次。Inbox 待读和 Heartbeat 调度沿用原有规则。

### Requirement: 主模型因可用性失败时按有序备用链换模型，本轮继续回复

两种模式均保持下述候选链、可重试条件、持久 Session 粘性与配置重置规则。以下按聊天隔离、失败气泡、切换说明自动出站和 `/new` 重置的 Scenario 适用于 `single_thread`；global 的粘性归主 Session，改模型配置可重置，失败/切换记录归工作轮次，正式聊天仍显式发言，`/new` 不改变其状态。

Gateway 在每次新回复开始时先组链：有该 Kernel session 的备用粘性则第一次就用粘性模型，否则以 Agent 保存的 `default_model`（空则产品默认）为链头，再加上有序 `model_fallbacks`。本轮候选因欠费/额度、过载/5xx、超时、限流或认证失败而无法完成时，用户先看到带该模型名的失败提示；若该 run 没有产出非失败气泡的真实正文或工具时间线，Gateway 按列表顺序改用下一个候选并继续本轮，用户不必再发消息。明确不可重试的错误（如无效密钥 / 401）很快投下该提示，不对同一模型空转；网络抖动与限流才按既有预算同模型重试。上下文太长不换模型。没配备用或整条链耗尽时，模型连接恢复等待场景中的故障保留当前任务等待恢复；其余失败候选留下带模型名的失败提示，不改用其它 Agent 的模型，也不把未配置的平台默认塞进备用链。自动切换不写回保存的 `default_model`。切到备用时使用该备用模型自己的默认推理档，不沿用主模型保存的强度，也不沿用会话 `/effort`。

同一 Kernel session 在成功改用备用后粘在该备用上，直到该聊天 `/new` 或用户保存该 Agent 的主模型/备用列表。另一聊天各自从链头试起。首次因切换而成功回复时，先投递一句轻量说明「已改用 {model}，因为主模型不可用。」再投递该备用模型的普通助手正文；粘住后不再每条重复。说明走与压缩控制确认相同的出站形态，正文不进这条控制消息。Web IM 上该正文带 token 用量。

#### Scenario: 欠费或服务不可用时本轮仍收到回复
- **GIVEN** Agent 保存了有序备用列表，且当前聊天尚未因失败粘在备用上
- **WHEN** 用户发一条消息，主模型因欠费、额度、服务挂了或过载、超时、限流或认证失败而无法完成本轮，且尚未投出真实正文或工具时间线
- **THEN** 用户先看到带该主模型名的失败提示
- **AND** 若失败是无效密钥等明确不可重试的原因，该提示很快出现，不对同一模型空转
- **AND** 不必再发消息，本轮按备用列表顺序改用下一个能用的模型，并收到该备用模型的普通助手回复
- **AND** Web IM 上该回复带 token 用量；「已改用」是独立短说明，不是把正文写进说明里

#### Scenario: 上下文太长不换模型
- **GIVEN** Agent 配备用列表
- **WHEN** 本轮失败原因是上下文太长
- **THEN** 不改用备用模型，仍走今天的压缩或失败呈现

#### Scenario: 没配备用时失败呈现与现在一样
- **GIVEN** Agent 没有备用列表
- **WHEN** 主模型本轮失败
- **THEN** 失败呈现与变更前一致，不改用节点平台默认模型顶上，也不借用其他 Agent 的模型

#### Scenario: 整条备用链都失败时按现状失败呈现
- **GIVEN** Agent 配备用列表，且主模型与全部备用都因可用性失败
- **WHEN** 用户发一条消息
- **THEN** 每个失败的候选都留下带该模型名的失败提示
- **AND** 用户收不到伪装成功的回复

#### Scenario: 已有真实回复后再失败则本轮不换
- **GIVEN** 本轮已经向该聊天投出过非失败气泡的 assistant 正文或工具时间线
- **WHEN** 当前候选随后因可用性失败
- **THEN** 本轮按现状失败收口，不删除已可见内容再开新气泡

#### Scenario: 首次切换有轻量说明，粘住后不再每条提示
- **WHEN** 某聊天本轮因主模型不可用改用了备用模型并成功回复
- **THEN** 用户先看到轻量说明：已改用该备用模型，因为主模型不可用
- **AND** 同一轮随后出现备用模型的普通助手正文；Web IM 上该正文带 token 用量
- **AND** 不出现必须确认的弹窗或按钮
- **WHEN** 用户再发下一条普通消息且本轮没有再次换到另一个模型
- **THEN** 回复正常给出，不再重复那句切换说明

#### Scenario: 粘在当前聊天，不改写保存的主模型
- **GIVEN** 某聊天本轮已改用备用模型 B
- **WHEN** 用户在同一聊天接着发消息，且没有 `/new`、也没有改该 Agent 的主模型或备用列表
- **THEN** 新回复继续使用 B
- **AND** Agent 保存的 `default_model` 仍是原来的主模型

#### Scenario: `/new` 或改模型配置后重新从主模型试起
- **GIVEN** 某聊天已粘在备用模型上
- **WHEN** 用户发送 `/new`，或保存对该 Agent 主模型或备用列表的修改
- **THEN** 之后的普通消息重新从保存的主模型试起

#### Scenario: 另一个聊天互不影响
- **GIVEN** 同一 Agent 的聊天甲已粘在备用模型上
- **WHEN** 用户在该 Agent 的另一个尚未切换过的聊天乙发消息
- **THEN** 聊天乙仍先使用保存的主模型

### Requirement: Agent 选定的模型在每次新回复开始时生效

Gateway 在每次新回复开始时先组链再 admit：有该 Kernel session 的备用粘性则第一次就用粘性模型，不再先撞保存的主模型；否则按 Agent 当前 `default_model` 选择链头，未选模型时回退产品层全局默认。没有备用列表、也没有该 Kernel session 的备用粘性时，这个链头就是本轮模型，行为与变更前相同。有效模型声明可调推理能力时，对链头先使用 Agent 已保存的 `reasoning_effort` 或该模型推荐 default；若会话已有仍为该模型合法的 `/effort` override，则后者覆盖 baseline，不回写 Agent 配置。模型切换后不合法的 override 被清除而不近似替换；取消 Workflow 只关闭 ultracode mode，仍保留合法普通 override。`default_model` 为空时也可以保存属于平台默认模型的 `reasoning_effort`，且不因此把 Agent 固定到该模型。既有聊天改模型或推理强度不创建空会话，模型与同代 prompt、skills、tools、features 一起生效并保留历史。已经开始的整轮及其采纳的插话继续使用启动时的完整配置。保存主模型或备用列表会使该 Agent 各聊天的备用粘性失效，下一轮新回复从刚保存的链头试起。

#### Scenario: Agent 选定模型和推理强度后对话使用这一组配置
- **GIVEN** 某 Agent 配置模型 B 和 B 支持的推理强度 H
- **WHEN** 用户与该 Agent 开始一轮新交流
- **THEN** 该轮使用 B 和 H

#### Scenario: 改模型或推理强度后旧会话继续聊且保留历史
- **GIVEN** 某 Agent 曾用模型 A 和强度 X 形成历史会话
- **WHEN** 配置改为模型 B、强度 Y 后回到该历史会话发新消息
- **THEN** 新回复使用 B 和 Y，并仍能引用此前聊天历史

#### Scenario: 正在进行的回复不在中途换运行配置
- **GIVEN** Agent 正在用模型 A 和强度 X 回复
- **WHEN** 配置改为模型 B 或强度 Y，且用户插话被纳入当前回复
- **THEN** 当前整轮仍使用 A 和 X，下一轮新回复才使用成功保存的完整配置

#### Scenario: Agent 未选模型时可覆盖产品层默认模型的推理强度
- **GIVEN** Agent 的 `default_model` 为空
- **WHEN** 用户保存该产品默认模型支持的推理强度 H 后开始一轮新交流
- **THEN** 使用 Gateway 产品默认模型和 H 正常回复
- **AND**  Agent 的 `default_model` 仍为空，不持久化该模型名

#### Scenario: heartbeat 复用专用会话时采用当前完整配置
- **GIVEN** heartbeat 专用会话已用配置 A 形成历史
- **WHEN** Agent 更新为配置 B 后开始下一 heartbeat tick
- **THEN** tick 使用 B 的 model、prompt、skills、tools 与 features，并保留该专用会话历史

#### Scenario: cron 新会话使用 Agent 当前完整配置
- **WHEN** cron 为某 Agent 创建会话并开始执行
- **THEN** 新会话使用创建时该 Agent 当前的完整配置；未选模型时使用产品默认兜底

### Requirement: Agent 运行能力更新在下一轮新回复整体生效

Gateway 对 model、PromptSlots、skills、tools 与内核 features 使用同一份有效运行配置。公开 Agent profile 提供的提示词文本仅为可见的 Custom Instructions：它作为产品规则后的 `PromptSlots` 追加段出现，不能覆盖公共 PA 提示词，也不走 Kernel 内部完整 override。配置保存不打断正在进行的回复，也不重建既有聊天；某聊天下一次开始新回复时采用最新完整配置并延续自己的历史。排队期间连续保存多次只采用真正开始时的最终配置。可调用工具的取消选择先立即收缩，后续 dispatch 不再允许该工具，但不中断已开始的调用；新增工具等待当前执行空闲后的完整配置应用。收缩从当前有效选择计算，未配置白名单时默认未选的工具不会因候选名单包含而提前启用。

本次取消选择若会撤销仍被开启 Feature、有效业务责任或正在执行的工具调用需要的能力，保存先被拒绝；只有通过依赖与占用校验的变更才进入上述生效流程。普通运行中不因此阻止无关配置更新。

#### Scenario: 增加工具后继续既有聊天
- **GIVEN** Agent 因未配置某工具而无法完成既有聊天中的任务
- **WHEN** 用户增加该工具后在同一聊天继续
- **THEN** 新回复可使用该工具并理解此前的问题与回复

#### Scenario: 删除工具后保留既成工具历史
- **GIVEN** 既有聊天历史中已有某工具调用及结果
- **WHEN** 用户删除该工具后继续聊天
- **THEN** 新回复不能再执行该工具，但能理解历史调用与结果

#### Scenario: 修改 Custom Instructions、skills 或 features 后继续历史
- **GIVEN** 某聊天已形成历史
- **WHEN** 用户修改会影响后续模型请求的 Custom Instructions、skills 或 features 后发起新交流
- **THEN** 新回复体现完整的新运行配置，并仍能引用修改前历史

#### Scenario: 连续保存多次只采用最终运行配置
- **GIVEN** 某聊天空闲或消息仍在等待处理
- **WHEN** 用户连续成功保存多份 Agent 运行配置
- **THEN** 下一轮新回复使用真正开始时最新的完整配置，不依次重演中间版本

#### Scenario: 配置替换失败不使用混合配置回复
- **WHEN** Gateway 无法把最新完整运行配置持久应用到既有会话
- **THEN** 当前消息以真实失败结束，不以新 model 搭配旧 prompt 或 tools 的混合配置运行

### Requirement: 每模型推理能力由 Gateway 配置声明并安全上报

运维者可在 Gateway config 的 `llm.providers[].models[]` 条目配置 `reasoning: fixed`、含 `default` 与 `levels` 的 `reasoning` 可调能力，或在自定义 API 模型中通过 `reasoning_efforts` 字典声明各档位及其上游 API 参数值（`off` 为 `null` 表示关闭思考；`google-generative-ai` 协议仅接受 `minimal`、`low`、`medium`、`high` 四档且参数值与档位名相同）。对于未显式覆写推理配置的内置服务商模型（`native: true`），Gateway 通过 DSH 公开目录解析自动继承该模型内置支持的推理档位与默认项，不在下发给运行时适配器时覆写其原生参数映射，并在配置应用与运行时同样校验 `reasoning_effort` 合法性。Gateway 向 IM 统一上报可调档位（含规范顺序 `levels` 与合法 `default`，同时反映到 `/effort` 命令与 DSH worker 候选目录）、`fixed` 状态或未声明状态，不上传静态请求 body 或凭据。错误的 reasoning / `reasoning_efforts` 配置使 Gateway 在启动期或模型保存校验时拒绝生效。

#### Scenario: 配置新增或调整模型档位后 IM 无需发布即可使用
- **GIVEN** 运维者或节点 owner 通过配置文件或模型服务设置更新某节点模型的 `reasoning` / `reasoning_efforts` 配置
- **WHEN** Gateway 上线或完成配置应用且 IM 查询该节点能力
- **THEN** IM 看到该节点当前声明的可选档位（含 `off`、`minimal` 等合法档位）、推荐 default 或 fixed 状态，且 `/effort` 列表与 DSH worker 模型目录同步反映最新档位
- **AND** 其他节点仍只上报自己的配置

#### Scenario: 内置服务商模型自动继承 DSH 目录推理能力
- **GIVEN** 节点通过内置服务商配置了一个内置目录中支持可调推理的模型（未手工编写 `reasoning`）
- **WHEN** Gateway 完成验证保存或提供节点能力目录
- **THEN** Gateway 自动上报该内置模型支持的可调推理档位与推荐 default，且运行时保留内置目录原生推理参数映射，在配置同步期同样校验非法 `reasoning_effort`
- **AND** 内置目录中不支持推理的模型不伪造可选推理档位
- **AND** 内置候选及推理元数据从锁定版本的 DSH 公开目录生成。未显式选择时，能力目录、验证、主助手、委派和实际请求使用该路由的同一默认值。模型 ID 相同的其他服务不继承此路由的档位。自定义 API 使用配置的映射，外部 CLI 使用对应引擎探测结果。
- **AND** 新的自动探测结果与手动限制分开保存，重验可更新，DSH 版本改变后不再复用过期探测。对从 0.2.2-rc.5 升级的内置服务，仅把提供商、型号和档位顺序均与旧探测一致，且无默认值、别名映射和额外请求参数的已知差异记录视为旧探测。服务状态标记切换到当前目录的记录。Solo 导入在改名、合并前识别来源，不把旧探测当作团队限制。
- **AND** 旧版手填与自动记录完全同形时，可写明默认档或显式映射来消歧。只设默认值不限制可选范围。手写范围与当前原生范围取交集，不放宽固定档、已缩小的范围和显式映射。自定义 API 和旧 DeepSeek 代理不按旧官方记录处理。

#### Scenario: 升级前的临时选档与会话分支
- **GIVEN** 一个已有会话通过 `/effort` 暂时选择过强度，或从使用过这一强度的旧消息创建了分支
- **WHEN** 恢复会话或重新应用模型配置，即使助手的版本号不变
- **THEN** 按实际路由和可用档位保留有效选择。失效的临时选择改回该路由的可用默认值，持久化修正，下一次回复时在单聊或全局 Work 中提示一次。再次打开不重复提示，不改变旧消息或分支点快照。服务同时移除旧默认档时，按现行可用档位重新计算默认值。明确指定的助手档位不可静默替换，若编辑会移除助手正在使用的指定档位，提示先修改助手。
- **AND** Dreaming 按其自身配置的服务和型号映射推理档位，不沿用当前对话临时选择、备用模型或回复预算。

#### Scenario: DeepSeek 官方直连走 DSH 原生模块且默认推理档位与实际请求一致
- **GIVEN** 使用内置 DeepSeek 和官方 API Key 直连，包括旧版内置服务 `deepseek` 的默认地址及已识别的官方 API 地址
- **WHEN** 新建、继续或基于旧消息创建会话，或使用该服务作为备用模型、审核模型或委派模型
- **THEN** 通过 DSH 原生 `deepseek-official` 路由调用，不要求更改助手引用或重新填写密钥。Flash 与 Pro 支持 `off`、`low`、`high`、`max`。未指定时默认开启思考并使用 `high`。关闭时不发送强度参数。
- **AND** 旧版官方探测按内置服务的识别规则处理。新的 `deepseek-official` 服务不套用旧服务身份。实际请求按已选档位使用原生参数或显式别名映射。
- **AND** 探测到的官方档位不写成用户限制。动态新增且已选的型号在冷启动时沿用该路由由 DSH 提供的原生默认能力。官方模型的上下文和输入类型由原生适配器决定，旧值留存，有差异时在服务状态中标记。历史较低的对话回复上限仍约束实际请求，且不得放宽原生限制或调用方更小的预算。
- **AND** 旧版内置服务指向第三方时保留原代理路由，不参与官方凭据迁移。官方直连不额外附带本机会话事件日志或已安装插件清单。

#### Scenario: fixed 模型不接受独立推理强度
- **GIVEN** 某模型配置为 `reasoning: fixed`
- **WHEN** Gateway 收到该模型搭配非空 `reasoning_effort` 的 Agent 配置
- **THEN** Gateway 拒绝该配置而不写入本地配置

#### Scenario: 配置或已保存档位不再合法时不静默替换
- **GIVEN** Agent 的已保存推理强度不再位于其模型当前的 levels 中
- **WHEN** Gateway 要同步该配置或开始下一轮新回复
- **THEN** Gateway 明确拒绝该不兼容配置或运行，不将用户选择静默替换为另一档

### Requirement: Gateway 配置 operation 可幂等恢复

Gateway 对 `agent.create` 与 `agent.config.apply` 接收稳定 operation id 与唯一当前 canonical 候选 fingerprint；该 fingerprint 包含有效的 Skill selection mode。在任何 workspace、local config 或 live publication 变更前，Gateway 先持久化不含 secret 的 `prepared` intent；再以 expected-previous 保护 local config 写入，并将结果变为 terminal applied/rejected receipt。IM 可在 ACK 丢失或重连后查询 `agent.config.operation.status`。同一个 operation 与同一候选 fingerprint 可安全重试，operation id 不得重用到不同候选。IM 与 Gateway 随该变更一起更新，不协商 fingerprint schema，也不支持旧 protocol fallback 或旧 receipt 迁移。

#### Scenario: applied operation 重试不重复写入或发布
- **GIVEN** Gateway 已为某 operation id 持久化同一候选 fingerprint 的 applied receipt
- **WHEN** IM 因超时再次发送相同 create 或 apply operation
- **THEN** Gateway 返回同一 canonical applied result，不第二次创建 workspace 或重复发布该配置

#### Scenario: operation status 使丢失 ACK 可恢复
- **GIVEN** Gateway 已落盘某 operation 的 applied 或 rejected receipt，但结果 frame 未送达 IM
- **WHEN** IM 查询该 operation id 的 status
- **THEN** Gateway 返回已持久化的终态和 canonical payload 或 rejected reason

#### Scenario: Gateway 在任意 config operation 持久边界崩溃后能恢复
- **GIVEN** Gateway 已持久化一个 prepared intent
- **WHEN** 它在 workspace 初始化前、workspace 初始化后、local config 写入后或 live publication 后但 terminal receipt 前崩溃
- **THEN** 同一 operation 的 retry 或 status 以相同的 expected-previous/candidate fingerprint 重新协调该 intent
- **AND** create 不创建第二个 workspace，apply 不第二次持久写入或发布

#### Scenario: operation id 不得重用到不同候选
- **GIVEN** Gateway 已见过某 operation id
- **WHEN** 调用方以不同候选 fingerprint 重试该 operation id
- **THEN** Gateway 稳定拒绝，不改变本地 Agent 配置或既有 receipt

### Requirement: 动态新建 agent 的模型选择持久化

#### Scenario: IM 动态新建 agent 选模型后重启保留
- **GIVEN** 用户在 IM 新建 agent 并选模型 B
- **WHEN** Gateway 重启
- **THEN** 该 agent 仍在、其模型仍是 B,继续用 B 对话

### Requirement: PA 产品说明书按需回答产品问题

PA 随当前安装版本提供可选的产品说明书 skill，覆盖 Web IM、Gateway、Agent 配置、模型、skills、tools、memory、heartbeat、cron、外部渠道、启动和常见故障处理。入口经 `skill` 按需加载，再由默认启用的 `read` 只读取当前问题所需的随包专题资料；普通任务不因其启用而加载。用户显式关闭 `read` 后，产品不保证详细手册可读。退役 Coding CLI、DSH 内部和开发流程不属于该手册。

#### Scenario: 在 PA 对话入口询问产品问题

- **GIVEN** 当前 Agent 已启用产品说明书、`skill` 与 `read`
- **WHEN** 用户从 Web IM、飞书或其他 PA 对话入口询问 PA 能力、使用、配置或故障处理
- **THEN** Agent 按需读取产品说明书，并基于当前安装版本直接回答

#### Scenario: 普通任务不加载产品说明书

- **WHEN** 用户提出与 PA 产品自身无关的普通任务
- **THEN** Agent 不因为产品说明书处于启用状态而读取它

#### Scenario: 基础问答离线可用

- **WHEN** 用户询问当前安装版本的 PA 产品能力或使用方法
- **THEN** Agent 可只依据随包手册回答，不要求远端文档服务

#### Scenario: 最新版与本机版本分开回答

- **WHEN** 用户明确询问最新版、升级变化或远端当前行为
- **THEN** Agent 区分查到的官方远端信息与本机安装版本，不把远端行为表述为本机已经具备
- **AND** 远端信息不可用时明确限定为本机手册事实

#### Scenario: 现场状态以实际核实为准

- **WHEN** 用户询问自己的 Agent、节点、渠道或任务当前状态
- **THEN** Agent 在能力允许时核实现场后回答，并区分产品规则与观察结果
- **AND** 无法核实或手册未覆盖时明确不确定，不编造能力、配置或处理步骤

### Requirement: PA 内置 skill 启动自举

本节的内置目录和 Agent 私有目录示例使用默认数据根，实际路径按[当前连接的节点数据根](service-lifecycle.md)解析。主 Agent 的身份提示分别标明产品名 Crewden 和 Agent 自身身份。回答产品名时使用 Crewden，个人助手（PA）是角色，仓库名、包名与路径等技术标识原样保留。

Gateway 随包提供 PA 产品说明书、统一生态入口与产品核心内置 Skills，不再随包静态分发 27 个 `lark-*` 飞书技能包。启动时，Gateway 以当前安装包原子同步至独立托管目录 `~/.nanoassistant/builtin-skills/`，按消费角色、工作模式与门控边界分为 5 个独立分区：`root/`（7 个仅主 Agent 可见的管家/治理/生态类：`nano-ecosystem`、`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）、`shared/`（其余主 Agent 与所有 Worker 共享的领域/执行类：`nano-interactive-ui`、`nano-plugin-development`、`skill-creator`）、`personal/`（PA 根会话专属：`nano-agent-creation`、`nano-agent-management` 与 `nano-node-management`，仅 PA 根会话可见、对所有 Worker 与非 PA Agent 隐藏）、`single-thread/`（仅遗留 `single_thread` 模式挂载的 `conversation-skill-distiller`，对 Global 主 Agent、PA 与 Global 后台 Worker 物理隔离不挂载）与 `computer/`（`computer_use` Feature 门控的专属内置 Skill `nano-computer-use`）；不再将随包内置 Skills 复制写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`。这些目录是产品托管资源，本地修改和旧版本额外文件（含旧随包 `tripai-skill`、`nano-pa-ecosystem` 及旧随包 `lark-*`）不保留；用户自己的全局 Skill 位于 `~/.agents/skills/` 完全不受影响。新建与默认发现中，除随角色/模式及 Feature 门控声明为默认关闭或隐藏的内置 Skill（如 `nano-computer-use`、非 PA 下的 `nano-agent-creation`/`nano-agent-management`/`nano-node-management`、`single_thread` 下的 `nano-ecosystem`/`nano-proactive-care`/`nano-event-source-development`，以及 `global` 模式下的 `conversation-skill-distiller`）外，其余随包内置 Skills 继续保持默认启用（`default_on`）并在设置页归入全局分组。资源刷新与飞书渠道调和均不改变 Agent 已保存的 Skill 禁用名单。

#### Scenario: 内置 Computer Use Skill
- **WHEN** Gateway 完成内置 Skill 刷新，且某 Agent 的「电脑操作」运行特性处于关闭状态（含新建普通 Global / SingleThread 助手、未启用电脑操作的存量配置及手动关闭后的 PA）
- **THEN** 随包托管目录不再包含旧的 `cua-driver` 文档包，取而代之的是位于独立托管分区 `computer/` 的精简专属内置 Skill `nano-computer-use`
- **AND** 主 Agent、内置 DSH Worker 与全部外部 CLI Worker（含 Claude 目录挂载）均不会发现、挂载或加载 `nano-computer-use`（无额外禁用提示词噪音），且工作区或用户全局的同名目录不能遮蔽该内置 Skill
- **AND** 节点启动不再主动向通用命令搜索路径注入本机桌面驱动应用内部目录，受控电脑操作工具仍可通过受管驱动路径正常调用本机桌面驱动
- **WHEN** 该 Agent 开启「电脑操作」运行特性（含新建 PA 默认开启态与存量兼容推导为开启的配置）
- **THEN** 主 Agent 与全部运行时 Worker 均可发现并按需加载随包的 `nano-computer-use` Skill，且该文件的 YAML frontmatter `description` 与正文均按当前节点操作系统精准渲染（macOS 含浏览器与 macOS 桌面权限/应用指引，Windows 含浏览器与 Windows 桌面应用/无 TCC/UIPI/后台优先及确认单步前台指引，Linux 仅保留浏览器指引并说明无本机桌面控制），不混入其他操作系统的无关提示或模板文件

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

### Requirement: 历史自进化创建的 Skill 在前台轮次结束前后均按原结果调和

历史已成功的知识更新事实保持 session 级消费，重放不重复调和、不修改禁用选择。后台 Skill 自进化及 combined 触发暂停，历史成功事实不被抹掉。显式文件 legacy 回退中的 Memory review 继续父前缀/快照和完成后计数规则；默认 document 使用当前入口和版本失效机制，Dreaming 用独立受限会话、持久源流进度，不继承父 prompt。

#### Scenario: fast review 与 slow review 使用同一调和结果
- **GIVEN** 已有 self-evolution review 成功创建 agent-scope 或 global-scope Skill 的持久事实
- **WHEN** 事实在前台 terminal 之前或之后完成调和
- **THEN** 按真实结果保留历史事件和可发现资产，已存在的同名禁用选择不被覆盖；不因此恢复后台 Skill fork。

#### Scenario: 后续前台轮次与 stream 重连不重复调和
- **GIVEN** 同一 session 的持久事件消费已建立
- **WHEN** 历史创建事件被实时接收或重放
- **THEN** 同一结果不重复处理，未禁用的新 Skill 在后续 session 可用。

### Requirement: 模型可在配置中声明各自的上下文窗口

运维者可在 Gateway config 的 `llm.providers[].models[]` 条目上为某模型声明 `context_window`（与 `extra_request_body` 同级，可选）。该值随模型配置流入内核，并在用该模型的对话中决定上下文压缩的边界。未声明 `context_window` 的模型条目按内核默认上限处理；Gateway 回写 config 时保留已声明的 `context_window`，未声明的不写该字段。

#### Scenario: 某模型声明 context_window 后生效
- **GIVEN** config 某模型条目声明了 `context_window`（≠ 内核默认）
- **WHEN** 运维者用该模型经 Gateway 跑一个持续增长的对话
- **THEN** 压缩在该声明值对应的边界触发,而非内核默认上限边界

#### Scenario: 未声明 context_window 的模型按内核默认上限判定
- **GIVEN** config 某模型条目无 `context_window` 字段
- **WHEN** 运维者用该模型经 Gateway 跑对话
- **THEN** Gateway 正常启动并对话,按内核默认上限判定压缩,不因缺少该字段而报错

#### Scenario: context_window 配成非法值时回退
- **GIVEN** config 某模型条目把 `context_window` 写成非正整数
- **WHEN** 运维者用该模型经 Gateway 跑对话
- **THEN** Gateway 不崩溃,按未声明处理回退内核默认上限

### Requirement: Workflow 是 Agent 可选且默认关闭的完整能力

#### Scenario: 能力列表提供 Workflow
- **WHEN** IM 查询节点或 Agent 可选工具
- **THEN** Gateway 报告 `Workflow` 为可选择、默认关闭的工具，并提供描述

#### Scenario: 保存启用 Workflow
- **WHEN** 用户把 `Workflow` 加入 Agent tool allowlist 并保存成功
- **THEN** Agent 的下一轮完整采用 Workflow tool、prompt、commands 与 ultracode 入口

#### Scenario: 保存禁用 Workflow
- **WHEN** 用户从 Agent tool allowlist 移除 `Workflow` 并保存成功
- **THEN** Agent 的下一轮完整移除相同能力，不保留 hidden Workflow prompt

#### Scenario: 运行中配置更新
- **WHEN** Agent 正在回复或已启动 Workflow 时保存新的 Workflow 工具选择
- **THEN** 当前整轮及其 Workflow 保持启动时配置，下一轮整体采用新配置

### Requirement: 全局主 Agent 保留默认工具并具备固定基础能力

#### Scenario: 新建全局 Agent 时保留正常执行能力
- **WHEN** 用户新建全局 Agent
- **THEN** 除读取收件箱、查阅聊天、显式发言、委派、Worker 只读观测、跨引擎历史回查及通用凭据/动态 MCP 的固定基础工具外，仍默认拥有现有创建流程提供的工具
- **AND** 不因选择全局模式变成只能统筹、不能正常查询或执行的空工具 Agent

#### Scenario: 显式分叉保留前缀并拒绝回查
- **WHEN** DSH 主根通过 `subagent_fork` 创建显式分叉
- **THEN** 为保持前缀一致，分叉可以看到同名 `read_handoff` 声明，但执行必定在进入产品桥前拒绝，不得取得历史内容
- **AND** 普通子会话、Worker 和 Dreaming 无回查权限

#### Scenario: 固定基础工具与可配置工具区分
- **GIVEN** 用户创建或编辑 Global（含 PA）或 `single_thread` 主 Agent
- **WHEN** 查看和调整工具配置
- **THEN** `external_credential` 与 `dynamic_mcp` 作为全部根主会话（Global / PA 与 `single_thread`）的固定基础设施工具不可关闭，且对所有子 Agent 与 Worker 不可见
- **AND** Global 继续固定 `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`send_message`、`download_attachment`、`delegate_worker`、`read_worker`（Personal Global 另外固定 `personal_sources` 与 `send_user_message`），Global / PA 根主 Agent 运行时隐藏原生 `subagent`、`list_agents` 与 `interrupt_agent`；其他工具继续按默认选择及依赖规则配置，`single_thread` 和子 Agent 仍不继承 Global 根会话专属协调固定项
- **AND** 所有根主会话固定提供只读 `read_handoff`，没有前任时只能获得空历史；不授予独立子会话、Worker 或后台整理任务。外部原生助手共享工具身份时沿用同一根的受限范围，不能据此取得额外来源。

### Requirement: 恢复历史后台创建的 Skill 时保留既有会话提示词

#### Scenario: 后台新增技能保持当前上下文缓存前缀
- **GIVEN** Agent 的历史后台自进化已成功创建技能
- **WHEN** Gateway 保存该技能且原生发现刷新，既有会话开始下一轮
- **THEN** 技能可由工具读取，但不因该自动增量重建提示词目录或生成配置分界线
- **AND** 新会话及压缩等既有重建边界可吸收新目录；该保护以当前进程内会话快照为界，重启不保留旧快照

#### Scenario: 手动取消或重新启用技能后，下一轮采用显式选择
- **GIVEN** 技能曾由后台自动新增并启用
- **WHEN** 用户手动取消，或取消后重新启用该技能
- **THEN** 下一轮按显式配置更新目录并保留既有配置分界行为

### Requirement: 可替代能力采用原生工具名称与用法并允许受控升级

#### Scenario: 使用通用工具
- **WHEN** 助手使用已由DSH提供的等价工具或Skill调用入口
- **THEN** 使用其原生名称、参数及命令方式；迁移后的既有Skill仍能完成工作，不依赖旧名字或旧schema兼容层。

#### Scenario: 截断读取与后台输出
- **WHEN** 文件超过单次读取范围，或后台工具完成
- **THEN** 截断明确可继续读取；助手通过原生输出工具读取后台结果后正常向用户交付，不要求用户手动操作内部工具。

#### Scenario: 升级上游工具
- **WHEN** 维护者升级受支持的DSH版本并完成产品接入验证
- **THEN** 可使用更新后的原生工具能力；身份、权限、Skill引用及结果交付仍有效，不被复制的旧实现固定住。

### Requirement: 自建工具支持节点全局与workspace两层

#### Scenario: 共享、局部及同名覆盖
- **GIVEN** 本节点共享插件（`~/.nanoassistant/plugins/plugins.json`）与 Agent A 私有插件（`~/.nanoassistant/agents/<agentA>/plugins/`）的同名工具，另有 Agent B（即使与 A 共用同一 workspace）
- **WHEN** A 或 B 的主会话及被允许的 Worker（DSH 与外部 CLI）使用工具
- **THEN** A 优先使用自身私有版本，B 使用节点共享版本；A 的私有工具不出现在 B，工具名单继续限制可用能力。

#### Scenario: 重启和同 Agent 多会话
- **WHEN** 同一 Agent 建立多个会话或服务重启
- **THEN** 按该 Agent 私有目录与节点共享目录的持久扩展声明装配，私有工具不因包已安装而自动全局启用，也不写入代码仓

### Requirement: Feature可独立启停并撤销其后续影响

#### Scenario: 关闭和重新开启单项能力
- **WHEN** 用户合法关闭再开启 Task Graphs、Cron 或 Heartbeat
- **THEN** 原有依赖、工作保护和工具选择规则保持，其他 Feature/Agent 不受影响，不累积重复监听；不恢复后台 Skill 自进化。
- **AND** 记忆是内置能力，旧 Memory Curation 和 Skill Creation 开关不出现在客户端；skill-creator 固定内置，无需选择；document 的 Dreaming 独立控制自动整理，关闭保留记忆读取和当前对话响应，暂停长期记忆自动更新，手动请求仍通过 Dreaming。

#### Scenario: 关闭期间重启与在途工作
- **WHEN** 已关闭的 Feature 经历节点重启，或在工作已接受后尝试关闭
- **THEN** 不擅自重新启用；业务 Feature 仍按既有在途责任拒绝不合法关闭。Dreaming 允许停用新自动准入并取消未应用的自动部分，保留实际已保存结果及未完成范围。
- **AND** 配置持久化但应用尚未确认时显示 pending，不伪报 effective 或回滚。

### Requirement: 由节点验证并持久化模型连接

模型路由由 Node 持有，新 API/OAuth 凭据保留在节点的 DSH 原生凭据存储。原生 Codex 接入沿用 DSH 执行运行时；发现 CLI 不等同于授权或验证成功。已运行的兼容代理可以复用，无需安装第二套执行引擎。

#### Scenario: API 或已有代理
- WHEN owner 通过 IM 完成连接设置与验证
- THEN 新助手可使用通过验证的模型，节点重启后配置仍可用，回传状态不包含密钥。
- **AND** 模型状态和候选目录可附带只读推理能力。内置 DeepSeek 直连冷读可用随包目录，鉴权后跟随活跃运行时的目录变化。新增候选由用户明确选用，刷新不会改动已保存服务。当上游已明确过滤所有候选时显示空列表。刷新失败保留同一凭据下最近有效结果，迟到回复不能覆盖更新的结果或跨配置复用。查询状态不唤醒休眠运行时，编辑无关服务不等候官方目录。
- **AND** 官方模型上下文、输出能力与输入类型为只读。保存时保留历史设置，兼容旧客户端回显原值或目录值，拒绝写入不同的值。已经取得的目录缺少某型号时，该型号的原生能力与档位未知，不据随包目录或原生上限推断用户预算。
- **AND** 支持独立编辑的节点声明 `supports_reply_limit`，以 `reply_limit` 单独返回用户设置的对话上限，未设置时为 `null`。普通或密封保存中，省略保留原值，正整数设置，显式 `null` 清除。仅改此项不测试模型或替换密钥。其他服务不接受该参数。

#### Scenario: Codex 登录
- WHEN 用户选择 Codex 订阅连接
- THEN 在需要时显示一次性登录指引与取消/重试动作；成功后才允许验证模型，不复制 CLI refresh token 制造另一刷新所有者。

### Requirement: 模型服务修改经验证后持久生效

#### Scenario: 受保护的模型发现与修改
- **WHEN** 节点在密封路径接受新密钥
- **THEN** 仅对所选目标使用解封的凭据，发现操作不改配置，确认与取消不重复提交密钥。旧配置可继续使用，同源留空复用和不同来源不得带出原密钥的约束保持。
- **AND** 官方直连固定使用官方地址。旧官方凭据仅在缺少受管官方密钥时用于衔接。换钥失败或取消时恢复原值，删除服务时清理其受管凭据及所属的旧记录。不得把继承的环境变量写成受管密钥，不得把同名代理凭据用于官方请求。个人助手同步和从本机托管团队导入沿用同一来源判断。

#### Scenario: 同名上游模型分属不同服务
- **WHEN** 用户给不同服务配置相同上游模型 ID
- **THEN** 助手可以明确选择其中一个，调用使用所选服务的连接与该上游 ID，原有模型引用保持有效。

#### Scenario: 自定义 API 支持四类协议、逐模型推理等级与上游模型发现
- **WHEN** 节点收到自定义 API 的保存请求（协议为 `openai-completions`、`openai-responses`、`anthropic-messages` 或 `google-generative-ai`，模型可携带 `reasoning_efforts`），或收到只读上游模型发现请求
- **THEN** 保存前校验地址、协议及 `reasoning_efforts` 合法性（至少包含一个非 `off` 档位、非 `off` 参数值非空、Gemini 仅限四档固定值）；四类自定义 API 协议统一允许免密服务留空 API Key（编辑已有真实密钥的服务且更换 origin 时禁止向新地址复用旧密钥），验证通过或满足下述显式例外后持久写入配置并同步至运行中 DSH；编辑既有模型服务时未改动的既有手写推理配置保持不变
- **AND** 只读模型发现请求通过节点本机调用上游列表接口，仅在编辑已有服务且本次 `base_url` 与原服务同源时才自动复用已存凭据（不同源绝不跨源发送旧密钥），返回候选模型列表或脱敏错误，不修改既有配置与凭据

#### Scenario: 按实际变化验证
- **WHEN** 用户新建 API 服务，或更改既有服务的地址、有效协议或有效密钥
- **THEN** 验证候选服务的全部模型，每个目标一次，首个失败即停止，全部通过才提交。仅新增服务存在下述显式风险例外。
- **WHEN** 连接不变，用户新增模型、更改上游 ID 或修改模型能力
- **THEN** 只验证候选列表中新增或能力有变化的 ID。仅改服务或模型显示名称、调序或移除模型无需试答。所有保存仍校验版本、字段和在用引用。
- **AND** 试答失败时返回出错模型 ID 和可取得的 HTTP 状态。403 表示请求遭拒，不据此断定密钥错误。保留原连接和配置，不返回凭据或上游正文。

#### Scenario: 成功编辑与失败恢复
- **WHEN** 用户修改连接地址、凭据、协议或模型能力并保存
- **THEN** 编辑连接时应测目标全部通过才替换原配置；既有助手保持引用并在后续调用使用更新连接，刷新及节点重启后保持。
- **AND** 验证失败时返回闭集脱敏诊断错误码及安全标量信息（区分鉴权失败、路径错误、Anthropic 末尾误带 `/v1`、模型不可用、限流/额度、上游 5xx、网络不可达、超时与空响应），绝不包含 API Key、认证头或原始上游响应正文；明确失败或提交前取消不会使原来可用的连接变成失败候选。

#### Scenario: 拒绝旧版本与在用引用移除
- **WHEN** 提交基于旧版本的模型配置，或移除当前主模型、备用模型、默认模型隐式依赖或审批模型引用
- **THEN** 拒绝本次修改并保留有效配置，不静默替换助手选择；Agent 配置与模型服务并发保存仍不能留下悬空引用。

#### Scenario: 凭据限于执行电脑
- **WHEN** 用户提交或再次编辑 API key
- **THEN** 密钥保存在执行电脑的凭据存储中，不经状态查询返回，也不写入 IM 数据库或非敏感配置投影；同源时空输入保留现有凭据。


#### Scenario: 地址或密钥更新
- **WHEN** 客户端分步提交 API 连接草稿进行真实验证
- **THEN** 节点在本次确认前不持久修改服务。取消或过期的草稿不可提交，不向不同源静默发送旧密钥。仅新增服务且确实超时或无法标准验证时允许用户显式确认风险后例外保存，不得将其作为已验证结果。编辑已有服务时改名不试答，修改一个 ID 只试该项，地址或密钥改变则测试全部，含超时在内首错即停，全部通过才提交。

### Requirement: Workspace 和全局 Skill 使用禁用名单

Agent 统一采用单一禁用名单（`skills_selection_mode=explicit_denylist`），`skills` 保存禁用名称，空列表即表示默认发现并启用全部可用 Skill。配置界面仍以勾选表示启用；保存的是取消项，暂时缺失的禁用名称保留。不再支持 `explicit_allowlist`、`default_discovery` 或运行时在线自动迁移；存量历史旧模式配置通过一次性部署迁移转换，持久化读取遇到缺失或非 `explicit_denylist` 模式以及输入携带非空 `skills` 但省略模式时，运行时均显式报错拒绝。工具白名单不受影响。

#### Scenario: 新建或复制导入的技能默认可用
- **WHEN** 在 Agent 可发现的 Workspace 或共享全局 roots 新增有效 Skill
- **THEN** 后续模型步骤可发现并按名加载，无需修改启用名单或重启；共享全局新增技能对可访问该目录的 Agent 默认可用
- **AND** 其他 Workspace 的私有 Skill 不泄漏；同名覆盖仍按已有 roots 优先级

#### Scenario: 明确禁用在所有消费者一致生效
- **WHEN** 用户合法取消勾选不再被开启 Feature 需要的 Skill 并保存
- **THEN** 后续回复的目录、按名加载、显式命令、preview、distillation readiness 和 SlashPicker 一致排除该名称
- **AND** 重启、重新扫描或同名技能重新创建不会自动启用；旧回复沿配置安全边界收口

#### Scenario: 创建事实不覆盖用户禁用
- **WHEN** 前台或后台成功创建 Skill 并产生知识更新事实
- **THEN** 继续记录真实来源与通知，但不追加任何 Agent 的启用配置；是否可用由发现及禁用名单共同决定

#### Scenario: 禁用蒸馏技能时明确不可用
- **GIVEN** Agent 在禁用名单中禁用了会话蒸馏 Skill
- **WHEN** 用户请求生成或蒸馏 Skill
- **THEN** 返回明确的 distiller unavailable 结果，不因文件存在而放行

#### Scenario: 一次性部署迁移历史旧模式并拒绝运行时旧模式
- **GIVEN** 存量环境中存在旧的 `explicit_allowlist`、`default_discovery` 或缺失 mode 的配置
- **WHEN** 经升级配套的一次性部署迁移转换为 `explicit_denylist` 后启动新版本；或若跳过迁移直接向新版本传入/载入旧模式（含持久化缺失 mode 或非空 `skills` 省略 mode）
- **THEN** 经迁移后的 Agent 保持原有启用与关闭选择，此后新增 Skill 默认可用，且不再触发运行时在线迁移请求
- **AND** 未迁移的旧模式存储记录或非法输入被新版本明确拒绝报错，绝不静默按黑名单反转执行

### Requirement: Agent 可在 workspace 自助安装原生工具

Agent 启用 `plugin_manager`（含通过默认开启的 `plugin_management`「插件开发与管理」运行特性启用，或独立勾选该工具）后，可在工作区编写真实源码包后，通过 `plugin_manager` 将标准 DSH bundle 安装、启用、停用和移除至当前 Agent 专属私有目录 `~/.nanoassistant/agents/<agentId>/plugins/`（不在代码仓创建 `.nanoassistant/dsh-plugins/`，也不影响共享同一 workspace 的其他 Agent）。宿主只读运行时检查工具（`cordis_inspect_list`、`cordis_inspect_query`）作为默认开启的标准可选工具随 `plugin_management` 特性联动启用，也可在特性关闭后按静态工具选择单独启用或停用，用于查询宿主已注册的服务、事件、配置 Schema 与当前可见工具声明。新增且不与既有工具名冲突的已启用 workspace 插件工具自动并入该 Agent 的有效集合，并在能力目录中携带 `source_group="workspace"` 及所属插件包的标识与显示标题，不要求人工修改静态白名单。静态工具选择和禁用保持；关闭 `plugin_manager` 或显式空工具集不自动获得自装 workspace 业务工具；升级前已保存配置按既有 `plugin_manager` 权限平滑承接特性与只读检查工具状态。子任务保留既有继承与角色限制。bundle 的启停由管理入口控制。

#### Scenario: 安装后既有聊天立即使用
- **WHEN** Agent 成功安装并启用 workspace 工具
- **THEN** 当前 Agent 既有及新聊天（含后续派出的 DSH 与外部 CLI Worker）可使用它，不需重启；其他 Agent（即使共享同一 workspace）不可发现或执行

#### Scenario: 失败不声称已启用
- **WHEN** 包安装或实际加载失败
- **THEN** Agent 收到失败状态和真实诊断；包管理成功不代替执行可用证据

#### Scenario: 重启和撤销
- **WHEN** 节点重启或 Agent 停用/移除已安装 bundle
- **THEN** 重启保留持久选择，停用/移除后后续调用不可执行对应工具，且已停用或移除插件的工具从当前运行时能力目录中移除

#### Scenario: 保留其他工具选择
- **GIVEN** 已有禁用工具或显式空集
- **WHEN** 该 workspace 安装新增工具
- **THEN** 既有禁用选择不改变，空集不自动扩宽

#### Scenario: 非工具插件及整体停用
- **WHEN** Agent 安装不注册工具的提示词插件，随后用户停用或重新启用
- **THEN** 当前 Agent 的提示词贡献生效、撤销或恢复，其他 Agent（含共仓 Agent）不受影响；DSH 生命周期管理的资源一并回收

#### Scenario: 网页与聊天管理同一原生插件状态
- **WHEN** 已认证的所属用户从 Agent 设置管理插件
- **THEN** Node 从可信 Agent 配置解析 `agentHome/plugins/`，网页与聊天操作同一份持久安装和启用状态，不修改宿主全局 profile
- **AND** 忙碌时网页操作仅等待当前 Agent 执行空闲（不阻塞共仓其他 Agent），状态查询仍可用，并发管理明确返回忙碌而不死锁；未完成操作不报成功

#### Scenario: 停用状态在更新时保留
- **GIVEN** 已安装包处于停用
- **WHEN** Agent 更新同名包且没有显式要求开启
- **THEN** 包仍停用，重启保持已完成的选择

#### Scenario: 第三方插件的宿主依赖与 workspace 配置
- **WHEN** Agent 安装声明兼容当前 DSH 的第三方 bundle，并通过 workspace 原生 user overlay 配置其服务作用域
- **THEN** 插件可复用宿主公开依赖，配置在该 Agent 私有 profile 热应用；不要求复制运行时、修改宿主 profile 或静态工具白名单
- **AND** 该 preset 提供压缩引擎时，自动与人工压缩由该引擎负责；停用后恢复默认引擎，其他 Agent（含共仓 Agent）保持原有行为

#### Scenario: 只读运行时检查与插件开发管理特性联动并支持独立选择
- **WHEN** Agent 开启 `plugin_management` 运行特性，或在关闭该特性后单独在工具选择中启用 `cordis_inspect_list` 或 `cordis_inspect_query`，且当前会话属于拥有可信 workspace 的根会话或显式 `subagent_fork`
- **THEN** 模型可调用被选中的只读运行时检查工具读取宿主服务、事件、插件配置 Schema 与可见工具契约，不因此开放动态代码定义或运行能力，单独启用检查工具也不反向开启 `plugin_management` 或 `plugin_manager`
- **WHEN** Agent 未选中对应检查工具（含在线撤回后），或当前会话属于无 workspace、普通子 Agent 或 Global 一级执行者
- **THEN** 模型下发工具集不含对应检查工具，直接调用被拒绝

#### Scenario: 存量配置平滑承接插件管理权限
- **GIVEN** 升级前已保存且未显式记录 `plugin_management` 特性的存量 Agent 配置
- **WHEN** 节点启动校验、上报能力或创建会话
- **THEN** 原先允许使用 `plugin_manager` 的配置自动具备 `cordis_inspect_list` 与 `cordis_inspect_query` 有效权限（`nano-plugin-development` 仍处于有效选择且所需能力可用时 `plugin_management` 特性按开启解释），不因新增伴随工具触发依赖缺失阻断；原先显式工具白名单不含 `plugin_manager` 的受限配置保持 `plugin_management` 关闭且不扩宽可用工具集

### Requirement: Agent 获得适用版本的 workspace 插件开发指导

启用插件管理的 Agent 应能发现基于 DSH 原始 Skill 适配并随安装版本提供的专门开发指导，并按任务读取适用能力的当前公开 API 资料。指导覆盖工具、提示词、插件私有服务、受支持局部监听及高级压缩扩展，区分工作区源码和按 Agent Home 隔离的安装状态、宿主保留职责与可信本地代码边界。显式技能选择仍生效，接口可发现不等于所有宿主能力开放。

#### Scenario: 自然语言目标驱动创建与实际使用
- **WHEN** 用户要求创建可重复使用的业务插件
- **THEN** Agent 能按随包指导查询当前版本适用接口、创建并安装插件，在实际使用成功后报告可用；无需用户提供开发教程

#### Scenario: 按需发现与禁用选择
- **WHEN** Agent 查询插件开发信息，或用户禁用了对应开发 Skill
- **THEN** 只提供当前支持主题的版本与公开资料入口，不泄露其他 workspace 配置；技能禁用选择不被强制加载绕过

#### Scenario: 宿主与客户端范围说明
- **WHEN** 用户要求插件修改客户端界面、宿主身份审批或其他 workspace，或询问能否隔离任意来源代码
- **THEN** Agent 明确这些不属于当前插件支持承诺，不把 DSH UI 安装视为 Nano 客户端扩展，不把 workspace 作用域视为操作系统沙箱

#### Scenario: 验证与修复真实结果
- **WHEN** 插件安装后不可用，或用户要求更新、停用与恢复
- **THEN** Agent 区分安装、实际业务效果与持续生效，提供真实诊断并按现有管理路径修复；停用后不再产生对应受管贡献，已有用户数据不被擅自删除

#### Scenario: 保持原生安装与更新结果
- **WHEN** Agent 安装新插件、启停已有插件或覆盖安装已存在的包
- **THEN** 指导与结果区分在线启停和代码替换；覆盖安装保留 DSH 原生待重启语义，不承诺额外热更新、不将 restart-required 报告为新版已经可用，正常重启后再实调验证新版

### Requirement: 任意 Agent 可按任务需要交付通用交互回复

普通与 Global/Personal Agent SHALL 能为 Web IM 任务选择通用交互表达；简单文字任务不被强制转成表单。交互选择按真实用户来源进入既有任务执行链，界面不能绕过当前权限与公开交付约束。

#### Scenario: 不同任务选择表达方式
- **WHEN** 用户提出知识讲解、条件探索、方案比较、草稿修改或信息提醒
- **THEN** Agent 能组合适合的交互形式，并理解用户实际选择；不要求进入专用业务页面。

#### Scenario: 用 UI 表达答复
- **WHEN** Agent 选择用交互 UI 回答
- **THEN** Agent 按内容选择便于读者理解的结构、图形或交互方式；普通、Global 与 PA 均可单独发送有效 UI。
- **AND** 接收 Agent 的上下文将公开 UI 标为发送方的消息内容，提供源码和适用的消息替换引用，省略渲染协议元数据；无 UI、无正文的空回复仍被拒绝，既有权限、审核与回执语义不变。

#### Scenario: 群内纯 UI 回复可投递
- **WHEN** Agent 向群聊发布正文为空的有效 UI 回复
- **THEN** 其他群内 Agent 按既有接收与提醒策略获得这条公开 UI，不因没有摘要而漏送；空白流式占位消息仍不作为回复转发。

#### Scenario: 不支持交互的渠道
- **WHEN** Agent 向不支持交互的外部 channel 交付
- **THEN** 使用可读文字答复；没有文字时明确拒绝，不把 UI 静默丢弃后发送空内容，也不泄露界面源码。

### Requirement: Intelligent UI Feature 可配置

#### Scenario: 默认启用和显式关闭
- Agent 配置页 Features 提供 `intelligent_ui`，默认勾选，缺失值按开启解释。
- 合法取消勾选并保存后，运行时移除交互生成指导，按共享依赖规则默认取消关联工具/Skill；有效 send_message 的显式合法 interactive 参数仍能发布新卡片，文字交付保留。重新勾选恢复完整依赖及指导。
- 关闭不删除已发布卡片、个人草稿或选择，历史卡片继续按原消息权限读取与提交。

#### Scenario: Feature 关闭但工具独立可用
- **GIVEN** Intelligent UI Feature 关闭，send_message 仍为固定或独立启用
- **WHEN** 普通、Global 或 Personal Agent 使用显式合法 interactive 参数发布
- **THEN** 不因 Feature 关闭而拒绝新卡片，仍执行既有 schema、身份权限、审批和交付检查；不反向恢复额外交互生成指导
- **AND** 不支持交互的外部渠道使用文字答复；支持交互的聊天不要求独立摘要，历史卡片权限与提交行为不变

### Requirement: 普通提问能主动获得适用交互表达

#### Scenario: 无界面提示的知识提问
- **WHEN** 用户只提出“给我讲解下冒泡排序”这样的普通问题
- **THEN** Agent 能主动用有助于理解过程的交互回复，不要求用户点名界面形式；实现与提示不含该题专用逻辑。
- **AND** 跨领域普通问题同样按内容选择表达，单一事实仍可简短文字回答。

#### Scenario: 保留 OpenUI 能力并遵守既有执行权限
- **WHEN** Agent 使用上游组件、局部状态、计算、动作或已接入查询/修改工具
- **THEN** 不因静态表单切片额外裁剪界面能力；真实业务工具执行继续受既有身份与审批约束，未接入能力如实说明。

### Requirement: Agent 按用户话语理解交互背景

#### Scenario: 指代、换题与授权
- **WHEN** 私聊自然消息携带了发问时的卡片改动
- **THEN** Agent 只把这条消息实际携带的每张卡片最新状态当作可参考的私人背景，各自保留来源，不混合不同卡片字段，根据用户原话判断是否使用，换题可忽略，指代不明时可澄清
- **AND** 背景数据不替代正文、不构成业务授权；由 IM 判定这次是否携带以及范围，Agent 不据此推断其他卡片状态，也不索要更多未提交内容

#### Scenario: 未携带背景的追问
- **WHEN** 用户上一条消息曾携带卡片改动，本条普通消息没有携带
- **THEN** Agent 不把上次的卡片状态当作本条消息的背景，需要时按用户原话澄清或请用户再说明

#### Scenario: 群聊不读取私人操作
- **WHEN** 用户在群聊操作卡片后正常发言
- **THEN** 所有 Agent 均不取得未提交状态；明确提交后按公开消息读取已提交快照。

### Requirement: 所有 Agent 默认使用无摘要换窗并支持显式回退

#### Scenario: 新建与既有 Agent 默认生效
- **WHEN** 新建或升级前已存在的普通、Global、Personal 或子 Agent 开始工作，用户未显式停用该能力
- **THEN** 默认使用无摘要换窗及配套恢复工具，无需逐 workspace 安装或修改业务工具 allowlist
- **AND** 不扩大业务操作权限

#### Scenario: 用户显式停用后重启
- **GIVEN** 用户通过当前 Agent 的插件入口停用了该能力
- **WHEN** 节点重启
- **THEN** 该 Agent 保持停用并使用原摘要压缩，直至用户重新启用；同 workspace 的其他 Agent 与新建 Agent 不受影响

### Requirement: 上下文恢复引用简短且稳定

#### Scenario: 首次阅读任务与工具结果
- **WHEN** Agent 首次阅读普通用户材料或最终工具结果
- **THEN** 正文末尾提供窗口内有序短编号，无需另查引用表
- **AND** assistant 与窗口控制消息不加正文标记

#### Scenario: 新窗口独立编号
- **WHEN** 成功切换到一个新窗口
- **THEN** 该窗新内容从短编号 1 开始，不同窗口可以重号，并通过 window_id 与 item_id 成对定位
- **AND** 同一规则下已发出的窗口编号及恢复引用保持不变；同窗内裁剪、进程重启或失败换窗不重排编号；不迁移旧版本会话级编号

#### Scenario: 裁剪、换窗与重启后恢复原文
- **GIVEN** Agent 已记录当前窗口与材料的短编号
- **WHEN** 经历裁剪、换窗或同一会话进程重启后恢复材料
- **THEN** 原编号保持有效，可恢复原始内容并分段继续读取，原文中形似引用标记的内容仍保留
- **AND** 物理替换副本不形成重复 History 项，单独补标记不使活动原文成为归档项

#### Scenario: 标记不改变既有业务证据与授权
- **WHEN** 宿主读取带短引用材料的结构化审批证据、Task 消费回执或 source_history
- **THEN** 审批证据与消费回执仍对应原始业务正文，source_history 仍使用原宿主证据序号
- **AND** 既有来源、身份与访问权限范围保留，短引用不构成新的操作授权

### Requirement: 剩余上下文预算简洁表达

#### Scenario: 查询剩余预算
- **WHEN** Agent 调用 get_context_remaining 查询当前窗口预算
- **THEN** 仅获得工作预算剩余量或未知状态，并知道该数值是估算
- **AND** 默认结果不携带内部预算中间参数或引用分页

### Requirement: 无摘要换窗的 workspace 支持持续任务与按需恢复

#### Scenario: 多次换窗后继续任务
- **GIVEN** 用户在已启用该能力的 workspace 提供了目标、限制并在后续纠正过要求
- **WHEN** 同一个未完成任务经历多次上下文换窗
- **THEN** Agent 能利用已保存记录与原始历史继续工作，按最新有效要求交付，不要求用户重复提供仍可恢复的信息
- **AND** 不因换窗重复已经完成的外部副作用，不把未完成事项报告为完成

#### Scenario: 恢复原始细节或说明缺口
- **WHEN** 换窗后的任务需要早先消息或较长工具结果中的细节
- **THEN** Agent 可以按需恢复已离开活动上下文的原始记录及来源，并据此继续工作
- **AND** 缺失记录时如实说明具体缺口，不编造已经恢复的信息

#### Scenario: 新任务已读后大批工具结果造成上下文压力
- **GIVEN** 旧笔记记录旧事项已完成，而 Agent 已读到新的直接或 Inbox 请求且尚未完成
- **WHEN** 在保存新笔记前，大批工具结果使活动上下文达到工作预算
- **THEN** 系统先复用 DSH 原生工具结果裁剪并重新测量；压力已解除时保留当前窗口和新任务，继续处理与交付
- **AND** 原始工具记录及其来源仍可按需恢复，不以裁剪后的预览冒充完整资料
- **AND** 裁剪后仍超硬阈值时沿用既有无摘要换窗；不新增自动任务正文或用户未批准的恢复提示

#### Scenario: 长任务按需恢复 Skill
- **GIVEN** 会话曾使用多个 Skill 并已发生换窗
- **WHEN** Agent 继续工作或需要此前使用的操作指导
- **THEN** 新窗口根据当前能力重建可用 Skill 目录，不自动重放此前加载的正文或整个会话的已用 Skill 索引
- **AND** Agent 按需通过已获准的 Skill/文件工具读取，或从当前会话 History 恢复此前原始加载记录；无 `skill/read` 工具时也不回退自动正文、不扩大权限
- **AND** 普通工具进展与历史导航不会让未变化的 Skill 正文每步重复进入上下文
- **AND** 显式停用新模式后，旧摘要模式的 Skill 恢复行为保持

#### Scenario: Explicit Skill gestures survive later tool-history pruning
- **GIVEN** a complete successful host-observed live Inbox result contains an explicit Skill gesture from a human non-partial message
- **WHEN** native pressure pruning later shortens that tool result's active text
- **THEN** the permitted selected Skill has been recognized once from the original source; subsequent steps neither reparse the pruned text and fail nor inject the Skill again
- **AND** agent/system, partial, failed and restored results do not become new human Skill gestures

### Requirement: 换窗记录在同一会话重启后保留且不扩大访问授权

#### Scenario: 正常重启与重新启用
- **GIVEN** 当前会话已保存工作记录
- **WHEN** 节点正常重启，或能力停用后重新启用
- **THEN** 同一会话可继续访问其已保存记录；停用不删除记录，停用期间的未来工作恢复原摘要压缩行为，重新启用后使用该换窗能力

#### Scenario: 请求其他归属的记录
- **WHEN** 当前任务尝试读取既有权限之外的其他 Agent 或 workspace 记录
- **THEN** 不获得记录，恢复出的内容也不形成新的外部操作授权

### Requirement: DSH Goal 工具 SHALL 默认不选并可逐项配置

#### Scenario: 现有及新建 Agent
- **WHEN** Agent 使用默认工具集合
- **THEN** create_goal、get_goal、update_goal 默认不选，无 Goal 工具时不注入其专属引导；显式白名单包含的 Goal 工具按用户选择生效，不另设 Feature 总开关。
- **AND** Task 持续执行独立生效，不转换、双写或同步两套状态，不进行历史 Goal 迁移或清理。

#### Scenario: 用户显式开启和关闭
- **WHEN** 用户在配置页工具列表选择或取消某个 Goal 工具
- **THEN** 仅该工具的选择改变，不联动其他 Goal 工具；沿用普通工具配置的生效规则及原生语义与授权，不额外改变 Goal 生命周期，不影响 Task 的执行责任。

### Requirement: 知识维护按长期价值与明确归属保存内容

Gateway 的文档记忆保存长期理解，Skill 保存成熟可复用方法；个人偏好、专业经验、环境与项目背景按主体角色归入当前文档，保留来源、条件、反例与未知部分。完整知识只在一处维护。默认暂停旧条目记忆及其复盘，仅文件显式 legacy 回退时保留旧规则，不与新文档模式同时写入。

#### Scenario: 重复信息及明确纠正
- **GIVEN** 用户已保存一项事实或偏好
- **WHEN** 用户重复表达或明确纠正该内容
- **THEN** 文档模式的当前会话及收到纠正的原执行者立即采用新内容，正式正文和入口仅由后续 Dreaming 更新，不生成同义副本；未整理不宣称长期记忆更新完成或跨聊天即时同步。legacy 保留原新会话消费保证。

#### Scenario: 经验证的方法与临时应对
- **WHEN** 一次任务产生可复用的方法、失败尝试或临时应对方式
- **THEN** 知识保留真实结果、条件和必要原因，不把失败尝试写成可靠方法；成熟方法可以在任务中通过 skill-creator 保存为 Skill。
- **AND** 临时资源规则保留条件与退出责任，Agent 选择不冒充用户要求，普通经验不强制发布 Skill。

#### Scenario: 单项和联合维护的知识归属一致
- **WHEN** 同一纠正涉及 Memory 和 Skill
- **THEN** 完整规则保存在正确位置，不因某链路缺少另一种工具而重复保存或改变归属。
- **AND** 自动 Skill 复盘及联合复盘中的 Skill 部分暂停；普通前台仅可维护 Skill，正式记忆只由 Dreaming 更新，两者均遵守工具权限与真实结果要求。

#### Scenario: 后台维护读取当前持久知识
- **GIVEN** 前次 Dreaming 已保存新内容
- **WHEN** 后台准备修改该知识
- **THEN** 通过获准读取取得当前完整内容并核对版本，不能依赖父快照覆盖较新的文件；读取失败或未完成不写依赖该内容的修改。

#### Scenario: Memory 读取未完成但模型正常停止
- **WHEN** 后台读取被拒绝、失败或未读完整，随后模型正常停止
- **THEN** 该部分仍为未完成，不推进对应处理位置或旧维护周期；实际已保存内容与历史回执保留，不误报整体成功。

### Requirement: Skill 维护工具按单次操作报告实际结果

Skill 维护 SHALL 保留受控的 `project`（`<workspace>/.agents/skills/`）与 `global`（`~/.agents/skills/`）写入范围（运行期兼容历史调用传入 `agent` 映射至 `project`），并将统计与维护状态外置至 `~/.nanoassistant/agents/<agentId>/maintenance/skill-state/`。局部 patch 只修改唯一匹配的主文档文本，edit 替换完整主文档。多个调用不构成共同事务，后续失败不表示前序成功操作被撤销。

#### Scenario: 多步维护部分成功
- **WHEN** 一次维护的前序写入成功，后续调用失败
- **THEN** 用户收到与实际文件状态一致的结果，能区分已完成和未完成部分，不会被告知全部自动回滚或全部成功。

#### Scenario: 后台修改已有 Skill 文件
- **WHEN** 后台 review 尝试修改或移除已有 Skill 文件
- **THEN** 本轮必须通过获准的文件读取工具完整读取同一目标原文件；Skill 指令加载、父历史、搜索片段和目录列表不能代替原文件内容
- **AND** 未读完整、路径不符或当前文件与本轮已知内容不一致时，系统拒绝该写入，不发布成功结果。

### Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖

本条的静态工具选择规则适用于 `single_thread` 及 Global／PA 主会话的可配置工具；Global／PA 普通内部执行者遵循本 area 的分层工作能力条目，不套用主会话的普通工具名单。主 Agent 启用 `plugin_manager` 时，不与既有工具名冲突的已启用 workspace 自建工具按本 area 的“Agent 可在 workspace 自助安装原生工具”有限并入有效集合；不扩大业务工具或子任务的数据权限。当前根 Agent 已授权动态挂载的官方 MCP 工具自动并入该根 Agent 的有效工具集（卸载即移出），不扩大其他 Agent、子 Agent 或 Worker 的工具权限。默认上下文机制（`dsh-agent-context` 插件）启用时，所有 Agent（含子 Agent）固定保留 `notes/history/new_context/get_context_remaining` 四个仅管理当前执行会话的工具；停用该插件即从运行时撤销其注册并从 `fixed_tools` 与能力目录移除。根主 Agent 的有效集为配置集合、对应角色固定基础项（含全模式根固定项 `external_credential`、`dynamic_mcp`、`read_handoff`）及当前根 Agent 已授权动态 MCP 工具的并集；其他工具（含 `cordis_inspect_list` 与 `cordis_inspect_query`）仍按配置限制，能力特性联动规则不变。固定项及创建默认值以本 area 的“全局主 Agent 保留默认工具并具备固定基础能力”为准；子工具继续既有继承和角色限制，不因主工具固定或根动态 MCP 挂载而扩大数据权限。

Feature 关闭不额外否决已选择工具，插件开发与管理、任务图、记忆、Skill 管理和定时工具均遵守同一规则。工具自己的操作、授权与必要服务保留；Feature 专属指导、主动注入、后台复盘或自动续跑不随单工具启用。

Gateway 为上述主会话构建可配置工具集时，以该 Agent 配置的 `tool_allowlist` 为静态白名单单一来源（升级前未显式记录 `plugin_management` 且包含 `plugin_manager` 的存量配置按承接规则隐式包含 `cordis_inspect_list` 与 `cordis_inspect_query`）：除已启用上下文插件的四个内部工具、全模式根固定项 `external_credential`、`dynamic_mcp`、`read_handoff`、当前根 Agent 已授权动态挂载的官方 MCP 工具以及启用 `plugin_manager` 时的已启用 workspace 自建工具增量外，非空时 Agent 静态业务工具集**恰为**有效选中的这些（列表外的默认工具不提供，即默认文件/web/只读自省工具均可被用户禁用）；**显式为空时该 Agent 没有可选业务工具，但启用中的上下文内部工具、根固定基础设施工具 `external_credential`、`dynamic_mcp`、`read_handoff` 及已授权动态挂载的官方 MCP 工具仍可用**。会话执行层按同一有效集强制：名单外工具调用（含模型未按声明自由发挥的调用）被拒且不产生副作用，调用方收到含工具名与「未在本会话启用」语义的错误结果。能力特性启用时，完整 `requires` 中的工具经界面依赖展开已落在该 Agent 的 `tool_allowlist` 里，Gateway 不在运行时另行注入——业务工具集按配置侧存储的 `tool_allowlist` 兑现；四个上下文内部工具按插件启停状态挂载或卸载，预览、下发和实际执行保持一致。

#### Scenario: 用户禁用某默认工具后该工具不再提供
- **GIVEN** 某 Agent 的合法 `tool_allowlist` 被设为不含某默认工具的非空显式集，且没有开启的 Feature 需要该工具
- **WHEN** Gateway 为该 Agent 构建会话
- **THEN** 该 Agent 工具集不含被禁的默认工具（下发给模型的工具列表里没有它）

#### Scenario: 显式空名单拒绝业务工具但保留上下文内部操作与根基础设施工具
- **GIVEN** single_thread Agent 的 `tool_allowlist` 显式为空，所有依赖业务工具的 Feature 均关闭
- **WHEN** 用户与该 Agent 会话，模型尝试调用可选业务工具
- **THEN** 可选业务工具不执行，用户在会话中看到含工具名与未启用语义的明确反馈
- **AND** 已启用的上下文机制仍可调用四个内部工具（停用后它们也不可调用）；根固定工具 `external_credential`、`dynamic_mcp`、`read_handoff` 与当前根 Agent 已授权动态挂载的官方 MCP 工具仍可用

#### Scenario: 显式工具白名单不被默认集合自动扩宽
- **GIVEN** single_thread PA agent 已持久化显式记录了 `features.plugin_management` 的合法非空 `tool_allowlist`
- **WHEN** Gateway 为该 agent 创建新 session
- **THEN** session 的静态业务工具只启用该白名单列出的工具；除已启用上下文插件的四个内部工具、根固定工具 `external_credential`、`dynamic_mcp`、`read_handoff` 及当前根 Agent 已授权动态挂载的官方 MCP 工具外，仅在启用 `plugin_manager` 时按当前已启用 workspace 插件集合增加不冲突的自建工具名
- **AND** 若白名单不含 `skill`、`apply_patch` 或 `cordis_inspect_list`，session 不启用未列出的对应工具

#### Scenario: 启用 Cron 能力提供允许的原生调度工具
- **GIVEN** 某 Agent 启用了 Cron Feature 并已将其全部依赖工具保存到 `tool_allowlist`
- **WHEN** Gateway 为该 Agent 构建会话
- **THEN** 该 Agent 工具集包含 `schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit` 四项（不再提供已下线的 `schedule_run`/`schedule_history`）；合法关闭 Cron 后按最终工具选择提供，用户单独重新启用的工具不因 Feature 关闭而拒用

#### Scenario: Gateway 上报能力时标记 skill 默认开启
- **WHEN** Gateway 向 IM 上报当前节点可配置工具
- **THEN** 工具列表包含 `skill`、`cordis_inspect_list` 与 `cordis_inspect_query`
- **AND** 上述工具的 `default_on` 均为 true

#### Scenario: Auto 关闭不阻断会话内部上下文管理
- **GIVEN** 当前 Agent 启用了默认上下文机制，自动审批关闭
- **WHEN** 普通、Global、Personal 或子 Agent 保存笔记、恢复历史、查询预算或请求换窗
- **THEN** 仅作用当前执行会话的四工具无需额外审批即可执行，明确的底层拒绝仍保留
- **AND** 其他业务工具继续遵守原审批、选择与发送重验规则；恢复内容不生成新的授权

#### Scenario: 动态挂载的官方 MCP 工具自动并入当前根 Agent 有效工具集且不外泄给子 Agent
- **GIVEN** 某主 Agent 配置了显式 `tool_allowlist`（含空名单或非空名单）
- **WHEN** 该根 Agent 通过宿主按需挂载一个已授权官方 MCP 服务
- **THEN** 该 MCP 暴露的原生工具立即可被当前根 Agent 调用，无需手工将其加入静态 `tool_allowlist`
- **AND** 同节点上的其他 Agent、以及该 Agent 派出的任何子 Agent、Worker 或嵌套子会话均不会自动获得该动态 MCP 工具或其服务端指令；卸载后该工具立即从当前根 Agent 有效工具集移除

### Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离

#### Scenario: 开启 Feature 展开完整依赖
- **WHEN** 用户开启 Feature 或创建采用默认 Feature 的 Agent
- **THEN** 交互式回复需要 `send_message`、`skill` 和 `nano-interactive-ui`；插件开发与管理（`plugin_management`，默认开启）需要 `plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query` 和 `nano-plugin-development`；电脑操作（`computer_use`，普通助手默认关闭、新建个人助手 PA 在节点支持时默认开启）需要 `computer_use` 工具和 `nano-computer-use` Skill；Task 需要 `task_graph` 与 Cron Feature；`skill-creator` 是固定内置指导，不再属于可选 Feature 或 Skill 名单，其实际操作遵守工具权限；Cron 需要 `schedule_create/list/view/edit`；Heartbeat 需要 `read`。
- **AND** 内置 document 消费不依赖旧 memory 条目工具；主 Agent/普通 child 对正式记忆只读，文件工具不能直接修改正式库。Dreaming 使用自己的受限维护工具集，不暗中开启父业务工具；缺少可运行所需资源须显示不可用，不能假报运行。
- **AND** 默认开启 Task 的初始配置同时开启 Cron；依赖缺失时显式启用动作失败，已关闭 Skill 不冒充可加载。

#### Scenario: 合法关闭与共享依赖
- **WHEN** 用户关闭没有需要者的 Feature
- **THEN** 取消其直接关联资源，仍被其他 Feature 需要或属于基础固定的能力保留；Dreaming 停用不撤销普通文件工具/内置记忆。
- **AND** 不级联关闭依赖 Feature，关闭 Task 后 Cron 保持开启；随后单独打开工具或 Skill 不反向打开 Feature。

#### Scenario: 独立工具不恢复 Feature 行为
- **GIVEN** Feature 关闭而工具仍被合法独立选中
- **WHEN** Agent 调用 `plugin_manager`、`cordis_inspect_list`、`cordis_inspect_query`、`computer_use`、`task_graph`、`skill_manage`、`schedule_*` 工具，或 legacy 模式下可用的 memory
- **THEN** 操作按原授权与业务前置条件执行，不恢复 Feature 额外行为或已关闭的依赖 Skill（如 `nano-computer-use`）；document 不提供旧 memory 条目工具，Skill 工具不恢复自动 fork。

### Requirement: 能力配置 SHALL 在保存边界保护真实需要者

#### Scenario: 静态依赖不能被任意配置入口绕过
- **WHEN** 完整候选配置缺少开启 Feature 的必需依赖，或移除基础固定能力
- **THEN** 配置 API、预览与运行入口明确拒绝，不静默猜测点击顺序、不写入半套能力配置
- **AND** Feature 关闭而工具单独开启的完整配置合法

#### Scenario: 在途工作保护最小能力范围
- **GIVEN** 本 Agent 已接受 legacy Memory 维护或 Heartbeat 工作，或待撤销业务工具正在调用
- **WHEN** 用户尝试关闭仍被该工作需要的能力
- **THEN** 关闭被拒，原配置和业务工作不被本次操作改变；其他无关配置可修改
- **AND** 普通 Agent running、已完成记录和未来未接收的维护机会不构成此类阻碍；Dreaming 自动停用按独立取消规则保留已保存结果，后台 Skill 维护暂停

#### Scenario: 检查后出现的新责任不能绕过关闭保护
- **WHEN** 配置关闭与新 Task 责任或新定时安排并发到达
- **THEN** 先建立的有效责任使关闭被拒；先被接受的关闭使冲突的新责任或安排被拒，不出现双方都成功而能力缺失
- **AND** 使用状态不可确认时明确失败，不把读取失败当作空闲；重试和断联恢复沿既有配置 operation 保持一致

### Requirement: 通用交互说明区分本地采用与发送请求

#### Scenario: 普通 Agent、Global 与 PA 生成草稿
- **WHEN** Agent 使用可用交互能力提供可编辑回复
- **THEN** 可以使用通用 ComposeMessage 将当前编辑内容采用到指定聊天输入框，不需要 PA 专属字段或草稿工具；SendToChat 继续表示向本会话提交请求，不能混淆。
- **AND** 工具 schema、固定提示、加载的 Skill 与示例表达同一语义；系统负责补齐固定 format/catalog_version，Agent 只填写内容及适用的更新参数。

#### Scenario: 实际注册与恢复一致
- **WHEN** 上下文经历唤醒、历史恢复、执行子 Agent 交接或独立审核
- **THEN** 工具身份、来源、已有委托范围和真实发送回执仍一致；本地采用不成为公开发送或新增业务许可；没有暴露的工具不被提示为可调用。

### Requirement: 系统知识维护不进入模型的子 Agent 管理目录

系统启动的 legacy Memory 以及历史 Skill、combined、F4 维护保留当时的继承上下文与独立执行历史；新 Dreaming 使用显式输入和独立受限会话。这些维护均不发布为模型通过 `list_agents` 管理的子 Agent。模型正常委派的 Agent 发现、续接与取消能力保持。

#### Scenario: 长期 Agent 查询受管理的执行者

- **GIVEN** 同一 Agent 已完成多次系统知识维护
- **WHEN** 模型查询直接子 Agent 或递归查询后代 Agent
- **THEN** 新维护运行不在管理目录中，查询不进入这些维护分支；维护不会因历史积累扩大受管理 Agent 集合。
- **AND** 正常模型委派的运行按既有规则列出。

#### Scenario: 维护执行失败或取消

- **WHEN** 系统维护发生模型失败、步骤上限或取消
- **THEN** 保留真实终结状态和此前成功事实，未完成工作不推进维护周期，执行结束后释放运行资源。

### Requirement: 默认原生委派允许两层执行者

#### Scenario: 执行者再委派独立子工作
- **GIVEN** 使用 Nano 默认原生委派深度，主 Agent 深度为 0
- **WHEN** 深度为 1 的执行者创建下级执行者
- **THEN** 允许深度为 2 的执行者执行并按原生机制回传结果；普通与 PA 使用同一默认深度。

#### Scenario: 默认深度不无限扩展
- **GIVEN** 使用默认深度且未显式覆盖普通 spawn/fork 的深度配置
- **WHEN** 深度为 2 的执行者继续尝试创建第三级
- **THEN** 按原生深度上限拒绝；增加一层不改变并发上限、工具选择或授权范围。

### Requirement: 所有模型调用具备匹配入口的技术恢复

#### Scenario: 各用途临时失败
- **WHEN** 主/子 Agent、审核、输入分类、摘要压缩、记忆知识处理、网页提炼或模型连接验证遇到可恢复技术错误
- **THEN** 已有 Agent 请求保持 DSH 原生恢复；当前未覆盖的独立请求通过一个共享组件补齐，按适用策略重试、支持取消并记录尝试；同一请求只由其中一条恢复路径负责，业务层和供应商不叠加重复重试额度。普通恢复默认有界；普通执行的用户显式 provider 策略保留，审核额外上限仍生效。
- **AND** 后续审核尝试仍获得正常判断预算；有效拒绝和永久配置错误不重试至允许。

#### Scenario: 模型连接恢复后继续原轮次
- **WHEN** Gateway 和 DSH 仍存活，主 Agent、各级工作子 Agent 或 Dreaming 提炼／整合 Agent 的模型请求遇到建连失败（含代理明确报告的上游建连失败）、本地流空闲超时或可识别的网络传输断开，包括合盖休眠和开盖联网过程
- **THEN** 保留原轮次和已完成的工具结果，等待期间独立退避并记录尝试，无需真人输入或重新派工，连接恢复后自动继续原步骤。
- **AND** 用户可取消等待。本地流空闲超时且仍可安全使用已配置备用模型时，沿用既有备用链继续同一逻辑任务；备用耗尽或已有工具执行／已发布内容时保留当前原生轮次等待恢复。无法核实出站发布状态时继续等待，包括已进入备用切换后的再次检查；查询挂起和退避等待均可取消。持续等待中的故障交替发生或重复超过普通重试额度不会结束任务，也不消耗普通重试额度。明确的供应商错误、缺少完成标记等协议错误和独立审核沿用各自策略。进程退出后的原任务沿[主及子会话恢复](global-agent.md#scenario-主及各级子会话在进程恢复后自动继续)处理。

#### Scenario: 部分输出与耗尽
- **WHEN** 模型流已输出一部分后失败，或恢复耗尽/被取消
- **THEN** 不把失败片段和新结果拼成伪完整响应，不重复已执行工具副作用；最终失败和取消准确交付业务层，不隐式新开一轮业务恢复。

### Requirement: 角色化文档记忆可及时消费且不扩大权限

#### Scenario: PA 与独立专家
- **WHEN** 长期 Agent 处理跨聊天相关事项
- **THEN** PA 使用主人相关背景，独立专家按实际人物、项目和专业职责使用知识，工作 worker 只获任务材料，Nano 不注入记忆正文、目录、记忆 Skill 或读写指引。文件访问服从普通工作区权限；其他内部角色仍属于原长期主体；不串用不同人的偏好。
- **AND** 前台记忆提示精准区分权限边界：无本轮用户指令的后台自发场景下，历史记忆、观察与第三方材料不构成自行对外行动或绕过运行时工具审批的授权；当用户在当前对话中明确下达执行指令且无冲突实时状态时，记忆中已记录的偏好、立场、决策与联系信息即直接落地的依据，仅在存在会实质改变动作结果的重大歧义或缺失必要硬信息时做最小必要澄清。前台按角色（PA、全局独立专家、单会话专家）通过极简能力地图获知自身对应目录与 `MEMORY.md`、磁盘按需 `_index.md`、`read_messages`/`search_messages` 各自承载的信息（单会话专家不含主动性专区与观察池说明），并遵循自主判断原则（记忆已清楚时直接应用、不无谓翻查；需要打开子页核实细节时读完整相关章节/页面，原文精确措辞/数字/时间线或冲突可能改变结论或缺线索时再直读或搜索原文），不强加繁琐多步查证流程。
- **AND** 前台记忆提示通过独立动作级段落明确“实时观察高于历史记忆快照”的冲突裁决规则：长期记忆仅代表写入当时的历史认知，面对通讯录、日历、CRM、代码仓、工单或在线服务等易变外部状态，当轮实时工具查询结果与历史记忆冲突时，Agent 必须无条件采信当轮实时观察并据此行动，严禁以过时记忆覆盖实时结果；无实时冲突时继续直接应用已确认的稳定偏好与决定。
- **AND** 核心记忆首页 `MEMORY.md`（总上限 `8,000` UTF-16 码元）按清晰模块组织，避免动态工作流挤占常驻偏好与规范：PA 分为「主动性与介入偏好」「主人背景与常驻偏好」「沟通、输出与协作规范」「当前重点事项」「核心记忆导航」（独立专家对称分为「主动性与介入偏好」［仅全局独立专家］、「职责边界与环境约束」「交付、协作与沟通规范」「当前项目焦点」「核心记忆导航」；无内容模块可省略）。其中全局模式主体的「主动性与介入偏好」（或对等英文标题 `Proactive & Intervention Preferences`）维持独立硬配额 `<= 2,000` 个 UTF-16 码元与四档固定 H3 桶（复杂主动细则下沉 `knowledge/proactivity-policy.md`［上限 `6,000` 码元］），同时动态事项区（「当前重点事项」/「当前项目焦点」及对等英文标题）受独立预算上限 `<= 2,500` 个 UTF-16 码元约束，确保稳定偏好与规范区恒定保有独立空间；被动业务规范与回复格式显式保留适用范围（Scope），未经用户明确废止不得以窄场景特例覆盖通用规则，极低频偏好精简下沉时写入独立偏好短页并保留首页直链与目录别名。
- **AND** 宿主机在记忆库根下 0-LLM 确定性维护按需读取的目录索引 `_index.md`（按类列出全部活跃主题页路径、有界 frontmatter `aliases` 与简介并单列 `completed/` 已完结事项，严格排除 `timeline/`、`work-history/` 与后台私有 `knowledge/proactivity-signals.md`）：单页 `aliases` 在索引输出中严格限制为至多 `6` 个去重短词、单条 `<= 32` 码元且拼接总长 `<= 80` UTF-16 码元，简介 `<= 120` 码元，防止单页别名堆叠导致整份索引膨胀；后台 Dreaming 首轮预注入的 `<memory_index>` 维持 `4,000` UTF-16 码元上限不变，改为紧凑目录清单视图（逐项输出路径与精简简介，不重复链接路径、不带别名列表；超限时按行边界截断并附完整 `_index.md` 路径），确保有限预算内高密度呈现全部活跃主题与工作流。`_index.md` 仍不自动注入前台日常常驻上下文，前台保持零新增专用 `search_memory` 工具，通过既有原生文件读取与活跃目录查找发现长尾实体、消除孤岛。单次未满阈值的隐式反馈观察专档 `knowledge/proactivity-signals.md` 仍仅由后台 `Dreaming` 维护，不注入常驻上下文，且宿主文件工具守卫拒绝前台全局主会话或工作子会话读取、通过命令行访问或在检索结果中暴露该观察池文件。

#### Scenario: 关键记忆按上下文窗口加载
- **WHEN** 前台主 Agent 发出初始窗口或成功换窗后新窗口的第一个模型请求
- **THEN** 加载当时的 `MEMORY.md`。同窗后续请求复用该首页快照，包括 Dreaming 改写文件或运行时重启后的请求。
- **AND** 正式记忆文件及宿主机维护的 `_index.md` 可按需读取最新内容。普通来源变化和后台整理 checkpoint 不使前台整份记忆不可用，详情页与 `_index.md` 变化不注入提醒或追加常驻上下文快照；Agent 按任务需要读取目录索引与详情页。成功换窗后的请求只携带一份当前记忆首页与角色上下文，当前上下文统一提供窗口标识，检查点仅保留换窗原因和恢复提示。
- **AND** 内容保存与 Git 版本记录分别报告，正式内容仍只由 Dreaming 更新（`_index.md` 由宿主机在整理通过后自动生成提交）；未完成的持久更新不能声称已经保存。

#### Scenario: 主 Agent 加载超长首页
- **WHEN** 主 Agent 为新上下文窗口读取其私有目录 `~/.nanoassistant/agents/<agentId>/memory/MEMORY.md`
- **THEN** 在 8,000 个 UTF-16 码元以内载入全文。超限时，从开头按原顺序保留预算内的完整 Markdown 块或列表项，并告知后续内容已省略，给出完整文件路径供按需读取。
- **AND** 当开头没有能完整容纳的正文时只给出读取提示。该预览仅用于主 Agent 请求，磁盘上的首页原文保留。

#### Scenario: 记忆仓与维护态归入 Agent 私有 Home，零污染代码仓且共仓隔离
- **GIVEN** 两个 Agent 共用同一个干净的 Git 代码仓作为 workspace
- **WHEN** 两者分别初始化、读写正式记忆并运行 Dreaming 维护
- **THEN** 各自的 `memory/`（含独立 `.git`）、`memory-backups/` 与 `maintenance/` 均落在 `~/.nanoassistant/agents/<agentId>/` 下互不冲突
- **AND** 宿主 Git 仓库内不生成 `.nanoassistant/`，`.git/info/exclude` 不被修改，`git status` 保持干净

### Requirement: Dreaming 处理持续历史的合格增量并保持安静

#### Scenario: 统一凌晨自然日锚点、最小有效增量攒批、合盖唤醒补跑不漂移与主体持续工作共存
- **WHEN** 自动 Dreaming 已开启（未在节点本地文件显式覆盖固定滚动 `intervalMs` 时），到达节点同步的管理者有效时区（未同步时回退宿主系统时区）每日凌晨锚点（默认 `03:00`）且该自然日周期尚未完成、主体无条件满足距最近活动安静时长门禁（默认 30 分钟）且无前台在途模型请求
- **THEN** 所有类型 Agent（含 PA、Global 与单会话 Agent，包括进程重启后尚未收到新消息的已持久根会话）统一按同一夜间自然日规则评估：存在待处理的仓库卫生异常、待导入备份、待整合子任务复盘、人类触发的任务面板拍板反馈或首次空白记忆建档需求（记忆仓仍处于无二级页面的角色初始模板态），或存在待整理合格增量且其累积实质源材料达到最小增量门槛（默认 `2,000` 估算 tokens，可配置 `minSourceTokens`，设为 `0` 关闭增量延后），或存在待整理合格增量且距上次完成巩固或无积压周期已满最长延后天数上限（默认 `3` 天，可配置 `maxDeferDays`）时，启动整合并处理当前和旧窗口已完整保存的经历，不要求根会话结束、不截断正在进行的模型/工具；白天新建的主体从下一次凌晨锚点开始自动周期（不在创建首日白天误触发）；无合格增量（同步推进无积压基准周期），或仅存在未满最小增量门槛、无人类任务拍板信号且未达最长延后天数的低信息量普通对话时，不调用模型、保留未整理源流游标供后续合并，并将当夜检查槽位标为已完成以防定时空转或阻塞当夜主动筹划，资源不足保留积压
- **AND** 若节点因半夜合盖休眠或离线错过了凌晨窗口，恢复运行后在同一周期内满足空闲安静条件时自动补跑一次评估，且完成后下一自动周期仍严格锁定回次日凌晨锚点（不因白天补跑而滑坡漂移到白天时段）
- **AND** 保留实际发生的重复读取与回报，不对轨迹中的消息去重；区分继承背景、消息作者与工具实际结果；不消费主 Inbox、不扫描未授权源、不执行业务动作或发布 Skill

#### Scenario: 失败、冲突、输入分批与重启
- **WHEN** 整理只完成部分材料或部分保存，或保存期间到达新交流/来源撤销
- **THEN** 保留真实成功结果，不恢复已整合的过期结论或已撤销内容；本轮冻结后收到的普通纠正进入后续批次，不冒称已处理；仅确认本批已实际提供给整理者并完成应用的 Global 连续范围及已整合的任务摘要版本；任务摘要的取材省略不冒充完整历史审计，剩余材料可继续，恢复不重复追加同一记录
- **AND** 已有工作视图显示实际处理范围、变更、延期和未完成结果；普通成功不发聊天通知，模型正常停止不等于全部完成

#### Scenario: 关闭与手动整理
- **WHEN** 用户关闭 Dreaming 或明确请求手动整理
- **THEN** 关闭阻止自动运行，保留已有记忆读取和当前对话响应，长期记忆暂停自动更新；手动整理仍由唯一 Dreaming 写者执行，不受自动最小增量门槛限制，可不等夜间自动周期随时触发，仍遵守主体停用、权限、输入容量与并发限制
- **AND** 单会话 Agent 可将消息头里的 8 位 IM 消息引用直接传给 `memory_maintenance(run).request_ref`，运行时按当前会话中的实际人类输入核验。

#### Scenario: 低增量下真人已拍板
- **WHEN** 当夜其他门槛满足，增量低于通常阈值，真人对待拍板任务的决定已进入合格聊天经历，或在获准的未读整理范围内
- **THEN** 两者均保留人类反馈的门槛例外。已整合决定的后续读取、Agent 自行收起和普通消息仿写不能再次或伪造触发该例外。

### Requirement: 旧记忆可备份导入，临时旧模式仅经文件选择

#### Scenario: 升级、导入和回切
- **WHEN** 已有 Agent 升级或用户要求整理旧记忆
- **THEN** 默认采用文档记忆并开启 Dreaming，逐字保留旧备份；收到明确导入请求后才由同一个 Dreaming 把备份整理进角色文档，保留原义与来源，重复执行不产生同义副本。
- **AND** 文件可选 legacy，切换时仅所选机制运行，两库独立保存而不双向自动转换；默认历史处理从启用点开始，不暗中扫描全部旧聊天。

### Requirement: 停止使用和撤销来源不得被后台复活

#### Scenario: 明确停止采用知识
- **WHEN** 用户明确要求忘掉或停止使用某些内容
- **THEN** 主 Agent 当前及后续适用回答立即遵守并向相关原执行者传递要求，不调用遗忘工具、不登记持久停用名单；Dreaming 后续从聊天原文理解要求的范围，修改正文和入口。
- **AND** 关闭自动整理期间仍保持明确停止采用要求；不把当前遵守当作完成清理，也不声称清除了原始消息、Git、备份和所有副本。

#### Scenario: 后台读取来源
- **WHEN** Dreaming 读取或恢复来源材料
- **THEN** 仍核对当前来源权限和明确停止采用要求，不从无权访问的来源读取新材料，不复活已停止采用的知识。

### Requirement: 后台 Skill 自进化暂停，任务中创建能力保留

#### Scenario: 自动 Skill 维护暂停期间
- **WHEN** 任一运行模式积累 Skill 使用记录、达到旧 F3/F4/combined 门槛或节点重启
- **THEN** 不启动后台 Skill fork 或自动归档，不消费待维护证据冒充已完成；保留已有 Skill、使用统计与历史结果。
- **AND** 普通 Agent 按任务需要使用迁移适配的 Codex skill-creator 创建/维护 Skill，仍遵守现有范围、权限和真实操作回执；Dreaming 不发布 Skill。

### Requirement: skill-creator 内置默认可用，无需用户选择

#### Scenario: 新建、已有和旧配置升级
- **WHEN** 普通长期 Agent 开始任务、恢复或升级配置
- **THEN** 固定获得 skill-creator 的发现入口与简短学习触发指导，按需加载全文；旧 `skill_creation=false` 或 Skill 禁用名单不关闭这一个产品资产，不使合法配置无法启动。
- **AND** 其他 Skill 选择和底层工具权限保留；禁用真实操作工具时如实说明限制，Dreaming 不获得创建能力。

### Requirement: Dreaming 按交流与任务经历组织记忆

本条中轨迹提炼及下属摘要仅适用于仍符合来源资格的执行。Global 和 PA 的工作 worker（包括旧会话及其后代）不再是合格来源；旧摘要不进入新的整合或历史回查。父级真实收到的工作汇报属于父级自身材料。

#### Scenario: Global 原文与第一层任务复盘
- **WHEN** 同一主体的 Global 跨聊天、跨窗口持续交流，存在其他合格的子执行来源或任务变更上下文
- **THEN** 合格交流保留原文、按连续范围分批进入后台整理。任务动态来源含已摄入的 Inbox 工具结果、绑定聊天输入、可信旧任务事件，以及 Global/PA 原有范围内同步准入但尚未消费的可见任务动态。向模型展示的所属会话与人类操作者引用不超过 8 位，按内部原消息标识跨周期整合并推进对应批次时间截点。换窗恢复清单不进入人类对话轨迹。第一层子执行形成会话级任务复盘，与已有记忆一起由一个整理者更新同一文档库。
- **AND** 整理时按可信角色选择反思关注：PA 保留用户目标、处境、关系、帮助效果以及四档主动性校准；独立专家关注领域与项目变化、已确认决定、环境条件、真实成败与多人协作，区分合作者偏好、任务要求与项目决定，并在全局模式下结合宿主提供的绑定管理者身份维护分层主动性校准。共同的证据、适用范围与主动沟通偏好规则保持，按 PA/专家现有实体、知识、事项/项目、历史和短入口维护，不新增互相隔离的知识库；更深层结果经所属任务归纳，不独立逐层摘要；提炼与整合正文只直接陈述有证据支撑的事实、适用条件与真实不确定性，略去无依据猜测，不在记忆条目中重复附加“不代表发送/预订/付款/部署授权”等通用运行时权限免责套话，也不将已拍板硬规则软写成“提醒主人”。
- **AND** 对 PA 与全局模式独立专家的主动性偏好统一采用快慢双速、冷热隔离、归因解耦与多人作用域隔离规则：
  - **冷热隔离与清晰触发句式**：`MEMORY.md` 的「主动性与介入偏好」严格只记录跨事项、可复用的长期主动策略、禁区与触达节奏，**严禁**将一次性（one-off）具体待跟进事项、单次日期提醒或单次条件盯梢写入该分区（此类热意图由 `task_graph` 等待态承载并在完成后退役）；在「积极盯紧与提前备料」与「低打扰挂卡与静默跟进」两栏中清晰分离触发条件与介入方式（采用「`<触发条件/适用范围> → <介入动作或档位>`（详情/依据链接）」表达），减少仅凭关键词相关便误触发的风险。
  - **快慢双速与多人作用域隔离**：PA 主人或独立专家绑定管理者针对整体职责明确说出的长期主动介入规矩直接写入 `MEMORY.md` 对应分栏（复杂巡检或早报组织细则下沉至 `knowledge/proactivity-policy.md`）；单个普通协作者在私聊或针对提给自己的候选卡明确提出的个人边界直接写入带该协作者或该会话范围限定的单行规则并把详细沟通/交付偏好沉淀至 `entities/`（或对应 `projects/`）页面，不越权封杀独立专家对其他团队成员或业务群的正常岗位职责；被动业务执行清单与常规回复排版风格归入 `MEMORY.md` 稳定规范区与二级知识/人物页而不占用主动介入专区；仅采信人类（`actor.type === "user"`）针对单张 `待拍板`（`proposed`）提议卡的拍板操作（批准、先存着、未采纳关闭或删除）或对自发提醒的单次隐式反应，以顶层列表项（保留协作者与会话作用域）记入 `knowledge/proactivity-signals.md` 观察池，同类同向在同一适用作用域内跨事项或跨天累积满两次及以上才提炼晋升入 `MEMORY.md`（单个协作者的点卡信号晋升为该协作者/会话范围边界，跨项目多方一致印证的岗位经验方可提炼为岗位通用准则）并移出待观察项，超期未复现的孤立样本自动清理；严格区分内容本身的业务评价、触达时间点抱怨（仅调时段与汇总方式，不封杀事项）、常规 `todo`/`doing` 任务的正常完结关闭、Agent 自身收起过期提议卡以及系统/Agent 自动收口过期 `waiting` 条件等待的维护操作。

#### Scenario: 从任务材料形成可复用的理解
- **WHEN** 一份任务复盘包含可复用结论、当时的任务要求和已被替代的尝试
- **THEN** 整合按当前角色判断长期价值，主题页保存有来源的现行认识和适用条件，历史页保留有助于理解或回查的关键经过。
- **AND** 保留任务要求的原适用范围，详细经历仍可通过合格来源回查；`knowledge/*.md` 中的通用经验与方法论页保持去案例化，只记录可复用的抽象准则、适用条件与例外，将一次性任务经过与原始工具/定时回执留在 `timeline/daily/`（独立专家为 `work-history/`）或 `completed/` 并以相对 Markdown 链接溯源，同时保留确立长期事实、偏好或决定的邮箱及显式消息引用等硬锚点。

#### Scenario: 按主题重组已有知识、区分拆页与完结归档并回归 `timeline/daily/` 定位
- **WHEN** 一次整合有足够依据更新与本批相关的已有主题或沉淀当日进展
- **THEN** 默认仅对本批新信息触及的段落做局部增量编辑，避免无故重写无关旧段落造成精确限定词磨损；合并重复、原地修订过时结论为当前有效状态、保留仍适用的例外、规则适用范围（Scope）与关键决策指针，并为页面 frontmatter `aliases` 补充常见品类与同义检索线索。
- **AND** 活跃有效内容本身超出主题页单页硬上限（`16,000` 个 UTF-16 码元）时，在所属活跃目录（`entities/`、`knowledge/`、`workstreams/`、`projects/`）内按子主题拆页并互相链接，不靠删除有效事实压字数，也不再将主题页超限历史倾倒进 `timeline/daily/`；仅彻底结项的工作流或项目移入同类别下的完结子目录（PA 为 `workstreams/completed/`，独立专家为 `projects/completed/`，适用 `32,000` 码元安全上限），不新增泛化的一级 `archive/` 目录；人物页状态变更原地更新，知识偏好/事实原地更新，被推翻的重大决定原地标注已替代并指向新决定，均不做跨目录归档搬家。
- **AND** PA 的 `timeline/daily/YYYY-MM-DD.md` 回归按自然日横切的高层次概览与跨渠道全景目录（维持 `32,000` 码元宽松安全上限，允许与主题页适度简要重叠），按需沉淀当日概览（2–5 句主线与状态）、按主题简述的推进与拍板及跨渠道/非 IM 有效产出、当日状态变动的已解决/未决与明日关注项、可选跨日节奏观察及少量参考来源；不复述逐轮对话草稿、大段日志或铺满屏哈希；纯寒暄无实质进展的安静日子不创建文件。
- **AND** 日常请求中直接装入的 `MEMORY.md` 按 5 模块维护且对首页更新保持温和克制引导（仅更新子页详情且首页仍准确时保持原样，涉及常驻偏好、规范或重点事项变化时正常更新）；全局模式主体保持「主动性与介入偏好」`<= 2,000` 码元，所有主体动态事项区（「当前重点事项」/「当前项目焦点」）保持 `<= 2,500` 码元，项目进展细节、被动业务细则与复杂主动策略下沉至二级页面。跨页迁移的有效内容在接收页保存前仍可从原页读取。

#### Scenario: 旧子会话续做
- **WHEN** 仍属于合格来源的子会话继续产生合格历史
- **THEN** 重新从该会话截至本批边界的合格历史按预算选择材料，生成新摘要替换同一会话旧摘要；无更新复用，不生成增量阶段复盘链。
- **AND** 来源与省略清楚，不声称完整重读全部历史；其后无新增 Global 消息也能处理更新。

#### Scenario: fork 继承背景用于理解
- **WHEN** 子任务自身指令或结果依赖继承的父会话条件
- **THEN** 合格继承历史与自身经历一起按输入容量选材，标明背景及原作者、时间、来源；背景曾被整理不代表必须删除，子续做后仍重新提炼并替换摘要。
- **AND** 继承内容不计为 child 新经历，同源引用不算多份独立证据；缺失或未提供的条件保留未知，不新增背景摘要阶段或平行 fork 存储，不突破当前来源资格与允许历史范围。

#### Scenario: 保真轨迹与 History 定位
- **WHEN** 提炼或整合消费经过资格筛选的轨迹
- **THEN** 共享可读格式，保留真实角色、工具名、参数、结果、call id、Inbox 读取过程及 IM 发送者和目标；按实际 session/window 分组并使用可读时间，不显示内部 events 分段、不编造主题或把工具结果改为真人直接输入。
- **AND** 两阶段先裁剪可按来源定位回查的普通单条工具结果，再按整批预算选材，标记省略并保留工具身份及原始定位。Inbox／Conversations 返回正文原样呈现，不按会话来源删消息、不去重、不重排 JSON、不拼接多次读取的片段。原始历史回查保留未做批次裁剪的证据，实际 IM 补查仍执行宿主权限。
- **AND** 来源使用短标签；子会话的原始委派输入及真实发送者为主 Agent 的消息标记 `[main agent]`，真人输入、任务上下文变更（`[task context]`）、其他 Agent 消息、助手文本和工具调用／结果分别区分，不添加 `evidence` 权限解释。只有实际取材遗漏时才显示简短说明。
- **AND** History 指针来自实际可读 item，以 session_id/window_id/item_id 定位；独立 tool/call 不能假充可读 item。缺失定位只保留原工具身份，不生成假引用。
- **AND** 子轨迹仍优先输入及 Inbox/conversations 结果，再助手文本，再其他工具；同层最近优先、调用结果成组，呈现恢复源顺序并区分继承背景和自身经历。

#### Scenario: 固定规则与批次材料分离
- **WHEN** Dreaming 开始整合批次
- **THEN** system message 只放固定职责与工具/证据规则，动态 user message 放角色背景（全局独立专家同步携带可信绑定管理者身份引用）、当前短首页（全局模式主体若已存在合规长度内的 `knowledge/proactivity-policy.md` 主动策略细则或 `knowledge/proactivity-signals.md` 观察池，同步内联其当前正文供本批对照修订、跨天计数与超期清理，并一并计入首轮预算；超限异常文件仅提供路径修复提示）、宿主机维护的全库目录索引 `_index.md` 有界概览（硬上限 `4,000` 码元，超限按行截断并附磁盘路径，磁盘缺文件时内存即时生成，减少目录摸索轮次并避免重名建页）、实际目录与来源资格截点。
- **AND** 首轮用户消息直接包含入选的主轨迹（及适用的未消费任务上下文更新）和子任务摘要，标明新增、替换或无信号。换窗后可恢复原始维护输入；详情页按需读，原始业务依据按需用 source_history/conversations 回查。提炼阶段也直接输入选定轨迹。

#### Scenario: 原生维护工具与单写者
- **WHEN** 整合 Agent 编辑记忆
- **THEN** 使用普通文件工具和平台原生 Shell（Windows 为 `pwsh`，POSIX 为 `bash`，均禁止后台启动及超时转后台；平台 Shell 仅用于前台文件操作，禁止运行 `git` 命令），正式记忆仓作为 cwd 与写入目标；来源材料只读，工具沿用部署 sandbox，普通主 Agent 禁写正式记忆不变；宿主机禁止整合 Agent 通过 `write`/`edit` 直接修改宿主机派生的 `_index.md`。
- **AND** 超时/取消停止对应命令后再结束本批，普通 Agent 后台能力不变。删除和重命名可用于正常重组，同一正式仓保持唯一维护写者。
- **AND** 整合正常结束后若仓库仍有问题，宿主在同一会话最多反馈三次。仍无法完成时尝试恢复该批开始时的 Git 提交，撤销本批新增的未跟踪文件，恢复已跟踪文件至起始提交内容。因模型错误、取消或来源失效而提前结束时，保留实际文件和 Git 历史。

#### Scenario: 提炼输出、宿主机防丢校验与整合批次 Git 提交
- **WHEN** 任务提炼或记忆整理执行结束
- **THEN** 两阶段均不提供私有 `finish` 工具。提炼从最终 JSON 读取并校验 `rollout_summary`、`rollout_slug`，两者为空表示无信号。整合 Agent 仅直接编辑正式记忆仓中的 Markdown 文档（不执行 `git` 命令），由宿主通过隔离的私有 Git（Windows/macOS 桌面端与 Windows 独立安装包内置纯本地私有 Git，不修改系统 `PATH` 且屏蔽用户/系统 Git 配置；Headless 与开发态回退系统 Git 并保持同样配置隔离）在校验通过后自动完成单次原子 Git 提交并刷新 `_index.md`，不使用暂存发布计划或专用 git_commit 工具。没有改动时可以直接结束。
- **AND** 每次整合正常结束后，宿主先清理/忽略工作区中对宿主机派生文件 `_index.md` 的意外改动，再检查正式仓物理与结构卫生（校验阶段跳过 `_index.md` 避免搬迁/删页死锁，且放行待由宿主原子提交的合法 Markdown 修改；含根目录有符合 `8,000` 码元上限的常规 `MEMORY.md`、一级子目录符合角色规范、库中只保留受支持的 Markdown 页面且仓内相对 `.md` 链接经安全解码后指向真实存在的页面并放行合法外部协议与应用内 `/tasks/`、`/im/v1/` 路由、全局模式主体［含 PA 与 `work_mode === "global"` 独立专家］的 `MEMORY.md` 包含唯一合规四档「主动性与介入偏好」章节且该章节不超过 `2,000` 码元并禁止引用 `proactivity-signals.md`、本批新建或修改的 `MEMORY.md` 动态事项区不超过 `2,500` 码元且不使用旧笼统 `## Topics`、`knowledge/proactivity-policy.md` 仅在全局模式主体记忆库允许存在且满足 `6,000` 码元上限、`knowledge/proactivity-signals.md` 仅在全局模式主体记忆库允许存在且以顶层列表项表达待观察信号并满足长度与条数上限、本批新增或修改的二级活跃主题页与历史/完结事项页［`timeline/`、`work-history/`、`workstreams/completed/`、`projects/completed/`］分别满足 `16,000` 与 `32,000` 码元单页上限、本批触及的既有活跃主题页未在全仓现存合法活跃主题页及完结事项页均不再保留且无明确撤回/纠偏说明［来自更新页或本批助手回复］的情况下静默删除邮箱等硬锚点或显式消息证据指针、且来源仍获准）；同一整合 Agent 收到可修复的问题并继续修复，全部通过后宿主以原始字节原子提交本批变更并 0-LLM 确定性刷新与提交 `_index.md`（若内容有变；宿主提交或刷新失败按基础设施错误中止且不推回模型修复），再核对本批变更内容与 Git 版本一致，随后记录成功并推进对应来源与已整合的任务上下文去重标识。
- **AND** 模型失败、取消、输出结构错误、文件核对失败或仓库状态无法确认时不推进对应进度。最终状态依据宿主回执。
- **AND** 即使没有新增来源，正式仓的物理问题（含未提交改动、不受支持文件及缺失或超长的 `MEMORY.md`）也能触发整合；存量尚未补齐 5 模块或「主动性与介入偏好」章节的正常 `MEMORY.md` 或历史遗留未触及的超长旧主题页不在无新增来源时单独触发空整合。仅来源资格变更或仓内已有页面出现新的有效 Git 提交，不触发全库逐页验证。

#### Scenario: 按模型容量联合安排材料
- **WHEN** Dreaming 对积压交流和任务经历选材
- **THEN** 两阶段各自以实际模型声明上下文的 70% 为首轮完整输入估算上限，并保留输出容量；系统提示、工具、记忆入口、目录索引概览与来源说明计入首轮请求；入选的轨迹与摘要正文计入预算，并为固定输入保留容量。默认不再固定 24K；显式材料上限仍可缩小批次，模型容量未知时如实不可用。
- **AND** Global 连续原文和对应截止时间内的任务摘要共享预算，装不下的完整摘要在继续推进下一段 Global 前补批处理；正式仓干净且核对成功后才推进实际已纳入的来源/摘要版本，未来材料、失败与取消不被误标完成。

#### Scenario: 连续批次和独立进度
- **WHEN** Global 积压超出一批预算，或任务提炼成功而整理失败
- **THEN** 成功保存后推进对应 Global 范围及已整合摘要版本，正常情况下继续本次冻结目标，无 Dreaming 专属累计时长/步数限制；真实失败终止本次并保留已保存进度，后续运行根据实际正式工作区保留已保存的变更，并按当时最新上界重新冻结，旧轮次清单不成为准入条件；已提炼但未整合且版本匹配的有效摘要可复用。
- **AND** Global 未读交流因预算延后而不丢弃；不把窗口、LLM step 或每次 child 唤起当作独立记忆事项，不向模型要求逐 step 覆盖清单。
- **AND** 业务任务未完成或执行失败仍可总结经历，无信号正常结束；真实提炼故障停止本次并重试，不承诺永久故障时仍绕过推进。旧批次不提前纳入未来 child 结果，当前对话采用较新纠正，后续批次再持久化；来源资格变更使正在处理的旧 generation 批次失效，实时 IM 补查受当前权限限制；已经记录的执行轨迹不按会话来源删改。

#### Scenario: 同一决定先整理后读取
- **WHEN** 一条合格任务动态先被夜间整理，其后由主 Agent 从聊天读到，或同批出现于两者
- **THEN** 以原消息为单位只整合一次业务决定。保留实际阅读经历和同批其他内容，不把重复阅读当作新拍板。整理不消费 Inbox，不额外叫醒主 Agent，失败或未入选不能标成已整合。
- **AND** 历史可信任务上下文和当前聊天采用同一去重边界，操作者身份依据宿主证据，不能据正文冒充。

#### Scenario: 源流遭遇进程中断未启动工具结果与已关闭历史轮异常时保持韧性，绝不静默假绿灯
- **GIVEN** 某个启用 Dreaming 的助手（PA、普通全局助手或单会话助手）的对话历史中出现过以下任一情形：
  1. 助手单步发出多个并行工具调用，部分工具尚未发出执行启动事件即遇进程中断，运行时为全部调用补写了中断错误结果（`TOOL_NOT_STARTED` / `interrupted-tool-result`）；
  2. 早先已终结的历史轮次中残留了未闭合的工具调用记录，而该轮次之后已有新的已完结对话轮次；
  3. 历史日志存在无法配对的真实损坏记录、来源权限刷新失败或其他源流阻断，同时游标之后已存在新的已完成对话。
- **WHEN** 自动或手动 Dreaming 扫描源流边界并执行整理
- **THEN** 对情形（1），源流边界与冻结逻辑将属于当前轮次助手声明工具调用集合的中断错误结果识别为合法已完结记录，继续跨越并完整纳入中断之后产生的全部合格对话，更新正式记忆与目录索引；
- **AND** 对情形（2），源流边界在已终结的历史轮次边界记录显式异常缺口并重置该已关闭轮的未决集合，不永久锁死后续已完结对话轮次（末尾尚未终结的在途轮次仍保持等待不提前切片）；
- **AND** 对情形（3）或任何“在已确认游标之后存在已完成步骤却无法推进安全边界”的阻断场景，系统绝不得将其静默报为“无新增量（`no_eligible_increment`）”或将当夜标记为已完成/清零连续失败计数，而必须按真实失败进入指数退避并持久化失败记录与可读原因：对拥有 Work 视图的 Global 与 PA 助手在既有 Work Dreaming 记录列表中直接呈现该失败记录与原因，对无 Work 视图的 `single_thread` 助手通过 `memory_maintenance(action="status")` 暴露阻断与退避状态（不发送聊天告警，也不在 Work 页新增固定常驻状态栏）。

### Requirement: Dreaming 原始依据回查与自身上下文恢复互不混淆

即使持有旧批次的摘要，也不能通过 source_history 回看工作 worker 或其后代。

#### Scenario: 核实业务原文与缺口
- **WHEN** 后台整理需要核实摘要或交流省略的条件
- **THEN** 可按需查找、分页读取获准来源当前或旧窗口的持久原文，保留实际作者、时间、原始定位和未完成范围；执行会话范围与本批时间边界始终生效；来源 generation 变化中止旧批次，实时 IM 补查另执行当前权限。
- **AND** 缺失、实时 IM 访问撤销、越界或未完整读取如实呈现，不以无关记录替代，不因此推进增量处理位置。

#### Scenario: 维护执行自己换窗
- **WHEN** Dreaming 自身发生上下文换窗并继续整理
- **THEN** 用 history 恢复维护会话自身，用 source_history 核实获准业务来源；两种工具名称、描述及范围明确不同，共用历史查询能力，原普通会话恢复行为保持。
- **AND** 维护笔记和历史不是新增用户经历；恢复不得重复已完成应用或复活当前已失效的依据。

#### Scenario: IM 只读补查
- **WHEN** 整理者围绕本轮相关人物、事项或来源补读获准 IM 上下文
- **THEN** 复用 conversations 的只读 info/read/search，按当前主体资格和本批允许历史范围返回实际消息及来源；未具备该读取能力时如实说明。
- **AND** `conversations(read).message_id` 接受整理材料中出现的 8 位消息引用，按所属 Agent 的映射定位同一条原消息。
- **AND** 不消费 Inbox 或改变未读状态，不发送或变更群聊，不推进 Global/child 处理进度；重复消息去重，未来或无法证明历史版本的内容不当作本批证据。

### Requirement: Agent Context SHALL 保留完整信息并区分稳定指导与本轮输入

#### Scenario: 首次处理请求与能力更新
- WHEN PA 或普通 Agent 首次处理请求，或有效环境／Skill 选择发生变化
- THEN 模型在决策前获得有效身份、边界、环境和可用 Skill 入口，环境／能力信息与触发本轮的消息可区分且保留来源，不因顺序改变获得真人授权资格。
- AND Nano 自有固定指导和动态行动提示使用英文；用户自定义指导、任务原文与历史消息保留，Feature 关闭和工具选择继续遵循现有契约。

#### Scenario: 去重与按需读取
- WHEN 同义指导被合并或详情改为按需读取
- THEN 独有事实、权限约束、来源语义和必要行动规则仍在消费时可获得，详情有可发现且有权限的入口；普通输入和内部对象重建不重复追加无变化信息。
- AND 新 PA 使用更新后的默认指导，既有已保存自定义指导不自动回填。

### Requirement: 用户删除 Schedule 后 SHALL 通知所属 Agent

#### Scenario: 用户删除独立或 Task 关联的 Schedule
- **WHEN** 用户通过设置页成功删除一个 Schedule
- **THEN** 所属 Agent 获得明确的 Schedule 删除 reminder，包含可识别标题、唯一 ID 及删除事实；即使没有关联 Task 也要通知
- **AND** 若该 Schedule 曾被某个 `waiting` Task 选填绑定，任务详情查询如实反映该关联定时器已失效，系统不再为此另行派发自动修复催促唤醒

#### Scenario: 重试、恢复和停止边界
- **WHEN** 删除结果或通知投递在重试／重启后恢复，或 Agent 当前处于停止／禁用边界
- **THEN** 仅确认成功后表述删除，尚未消费的通知可恢复，同一删除不重复呈现已消费提醒；通知不解除停止、恢复 `paused` 或增加行动权限

### Requirement: 产品身份与关键记忆具有明确来源

#### Scenario: 产品身份随当前配置提供
- **WHEN** 根 Agent 或内部执行者开始/恢复工作或在配置更新后开始下一轮
- **THEN** 获得真实产品名称及 Agent ID，内部执行者明确所属主体；执行窗口导航不将会话 ID 称为名称。

#### Scenario: 一页关键记忆及详细目录
- **WHEN** 有效 MEMORY.md 进入请求
- **THEN** 它直接提供一页关键记忆，明确完整文件路径及正文边界；详细记忆在固定主体目录按需查找，日常不常驻备份/缺工具导航。

### Requirement: Dreaming 使用自己的受限维护能力

#### Scenario: 自动维护独立于前台工具选择
- **WHEN** 前台未开放维护或写入工具而自动整理其他条件成立
- **THEN** 后台按自身工具与权限运行，不暗中开启前台能力；关闭、来源资格、路径边界和真实保存回执照常生效。

### Requirement: 工作指导与维护结果使用实际消费者接口

#### Scenario: 来源和交付规则
- **WHEN** 工作 Agent 消费消息和公开发送结果
- **THEN** 来源指导使用真实消息字段及工具调用语义，公开交付以实际 sent 结果为准；审批器私有记录标签不进入工作指导。

#### Scenario: 记忆维护状态
- **WHEN** Agent 查询记忆整理状态
- **THEN** 返回有界积压、实际阻塞、保存及版本记录事实，不返回内部调度游标、去重集合或要求模型操作宿主版本计数器；状态查询不推进整理进度。

#### Scenario: 仅本轮例外
- **WHEN** 用户明确限定更正只用于本轮
- **THEN** 本轮遵守新要求，不将旧记忆登记为长期停用或永久删除；Dreaming 保留该情境范围。

### Requirement: 子执行上下文服从原生执行方式

#### Scenario: 普通子 Agent
- **WHEN** Global、PA 或 SingleThread 的普通内部子执行接到委派
- **THEN** Global／PA 一级采用 DSH 工作基础上下文与完整事项职责；其普通二级只采用 DSH 原生子 agent 上下文和父级子任务，不注入额外 Nano 身份或一级职责。
- **AND** SingleThread 普通子执行保留明确内部身份与可调用工具；普通子会话均不复制父 Persona 的公开交付职责，产品权限按真实身份在宿主执行。

#### Scenario: fork 子 Agent
- **WHEN** fork 子执行开始或恢复
- **THEN** 系统提示与工具定义保持实际父级的有效工作配置一致，在历史后追加任务/回传边界，继承前缀保持可复用；父级可以是主会话或一级执行者，不能把一级 fork 重新解释为根职责。
- **AND** 宿主权限验证不因工具可见而放宽，原生深度与返回语义保持。

### Requirement: Dreaming 只获得有消费用途的上下文
#### Scenario: 提炼和整合
- **WHEN** Dreaming 组装首次输入或读取来源恢复结果
- **THEN** 保留证据定位、操作与恢复需要的信息，不暴露后台运行/周期/来源版本及原始边界字段；经过筛选的材料不宣称是完整轨迹。

### Requirement: 临时能力检查不污染或阻塞持久执行

#### Scenario: 常规能力目录读取与保存校验在常驻运行时零子进程完成
- **GIVEN** 节点在线且目标 DSH 运行时分区可用，目标工作区与 Agent 配置不存在未挂载的第三方自定义代码插件或未挂载的非空声明式扩展（无论工作区是否包含 `.env*` 文件、距离上次读取多久、目标普通助手是否已停用或尚未产生聊天会话、节点运行在 macOS / Windows 还是 Linux）
- **WHEN** 节点执行现有助手能力目录读取（`agent.capabilities.resolve`）、新建助手默认能力目录读取（`node.capabilities.resolve`）或涉及能力变更的保存校验（`configuration.prepare`）
- **THEN** 节点直接在常驻 DSH 运行时内通过只读内存工具模板、已挂载插件工具状态、零监听磁盘 Skill 扫描、无 Agent Workflow 目录查询与缓存模型推理信息完成能力目录构建
- **AND** 不启动一次性 DSH 检视子进程，不在后台维护 `spare` 预热子进程，不调用 `ctx.agents.create`，也不向持久聊天 home 写入 `preview-*` Session 目录
- **AND** 返回的 Tools、Skills、Features、固定工具、Workspace 插件归属与模型推理能力与实际运行语义保持一致，依赖校验与关闭占用保护不降级

#### Scenario: 显式提示词预览与未挂载第三方自定义插件按需走隔离检查
- **WHEN** 用户显式请求预览完整 System Prompt（`agent/node.prompt.preview.request`），或能力目录读取/保存校验的目标包含未挂载的第三方自定义代码插件、未挂载的非空声明式扩展、相对路径扩展、清单读取异常，或目标常驻 DSH 分区暂不可用（含已停用 PA 的个人分区未运行）
- **THEN** 节点按需在独立临时进程与临时 `DSH_HOME` 中执行隔离检查，不把未验证的第三方插件加载进在线聊天主进程，临时 Session 不写入持久聊天 home
- **AND** 成功获取结果并通过截止时间与代次校验后立即返回结果，进程组终止与临时目录清理在后台受控完成（清理未结束前继续计入并发槽位、节点关闭等待其收敛、清理异常仍保留租约供恢复）；失败、超时或取消路径同步完成清理后再释放槽位

#### Scenario: 取消检查后立即重试与并发槽位隔离
- **WHEN** 一次按需隔离检查被取消或并发重试同一候选
- **THEN** 取消的检查等待旧工作者释放后再取得新的真实检查结果，同一候选的并发请求共享单次检查
- **AND** 清理未能确认时保留临时租约；没有活动检查时，后续请求重新核实租约和进程身份，已退出的工作者可被安全回收

#### Scenario: 托管 POSIX 电脑的按需隔离加载进度与本地扩展
- **WHEN** 托管 POSIX 节点执行按需隔离检查且标准运行环境仍在持续加载模块
- **THEN** 允许启动和实际检查分别在有界时间内完成（无模块加载进展 7 秒中止、持续加载上限 20 秒、就绪后独立 7 秒执行预算）；启动没有进展或超过上限时中止检查，保留未提交输入供重试
- **AND** 非标准自定义配置与所有者扩展的执行期仍受原有 7 秒限制，不放宽所有者扩展执行限制

#### Scenario: 托管 Windows 电脑的按需隔离加载进度与本地扩展
- **WHEN** 固定安装配置的 Windows 按需隔离工作进程需要长时间加载真实能力
- **THEN** 启动受绝对截止时间与无加载进展期限约束，随后独立限制目录检查和预览；开始挂载所有者或 Workspace 的可执行扩展前收紧执行期限

#### Scenario: POSIX 父检查器退出
- **WHEN** 启动按需隔离检查的父进程退出，检查进程仍在独立进程组内
- **THEN** 即使插件阻塞主事件循环，也终止该检查进程组，无需启动新检查器；持久执行和其他检查不受影响

#### Scenario: 检查卡住或并发超限
- **WHEN** 按需隔离检查超过 deadline、取消或达到并发预算
- **THEN** 调用有界失败，已有聊天和其他 Agent 执行进程不因该检查而重启；释放后允许新检查成功
- **AND** 涉及能力或环境变更的保存仍使用实时目录验证真实候选，不以陈旧展示缓存扩大工具或 Skill 权限

#### Scenario: 轻量配置保存不触发能力目录构建
- **GIVEN** 目标 Agent 已存在且在线
- **WHEN** 用户保存的配置变更仅涉及非能力、非环境字段（如默认模型、备用模型、推理强度、最大输出、名字、签名、人设说明或协作范围），未改动 Feature、工具白名单、Skill 选择与根目录、工作区、Agent Home、插件扩展、记忆模式/知识开关、执行架构或主运行引擎
- **THEN** 节点 `configuration.prepare` 保留并发配置预留冲突检查且不执行能力目录构建，直接进入配置应用并由节点权威校验模型与推理强度合法性
- **AND** 若本次保存涉及任意能力或环境字段变更，节点仍以真实候选执行精简能力校验与动态占用保护，不以陈旧缓存放行越权或非法配置

#### Scenario: 能力检查超时与能力占用不可确认明确区分
- **WHEN** 需要执行按需隔离能力检查的配置保存因检视超时或并发满额失败
- **THEN** 节点跨进程保留错误诊断码、记录真实错误日志并返回 `catalog_timeout` 或 `catalog_busy`，不再将其笼统映射为 `capability_usage_unavailable`
- **AND** 仅当系统确实查询能力动态使用状态（如活跃定时任务、在途工具调用或维护工作）且查询不可用时，才返回 `capability_usage_unavailable`

#### Scenario: 普通记忆更新不触发能力目录失效，技能写入按作用域精准失效
- **WHEN** 节点上的 Agent 发生普通记忆事实写入、记忆复盘或 Dreaming 更新，未改动 Skill、插件或模型配置
- **THEN** 节点不中止正在进行的检查，不发出全节点能力目录失效通知，也不触发后台预热或 `preview` 检查
- **AND** 当 `skill_manage` 或技能复盘实际写入/更新技能时，`project` 级技能按受影响 Agent（及同工作区 Agent）精准失效，`global` 级技能按节点级失效；插件变更按目标 `agent_id` 精准失效

#### Scenario: 外部 CLI 登录态探针后台异步刷新不阻塞目录读取
- **GIVEN** 本机安装了外部 CLI 运行时（如 Codex、Claude Code、Antigravity），节点已持有该可执行路径的上次登录态探测结果且距上次探测已超过 60 秒
- **WHEN** 设置页请求模型目录（`node.models.catalog`）或能力目录（`agent.capabilities.resolve` / `node.capabilities.resolve`）触发 `WorkerModelCatalogManager.snapshot()`
- **THEN** 节点立即返回最新已知登录态快照而不阻塞等待外部 CLI 子进程，同时在后台以单飞方式异步刷新登录态探针
- **AND** 若后台刷新发现登录态状态发生变化，节点更新缓存并通知 IM 失效对应能力目录；用户显式刷新 Worker 目录或失败确认路径仍同步等待最新探测结果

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

### Requirement: 主会话 fork 默认关闭，可按现有工具规则开启

#### Scenario: 新建和无显式工具选择
- **WHEN** 新建 Global、PA 或 SingleThread 主 Agent，或主会话配置没有显式工具名单
- **THEN** subagent_fork 默认不启用，仍可在现有工具目录发现并选择；普通 subagent 和 Global 固定基础能力不因此关闭。
- **AND** 此主会话默认值不套用到 Global／PA 一级执行者的 DSH 工作工具。

#### Scenario: 显式选择与撤回
- **WHEN** 用户选中或取消主会话 fork 并保存
- **THEN** 采用现有工具配置及生效规则，模型可调用能力和预览与有效设置一致；开启只增加原生工具，不增加专门身份提示、清理流程或新开关。
- **AND** Goal 三工具仍各自选择、默认关闭，不因启用 fork 而启用 Goal 或注入 Goal 专属指导。

#### Scenario: 保留已有选择
- **WHEN** 已保存工具名单的 Agent 升级或恢复
- **THEN** 名单保持，显式启用的 fork 仍可用，不按新默认值覆盖已有选择；原生返回和继承语义保持。


### Requirement: exit_plan_mode 默认关闭并保留显式选择

#### Scenario: 新建、未配置与手动选择
- **WHEN** 新建 Global、PA 或 SingleThread 主 Agent，或配置没有显式工具名单
- **THEN** `exit_plan_mode` 默认不启用，仍在现有工具目录可手动选择；默认值、能力预览、实际下发和执行限制一致。
- **AND** 手动开启或关闭沿用现有工具规则，不增加 Plan 模式入口、额外提示词或委派职责；内部执行者原有用户交互工具限制不变。

#### Scenario: 已有显式选择不改写
- **WHEN** 加载、更新或恢复已有显式工具名单
- **THEN** 保留其 `exit_plan_mode` 选择；新默认值不覆盖已保存的开启或关闭，不迁移历史配置。

### Requirement: 用户确认的角色约定独立于正式记忆

#### Scenario: 用主 Agent 的完整角色背景选择记忆
- **WHEN** Dreaming 开始一批长期记忆整合
- **THEN** 使用主 Agent 当前组装出的产品身份、Global／PA 系统角色定义，以及已确认 ROLE，理解该 Agent 的长期工作、服务对象、协作方式和职责；据此选择未来可能需要的信息、确定重点并组织记忆。
- **AND** 系统角色定义复用主 Agent 的现有提示段落，不另写一套副本；ROLE 未设置时仍提供系统角色背景。
- **AND** 这些背景在每批开始时固定，计入输入预算，并可随原始整合输入恢复；它们描述记忆所属的主 Agent，不使 Dreaming 接管聊天、派工或其他业务行动。经历中的事实、条件和结论仍须以原始证据为据，不将角色定义复制为记忆。


#### Scenario: 尚无约定
- **WHEN** 使用文档记忆的 PA 或独立 Agent 尚无用户确认的约定
- **THEN** 主 Agent 在与确认人的私聊中邀请建立一项有用的长期约定。PA 从主人的背景、目标或困扰了解长期帮助方式；独立 Agent 与绑定管理者讨论职责、结果和分工。每次只澄清一个关键问题，已有足够信息就拟稿。用户有当前任务或选择稍后时先处理当前意图，不反复追问，也不向普通联系人请求定义职责。
- **AND** 临时任务和未获同意的建议不写入角色约定。
- **AND** 主 Agent 可用时加载内置 `nano-role-agreement`。遇到宽泛目标，围绕一个真实情境逐步澄清长期工作选择。已有足够明确的约定时可直接拟稿。

#### Scenario: 首次确认或修改约定
- **WHEN** 首次对齐，或用户要求调整、主 Agent 识别到调整需要并向 PA 主人或独立 Agent 的绑定管理者提出修改建议，确认人在实际提议所在交流中明确同意拟写入的文本，且普通文件工具保存成功
- **THEN** 主 Agent 保存到自身私有目录 `~/.nanoassistant/agents/<agentId>/ROLE.md`，后续主 Agent 请求及新开始的 Dreaming 整合消费同一份已保存约定（即使与其他 Agent 共享同一 workspace 也互不干扰）。
- **AND** 主 Agent 的当前角色提示用 `<role_content>` 展示 Markdown 原文。主动询问的提示只在尚未设置时注入。
- **AND** Dreaming 只将其作为组织记忆的角色背景，权限与事实来源保持各自依据。角色约定可由管理者直接维护，也可由主 Agent 在对话确认后更新。

#### Scenario: 未确认或未保存
- **WHEN** 适用的用户尚未确认该提议，或确认后文件工具不可用、拒绝或保存失败
- **THEN** 主 Agent 与 Dreaming 继续使用原约定或占位状态。确认后保存失败时，主 Agent 如实告知用户未保存。

#### Scenario: 已有角色文件超限或读取失败
- **WHEN** 主 Agent 组装请求时发现自身私有目录的角色文件超过 2,000 个 UTF-16 码元或读取失败
- **THEN** 主 Agent 在继续当前工作前先检查 `~/.nanoassistant/agents/<agentId>/ROLE.md`，当轮通过可用的私聊向有权维护的用户报告检查结果及恢复办法。无法完成检查时也说明原因。没有私下送达路径时，在之后能私下联系维护者时报告。
- **AND** 能完整读取超限文件时，主 Agent 主动拟出保留原意且符合长度上限的 Markdown，与维护者在私聊核对。维护者明确确认拟写文本后，主 Agent 保存并回读确认可用，再报告修复成功。 读取工具无法取得完整原文时，先私下向维护者补齐缺失原文。
- **AND** 异常正文不进入常驻角色背景。仅确认未设置时主动询问长期角色，已保存文件的变更仍须用户确认。

#### Scenario: 管理者直接保存角色约定
- **WHEN** 管理者通过配置页成功保存新的角色约定或清空约定
- **THEN** 后续主 Agent 请求和新开始的 Dreaming 整合使用该 Agent 私有目录同一份最新角色文件，清空后采用未设置状态。
- **AND** 当前整合批次继续使用其已有快照，权限与事实来源各自维持原有依据。

### Requirement: 全局模式主动筹划 Feature 与任务图依赖联动

`proactive_planning`（主动筹划）面向所有全局工作模式（`work_mode === "global"`，含个人助手 PA 与普通全局数字员工）的运行特性提供并默认开启；单会话模式（`work_mode === "single_thread"`）Agent 不暴露、不默认启用也不受该特性依赖约束，且缺省默认不在未提交配置的持久快照中改写存量配置指纹。

#### Scenario: 工作模式隔离、依赖联动与存量指纹兼容
- **WHEN** 用户创建全局模式 Agent（PA 或普通全局数字员工）、升级已有全局模式 Agent、在配置中切换其 `proactive_planning` 特性并保存，或创建与编辑单会话模式 Agent
- **THEN** 满足 `task_graph` 能力前提的全局模式 Agent 在有效特性层默认启用 `proactive_planning` 并联动要求 `task_graph` 特性与工具；未显式写入 `proactive_planning` 键的存量配置保持原持久配置指纹不变，若存量配置已显式关闭 `task_graph` 或工具白名单不含 `task_graph` 则有效 `proactive_planning` 自动降级视为关闭而不阻断启动或无关编辑；单会话模式 Agent 的候选能力、新建提交与编辑保存均不包含 `proactive_planning`，关闭 `task_graph` 或 `cron_scheduling` 不受其阻断
- **AND** 关闭任一全局模式 Agent 的 `proactive_planning` 后立即清理待执行队列并取消纯主动唤醒轮次（`proactive_review` 与 `proactive_nightly`），停止后续自动静默记账与提议立卡，保留已有目标图、正式记忆、长期角色约定、明确交办任务的推进以及显式设置的 Cron/Heartbeat 安排；重新开启后按最新状态恢复

### Requirement: apply_patch 作为默认文件修改能力提供且保持工作区与白名单边界

宿主默认启用原生 `apply_patch` 文件补丁能力，与 `write`、`edit` 一同组成标准文件修改工具集，同时不开放模型侧切换会话目录的 `working_directory` 工具、原生 `AgentTeam` 共享任务板工具及单次实验性 `subagent_oar`。

#### Scenario: 新建与未固定白名单的助手及一级原生执行者默认可用
- **WHEN** IM 查询节点可选工具，或新建 Agent、运行未显式配置 `tool_allowlist` 的 Agent 及 Global/PA 一级原生工作 subagent
- **THEN** `apply_patch` 出现在可选工具目录中且 `default_on` 为 `true`，上述执行会话默认可调用 `apply_patch` 在单次补丁中完成多文件新增、更新、删除或移动
- **AND** 任意会话均不暴露 `working_directory`、原生团队任务板工具与 `subagent_oar`，会话工作区身份保持创建时绑定的目录且不吸入工作区外指令文件

#### Scenario: 既有显式工具白名单不被静默扩宽
- **GIVEN** 存量 Agent 已持久化非空或空的显式 `tool_allowlist` 且未包含 `apply_patch`
- **WHEN** 节点升级运行时后创建或恢复该 Agent 的主会话
- **THEN** 主会话仍严格按已保存的 `tool_allowlist` 提供静态业务工具，用户可在设置页按需勾选或取消 `apply_patch`

### Requirement: 网页搜索在缺少独立搜索源时脱敏复用官方 DeepSeek 凭据

#### Scenario: 显式搜索源优先级保持不变
- **GIVEN** 节点已配置 `DSH_WEB_SEARCH_PROVIDER`、`SEARXNG_URL` 或 `BRAVE_API_KEY`
- **WHEN** Agent 调用 `web_search`
- **THEN** 按显式指定提供方、`searxng`、`brave` 的既有优先级执行搜索

#### Scenario: 未配独立搜索源时安全复用官方 DeepSeek 凭据且不外发对话原文
- **GIVEN** 节点未设置 `DSH_WEB_SEARCH_PROVIDER`、`SEARXNG_URL` 与 `BRAVE_API_KEY`，但存在可用的官方 DeepSeek 凭据（含原生 DeepSeek 凭据或指向官方 DeepSeek API 域名的节点模型服务密钥）
- **WHEN** Agent 调用 `web_search`
- **THEN** 通过原生 DeepSeek 搜索返回带来源链接的结果摘要，发往搜索端点的请求仅携带查询参数而不附带用户原始对话消息文本
- **AND** 指向非官方第三方代理的模型密钥不被转发至官方 DeepSeek 搜索端点

#### Scenario: 无专用搜索与官方凭据时回退公共搜索
- **GIVEN** 节点未配置上述独立搜索源，也无可用的官方 DeepSeek 凭据
- **WHEN** Agent 调用 `web_search`
- **THEN** 回退使用 `duckduckgo`，遇到网络失败或人机验证拦截时返回明确可读的原因说明

### Requirement: 长对话与模型切换具备工具输出修剪、超限图片卸载及小窗预压缩保护

#### Scenario: 超大工具输出与超限历史图片自动收敛后继续对话
- **GIVEN** 会话中累计了超过单条阈值的历史工具输出，或历史图片数量触发当前模型的图片预算上限
- **WHEN** 用户继续发起新请求，并在后续要求核对早先轮次的完整输出
- **THEN** 运行时在不额外消耗摘要模型调用的情况下裁剪过长旧工具输出，或在超限时将最早历史图片替换为带附件标识的只读占位后重试完成回复
- **AND** 已被换窗归档的早期完整记录仍可通过当前会话的 `history` 工具分页回查

#### Scenario: 切换至较小上下文窗口模型时平稳过渡
- **GIVEN** 既有会话已积累多轮历史，用户将模型切换为上下文窗口更小的目标模型
- **WHEN** 用户在该会话发送下一条消息
- **THEN** 运行时在请求发出前按目标模型窗口完成必要的上下文换窗或预压缩，不因沿用旧模型窗口估算而直接超限失败，既有备用模型链与粘性规则保持不变

### Requirement: 节点按引擎和任务保留原生启动环境

#### Scenario: 内置引擎执行工具
- **WHEN** 内置引擎运行 Bash 等工具
- **THEN** 节点沿用 DSH 原生环境过滤，不另加通用过滤。仅在锁定上游会拆散 Git 临时配置时，隔离受影响的整组索引项，保留 Git 文件配置。上游可安全处理完整配置组后撤除此例外。

#### Scenario: 从节点启动外部引擎
- **WHEN** 节点探测、启动主引擎、委派或运行整理等任务，目标为 Codex、Claude Code、Antigravity 或自定义 ACP
- **THEN** 用户原有环境由节点全局设置覆盖，再由目标引擎的显式设置覆盖。可执行文件查找与实际进程使用一致的有效搜索路径。用户已有的登录、代理、Git、SSH、浏览器、临时目录和同名 NANO_、DSH_ 变量保留。引擎自行处理收到的环境。
- **AND** 仅增加目标任务需要的集成信息。节点或内置运行时覆盖的值在外部启动前恢复，新增的内部变量、恢复数据和其他引擎专用配置不传入。节点自动生成的内部目录不充当用户设置，私密搜索路径不得通过探测结果或明文缓存披露。不把整份用户环境作为恢复数据复制给工具、子进程或日志。

#### Scenario: 外部引擎生成自动签名
- **WHEN** 节点请求外部引擎生成签名
- **THEN** 仍使用原生登录，独立临时工作区、无主会话复用、无工具执行与权限授予。仅为隔离签名会话、配置、记忆和登录所需的环境项可以临时覆盖，其他配置按正常优先级继承，结束后回收临时资源。

### Requirement: 节点多选开放后台执行引擎，并支持零 Token 动态发现与缓存自愈刷新

执行节点通过 `gateway.worker_runtimes` 多选配置决定向本节点 Global / PA Agent 开放的后台执行引擎集合（兼容存量单选 `gateway.worker_runtime`），在 POSIX 平台统一使用包含标准系统目录与常见用户级 CLI 目录（如 `~/.local/bin`）的服务搜索路径执行发现与实际 Worker 调度；通过各外部 CLI 原生协议执行零 Token 消耗的动态模型发现并由常驻节点唯一持久化至 `<ownerRoot>/worker-models-cache.json`；常规能力读取（`node.capabilities.resolve` / `agent.capabilities.resolve`）与本机桥接只读快照（`local.workers.snapshot`）零阻塞秒回缓存快照，启动后在后台异步对已缓存或未探测的可用外部 CLI 执行一次单飞自愈刷新并在目录相对启动快照变化时广播 `node.capabilities.changed`，显式刷新通过独立节点 RPC `node.workers.refresh`（直返最新目录并由 IM 即时失效节点能力缓存）与本机桥接 `local.workers.refresh`（广播 `node.capabilities.changed` 失效能力缓存）单飞执行。

#### Scenario: 多选开放与存量单选配置平滑兼容
- **GIVEN** 执行节点配置了多个合法执行引擎，或升级自仅含历史单选 `gateway.worker_runtime` 的节点配置
- **WHEN** 节点启动加载配置、校验保存或向 IM 上报节点能力
- **THEN** 节点拒绝保存零开放引擎或含非法引擎名的配置；存量单选节点自动读取为仅开放原单一引擎，不静默扩大开放集合
- **AND** POSIX 平台下服务启动环境、探测路径与实际外部 CLI Worker 启动路径共用同一服务搜索路径（含常见用户级 CLI 目录且保留用户显式 `gateway.environment.PATH` 最高优先级）
- **AND** `node.capabilities.resolve`、`agent.capabilities.resolve` 与本机桥接 `local.workers.snapshot` 均零阻塞返回全部受支持引擎的开放状态、本机可执行探测状态、模型探测状态、默认模型与可用模型快照

#### Scenario: 零 Token 动态发现、本地快照缓存、启动后台自愈与独立单飞刷新
- **GIVEN** 节点已配置内置引擎且本机安装了一个或多个外部 CLI 引擎
- **WHEN** 节点启动后在后台执行首次自愈刷新、用户经 Desktop 或 Agent 配置页触发独立刷新通道，或真实外部 Worker 会话在任一分区握手观察到新模型
- **THEN** 内置 DSH 直接投影节点已注册模型及各模型支持的推理强度档位；Codex（`model/list` 含 `supportedReasoningEfforts`）、Claude Code（本地控制面 `initialize` 含 `supportedEffortLevels`）与 Antigravity（独立临时目录 `session/new` 读取 `configOptions` 中 `model` 与 `thought_level`）均在不发送真实对话请求、零 Token 消耗前提下获取最新可用模型与支持的推理强度并由节点唯一原子写入本地快照缓存，单飞防重入、单引擎超时隔离且扇出全部活跃运行时分区
- **AND** 冷启动或常规读取立即秒回上次成功缓存结果避免空白，同时启动后对全部本机可用外部 CLI 异步执行一次非阻塞后台刷新，若刷新后的目录相对启动快照发生变化则主动广播 `node.capabilities.changed` 失效 IM 能力缓存；新模型只要被本机 CLI 报出即直接透传可用，不依赖客户端发版硬编码
- **AND** 某外部引擎因未登录或超时未能返回完整模型列表时标记明确状态并保留已有可用缓存不清空，不阻塞不填模型的常规派发

### Requirement: Global / PA Agent 支持动态跟随或显式定制执行引擎与单引擎模型策略，SingleThread 不变

以下后台策略生效和可用性检查限于 Super。Native 仅保留结构有效的策略，切回时重新校验。Global / PA Agent 配置支持可选的 `worker_policy`：缺省（`null`）表示动态跟随所属节点当前已开放的全部引擎（只取兼容项，优先同款主引擎，否则按节点默认顺序，各引擎默认沿用其默认模型且开放全部可用模型，且在双端共享规范化下保持存量配置 fingerprint 兼容）；显式定制时可缩减为节点开放集合的非空子集、指定默认首选，并按单个引擎覆盖默认模型或收紧允许模型白名单；实时节点边界校验由节点权威执行，SingleThread 模式不受影响。

#### Scenario: 未定制的新建与存量 Global / PA Agent 动态跟随节点开放引擎
- **GIVEN** 某 Global / PA Agent 未单独定制执行引擎策略（`worker_policy` 为 `null`）
- **WHEN** 所属节点后续新勾选开放了额外的执行引擎
- **THEN** 该 Agent 自动获得新开放且兼容的执行引擎且首选已开放且兼容的同款主引擎，否则按节点默认顺序，IM 与 Node 双端共享同一规范化逻辑，存量 Agent 的配置 fingerprint 不因升级发生破坏性变化

#### Scenario: 显式定制 Agent 引擎子集、默认首选与单引擎模型策略并严格校验
- **GIVEN** 用户为某 Global / PA Agent 提交显式 `worker_policy`
- **WHEN** IM 执行静态语法/模式校验与在线门禁并由节点执行权威配置校验与持久化
- **THEN** 节点验证 `allowed_runtimes` 非空且为节点当前已开放引擎的子集、`default_runtime` 属于 `allowed_runtimes`；当某引擎配置非空 `allowed_models` 白名单时，若 `default_model` 已设置则必须属于 `allowed_models`，若 `default_model` 留空则仅在该引擎已知默认模型明确属于 `allowed_models` 时放行，否则拒绝并要求显式指定属于白名单的默认模型；内置 DSH 指定的模型必须属于节点已注册模型；当配置了单引擎默认 `reasoning_effort` 且目标模型已声明支持的强度集合时须属于该集合
- **AND** 节点随后新开放引擎不会自动扩大已显式定制 Agent 的允许集合；SingleThread 模式提交非空 `worker_policy` 被拒绝，原有聊天与子代理行为保持不变

#### Scenario: 主引擎选择与后台开放范围独立
- **WHEN** 新建或切换到 Super，或首次定制模型、白名单或推理强度
- **THEN** 主引擎不自动加入后台开放范围，须至少有一个兼容开放项。首次定制模型沿用当前有效首选，失效的显式首选须修订，不静默替换。

### Requirement: 在线节点支持免重启热更新开放执行引擎集合与工具审批模型

执行节点常规能力读取（`node.capabilities.resolve` / `agent.capabilities.resolve`）除返回引擎探测快照外，一并返回当前节点工具审批模型（`tool_approval_model`，未配置时为 `null`，表示跟随各助手自身模型）；在线节点支持经远端控制面或 Desktop 本机桥接对 `worker_runtimes` 与 `tool_approval_model` 执行权威校验、串行原子落盘与免重启热生效，将最新开放引擎目录、活跃会话委派配置与审批模型路由实时生效至全部活跃分区及待启分区投影，并通知 IM 刷新能力缓存，不中断运行中的 Agent 与既有 Worker。

#### Scenario: 在线节点免重启热更新开放引擎集合与工具审批模型
- **GIVEN** 执行节点在线、未处于版本升级切换或恢复拦截态，且存在活跃或待启运行时分区及已绑定 Agent
- **WHEN** 节点拥有者经远端控制面或 Desktop 本机桥接更新 `worker_runtimes`（至少保留 1 个合法引擎）或更新/清除 `tool_approval_model`（非空时须属于节点当前已注册模型）
- **THEN** 节点在共享串行写队列内完成校验与原子落盘，无需重启守护进程即可将最新引擎目录、分区内存 Agent 配置投影与审批模型路由实时生效（若新开放了未探测的外部 CLI，则立即返回当前快照并异步触发单飞探测刷新后再次广播），同时通知 IM 失效能力缓存
- **AND** 即使并发触发模型服务保存/删除，串行写队列与权威字段保留机制确保 `tool_approval_model` 不被旧草稿静默覆盖；若提交零引擎、非法引擎名或未注册审批模型，节点拒绝写入并返回明确错误码，不破坏既有配置

### Requirement: 节点支持在线与本地管理自定义 ACP v1 执行引擎、密文隔离与零 Token 探测

> 既有条款衔接说明：本 Requirement 扩展同文档既有三条执行引擎条款——`节点多选开放后台执行引擎，并支持零 Token 动态发现与缓存自愈刷新`、`Global / PA Agent 支持动态跟随或显式定制执行引擎与单引擎模型策略，SingleThread 不变` 与 `在线节点支持免重启热更新开放执行引擎集合与工具审批模型`——节点开放集合 `gateway.worker_runtimes` 与 Agent `worker_policy` 允许在既有 4 个内置引擎（`dsh`、`codex`、`claude`、`antigravity`）之外纳入节点已定义的本地自定义 ACP v1 引擎（`acp:<slug>`），既有内置引擎行为与向后兼容规则保持不变。

节点可在既有内置执行引擎之外，通过 `acp:<slug>` 命名空间配置本地自定义 ACP v1 外部执行引擎（包含显示名称、启动命令、字面参数、可选启动模式与自定义环境变量）。节点作为唯一写入方将非敏感定义落入节点本地配置，将通过控制面写入的环境变量明文单独保存在受 Layer 1 文件/附件路径守卫保护的节点本机受限密文文件（不经 IM/前端明文回传，同时兼容运维手写节点配置中的环境变量），更新后免重启热生效并扇出全部活跃运行分区，同时触发无 `shell: true` 的零 Token ACP v1 探测（按配置指纹维护缓存与分类故障状态），并对自定义环境变量值执行 Worker/主 Agent 级全出口精确脱敏；编辑、关闭或删除自定义 ACP 引擎不强杀正在运行的既有 Worker；若节点上仍有任意 Agent 将该 `acp:<slug>` 引擎作为 `main_runtime`，节点拒绝删除该引擎并返回受影响助手列表。

#### Scenario: 在线新增或编辑本地自定义 ACP 引擎、密文隔离并免重启生效
- **GIVEN** 目标节点在线（或经本机管理面离线操作）且调用方具备节点拥有者权限
- **WHEN** 通过节点在线控制面或本机管理面新增/编辑一个 `acp:<slug>` 自定义执行引擎（含显示名称、命令、字面参数、可选启动模式与三态环境变量更新补丁）
- **THEN** 对非草稿保存（新建启用、改动 `command`/`args`/`mode`/环境变量或新启用已禁用引擎），节点先在内存合并密文执行零 Token 实时 ACP v1 握手探测：探测失败直接返回 `422 acp_worker_probe_failed` 与脱敏详情，**绝不覆写既有节点配置/密文或新增不可用条目**；探测通过后原子保存非敏感定义与专属环境变量密文、直接复用本次已验探测结果写入最新配置指纹缓存（在线同 `runtime_id` 写/删串行，落盘前复检未进入升级且落盘后指纹变更时安全回退重探）、免重启更新活跃分区的运行目录
- **AND** 编辑已有自定义 ACP 引擎时，若仅修改 `display_name`（或仅禁用且未改动 `command`/`args`/`mode` 与环境变量），节点跳过实时连接探测直接原子更新并刷新目录快照，不因外部进程临时离线而阻塞保存
- **AND** 返回的能力目录项仅暴露 `env_keys` 键名而不返回明文值；未修改的既有环境变量密文保持不变，置空键被清除
- **AND** 零 Token ACP v1 探测在 `ready`、`no_models` 与配置模式非法（`handshake_failed`）三分支均提取并持久化引擎上报的 `available_modes`（含 `id`、`name`、`description`，上限 32 条、描述 ≤240 字符，`name === id` 省略 `name`，脱敏敏感值）与 `default_mode`，并在实时派工回写模型缓存（`observe()`）配置指纹未变时保留既有模式目录不抹除
- **AND** 节点提供无副作用只读连接探测（`node.acp_workers.probe` / `local.acp_workers.probe`），不写盘即可返回模型摘要、`available_modes`、`default_mode` 与分类故障；编辑态携带 `runtime_id` 时在节点内存合并既有密文环境变量（未知/已删除 `runtime_id` 平滑按无既有密文探测、不报 404），私有 `PATH` 沿用命令名掩码并对全部合并密文与私有 `PATH` 段精确脱敏
- **AND** 保存接口支持 `skip_probe: true` 草稿暂存：节点在契约与写路径强制拒绝 `skip_probe: true && enable === true`（`422 invalid_acp_worker`）、缺省强制 `enable = false`，跳过 30 秒探活并写入带脱敏错误详情的非就绪缓存态（`available = false`、`ready_for_main = false`），绝不冒充可用
- **AND** 若命令可正常完成 ACP v1 握手且上报模型列表，引擎标记为可用且探测就绪（`ready_for_main = true`）；若握手成功但未上报模型列表，引擎仍标记为可用且 `ready_for_main = true`，并说明默认跟随引擎自身模型；对于 `skip_probe: true` 草稿暂存以及后续刷新或运行时探测中出现的找不到命令、握手失败、超时或未登录，则标记不可用（`ready_for_main = false`）并在常规快照中保留分类原因与终端登录引导

#### Scenario: 修改自定义 ACP 启动配置后全链路温和热更新且未就绪分区上线自动补发
- **GIVEN** 目标节点存在已激活的自定义 `acp:<slug>` 主 Agent 会话（空闲热会话或正在运行中）或后台 Worker，或某个运行分区在修改保存时暂不可用
- **WHEN** 节点拥有者修改该自定义 ACP 引擎的 `command`、`args`、`mode` 或环境变量并保存
- **THEN** 目录扇出按单调递增代际推送最新配置（发送失败时记录告警并触发有界重试），暂不可用的分区在 `initialize` 就绪时检测到代际落后即自动补发最新 `runtime.workers.catalog.updated`
- **AND** 主引擎（`CliMainRuntime`）与后台 Worker（`LocalCliWorkers` / DSH `LocalWorkers`）按最新启动配置指纹对比：空闲热进程立即释放以便下回合按新配置重建；运行中的主轮次与后台 Worker 绝不被强杀，标记为脏状态并在本轮自然结束后释放，下一回合免重启即按新配置生效；删除引擎时不中断既有活跃会话或 Worker

#### Scenario: 删除或编辑自定义 ACP 引擎不中断在途任务且防止零引擎状态与主引擎引用破坏
- **GIVEN** 某 `acp:<slug>` 引擎已启用且存在正在运行的后台 Worker，或正被节点上某个 Agent 用作 `main_runtime`
- **WHEN** 节点拥有者修改或删除该自定义 ACP 引擎
- **THEN** 若存在任意 Agent 将该引擎配置为 `main_runtime`，或删除会导致节点开放引擎集合为空，节点明确拒绝删除并返回受影响助手或需先启用其他引擎的提示；合法删除后清除其配置与专属密文并从节点开放集合移除
- **AND** 正在运行中的既有 Worker 不被强行中止，继续按原会话完成汇报、接收补充或停止

#### Scenario: 自定义环境变量隔离注入、受 Layer 1 路径守卫保护且全出口精确脱敏
- **GIVEN** 某 `acp:<slug>` 引擎配置了包含敏感值的自定义环境变量
- **WHEN** 同节点任意 Agent 尝试读取或发送该密文文件，或节点探测/分区启动该引擎执行任务时子进程在工具输出、汇报、审批摘要、错误信息或工作历史中回显了该环境变量值
- **THEN** Layer 1 文件与附件路径守卫阻止读取或外发该密文文件；该环境变量仅注入对应目标子进程，不污染节点其他进程或其他执行引擎
- **AND** 该引擎专属精确脱敏器对探测错误摘要、Work 视图明细、持久化历史、汇报/终局唤醒、审批卡摘要与只读观测输出执行脱敏，不暴露明文且不误伤同分区无关 Agent 的常规文本

### Requirement: 每个主 Agent 可选用 DSH、内置外部 CLI 或本地自定义 ACP v1 引擎作为主运行引擎，并支持零 Token 认证/握手探测、零 DSH 能力检查与随时热切换

每个主 Agent（Global、PA 与 SingleThread）通过 `main_runtime` 声明主运行引擎（`'dsh' | 'codex' | 'claude' | 'antigravity' | 'acp:<slug>'`，缺省为 `'dsh'`）；同一节点允许 DSH、内置外部 CLI 与本地自定义 ACP v1 主 Agent 共存且互不干扰。节点对三家内置外部 CLI 执行零 Token 认证状态探测并在登出时立即清除旧模型缓存，对节点已配置的本地自定义 ACP v1 引擎按 ACP v1 握手探针结果映射主引擎就绪态（握手成功含 `no_models` 时 `ready_for_main = true`；命令缺失、未登录、握手失败/超时分别映射 `not_installed` / `not_logged_in` / `acp_handshake_failed`），确保能力目录准确反映安装与登录就绪态；当 `main_runtime` 为 `'dsh'` 时，双处配置指纹（共享契约与中心服务）均省略该字段以保持与存量节点的 100% 兼容，既有 DSH 能力与行为零退化；当 `main_runtime` 为外部 CLI 或本地自定义 ACP 引擎时，节点直接通过零 DSH 依赖路径返回模型/推理强度目录与配置预览，按引擎自动排除 DSH 专属特性（如 `plugin_management`），并在自定义 ACP 引擎不支持 `session/resume` 或 `session/load` 时自动经由会话上下文重水合保持连续对话，同时允许已创建的 Global、PA 与 SingleThread Agent 随时在 `CLI/ACP ↔ CLI/ACP` 与 `DSH ↔ CLI/ACP` 之间按会话隔离热切换主运行引擎。

#### Scenario: ACP 慢启动与检测超时有可恢复的结果
- **WHEN** 节点探测 ACP 引擎并等待初始化及创建会话
- **THEN** 默认提供 30 秒的 ACP 总探测预算；超时详情注明当前等待阶段并提示重新检测或检查启动/登录状态，不把超时直接描述为协议不支持
- **AND** 显式刷新与自定义 ACP 保存请求的 IM 等待预算容纳该探测；刷新可以替换已缓存的失败状态，未就绪仍不得冒充可用

#### Scenario: 零 API 节点按纯 Node 路径完成内置 CLI 与自定义 ACP 就绪探测并返回配置目录且不启动 DSH
- **GIVEN** 节点未配置任何 LLM API 服务商（`llm.providers` 为空），本机已安装并登录至少一个受支持的内置外部 CLI，或已在节点配置一个可通过 ACP v1 握手的本地自定义 ACP 引擎（或存在已登出的旧缓存 CLI）
- **WHEN** 节点启动、收到刷新请求，或 IM/客户端向该节点请求 `configuration.catalog`、`configuration.preview`、`configuration.selection` 或 `model.setup(action="status")`
- **THEN** 节点通过零 Token 认证探针（`codex login status`、`claude auth status`、`agy login --status`，严禁 `shell: true`）在信任模型缓存前核验内置 CLI 认证态（登出即清除旧模型缓存并标为 `ready_for_main = false` / `unready_reason = "not_logged_in"`），并对节点已配置的 `acp:<slug>` 引擎按 ACP v1 握手结果给出 `ready_for_main` 与分类 `unready_reason`（`not_installed` / `not_logged_in` / `acp_handshake_failed`）
- **AND** 节点在纯 Node 宿主内直接返回受支持的主运行引擎就绪目录、已发现模型/推理强度与零 DSH 静态内置 API 服务商目录，不拉起任何 DSH 子进程；未配置 LLM API 时 `'dsh'` 标为 `unready_reason = "no_llm_api"`，不阻塞已就绪外部 CLI 或自定义 ACP 引擎的创建与编辑

#### Scenario: 为 Global、PA 与 SingleThread 选择外部 CLI 或自定义 ACP 主运行引擎并按统一口径校验模型与推理强度
- **GIVEN** 节点本机存在至少一个 `ready_for_main = true` 的外部 CLI 或自定义 `acp:<slug>` 主运行引擎
- **WHEN** 管理者为 Global、PA 或 SingleThread 创建或更新 Agent，指定 `main_runtime` 为该引擎，并留空 `default_model`（跟随引擎默认）或指定具体模型与推理强度
- **THEN** 当目标引擎 `model_probe_status` 为 `ready` 或 `cached` 时，非空 `default_model` 必须命中已探测模型目录且 `reasoning_effort` 须属于该模型声明支持的强度列表；当 `model_probe_status` 为 `unavailable` 或 `unprobed`（含自定义 ACP 握手成功但 `no_models`）时，允许留空或显式透传模型 ID 交由目标引擎校验执行
- **AND** `capabilities` 校验自动按 `main_runtime !== "dsh"` 排除 `dshOnly` 特性（`plugin_management`）并认可外部 CLI / 自定义 ACP 原生 `read`/`skill` 对 `heartbeat` 与 `intelligent_ui` 的满足关系，不依赖节点是否配置 LLM API，也不改变同节点上其他 DSH Agent 的任何配置或行为

#### Scenario: 外部 CLI 与自定义 ACP 主 Agent 清晰禁用 DSH 专属能力且 DSH 主 Agent 双指纹与高级能力零退化
- **GIVEN** 节点上同时运行一个 `main_runtime = "dsh"` 主 Agent 与一个外部 CLI 或自定义 `acp:<slug>` 主 Agent
- **WHEN** 显式提交针对外部 CLI / 自定义 ACP 的 DSH 专属配置项，或系统生成配置目录与指纹回执
- **THEN** 若创建或更新外部 CLI / 自定义 ACP 主 Agent 时显式指定非空 `model_fallbacks`、非空 `approval_mode` 或 `features.plugin_management = true`，服务端与节点明确返回 `422 unsupported_for_main_runtime` 拒绝，绝不静默忽略；外部 CLI / 自定义 ACP 不启用工作区 DSH/Cordis 插件、DSH Workflow/PTC 与消息点历史分叉
- **AND** `main_runtime = "dsh"` 主 Agent 在共享契约（`agentConfigurationFingerprint`）与中心服务（`candidateFingerprint`）两处均省略 `main_runtime` 键，历史配置回执指纹 100% 兼容，所有 DSH 原生高级能力保持零退化

#### Scenario: 已创建 Agent（含 SingleThread 多会话）在 CLI/ACP ↔ CLI/ACP 与 DSH ↔ CLI/ACP 之间随时热切换并保护活跃 DSH 专属任务
- **GIVEN** 一个已创建的 Global、PA 或参与多个私聊/群聊的 SingleThread Agent 已有历史聊天、未读收件箱、`ROLE.md`、`MEMORY.md`、TaskGraph、Cron 安排、受管凭据、已挂载动态 MCP 与历史工作记录
- **WHEN** 管理者在配置中将该 Agent 的 `main_runtime` 在 `CLI/ACP ↔ CLI/ACP` 或 `DSH ↔ CLI/ACP` 之间切换并应用配置
- **THEN** 若当前从 `dsh` 切出且该 Agent 仍有运行中的 DSH 专属后台子 Agent 或 Workflow，节点明确拒绝本次切换并提示待结束的活跃任务，原配置与运行态不变
- **AND** 满足切换条件时，SingleThread 等待该 Agent 全部活跃会话空闲。Global 和 PA 按主引擎恢复约定先验证候选，再有界收束可中断主轮，混有后台工作时拒绝。随后刷齐历史 Work 同步（跨分区切换标记旧 `global_main` 为 `retired` 以便历史 DSH 会话仍可查看原生轨迹），并为每个 Agent 的每个原会话独立保留有界历史交接依据（SingleThread 各私聊和群聊严格隔离），随后批量轮换目标分区会话绑定并自动将既有 DSH 专属配置字段规范化为目标引擎合法值
- **AND** 切换前后原有 Agent 身份、IM 群聊/频道关系、未读消息、职责、正式记忆、任务图、外部事件源、共享宿主定时提醒、已授权外部凭据、已挂载动态 MCP 与历史工作记录全部延续保留；磁盘工作区内的 DSH 插件文件在 `DSH → CLI/ACP` 时完整保留不删，日后切回 `CLI/ACP → DSH` 时 `plugin_management` 与既有工作区插件恢复生效（`model_fallbacks` 回到干净默认值，`runtime_mode` 自动重置为 `null` 以跟随目标引擎电脑默认模式），崩溃重启按已持久化 `config.yaml` 幂等收敛

### Requirement: 外部 CLI 与自定义 ACP 主 Agent 通过隔离沙箱版 Dreaming 自动整理正式记忆

开启 Dreaming 能力的外部 CLI（`codex`、`claude`、`antigravity`）与本地自定义 ACP（`acp:<slug>`）主 Agent 与内置 DSH 主 Agent 遵循**同一套**调度、攒批、退避、`proactive_nightly` 前置门控、PA 来源刷新、完整交互与任务拍板覆盖、`ROLE.md` 角色背景消费、主动性观察池后台自进化、结构化状态查询与失败记录可见性契约。后台整理仍在与主会话隔离的临时沙箱目录内无状态执行两阶段提取与整合，经宿主确定性校验与乐观并发版本核验通过后原子回写正式记忆目录并刷新 `_index.md`，不依赖 DSH 运行时也不污染主会话上下文。

#### Scenario: 外部 CLI 与自定义 ACP 主 Agent 遵循与 DSH 相同的时区锚点、补跑、安静门禁、攒批、退避与主动筹划门控
- **GIVEN** 一个启用 Dreaming 的外部 CLI 或自定义 `acp:<slug>` 主 Agent（普通 Global、PA 或 SingleThread）
- **WHEN** 节点在白天工作时段运行、发生重启、夜间休眠错过凌晨窗口后于次日恢复、积累少量低信息量普通对话，或夜间整理首次遇到认证失效/限流/握手超时/来源刷新失败
- **THEN** 自动 Dreaming 严格锚定用户有效时区凌晨 `03:00`（`[D 03:00, D+1 03:00)`）、连续安静满 `30` 分钟（冷启动/重启后从账本恢复最近真实业务活动时间）且本 Agent 前台无在途请求或活跃 Worker，周期完成与失败退避状态持久化落盘（白天与同自然日重启均不误重跑）；
- **AND** 节点夜间离线/休眠错过窗口后在恢复空闲时自动补跑一次，完成后下次自动窗口仍严格锁回次日凌晨 `03:00` 不漂移；
- **AND** 已建档非空记忆且当夜实质新增低于 `2,000` 估算 tokens、距上次巩固未满 `3` 天且无宿主认证人类任务面板拍板反馈时静默延后（不调模型、不推进源游标、不产生失败记录、放行当夜主动筹划）；达到门槛、满 `3` 天或出现人类拍板反馈时正常触发巩固；
- **AND** 发生真实失败（含启动前来源刷新失败、引擎未登录/限流、自定义 ACP 未配置、握手超时、校验失败或写回失败）时不推进游标、不标记当夜完成、按有界指数退避（`5m -> 30m -> 2h`，单夜受限不刷屏）重试并持久化失败记录（Global/PA 呈现于既有 Work Dreaming 记录，`single_thread` 及全部主引擎均可通过 `memory_maintenance(action="status")` 查询积压与阻断态）；同夜 `proactive_nightly` 等待当夜 Dreaming 完成或退出可重试阻塞后才执行，且主动唤醒按持久摘要去重附带更新后的 `<updated-formal-memory>` 与 `<proactive-policy>`。

#### Scenario: 沙箱结果经确定性校验、有界自动纠错与乐观并发检查后原子回写，失败安全中止不污染正式仓
- **GIVEN** 外部 CLI 或自定义 `acp:<slug>` 引擎在隔离临时沙箱目录内消费角色背景（含 `ROLE.md` `<role_content>`）与有界增量材料完成提取与整合写入
- **WHEN** 宿主对沙箱产物执行确定性格式/长度/禁链校验（`MemoryDocuments.consolidationIssues()`）及正式仓 Git HEAD 乐观并发检查
- **THEN** 校验通过且正式仓 HEAD 未发生并发变动时，宿主原子回写正式 `memory/` 变更、确定性重新生成 `_index.md`、同步回写私有观察池、推进整理游标与已整合任务决定去重标识，向 Work 与 `knowledge.facts` 写入独立 Dreaming 整理回执并通知主会话感知更新；多批次整理中后续批次失败时保留已成功提交批次的进度，不误标当夜完成；
- **AND** 若发生乐观并发冲突（正式仓 HEAD 已被并发更新），宿主放弃本次写回且不覆盖既有正式仓、不推进游标，并记录失败回执；
- **AND** 对格式、长度或结构校验不通过的情况，宿主最多向沙箱引擎发起 `2` 轮带精确错误原因的纠错；仍不合规则放弃提交并清理临时沙箱目录，原正式 `memory/` 目录与游标毫发无损，同时记录可诊断失败原因。

#### Scenario: 外部 CLI 与自定义 ACP 主 Agent 后台安全维护主动性观察池并保证前台物理隔离
- **GIVEN** 一个启用 Dreaming 的外部 CLI 或自定义 `acp:<slug>` 全局主 Agent 或 PA，人类先后在不同事项或不同天对其 `proposed` 待拍板提议卡做出同类同向的反馈
- **WHEN** 后台 Dreaming 在对应周期运行，且随后前台主会话或工作子会话执行日常任务
- **THEN** 宿主机将该主体的私有主动性观察池持久化于节点账本私有存储（不在正式 `memory/` 目录常驻明文文件），仅在后台 Dreaming 整合期间临时物化到隔离沙箱的 `knowledge/proactivity-signals.md` 并以沙箱内路径内联注入整合上下文，经与 DSH 相同的长度、顶层列表项与禁链校验后写回私有存储（沙箱删空或清空观察池时同步置空私有存储，避免旧观察项复活）并销毁临时沙箱；单会话专家（`single_thread`）仍禁止创建或使用观察池；
- **AND** 当同类同向人类拍板反馈达到晋升阈值时，Dreaming 将其提炼晋升至正式 `MEMORY.md` 的「主动性与介入偏好」并移除已晋升观察项；
- **AND** 前台主会话与工作子会话运行期间，正式记忆目录与工作区磁盘上物理不存在 `proactivity-signals.md` 文件，前台工具与命令行均无法读取或检索到该观察池，`_index.md` 与 `MEMORY.md` 亦严禁包含指向该观察池的链接。

#### Scenario: 外部 CLI 与自定义 ACP 版 PA 自动刷新来源资格并纳入纯交互卡片、附件与宿主权威任务拍板经历
- **GIVEN** 一个运行于外部 CLI 或自定义 ACP 主引擎的 PA 或全局 Agent，发生过来源权限策略变更，且近期在获准会话中发出过纯交互卡片（无正文 `text`）或纯附件消息、收到过人类在任务面板对提议卡的拍板动态（含白天已消费的被动任务上下文与尚未消费的待读任务动态）
- **WHEN** 自动或手动 Dreaming 启动
- **THEN** Dreaming 先通过宿主无条件刷新并核对最新来源资格（不因内存缓存短路跳过刷新）及未消费可见任务动态，严格过滤已排除来源，不再因 `sources_pending` 静默跳过（若刷新本身失败或仍未就绪，则明确记为失败并在 Work Dreaming 记录呈现原因）；
- **AND** 获准范围内的纯交互卡片交付摘要、附件交付摘要、白天已消费并持久落盘的 `task-context` 动态及未消费任务面板人类拍板动态均进入提取与整合材料，操作者身份统一依据宿主权威信号（`taskReads` 与宿主系统事件），按统一原始 `messageId` 去重，绝不凭聊天正文冒充人类拍板或重复计数。

#### Scenario: 主运行引擎热切换后 Dreaming 状态与观察池平滑衔接
- **GIVEN** 一个已在内置 DSH 或外部 CLI/ACP 上完成过 Dreaming 并持有正式记忆库（含可选主动性观察池）的助手
- **WHEN** 用户将其主运行引擎热切换为另一类受支持 Harness（含普通引擎切换、架构与引擎联合切换，以及 `DSH ↔ 外部 CLI/ACP` 往返与 `外部 CLI/ACP ↔ 外部 CLI/ACP`），随后产生新对话并经历下一次 Dreaming
- **THEN** 宿主通过两阶段交接平滑迁移正式记忆库、主动性观察池存储载体（`DSH → CLI` 转入账本私有存储并清理磁盘明文；`CLI → DSH` 恢复至 DSH 守卫保护下的正式路径）、周期完成槽位与已整合任务决定去重标识（往返切换时合并保留既有 `protocol: 2` 流状态，不覆盖未退出进度）；
- **AND** 切换后继续在同一正式记忆库上整理切换后新增经历，不丢失已有记忆或历史 Git 提交，也不在同日误重跑或重复整理切换前的旧对话。

### Requirement: 外部主引擎能依据实际输入发起整理并判读宿主结果

#### Scenario: 主人同日再次要求整理
- **WHEN** 外部主引擎用有效的主人请求引用发起新的显式整理
- **THEN** 当日自动整理不阻挡新请求。整理能取得该主体实际读取的消息及来源，不能把外部陈述作为主人指令。拒绝、未完成与实际写入须能区分。

#### Scenario: 工具调用失败
- **WHEN** 外部主引擎使用 Nano 宿主工具并提交可判定无效的任务图参数
- **THEN** 模型可见对应字段约束和可修正的错误，确定未执行的参数错误与写入结果未知可区分。

### Requirement: 主引擎遵守每个 Global 和 PA 的架构
#### Scenario: 直接工作与委派
- **WHEN** 助手处理聊天和后续消息
- **THEN** Native 由主引擎直接负责和自主使用可用的原生子 Agent，无 Nano Worker 指令、工具或接管。Super 保留一级 Worker、后台跟进和话题移交。两者均遵守原有消息和权限边界。
#### Scenario: 切换保护
- **WHEN** 主人切换架构
- **THEN** 有进行中的工作或话题移交时拒绝且不打断，空闲时以新执行上下文承接近期背景和未读消息，历史仍可查。明确拒绝时保留原架构；结果未定时显示待确认，恢复原操作且只切换一次。

### Requirement: DSH 主执行向工作记录报告可确认的等待事实

#### Scenario: 本步调用模型遇到可恢复故障
- **WHEN** 主执行开始请求、自动重试、重新收到有效输出或结束
- **THEN** 工作记录可据实区分阶段、等待起点、已开始的重试次数、最近重试时间、最近错误类别和结果，不透露请求正文或原始报错。不改变原步骤的退避、取消、备用模型策略及已执行工具的副作用。

#### Scenario: 持续重试与补传
- **WHEN** 节点连续重试或离线后恢复同步
- **THEN** 每段只传最新累计摘要，恢复、终止或中断后只交付一份最终摘要。中间尝试不逐条进入新增持久日志、离线队列或补传历史，等待时长不触发写入。既有原生执行记录保持原契约。

#### Scenario: 目标已变化
- **WHEN** 从工作记录发起的停止到达节点时目标已结束或被替换
- **THEN** 节点拒绝对新一轮执行停止及其关联的任务操作，原有聊天控制命令保持原行为。

### Requirement: macOS 与 Windows 桌面控制组件随包准备、自动拉起与重启恢复
#### Scenario: 首次开启电脑操作与能力探测
- **WHEN** 主人首次为某 macOS 或 Windows 10/11 x64 节点上的助手开启「电脑操作」，或查看已启用该能力的未停用助手的能力目录
- **THEN** 节点自动解析并准备桌面控制组件（macOS 优先复用既有 `/Applications/CuaDriver.app`，否则使用校验后解压的随包 `helpers/CuaDriver.app` 并静默拉起服务；Windows 优先复用本机既有 `cua-driver.exe`（含官方 `install.ps1` 安装目录），否则使用校验后解压的随包 `helpers/cua-driver/cua-driver.exe` 并通过只读探针确认交互会话可用），上报结构化 `desktop_permissions`（含 `platform`、`state`、`app_name`、`install_source`，macOS 额外携带 `accessibility` 与 `screen_recording`）；组件准备失败绝不回滚助手配置保存，亦不向用户提示手工安装组件
#### Scenario: 节点重启自动恢复与单助手开关隔离
- **WHEN** macOS 或 Windows 节点冷启动/重启后存在至少一个未停用且开启「电脑操作」的助手，或桌面工具在执行前发现组件未就绪，或收到 `node.desktop_control.ensure` 恢复指令
- **THEN** 节点按单飞锁静默准备/拉起或修复组件；无启用助手（或全部已停用）时不自动启动；关闭单助手的「电脑操作」开关仅撤回该助手资格，不影响同机其他已允许助手；Linux 等不支持桌面控制的节点返回 `unsupported` 且不尝试拉起组件

### Requirement: 主引擎切换后按当前委托接续工作

#### Scenario: 新引擎收到下一条请求
- **WHEN** 同一 Agent 在 DSH 与外部 CLI/ACP 之间双向切换或在不同外部引擎间切换，包括同时切换执行架构、连续切换或切回
- **THEN** 在新上下文中保留本次新输入，交接按可用空间选择已获准的原始历史，不为选择或压缩历史调用模型。没有历史时正常处理新请求
- **AND** 短对话保留完整的相关问答及其顺序。历史过长时优先保留当前事项可定位的原委托、最新真人修正、实际回复、最近变更及执行结果，自动提醒、无关事项和重复工具活动不挤掉这些依据

#### Scenario: 历史包含对外操作与未确认结果
- **WHEN** 用户询问旧引擎的进展或要求继续
- **THEN** 区分已确认送出的内容、内部说明、失败及结果未知的操作。切换、重试和回查本身不触发旧工具、发送、审批、未读推进或任务恢复
- **AND** 历史标明来源、身份和作用范围，不能新增授权。新指令、当前权限和任务状态优先，观察、代言与转述保留各自身份

#### Scenario: 需要未带入的依据
- **WHEN** 用户追问较早的错误、原话或执行结果
- **THEN** 主 Agent 可按当前身份和会话范围查回仍留存且有权读取的原记录，能辨识省略、部分记录和不同时间的结果。切换不删除原始历史
- **AND** 对已撤销、越权、无法关联或缺失的来源不返回受限内容，不虚构结论，必要时仅澄清缺失信息。不同 SingleThread 聊天不能相互取材，Global 和 PA 仍受当前来源、任务及对外披露规则约束
- **AND** 外部引擎未使用宿主回查工具时，仍能在正常对话中按获准的历史引用或明确的失败线索找回原记录。只完成引擎握手不代表已取得历史。
- **AND** 交付前撤权的材料不再交付，已送达的原生历史不承诺抹除，后续取用和恢复须重新核权。


### Requirement: 全引擎统一两级权限模式与同引擎无损上下文切换

所有主运行引擎（内置 `dsh`、Codex、Claude Code、Antigravity 与自定义 `acp:<slug>`）共享统一的「节点级引擎默认权限模式（`gateway.runtime_default_modes`）+ 单 Agent 独立覆盖（`runtime_mode`）」两级模型：
1. 节点 `worker_runtimes` / `main_runtimes` 目录项统一上报顶层 `available_modes`（含统一风险分级 `risk_tier: conservative | balanced | elevated`）与 `default_mode`；外部引擎完整保留各自原生模式名（Codex 5 档 `read-only` / `on-request` / `auto-review` / `workspace-full-auto` / `danger-full-access`，Claude 4 档 `default` / `acceptEdits` / `auto` / `bypassPermissions`，Antigravity 与自定义 ACP 由实时 ACP 探测上报 `availableModes` / `currentModeId`）。
2. 同主引擎内切换 `runtime_mode` 保持既有会话上下文不重建（ACP 原位 `session/set_mode`，不支持时保留 `cliSessionId` 恢复；Claude 原位 `set_permission_mode`；Codex 保留同 `threadId` 续接；DSH 轻量 `applyApprovalOnly`）；若目标会话正在运行或存在未决审批卡，则延后至轮次结束后生效并返回 `mode_apply_timing: 'next_turn'`，绝不自动批准或打断旧审批卡。
3. 修改节点级 `gateway.runtime_default_modes` 免重启热生效并同步至所有跟随电脑默认（`runtime_mode = null`）的同引擎 Agent，不影响已显式覆盖的 Agent；自定义 ACP `mode` 与 `gateway.runtime_default_modes['acp:<slug>']` 保持双向镜像同步。跨主引擎切换时自动将 `runtime_mode` 重置为 `null`。

#### Scenario: 同引擎切换保留 `cliSessionId` 且不打断未决审批卡
- **GIVEN** 某外部 CLI/ACP 主 Agent 已建立会话 `cliSessionId`，且当前存在待处理审批卡
- **WHEN** 主人将其 `runtime_mode` 从 `ask` 切换为 `turbo`
- **THEN** 节点返回 `mode_apply_timing: 'next_turn'`，原审批卡保持待确认状态不被自动放行；当前轮次结束后自动通过 `session/set_mode` 切换并沿用同一 `cliSessionId` 处理下一轮

#### Scenario: 修改节点默认权限模式热传播给跟随默认的助手
- **GIVEN** 节点同时运行跟随默认（`runtime_mode = null`）与显式覆盖（`runtime_mode = 'ask'`）的同引擎助手
- **WHEN** 主人通过 `node.runtime_settings.update` 修改该引擎的 `runtime_default_modes`
- **THEN** 跟随默认的助手热更新为新默认模式并广播 `node.capabilities.changed`，显式覆盖的助手保持 `ask` 不变
