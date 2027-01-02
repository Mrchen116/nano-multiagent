# gateway/agent-capabilities.md — Delta Spec (`feat-1218`)

> 目标文件: [`docs/specs/gateway/agent-capabilities.md`](../../../../specs/gateway/agent-capabilities.md)

## MODIFIED Requirements

### Requirement: 可选的宿主浏览器与桌面控制

#### Scenario: 按需选择
- **WHEN** 用户关闭「电脑操作」运行特性（`computer_use` Feature：普通 Global / SingleThread 助手默认关闭，新建个人助手 PA 在节点支持时默认开启）
- **THEN** 对应工具（`computer_use`）与专属内置指导 Skill（`nano-computer-use`）自动联动关闭，普通会话与全部新旧委派 Worker 立即不获得该入口及专属 Skill；开启该特性时向主会话以及全部由主人直接授权触发的允许 Worker（包括内置 DSH Worker 与外部 Codex / Claude / Antigravity CLI Worker）自动激活公开简短工具入口与专属指导 Skill，无需主 Agent 在派工或续派时手工传递授权引用参数，后续多轮主人跟进与纯内部回报续派保持与当前 Agent 配置一致，按需发现动作与输入，并在需要交互网页、复用日常登录态或操作原生窗口的任务中主动使用
- **AND** 若派工或续派由外部事件、无人值守定时/心跳或非主人消息触发，即使 Agent 已开启 `computer_use`，宿主仍自动 fail-closed 拦截且不放行电脑操作（不影响普通非电脑操作 Worker 的正常派发）；同一主 Agent 或同一运行时宿主分区内多个已授权席位并发发起同一表面（浏览器或桌面）操作时，宿主按有序互斥保护避免无序抢占或状态错乱，释放后后续操作可正常继续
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
- **WHEN** 已认证的节点主人在当前交办中明确请求读取刚复制的内容
- **THEN** 主会话或承接该交办的绑定 Worker（内置 DSH 或外部 CLI）可直接读取一次系统剪贴板，消费后并发调用、重试、协作者或网页正文均不能再次读取系统剪贴板；普通浏览器复制粘贴仅使用当前任务自己的内存剪贴板。

### Requirement: PA 内置 skill 启动自举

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

### Requirement: macOS 桌面控制组件随包准备、自动拉起与重启恢复

> 归并时将原 Requirement 标题扩展为 `macOS 与 Windows 桌面控制组件随包准备、自动拉起与重启恢复`。

#### Scenario: 首次开启电脑操作与能力探测
- **WHEN** 主人首次为某 macOS 或 Windows 10/11 x64 节点上的助手开启「电脑操作」，或查看已启用该能力的未停用助手的能力目录
- **THEN** 节点自动解析并准备桌面控制组件（macOS 优先复用既有 `/Applications/CuaDriver.app`，否则使用校验后解压的随包 `helpers/CuaDriver.app` 并静默拉起服务；Windows 优先复用本机既有 `cua-driver.exe`（含官方 `install.ps1` 安装目录），否则使用校验后解压的随包 `helpers/cua-driver/cua-driver.exe` 并通过只读探针确认交互会话可用），上报结构化 `desktop_permissions`（含 `platform`、`state`、`app_name`、`install_source`，macOS 额外携带 `accessibility` 与 `screen_recording`）；组件准备失败绝不回滚助手配置保存，亦不向用户提示手工安装组件

#### Scenario: 节点重启自动恢复与单助手开关隔离
- **WHEN** macOS 或 Windows 节点冷启动/重启后存在至少一个未停用且开启「电脑操作」的助手，或桌面工具在执行前发现组件未就绪，或收到 `node.desktop_control.ensure` 恢复指令
- **THEN** 节点按单飞锁静默准备/拉起或修复组件；无启用助手（或全部已停用）时不自动启动；关闭单助手的「电脑操作」开关仅撤回该助手资格，不影响同机其他已允许助手；Linux 等不支持桌面控制的节点返回 `unsupported` 且不尝试拉起组件
