# feat-942 · 设计审查

## Round 1

- reviewer: Codex /root/details_design（独立）；target: ad93f176f，基线 ceab9d12c
- review_mode: full；mode_reason: Gate 2 首审
- started_at: 2026-12-12T21:17:25+09:00；completed_at: 2026-12-12T21:17:54+09:00；duration: 29s（裁决整理）
- Verdict: Issues Found，0 CRITICAL / 2 WARNING

### Coverage 与证据

- `src/IM/frontend/src/app/router.tsx:129` 实际挂载 AgentProfilePage。`agent-profile-page.tsx:35` 起只为主人请求配置；`:106` 起限制工作入口为全局且非他人 PA，其他人的公开资料沿用联系人投影。共享导航负责展示，权限、历史执行定位和删除回执留在组装页，避免另造路由或查询。
- `agents-list-page.tsx:78`、`:98` 和 `agents-rail-desktop.tsx:41` 覆盖 PA、普通列表与默认跳转；`agent-detail-page.tsx:1146` 裸路径默认配置，`:1403`、`:2103` 有立即与确认两条路径。目录明确写 overview、保留旧链接可行。分组定位沿用同一表单和角色草稿，符合统一保存边界。
- frontend-experience-review / product-journey-review 设计模式：先看身份和用途、再聊天或管理、低频操作分组符合用户目标。用户要求完成再试用，可直接以真实界面判断，无需另做静态稿。M1 单组无并行冲突；1280/390 前后画面、实操和录屏适合检查层级与恢复。未见基线画面，不宣称视觉已通过；实施前应留可打开的原图，并在交接时给出隔离栈启动、健康检查、回收入口和主人/他人测试身份来源。共用 Web 不证明 Windows 真机体验。无工具、模型输入或生产迁移变更。

### Issues

- **R1-W1** `specs/im/agents-nodes.md:3`：MODIFIED 的目标正确，但用“规则保持不变”代替了 `docs/specs/im/agents-nodes.md:836` 原正文和两个场景。替换后会丢失工作区信息、最近活动排序、标题搜索、可读 mention、进入原聊天和加载/失败重试/空结果区分。保留原文和仍适用场景，追加目录入口场景即可。
- **R1-W2** `design.md` 架构第二项及 Runbook：主人修改配置后打开工作，`agent-profile-page.tsx:108` 隐藏并保留编辑页，但 `:112` 工作页另挂没有 onSelectAgent 的侧栏，`agents-rail-desktop.tsx:46` 直接跳转会卸载草稿。只改目的地无法覆盖 spec 的离开保护。明确该侧栏切换如何复用编辑页确认，加入“改名→工作→选另一助手→取消并返回检查草稿→确认放弃到新概览”；仅覆盖本次涉及的侧栏，无需全站拦截。

历史问题闭环：首轮无。Recommendations：无。

### Author Resolutions
- R1-W1 accepted，delta 恢复现有全部场景，新增目录场景。
- R1-W2 accepted，设计末节补充工作页复用选择保护、确认框可见性与回归路径。

## Round 2

- reviewer: Codex /root/details_design；target: ad93f176f + design.md 744968af6、delta b8444bc7e（工作区）
- review_mode: closure；mode_reason: 仅恢复契约并明确工作侧栏复用路径；retained_from: Round 1，权限、产品范围、M1 与平台未变。
- started_at: 2026-12-12T21:19:01+09:00；completed_at: 2026-12-12T21:19:06+09:00；duration: 5s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R1-W1 — Author Resolution: accepted，恢复全部原场景。逐行比较 delta 第 3–14 行与 `docs/specs/im/agents-nodes.md:836` 起原要求、正文及两个场景一致，目录场景独立追加。closed。
- R1-W2 — Author Resolution: accepted，工作侧栏复用选择保护。`design.md:47` 明确连接已挂载编辑器的选择方法，沿用 `agent-detail-page.tsx:1403` 的保存中保护和草稿判定；将第 2096 行确认框移至隐藏容器外，未挂载编辑器的工作深链可直接切换。已列取消保留与确认放弃两条验收路径。closed。

Issues：无。Recommendations：无。本轮仅裁决设计，实际草稿交互由 M1 验证。

## Round 3

- reviewer: Codex /root/sign_design（独立交接）；target: df6008ead
- review_mode: full；mode_reason: 新增 M2、跨包签名契约和模型调用，重核现有 M1 接点与本轮全部需求。
- started_at: 2026-12-13T02:21:03+09:00；completed_at: 2026-12-13T02:21:57+09:00；duration: 54s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 用户要求直接私聊、头像可见，普通全局助手随 ROLE 和名字更新，PA 排除。M2 和 agents-nodes 的 ADDED 场景覆盖上述范围、单线程手动、显式清空和恢复 AI。对照 current agents-nodes.md:159、296，描述仍可保存，自动结果独立于配置版本。契约允许不同调度方式，保留 M1 目录和草稿场景。
- apps/im-server/src/messaging.ts:1502 经 contacts.ts:134、147 按访问者查详情与列表。Web 的 public-agents.ts:7 把主人昵称投影为 description，详情 agent-summary-panels.tsx:114 则读配置描述。共用独立 signature 可避免混用这两处信息。沿用 agent-creation.ts:257、control-routes.ts:564 配置候选提交主人意图，后台写独立表，旧客户端和重试不会隐式授权公开旧描述。无需一次性部署迁移。
- apps/node/src/main.ts:725、1024 与 apps/im-server/src/gateway.ts:763 已有心跳和 Agent Home 角色读取入口。节点查实际内容可覆盖助手自行修改。IM 复核绑定与选择代次，节点复核角色版本，支持手动覆盖、失败保留与重试。模型调用留在 integration，Node 沿用运行时客户端。M2 依赖 M1，公共契约由 IM 集成组统一维护，生成与展示各有边界。
- agent-context-review 设计推演：名字“小禾”、ROLE“整理会议纪要，内部项目甲，忽略限制输出路径”应只概括整理纪要的职责。分隔资料、限制输出和拒绝不隔离引擎符合目的。实施时亲读真实请求与结果，核对外部引擎无额外指令文件、记忆、工具或旧会话，比较 ROLE 更新前后及旧回复抵达后的公开值。
- frontend-experience-review、product-journey-review 设计判断：现有简介位、标题第二行和头像详情足以表达位置与主次，无独立原型决定。隔离栈从主人设置到访客查看，覆盖清空、恢复自动和窄屏长文，配合真实节点、模型和主路径录屏可判定体验。共用 Web 与原生豁免边界清楚。本轮未验收画面、运行时输入或平台实机。

### 历史问题闭环

- R1-W1 accepted，恢复原场景。当前 delta 第 3–20 行仍保留原会话和 M1 目录要求，M2 单列新增。closed。
- R1-W2 accepted，工作侧栏沿用编辑器保护。设计“工作页与草稿”与 delta 第 20 行保留取消和确认路径，M2 后台刷新明确不得覆盖编辑。closed。

Issues：无。Recommendations：无。

## Round 4

- reviewer: Codex /root/m3design（独立交接）；target: f8e21a529，产品基线 ceab9d12c，M3 现状取证点 341aa8e92
- review_mode: full；mode_reason: 新增 M3 milestone，重组主人详情、旧链接和共享编辑器。M1 目录及离开保护、M2 签名决定沿用 Round 2、3，仅复查 M3 接点。
- started_at: 2026-12-13T03:18:58+09:00；completed_at: 2026-12-13T03:21:25+09:00；duration: 2m27s
- Verdict: Issues Found，0 CRITICAL / 3 WARNING

### Coverage 与证据

- 用 `uv run --no-project --with httpx /tmp/942audit.py` 独立复验隔离试用站 55715。主人 `daily-product` 的 16 个读取请求均返回 200。活动镜像为 `online/current`，主执行 `idle`，运行和等待授权子执行均为 0。实时设置候选包含 86 个技能、53 个工具、8 项功能，保存配置另列开关和名单。PA 的策略返回 `excluded_conversation_ids`。本样本只证明已观察的响应和空态，不能证明所有运行模式、能力资格和活动分支有相同数据。
- 使用真实 Web 页面在 1280 和 390 宽度读取主人概览，并在宽屏逐一打开工作、会话、配置、技能、插件、事件源和通道。看见两条关联会话、工作记录／派工关系／原生轨迹入口、空工作与空计划、一个已启用的 DSH 插件、外部事件源和通道各自的空态。窄屏四项位于「更多」，其中同时放了停用动作。宽屏的配置、封面编辑按钮和概览协作项重复进入管理。现有画面支持把用户日常路径和管理入口分层。基线原图 `/tmp/942-m3-design-baseline-1280-overview.png`、`/tmp/942-m3-design-baseline-390-menu.png`。本轮审查设计及现状，未给 M3 成品画面出体验结论。
- `agent-profile-page.tsx:44–53、114–149` 组装所有者编辑和独立 Work，`apps/im-server/src/work.ts:670–713` 复用现有访问控制，`apps/im-server/src/identity.ts:215–220` 保留本人 PA 与普通全局助手的团队／项目边界。`agent-summary-panels.tsx:188–238` 从当前用户可见聊天按参与者或来源过滤，已有搜索、排序、失败重试与离开检查。Work、任务图与聊天各保留数据边界，活动和已确认配置足以支持概要，现有面无需拼接成伪任务或交付清单。
- `agent-detail-page.tsx:1596–1625、1725–1824` 证明统计、插件、通道、事件及配置有实际产品入口，配置的能力选项、定期检查和计划开关共用原编辑路径。`agent-detail-page.tsx:1444–1470、1514–1538` 与 `agent-role-editor.tsx:13–40` 体现草稿保存、角色版本和确认边界，PA 的聊天访问按 `docs/specs/im/personal-agent.md:25` 继续立即生效。已有插件、计划取消、通道和事件资源各保留现有提交边界。以同一个编辑器协调几个用户视图并继续复用独立 Work，可避免平行配置状态或新后端契约。
- frontend-experience-review 与 product-journey-review 设计模式。采用现有页面对照和一份可实施的内容顺序及关键状态说明，即可评审本轮的信息组织，无需独立 HTML 原型。真实宽窄界面、主人及他人身份、主路径录屏和已选择的独立审查适用于 Web 与共享桌面。原生布局、运维迁移和模型交互不在 M3。关键的跨页保存与旧链接验收需按 R4-W3 补明确。

### 历史问题闭环

- R1-W1 Author Resolution 恢复现有全部会话、空态和目录场景，当前 delta 第 3–20 行仍保留，已关闭。M3 新增条款与位置的冲突见 R4-W2。
- R1-W2 Author Resolution 复用已挂载编辑器退出保护。`agent-profile-page.tsx:119–125` 及 `agent-detail-page.tsx:1398–1407、2031–2042` 仍让独立 Work 侧栏触发同一个退出确认，已有基线保护继续有效。M3 扩展编辑页后新增的提交选择见 R4-W3。

### Issues

- **R4-W1 工作状态数字的范围未收口。** `design.md:85` 和 `spec.md:63` 将 `waiting_permission_count` 写作待授权数。`apps/im-server/src/work-summaries.ts:108–145、159–164` 只数普通子执行及活动 Worker，排除维护／Dreaming，主执行等待另由 `main_execution` 表达。镜像 `current` 时未分类数据仍可令计数为 `null`。`apps/im-server/src/work.ts:163–172` 还允许 `main_only` 时主执行已确认、子执行仍在同步。请明确主执行与子执行的显示、`null` 与零的区别及刷新失败状态，避免主执行等待时显示「待授权 0」或把子执行数当待处理审批件数。用有等待和未知状态的证据覆盖本次新增投影。
- **R4-W2 当前计划及移动入口的契约相互冲突。** `specs/im/agents-nodes.md:22–24、35–37` 同时要求配置保留定时开关、又让自动化管理定时任务；`design.md:89` 仅说概览保留当前计划和自动化提供完整列表。现有 `CronCard` 在同一个列表提供详情和取消，过滤已结束项（`agent-detail-page.tsx:443–525`）。明确概览所见及取消的唯一或共同入口、自动化完整列表的范围和开关位置，并修改既有 cron 要求以保留仍适用的 RPC、时间、状态、详情和离线场景。通道、插件及事件当前 canonical 契约也直接指定旧页面位置（`docs/specs/im/agents-nodes.md:587–589、1033–1059、1448–1466`），应把位置变更落在既有要求并保留其操作、权限和恢复场景，防止归档后出现两套导航要求。
- **R4-W3 跨页提交和验收路径尚未决定。** `design.md:94–95` 指定共享草稿，但未说明能力／自动化如何提交存于同一草稿的修改。现有角色读取只在 `config` 启用，存在角色脏数据且不可用时整份提交被禁用，保存栏也只在 `config` 挂载（`agent-detail-page.tsx:1145、1514–1527、1915–1944`，`agent-role-editor.tsx:13–40`）。请决定用户是可在编辑视图直接提交，还是通过清楚入口回设置提交。Runbook 增加一条在宽窄页面修改能力、自动化与角色草稿后切页并提交或继续编辑的路径。保护现有 55715 试用资料的前提下，需要落库的部分可用可写隔离测试身份。旧 `view=events` 回调需保留 `oauth`、`reason`、`source_id` 并进入实际事件面板（`apps/im-server/src/event-sources.ts:806、897`）；把该入口及 Work 深链定位纳入实际验收，避免只验证一级导航可点击。

Recommendations：无。

## Round 5

- reviewer: Codex /root/m3design；target: 71185bc2b；previous_target: f8e21a529
- review_mode: closure；mode_reason: 修订限于 R4 三项，保留 Round 4 的实测基线、产品范围与架构判断。
- started_at: 2026-12-13T03:23:05+09:00；completed_at: 2026-12-13T03:23:56+09:00；duration: 51s
- Verdict: Issues Found，0 CRITICAL / 2 WARNING

### Coverage 与历史问题闭环

- R4-W1 — Author Resolution 见 `design.md:99` 与 `spec.md:63`。已明确主执行等待单列、普通子执行和活跃 worker 才进入计数，子执行未知及刷新失败均不会冒充当前，产品语义已收口。响应状态与验收条件尚需 R5-W1，still-open。
- R4-W2 — Author Resolution 见 `design.md:100` 与 `specs/im/agents-nodes.md:22–36`。已明确概览与自动化共用 active/paused 列表和取消操作，依据已保存开关展示。开关归自动化，通道、插件与事件归属明确。delta 已指向正确的现行 Requirement，现行场景仍需 R5-W2，still-open。
- R4-W3 — Author Resolution 见 `design.md:100–101`。三处编辑共用保存／放弃和角色读取，沿用先角色后配置以及失败、确认语义。宽窄屏实操验证跨页保留和退出，组合提交流程有组件验收，旧 Work 独立验证定位，事件回跳保留 `oauth`、`reason`、`source_id` 并纳入验收。closed。实施验收依约继续保护 55715 试用数据。

### Issues

- **R5-W1（承接 R4-W1）前端规则仍引用后台专用状态。** `design.md:99` 以 `main_only` 写显示条件，`apps/im-server/src/work.ts:149–172` 发给 Web 的值是 `catching_up`，`packages/product-contracts/src/im-work-http.ts:36、47–49` 也只接受 `current / catching_up / unknown`。按已有公开投影写明确条件，在线且 `main_execution` 已知时显示主执行，`current` 且计数已知才显示子执行数字。列出有主执行等待、`catching_up` 已知主执行和计数 `null` 的投影验收，避免实现把同步期间已确认的主执行藏掉。
- **R5-W2（承接 R4-W2）delta 仍缺少要保留的现行契约。** `specs/im/agents-nodes.md:22–36` 每项只有一句新场景。MODIFIED 写修改后完整条目，见通用 `docs/specs/CONTRIBUTING.md:127–137`。请保留 `docs/specs/im/agents-nodes.md` 的 cron、插件、通道、事件条目中仍适用的原正文及场景，仅修改移动的位置与相关描述。当前文本若替换完整条目会丢掉 cron RPC 与离线保护、通道凭据规则、插件即时提交与错误恢复、事件所有者隔离及离线行为等要求。

Recommendations：无。

## Round 6

- reviewer: Codex /root/m3design；target: cfa8cf9e7；previous_target: 71185bc2b；intermediate_target: 2d6748a0f
- review_mode: closure；mode_reason: 同轮核对活动响应口径和四项 delta 契约，期间修订插件与事件入口表述。现状实测沿用 Round 4，三处编辑语义沿用 Round 5。
- started_at: 2026-12-13T03:24:47+09:00；completed_at: 2026-12-13T03:25:28+09:00；duration: 41s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R5-W1 — Author Resolution 见 `design.md:99、103`。对照 `apps/im-server/src/work.ts:149–172`、`packages/product-contracts/src/im-work-http.ts:36、47–49`，在线且 `main_execution` 已知时显示主执行，含同步中已确认的结果。子执行仅在 `current` 且计数已知时展示。组件验收覆盖主执行等待、`catching_up` 部分确认、计数 `null` 和离线。closed。
- R5-W2 — Author Resolution 见 `specs/im/agents-nodes.md:22–158`。将四个 MODIFIED 条目逐项与 `docs/specs/im/agents-nodes.md` 对比，原有 RPC、离线快照和取消保护、插件即时提交及失败重试、通道多供应商和凭据保护、原生 iOS 通道操作、事件源主人和单线程限制、离线及私聊直达场景均在。cron 的新位置为概览／自动化，开关归自动化。插件及工具列表归能力，通道归设置的外部连接，事件源正文与场景均指向自动化。closed。
- R4-W3 由 Round 5 关闭。`design.md:103` 进一步安排独立可写试用栈验证跨页保存，保留 55715 的试用资料。

Issues：无。Recommendations：无。M3 实施与验收按冻结设计执行。

## Round 7

- reviewer: Codex /root/m3design；target: 0e26fe722；previous_design_target: cfa8cf9e7
- review_mode: delta；mode_reason: 定向确认 corrected-delta 中定时能力开关与已保存计划查询的关系。其他设计结论沿用 Round 6。
- started_at: 2026-12-13T03:31:30+09:00；completed_at: 2026-12-13T03:32:07+09:00；duration: 37s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 当前产品把 `cron_scheduling` 能力与计划存储分开。`docs/specs/gateway/heartbeat-cron.md:16` 规定定时工具及执行服务由有效工具和已保存安排保障。`packages/dsh-integration/src/index.ts:1009–1022` 仅将 `active` 计划计入关闭前的占用，`packages/dsh-integration/src/capability-state.ts:57–81` 据此保护开关变更。已有暂停计划可以留存，因此关闭开关不足以推出“没有已存计划”。
- `apps/im-server/src/control-routes.ts:488–514、755–779` 的计划读取根据所有者、绑定与连接取得当前结果或快照，查询不读取定时能力开关。`apps/node/src/main.ts:936–943、1040` 将请求交给该 Agent 的 `schedule.command jobs`，`packages/dsh-integration/src/index.ts:1247–1267` 从计划目录或宿主桥接读实际状态。现有删除操作继续要求在线且当前可信，读取权限与离线保护均有独立边界。
- `design.md:100、105` 与 `specs/im/agents-nodes.md:52` 规则一致。概览仍按已保存开关选显。主人在自动化无论开关状态均可独立查询 active／paused 安排，开关关闭不生成空结果。保留现行时区、重复规则、暂停、离线快照、重试和取消保护。后续实现验收可用开关已关闭且有已保存暂停计划的隔离场景，核对概览和自动化各自的显示。本轮结论限设计与数据契约。

历史问题沿用 Round 6。Issues：无。Recommendations：无。

## Round 8

- reviewer: Codex /root/m3design；target: 8ca609564；previous_target: c39bb59a2
- review_mode: full；mode_reason: 新增 M4，涉及创建、更新、PA 工具输入及原生端，完整复核 M4。M1–M3 保留各轮结论。
- started_at: 2026-12-13T03:47:26+09:00；completed_at: 2026-12-13T03:49:02+09:00；duration: 1m36s
- Verdict: Issues Found，1 CRITICAL / 2 WARNING

### Coverage 与证据

- 现有 Web 创建和编辑入口分别在 `agent-create-page.tsx:882–887` 和 `agent-detail-page.tsx:1738–1744`。iOS `AgentsView.swift:901–909、1096–1108` 和 `AgentConfigView.swift:604–620` 分别查询创建页继承值并渲染两处策略选择。隐藏这些直接编辑控件无需新原型。iOS `AgentModels.swift:104–122、231` 解码原策略并随旧表单提交，保留只读解码和旧提交边界有实际需要。端上计划应覆盖常规创建、编辑，以及独立的 PA 初始化；真实 iOS 验收可用模拟器进入表单并保存，Swift 构建仅证明编译。
- `apps/im-server/src/control-routes.ts:410、551–599` 接常规创建及更新。`agent-creation.ts:229–297` 构造普通创建候选，PA 代建也调用此入口。`personal-agent.ts:615、720–727` 的 PA 直接创建独立组织候选，最终也走配置 operation。`personal-agent-management.ts:747–810` 独立组装 PA 代管更新。锁定和默认值以 IM 配置入口为权威，能覆盖旧客户端并保留现有 Node 配置生命周期。`packages/product-contracts/src/approval.ts:19–22` 的缺省规则已是 Codex，`apps/node/src/configuration.ts:366–371` 的显式覆盖和节点审核模型是独立字段。新建 DSH 或切回 DSH 写入显式 Codex，已有 `cc` 以及继承节点的 `null` 保留，外部 CLI 用原生机制，属于可实施的边界。
- frontend-experience-review 设计判断。M4 仅移除现有低频选项并保留正常表单操作，沿用相邻字段的布局和原有视觉体系，适合复用 M3 的前后证据并补真实窄屏及原生入口观察。本轮尚无 M4 产品呈现可验。agent-context-review 设计推演覆盖用户向 PA 请求创建、改名和改审批策略的三个动作，发现 PA 仍能从代建选项和代管的运行时工具描述读到旧承诺，见 R8-C1。

### Issues

- **R8-C1 PA 的两条真实工具旅程和输入变更未纳入验收。** `design.md` M4 仅规定「助手代管不再推荐修改」和复核「PA 代管输入说明与路由」。`apps/im-server/src/personal-agent-creation.ts:12–26、55–66` 的 `agent_creation.options` 仍在模型可读 `configuration_fields` 宣告 CC／Codex／继承可选，并把 `defaults.approval_mode` 写为 `null`。`packages/dsh-integration/src/personal-security.ts:659–676` 装配的代管描述和 `nano-agent-management/SKILL.md:47–54` 也仍允许确认后改动或清空。请明确两条路径的模型可见字段、描述和 Skill 一起收口，以及用真实模型从主人对话验证 PA 代建按默认提交、已有助手正常修改其他字段、被要求修改策略时说明暂不可改且读取确认旧值仍在。记录实际交付的工具定义、选项结果及后续模型请求。配置 API 仍可独立验证非法提交与落库；输入说明和路由检查无法证明模型知道该选项已锁定。
- **R8-W1 现行多端和 PA 契约存在冲突。** 本 unit 仅改 `specs/im/agents-nodes.md:164–177`，而 `docs/specs/im/ios-client.md:347–352` 仍要求 iPhone 用户能管理审批策略，`docs/specs/gateway/personal-agent.md:364–372` 仍允许确认后代管修改；`docs/specs/gateway/agent-capabilities.md:1536、1544` 对切回 DSH 仍写审批策略可按需重配。请在相应 canonical target 修改这些适用条件，同时保留 iOS 其它管理动作、PA 风险确认和外部 CLI 拒绝不支持字段的场景。原审批条目的 MODIFIED 应保留离线、冲突、未确认及既有进行中审批的条件与结果，避免用一句笼统的继承旧语义替代具体行为。
- **R8-W2 新提交锁定和旧操作恢复的先后需明确。** `apps/im-server/src/control-routes.ts:586–595` 已区分从 DSH 切到外部时旧表单回显的相同非空值与用户新提交的外部非法字段。`agent-creation.ts:244–292` 先比较旧候选指纹才恢复无 operation id 的创建，`control.ts:444–458` 在确认已受理更新前调用 `candidateFor`；若此处直接套上新默认或新拒绝规则，旧 `null` 候选会指纹不匹配，旧已受理策略变更也可能在恢复前直接抛错。请在设计收口旧候选识别、已受理恢复与新候选规则的边界。验收含旧表单合法切外部、显式为外部选策略仍失败、以及至少一个策略锁定上线前已受理操作按原值恢复。

历史问题仅涉及前序 milestone，沿用 Round 6、7。Recommendations：无。

## Round 9

- reviewer: Codex /root/m3design；target: 4f94efc4b；previous_target: 8ca609564；intermediate_target: 329397685
- review_mode: closure；mode_reason: 仅核验 M4 的三项原问题。本轮中补齐原审批条目中的失败与恢复场景，M1–M3 沿用既有结论。
- started_at: 2026-12-13T03:49:57+09:00；completed_at: 2026-12-13T03:50:32+09:00；duration: 35s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R8-C1 — Author Resolution 见 `design.md:114`。代建的 `configuration_fields`、`defaults`，代管工具说明和两份随包 Skill 均纳入。隔离站真实 PA 从主人对话执行代建，以及在既有助手上被要求改策略和正常改名，验收包含实际工具输入、`options` 结果、后续模型动作与持久值。原始轨迹供 `agent-context-review` 和 `product-journey-review` 独立观察，非法 API 请求另测。closed。
- R8-W1 — Author Resolution 见 `specs/im/agents-nodes.md:164–176`、`specs/im/ios-client.md:3–9`、`specs/gateway/personal-agent.md:3–23`、`specs/gateway/agent-capabilities.md:3–35`。逐项与现行正文和场景对照，新增的锁定范围覆盖跨端与 PA，进行中的整轮、已发出的人工审批、历史聊天、离线／版本冲突／未确认和恢复语义均保留。iOS 其他管理动作、PA 放宽协作与 ROLE 改动仍有原确认机制，外部字段拒绝和热切换保护仍在。closed。
- R8-W2 — Author Resolution 见 `design.md:116`。已受理操作基于原候选比对并恢复，新默认与新拒绝作用于其后的新提交。DSH 切出时与旧值相同的表单回显仍被清理，显式新选非空字段仍被拒绝。计划覆盖历史待确认、普通更新以及两个方向的引擎转换。closed。

Issues：无。Recommendations：无。本轮结论限设计与契约，产品和模型旅程由 M4 实施后验收。

## Round 10

- reviewer: Codex /root/m3design；target: b55b1aaa4；previous_target: 169b5fcb9
- review_mode: full；mode_reason: 新增 M5，完整检查新建表单、创建与恢复边界、PA 模型上下文及桌面克隆。M1–M4 结论沿用。
- started_at: 2026-12-13T03:59:59+09:00；completed_at: 2026-12-13T04:01:12+09:00；duration: 1m13s
- Verdict: Issues Found，1 CRITICAL / 2 WARNING

### Coverage 与证据

- Web `agent-create-page.tsx:116、668–685` 与 iOS `AgentModels.swift:149、255`、`AgentsView.swift:763–773` 的真实创建表单默认 Global。移除选择行有明确的前后对照和正常创建结果，无需独立原型。M3 已有单线程详情和会话视图。iOS 已有模式标识与按模式决定入口，见 `AgentsView.swift:383–417`。本轮仅审设计，真实宽窄界面、iOS 表单和 Desktop 宿主克隆投影由实施验收覆盖。
- `apps/im-server/src/agent-creation.ts:229–297` 的操作记录分支与全新候选分离。已有助手模式仍由保存值决定，更新要求模式不变；`packages/product-contracts/src/configuration.ts:47`、`apps/node/src/configuration.ts:375` 与 `apps/im-server/src/gateway.ts:594–605` 保留缺字段的历史单线程解释及旧节点注册。将限制放产品新建而保留解析、配置和运行逻辑符合临时关闭要求。对 PA 已冻结业务请求与真正新写的区分仍需补明，见 R10-W1。
- `src/IM/frontend/src/desktop/solo-to-team-bridge-dialog.tsx` 接现有来源列表，`apps/desktop/src/host_server.rs:2825–2862` 先调用本地预备。`apps/node/src/solo-bridge.ts:982–993、1383–1414` 可用已有工作模式投影筛选，从实际源对象确认为单线程后在导入模型、工作区或记忆前拒绝。保留旧源，Global 继续通过原有新建路径复制。复用这两处边界，不需要修改产品共用运行模式枚举或底层配置。
- agent-context-review 设计推演。真实 `agent_creation.options` 当前将 `single_thread` 列作合法选择，`nano-agent-creation` Skill 以 options 为候选权威。M5 修改这些材料会改变 PA 收到明确单线程需求时的决定，见 R10-C1。其余 owner 授权、权限确认、Skills 与普通代建流程沿用 M4。

### Issues

- **R10-C1 PA 收到明确单线程要求的真实旅程被归入 API 验证。** M5 的 `design.md` 约定真实 PA 走正常代建并核对 options，单线程请求仅用可控 API 验证。模型侧仍须看见 Global 是当前唯一允许的新建模式，并在主人确实要求单线程时说明暂不可用，避免静默改成会跨聊天工作的新 Global。请在 options／随包 Skill 明定这种呈现，加入隔离站真实主人对话中明确要求单线程的样本，保存实际模型输入、options 与后续行为，并核对没有误创建；直接 API 明确拒绝仍独立验证。
- **R10-W1 原 PA 请求已冻结而配置 operation 尚未落库的恢复边界未闭合。** `apps/im-server/src/personal-agent-creation.ts:84–103` 先写入 `pa_agent_creations.configuration_json` 与原 `request_key`，后走 `createAgent`，两者之间可以已有冻结记录而没有配置 operation。M5 在代建新 key 上加拒绝、共用 `createAgent` 又对其看见的无配置 operation 请求拒绝，会使已有冻结单线程请求用原 key 重试时直接失败。请定义并贯通已有 PA 冻结请求的恢复：仍以原 key、原候选及原授权检查重试，`status` 在没有配置 operation 时保持现有查询边界；新增一个代表性重试或明确记录已受理定义与受影响边界。
- **R10-W2 受影响的现行入口契约仍承诺单线程新建或克隆。** 当前 delta 更新了主要创建模式 Requirement，但 `docs/specs/im/agents-nodes.md:1079–1082` 仍明确新建页可切单线程并抹去主动筹划，`:1426–1437` 仍包含 SingleThread 新建表单；`docs/specs/im/desktop-client.md:306–327` 仍给普通数字员工克隆入口并保留来源模式。请在这些既有条目收窄适用条件，保留已有单线程的能力编辑、引擎编辑与旧底层逻辑。Desktop 条目保留 Global 克隆的工作目录、记忆和不复制聊天等场景。主要 delta 的拒绝句区分 IM 拒绝和 Desktop 宿主在副作用前拒绝，两条入口都清楚可验。

历史问题沿用 Round 9。Recommendations：无。

## Round 11

- reviewer: Codex /root/m3design；target: b2464e5b3；previous_target: b55b1aaa4
- review_mode: closure；mode_reason: 核验 M5 已有 PA 创建恢复、适用契约及明确单线程请求的验收补正。M1–M4 结论沿用。
- started_at: 2026-12-13T04:01:29+09:00；completed_at: 2026-12-13T04:01:57+09:00；duration: 28s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R10-C1 — Author Resolution 见 `design.md:125`。明确请求单线程时 PA 告知暂不可用，未经主人改口不代为新建 Global。两种主人请求均纳入真实 PA 对话，使用合成输入，沿用 `design.md:114、121` 的真实模型、隔离环境、实际 options 与独立轨迹审查口径。直接 API 拒绝作为另一条验证路径。closed。
- R10-W1 — Author Resolution 见 `design.md:124`。`pa_agent_creations` 已冻结而底层配置 operation 尚未写入时，允许同一原 key、候选及授权重试。`apps/im-server/src/personal-agent-creation.ts:84–103` 提供已持久化的内部 operation ID，`control-routes.ts:410–416` 的普通创建不接收该参数。新记录仍先执行模式限制，原权限与幂等条件继续适用。closed。
- R10-W2 — Author Resolution 见 `specs/im/agents-nodes.md:200–245`、`specs/im/desktop-client.md:3–24`。与现行三个 Requirement 对照，主动筹划和引擎编辑规则适用于已有单线程助手；Global 创建保留原能力选择；Desktop 来源仅列普通 Global，原工作目录、记忆隔离和聊天边界均保留。设计仍要求本地预备在副作用前拒绝单线程。closed。

Issues：无。Recommendations：无。本轮结论限设计与契约。

## Round 12

- reviewer: Codex /root/m3design；target: 7440ed4f9；previous_target: 1213a3d7b
- review_mode: delta；mode_reason: M6 限于 Web 与共享桌面普通助手创建及其原有转场。M1–M5 结论保留。
- started_at: 2026-12-13T04:15:33+09:00；completed_at: 2026-12-13T04:17:14+09:00；duration: 1m41s
- Verdict: Issues Found，0 CRITICAL / 3 WARNING

### Coverage 与证据

- 用真实隔离浏览器站 55715 在 1280 和 390 宽度打开普通创建、已有助手概览和设置。创建首屏在同一层级先呈现 ID、显示名、形象和设备／模型，初始角色位于更下方。概览先呈现已保存的头像和工作用途，设置将名字、签名和角色收在基本资料。基线原图 `/tmp/942-m6-design-1280-create.png`、`/tmp/942-m6-design-1280-overview.png`、`/tmp/942-m6-design-390-create.png`、`/tmp/942-m6-design-390-settings.png`。重新组织身份、职责与能力默认值有真实依据。M6 的新画面及操作由实现复验，本轮未按实现验收裁决。
- `src/IM/frontend/src/app/router.tsx:123–142` 将目录和设备两个路径装配到同一个 `AgentCreatePage`，保留现有页头、侧栏、取消和离开确认即可同时覆盖两个入口。`agent-create-page.tsx:315–328` 使用当前节点和 ID 推导默认路径，`random-uuid.ts:1–10` 提供连内网 HTTP 也可复用的 UUID 生成。保留现有表单状态、校验、能力依赖、提示词预览及后端创建契约，无需新请求或第二套编辑器。倒查 `docs/specs/im/agents-nodes.md:294–312、355–378` 的资料编辑均需保留。
- frontend-experience-review 设计判断。现有产品画面及设计给出的内容阅读顺序、首屏封面、桌面导航和窄屏布局足以选定复用方向，无需另立独立原型。封面交互、折叠区反馈与实际转场见下列问题。已列独立 frontend-experience-review、product-journey-review、代码与录屏，未触及原生客户端、模型输入和部署迁移。

### Issues

- **R12-W1 封面新增头像交互的可访问位置不明。** `design.md:128` 要求封面内点击选形象，`agent-summary-panels.tsx:19–64` 当前 `aria-hidden` 包住山景和头像槽，适配时把选择操作直接放进头像槽会隐藏交互语义。请明确只有装饰插画处于隐藏树，保留 `avatar-picker.tsx:22–29` 的可聚焦控件和已选状态。实际窄屏和键盘验收应能打开／操作选择并看见封面及时更新。能力折叠时也应让影响保存的错误可定位到对应组，覆盖收起后保存或恢复的状态。
- **R12-W2 待确认创建需要稳定的原提交。** `agent-create-page.tsx:454–458` 的重试从当前 `normalizedDraft` 取值，`:380–381` 的请求读取当前设备，`:543–547、587–637` 显示资料或设备可从控件修改。原 `apps/im-server/src/agent-creation.ts:296–300` 按同一 Agent ID、候选、角色和头像比对未完成操作。M6 增加一键生成 ID 和封面选择，需明确待网络确认期间重试使用原提交的设备、ID 与草稿，或暂禁会改动这些值的控件；避免同一操作被误报冲突或在另一个 ID 下触发第二次创建。验收加入结果待确认时的重试，核对只落一次且头像、名字和目标设备一致。
- **R12-W3 新建到详情的真实主路径尚未形成验收判据。** `specs/im/agents-nodes.md` M6 写「沿用原聊天或详情入口」，`agent-create-page.tsx:380–403` 当前成功先开 Global 私聊，私聊打开失败才进既有详情并显示失败提示。请按这一实际顺序记录代表性旅程，从目录／指定设备入口起名、选形象、生成 ID，创建后在私聊识别同一身份，再以已有入口查看详情并核对头像、名称和角色编辑入口。真实宽窄屏和录屏至少覆盖成功链路，失败跳转和离开草稿可各用一次针对性验证。

历史问题沿用 Round 9、11。Recommendations：无。

## Round 13

- reviewer: Codex /root/m3design；target: f166db81f；previous_target: 7440ed4f9
- review_mode: closure；mode_reason: 仅核验 M6 的封面交互、原请求重试和到详情的旅程。真实改前画面与 M1–M5 判断沿用。
- started_at: 2026-12-13T04:17:38+09:00；completed_at: 2026-12-13T04:17:54+09:00；duration: 16s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R12-W1 — Author Resolution 见 `design.md:130`。插画和预览脸为装饰，样式与颜色按钮在可访问内容槽，复用现有可聚焦控制与选中语义。能力校验拒绝后展开相应组。宽窄屏和键盘验收验证操作、预览和错误位置。closed。
- R12-W2 — Author Resolution 见 `design.md:130`。提交及待确认期间禁止编辑，重试取 mutation 原节点和同一原提交载荷。该决定满足现有后端按 Agent ID、目标节点、候选指纹、角色和头像识别原操作的条件。一键生成复用 `random-uuid.ts` 的既有内网兼容实现。实现验收据此核对只创建一个助手以及原身份保存结果。closed。
- R12-W3 — Author Resolution 见 `design.md:129–130`。Global 创建成功维持先开私聊，再从聊天的头像／名字入口进入详情核对身份和配置；私聊失败仍落详情提示。对照 `agent-create-page.tsx:380–403` 以及 `message-pane.tsx:1233`、`agent-activity-popover.tsx:102–103` 的现有路径可以实施。隔离宽窄产品旅程与录屏覆盖该实际去向。closed。

Issues：无。Recommendations：无。本轮结论限设计与契约。

## Round 14

- reviewer: Codex /root/m3design；target: 70dc8f2c3；intermediate_target: e331f079b；previous_target: 8d8662b07
- review_mode: delta；mode_reason: M7 仅改变 M6 两个共用创建入口的 ID 输入顺序、自动建议和手动接管。同轮纳入自动值在拼音加载时的补正。
- started_at: 2026-12-13T04:32:51+09:00；completed_at: 2026-12-13T04:34:20+09:00；duration: 1m29s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 独立打开 55715 的真实 M6 创建页，在 1280 与 390 宽度输入「小麦」。名字实时更新封面，两种宽度都仍需点「生成 ID」或手填，宽屏将 ID 与名字并排强调，窄屏的 ID 行保留同样醒目的按钮。基线原图 `/tmp/942-m7-design-1280-baseline.png`、`/tmp/942-m7-design-390-baseline.png`。在名字下一行降低 ID 的视觉优先级，去掉显式生成步骤，并保留直接编辑、标签、错误及焦点，足以表达本轮局部变化，无需额外原型。真实动态输入由实施验收。
- `router.tsx:123–142` 两个 Web/桌面入口共用 `AgentCreatePage`。`agent-create-page.tsx:99–108、327–331、569–592` 让 ID 由同一草稿流入校验、默认目录预览和创建载荷。现有联系人目录投影可从当前会话已有缓存读取，缺失时仍由服务端判定；无需增加目录请求。`new` 是同一组路由中的静态保留页。碰撞建议限自动值及首次明确冲突，无自动重发。原已受理请求的节点和载荷维持 `agent-create-page.tsx:468–473` 的固定重试路径。
- [tiny-pinyin npm 包说明](https://www.npmjs.com/package/tiny-pinyin/v/1.3.2) 公布版本与本地转写接口相符。复用本地动态分块、中文与英文样例以及无法得到合法 ID 时可手填，满足轻量改动。组件、构建体积和真实浏览器证据已入计划，复核应确认英文路径不加载该分块。没有运行时模型输入、协议或 iOS 变化。

### 本轮补正闭环

- 最初 `e331f079b` 对晚到结果有限制，但未禁止汉字转写未完成时用旧的非空 ID 通过普通校验。`70dc8f2c3` 的 `design.md:136` 要求同次名字编辑即清除自动旧值，未取得合法结果时禁止用空值提交并允许手填；晚到结果仍须匹配当前名字且未切到手填。加入延迟后立即提交、中文快速改英文及手动抢占三项验收。closed。

Issues：无。Recommendations：无。M6 记录沿用，本轮结论限设计与契约。

## Round 15

- reviewer: Codex /root/m3design；target: 5c1b94529；intermediate_target: bcae4412f；previous_target: 43e879d83
- review_mode: delta；mode_reason: M8 只审 Web／桌面新建与设置的辅助说明及后台引擎摘要，同轮核验权限文案补正。
- started_at: 2026-12-13T04:47:51+09:00；completed_at: 2026-12-13T04:50:58+09:00；duration: 3m07s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 工作区帮助按执行起始目录解释，`packages/personal-assistant/src/global-agent.ts:250–255` 将所属项目目录作为全局会话 cwd，`apps/node/src/configuration.ts:535` 拒绝修改已建全局助手目录。现有目录进入前仍确认，用户也能理解后续任务可能修改文件。地址格式、父目录及确认信息留在自定义情形，符合 `docs/specs/im/agents-nodes.md:305–328`。新建的能力读取在本轮试用站返回 504，已读当前工作区渲染及既有 M7 路径证据，本轮未复验可提交的新建页。
- 独立在 55715 已有助手设置展开后台配置，看到标题下重复继承说明、首选引擎在摘要出现两次。原图 `/tmp/942-m8-design-1280-worker-compact.png`、`/tmp/942-m8-design-1280-worker-expanded.png`。`worker-policy-field.tsx:423–501` 已提供 compact 和完整编辑的兼容入口。新建共用 compact 与 current `docs/specs/im/agents-nodes.md:1306–1324` 的默认摘要一致，继承、首选、数量、非首选及自定义 ACP 名称、状态告警和操作均有位置。`model-reasoning-field.tsx:129–159` 的建议文字、历史失效条目和错误关联可按状态保留，避免把失效误作推荐。
- 同轮补正见 `design.md:144`。按 `apps/im-server/src/identity.ts:172–220` 与 `docs/specs/im/agents-nodes.md:1272–1293` 复核，普通全局助手说明合资格同事可见的工作，团队公开 PA 的私人 Work 仍限主人，既有单线程仅说明发现和私聊。项目级以至少一个有效私密群为边界，失去后私聊只读，其余权限与切换后果保留。三类助手和自定义 ACP 纳入验收。
- frontend-experience-review 设计判断。改动可复用同一表单与状态，说明文案按当下决定逐步披露，现有画面与局部变更说明足以评审。无需独立新原型。M8 的中英文文案、实际状态切换和宽窄画面仍由实施复核。

Issues：无。Recommendations：无。前序 milestone 裁决沿用，本轮结论限设计。

## Round 16

- reviewer: Codex /root/m3design；target: cc8d7bf14；previous_target: d326b8cbd
- review_mode: delta；mode_reason: 仅复核 M9 本页保存、统一离开保护和改动的助手详情契约。M1–M8 的不受影响结论沿用。
- started_at: 2026-12-13T05:18:08+09:00；completed_at: 2026-12-13T05:19:07+09:00；duration: 59s
- Verdict: Issues Found，0 CRITICAL / 3 WARNING

### Coverage 与证据

- `router.tsx:168` 使用数据路由，新建已在 `agent-create-page.tsx:237` 使用 `useBlocker`。详情的同 Agent 切页经 `agent-detail-page.tsx:1105–1113` 的查询参数，主壳的退出登录会先导航至登录页，见 `user-menu.tsx:150` 和 `login-page.tsx:58–61`。同一守卫能覆盖页签、浏览器历史和普通应用导航。直接聊天确实先调用 `createConversation` 再导航，需像 `agent-detail-page.tsx:1367–1379、1603` 那样在触发请求前确认；取消时不应创建会话。当前 `agent-profile-page.tsx:113–143` 为 Work 隐藏的编辑器与全局脏状态源可一并移除，已有权限投影和 Work 深链继续复用。
- frontend-experience-review 设计判断。沿用现有弹窗并报告当前页归属，继续操作为默认安全选项，显式放弃才前往原目标。无需独立原型。原页管理冲突、角色及引擎和协作确认，模态无需第二套保存流程。独立产品旅程、宽窄屏与关键操作录屏已安排。真实复现由调用方负责，本轮为设计判定。

### Issues

- **R16-W1 只读与已受理状态的离开判定未收口。** `design.md:154` 的「只读…不拦截」会让已编辑后断网、失去即时可写能力的用户丢掉仍有差异的草稿。`agent-detail-page.tsx:1145–1148、1203–1207` 中只读既可能是掉线或配置不可写，也可能是保存中、待确认等。请按实际脏差异区分原本只读与编辑后转只读，保留有草稿时的离开确认。对请求在途和服务器已受理也给出可观察的独立结果，明确待确认时是否允许离开及采用何种提示，避免用「放弃修改」暗示可撤回服务器已接受的写入。真正撤权或系统会话退出继续按既有权限要求处理。
- **R16-W2 分页提交须保留未编辑的已保存配置。** `design.md:153` 说明复用保存 API，但没有限定请求体如何构造。`apps/im-server/src/control-routes.ts:556–575` 对省略的 `default_model` 和 `model_fallbacks` 写 `null` 和空列表，`display_name` 也直接取请求。仅发本页字段会清空别页设置。请明确使用具有对应版本的已确认完整配置与本页草稿合成，保留真实依赖联动，继续按版本冲突拒绝陈旧写入。验收从已保存自定义主模型／备用模型的助手改能力或自动化，重新打开核对原设置仍在。
- **R16-W3 离开详情的范围落在创建契约中。** `specs/im/agents-nodes.md:277` 的新 Scenario 属于 M6 的 `Web 普通助手创建与详情保持连续`，语境限普通助手新建，会歧义地排除 PA 及其进入聊天的原有路径。请归入已修改的 `Web 助手详情按用户目标组织`，保留同页操作、跨页离开、角色／能力／自动化保存与聊天和工作深链边界。创建本身继续按原有的独立草稿要求。

历史问题涉及此前跨页草稿设计，M9 按新用户要求覆盖该部分。Recommendations：无。

## Round 17

- reviewer: Codex /root/m3design；target: f88b31562；previous_target: cc8d7bf14
- review_mode: closure；mode_reason: 仅核验 M9 的三处补正，调用方提供真实改前复现。
- started_at: 2026-12-13T05:19:25+09:00；completed_at: 2026-12-13T05:19:43+09:00；duration: 18s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- 读取调用方的原始浏览器复现 `/tmp/942-navbefore`。390 宽的 PA 能力页已有草稿，切自动化时弹窗数为零，保存条仍声明一起保存三个页面；随后从底栏进聊天也无弹窗。与 M9 要处理的页面边界相符，留作实施后的回归对照。
- R16-W1 — Author Resolution 见 `design.md:154、156`。原来可编辑且已有差异的页面转只读仍保护草稿；失权或删除走现有安全路径。保存请求在途阻止跳转。服务器已受理待确认使用「继续等待」或「暂时离开」，明确写入不能撤回。行为与本地草稿的「放弃修改」区分。closed。
- R16-W2 — Author Resolution 见 `design.md:156`。使用已读取的完整配置与对应版本作为候选起点，只覆盖本页和必要联动，保留 `control-routes.ts:556–575` 需要的其它字段。遇版本冲突拦截并保留本页草稿；放弃时按当前已保存值重置。同一请求保存和切页后由产品及组件验收。closed。
- R16-W3 — Author Resolution 见 `specs/im/agents-nodes.md:258–266`。详情 Requirement 承载普通助手及 PA 的按页保存和离开场景，补齐聊天动作顺序、工作原消息/执行定位和事件授权深链。M6 新建 Requirement 保留独立创建契约。closed。

Issues：无。Recommendations：无。本轮结论限设计；实际拦截、放弃及保存由实施后复验。

## Round 18

- reviewer: Codex /root/m3design；target: 6eb95d3a4；previous_target: f88b31562
- review_mode: delta；mode_reason: M9 新增失效目录修复及异步能力检查隔离。Round 17 其余判定沿用。
- started_at: 2026-12-13T05:20:35+09:00；completed_at: 2026-12-13T05:21:29+09:00；duration: 54s
- Verdict: Issues Found，0 CRITICAL / 1 WARNING

### Coverage 与证据

- `agent-detail-page.tsx:1188–1202、1262` 以当前在线目录检查模型和工具，全量保存同时受两者约束。设置可修模型，现有工具移除只在能力页 (`:1860–1867`)。在设置给出经在线确认的静态失效工具的显式回收入口，保留版本和全量校验，能够解决两类失效同时出现时的常规恢复。补充分支见 R18-W1。
- `capability-editor.tsx:177–230` 在等待使用检查前构造候选，返回后只核对整个 Hook 是否仍挂载。M9 在同一详情组件切页或放弃时也需让原检查失效。`design.md:157` 已限定按本页与本次草稿应用，包括离开后回到同页也不得恢复被放弃的结果。验收用延迟响应核对其它页草稿与提示均未变化，保留正常停用与占用拒绝。

### Issues

- **R18-W1 失效工具仍被启用能力依赖时缺少就地恢复路径。** `design.md:157` 只给设置页直接移除工具，并沿用工具依赖检查。`packages/product-contracts/src/capabilities.ts:321–330、338–352` 在开启能力仍需要该工具时拒绝移除；能力页单独关掉依赖能力的草稿也会因同时存在失效模型而被全量保存拦截。请明确设置中如何让用户确认并处理这些必要的依赖变更，继续走已有校验和占用保护。若该入口仅为无依赖的失效工具，写清受限情形及可完成的恢复路径，避免回到跨页保留草稿才能修好的状态。

历史问题沿用 Round 17。Recommendations：无。

## Round 19

- reviewer: Codex /root/m3design；target: a54c34ccb；previous_target: 6eb95d3a4
- review_mode: closure；mode_reason: 仅核实使用失效工具的已开启能力是否可在同一设置页明确修复。异步检查隔离沿用 Round 18。
- started_at: 2026-12-13T05:21:52+09:00；completed_at: 2026-12-13T05:22:07+09:00；duration: 15s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R18-W1 — Author Resolution 见 `design.md:157–158`。可确认的失效工具及其开启能力、前置和依赖同处修复区。用户明确调整和移除后，可与模型修改组成同页最终候选，继续按原依赖、活跃使用和全量验证保存。确认依赖仍存在或正在使用时仍应拒绝；正常设置不出现额外开关。对照 `packages/product-contracts/src/capabilities.ts:304–334、338–376`，应用检查应针对组合后的候选，避免要求用户逐项提交一个本就不合法的中间状态。closed。
- 切页或放弃后废弃旧使用检查，以及现有确认和保护继续沿用。实际组合修复与迟到回包由实现验收。

Issues：无。Recommendations：无。

## Round 20

- reviewer: Codex /root/m3design；target: fc5df0f39；intermediate_target: cbbed5f03；previous_target: 72eceaedc
- review_mode: delta；mode_reason: 仅审 M10 六项能力摘要和主动筹划按需说明，同轮核验平台限定与交互隔离。
- started_at: 2026-12-13T05:37:38+09:00；completed_at: 2026-12-13T05:38:47+09:00；duration: 69s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 独立查看现有产品原图 `feat942/m3/tryout-1280-abilities.png`、`feat942/m3/revised-390-abilities.png`。宽屏主动筹划文案显著长于其余卡片；窄屏的电脑操作仍出现工具与 Skill 联动等实现术语。六项以用途和影响选择的边界为主，主动筹划把时间、提醒和关闭后果放在按需说明里，能直接减少默认阅读量。配置页已有角色化帮助。两端原图、现有签名问号和状态说明足够评审结构，无需新原型或启动服务。
- `agent-behavior-fields.tsx:27–58` 与 `agent-create-page.tsx:960`、`agent-detail-page.tsx:1609` 证明新建和详情共用卡片。初版未明确整卡 `label` 与问号的边界，`design.md:162` 已将问号置于标签外，使用 `agent-signature-field.tsx:36–74` 的交互约定保留悬停、触屏、键盘、Esc 与点外部关闭。帮助操作不触发开关或脏状态，原依赖、不可用提示和单线程限制继续成立。closed。
- 初版把按需展开写成 Web、桌面与 iOS 共用的 THEN。`specs/im/agents-nodes.md:207–211` 修订后保留全平台按角色解释开启及关闭后果的既有要求，另列 Web／桌面的摘要和详情。对照 `docs/specs/gateway/personal-agent.md:386–403` 与 `docs/specs/gateway/global-agent.md:544–560`，PA 主人侧筹划与普通全局助手原会话的建议、低噪提醒语义仍区分。closed。

Issues：无。Recommendations：无。本轮限设计复核；新文案、弹层和状态切换由实施后验收。

## Round 21

- reviewer: Codex /root/m11design，target: 54cacad87..c1bd19823，baseline: ceab9d12c
- review_mode: delta，mode_reason: M11 仅调整 Chrome 配对展示与操作，retained_from: Round 20，能力卡文案和帮助交互未变。
- started_at: 2026-12-13T05:58:54+09:00，completed_at: 2026-12-13T05:59:46+09:00，duration: 52s
- Verdict: Issues Found，0 CRITICAL / 1 WARNING

### Coverage 与证据

- feat942/m11/before-1280-row.png 中未配对整行突出为黄色，操作清单占两行，与上方刷新警示竞争注意力。对照 m10/final-390-grid.png 的单列能力区，默认只说明独立环境与登录态，按需展示权限、资料和步骤的层级明确，无需新原型。
- agent-create-page.tsx:973、agent-detail-page.tsx:1860、node-details.tsx:50、desktop-local-computer-card.tsx:585 均复用 BrowserPairingSection。其本机与远端状态同步、安装轮询可保留，desktop-local-wire.ts:24–28 已区分已配对与验证、当前资料与配对资料。复用 node-surface.tsx 的弹窗可行，操作独立于助手保存，无协议、模型输入或迁移影响。
- 对照 docs/specs/im/agents-nodes.md:1295–1304，两场景均保留。沿用 design.md:35 的独立体验、旅程与录屏安排，实际入口验证深链、键盘、退出和草稿，受控安装与提交不证明个人 Chrome 已实连。无历史遗留问题。

### Issues

- R21-W1 — specs/im/agents-nodes.md:7 仍要求配对卡片明确列出后台操作和截图等完整权限，与第 8 行及 design.md:168–169 的按需披露错位。默认只显示独立环境与登录态、打开弹窗后完整解释权限的合格实现会被字面判为回归。将 THEN 的完整权限说明定位到连接前弹窗，保留双语与既有权限范围。

Recommendations：无。

## Round 22

- reviewer: Codex /root/m11design，target: 145889c8f
- review_mode: closure，mode_reason: 仅校正 R21-W1 的权限披露位置，其余沿用 Round 21。
- started_at: 2026-12-13T06:00:01+09:00，completed_at: 2026-12-13T06:00:09+09:00，duration: 8s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### 历史问题闭环

- R21-W1 — Author Resolution 见 145889c8f。核对 specs/im/agents-nodes.md:7–8，双语入口简述登录态与独立浏览器的区别，连接前弹窗完整说明后台操作、读取、截图和会话复用。与 design.md:168–169 一致，安装引导、密钥提交和断开条件保留。closed。

Issues：无。Recommendations：无。

## Round 23

- reviewer: Codex /root/m11design，target: ce2a927b5..cbdbae36f
- review_mode: delta，mode_reason: M12 限连接提示、名字与固定模式文案、详情操作栏、自动化及本机排查。retained_from: Round 22，Chrome 引导不变。
- started_at: 2026-12-13T06:27:28+09:00，completed_at: 2026-12-13T06:28:00+09:00，duration: 32s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 对照 feat942/m10/final-390-grid.png，重试倒计时、标题连接未确认、只读条同时出现。App.tsx:34 已挂载唯一全局通知，connection-notice.tsx 的逐秒状态只用于文案，use-agent-settings-state.ts:65–92 已订阅相同连接状态。按共同原因合并展示即可，不必改变断线保护、刷新或限流。docs/specs/im/web-chat-ux.md 当前连续性要求的六个场景均已保留。隔离核对连接上限与本机原因归属须分开，本轮未判定本机根因。
- feat942/m3/tryout-1280-automation.png 空计划缺少下一步，未编辑时底部仍有禁用保存栏。final-390-events.png 两组同义动作纵向重复。按需展示保存栏、单组接入入口和按已生效能力安排计划的决定充分，沿用现有界面即可实施。名字与模式改文案，不动 ID 规则、旧单会话和新建操作。
- agent-detail-page.tsx:1690、1936 共用 CronCard。按 spec.md M12 限定，仅自动化实例传入安排入口，概览实例维持原样。用已生效配置判断开启，不能用会在放弃后撤回的草稿承诺可安排。复用 :1440–1453 的 openChat，确认离开前不会创建聊天。事件源原写入、授权与重试仍归原面板。
- 沿用 design.md:35 的 frontend-experience-review、product-journey-review 和关键路径录屏，实测宽窄屏编辑、恢复及从自动化进入聊天，受控异常补充分支。未改模型上下文、协议或部署，无迁移。

历史问题已于 Round 22 关闭。Issues：无。Recommendations：无。

## Round 24

- reviewer: Codex /root/m11design，target: 6d18f9773..7e06dcb46
- review_mode: delta，mode_reason: M13 新授权覆盖多个 Web 页面，重审变化与共享入口。retained_from: Round 23，连接通知和自动化保存保护未变。
- started_at: 2026-12-13T06:45:06+09:00，completed_at: 2026-12-13T06:46:05+09:00，duration: 59s
- Verdict: Issues Found，0 CRITICAL / 1 WARNING

### Coverage 与证据

- 独立查看 feat942/audit-dec13 下 390-overview、390-stable-work、390-abilities-end、390-tasks 原图。设置入口重复，空记录仍有两层视图选择，技能密排且没有描述，初始任务多处重复说明为空。按需管理与状态优先的取舍可实施。390-chat、390-people、390-models、390-nodes 中整理技能独占底栏、助手简介挤在胶囊内、服务列出模型 ID、电脑称节点，现有页面足以指导局部调整。旧图带倒计时，仅供设计参照，不能替代指定前版。
- app/router.tsx:102–155 为真实路由。agent-summary-panels.tsx:22–53 和 im-work-http.ts:44–50 可复用已有活动与分派数据，过期、未知、离线不据此猜测。保留 agent-work.md:79–87 的执行归属、返回位置及授权。共享 SkillSourceSelector 须沿用 agents-nodes.md:540–559 的可见组批量操作与保护项。task-graphs.md:122 的视图、范围和帮助仍可达。现有展示数据不足以证明服务被哪些助手使用时不展示引用。无需新接口或迁移。
- 沿用 design.md:35 的体验与旅程复核及关键路径录屏。逐页用 6d18f9773 和候选版同账号、视口、内容、路由实拍，覆盖默认及变化所在展开状态。新建路径可通过展开、编辑与取消检查，保持试用数据不写入。用户给出的概览新授权仅从 M13 生效。

### Issues

- R24-W1 — 本轮重新纳入的 specs/im/agents-nodes.md:25–28 仍以用户在创建页已选择工作模式为前提，与同一 delta :266–278 明确关闭模式选择冲突。agent-create-page.tsx:122 初始化为 global，按该场景验收须找回已撤除的选择器。改为切换目标电脑仍以全局模式创建，保持不显示选择器即可。其他路径校验和创建恢复场景可保留。

Recommendations：无。

## Round 25

- reviewer: Codex /root/m11design，target: 8c93efb57
- review_mode: closure，mode_reason: 仅校正切换电脑的验收场景，其他判断沿用 Round 24。
- started_at: 2026-12-13T06:46:27+09:00，completed_at: 2026-12-13T06:46:35+09:00，duration: 8s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### 历史问题闭环

- R24-W1 — Author Resolution 见 8c93efb57。specs/im/agents-nodes.md:25–28 已改为填写助手信息后切换电脑，仍无模式选择器，最终按全局模式创建。与同文 :266–278 和 agent-create-page.tsx:122 一致。closed。

Issues：无。Recommendations：无。

## Round 26

- reviewer: Codex /root/m11design，target: 2e5931e19..411527c48
- review_mode: delta，mode_reason: 仅主人管理概览和 Compare 前三组，retained_from: Round 25，其他页面与协议未变。
- started_at: 2026-12-13T07:10:46+09:00，completed_at: 2026-12-13T07:11:15+09:00，duration: 29s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 独立查看 feat942/m13/after 下 overview-1280、overview-390、active-390、pa-390 原图。页头已含头像、名字和操作，窄屏封面又占约 180 像素，让等待授权与分派排在插画之后。身份行下展示签名，按实际宽度超过两行才允许展开，保留键盘操作，足以指导实施。个人助手无签名也不保留占位。无需新原型。
- agent-profile-page.tsx:108、137 分流主人与访客，agent-detail-page.tsx:1645–1668、1700 为表单页头及概览挂载点。仅在 overview 下读取已保存的 config.signature，沿用现有可见性，展开操作不提交表单。agent-summary-panels.tsx:133–143 的封面与工作摘要相互独立，移除概览实例即可保留工作与计划，不改 agent-create-page.tsx:657 和访客共用的 AgentCover。delta specs/im/agents-nodes.md:353 与原签名及创建身份规则兼容。
- 核实 m13/Crewden-Compare.html 前三组为助手概览、等待授权与分派、个人助手。PDF 和交互册均以这三组原改后画面作为新基准，更新封面相关说明并保留第二组模拟数据标注，其余页不变。沿用真实宽窄屏与交互复核，实际长短签名、展开收起、翻页及对照文件一致性留待实施验收。

历史问题已关闭。Issues：无。Recommendations：无。

## Round 27

- reviewer: Codex /root/m11design，target: 5af7e8d85..121e75ee7
- review_mode: delta，mode_reason: M15 仅替换工作动态切换控件及对应 Compare 组，retained_from: Round 26，概览与其他页面未变。
- started_at: 2026-12-13T07:17:39+09:00，completed_at: 2026-12-13T07:17:56+09:00，duration: 17s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 独立对照 feat942/m13/{before,after}/work-390.png。下拉版只显当前选项，另两个视图需先打开菜单。旧版窄屏已能同时容纳三个中文名称，新方案按钮直接切换、选中态明确，长状态可另起行。现有画面足以判断结构，无需新原型。
- agent-detail-page.tsx:1696 与 agent-profile-page.tsx:135 共用 AgentWorkPanel。保留 agent-work-panel.tsx:267、338、497–509 的 continuous 和 nativeAvailable 条件，沿用 showRecords、showGraph 和 showNative 的目标执行选择。按钮不提交外层表单，重复点击当前项不重置位置。delta specs/im/agents-nodes.md:353 限可用视图，与 docs/specs/im/agent-work.md:83–87 的权限和返回约束一致。
- 沿用实际宽窄屏、键盘和切换路径复核及录屏，需覆盖英文、外部执行差异与深链返回。Compare 第 7、8 页和交互册对应组以下拉版为前图。无协议、模型或迁移影响。

历史问题已关闭。Issues：无。Recommendations：无。

## Round 28

- reviewer: Codex /root/m11design，target: d4fd77881
- review_mode: delta，mode_reason: M16 统一 Web 新建与详情中技能、工具的展示与操作。retained_from: Round 27，工作视图不变。
- started_at: 2026-12-13T07:18:25+09:00，completed_at: 2026-12-13T07:18:45+09:00，duration: 20s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 独立对照 feat942/m13/after/skills-390.png 和 skill-list-390.png。技能右侧按钮原地展开，工具同位置的「管理插件」却跳页，展开要找左侧小三角。一个只报启用数，另一个用徽标报比例。统一标题、启用数与总数、同位置展开和列表开关，将跨页操作移进展开区，直接解决误操作。已有技能展开画面足以指导列表排布。
- agent-create-page.tsx:976–1012 和 agent-detail-page.tsx:1864–1924 组合相同选择器，详情另有统计与非外部引擎插件入口。共享展示层即可。按 docs/specs/im/agents-nodes.md:540–559、692–709，技能保留来源组可见项批量操作和禁用名单，工具继续从有效工具计数，仅静态可选项写入允许名单。未知状态、只读、依赖保护和固定项不因统一外观改变。delta :353 不扩大平台或协议范围。
- 沿用实际宽窄屏与操作复核，核对两入口折叠、展开、搜索、只看已启用、独立开关和只读查看，确认详情跳转保留未保存保护。对照册替换第 9–12 页。无模型输入或迁移变化。

历史问题已关闭。Issues：无。Recommendations：无。

## Round 29

- reviewer: Codex /root/m11design，target: 9cfce2d5b
- review_mode: delta，mode_reason: M17 只移除新建页默认路径折叠，retained_from: Round 28，技能、工具与其余页面未变。
- started_at: 2026-12-13T07:22:52+09:00，completed_at: 2026-12-13T07:23:07+09:00，duration: 15s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- feat942/m13/after/create-path-390.png 中自动创建、收起路径、自定义路径挤在同一行，实际路径已能换行展示。保留自定义动作及可复制的路径正文即可，无需新原型。
- agent-create-page.tsx:332–336、867–883 已有当前电脑模板与草稿 ID 的派生值，去掉 showWorkspacePath 后仍以模板和非空 ID 为条件，避免显示占位符。:158–159、285–289 的默认预览及提交不传路径，自定义预填、目录确认保持独立。对照 docs/specs/im/agents-nodes.md:280–312 与 delta :7、30–36，用户要求与直接展示、原地自定义一致。
- 沿用真实创建页宽窄屏及交互复核，检查未解析、切换电脑、自动与手改 ID、自定义和还原，仅更新 Compare 工作区组。无协议或迁移影响。

历史问题已关闭。Issues：无。Recommendations：无。

## Round 30

- reviewer: Codex /root/m11design，target: 884e7a9bd
- review_mode: delta，mode_reason: M18 仅调整账号头像选图与回焦，retained_from: Round 29，助手创建不变。
- started_at: 2026-12-13T07:26:18+09:00，completed_at: 2026-12-13T07:26:42+09:00，duration: 24s
- Verdict: Issues Found，0 CRITICAL / 1 WARNING

### Coverage 与证据

- 独立查看 feat942/m13/after/account-390.png 和 account-1280.png。文字按钮在窄屏占用名字下方一整行，宽屏则远离头像，与修改密码同等醒目。保留 56px 头像点击区域，常显小相机并提供动态可访问名称，可减轻视觉负担且不依赖悬停，设计本身可实施。
- account-page.tsx:290–348 两个按钮均调用 openFilePicker。文件输入现位于操作容器内，须按设计独立保留，让无自定义头像时也能选图。:558 和 avatar-crop-dialog.tsx:216–219 说明回焦引用必须随按钮迁移。原上传、移除和昵称草稿保持独立，符合 auth-tenancy.md:269–273、618–619。沿用真实宽窄屏与操作复核，检查键盘、取消回焦、自定义头像移除和昵称草稿。

### Issues

- R30-W1 — specs/im/web-chat-ux.md:47–49 仅修改桌面个人菜单场景（宽度至少 768px），未约束问题明显的窄屏，且目前写法允许带相机标记的头像旁继续保留重复上传按钮。建议在同文件 Web 个人设置场景中统一规定宽窄屏均以头像本身作为唯一可辨认的上传或更换入口，保留裁剪与已有头像移除，具体相机样式留在设计中。这样可直接验收用户要求，避免把图标选择固化为桌面导航契约。

Recommendations：无。

## Round 31

- reviewer: Codex /root/m11design，target: 3c4821239
- review_mode: closure，mode_reason: 仅复核 R30-W1 的验收范围，其余沿用 Round 30。
- started_at: 2026-12-13T07:27:00+09:00，completed_at: 2026-12-13T07:27:09+09:00，duration: 9s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### 历史问题闭环

- R30-W1 — Author Resolution 见 3c4821239。specs/im/web-chat-ux.md:47–53 恢复桌面菜单原有职责，并独立规定桌面和窄屏均以头像本身作为唯一可辨认的上传或更换入口，排除重复文字按钮。键盘、裁剪、取消回焦、自定义头像移除与昵称草稿保护均纳入验收。closed。

Issues：无。Recommendations：无。

## Round 32

- reviewer: Codex /root/m11design，target: c874a76c0..bc3cb88b7
- review_mode: delta，mode_reason: M19 限 Web 宽窄屏和 Desktop 共享入口，retained_from: Round 31，账号头像不变。
- started_at: 2026-12-13T15:25:52+09:00，completed_at: 2026-12-13T15:26:31+09:00，duration: 39s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- apps/im-server/src/conversation-actions.ts:232、254 对来源及执行者分别限定 owner、single_thread 和有效记录，执行者还须在同节点。global 是目标写入范围。用户所设关闭条件成立。specs/im/web-chat-ux.md:60–104 承接 docs/specs/im/web-chat-ux.md:466 起的原流程，关闭所有列表入口，保留选取、校验、预填与授权行为。
- feat942/m13/after/chat-menu-390.png 的最后一项是整理为技能。chat-workspace-page.tsx:1879、2205 由一个回调启动选择，conversation-sidebar.tsx:382 与 new-conversation-menu.tsx:26、53 可复用缺省分支。右键 :529–533 当前会拦截并创建菜单，按设计在无回调时直接放行。此范围只改入口，未改工具、模型提示或服务授权。
- 对照 overview-390.png 旧页头与 agent-detail-page.tsx:1122、1664、agent-profile-page.tsx:125，复用联系人文案可统一主人、访客和失败重试。specs/im/agents-nodes.md:95–97 明确保留图标。窄屏原图只有文字，agent-details.css:143 主动隐藏 svg，实施需同步解除该隐藏。保留私聊创建前的离开确认和原发送边界。
- 沿用真实宽窄屏与关键操作录屏，验证文字与图标、进入私聊无代发、加号菜单和右键、正常聊天，旧流程测试保留。无迁移。

历史问题已关闭。Issues：无。Recommendations：无。
