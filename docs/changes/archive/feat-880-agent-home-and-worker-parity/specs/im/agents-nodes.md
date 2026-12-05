# IM Agents & Nodes Delta

> 目标文件: `docs/specs/im/agents-nodes.md`

## MODIFIED Requirements

### Requirement: Agent 创建必须挂在已绑定且在线的节点下,workspace_root 仅在创建时由节点确定

前端在节点下创建 Agent(`POST /im/v1/nodes/{node_id}/agents`):IM 校验该节点已绑定、归属当前
owner；经网关 `agent.create` 由节点分配或校验 workspace root，成功回传 canonical
`workspace_root` 与 `workspace_is_default` 后 IM 才持久化 `AgentProfile`。创建页初态只显示目标
Gateway 返回的默认路径模板，以当前 Agent ID 展开；用户不修改时不发送该展示路径。用户点击路径
后，页面原地显示预填该默认路径的自定义输入框，只有编辑态的非空输入才作为 custom root 原样发给
Gateway。未知节点在 owner 门禁处 404，重复 `agent_id` 409。

IM 为每个尚未落 profile 的创建请求先持久化一个仅限该请求的 `create_operation_id`，并把它随
`agent.create` 发送给目标 Gateway。Gateway 仅把已持久化的 operation id 写入新 Agent 本地配置，
在 `agent.created` 和后续 `node.register.agent_create_operations` 中原样回传。若 Gateway 已落地而
`agent.created` 响应丢失，只有同一 owner、node、agent 与请求内容的重试，且 Gateway 回传同一
operation id、已持久化 root/provenance/display identity 时，才能原子认领那条待认领 profile；成功
认领后 operation 与待认领标记都清除。普通 `node.register` 首见 profile、预配置 Agent 和任意
operation-id 广告都不是可认领证据；任意一次正常 profile 更新也会清除未认领标记。

#### Scenario: 打开 Web 创建页时即可填写身份
- **WHEN** 用户从 Agent 列表打开创建页，节点列表或所选节点的能力目录仍在加载
- **THEN** 用户可以填写 Agent ID、显示名与描述；配置加载完成或失败后重试，已输入的身份信息保留
- **AND** 页面在确认可用节点与配置后开放提交；无绑定设备时提供设备管理入口
- **AND** 浏览器可用 `GET /im/v1/nodes?include=creation_capabilities` 随列表取得默认在线节点已确认的创建配置。仅同一所有者与当前有效连接的缓存可被附带；未命中时字段缺省，再按所选节点读取能力。

#### Scenario: 切换创建节点保留已选工作模式
- **GIVEN** 用户已在创建页选择工作模式
- **WHEN** 用户切换到另一个可创建 Agent 的节点
- **THEN** 已选工作模式保持，最终创建请求使用该模式

#### Scenario: 创建页显示真实默认路径并原地编辑
- **GIVEN** 当前 owner 选中在线节点 `node-1` 并填写 Agent ID A
- **WHEN** 页面取得节点能力
- **THEN** Workspace 区只显示 `default_workspace_template` 以 A 展开的真实默认路径，不显示默认/自定义
  模式选择器、重复节点 ID 或重复 outcome 文案
- **WHEN** 用户点击路径或“修改”
- **THEN** 原地显示自动聚焦的自定义路径输入框，且初始值为刚才显示的默认路径

#### Scenario: 在已知节点创建返回带 node_id+workspace_root 的配置
- **GIVEN** 当前 owner 名下一个已知节点 `node-1`
- **WHEN** 用户不修改默认路径并创建 Agent
- **THEN** 201 返回与 `GET .../config` 同形的配置体,`node_id == "node-1"`、`workspace_root` 为节点回传值、`workspace_is_default` 反映是否默认路径、`profile_version == 1`

#### Scenario: 修改预填路径后创建自定义 workspace
- **GIVEN** 用户把预填路径修改为 P，P 尚不存在且父目录存在并可用
- **WHEN** 用户完成创建
- **THEN** 201 返回 Gateway canonicalized 的 `workspace_root == P`、`workspace_is_default == false`

#### Scenario: 自定义路径由节点校验并在已有目录前确认
- **WHEN** P 的父目录不存在或不可用，或 P 存在但不是目录
- **THEN** 不创建 AgentProfile，页面在路径字段说明 Gateway 返回的稳定错误原因
- **WHEN** P 是已有目录
- **THEN** 第一次提交不创建并明确提醒；用户确认后才创建，且不覆盖已有文件
- **AND** 同一节点的多个 Agent 可共享同一 canonical workspace 目录（各自状态隔离在独立 `~/.nanoassistant/agents/<agentId>/`），不再按 workspace 唯一性拦截创建

#### Scenario: 重复 agent_id 与未知节点被拒
- **WHEN** 前端以已存在的 `agent_id` 再次创建
- **THEN** 409 `{detail:"agent_id already exists"}`
- **WHEN** 前端向不存在的 `node_id` 创建
- **THEN** 404 `{detail:"node_id not found"}`(owner-scope 门禁先于网关派发拦下)

#### Scenario: 丢失创建响应可由同一 durable operation 恢复一次
- **GIVEN** IM 已为 owner O 在节点 N 创建 Agent A 保留 operation X，Gateway 已持久化 A 但
  `agent.created` 响应在 IM 落 profile 前丢失
- **WHEN** Gateway 重连并以 `agent_create_operations[A] == X` 注册，O 以同一创建内容重试
- **THEN** IM 仅在 Gateway 回传同一 X、root/provenance 与已注册镜像一致且 display identity 不变时
  原子认领 A，并返回 201
- **AND** 认领后任意重复创建仍返回 409

#### Scenario: 常规注册或 profile 更新不可成为创建恢复凭据
- **GIVEN** A 是普通 `node.register` 首见 profile、预配置 Agent，或其 profile 已通过 PATCH 正常更新
- **WHEN** 任意用户对 A 发送创建请求，或 Gateway 广告不存在/不匹配的 operation id
- **THEN** IM 返回 409，不派发恢复式创建，也不改变 A 的 owner、root、provenance 或展示字段

#### Scenario: 初始角色与创建结果一致
- **WHEN** 用户通过客户端或PA提交带initial_role的创建请求
- **THEN** 仅在目标 Agent 私有目录 `~/.nanoassistant/agents/<agentId>/ROLE.md` 实际保存该角色后才确认创建成功；正文不得超过2,000 UTF-16单元。未填写时保持角色未设置，不因共享已有工作区与其他 Agent 的 `ROLE.md` 冲突。
- **AND** 初始角色仅在持久创建意图中保留，不成为长期配置副本。重复请求必须匹配同一初始角色，创建完成后的恢复不覆盖后续用户编辑。
- **AND** 每个新 Agent 拥有独立的私有 `ROLE.md`，共享已有工作区不会触发与其他 Agent 的角色冲突。普通配置更新不能提交 initial_role。

### Requirement: 节点 runtime 能力按需向在线网关解析,不入库快照

工具候选合并 Gateway 的 PA 内置声明与对应上下文中已注册的工具：内置声明保持既有顺序及 default_on，其他注册工具去重追加、default_on=false；已有注册项携带真实描述，缺失 runtime 实例的内置声明仍保留。节点创建页使用共享目录，Agent 编辑页还包含该 Agent 私有目录（`~/.nanoassistant/agents/<agentId>/plugins/`）的专属插件工具并采用该 Agent 的同名覆盖；内置 Skills 在配置页归属 `global` 分组以保持既有三组展示体验。候选可见不代表已启用；选中状态和保存值仍由用户配置决定，不因新增候选而扩大已有白名单（含显式空集），global 固定基础工具规则不变。

新建/编辑 Agent 页需要的 runtime 候选项（skills / tools / models / features）由在线 Gateway 解析，IM 可在相同 owner、绑定、连接、Workspace 和配置版本下复用最长五分钟的内存候选缓存，IM 不在本地持久化该能力目录，也不据 IM 部署机文件系统推断。Agent 设置页可保留已成功取得的有限展示信息，供离线只读；这些信息带真实取得时间，不作为当前候选目录、保存校验或操作许可；缓存命中不伪造新的确认时间，保存仍由运行时按真实候选校验。节点级 `GET /im/v1/nodes/{id}/capabilities`（agent 尚不存在时用）与 agent 级 `GET /im/v1/agents/{id}/capabilities` 都把网关返回的 `features` 和每模型安全的 reasoning descriptor 透传给前端；节点级响应另透传可选的 `default_workspace_template`，供创建页展示该 Gateway 的默认路径，IM 不自行推导。Skill 候选的 `location` 和可选 `source_group` 亦由 Gateway 解析；IM 只透传，不直读 Gateway Workspace。

#### Scenario: 节点能力含 features 列表供创建页渲染
- **GIVEN** 一个已知节点,网关在线
- **WHEN** 前端 `GET /im/v1/nodes/{id}/capabilities`
- **THEN** 200 返回 `{node_id, skills:[{name,description}], tools:[{name,description}], models:[...], platform_default_model, default_workspace_template?, features:[...]}`；网关 payload 无 features 时 IM 返回空 `features` 列表（优雅降级）

#### Scenario: 用户发现并启用新安装的共享工具
- **GIVEN** 在线 Gateway 已成功注册共享用户工具 T
- **WHEN** 用户打开该节点的新建页或其 Agent 的编辑页
- **THEN** 工具候选包含 T 及其注册描述，新建默认不选中 T；已有 Agent 未启用 T 时仍保持未选中
- **WHEN** 用户主动勾选 T 并保存
- **THEN** T 加入该 Agent 工具白名单，重新打开页面仍为选中，并按既有配置下一轮生效契约可用
- **WHEN** 用户取消 T 并保存
- **THEN** T 仍是候选但不在保存的白名单，后续会话按既有执行层权限契约拒绝未授权调用

#### Scenario: 工作区候选不跨 Agent 混入
- **GIVEN** Agent A 与 B 即使使用同一工作区，各有各自的私有插件工具
- **WHEN** 用户分别编辑 A 与 B，或打开其节点的新建页
- **THEN** 各编辑页只包含节点共享目录及自身私有插件工具，不跨 Agent 混入；节点新建页不借用 A/B 的私有插件目录
- **AND** 同名工具只显示一次，其描述与该 Agent 的实际覆盖一致

#### Scenario: agent 能力透传 features 五元字段
- **WHEN** 前端 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 200 含 `features` 列表,每项携 `{key, label_i18n, help_i18n, default_on, available}`（可含 `requires_tool`）,由网关 FEATURE_REGISTRY 投影原样转发

#### Scenario: 可选模型列表每项携带其注册的 provider
- **WHEN** 前端 `GET /im/v1/nodes/{id}/capabilities` 或 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 返回的 `models` 列表中每项带有它注册的 provider（例：`codex_oauth:gpt-5.5` → `openai_compat`，`kimiCoding:K2.6` → `anthropic`）,供 agent 配置页模型下拉展示格式

#### Scenario: 用户按有效模型能力选择推理设置
- **GIVEN** 创建或编辑页已取得在线节点能力
- **WHEN** 用户选择一个可调推理模型，或当前继承的 platform default 是可调推理模型
- **THEN** 页面只提供该 model descriptor 声明的 levels，新建或用户主动切换模型时可初始选择其 default；读取已有配置时保留已存强度及继承语义，不因刷新自动补值
- **AND** 继承 default 时保存的 `default_model` 仍为空，只持久化用户明确选择的强度
- **WHEN** 有效模型是 fixed、平台默认不可解析，或目录未声明推理能力
- **THEN** 页面分别显示固定思考、无法确定模型或不可配置说明，不提交不属于有效模型的强度

#### Scenario: 可选模型列表每项携带安全的推理能力
- **WHEN** 前端 `GET /im/v1/nodes/{id}/capabilities` 或 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 若节点将模型声明为可调推理模型，model 含 `{kind:"selectable", default, levels}`；固定思考模型含 `{kind:"fixed"}`；未声明的模型不含 reasoning 字段
- **AND** 响应不含模型静态请求参数或上游密钥

#### Scenario: agent 能力的 skills 项携带 location 与来源分组
- **WHEN** 前端 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 返回的 `skills` 列表中每项携带实际命中的 `location`（SKILL.md 路径，可空）
- **AND** Gateway 能确定来源时，该 Skill 同时携带 `source_group: "workspace" | "global" | "compatibility"`，供配置页分组
- **AND** 同一 Agent 的同名 Skill 只返回有序 roots 中最先命中的版本；多 Agent 聊天的 SlashPicker 使用会话成员 commands 投影的 opaque `skill_key` 区分不同节点／位置的同名 Skill，保留独立说明与来源 Agent；上述管理能力接口仍保留 `location`／`source_group`，成员候选不暴露本机路径

#### Scenario: 旧节点未提供来源分组时安全降级
- **GIVEN** 在线 Gateway 返回的旧 capability payload 不含 `source_group`
- **WHEN** 前端打开 Agent 配置页
- **THEN** Skill 候选仍可显示和逐项选择
- **AND** 页面不因缺少该可选字段崩溃或误报能力请求失败

#### Scenario: 技能禁用名单显示为灰色
- **GIVEN** Agent 配置使用 `explicit_denylist`，其中名称表示禁用的 Skill
- **WHEN** 用户打开配置页、保存后重新打开或刷新
- **THEN** 禁用名单中的候选 Skill 显示为灰色未选中，名单外显示为绿色选中，分组计数表示启用数量
- **AND** 编辑并保存后仍持久化禁用名称，保留暂时不可见的禁用名称。

#### Scenario: 无实时能力不误判已保存配置
- **GIVEN** 节点失联或本次能力读取失败
- **WHEN** 用户查看已保存的模型、推理强度、Features、工具和 Skills
- **THEN** 页面保留显式配置和最近确认的名称、来源与派生状态；未取得的信息明确未知
- **AND** 不因缺少目录显示强度不受支持、移除配置项或填入默认值，历史展示信息不能用于开启编辑

#### Scenario: 连续读取与故障后恢复
- **WHEN** 同一 Agent 的设置被连续或并发读取
- **THEN** 已确认且仍有效的候选可复用；失效时并发读取合并为一次有界刷新，普通读不占有配置写锁
- **WHEN** 构建超时或失败
- **THEN** settings 按既有 last-known/只读语义返回，后续重试可以重新构建；一次失败不能要求重启聊天运行时
- **AND** 权限、配置、绑定或连接变化后的迟到结果不能解锁页面或覆盖新状态

### Requirement: Agent 配置页展示 workspace 自动工具的实际可用状态

Agent 设置通过独立“插件”页签管理当前 workspace 的已安装 DSH 插件包（含系统内置可选插件如 `dsh-agent-context` 与工作区自装插件），包括没有工具、已停用和加载失败的插件。显示可读名称、描述、版本及真实运行状态，并提供开关、详情和（对可移除包的）卸载确认。配置页展开全量工具列表时如实呈现当前已启用插件提供的工具及其有效状态；工作区插件工具与运行模式固定工具均不因编辑保存无关配置而写入静态 `tool_allowlist`（历史配置曾混入的固定或上下文工具名在插件关闭时不触发缺失目录报错，并在下次保存时清除）。插件页开关或卸载完成结算后实时刷新当前 Agent 的能力与配置视图，无需手工刷新页面。插件页明确作用于当前 Agent 的私有插件目录（`~/.nanoassistant/agents/<agentId>/plugins/`），不再按 workspace 与其他 Agent 共享；关闭为整体停用且保留安装包，卸载为独立操作；均不重建聊天。

#### Scenario: 安装后查看与保存配置
- **GIVEN** Agent 已在 workspace 自助安装工具插件并启用生效
- **WHEN** 用户打开配置页展开全量工具列表，并修改保存无关配置
- **THEN** 插件页显示对应包已启用，配置页全量工具列表显示该插件提供的工具处于开启态，且持久化静态 `tool_allowlist` 不添加插件工具或固定工具名

#### Scenario: 启停或卸载插件后切回配置页即时同步且不阻塞保存
- **GIVEN** 助手已保存过配置，且「插件」页包含系统内置可选插件 `dsh-agent-context` 或已启用的工作区自装工具插件
- **WHEN** 用户在「插件」页将其关闭或卸载（待操作结算完成），直接切回「配置」页查看并保存其他配置修改
- **THEN** 无需手动刷新页面，被关闭或卸载插件的工具立即从全量工具列表与启用计数中移除，页面不出现缺失工具或“目录未报告”错误，保存正常成功；重新开启插件后，其工具立即恢复显示在全量工具列表中

#### Scenario: 关闭管理能力
- **GIVEN** workspace 自装插件仍安装启用，但 Agent 的「插件开发与管理」及 `plugin_manager` 工具已关闭
- **WHEN** 用户重新打开插件页与配置页全量工具列表
- **THEN** 用户仍能在插件页查看及管理安装包；配置页将自装插件工具如实展示为未激活态，不把包启用等同该受限 Agent 可调用

#### Scenario: 不提供工具的插件仍可管理
- **WHEN** 用户打开插件页
- **THEN** 已安装的非工具插件也出现在列表中；可以关闭、重新开启、展开详情或确认卸载

#### Scenario: 开关和卸载即时提交且反馈准确
- **WHEN** 用户点击开关或确认卸载
- **THEN** 无需另存 Agent 表单；忙碌时显示等待，终态按实际运行结果展示，操作失败保留诊断和重试入口
- **AND** 仅当前 Agent 生效，同 workspace 的其他 Agent 与其他 workspace 均不受影响；卸载保留源码和用户文件

#### Scenario: 离线、空列表与中断可区分
- **WHEN** 无插件、读取失败或待执行操作期间节点重启
- **THEN** 页面分别显示空状态、无法确认或重新读取的实际状态，未完成操作可重试，不把离线或未知结果当成成功

### Requirement: Agent 配置页可直接编辑工作区角色约定

#### Scenario: 管理者直接读写角色
- **WHEN** PA 主人或独立 Agent 的管理者在 Web 或原生 iOS 打开使用文档记忆的 Agent 配置页
- **THEN** 页面可读取该 Agent 私有目录中的现行角色约定并提供编辑入口（即使与其他 Agent 共享同一 workspace 仍正常可编辑）。本人主动保存就是对这份约定的确认。
- **AND** 保存成功表示节点已保存 `~/.nanoassistant/agents/<agentId>/ROLE.md`。清空后页面显示未设置，主 Agent 恢复主动对齐。Web 使用页面底部的 Save Agent 统一提交角色及普通配置修改，不提供独立角色保存按钮；仅修改角色时不重提普通配置，放弃修改同时清除两类草稿。原生 iOS 保留既有保存交互。
- **AND** Web 先保存已修改角色，再保存已修改配置；角色失败保留两类草稿，配置失败保留配置草稿并显示错误，不把整个页面报为保存成功。重试只提交仍未保存的修改。

#### Scenario: 草稿超过角色约定长度上限
- **WHEN** 角色约定草稿超过 2,000 个 UTF-16 码元
- **THEN** Web 和原生 iOS 显示长度提示并禁用保存。直接提交超限内容时，服务端拒绝写入。

#### Scenario: 编辑期间角色变化或节点不可用
- **GIVEN** 用户有未保存的角色草稿
- **WHEN** 文件版本变化、读取失败、连接断开或保存结果未确认
- **THEN** 保留草稿，显示可确认的状态。获取当前版本后，由用户核对再主动保存，旧草稿不自动覆盖现行文件。

#### Scenario: 角色约定是管理者专用内容
- **WHEN** 非管理者浏览公开资料或请求角色设置
- **THEN** 不获得约定正文或编辑能力。节点当前无法读取时，页面不会将未取得的数据视为未设置。

Global 创建后的管理者私聊首屏引导，见[首次建立合作约定](../../../../../specs/im/personal-agent.md#首次建立合作约定)（归并入 canonical 时恢复同目录相对链接 `personal-agent.md#首次建立合作约定`）。

#### Scenario: 共用同一 Workspace 的两个 Agent 均可独立保存角色约定
- **GIVEN** 同一节点上 Agent A 与 Agent B 的 `workspace_root` 相同
- **WHEN** 管理员在 Web 或原生 iOS 分别编辑并保存 Agent A 与 Agent B 的角色约定
- **THEN** 两者均保存成功并分别独立生效，不再返回共享工作区不可编辑状态
