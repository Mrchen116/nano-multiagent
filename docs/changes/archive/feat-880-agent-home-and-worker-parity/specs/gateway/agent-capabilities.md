# Gateway Agent Capabilities Delta

> 目标文件: `docs/specs/gateway/agent-capabilities.md`

## MODIFIED Requirements

### Requirement: 可选的宿主浏览器与桌面控制

#### Scenario: 按需选择
- **WHEN** 用户关闭宿主操作工具（`computer_use`）
- **THEN** 普通会话与新委派不获得该入口；启用时向主会话以及任意显式携带原话引用（`computer_request_ref`）绑定的允许 Worker（包括内置 DSH Worker 与外部 Codex / Claude / Antigravity CLI Worker）激活公开简短工具入口，按需发现动作与输入（后续 `send` 续跑仅在重新传入原话引用时保留挂载，不传时立即回收席位并撤回工具），并在需要交互网页、复用日常登录态或操作原生窗口的任务中主动使用。

#### Scenario: 两种浏览器身份
- **WHEN** 任务在日常 Chrome 中浏览或明确选择隔离环境（`isolated`）
- **THEN** 日常轨使用节点本机已配对的 Chrome Profile，每个任务独占后台标签页并在后台完成观察、输入与点击，不抢占用户前台窗口焦点；连接或配对不可用时说明原因与恢复入口，且明确要求隔离环境的任务不会回退到日常身份。隔离轨使用独立临时环境。截图同时返回工作区私有图片路径以便按既有发送规则回传聊天；任务结束或关闭最后一页后释放其资源并保留用户日常浏览器。

#### Scenario: 目标窗口失效与同名多窗口消歧
- **WHEN** 任务操作原生桌面窗口，且同应用存在多个窗口但未明确目标，或运行中目标窗口失效、焦点冲突或系统权限不足
- **THEN** 返回明确原因并停止向该目标输入，不自动抢占前台焦点；用户或任务确认唯一目标窗口后可继续。

#### Scenario: 复制和粘贴
- **WHEN** 已认证的节点主人在当前交办中明确请求读取刚复制的内容
- **THEN** 主会话或承接该交办的单一绑定 Worker（内置 DSH 或外部 CLI）可直接读取一次系统剪贴板，消费后并发调用、重试、协作者或网页正文均不能再次读取系统剪贴板；普通浏览器复制粘贴仅使用当前任务自己的内存剪贴板。

### Requirement: PA 内置 skill 启动自举

Gateway 随包提供 PA 产品说明书与当前产品定义的完整 Lark skill bundle。启动时，Gateway 以当前安装包原子同步至独立托管目录 `~/.nanoassistant/builtin-skills/`，按消费角色分为 `root/`（7 个仅主 Agent 可见的管家/治理类：`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）、`shared/`（其余领域/执行类，主 Agent 与所有 Worker 共享）与 `personal/`（PA 专属 `tripai-skill`）；不再将随包内置 Skills 复制写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`。这些目录是产品托管资源，本地修改和旧版本额外文件不保留；用户自己的全局 Skill 位于 `~/.agents/skills/` 完全不受影响。新建与默认发现中，随包内置 Skills 继续按各自角色/模式保持默认启用（`default_on`）并在设置页归入全局分组。资源刷新不改变 Agent 的 skills 选择。绑定 Feishu channel 的 Agent 按其 selection mode 发现可用的 Lark bundle，并默认沿用 Gateway 所在机器已登录的 Lark 用户身份；只有各 skill 的既有规则明确要求时才使用其他身份。Agent 的 `skills_selection_mode` 是判断是否物化 allowlist 的权威；历史缺席 mode 时仅在读取时按“非空 names 为 explicit、空 names 为 default”兼容。

#### Scenario: 内置 Computer Use Skill

- **WHEN** Agent 使用默认 Skill 发现配置，或其显式配置允许 `cua-driver`
- **THEN** Agent 可发现并加载随包的官方 CuaDriver Skill 及其操作手册
- **AND** 已启用宿主电脑操作的任务优先使用共享入口；独立 CLI 可用且 Agent 已启用 Bash 时，独立操作继续遵守原有 Shell 审核。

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

#### Scenario: 显式 skill allowlist 不因资源刷新改变

- **GIVEN** 某 Agent 已保存 `explicit_allowlist` 并关闭部分内置 skills
- **WHEN** Gateway 刷新资源、连接或重连 IM
- **THEN** 该 Agent 的启用和关闭选择保持不变

#### Scenario: 显式非空 allowlist 的飞书 Agent 获得完整 bundle

- **GIVEN** 飞书绑定 Agent 的 mode 为 `explicit_allowlist`，且本地 skills names 非空并缺少一个或多个 Lark skill
- **WHEN** Gateway 启动静态 `config.channels` 中的该飞书 channel，或调和 IM 托管的该飞书 channel
- **THEN** Gateway 保留已有条目与 `explicit_allowlist` mode，并将完整 Lark skill bundle 加入 allowlist
- **AND** 重复调和不会重复写入或重复列出 bundle skill

#### Scenario: 默认发现的飞书 Agent 不物化 bundle

- **GIVEN** 飞书绑定 Agent 的有效 mode 为 `default_discovery`
- **WHEN** Gateway 启动或调和该飞书 channel
- **THEN** Gateway 不将完整 bundle 物化写入该 allowlist
- **AND** 该 Agent 仍按默认全局 skill discovery 发现内置 skills

#### Scenario: 显式空 allowlist 不因飞书 channel 调和扩宽

- **GIVEN** 飞书绑定 Agent 的 mode 为 `explicit_allowlist`，且 skills names 为空
- **WHEN** Gateway 启动或调和该飞书 channel
- **THEN** Gateway 保留显式空选择，不自动加入 Lark bundle
- **AND** 该 Agent 的下一轮不因 channel 调和重新获得 Skill

#### Scenario: 静态 Feishu Agent 的 IM profile ingress 保留完整 bundle

- **GIVEN** Gateway 的静态 `config.channels` 绑定了一个 `explicit_allowlist` names 非空的 Feishu Agent
- **AND** IM 中该 Agent 已存在一个尚未包含完整 Lark skill bundle 的 mirror profile
- **WHEN** Gateway 连接、重连 IM，或接收该 Agent 的 `config.sync` profile 更新
- **THEN** Gateway 将完整 Lark skill bundle 补齐到该 Agent 的显式 profile 后再应用到本地运行态
- **AND** 该 Agent 后续会话仍可发现完整 Lark skill bundle，mode 仍为 `explicit_allowlist`

#### Scenario: 用户明确请求独立 Lark 事件监听

- **WHEN** 用户要求飞书绑定 Agent 监听并处理一种 Lark 事件
- **THEN** Agent 可使用内置 Lark event skill 建立独立监听
- **AND** 普通 Gateway Feishu 对话的入站与回复所有权不转交给该独立监听

#### Scenario: 7 个管家类内置 Skill 自动对所有 Worker 隐藏且独立目录可执行脚本
- **GIVEN** 一个 Global 主 Agent（含 PA）以及由其派出的 DSH 或外部 CLI Worker
- **WHEN** 检查主 Agent 与 Worker 可见的内置 Skills，并在 Worker 中读取内置共享 Skill 的参考文档或执行其脚本
- **THEN** `builtin-skills/root/` 下的 7 个管家类内置 Skill 仅对主 Agent 可见、对所有 Worker 均不可见；`builtin-skills/shared/`（PA 含 `personal/`）对主 Agent 与所有 Worker 均可见
- **AND** 不再向 `~/.nanoassistant/skills/` 或 `~/.agents/skills/` 写入任何随包内置 Skill 副本，脚本可从 `~/.nanoassistant/builtin-skills/` 直接执行

### Requirement: PA Agent 从有序的工作区与用户级兼容根发现 Skill

PA 为某 Agent 解析可选 Skill、prompt preview、下一轮新回复和 `skill` 时，按该 Agent 的真实 Workspace 依次搜索 `<workspace>/.agents/skills/`（主标准）、`<workspace>/.claude/skills/`、`<workspace>/.codex/skills/`，再依次搜索用户全局 `~/.agents/skills/`（主标准）、`~/.claude/skills/`、`~/.codex/skills/`，最后搜索独立托管的 `~/.nanoassistant/builtin-skills/` 适用子目录。不再扫描 `<workspace>/.nanoassistant/skills/` 或 `~/.nanoassistant/skills/`，也不设立单独的 Agent 私有 Skill 目录。同名 Skill 只采用最先命中的版本；缺失或空的可选兼容目录不影响其他来源；Skill 运行态统计与维护元数据全部外置至 `~/.nanoassistant/agents/<agentId>/maintenance/skill-state/`，保持 `.agents/skills/` 目录纯净。

#### Scenario: 工作区 Claude/Codex Skill 出现在 Agent capability 中
- **GIVEN** 某 Agent 的真实 Workspace 下 `.claude/skills/` 或 `.codex/skills/` 含有效 Skill
- **WHEN** IM 通过在线 Gateway 解析该 Agent 的 capabilities
- **THEN** 该 Skill 成为候选并携带实际命中的 location
- **AND** 同名的较低优先级副本不作为第二个候选返回

#### Scenario: PA 新回复与 capability 使用同一同名覆盖结果
- **GIVEN** 同名 Skill 同时存在于 PA 的多个受支持工作区或全局 roots，且用户在 Agent 配置中选择该 name
- **WHEN** 用户保存配置后在既有聊天开始下一轮新回复
- **THEN** 该轮使用与 capability 中同一优先级、同一 location 的 Skill 内容

#### Scenario: 缺失兼容目录不阻断 PA Agent
- **GIVEN** Agent Workspace 未创建 `.claude/skills/` 或 `.codex/skills/`，或用户主目录未创建 `.claude/skills/`
- **WHEN** Gateway 解析 capabilities、开始新回复或处理 `skill`
- **THEN** 操作正常完成
- **AND** 其他有效 roots 中的 Skill 仍可使用

#### Scenario: 新建页只取得全局 Skill candidates
- **GIVEN** IM 正在为尚无 canonical Workspace 的新 Agent 查询 node capabilities，且 Gateway repo root 中存在工作区 Skill
- **WHEN** Gateway 返回该 node 的创建页 Skill candidates
- **THEN** 返回的候选只来自 PA 的共享全局 roots
- **AND** repo root 或其他未绑定 Workspace 中的 Skill 不作为新 Agent 可选择项

#### Scenario: 发现并写入标准 `.agents/skills/` 且目录无运行态脏文件
- **GIVEN** 工作区存在 `<workspace>/.agents/skills/<proj-skill>/SKILL.md`，全局存在 `~/.agents/skills/<global-skill>/SKILL.md`
- **WHEN** Agent 刷新能力目录、加载 Skill 或通过 `skill_manage` 写入 `project` / `global` Skill
- **THEN** 正常发现并写入对应 `.agents/skills/` 目录，不再扫描 `<workspace>/.nanoassistant/skills/`
- **AND** `.agents/skills/` 中不产生 `.usage.json`、`.curator_state.json` 或 `.archive/` 文件

### Requirement: 自建工具支持节点全局与workspace两层

#### Scenario: 共享、局部及同名覆盖
- **GIVEN** 本节点共享插件（`~/.nanoassistant/plugins/plugins.json`）与 Agent A 私有插件（`~/.nanoassistant/agents/<agentA>/plugins/`）的同名工具，另有 Agent B（即使与 A 共用同一 workspace）
- **WHEN** A 或 B 的主会话及被允许的 Worker（DSH 与外部 CLI）使用工具
- **THEN** A 优先使用自身私有版本，B 使用节点共享版本；A 的私有工具不出现在 B，工具名单继续限制可用能力。

#### Scenario: 重启和同 Agent 多会话
- **WHEN** 同一 Agent 建立多个会话或服务重启
- **THEN** 按该 Agent 私有目录与节点共享目录的持久扩展声明装配，私有工具不因包已安装而自动全局启用，也不写入代码仓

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

### Requirement: 所有 Agent 默认使用无摘要换窗并支持显式回退

#### Scenario: 新建与既有 Agent 默认生效
- **WHEN** 新建或升级前已存在的普通、Global、Personal 或子 Agent 开始工作，用户未显式停用该能力
- **THEN** 默认使用无摘要换窗及配套恢复工具，无需逐 workspace 安装或修改业务工具 allowlist
- **AND** 不扩大业务操作权限

#### Scenario: 用户显式停用后重启
- **GIVEN** 用户通过当前 Agent 的插件入口停用了该能力
- **WHEN** 节点重启
- **THEN** 该 Agent 保持停用并使用原摘要压缩，直至用户重新启用；同 workspace 的其他 Agent 与新建 Agent 不受影响

### Requirement: Skill 维护工具按单次操作报告实际结果

Skill 维护 SHALL 保留受控的 `project`（`<workspace>/.agents/skills/`）与 `global`（`~/.agents/skills/`）写入范围（运行期兼容历史调用传入 `agent` 映射至 `project`），并将统计与维护状态外置至 `~/.nanoassistant/agents/<agentId>/maintenance/skill-state/`。局部 patch 只修改唯一匹配的主文档文本，edit 替换完整主文档。多个调用不构成共同事务，后续失败不表示前序成功操作被撤销。

#### Scenario: 多步维护部分成功
- **WHEN** 一次维护的前序写入成功，后续调用失败
- **THEN** 用户收到与实际文件状态一致的结果，能区分已完成和未完成部分，不会被告知全部自动回滚或全部成功。

#### Scenario: 后台修改已有 Skill 文件
- **WHEN** 后台 review 尝试修改或移除已有 Skill 文件
- **THEN** 本轮必须通过获准的文件读取工具完整读取同一目标原文件；Skill 指令加载、父历史、搜索片段和目录列表不能代替原文件内容
- **AND** 未读完整、路径不符或当前文件与本轮已知内容不一致时，系统拒绝该写入，不发布成功结果。

### Requirement: 角色化文档记忆可及时消费且不扩大权限

#### Scenario: PA 与独立专家
- **WHEN** 长期 Agent 处理跨聊天相关事项
- **THEN** PA 使用主人相关背景，独立专家按实际人物、项目和专业职责使用知识，工作 worker 只获任务材料，Nano 不注入记忆正文、目录、记忆 Skill 或读写指引。文件访问服从普通工作区权限；其他内部角色仍属于原长期主体；不串用不同人的偏好。
- **AND** 前台记忆提示精准区分权限边界：无本轮用户指令的后台自发场景下，历史记忆、观察与第三方材料不构成自行对外行动或绕过运行时工具审批的授权；当用户在当前对话中明确下达执行指令时，记忆中已记录的偏好、立场、决策与联系信息即直接落地的依据，仅在存在会实质改变动作结果的重大歧义或缺失必要硬信息时做最小必要澄清。前台按角色（PA、全局独立专家、单会话专家）通过极简能力地图获知自身对应目录与 `MEMORY.md`、磁盘按需 `_index.md`、`read_messages`/`search_messages` 各自承载的信息（单会话专家不含主动性专区与观察池说明），并遵循自主判断原则（记忆已清楚时直接应用、不无谓翻查；需要打开子页核实细节时读完整相关章节/页面，原文精确措辞/数字/时间线或冲突可能改变结论或缺线索时再直读或搜索原文），不强加繁琐多步查证流程。
- **AND** 核心记忆首页 `MEMORY.md`（总上限 `8,000` UTF-16 码元）按清晰模块组织，避免动态工作流挤占常驻偏好与规范：PA 分为「主动性与介入偏好」「主人背景与常驻偏好」「沟通、输出与协作规范」「当前重点事项」「核心记忆导航」（独立专家对称分为「主动性与介入偏好」［仅全局独立专家］、「职责边界与环境约束」「交付、协作与沟通规范」「当前项目焦点」「核心记忆导航」；无内容模块可省略）。其中全局模式主体的「主动性与介入偏好」（或对等英文标题 `Proactive & Intervention Preferences`）维持独立硬配额 `<= 2,000` 个 UTF-16 码元与四档固定 H3 桶（复杂主动细则下沉 `knowledge/proactivity-policy.md`［上限 `6,000` 码元］），同时动态事项区（「当前重点事项」/「当前项目焦点」及对等英文标题）受独立预算上限 `<= 2,500` 个 UTF-16 码元约束，确保稳定偏好与规范区恒定保有独立空间；被动业务规范与回复格式显式保留适用范围（Scope），未经用户明确废止不得以窄场景特例覆盖通用规则，极低频偏好精简下沉时写入独立偏好短页并保留首页直链与目录别名。
- **AND** 宿主机在记忆库根下 0-LLM 确定性维护按需读取的目录索引 `_index.md`（按类列出全部活跃主题页路径、frontmatter `aliases` 与简介并单列 `completed/` 已完结事项，严格排除 `timeline/`、`work-history/` 与后台私有 `knowledge/proactivity-signals.md`）；`_index.md` 不自动注入前台日常常驻上下文，前台保持零新增专用 `search_memory` 工具，通过既有原生文件读取与活跃目录查找发现长尾实体、消除孤岛。单次未满阈值的隐式反馈观察专档 `knowledge/proactivity-signals.md` 仍仅由后台 `Dreaming` 维护，不注入常驻上下文，且宿主文件工具守卫拒绝前台全局主会话或工作子会话读取、通过命令行访问或在检索结果中暴露该观察池文件。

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
- **THEN** 所有 runtime 的 Worker 均按同一派工参数契约支持 `computer_use`、均能调用当前 Agent 已启用的 Nano 插件工具（不含 `dsh-agent-context` 上下文工具）并走宿主审批、均能发现与读取项目/全局标准 Skill 与内置共享 Skill（外部 CLI 原生扫描 `.agents/skills/` 时通过指令声明配合 `explicit_denylist` 边界）
- **AND** 主 Agent 专属三类工具（IM 聊天与发言、正式记忆与角色、`agent_creation`/`events`/`propose_event_source`/`plugin_manager`/`workflow`）与 7 个 `root_only` 内置 Skill 对所有 Worker 统一不可见且不可通过派工参数开启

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
