# 原生 iOS 首发体验补齐设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: 83640e5411acd1a6375b8e1054ae9265913d9307，基线 de5964070，bugfix-955-ios-first-run-consistency
- review_mode: full
- mode_reason: Gate 2 首轮，核查 incident、设计、delta、M1 和原生验收安排。
- started_at: 2026-12-13T18:50:55+09:00
- completed_at: 2026-12-13T18:53:04+09:00
- duration: 129s

### Verdict

Issues Found · 0 CRITICAL / 1 WARNING

### Coverage 与证据

- 逐项对照首发审计 02 手机部分及 09–11。#734 后普通创建实际入口为 AgentsView.swift:139、SettingsNodesView.swift:185 和 NanoIMApp.swift:970 的 AgentCreateView。其 72–83 行将任意可用 CLI 计入内置就绪。PersonalAssistantSetup.swift:91–111、395–410 以任一就绪项放行且未全量校验跨电脑选择。AgentConfigView.swift:530–549 仅列可用项和当前项。统一目录选择、模型与推理强度校验，保留编辑原值、切换确认及 #734 草稿，符合三条路径。WorkerRuntimeCatalog.swift 已给出安装、登录及模型信息，ModelServiceModels.swift:617 的代理提示确需补电脑和路径。
- 架构上以原生纯逻辑连接两种既有目录，复用 AgentModels.swift:242 的切换清理，避免新建服务或重复执行探测。agent-signatures.ts:10–26、38–49 支持普通全局 dsh/claude 自动签名、手工清空及 PA 排除。953 的最终联调留到 M1。无模型可见契约、安装包或迁移变化，无需增加 Agent Context、部署或向后兼容工作。
- NanoIMApp.swift:803–814 当前按 soloMode 隐藏发现。IMAuthModels.swift:22–34 的团队投影与 identity.ts:279–299 的精简条件一致。ChatListView.swift:50 保留审批和管理权限。恢复请求与精简态的交叉见 R1-W1。
- im-usage-http.ts:5、21–25 和 usage.ts:125–153 已提供协商、团队所有者判定和管理看板。IMClient.swift:64–104 的本人写入会改变采集门禁和身份，另行编码团队写入、隔离重试和回显符合授权边界。无需与 954 共改服务。
- delta 对应 docs/specs/im/ios-client.md，按可观察结果约束，允许其他等效原生控件。归并按 design.md:28 同步限定现行 267、318、620 行的默认与隐藏条件，保留 398–402、584–594、611–630 行既有保护。M1 单组覆盖三个 incident 要求，与 953、954 代码范围无冲突。
- frontend-experience-review、product-journey-review 设计判断：沿用已有原生表单、本人统计区与审批 sheet，无新导航需要另做 HTML 原型。design.md:35–50 要求隔离 IM、真实模拟器双节点创建和编辑、团队切换及审批、授权操作、匹配截图和录像。可控目录限于节点输入，不能据此宣称真实上游推理通过。候选视觉、实际交互及请求结果待 M1，不在本轮宣称验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1**　design.md:20、24 的“保持已有请求的恢复语义”没有区分同键恢复与换电脑新键重建。团队邀请开启时以 team 创建 PA 并留下 pending，只有本人时关闭邀请、公开申请且无待审，再在原电脑继续。PersonalAssistantSetup.swift:34–60 仍会按原键回传绑定的 team。personal-agent.ts:625–628、647–651 对精简态显式权限先强制为 owner_only，后与绑定的 team 比较，恢复前即返回 409 collaboration_scope_conflict。直接改发私有同样冲突。请明确原键续办如何沿用服务记录、换机新建如何服从当前精简权限，并加入这一交叉回归。im-personal-http.ts:19–24 允许省略权限，同键续办可借此保留原绑定，不能对换机新键一律省略，以免私有请求在协作态被默认公开。

### Recommendations

- **R1-R1**　统计画面对照时核查团队说明能否让所有者分清团队人数等汇总与个人行为授权，并覆盖重开页面后 team_suspended 为真时的团队未保存提示及重试。usage-team.ts:27–28 在暂停时会同时返回 team_enabled=false，单看关闭外观无法判断保存状态。

### Author Resolutions

- R1-W1 accepted。personal-agent.ts 的 effectiveInputScope 在精简态重写任何显式档位，原键续办允许缺省。design.md 接口与数据流增加同键与换机区分及回归。
- R1-R1 accepted。团队暂停独立提示和重试，界面明确汇总范围与个人授权关系。

## Round 2

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: 49eafdb71a78c230b98c657dcdfc8c389c7d1f4c
- review_mode: closure
- mode_reason: 83640e541..49eafdb71 仅细化 design.md 的两项数据流并记录上一轮裁决与答复，需求、接口、范围和 M1 不变。
- retained_from: Round 1
- started_at: 2026-12-13T18:53:56+09:00
- completed_at: 2026-12-13T18:54:11+09:00
- duration: 15s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R1-W1 · Author Resolution accepted · **closed**。design.md:25 限定原节点原键续办省略协作档位。核对 personal-agent.ts:625–628、647–651、716，未传档位时不会触发冲突，继续使用原绑定。换机新键经 662–668、699–704 的新建分支，在精简态显式私有、协作态保留原私有，避免默认公开。已明确三种回归场景。
- R1-R1 · Author Resolution accepted · **closed**。design.md:26 将重开时的团队暂停、未保存提示及重试关闭和本人授权分开，并说明团队汇总不代替成员同意。与 usage-team.ts:27–44 暂停时关闭外观和保存后解除暂停的返回状态一致。
- 其余证据沿用第一轮。批准仅针对设计，真实模拟器画面、请求及连续操作仍按 M1 验收。

### Issues / Recommendations

无新增项。

### Author Resolutions

同意 R2 裁决。归档前将原有跨端范围表按 Nano 固定名称逐行展开，明确 iOS 走原生同步。无新增平台行为、依赖或验收范围，保留 R2 结论。

## Round 3

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: 4964898773a2bb663a73750059c1a8160c7d29dc，补充设计基线 3b987eb21
- review_mode: full
- mode_reason: 同一 unit 重开，用户改定自动签名资格并扩展 M1 退出条件。核查新旧需求、现有交付与并行服务依赖。
- started_at: 2026-12-13T20:02:52+09:00
- completed_at: 2026-12-13T20:04:06+09:00
- duration: 74s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- incident.md 补充决策明确替代按引擎筛选的旧规则。3b987eb21 与受审版间仅文档变化。普通创建从 AgentCreateView.swift:156、662–665 进入，换电脑在 691 行解析目录。已有助手在 AgentConfigView.swift:389–391 排除 PA，524、993、1116 行分别处理引擎选择、保留冲突草稿、版本化保存。两处复用 AgentSignatureField 和 AgentModels.swift:159–166 的资格判断。旧 dsh/claude 限制还会通过 214、245 行删除恢复自动意图，AgentContractsTests.swift:33–47 的旧断言需要随补充规则更新。
- 只以普通全局工作模式决定资格，覆盖内置、Codex、Claude Code、Antigravity、自定义 ACP，无需 API 检测、模型配置或引擎名单。AgentModels.swift:305–314 已区分新建缺省、编辑未动、显式恢复和手写含空串。保留单行 80 个 Unicode 标量校验、单线程只手写、PA 不显示不提交及私人介绍保护，避免仅改其他字段时重启自动。创建换机与编辑切换、冲突合并共用同一意图，不增加独立请求或草稿状态。
- 服务分工经实际路由核实。agent-creation.ts:283 和 control-routes.ts:591 均调用 control.ts:144 的旧限制，非 dsh/claude 提交 auto 在旧 IM 上会返回 422。design.md 的临时组合联调适用于这里，验证这类成功保存与重读须使用 953 更新后的 IM，并记录组合版本。旧 IM 上捕获请求只证明手机发出的选择。名字与 ROLE 触发、隔离推理、生成内容及密钥过滤由 953 验收。955 不改模型输入、提示词或执行链，不新增 Agent Context、兼容或部署任务。
- 原有三项行为复核 AgentModels.swift:522–559 的就绪及模型校验、NanoIMApp.swift:730、804、921 的团队投影、PersonalAssistantSetup.swift:53 起的续办逻辑和 IMClient.swift:99–104、UsageTelemetry.swift:17 的独立团队授权。此次调整不改变这些职责。既有 review.md 中按引擎划分签名的通过记录失效，不能代替补充验收。
- delta 对应 docs/specs/im/ios-client.md:624–630 的「创建和保存」，归并时仅替换签名适用条件，保留同场景 ID、工作区、保存及离开保护等约定。选择与结果独立于控件具体实现。M1 范围保持原生端，代码审查覆盖所有主引擎、草稿、冲突及请求。frontend-experience-review、product-journey-review 设计复核确认沿用现有输入与 AI 生成按钮，按既有层级无须重做原型。旧版和候选版同机型无 API 创建、编辑对照与关键录像能判断实际入口和状态变化。实际视觉、可操作性、提交和回显留给实施后审查。

### 历史问题闭环

R1-W1、R1-R1 已在 Round 2 核实关闭。补充设计不改 PA 续办及团队统计暂停语义，维持 closed。

### Issues / Recommendations

无新增项。

### Author Resolutions

R3 同意。已在隔离 IM 用纯 Codex 的全局创建请求复现旧版本 422。补充验收按 953 的服务版本分层记录，手机独立测试不替代跨端联调。

## Round 4

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: 4b1d06de3209a8c4ef3af6f42a7094e32da5e201，相对 b99717686
- review_mode: delta
- mode_reason: 此轮仅审查 M1 新增的 PA 提醒与主引擎菜单。基线至目标仅重开单元并补充 incident、design 和 iOS delta，未改权限、运行契约或统计。
- retained_from: Round 3，签名、统计及其他无关流程沿用既有证据。旧版菜单和风险提示的体验结论不沿用。
- started_at: 2026-12-13T23:30:55+09:00
- completed_at: 2026-12-13T23:32:20+09:00
- duration: 85s

### Verdict

Approved · 0 CRITICAL / 0 WARNING · 三态裁决为 pass。仅批准本轮设计，候选画面及操作留待实施后审查。

### Coverage 与证据

- **提醒和语言**。incident.md 追加原话要求风险可理解、推荐 LLM API、创建时非内置才提醒。personal-assistant.ts:39–41、493–503 按非 dsh 判断，含自定义 ACP。gateway/personal-agent.md:69–77、96–101 区分纯私有会话、转给本人团队公开或项目级助手以及对外回复。design.md:70–71 将简短风险放在创建或继续按钮之前，设置复用，详情保留受众和既有权限。中文和英文均须说明缺少额外检查、建议使用内置引擎，避免误称取消权限、保证安全或必须配置 API。普通助手与内置 PA 不加该提醒。未改变 Agent 输入或审核执行。
- **首次和恢复**。PersonalAssistantSetup.swift:21、53–85、386–409 已有 team 初始值、草稿和绑定优先级。原键续办按已有绑定，换机新键遵守当前团队限制，精简态新建私有。设计按有效范围提示，避免直接拿默认值解释私有新建。把提醒移到 166–174 行的公共提交位置，覆盖原 217–254 行跳过的绑定分支。PersonalAgentManagementView.swift:206 进入 personal 配置，AgentConfigView.swift:221、462–495、1110 保留独立两档、精简隐藏和放宽确认。外部提醒本身不增加确认或改变授权。
- **目录和交互**。普通创建 AgentCreateView.swift:457、普通和 PA 设置 AgentConfigView.swift:522 共用 RuntimePicker，PA 创建 PersonalAssistantSetup.swift:348–380 现有单独 Picker。AgentModels.swift:512–535 已提供内置可用性与外部 ready_for_main。共用菜单可移除重复筛选，保留自定义名称和选中项，未就绪选项显示原因并禁用。仅全不可用时直接给出所属电脑和恢复方法。保留原模型强度复核、失效保存组合、编辑禁用与切换确认。原键确认已有绑定不等同于允许新建不可用引擎。
- **契约和证据**。delta 对应 ios-client.md:391–402 及首次配置场景，补充了原因出现的位置，保留 PA 两档和既有风险覆盖。frontend-experience-review 与 product-journey-review 设计复核认可在既有原生菜单和按钮附近表达变化，无需新增原型。design.md:68–73 已安排真实模拟器基线对照、禁用与切换、创建及配置、回环 IM 保存，沿用既有录屏要求。受控节点只证明给定目录和响应条件下的客户端行为。

### 历史问题闭环

R1-W1 与 R1-R1 已于 Round 2 关闭。此次仅消费既有权限结果，不改变请求键、统计或旧裁决。

### Issues

无。

### Recommendations

- **R4-R1**　把“原键续办尊重现有绑定”具体纳入一条对照。PersonalAssistantSetup.swift:441、455–458 在全不可用时可能解析为 dsh 再发送 confirm_binding_id。personal-agent.ts:54、662–672 仍可能恢复已提交的外部引擎。复核此时按实际恢复的绑定展示提醒，普通新建继续按草稿判断。
- **R4-R2**　私有态中英短句可直接点明“转给你名下的团队公开或项目级助手”，避免被读成内置引擎也会额外检查两名纯私有助手间的转发。复核时一起看提交按钮和相邻权限说明。

### Author Resolutions

R4-R1 与 R4-R2 同意。绑定中已有的外部引擎仍可能在续办时生效，提示同时覆盖该情况及当前新建草稿外部选择，不修改引擎和范围的提交逻辑。私有时明确目标是自己名下团队公开或项目级助手，不暗示私有转私有也有额外检查。

## Round 5

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: 63aa06c766d015aea775f31e844d0b0810e98298，相对 072b7828c
- review_mode: delta
- mode_reason: 仅审查授权追加的单一统计选择。对整个原生统计链重新判断，其他 M1 流程未变。
- retained_from: Round 4，保留统计以外的判断。双开关、分别写入及相关重试不再作为验收规则。
- started_at: 2026-12-13T23:35:24+09:00
- completed_at: 2026-12-13T23:36:18+09:00
- duration: 54s

### Verdict

Approved · 0 CRITICAL / 0 WARNING · 三态裁决 pass，仅针对原生设计。954 服务与组合运行结果待 M1 验收。

### Coverage 与证据

- 用户确认一个开关涵盖本人及自建 IM 人数等汇总，不代成员授权。MeView.swift:406 为账号设置入口，UsageConsentSection.swift:14–51 的两个开关、独立重试和管理看板可拆分处理。design.md:77–81 保留一个默认关闭的“帮助改进 Crewden”，所有者选择前直接看到额外汇总范围、不含名单及不代成员同意。管理员有看板不代表有权授权团队。详情就近展开，不将所有者告知藏在详情里。无需增加首次引导、弹窗或其他团队写入。
- IMClient.swift:64–115 现有两条写入和合并路径。改为一次账号 PATCH，由服务确认适用范围，避免客户端串联两次保存。Session.swift:403–411 保留有效账号与登录代次检查、短超时和不刷新登录。NanoIMApp.swift:927–938 在前台刷新并从实际交互记录活动，IMClient.swift:118–134 依赖 UsageActivityGate。设计将开关与上报都限制在当前身份、接收方、策略、范围有效且结果一致时，暂停、部分失败及迟到结果不能恢复发送。相同范围可重试原意图，新增范围须先重新告知并取得选择。
- iOS delta 明确覆盖先前两处独立选择描述。归并时核对 ios-client.md:611–615 和 639–641，移除另行开启团队汇总的旧承诺，保留前台活跃、默认关闭及看板权限。usage-telemetry.md 的共享业务约束由 954 归并。无新增模型上下文、安装包或一次性迁移。
- frontend-experience-review 与 product-journey-review 设计复核。沿用既有原生设置区，单开关、相邻详情和身份差异有明确关系，无需新原型。M1 采用同状态前后截图、真实模拟器操作、组合 IM 保存与撤回、受控失败及重试，沿用关键旅程录制。旧双开关结果仅作改前基线。

### 954 依赖与验收边界

- 当前 im-usage-http.ts:5–6、21–24、61 的策略版本、范围和请求仍描述分开授权。usage.ts:125–145 中不带 team 的写入只修改本人。旧 IM 返回成功无法证明团队联动。按 design.md:77 在临时组合环境核准 954 最终范围表示、请求与响应、策略版本、Accept 约定及同步生成的原生校验产物，记录对应版本。
- 组合验证应能从一次 iOS 写入、服务重读及实测活动看出所有者开启及撤回覆盖两类，成员个人选择不变。服务清队列证据由 954 提供。确认管理员、成员、受限账号和未配置状态，旧个人选择不自动扩展。失败后本机暂停不等于服务已完成撤回，界面需能区分并重试。组合证据缺失时不能据单端测试宣称联动通过。

### 历史问题闭环

R1-R1 关于独立团队重试的交互已由本次授权取代，未保存提示与重试要求按统一选择继续验证。R4-R1、R4-R2 的 Author Resolutions 仅涉及 PA，未纳入本轮统计复审。

### Issues / Recommendations

无新增项。

### Author Resolutions

R5 同意。仅在与 954 同版本组合核对后评判所有者两类联动。955 不单独写入团队，不修改其他端的首次预选和安装逻辑。

## Round 6

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: d7b0e71346d8ea2ea412a5bd9abba5a69f2e817b
- review_mode: delta
- mode_reason: 现场发现后补充聊天列表 PA 的原生导航及统计回执边界。
- retained_from: Round 4、Round 5，菜单、风险提示与单一授权的其他判断不变。
- started_at: 2026-12-13T23:57:05+09:00
- completed_at: 2026-12-13T23:57:38+09:00
- duration: 33s

### Verdict

Approved · 0 CRITICAL / 0 WARNING · 三态裁决 pass，仅针对补充设计。

### Coverage 与证据

- .run955-pa/pa-debug.png 连续画面可见“工作节点与模型”展开后收起，未留住菜单。交付目录 pa/me-menu.png 可见同一表单勾选 Codex 并显示四个禁用项的原因。画面支持两入口表现差异，不能单独证明系统重建机制。NanoIMApp.swift:797–800、1229–1239 已有聊天导航与私聊路由，复用 PersonalAssistantSetup 符合 ios-client.md:315–319 的首次设置和恢复目标，无新增步骤、权限或客户端分支。
- 统计 delta 已删除相互冲突的独立开关表述。954 的 d7f86a563 在 im-usage-http.ts:61 收紧为单次账号选择，usage.ts:135–146 仅对开启校验接收方。关闭回执须确认当前账号适用范围均已关，展示新接收方不授予同意。未确认时 GET 不恢复发送，符合 Round 5。
- 历史问题无新增。补验时从聊天入口改名后展开，实际操作电脑与引擎菜单，核对取消和选择后展开状态与草稿，点“稍后”返回再进确认身份草稿。提交后核对进入对应私聊，返回列表显示已创建助手且不再回到设置页。统计补验失败后刷新与换接收方撤回。以上沿用 M1 实施验收。

### Issues / Recommendations

无新增项。

### Author Resolutions

R6 同意。保留原 DisclosureGroup 和“稍后”按钮。按界面实测记录菜单收起与再次打开的行为，不断言系统内部重建原因。

## Round 7

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: aadca9e5bdb81b50beda7b5545bc6e8324528d42
- review_mode: delta
- mode_reason: 仅补充原 PA 下发回执缺失时的条件提醒。
- retained_from: Round 4、Round 6，原权限、导航和续办写入不变。
- started_at: 2026-12-14T00:09:45+09:00
- completed_at: 2026-12-14T00:10:11+09:00
- duration: 26s

### Verdict

Approved · 0 CRITICAL / 0 WARNING · 三态裁决 pass，仅针对设计。

### Coverage 与证据

- personal-agent.ts:54–55、653–672 在缺少已提交配置时返回 dsh 占位，续办先恢复旧操作。pa-binding-recovery.test.ts:93–123、142–160 覆盖丢回执后 503、pending 与原绑定及私聊恢复。该测试未指定 Codex，不能替代本次实际引擎复验。
- R4-R1 延伸场景已纳入设计。与 953 的 b1596814f 中 personal-agent-privacy-note.tsx 的 pendingMainRuntime 一致，优先使用 creation 明确值，绑定只以外部引擎作确证。未知时复用提交前中英条件提醒，区分公开回复和私有转发，正常内置新建仍无提示，不新增确认或改写原请求。
- M1 复验须使原外部操作丢回执，重开时内置可用并默认选中，核对条件提醒、同键恢复后的绑定、实际引擎和私聊。沿用原生截图及 IM 收据。无新增问题或建议。

### Author Resolutions

R7 同意。隔离节点已记录 Codex 实际下发及丢失回执，IM 确认 503 后，重开为 dsh 占位且 creation 未给引擎。保留原数据库与受控回执，使用修正后客户端续办并比对绑定及会话。
