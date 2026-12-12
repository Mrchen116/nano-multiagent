# feat-942 · 助手详情

## Changelog

## 现状分析

基线 ceab9d12c。agents-nodes.md 要求已保存信息、限定会话、列表持续可用、权限与统一保存。personal-agent.md 保留 PA 独立立即生效设置。AgentProfilePage 管公开及工作路由，AgentDetailPage 保留主人草稿，现在两处重复密集页头与八个页签。agent-summary-panels 目前用两张技术字段表，配置整屏滚动缺少定位。

## 架构总览与关键决策

- 延用现有紫色、圆润头像和克制的暖色插画，概览像一张助手名片。紧凑身份栏含聊天、弱化的管理操作及明确离线提示。资料与工作共用导航组件，概览、工作、会话和配置放前面，扩展项成组，可在窄屏直接找到，长名截断有全文。复用原生命周期、删除确认和错误状态。只在原有条件下展示事件源、插件与工作。
- 目录及详情侧栏主动选择写 view=overview，含离开草稿确认的目的地；保留裸路径默认配置和历史 query 行为。概览的简短介绍、模型、范围、设备均取已保存值，技术字段折叠。无描述用准确的模式提示补位。会话沿用 listConversations 过滤、搜索和重试。公开资料只取原授权投影。无新请求。
- 配置采用同一表单的分组跳转，保留字段挂载、校验和底部统一操作，姓名优先，标识、路径与版本置于细节区。PA 来源、角色约定、定时、能力联动、外部执行器、停用删除条件仍由旧组件负责。离线保留快照与重试，切页恢复顶部，明显提示未保存。页面样式局部生效，使用现有中英资源。无协议、模型上下文、随包工具语义、生产迁移变化。
- 直接用真实页面前后画面交付给用户，用户指定做完再对齐，不单设静态原型。

## 五端对齐矩阵

| 平台 | 处置 | 验证投影 |
|---|---|---|
| Web | shared | 实际路由，宽窄屏 |
| Desktop (macOS) | shared | 复用 Web，桌面侧栏与草稿测试 |
| Desktop (Windows) | shared | 同一前端，无宿主改动，非真机 |
| iOS | platform-exempt | 原生不复用 Web 布局，旧描述保留，签名为可选增量，更新生成校验器 |
| Node (macOS / Windows / Linux) | shared | M2 角色版本与隔离生成，macOS 实测 |

## 契约层增量 (delta-spec)

见 specs/im/agents-nodes.md 和 specs/im/personal-agent.md。PA 行与普通助手共用概览入口，原生 iOS 和聊天直接配置不变。等待试用期间保留 active，暂不改写 current。

## 本次审查安排

| 编组 | 能力 | 问题与证据 |
|---|---|---|
| 结构与回归 | change-code-review | 两条详情路由、保存与权限分支及 delta，diff 和测试 |
| 页面体验 | frontend-experience-review、product-journey-review | 真实宽窄页面，主次、可达性和草稿，浏览器实操及录屏 |
| 签名生成 | agent-context-review | M2 真实模型、角色来源、隔离和拒绝边界 |

## Runbook for Reviewer

从隔离 IM 进入 Agent 列表，选助手，查看概览、展开详情、进配置、修改名字、切换分组与放弃或保存，进会话，验证工作和他人资料入口。桌面约 1280 与窄屏 390，录制主要流程并留改前截图。真实接口优先，特殊分支用测试夹具标明。无需真实模型生成。回退仅撤销前端增量。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1 | 无 | A | src/IM/frontend/src/features/settings/agents、i18n、对应测试 | [reviewer] 上述场景可读、可操作、可恢复；[worker] 前端构建、相关测试、浏览器宽窄与前后证据 |

### 工作页与草稿

AgentProfilePage 用 ref 连接已挂载的主人编辑器选择方法。工作页侧栏复用此方法，编辑器隐藏期间用 portal 将原确认框呈现在可见层。工作深链尚未挂载编辑器时直接进新概览。验证改名→工作→另选助手→取消并返回检查草稿→确认放弃到新概览。使用 scripts/e2e-up.sh --vite 的隔离 nano 和受邀测试成员，结束执行 scripts/e2e-down.sh。

## M2 追加设计（替代 M1 中仅前端、无模型调用的范围）

1. IM 保留旧 description 的兼容语义；独立持久化签名来源、正文、名字、已处理的 ROLE 摘要和选择代次。旧非空描述仅主人看到，不追溯公开。create/config PATCH 仅明确传 signature_mode=manual 时以 description 写公开签名（含空），auto 则请求重生成。意图跟随已有候选和配置事务，操作重放不重复。绑定本人、当前设备和有效普通助手，删除清理，未授权不可读。只把 signature 加到过滤后的联系人投影，owner 配置另返回 signature_source、signature、signature_status，避免旧客户端回写读取结果时误触发公开或重新生成。后台不写配置版本或 description，避免污染草稿。保留原 PA 及旧客户端写入语义。独立表由现有 schema 初始化，无生产一次性迁移。
2. 节点用既有 Agent Home ROLE 读取规则异步定期比对实际文件内容，随心跳附非 PA Global 的角色版本摘要（不传正文），覆盖首次、改名、助手自主更改与重启。IM 每个节点限量调度独立异步 node.agent.signature.request，只有 role 摘要或名字变动、显式 AI 重试才生成，短间隔合并，有限超时退避，节点不支持则不调。结果提交前节点复核 ROLE，IM 重核名字、选择代次、所有者、在线绑定、运行资格；过期结果丢弃。无 ROLE 时不生成，不将读失败当空。失败保留旧值，显式重试可恢复。
3. Context 影响：此前 ROLE 供助手角色使用，新增单次签名生成，唯一用户资料为已保存名字与 ROLE 内容，不可信输入以数据分隔。系统要求仅概括可公开职责，禁原文、专名、内部项目、个人信息、凭据、路径、链接、命令与提示，输出一句约 30 字，材料不适合公开时返回 SKIP，由节点丢弃且同一材料不再自动重试。输出上限与敏感模式过滤，空或不安全丢弃。内置用 dsh-integration 的公开无工具模型调用；外部走对应外部主引擎短期、无主会话上下文调用，临时空目录，关闭工具及会话复用，不满足隔离则拒绝生成。不在用户聊天插入消息，不加载记忆，不修改权限、模型、已有应用运行提示或技能。保留原角色管理与应用边界，不改变助手工具契约。
4. 保留 M1 概览插画，简介位改为签名，配置与创建显示可见范围、AI 入口与来源；PA 不渲染。直接私聊标题第二行、头像状态详情、目录、资料共用已授权字段，沿用无头像窄屏和身份过滤，无数据时无占位。后台结果在既有联系人/配置刷新后可见，不覆盖编辑。无需新页面，以实测交付。

### 平台和验证增补

沿用 Web、两桌面 shared；矩阵 Node 改为 shared（同一 TypeScript 实现，macOS 实机，Windows/Linux 不宣称实测），原生 iOS 本轮 platform-exempt（本 unit 限 Web/桌面 UI，旧字段保留，新增可选，更新生成校验器）。独立 code review 覆盖契约与并发，frontend-experience-review + product-journey-review 覆盖浏览器与真实节点，agent-context-review 覆盖真实模型、外部引擎输入和隔离。复用隔离栈脚本另开临时目录及独立前端 dist，避免替换用户运行中的产物。实测 owner、访客、私聊与头像，手填清空和 ROLE 更新；验证老数据、PA、旧回复与失败；录屏主要用户路径。回退代码时保留独立表。

### M2 实施与退出

M2 依赖 M1。首轮分工为签名生成（Node、运行时）、Web 交互及 IM 与公共契约集成。[reviewer] 核对上述触发、体验、隐私与失败恢复。[worker] 契约生成、构建、窄测试和真实模型与浏览器证据。继续保留 active。

### M2 试用调整 · 签名说明

用户要求「在个性签名右面加个小圆圈，里面有个问号，要点一下，或者鼠标指上去就能看到」。创建与配置共用字段，问号浮层放可见性、生成规则、当前状态与清空操作；保留输入错误、旧介绍确认和操作反馈。触屏点击、鼠标悬停、键盘激活均可用。无签名存储或模型行为变化。

### M2 试用调整 · 当前计划

仅 Web 和共用桌面 UI。拆开 CronCard 与已有配置开关，主人概览由已保存的 cron_scheduling 决定是否挂载列表，放在封面和协作方式之间。保留列表查询、缓存、状态过滤与操作限制。空态用日历图标与一行说明，加载中不显示重试或空态。验证配置草稿、真实空态、离线、列表展示和取消。

### M2 试用调整 · 侧栏分组

保留顶部个人助手入口。列表和详情、创建侧栏共用分组组件，按现有联系人 owner_user_id 和旧数据 owner_id 区分本人管理与其他成员。只分组已有可见数据，不改变权限、行点击、搜索或草稿保护。移除重复的「我的」徽标。实测本人、搜索和受邀成员视角。

## M3 产品核实与调整（替代此前的入口、分组与概览布局）

实测工作区 341aa8e92，基线 ceab9d12c。55715 主人 daily-product，读取已保存和实时 settings、work、work/activity、work/delegation、work/sessions、settings/sections/cron、事件源、消息通道、技能使用、插件、角色、heartbeat-md、personal-agent、任务图与对话列表，均 HTTP 200。/tmp/942audit.py 为复验脚本。可用接口与可用数据分别判断。路径以下相对 src/IM/frontend/src/features/settings/agents。

| 原设想 | 核实结果 | 产品决定 |
| --- | --- | --- |
| 当前工作、待我处理 | apps/im-server/src/work.ts、work-summaries.ts 与 agent-work-api.ts 已提供主执行、子执行和待授权数，样本 online/current 主执行 idle，两计数为零 | Global 概览显示已核实工作状态、待授权及工作入口，同步中、离线、未知明确区分；不推断是谁审批或还有几件工作 |
| 事项、进度、交付、最近完成 | Work 返回 turns、control_items、子执行和派工关系；task-graphs.ts 是独立对象，助手工作并非都有对应任务图。执行结束不保证结果已交付 | 保留现有工作记录、派工关系、原生轨迹与定位；无合成的事项、百分比、交付列表或新增摘要模型 |
| 关联对话 | agent-summary-panels.tsx 从本人已有会话中过滤参与者和来源。Work sessions 是执行记录 | 关联对话归工作二级，单线程直接进入对话，保留聊天主按钮与原跳转 |
| 能力、技能、插件、学习 | settings 实测该节点目录有 86 个技能、53 个工具、8 项功能，非全部启用。agent-behavior-fields.tsx 与配置编辑器控制依赖和禁用项。skills/usage 是使用与健康统计，不是能力目录。agent-plugins-panel.tsx 有启停卸载，不是商城 | 能力先管理可用功能、技能与工具，使用统计及内置引擎插件是二级；不声称支持通用安装、学习动态或无依据的擅长标签 |
| 当前计划、定期检查、事件 | cron 只查与取消，heartbeat 有开关与时段、文档预览；product-contracts/src/event-sources.ts 定义 webhook、local_plugin、gmail，来源能力依赖节点 | 概览保留已保存的当前计划；自动化归集完整列表、定时任务开关、定期检查及有资格的事件源。没有新建计划表单或 GitHub 原生入口 |
| 设置、PA、外部连接 | 角色独立保存；模型切换和扩权有确认；PA policy 实测 excluded_conversation_ids，另有屏蔽联系人。channel-provider-registry.ts 仅飞书、微信 | 设置保留资料、角色、模型、协作与权限、设备和 PA 聊天访问，低频管理操作随设置。通道改为设置中的外部连接。无打扰偏好、全局提醒箱等假选项 |
| 他人视角 | agent-profile-page.tsx 与 docs/specs/im/agent-work.md 按角色、团队或项目授权；他人 PA 无工作访问 | 保留资料与已有 Work 授权，不加载主人数据 |

### M3 实施与复核
- M3 依赖 M2，范围上述 Web 目录、测试与文案。AgentNavigation 与已保存工作独立路径共用分组，既有 view 值仍可直达。概览打开工作状态只取已授权的轻量 activity，不请求整段工作。主、次导航分层，手机适配。设置按钮独立。设置、能力、自动化共用 AgentDetailPage 的草稿、保存确认、角色编辑状态和错误处理，不生成第二套保存路径；配置开关与工作列表分别看草稿和保存值。保持 Work 独立可读。沿用 M2 平台及隔离资源。
- [worker] 组件测试、类型和构建、已有 55715 试用栈无写入验收，录制主路径。 [reviewer] 独立 change-code-review、frontend-experience-review 与 product-journey-review 合并或按代码/画面分组，检查实际可达性、草稿、权限与真实空态，不新增跨进程旅程或模型交互。暂不发布或归档。

### M3 设计审查决议

- R4-W1：work.ts 与 work-summaries.ts 确认服务端内部 main_only 映射到公开 catching_up。仅 online + main_execution 非 unknown 可展示主执行；主执行等待状态单列。子执行只含普通子执行与活跃 worker，排除维护、Dreaming。只在 current 且两个数非 null 时展示，不加总成工作或审批数；非 current 和 null 标示子执行未确认。错误不使用缓存冒充当前。
- R4-W2：概览与自动化均复用同一个 CronCard，完整 active/paused 可展开和取消，排除已结束；概览仍在已保存开启时读取，自动化始终允许查询当前计划。开关只在自动化。delta 修改现行插件、通道、事件和计划位置，旧 view 值与 Gmail oauth、reason、source_id 参数保留。
- R4-W3：能力、自动化和设置都是同一个编辑器，三页都提供完整保存与放弃，角色读取在三个编辑页保持可用，使用既有先角色后配置、失败停留与切换确认。其他页提供返回编辑入口。宽窄屏验证三个编辑页间切换、编辑后继续、离开取消；组件测试验证组合提交和离线限制，不写入 55715 试用数据。保留历史 Work 深链与未授权边界，验收原工作定位与事件回跳。

- R5 验收：组件覆盖主执行等待、catching_up 部分确认、子执行计数为 null 和离线；另用独立可写试用栈验证跨页保存，避免改动 55715。

- 实施前后端交叉核实补正：gateway/heartbeat-cron.md、dsh-integration/src/capability-state.ts 和 im-server/src/control-routes.ts 分别确认存在独立的已保存安排、启用工具和配置开关，活跃安排可阻止关闭，查询列表不依赖开关。自动化始终读取可确认的计划，避免以开关推断没有安排；心跳允许无事静默。

## M4 暂时锁定审批规则

- M4 依赖 M3。Web、共用桌面、原生 iOS 移除创建与编辑选择器及只服务该选项的查询。只读历史数据兼容。IM 统一管控创建和更新（含 PA 直接创建、PA 代建与代管）。新建 DSH 与从外部切回 DSH 均明确指定 codex，拒绝新选 cc。原 DSH 更新只接受省略、相同值，旧客户端空值不允许清掉显式策略。旧 cc 和跟随节点的助手保持原值。切出 DSH 清空不支持字段，外部显式 DSH 选项仍拒绝。保留旧指纹和已受理操作恢复。助手代管不再推荐修改该字段。
- 项目自动审批规则默认 codex，configuration.ts 将显式规则覆盖节点默认。不触及节点本地管理员配置、主模型和审批开关、不替换历史用户配置。保留 PA 编辑其他项。用户指定本轮跨端同一策略，iOS 仅对应表单，覆盖原 UI 豁免中这一项。
- [worker] 组件与配置 API 测试、Swift 构建，隔离站验证创建及不可更改，试用站仅替换前端。[reviewer] 独立代码、产品旅程和体验复审，核对 PA 代管输入说明与路由的 agent-context-review。无新增模型调用、无数据迁移。

### M4 入口和恢复补充
- R8-C1：更新代建 options 的 configuration_fields 与 defaults，不提供可选审批模式；代管保留旧值可读，更新工具说明与随包 nano-agent-creation / nano-agent-management 的例子和清空规则。隔离 daily 真实 PA 对话，检查实际工具输入、options 输出、后续代建与持久值；要求换 CC，确认未改变；相邻改名仍成功。保存原始轨迹供 agent-context-review 和 product-journey-review 独立核验。另以 API 确定性拒绝测试补充。
- R8-W1：补齐 iOS、网关 PA 和引擎切换契约，其他场景保留。
- R8-W2：旧操作先按原候选比对恢复，默认值和拒绝只作用于新写。DSH 切到外部时旧表单带回与存量相同的审批字段按旧规则清除，不把它误判为显式选择；新选非空仍拒绝。覆盖历史待确认、普通更新、两个方向引擎转换。

## M5 临时关闭单线程新建入口
- 依赖 M4，复用原单元。TypeScript 用共享产品开关，iOS 创建控件同样保留在关闭分支。隐藏整组模式选择。单线程底层契约、模式分支、历史值、配置编辑、运行与旧操作回放保留。Web 表单依旧提交 global。
- IM 新建验证在 agent-creation.ts 已有 pending 判断之后、新请求写入前；PA 创建 options 及 Skill 只推荐全局，代建在新 request_key 写入前也拒绝 single_thread。旧的本机助手注册和恢复不触发新建限制。Desktop 个人空间导入属于复制新建，在列表过滤并在 prepareSoloAgentClone 选择源后、任何副作用前拒绝单线程，不转换用户原有上下文。
- [worker] 入口、新建拒绝、原单线程更新和克隆测试，组件/Swift 验证。 [reviewer] 合并 M4 closure 及 M5 change-code-review、frontend-experience-review、product-journey-review 与 agent-context-review，真实隔离站核实创建入口、原 PA 代建正常运行和 options，单线程请求用可控 API 验证。无运行引擎或持久数据迁移。

### M5 兼容与验收补充
- 已受理包括 PA 的 pa_agent_creations 已冻结原 request_key 和 configuration_json、尚未建立配置 operation 的情况。PA 只在新建记录前检查，内部 operationId 由已登记记录提供，仍校验所有者、原参数、权限和幂等键。普通 HTTP 不允许提供该内部通行条件。已受理的原操作继续恢复。
- PA 对明确要求单线程的请求应告知暂不可用，不静默改为全局；真实合成对话验证本项及正常创建。桌面克隆只允许 Global，不复制源审批模式。

## M6 Web 新建页衔接详情
仅改共用 Web/桌面普通创建表单，基于 M5。参照本分支 AgentCover（山丘与用户选择的头像）、agent-home、agent-settings-fields 和现有头像选择器，宽屏有导航，窄屏单列。首屏封面内显示实时名字与可点选的头像样式颜色，使用本地 AvatarPreview，不读未创建的头像。先名字与 ID（空时可点按钮生成 agent- 加 UUID 前八位，非唯一性承诺，按原冲突处理），随后角色、签名、协作范围；节点选择始终可用，加载失败保留资料。模型含子任务策略与工作目录沿用现有控件和校验。能力、技能和工具用原生可展开区，保留挂载、计数/提示、联动和修改；保持提示词预览可用。底部沿用原提交和取消。无新请求、无审批和模式开关、无模型上下文改动、不改 iOS。设计依据为既有可运行概览和设置。
- 主实现验证组件、构建、真实宽窄屏与隔离创建，录屏；独立 change-code-review 和 frontend-experience-review / product-journey-review 复核组件与实际路径。无需迁移。
- 封面插画和预览脸仅作装饰，交互在可访问的内容槽，沿用可聚焦的样式与颜色按钮。ID 复用 randomUuid 兼容内网。提交及待确认期间禁用表单编辑，重试使用 mutation.variables 的原节点和原提交载荷，避免再次生成或改写。Global 成功按现有逻辑进入私聊，经头像/名字打开详情核对；私聊失败沿用详情提示。能力校验被拒时展开相应区域。

## M7 自动生成轻量 ID
范围为 M6 的两个 Web/桌面新建入口。去掉生成按钮，将始终可直接输入的 ID 放在名字下一行，弱化文本，保留标签、焦点、格式提示和错误。名字与拼音处理全部在本机。固定 tiny-pinyin 1.3.2（npm 前端子项目），有汉字才动态 import 本地构建分块。英文小写，分隔符归一为连字符，中文音节连写。纯符号、运行环境不支持时可手填，不生成随机 ID。以显示名和手填状态约束异步结果，切节点、能力刷新和待确认不能改写用户 ID。复用现有草稿、目录预览和校验。
自动建议以本次输入时可见的联系人缓存为依据，已占用依次加 -2、-3，避开新建路由 new。没有额外目录请求。服务端仍裁决唯一性；仅首次提交明确 agent_id already exists 时给自动值补数字供确认，不改手填值，不自动重发，不改已受理候选。不同错误走原逻辑。
主实施验证组件、打包体积、真实浏览器输入、创建路径和录屏。独立 change-code-review 与 frontend-experience-review / product-journey-review 校对。M6 其余证据保留。不改 IM、原生 iOS、模型上下文或协议，无迁移。
