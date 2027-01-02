# feat-1270 独立设计审查

## Round 1

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: `origin/develop@db08dd311`，首文档 `912f81101`，暂存设计 `a9f167a9b`，原型 `119e1bd52`，Gateway PA、IM 会话、Desktop、iOS、IM PA 五份 delta 依次为 `b2249bc2`、`8b76f2dc`、`5be45d94`、`f36565e7`、`980e542f`，M1-team、M2-work、M3-access 骨架
- review_mode: full
- mode_reason: 首轮，核对 S1–S14、三项用户决定、实际接线、五份 delta、原型与全产品验收安排。
- started_at: 2026-12-31T18:19:22+09:00
- completed_at: 2026-12-31T18:22:37+09:00
- duration: 195 s
- Verdict: **Issues Found** · 1 CRITICAL / 3 WARNING

### Coverage 与证据

- **职责与复用。** [设计第 23–58 行](design.md#现状分析)与真实路径一致。Work.query 在 `apps/im-server/src/work.ts:802–823` 用 Agent 自己建群、加入、关注。Messaging 在 `messaging.ts:680–737` 取调用者为群主，区分真人、Agent、同一主人、项目级跨群共享确认。M1 从真人领域函数落权限、成员和主人偏好，单记代办者，可保留普通 Agent 限制。提取通用卡片外壳、沿用 `event-source-proposals.ts:136–163` 的固定私聊与身份检查、另存有界计划，适合复用现有服务而不扩展事件源授权。新表按启动建表，无一次性部署提示词需求。
- **模型与授权。** 已核对两个入口 `packages/dsh-integration/src/personal-security.ts:670–700`、`packages/cli-runtime/src/mcp/host-gateway.ts:456–479`，可见性与执行还分别穿过 capabilities / approval 与 catalog-inspector / security-gate。现有 `global-agent.ts:1650–1651,1740–1754`、`personal-assistant.ts:463–486`、`apps/im-server/src/personal-agent.ts:175–194,676–686,1062–1090` 和 `personal-agent-creation.ts:73–115` 支持复用根会话、原消息、代际、原键回查。模型区分询问与委托，宿主绑定当轮来源，IM 固定参数和判定实际资格，确认后按槽位查结果，方向成立。旧来源工具和旧说明分别见 R1-W1、R1-W2。
- **完整度与验收。** 用 `node --import tsx` 直接加载 `im-operation-domains.ts` 和 `desktop-http.ts`，按领域加名称复核[第 140–203 行](design.md#覆盖清单与持续检查)，370 项无重漏。本机既存 lib 仅有 337 项，已排除旧构建干扰。M1–M3 串行，组队、管理、团队设备分工与用户决定相符。保留多意图及无新增 HTTP 入口的检查、同初态真人/PA 对照、S12–S14 最终复核和新增负例。审查安排含双真实主引擎、实际模型输入和行动、原生交接、恢复与录屏。实施时应按计划重建同版依赖，核对 DSH 出站输入、CLI 交付和实际 MCP 回执，不能用本次静态对照替代。M2 对停止范围仍需调整。
- **原型与 delta。** 亲读主仓 `output/feat-1270/design/base-{1366,390}.png`、`1366-start.png`、`320-full.png`，并用独立 Chrome 在 1366×850、390×844、320×650 各走展开、取消、重置、办理、断线后停止与续办、查看成员、邀请、失效和过期。窄宽均可读，卡片沿用状态与动作主次，分工与群成员影响可辨，旧卡无批准入口。Chrome 已关闭。P1 及失败分支仍见 R1-W3。五份 delta 的 canonical target 正确，原管理 Requirement 的四个场景保留。IM 会话、Desktop 和 iOS 只规定身份、效果与接续，平台可用不同原生布局满足。此次仅审设计，未运行候选产品、原生客户端或真实模型。

### 历史问题闭环

首轮，无历史问题及 Author Resolution。

### Issues

- **R1-C1 · S8 指定轮次停止会连带暂缓其他工作。** [设计第 123、158、297 行](design.md#三个里程碑的业务落点)拟直接复用现有停止链，且将唯一目标的常规停止列为 D。实际 [Work 契约](../../../specs/im/agent-work.md#requirement-完整-work-页与侧栏-work-对齐-owner-常规停止能力)要求二次确认。`apps/node/src/node-command-handlers.ts:413–414` 接入的两条路径都在 `packages/personal-assistant/src/task-execution.ts:33–35,128–142,205,250` 对 Global 发起无会话限定的暂停。IM 在 `apps/im-server/src/task-graphs.ts:938–945,1295–1311` 选取该助手各可写聊天下的 doing、waiting 并逐项暂停。冻结 turn 只解决换轮，无法保护同助手另一群的等待任务。须明确“其他工作别动”的执行边界，现有广域停止必须按 C 说明影响并单独取得同意，不能当作精确停止交付。若新增仅中断目标的方式，写清与现有停止的区别、断线恢复和防止误暂停的契约。M2 用同一助手两个会话、另有进行或等待任务验证无关状态和通知不变，保留换轮与回查测试。
- **R1-W1 · 恢复来源的本人步骤需要在原工具上落实。** [设计第 35、106、122、169 行](design.md#覆盖清单与持续检查)并列保留 personal_sources 和将恢复观察列为 H。当前两个主引擎均可直接发 include，DSH `policy/approval.ts:317` 快速放行，`apps/im-server/src/personal-agent.ts:217–231,676–686` 凭合法来源及策略版本即可移出排除列表，未要求本人在独立入口作决定。仅限制新 crewden 或 PA 配置页，原路径仍可写。请明确 include 对 H 的处理和统一服务端落点，保留 list/exclude，验证旧工具携真实但无关的本人消息、历史引用或无人轮次均不能恢复观察，本人操作后才按新范围读取。
- **R1-W2 · 旧节点运维条款仍要求模型将新能力说成不支持。** [Gateway delta](specs/gateway/personal-agent.md)只替换了独立助手管理要求。[current 第 395–408 行](../../../specs/gateway/personal-agent.md#requirement-主-pa-通过成体系工具与专属-skill-承接节点日常运维及独立助手启停重连)仍将升级、删除和修改 PA 自身列作首版不支持项，要求工具及 Skill 给设置页链接。与设计第 122、175–176、220 行及 S9、S14 冲突。请同步修改该条款并保留背景轮次、原始来源、私域披露和重连例外等约束，区分专项工具边界、受托新路径和仍需本人操作的部分。
- **R1-W3 · 原型不足以判断冻结配置及失败后的决定。** [P1 与原型说明](design.md#前端原型)要求能展开核对具体引擎、模型、目录，并能区分未知与失败。实际 [原型第 23–24、46–55 行](prototype.html)展开仅给“本机默认模型”“新的独立工作目录”，无法辨认具体选择或在窄屏核对逐人差异。断线后核实固定成功，没有明确失败及其可做的下一步。请用模拟的确定值与长目录补足 P1，在同一卡片展示可判定的失败及恢复，与未知分开。按原型标准在演示区交代要判断的决定，补变化标注开关，确认切换不丢当前进度、折叠或重置操作。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。核实 task-execution.ts 的两条 pause 路径、task-graphs.ts 的跨会话作用域、DSH session.cancel 的 stopRoot 以及 CLI handleSessionCancel 的队列清空后确认。设计 M2 新增仅中断目标的操作，常规停止与精确中断均按 C 区分影响和确认。覆盖表、M2、Runbook 及 IM Work 和 Gateway 任务 delta 已更新，双群、队列、独立执行、换轮和恢复均要验证。
- R1-W1 accepted。PersonalAgents.sources 现有 include 直接删除排除项。M2 将放宽权限收口到本人现有设置，IM 对旧命令同样保护，保留 list/exclude。Gateway 来源条款与双主引擎负例已补。
- R1-W2 accepted。Gateway PA delta 完整替换现有运维 Requirement，保留无人值守、原始来源、披露、重连和禁用条件，区分专项边界与新增代办路径。
- R1-W3 accepted。P1 补真实可辨的样例值与长目录；P2 补已确定失败仅重试余项。原型有标注切换及重置。三种视口验证状态、折叠、取消、待核实、失败后续办及按钮，检查标注前后文档坐标不变。320 像素宽度下浏览器滚至页首时视口坐标变化，按页面位置与尺寸复核无布局移动。

## Round 2

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: `origin/develop@db08dd311`，首文档 `912f81101`，暂存设计 `995c3b190`、原型 `f887fc4bc`、Gateway PA `755b6d3c7`、Gateway 任务 `bec8a8388`、IM Work `17d6b8f91` 及 R1 Author Resolutions
- review_mode: delta
- mode_reason: 三阶段和主架构保留。M2 新增精确中断，复核关联 RPC、执行恢复、权限和操作记录、原型及变更契约。
- retained_from: Round 1。原 IM 身份与群管理、其他四份 delta、M1/M3 范围及审查和录屏安排未变。操作名未改，新中断动作另列补项。
- started_at: 2026-12-31T18:26:05+09:00
- completed_at: 2026-12-31T18:27:24+09:00
- duration: 79 s
- Verdict: **Issues Found** · 0 CRITICAL / 1 WARNING

### Coverage 与证据、历史问题闭环

- **R1-C1 · accepted → closed。** [设计第 127–133、167、217、242、308、319 行](design.md#三个里程碑的业务落点)将两种影响都列 C，独立 RPC 只中断指定主轮次，复用身份、快照与回执，不走原跨会话暂停。核实 DSH integration `src/index.ts:1892–1930` 和当前 dsh-agent 的 `runtime-types.ts:206–213`，有保留 Inbox 的公开同步取消调用，须避开原先的 stopRoot。CLI `runtime/cli-main-runtime.ts:163–189,3133–3139,3343–3364` 有当前轮与 driver，原取消清空队列，修订要求按代次认领并限定回调。[IM Work](specs/im/agent-work.md)与[Gateway 任务](specs/gateway/task-graphs.md)保留广域停止及 /stop，窄范围独立验双群任务、通知、队列、Worker、丢回执和换轮。此为设计可行性，双引擎实际效果仍须实施验证。
- **R1-W1 · accepted → closed。** 第 134、308 行明确 DSH 和 CLI 的 include 只交还本人，旧命令也在 IM 拒绝。核对 `apps/im-server/src/personal-agent.ts:217–231,595–613,1298–1310`，可保留 list/exclude，由原 settingsOwner 与 policy 路径复核节点、主人、版本，恢复只读核对，不解除记忆停用。复核中发现已存在的操作表，见 R2-W1。
- **R1-W2 · accepted → closed。** [Gateway PA delta](specs/gateway/personal-agent.md)比对 current 第 335–349、395–408 行，来源三个原场景和运维两个原场景均保留，补本人恢复与新路径边界，保留慢请求、未知、后台拒绝、直接来源、重连和披露限制。旧专项手册随第 229 行同步。
- **R1-W3 · accepted → closed。** 查主仓 `output/feat-1270/design/320-full.png`、`390-unmarked.png`、`1366-failed.png`。独立 Chrome 在三种约定尺寸均操作展开、切标注、取消、重置、建群失败后只重试建群与置顶、断线后先核实再继续、查看成员。具体引擎、模型、三条目录可对照，长路径在 320px 下自然换行。明确失败时三人均保留，结果未知时第二位待核实。切换标注前后卡片文档坐标、尺寸、展开及进度均一致。Chrome 已关闭，结论仅及原型。

### Issues

- **R2-W1 · 新委托表与现有审核表同名。** [第 89、101、285 行](design.md#确认结果与恢复)要求独立增表 `pa_operations`。本轮沿来源撤销追查到首轮遗漏的既有表。`apps/im-server/src/schema.sql:704–715` 已创建同名表，含强制披露字段、唯一键 (binding_id, request_key) 和代发外键。`personal-actions.ts:399,516` 按此键查旧操作，`personal-agent.ts:605` 在策略变化时使旧审核失效，`agent-deletion.ts:279–285` 特殊保留代发归属。照原名增表会被 IF NOT EXISTS 跳过，混用旧表会让请求去重和删除处理混在一起。请为新记录明确独立表名，例如 `pa_delegated_operations`，保留旧表、回执和外键，并将同绑定同键不串用、来源撤销及删除后旧卡失效纳入旧库升级对照。

### Recommendations

无额外建议。

### Author Resolutions

- R2-W1 accepted。核实 schema.sql:704–715 与 personal-actions、personal-agent、agent-deletion 的旧表读写。新表使用独立名称 pa_delegated_operations，保留原审核表及外键；「确认、结果与恢复」「风险与回退」与 M1 明确来源撤销、删除清理、同绑定同键隔离和旧库回归。

## Round 3

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: `origin/develop@db08dd311`，首文档 `912f81101`，暂存设计 `3c94ba98a` 与 R2 Author Resolutions
- review_mode: closure
- mode_reason: 与 `995c3b190` 比较，修订仅涉及独立增表、撤权清理及相应旧库回归和 M1 退出证据。
- retained_from: Round 2。首文档、原型、七份 delta、主接口及里程碑依赖未变，沿用 R1 全量证据与 R2 四项闭环。
- started_at: 2026-12-31T18:28:34+09:00
- completed_at: 2026-12-31T18:28:53+09:00
- duration: 19 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### 历史问题闭环与证据

- **R2-W1 · accepted → closed。** [设计第 89–91 行](design.md#确认结果与恢复)指定 `pa_delegated_operations`，当前 IM 源码未占用此表名。`apps/im-server/src/db.ts:31–49` 在启动时加载 schema，可以独立增表。`schema.sql:704–715` 的原审核表、唯一键及代发外键维持不变。新计划按独立类型查回执，进入原业务时使用按领域派生的子键，避免将父键交给 `personal-actions.ts:399,516` 的旧查询。新表另在 `personal-agent.ts:595–613` 的策略事务撤销未接受步骤，已接受的仅对账。删除按旧绑定终止并清除可执行载荷，不套用 `agent-deletion.ts:279–285` 的代发保留条件。[第 287 行](design.md#风险与回退)及 M1 第 320 行明确验证旧库同绑定同名键、回执与重放隔离、来源撤销、删除重建和旧代发归属。此处批准设计，旧库回归及产品验收仍待实施。

### Issues

无。

### Recommendations

无。

### Author Resolutions

本轮无新增问题或建议。已核对受审设计、原有审核表及代发引用、授权撤销与删除边界，接受复审结论。受审设计保持 3c94ba98a，审批范围仅为 1270 设计。

## Round 4

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: 本地 `develop@45ea3344e`，产品基线 `origin/develop@db08dd311`，暂存设计 `73cf10426`、Gateway PA delta `9dff4f8ee`、IM PA delta `bd074eef5`
- review_mode: delta
- mode_reason: 用户要求先确认原有权限，再分析新增操作。复核受影响的授权分级、工具与服务端边界、两份 delta 以及关联的 M1/M2 验收。没有改变受托身份模型、公共工具协议与里程碑划分。
- retained_from: Round 3。首文档、原型、其余五份 delta 与骨架未变，沿用前三轮已核的组队、跨端交接、停止范围、表隔离与录屏安排。原型未重演。
- started_at: 2026-12-31T18:50:04+09:00
- completed_at: 2026-12-31T18:51:23+09:00
- duration: 79 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- [既有权限基线](design.md#既有权限基线)第 47–68 行把有效直接请求、对话确认、专用卡和独立审批分开。[新增建议](design.md#剩余操作的分级建议)第 70–85 行另列作用主体、受众或影响变化的事项。已允许 PA 自己加入群并不授予替主人加入的权限。已有单助手创建与明确启停也不会因为新增组队或精确中断而强制弹卡。
- 查 703 归档 spec 第 7–20 行、925 第 33–48 行及 995 第 51–65 行，对照随包 `nano-agent-creation/SKILL.md:28–36`、`nano-agent-management/SKILL.md:41–71` 与 `nano-node-management/SKILL.md:34–60`。原选择已明确的创建不二次批准。只读管理查询限主人明确要求或其必要前置，普通小改直办，放宽协作范围或大改职责由专项指导说明并取得对话确认。主引擎切换保留原有明确指令、验证和交接。旧举例中可改的审批模式已被 `apps/im-server/src/control.ts:844–851` 锁定。核对 `personal-agent-management.ts:901–981,1043–1089`、`personal-node-management.ts:230–240,284–299`，明确启停、别名及 ACP 操作与新中断或升级有不同影响。重连不确定时要求新的本人消息，确定失败不能强制跳过。
- 查 584 归档 spec 第 128–137 行、[当前任务删除规则](../../../specs/gateway/task-graphs.md#scenario-删除或自主工作)、1032 incident 第 17–31 行和 `pa-representation.ts:27–74`。范围明确且工具获准仍取决于实际主体的删除资格。接收普通 Agent 判断可信代表关系时保留五类高危例外，可重建提醒不自动落入不可逆删除。核对 658、803、902、828 的原决定，代发与草稿、私有域和项目受众、有效委托跟进、事件源专用提案的差异均保留。596 与 1216 的原交互只作为节点升级和删除的影响依据，并未当成已有 PA 授权。
- [Gateway PA](specs/gateway/personal-agent.md)和[IM PA](specs/im/personal-agent.md)均保留原操作的确认方式。第 125–133、154、182、262、356、366–367 行区分机器可核的来源、版本、资格和模型对意图的判断，明确原专项写入口、双主引擎正反例、询问次数和实际结果对照。确认新卡不会成为原操作的统一前置。该结论仅及设计，真实模型与产品验收仍留在实施阶段。

### 历史问题闭环

- **R1-W1 · closed，原 H 处理由本次授权基线取代。** 当时按设计声明的 H 检查旧工具能否直接写入，R2 的 Author Resolution 据此收回 include。此次依用户新要求追溯 [616 原场景](../feat-616-personal-agent/spec.md#L64)，第 65–68 行明确指定来源的排除和恢复均由主 PA 直接办理，指代不明才澄清。核对 `personal-agent.ts:217–231,595–613,676–686` 与两主引擎 `personal_sources` 定义，现有入口能检查绑定、来源资格和策略版本。新设计按 D 保留此路径，不给模型自主扩权或用其他委托恢复观察的资格，不解除独立停止采用要求。原先 H 与实现不一致的前提已经消除，R2 的设置页独占方案不再适用。
- **R1-C1、R1-W2、R1-W3、R2-W1 · closed。** 授权基线仍区分启停、指定轮次中断与跨群暂缓，后两者分别确认。旧专项范围与新增受托路径的说明保留。原型及独立表处理未改。

### Issues

无。

### Recommendations

无额外建议。

### Author Resolutions

本轮无新增问题。接受复审结论。以本次核实的 616 排除与恢复约定和 925 对话确认约定为准，R2 中关于恢复仅可使用设置页的处理不再作为实施要求。新的代办操作按设计建议单列，不归为主人此前授予的权限。未改动受审设计、原型及首文档。

## Round 5

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: 产品基线 `origin/develop@db08dd311`，与 `5dbdf9f5e` 对照，首文档 v2 `8e01049bd`，设计 `d84212bfd`，Gateway PA delta `3034466a3`
- review_mode: delta
- mode_reason: 用户修改其他助手自主查询的适用条件，沿三项读动作复核两种主引擎、来源与披露、既有服务、契约及验收。工具协议、执行主体、写权限和里程碑依赖未改。
- retained_from: Round 4。仅替代原审查中“其他助手查询须明确提出或作为前置”的结论。节点管理、原有对话确认、委托作用域、原型及其他六份 delta 继续沿用已核证据。

- started_at: 2026-12-31T19:04:25+09:00
- completed_at: 2026-12-31T19:05:54+09:00
- duration: 89 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- [原始澄清与 S9a](spec.md#scenario-s9a-主-pa-随时自主查看名下其他助手)明确允许主 PA 在任何轮次自行查询。第 58–59、73–87、139、238–239 行将 995 的旧条件收窄到单独查询电脑和节点配置。现有助手详情所含运行电脑、工作目录路径、配置和职责仍可查。外部来信可以触发主 PA 为主人判断情况，不能据此替发信人调查、外发或修改。没有引入巡检频率、额外唤醒或目录内容读取权限。
- **模型与工具。** `packages/dsh-integration/src/personal-security.ts:693–719`、`packages/cli-runtime/src/mcp/host-gateway.ts:491–505` 及 `runtime/prompt-builder.ts:137–139` 均有旧限制。设计同步覆盖这三处、`nano-agent-management` 触发和正文及手册。DSH `policy/approval.ts:326–345`、CLI `mcp/security-gate.ts:352–390` 当前把读与写共同拦在外部事件门禁处，提前按工具名与动作精确分流可放行 list、get、get_role，同时维持节点及助手写入原限制。CLI `host-gateway.ts:727–742,840–851` 仍核验工具可用性和活动轮次，DSH `product-bridge.ts:26` 仍限制根会话。
- **执行。** `runtime-product-call.ts:70–83` 的来源引用可选。核对 `global-agent.ts:1651,1750`、`personal-assistant.ts:484–502`、`apps/im-server/src/personal-agent.ts:1075–1082` 与 `personal-agent-management.ts:610–760`，可沿用原工具，经绑定、启用、归属与状态校验读取，写动作仍需原始来源。get 在未决操作下可能触发恢复，设计第 85、377 行已把原行为限制在原请求对账并要求验证没有新配置操作。
- **契约和验收。** [Gateway delta](specs/gateway/personal-agent.md)按移除旧标题和新增要求处理，保留状态、失败类别、主人私域、配置写、角色隔离、审批锁定与工具开关。同步修改节点管理条款，三项已知查询与 [CLI 高危动作门禁](../../../specs/gateway/global-agent.md#L664)可以并存。核对 `node-management-context.test.ts:141–144` 与 `security-gate-and-runtime.test.ts:154–167`，原断言把助手查询与节点查询一起拒绝。第 376–378、388–389 行要求改查三动作可用，保留跨主人、禁用、后台越权写与节点查询拒绝。双主引擎用真实来信验证实际查到职责、未请示且无泄露与修改，另验主人明确授权修改。未实际触发查询不能交付为通过。以上仅为设计审查，未运行候选产品或真实模型。

### 历史问题闭环

- R1-C1、R1-W1、R1-W2、R1-W3、R2-W1 维持 closed。沿用 R4 的原始授权基线，包括主人明确指定来源的恢复。自主查看其他助手不产生对聊天来源的恢复授权。此前各项 Author Resolutions 对应的停止范围、运维、卡片和回执隔离未被本次修订改变。

### Issues

无。

### Recommendations

- **R5-R1。** 实施第 377 行对账用例时，可在 `control.ts:698–721,811–815,896–915` 追踪旧操作的原始 ID 与指纹。既有 recover 可能重发原 apply，也可能在版本冲突时创建补偿记录，不能只看最终配置值相同。自主读取无须主动推进原恢复链时，可直接返回原操作待确认状态，由既有恢复流程处理。

### Author Resolutions

- **R5-R1 · accepted**。M2 按设计第 377 行验证“无新配置操作”时核对原请求的操作 ID、配置指纹与后续记录的关联。复核 [恢复流程](../../../../apps/im-server/src/control.ts#L698) 和 [冲突补偿](../../../../apps/im-server/src/control.ts#L896)，原请求可能重发或产生关联补偿。须证明没有由查询发起的独立配置意图，不能只对比结果值。此项明确既定验收的取证方法，不变更恢复机制。
- **retained**。复审后按模板将 S9a 摘要从 Changelog 移到设计结论，删除 REMOVED 标题下重复的替代说明，保留旧标题及完整新增要求。两处仅调整文档格式，审查结论与范围保持有效。

## Round 6

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: 对照 `a4249acfb`，首文档 v3 `a741f05f1`，暂存设计 `fc7bb115e`，Gateway PA `df895c78c`、IM PA `f064f9440`。产品基线仍为 `db08dd311`，当前 origin/develop 已到 `deb057dda`，后续独立工具审批展示变更未当成本单产品实现。
- review_mode: full
- mode_reason: 用户重新划分全部可委托操作的执行条件，新增 S6a、S6b，影响原工具、公共查询接口、跨领域审批与主动建议。重核全单约束、实际业务落点和验收，未变的原型与独立证据沿用前轮。
- started_at: 2026-12-31T19:17:14+09:00
- completed_at: 2026-12-31T19:18:46+09:00
- duration: 92 s
- Verdict: **Issues Found** · 2 CRITICAL / 0 WARNING

### Coverage 与证据

- **主动性与三档。** [需求 v3](spec.md#澄清记录)与[设计第 49–66 行](design.md#既有权限基线)将“能建议”和“能开办”分开。与 1269 归档前首文档第 70–84 行的私聊时机、忽略和拒绝不再追问相符。咨询、兴趣和模糊答复不制卡，唯一明确方案的采纳可作真实主人指令。普通新建 D 办完主动告知，永久删除 C 先出卡，停用与删除影响分开。普通查询 A 沿用可见范围，无新授权记录，原有节点敏感查询例外单列，H 和 I 未充作执行档位。
- **原工具与架构。** `personal-agent-creation.ts:73–115` 与 `personal-agent-management.ts:750–765,981–1089` 的旧参数只表达候选与意图。第 189–191 行在写前统一判定实际影响，已有目录、扩权、职责覆盖、强制未验证重连须命中真实审批记录。明确失败和审批模式锁定保持拒绝。第 207 行与 `agent-deletion.ts:480–510` 的额外目录见证一致。普通新建沿用原工具，S1 批量分工按新增共享影响合并一次确认，架构上可复用既有领域入口。任务和发送的不同路径仍需下列修订。
- **契约、旅程和上下文。** 两份 PA delta 补普通创建、高影响配置与重连，保留来源和版本、旧请求回查、工具禁用与独立审核。S1–S7 及 S6a 在 M1，S6b、S8–S9a 和 S11 相关保护在 M2，M3 保留 S10–S14 和全表对照。第 310–315、358–360、394–399 行将三档纳入主提示、两端工具、Skill、手册、真实私聊和产品结果，要求真实建议和执行证据，不把单测当成模型行为。沿用 R2 原型的卡面与状态交互、五端计划、录屏与旧库回归。本轮未运行候选产品或实际模型。

### 历史问题闭环

R1-C1、R1-W1、R1-W2、R1-W3、R2-W1 均维持 closed。R4 的 616 来源恢复直办与 R5 的 S9a 自主查询保留。R4 仅凭对话确认高影响修改的结论由本次明确三档要求取代，普通 D 不重复批准。R5-R1 的旧操作对账仍属实施建议。

### Issues

- **R6-C1 · 永久删除整棵任务树仍可被当作普通直办。** 第 82、209、250 行沿用明确范围即可删除，未区分可重建提醒与真正删除共享成果。[IM 任务契约](../../../specs/im/task-graphs.md#requirement-删除采用独立权限并包含所选节点整个子树)明确包括其他人创建或负责的子任务。`apps/im-server/src/task-graphs.ts:1086–1120` 会移除后代、依赖和活动，空图直接删表中记录。主人点名父任务也可能影响整个团队。请按 v3 将此类高影响永久删除纳入 C，明确普通维护和可重建提醒仍按原资格办理。补齐 IM/Gateway 任务契约的 PA 例外，真人原入口和普通 Agent 无需连带改变。M2 覆盖 `global-agent.ts:2014–2021` 的私域直达与 `personal-assistant.ts:551–571` 的共享审核两路，核对卡前无删、卡载明实际子树影响、范围变化失效、审批不抬升资格。
- **R6-C2 · 私密披露和重大承诺的卡片决定未接到真实发送链。** 第 80、189、210、241、246 行将新披露和承诺定为 C，通用流程写成 IM 判定后凭卡调用领域函数。实际 `packages/personal-assistant/src/personal-assistant.ts:898–935,975–1045` 由节点准备、审查，外部渠道还须节点领取发送权再投递；无独立模型的 CLI 可记录 self-governed allow。IM `personal-actions.ts:631–680` 现有 allow 只证明原审核通过，通用 IM 动作名和目标也无法区分普通进度与同一收件人的重大承诺。请交代语义风险由谁识别、可确定的受众或附件变化如何强制复核，明确识别限度。将 C 决定绑定具体发送身份、受众、冻结正文和附件及原审核操作，保留原审核、取消与未知回执，说明节点如何在点卡后仅续办同一份内容。不能把 allow 当本人许可或让 IM 另发一份。M2 加相同目标普通与高影响发送对照，覆盖未点卡、改内容或受众、原审核拒绝、无独立审核 CLI，不向真实外部用户投递。

### Recommendations

无额外建议。

### Author Resolutions

- **R6-C1 · accepted**。核实 TaskGraphService 的删除分支会真正移除后代和依赖。修订既有权限表、tasks 索引、M2「永久删除任务」、双端 task-graphs delta、Gateway PA 和验收。主 PA 永久删除任务均按 C，明确覆盖 owner_private 返回前、纯私域提前写和共享审核路径，终态事务复核实际子树与原资格。可重建提醒和关闭任务仍按 D。
- **R6-C2 · accepted**。核对 PersonalAssistant.task、external、ExternalDelivery 和 PersonalActions.commit。修订 M2「经原渠道完成高影响发送与共享任务」、原操作关联、双端 PA delta 与同收件人对照验收。区分语义识别局限、可确定的参数检查和本人卡片决定。审批只续办原记录，保留原审核及节点一次性投递，断线结果未知不重发。

## Round 7

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: 首文档 v3 `a741f05f1`，设计 `15804f32b`，Gateway PA `9e0b93843`、IM PA `57d96f290`、Gateway 任务 `b2c8c67ae`、IM 任务 `1f2c4705d`，含 R6 Author Resolutions
- review_mode: delta
- mode_reason: 两个修订均涉及 M2 既有写入分支和审批恢复，需复核原命令、审核及实际投递的完整路径与四份关联契约。
- retained_from: Round 6。用户三档要求、主动建议、S6a/S6b、S9a、其他领域、原型及既有审查和录屏安排未改，保留 R1–R5 闭环与 R6 未受影响判断。
- started_at: 2026-12-31T19:21:03+09:00
- completed_at: 2026-12-31T19:21:41+09:00
- duration: 38 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### Coverage 与证据、历史问题闭环

- **R6-C1 · accepted → closed。** [设计第 82、212–215、262 行](design.md#三个里程碑的业务落点)明确永久删除叶子及子树均按 C，关闭和可重建提醒按 D。核实 `personal-assistant.ts:551–571`、`global-agent.ts:2014–2021` 和 `apps/im-server/src/personal-actions.ts:302,503–532,597–603,665–672`，已覆盖 owner_private 回落、纯私域快捷提交及共享审核三个入口。最终在 `task-graphs.ts:1067–1121` 所在事务复核主体、资格、修订和实际后代，防止卡后范围扩大。核对 [IM 任务](specs/im/task-graphs.md)及 [Gateway 任务](specs/gateway/task-graphs.md)与 current 的删除条款，保留原主体权限和普通 Agent、真人手动的既有流程。第 409 行覆盖父子、依赖、无权负责人、审批前后、旧命令直调与变更重审。
- **R6-C2 · accepted → closed。** 第 171、174、189、217–222 行将发送与共享任务保留在节点审核及原提交路径。比对 `personal-actions.ts:626–680`、`personal-assistant.ts:898–935,975–1045`、`external.ts:1304–1349`，新卡单向关联同一原操作、身份、受众、正文和附件，审核与本人同意分别核实。点卡后由原宿主续办，外部渠道沿原操作领取一次发送权并回写结果，取消、重启或未知不能另发。主模型判断语义，IM 对可确定的风险收紧，原独立审核仍可拒绝。无独立审核时文本承诺可能漏判，设计已明确此限制。[Gateway PA](specs/gateway/personal-agent.md)保留原代表身份与歧义处理，[IM PA](specs/im/personal-agent.md)补审批及回执条件。第 409、421 行要求双引擎、同收件人普通与高影响对照、原审核拒绝、内容变化、重复领取和未知回执。隔离接收端符合验收边界。
- 结论限于设计。实际模型是否识别风险、旧命令能否被阻断、审批后是否仅一次投递均须在 M2 验证，本轮未实施或运行候选产品。

### Issues

无。

### Recommendations

无额外建议。

### Author Resolutions

接受 R7 结论。R6-C1 与 R6-C2 均已闭环，受审设计及契约未再改动。审批决定与实际执行分别验收，M2 保留无独立审核场景的语义识别限制与双主引擎真实对照。

## Round 8

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: 对照 `5ee9f1434`，首文档 v4 `1a1fb4c10`，设计 `4be442926`，原型 `6c1da82cf`，两份 Gateway delta `55d787505`、`f7e3733dc`，IM Work、助手节点、权限、聊天和 PA delta `bfd6fdecc`、`1c1801abb`、`cde9f55db`、`114b7dfb0`、`da69a4db4`。产品基线仍为 `db08dd311`，本地 origin/develop 指向 `deb057dda`。
- review_mode: full
- mode_reason: 用户重新确定多项授权档位，新增 S1a、S3a、S9b–c、S11a–c 和管理员卡面，覆盖全部里程碑、身份、跨端与主引擎。
- started_at: 2026-12-31T19:46:20+09:00
- completed_at: 2026-12-31T19:48:34+09:00
- duration: 134 s
- Verdict: **Issues Found** · 1 CRITICAL / 2 WARNING

### Coverage 与证据

- **产品边界与执行。** 普通内部组队 D，已有目录等实际新增影响 C，符合 S1/S1a。群权限仍走 Messaging 的真人资格、限定助手范围与跨群共享校验。直办结果沿原操作记录恢复。S8 将精确单轮改为 D，保留不同于广域暂缓的独立目标与执行路径。设备、助手和创建工具按动作放行已有轮次的非密查询，保留写入、试答、失权和跨主人限制。DSH `policy/approval.ts:325–345` 和 CLI `mcp/security-gate.ts:352–390` 均能分别识别这七项动作，须同步更新工具说明、主提示及 Skill。#1072 仅作引用，本单不新增感知、订阅或唤醒。
- **职责、渠道和团队。** `apps/node/src/agent-role.ts:22–32` 与 `packages/cli-runtime/src/knowledge/role-document.ts:80–112` 当前仅比较版本，设计第 208 行补私有上一版、同归属与当前写后版本，旧节点不能保证恢复时升 C。`channels.ts:537–545` 返回渠道和修订，须依第 257 行进一步验实际连接。第 258 行仅暂停一条监听，复用 `event-source-proposals.ts:480` 的 enabled=false 操作，原提案审批保留。核对 `identity.ts:599–652,1387–1452` 和 `identity-routes.ts:1161–1207`，第 242–251 行按有效准入模式、角色和目标处理，停用保留最后管理员、所有者及会话和节点收尾。7 天是当前邀请 UI 的最大限时预设，属于设计取值。
- **原型。** 独立 Chrome 在 1366×850、390×844、320×650 操作全部八个场景。普通组队仅查看成员，目录与停用先取消再确认，邀请与成员变化分别完成或失效，过期无按钮，断线可停止或核实续办，建群失败只重试余项。标注切换保持文档坐标、展开与进度，无横向溢出。查 `output/feat-1270/design/v4/` 的 1366-team、390-directory、320-admin、320-lost 原图。长路径可换行且授权后果留在折叠外，停用明确账号、团队、两台电脑及三名助手受影响。Chrome 已关闭，仅判断原型。
- **契约与验收。** 七份修订对应上述领域，M1 群、M2 工作和职责、M3 连接与管理员，真实双引擎、原生交接、P1–P4、录屏和全表复核保留。未跑候选产品或模型。以下问题需补上新授权分级与既有业务的衔接。

### 历史问题闭环

R1-C1、R1-W1、R1-W2、R1-W3、R2-W1、R6-C1、R6-C2 维持 closed。R1-C1 原要求的精确单轮与广域停止隔离仍然保留，单轮批准方式由用户新决定替代。R5 对节点只读的旧限制由 S9b 替代。R7 的任务永久删除与高影响外发审批未撤销。

### Issues

- **R8-C1 · 仅本人领取的邀请仍可从其他管理员入口取到。** S11b、[设计第 246、253 行](design.md#团队管理员操作逐项判定)及 [IM 权限 delta](specs/im/auth-tenancy.md)承诺短期限次且仅本人领取可 D。当前 `identity-routes.ts:1209–1241` 的邀请列表和撤销仅验管理员，`identity.ts:1930–1957,1984–1990` 为所有邀请返回 code 与 invite_url，Web `company-invites-card.tsx:247–283,454–465` 可直接复制。只裁剪 PA 回执或另加领取鉴权不能阻止第二名管理员读取。请明确如何区分本人专属与原普通邀请，限制其他管理员从列表、复制、撤销回包或受托分享拿到前者凭证。保留原管理资格与手动邀请规则，交代 `im-identity-http.ts:260–273,342–344` 及原生必填字段的兼容方式。M3 用两个有效管理员和旧端对照，验证按本人领取、他人只见允许的元数据且不能外发。
- **R8-W1 · 自主查创建状态会改变主人聊天列表。** 第 95、100、434 行把 `agent_creation.status` 开放为 A。实际 `personal-agent-creation.ts:103–116` 即使已提交成功也调用 createConversation，`messaging.ts:737–746` 会取消现有私聊隐藏并发布变化，缺失时还会新建。主人把已建助手私聊移出列表后，一次后台状态回查即可让它重现，违背 [只读查询保持隐藏](../../../specs/im/conversations-messages.md#L1114)。请区分原交办首次完结与后续只读查验，复用链接或回执，不重开、补建或取消隐藏。M2 加已隐藏或已删除私聊回查与事件断言。
- **R8-W2 · 批量中断的发卡条件缺实际执行和验证落点。** S8、第 114 行和 IM Work delta 要求批量中断 C，第 137、228、337、430 行只列单轮 D、组队和原跨群暂缓。主人要求同时停两个助手各自的一轮时，逐个走单轮 D 会漏批，沿旧停止又会暂停其他任务。请把已明确的多目标要求绑定到受保护的具体目标集合，说明卡前无中断、点卡后如何逐项按原轮次核验和报告，保留单一业务动作形式即可。补两目标、换轮、取消与误拆为直办的对照，区分自然语言识别和服务端可强制的范围。

### Recommendations

无额外建议。

### Author Resolutions

- **R8-C1 · accepted**。核对 identity.ts 的格式化、列表与撤销响应及两端复制逻辑。设计「邀请列表也要按领取资格隔离」、IM 权限及 iOS delta 区分普通邀请和受托邀请。服务端先过滤，独立的无凭证元数据与撤销回执保留管理员管理权，仅本人领取。M3 用第二名管理员、旧端和另一 PA 验证。
- **R8-W1 · accepted**。现有创建查验确会经过取消隐藏路径。设计「创建回执与只读查询分离」、IM 与 Gateway PA delta 将初次完结放回原操作，回查只读，M1/M2 核对旧记录、已隐藏和已删除聊天及发布事件。
- **R8-W2 · accepted**。设计「批量只停指定轮次」、IM Work 和 Gateway 任务 delta 明确同一批目标制卡、按来源防拆、逐项复核与真实语义边界。M2 补两目标、撤销、换轮、重放和部分成功对照。

## Round 9

- reviewer: Codex 独立审查者 `/root/review_1270`（change-design-reviewer）
- target: 首文档 v4 `1a1fb4c10`，设计 `bb26ddbf9`，IM 权限、iOS、PA、Work delta 分别为 `19fafcd02`、`9a33f18fc`、`455ff7aa2`、`6d8724bd4`，Gateway PA、任务 delta 为 `5c908c5b3`、`fb29b96bb`，含 R8 Author Resolutions
- review_mode: delta
- mode_reason: 与 `4be442926` 比较，三项修订涉及受保护邀请的独立响应、首次创建完结、批量目标和重放规则，连同相关契约和验证路径复审。
- retained_from: Round 8。首文档、原型、执行分档、其他领域与里程碑依赖未变，沿用三视口交互、主体资格、职责恢复、原渠道与事件感知范围判断，R1–R7 闭环不变。
- started_at: 2026-12-31T19:50:34+09:00
- completed_at: 2026-12-31T19:51:17+09:00
- duration: 43 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### Coverage 与证据、历史问题闭环

- **R8-C1 · accepted → closed。** [设计第 259–263 行](design.md#团队管理员操作逐项判定)要求创建时同步登记邀请与发起真人，保护独立于 PA 存续。复核 `identity.ts:1930–1989`、`identity-routes.ts:1212–1241`，原列表与撤销在返回含码对象前过滤，新增元数据和撤销回执不含凭证。独立领取只对仍有权限的原创建人开放，其他管理员保留查看、撤销权。对照 `im-identity-http.ts:260–273,342–344`、`SettingsCompanyView.swift:314–350`，旧结构不变且不混入默认复制。IM 权限 delta 保留原注册、容量和手动邀请规则，iOS 单列受保护领取。第 448 行包含两名管理员、另一 PA、新旧端与重建后保护。回退须保留服务端过滤。
- **R8-W1 · accepted → closed。** 第 102–103 行将首次完结归还给有原请求 ID 的创建流程，旧库不补建。状态查询不再经过 `personal-agent-creation.ts:103–116` 的创建和 `messaging.ts:737–746` 的取消隐藏。IM 与 Gateway PA delta 区分创建结果和仍可使用的入口。第 446 行验证原键重放、重启及自主查询下会话行数、隐藏、未读与事件不变。
- **R8-W2 · accepted → closed。** 第 231–236、347 行将完整快照列表作为一次业务动作提交。单目标按 D，多目标按 C。IM 在原交办范围内绑定集合，拒绝换键拆分，审批前整体复核，后续按目标逐一核验，失效不改停新轮。IM Work 与 Gateway 任务 delta 同步保留跨群暂缓边界。第 446 行覆盖取消、目标变化、重放和部分成功，要求真实主模型首调名单完整，未把语义识别说成服务端保证。
- 此次批准限设计。未运行候选服务、旧端或真实模型，实际隔离、只读与中断效果按 M1–M3 验收。

### Issues

无。

### Recommendations

- **R9-R1。** 落地只读状态时，注意 `packages/product-contracts/src/im-gateway-results.ts:57` 的 created 结果当前要求 urls.chat。建议把“已创建但无聊天入口”加入新旧节点协议对照，避免解码失败被误判为创建失败。

### Author Resolutions

- **R9-R1 · accepted**。核实 [created 解码](../../../../packages/product-contracts/src/im-gateway-results.ts#L57) 当前要求 urls.chat。按 M1/M2 的旧节点对照与已删除聊天回查用例，加入新旧生产者、消费者的实际编解码验证。核实助手存在和入口可用性分别表达，旧节点缺能力时明确报告受限，不能伪造链接、补建聊天或据解码失败重建助手。此项补充取证方法，受审首文档、设计、原型和契约保持不变。

## Round 10

- reviewer: Codex 独立审查者 `/root/gate2`，从 `/root/review_1270` 接手用户调整后的方案。已读上一轮结论、Author Resolutions 和实际差异，独立复核受影响接线与原型。
- target: `unit/feat-1270-pa-operation-parity@4270d93ef7f8a50070ed26f31d54d242b31730b5`，对照 `7bb4a0af7`，首文档 `bd90ab137`、设计修订 10、原型 v5、IM PA 与聊天 delta
- review_mode: full
- mode_reason: 用户改变业务动作粒度与审批边界，影响工具、领域提交、对话续办、恢复和跨端验收。重新核对全单目标、分级、组装、契约与里程碑。
- started_at: 2027-01-01T00:53:15+09:00
- completed_at: 2027-01-01T00:55:43+09:00
- duration: 148 s
- Verdict: **Issues Found** · 2 CRITICAL / 2 WARNING

### Coverage 与证据

- **用户边界与职责。** [澄清和 S1–S2](spec.md#澄清记录)要求主 PA 自行分解目标，IM 仅校验一次真人业务动作。第 141–157、175、203–210 行明确撤掉组队接口、固定槽位及整组恢复。现有 `pa-operations.ts:318–323` 的单人创建也依赖 planTeam，必须一起解除。沿用 PersonalAgentCreation、`pa-chat-operations.ts:203–219,248–250` 和 `messaging.ts:690` 的事务内建群回调，可分别核对真实成员、群主、群号和主人置顶，不必另建工作流。当前实现仍有旧逻辑，本轮审查修订目标，不把待实施项当作产品通过或设计缺陷。
- **审批及模型输入。** DSH 的 `personal-security.ts:699–703`、`product-bridge.ts:46` 和 CLI 的 `mcp/host-gateway.ts:471`、`mcp/security-gate.ts:353–362` 共享工具定义，后者要求交互轮内获验的主人来源。由 `GlobalAgent` 将取消信号交给 `PersonalAssistant.operate`，在当前调用内按引用等待单次审批，与 `pa.operation` 的单次请求分开，能够保留原交办。工具取消、断线或进程退出后只查结果，不能借系统通知发起余项。实施时须同步原工具发现描述、创建 Skill 和手册，确认双引擎实际看不到旧组合动作。第 443–446 行已列双引擎真实交互、授权和失败对照。以下问题涉及具体生效条件。
- **契约与分母。** 两处 IM delta 按单项审批，允许 PA 灵活安排依赖顺序。现有成员、同名、私有范围、代办与自身身份、取消和主动建议仍按 S3–S7 审查。S8 多目标中断仍是一次含完整目标集合的业务决定，S9–S11 的查询、配置、凭据与管理员资格没有放宽。M1 至 M3 的顺序、五端矩阵、代码与 Agent Context、前端及真实旅程审查、关键录屏和 S12–S14 全量入口对照均保留，不用组队样本替代其他领域。未发布的开发数据无需一次性线上迁移。
- **原型。** 独立用 Chrome 操作此版 prototype.html，在 1366×850、390×844、320×650 关闭标注，切换八种样本，展开目录卡，取消、重置、确认，分别从断线和建群失败执行继续、停止。另查看 `/tmp/pa1270-cross.wOTEitxW/proto-{320-directory,390-failed,1366-team}.png`。窄屏完整目录在影响区换行，操作与折叠职责区可辨。直接办理不出卡，成员变化与过期无有效按钮。P1/P2 结果不一致见 R10-W2。已关闭本轮浏览器。未启动真实 IM、原生端或模型。

### 历史问题闭环

Round 9 的 R8-C1、R8-W1、R8-W2 已接受并关闭。复核第 104–105、239–240、263–267 行，首次创建与只读回查、批量中断和受保护邀请的边界仍保留。R9-R1 已由 author 接受，新旧创建结果的聊天链接可选性仍须实施验收。此前整组审批相关判断由本次用户决定取代。

### Issues

**R10-C1 · CRITICAL · 创建入口仍要求合并审批。** [设计第 195 行](design.md#接口所有者与边界条件)仍写「S1a 合并卡覆盖列明的创建项」，直接抵触首文档第 135–138 行和新版 IM PA delta 第 19 行。两位助手分别申请已有目录时，照此实现仍可能用一个决定授权两次创建。删除旧判据，明确一个决定只绑定一个助手的冻结配置与实际影响。无依赖先逐个办理 C，第一项成功后第二项取消保留第一位，不能据第一张卡继续建缺人的群。

**R10-C2 · CRITICAL · 已确定失败的单次操作缺少可执行的续办规则。** [设计第 153–157、185、189、197、207–208 行](design.md#确认结果与恢复)要求同项不换键、同键只回旧状态、原来源固定、终态只补在途事实。去掉原 resume 后，若群已建而置顶明确失败，主人下一轮说「继续」，旧来源不可发起新写，新来源配旧键会在 `pa-operations.ts:209–218` 冲突，原样回放也只取得 failed。仅说「只补置顶」不能解决该冲突。需区分未知与已证实未生效。前者只查原键，后者在主人明确要求继续、目标仍相同且重新验权后，规定该单项如何建立可执行的新尝试，例如绑定新来源及新尝试键。不能换键重试未知结果，不能重建已存在的群，也不能借续办继承失效审批。用已留下 failed 回执的置顶与丢失成功回执作对照。

**R10-W1 · WARNING · 受保护创建切换入口时会丢失已选配置。** [设计第 193–195、206 行](design.md#三个里程碑的业务落点)要求原工具命中 C 改走 `agent.create`，但新参数没有协作范围、主引擎或模型。例「在指定已有目录用我选的模型创建项目级设计助手」。`personal-agent-creation.ts:85–108` 接收完整 configuration，已有目录需要受保护入口。仅按列出的六项转交，无法重建主人原先指定的选项，且 [Gateway PA delta 第 67 行](specs/gateway/personal-agent.md)保留了项目级和指定技术选项。需明确原配置如何随同一个创建动作保留和冻结，保留拒绝手填批准、内部 ID 与擅自扩权。验证卡面及实际落地与用户指定的非默认选项相同。

**R10-W2 · WARNING · 两个必验分支把单项进度报错。** [原型第 57、65、71、87 行](prototype.html)三个宽度均可复现。目录卡点「确认创建助手」，上方称「已建好三个助手和私密群」，下方又说接下来创建另两位、建群、置顶。选「建群失败」时已明确三位均创建，点「到此为止」却显示只有小满完成、小雨待核实、小川未创建。前者把单项批准误报为整件完成，后者抹掉已生效结果。按单项回执和进入停止前的真实场景分别显示，复走两条路径，确保断线时才保留未知，建群失败后停止保留三位。

### Recommendations

无额外建议。

### Author Resolutions

- R10-C1 已采纳。每个单独创建的决定仅限该位助手与冻结配置，普通动作无卡。
- R10-C2 已采纳。已完成和未知只核实原记录，只有核实未生效的失败项可在新的明确指令下换新尝试键。
- R10-W1 已采纳。高风险创建保留真人可选的运行时、模型、协作等字段，不开放内部 ID 或审批位。
- R10-W2 已采纳。单项同意不提前宣称整个目标完成，建群失败后停止仍显示已创建三位。

## Round 11

- reviewer: Codex 独立审查者 `/root/gate2`，沿用 Round 10 审查上下文
- target: `651b796307c4049269d57d4684b980286094d039`，对照 `4270d93ef` 的设计、原型和四项 Author Resolutions
- review_mode: closure
- mode_reason: 修改限于上轮四项的确认范围、失败后新尝试、既有创建配置传递和两处原型状态。首文档、delta、职责分工和里程碑未变。
- retained_from: Round 10，沿用未受影响的接线、分级、三项专项安排和全量业务验收范围
- started_at: 2027-01-01T00:57:15+09:00
- completed_at: 2027-01-01T00:57:54+09:00
- duration: 39 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### Coverage 与证据、历史问题闭环

- **R10-C1 · accepted → closed。** [设计第 195 行](design.md#接口所有者与边界条件)删除合并卡要求，每次只批准一位助手的冻结配置和影响。与第 143、206–207、443 行及 S1a 一致，无依赖时先逐个办理需批准的创建，取消第二项保留第一位，不建缺人群。
- **R10-C2 · accepted → closed。** [第 157、185、189、208 行](design.md#确认结果与恢复)区分同一次尝试的重放和失败后的新尝试。对照 `pa-operations.ts:206–218`，新主人消息与新尝试键能避开旧键冲突，但只适用于明确失败且核实没有副作用的缺项。原群成功则只补置顶，未知或无证据不换键，重新验权和判断风险，旧审批不复用。
- **R10-W1 · accepted → closed。** [第 206 行](design.md#三个里程碑的业务落点)的单人创建白名单可保留原请求的主引擎、模型与协作范围。核对 `im-control-http.ts:82`、`im-control-catalog.ts:49–61` 与 `personal-agent-creation.ts:85–108`，受保护入口可按同一实际配置制卡与提交，排除自填身份、内部 ID 和审批位，原工具不得在转交时删除指定项。
- **R10-W2 · accepted → closed。** 独立以 Chrome 在 320×650、390×844、1366×850 关闭标注、展开目录详情、重置后确认创建，分别走建群失败及断线后的「到此为止」。另查看 `/tmp/pa1270-cross.wOTEitxW/{approved,stopped}-{320,390,1366}.png` 六张截图。三个宽度均仅确认小雨创建成功，另两位和群仍列作后续工作。建群失败后停止保留三位，未建群、未置顶。断线停止仍标明第二位待核实，未混用结果。已关闭本轮浏览器。

本轮批准设计，未执行候选产品、真实模型或原生端验收。

### Issues

无。

### Recommendations

无。

## Round 12

- reviewer: Codex 独立审查者 `/root/scope12`，新会话
- target: `59f09615c610d34ba3ce9d9997aed86d22f47e0b`，集成基线 `origin/develop@2d16a620c`
- review_mode: delta
- mode_reason: 从 Round 11 受审版 `651b79630` 到本版，设计材料仅改动首文档、操作归类与验收、桌面 delta。用户排除纯客户端本地操作，需重查业务分界、模型发现和例外登记，未改原子业务接口、共享回执、原型或里程碑依赖。
- retained_from: Round 11，保留其对 Round 10 全审及四项闭环的判断。比对两版原型、单项审批和按项恢复条款均未改动。
- started_at: 2027-01-01T18:14:20+09:00
- completed_at: 2027-01-01T18:15:44+09:00
- duration: 84 s
- Verdict: **Issues Found** · 0 CRITICAL / 1 WARNING

### Coverage 与证据

- **作用对象。** 逐项比对 [S13a](spec.md#L247)、[设计表](design.md#L342) 和 [桌面 delta](specs/im/desktop-client.md#L5)。核对 `src/IM/frontend/src/desktop/desktop-api.ts:261,358,564,662` 与 `apps/desktop/src/generated_desktop_http.rs:13–30,43–46`，下载取消、桌面应用更新、代理及显示均可留在宿主。对照 `src/IM/frontend/src/i18n/index.ts:96–106` 和 `apps/im-server/src/pa-account-operations.ts:19,124`，本机界面语言不影响账号语言的代办资格。按安装作出的统计决定能影响受管 IM，仍由本人决定，见 [使用统计](../../../specs/im/usage-telemetry.md#L47)。
- **业务路径。** `apps/im-server/src/pa-connection-operations.ts:37,92`、`pa-chat-operations.ts:248`、`pa-desktop-operations.ts:11–27` 分别处理节点升级与状态、账号聊天偏好和受管桌面业务。客户端入口可共用，按业务对象保留既有权限和本人接手，无需新增跨端控制通道。桌面 delta 锚定 [desktop-client](../../../specs/im/desktop-client.md)，ADDED 保留原导入、克隆及导出场景。直接在聊天说明本机入口或引导查阅帮助均符合约定。
- **专项与验收。** [设计第 405–412、429–431、455、465 行](design.md#本次审查安排) 覆盖 M3 双主引擎真实输入、调用、结果，隔离原生桌面接续及跨端回读。应按 S13a 核对本机请求无代办、无卡、无成功误报，同时核对节点和群操作仍可办。未引入新的界面决定，原有 P1–P4 与录屏计划适用。现有 `scripts/contract-inventory/pa-coverage.ts:131–140` 尚为旧表，实施时须同步。本轮只审设计，未执行产品验收。

### 历史问题闭环

R10-C1、R10-C2、R10-W1、R10-W2 的 Author Resolutions 已在 Round 11 核实关闭。本次差异未涉及其受审条款与原型，保持 closed。Round 11 无遗留项。

### Issues

**R12-W1 · WARNING · [设计第 353 行](design.md#L353)将“按 H 登记例外”用作整列操作的共同谓语。** 按此登记会把可恢复职责改写、暂停单源监听、指定轮次中断及定时增改等一并排除出代办验收，与 S8、S9c 及设计第 86、217、237、241 行的 D/C 分类冲突。清单检查不能代替判断业务意图，见 `scripts/contract-inventory/pa-coverage.ts:159–170`。将这些业务保留按实际效果补项的要求，另起一句限定纯客户端本地设置按 H 登记，避免扩大用户例外。

### Recommendations

无。

### Author Resolutions

- R12-W1 accepted。已在设计「清单如何变成检查」把定时任务、消息操作等业务与纯客户端偏好拆句。仍按 S8 和 S9c 核对受托操作权限。

## Round 13

- reviewer: Codex 独立审查者 `/root/scope12`，沿用 Round 12 上下文
- target: `71cb28fa467fb8daf5f0ada4104b113604936f02`，对照 `59f09615c`
- review_mode: closure
- mode_reason: 除审查记录外，差异仅为设计第 353 行拆句，消除例外登记范围的歧义。
- retained_from: Round 12。首文档、桌面 delta、业务分级、接口、原型及验收安排均无改动。
- started_at: 2027-01-01T18:16:13+09:00
- completed_at: 2027-01-01T18:16:26+09:00
- duration: 13 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### Coverage 与证据、历史问题闭环

**R12-W1 · accepted → closed。** 核对 Author Resolution 与[修订后的登记规则](design.md#L353)，职责恢复、暂停监听、工作流、轮次中断、定时和消息操作均按实际业务效果分别归类，纯客户端本地设置另列 H。对照 [S8](spec.md#L188)、[S9c](spec.md#L207) 和 [S13a](spec.md#L247)，精确单轮中断 D、批量中断 C、符合条件的职责改写和单源暂停 D 均保留，桌面偏好例外不再覆盖这些业务。仅复核设计，产品清单同步和真实验收仍属实施任务。

### Issues

无。

### Recommendations

无。

### Author Resolutions

接受 Round 13 结论。R12-W1 已关闭。其余验收范围按业务对象保留。

## Round 14–15 受托操作简化

- reviewer: Codex 独立审查者 `/root/gate2`，增量审查，基线 `f43c83185`。
- 首次邀请增量通过。后续复核发现一项阻断与两项提醒。旧设计仍要求纯私域自建任务全部制卡，单纯禁止外发与明确不在聊天显示混用，验收未覆盖原卡结果与工具发现。
- 修正 S11b、S11c、任务领域和网关 delta、审批说明、工具指引及针对性验收。完整子树由 PA 创建并在主人私域内时沿用原资格。缺邀请期限和人数先问。无特别交代默认给主人，批准后在原卡显示。桌面操作指向原电脑清单。
- 闭环复审 **Approved**，0 CRITICAL / 0 WARNING。运行时实测单列于 M2、M3 和 review.md。

## Round 16

- reviewer: Codex 独立审查者 `/root/gate2`
- target: `6720d74c1..5c2dc721f` 及渠道分级更正
- review_mode: closure
- 保留原审批卡和原授权入口。新增接续、失效、历史最小投影的说明。首次复审发现第 124 行仍将“准备设置入口”判作实际授权，已更正。同步核实第 271、332 行与 agents-nodes 增量。
- 本人已收到的邀请原文仍属于聊天内容，旧操作的 settings_url 不保留。登录、授权和实际轮换均由本人完成。

### Verdict
Approved，0 CRITICAL / 0 WARNING。设计复审，运行时验证见 [审查记录](review.md)。

## Round 17

- reviewer: Codex 独立审查者 `/root/context_gate`
- target: `de6513d0fe32f242af12eec03f41c0f00022953a`，[修订 13](design.md#L367)，对照 `872628ea3`
- review_mode: delta
- mode_reason: M3 调整主 PA 常驻指引、目录摘要及 describe 的选择范围。沿用原字段、五种动作和业务执行入口。
- retained_from: Round 16。原子动作、审批与本人接手、恢复、客户端和迁移范围均未变。复用已有端侧旅程与录屏，不增加原型。
- started_at: 2027-01-02T14:31:56+09:00
- completed_at: 2027-01-02T14:32:57+09:00
- duration: 61 s
- Verdict: **Approved** · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **入口与权限。** 核对 `packages/product-contracts/src/pa-operation.ts`、`runtime-product-call.ts` 和 `im-gateway-inputs.ts`，operation 允许非空字符串。现有 `apps/im-server/src/pa-operations.ts:136–162` 在角色、工具过滤后仅匹配全名，单项结果的 queries 仍取自整份目录。修订 13 在同一位置缩小两者范围即可。以 chat 为例，查询名可含 chat.contacts，不应含 work.history，单查 chat.create_group 时查询名为空。领域本身不能用于办理。禁用和降权后保留直调拒绝，旧目录不构成授权。
- **Agent Context 设计检查。** DSH 的 `personal-security.ts:655–656,699–703` 和 CLI 的 `prompt-builder.ts:138–143`、`mcp/host-gateway.ts:471` 均已消费 product-contracts 的共享指引或定义。复用这些入口，保留主人指令、本人专属、披露和未知先查等当轮判断依据，具体步骤由操作说明或现有三个 personal-skills 提供。写作无需载入管理清单，办理时可按域查或直接查全名。与 [Gateway 增量](specs/gateway/personal-agent.md#L75) 的固定工具和按需细节一致，无需限定模型每次先查全目录或规定唯一调用顺序。
- **验收与预算。** 核实 `7d51c2b07` 和 `f9e5c221b` 的共同基线为 `2d16a620c`。用同配置、同口径对照系统指引、工具及三份摘要的净增量，区分常驻预算与加载后内容。保留 `node-management-context.test.ts` 的前缀、禁用断言及 `pa-catalog.test.ts` 的全量路由和降权验证，再补领域和单项边界。[审查安排](design.md#L424) 与修订 13 要求双引擎真实模型原始输入、发现与执行、审批或拒绝及业务回读，覆盖 product-journey-review 和 agent-context-review。受控出站和 MCP 比较用于量化。预算达标、真实交互与完整 CI 均待实施后核验。

### 历史问题闭环

Round 16 无未关闭问题，本轮未改变此前裁决条件。

### Issues

无。

### Recommendations

R17-R1 · [原表](design.md#L376) 的共享说明导出位置仍写 cli-runtime，实际两端已从 `@nano/product-contracts/capabilities` 引入。后续整理文档时可按现有来源更正。
