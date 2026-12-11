# feat-934 Design Review

## Round 1

### Metadata

- reviewer: Codex `/root`（本轮独立审查，未参与受审文档创作）
- reviewer target: `origin/preview/desktop-solo-all-phases` / `fc90ab0ec3a821a28b5245cb2b4c40d5ac9639a2`
- checkout: `/Users/czj/Repos/nano-multiagent/.worktrees/preview-desktop-solo-all-phases`
- review_mode: `full`
- mode_reason: 首轮 Gate 2；跨准入、对象权限、迁移、五端与模型 Context，需要完整核对首文档、决定、delta 和 milestone。
- started_at: `2026-12-11T19:03:47+09:00`（正式检查记录时间；此前已完成版本与流程读取）
- completed_at: `2026-12-11T19:10:54.000+09:00`
- duration: `427s`（正式检查记录至结论落盘，不含前置读取）
- 使用能力: `change-design-reviewer`，结合 `frontend-experience-review`、`agent-context-review`、`product-journey-review` 的设计阶段判断；原型通过 Playwright CLI 观察。

### Verdict

**Issues Found — 2 CRITICAL / 5 WARNING。未通过 Gate 2。**

单服务单团队、复用现有邀请与对象权限、在服务端集中确定准入的总体方向成立。以下问题会让实施或验收产生实质分歧，须先修订；本轮只写审查报告，没有修改设计或实现，也没有执行产品实现验收。

### Coverage 与证据

| 范围 | 实际核对与判断 |
|---|---|
| 版本和用户约束 | fetch 后确认远端与既有 preview worktree 均为受审 SHA，开工时该 worktree 干净。完整阅读 `spec.md`、`design.md` 与 15 份 delta；保留 preview 基线、不要求兼容存量使用体验，不扩展为多租户 SaaS。PA 的需求冲突见 R1-W1。 |
| 真实组装入口与现状 | 核对 `apps/im-server/src/main.ts` → `server.ts:490-504` 的身份、消息、PA、Work、媒体路由注册；`identity.ts:99-240` 的账号/空间/对象资格、`:1160-1215` 的审批停用、`:2045-2105` 的设备交接；`db.ts:8-98` 的真实开库与版本化事务迁移。不是只核测试替身。D1 的集中判定与 D2 的启动迁移落点合理。 |
| 客户端落点 | Web `app/router.tsx:61-69` 的 Solo 路由隐藏、`desktop/solo-mode.ts` 的判定与覆盖 store、`features/auth/membership-page.tsx` 的现有等待/申请/刷新流；iOS `App/NanoIMApp.swift:89-97` 的 `accountEnabled` 分流及 `Client/IMAuthModels.swift`；Desktop `config.rs` 的运行参数及本机工作区路径。单人公开申请冲突见 R1-W2。 |
| 架构与职责 | 继续由 IM 持有团队状态和授权，product-contracts 持有协议，Desktop 持有本机启动/切换，PA/DSH 只消费产品语义，没有新增运行时或跨包私有依赖。保留 `space_id` 列但收敛常量、复用 `company_initialization` 与邀请原子消费，比另加租户/角色管理层更符合本次目标。D13 必须补齐旧历史的读取权威，见 R1-C1。 |
| delta 的 canonical target 与保留场景 | 逐文件核对 target；机械比较全部 MODIFIED/REMOVED Requirement 标题均存在于 canonical，ADDED 无同名重复。改名/替换场景主要是空间与准入变化，任务 Thread、附件、Work、配对等既有保证有保留。iOS 旧成功分支未收窄造成矛盾，见 R1-W5。以“公开申请返回 pending 并留等待页”这一正确替代实现检验，当前 iOS delta 会错误判其不满足“注册成功直接进入主界面”。 |
| 模型 Context（设计模式） | 核对 D11 与 Context 表四类 Consumer，以及 `dsh-integration/src/features/task-graphs.ts:20` 的常驻文本。新任务文本按会话归属解释范围，优于继续讲 personal/company；披露枚举与手册同步有指定 owner。计划包含真实模型披露评测、PA 问答、创建助手轨迹和缓存前缀检查，未漏选 Context 能力。本轮没有模型运行证据，也不声称已通过实施 Context 审查；PA 最终权限决定须先按 R1-W1 统一。 |
| 原型和交互（设计模式） | 亲自渲染 `prototype.html`，观察 1280×900 与 390×844；操作申请提交→等待、宽屏审批浮层批准、窄屏抽屉拒绝、关闭返回、粘贴入口展开、空输入反馈、模拟拒绝和邀请失效态。标题/按钮区分申请与直接加入；审批入口在搜索与会话之间，处理反馈在行内；窄屏抽屉保留可辨认的身份和主动作，拒绝态提供邀请恢复入口。所观察画面没有发现需另报的视觉阻塞。后台实时与真实认证未实现，不作产品通过结论。 |
| 原型证据边界 | 作者 `design.md:446-447` 仅给 scratch 相对描述和 CSS 来源，没有可直接定位的现产品画面；本轮重新渲染了受审原型，未将原型背景当作当前产品截图，未宣称当前产品视觉一致性已验证。iOS 无 HTML 原型符合 skill，原生等待页/sheet/粘贴入口已有设计说明，实施后仍须模拟器观察。 |
| 旅程、迁移、录屏与五端 | G1/G2/G3 能力选择基本覆盖目标，三条录屏与可见旅程相称；Windows 复用共享 UI、CI 验包而不复制录屏可接受。启动迁移不另设手工 deployment-prompt 合理，功能与失败回滚计划在隔离副本进行，未要求生产测试写入。Docker 与 Desktop 真实载体的执行计划仍有替代缺口，见 R1-C2。 |
| milestone 与并行边界 | M1→M2 顺序且同一并行组，没有同时改同一共享契约的派工冲突；但可独立发布及退出标准不闭合，见 R1-W4。 |

原型证据根目录：`/Users/czj/.codex/visualizations/2026/12/11/01a2648e-489b-7363-ba67-5826b0638d5b/output/playwright/feat-934-r1/`。

- `feat934-r1-desktop.png`：1280 申请页。
- `feat934-r1-admin.png`：1280 管理员入口及展开浮层。
- `feat934-r1-mobile-sheet.png`：390 底部审批抽屉，批准首行后剩余两名申请人。
- `feat934-r1-rejected.png`、`feat934-r1-expired.png`：390 拒绝与失效邀请恢复入口。
- 同目录 `page-*.yml` 保留操作状态；这些是设计模拟证据，不是后端行为证明。静态服务唯一 404 为缺省 favicon。

### 历史问题闭环

首轮，无历史 issue 或 Author Resolution。

### Issues

#### R1-C1 — D13 删除参与者后，旧主人对纯 Agent 私聊的历史读取资格没有承接

- 位置：`design.md:178-182,345-349`；`specs/im/agents-nodes.md:44-47`。
- 证据：D1 将“全部参与者是本人或名下 Agent”的会话都定义为本人私有会话，包含只有两个本人 Agent 的 direct；D13 交接时将转移的 Agent 从其中移除，同时承诺旧主人仍可读历史。真实代码 `apps/im-server/src/conversation-access.ts:31-55` 的 owner 观察权依赖现存两名参与者与他们的当前 owner；`:readableConversationIds` / `conversationRowAccess` 同样从参与者或当前 owner 推导资格。
- 具体反例：A 的两个 Agent X/Y 在同一节点中有私聊，A 仅以 owner 旁观，没有真人 participant。将节点交给 B 后按 D13 删除 X/Y 的 participant，历史会话不再有 A 的成员或观察权来源；仅保留消息行不能兑现“A 仍可读取”。即使只转移其中一个，剩一名参与者也不满足现有两方观察条件。
- 后果：实施按设计完成仍会使原主人丢失已有历史入口。此处是方案缺少授权承接，不是要求恢复旧 personal 空间。
- 修订要求：明确旧历史只读归属如何在交接事务前后保存与查询，同时禁止新 owner/已移出 Agent 取得原会话权利；同步考虑后续同一 Agent 对再发起 direct 的去重边界。补“两个同主人 Agent 都被交接 / 只交接一个、原主人并非 participant”的验证。既有 Work/本机 workspace 随交接转移的已声明边界另保留，不把原聊天权限与 Work 内容混为一谈。

#### R1-C2 — 真实安装包与 Docker 迁移验收被 runbook 允许降级为源码宿主

- 位置：`design.md:483,527-541,547`；`specs/im/desktop-client.md` 的 Docker 迁移 Requirement。
- 证据：G3 写“Docker 镜像或非本机 im-server 自部署实例”；runbook 只给 `node apps/im-server/lib/main.js` 和 `target/debug/crewden-desktop --headless-host`。`build-desktop-archives.py` 加 seed archives 不等于实际 `.app`/安装包，headless host 也不是待审 Desktop 主窗口。没有导出归档→按其 compose 启动实际镜像→所有者/成员登录和数据回看的必做命令或交接步骤。
- 后果：worker 可按该 runbook 验证通过，却没证明官方包内 bootstrap/命名/切换、导出 compose、非 root 文件权限和初始化状态可用。这里 Docker 导出逻辑本身正被 D10 修改。
- 修订要求：普通共享后端场景可继续用隔离源码栈；将 Desktop 开箱/邀请与 Docker 导出恢复明确列为必须运行当前受审构建的安装产物和容器，补构建、入口、数据隔离、成功判据及回收步骤。资源不足须作为未完成项，不保留“或源码实例”的等价替代。按 `change-design-reviewer` 对真实交付载体证据方法的明确规则，此项为 CRITICAL。

#### R1-W1 — PA 固定私有还是可团队公开，首文档与设计继承的契约相反

- 位置：`spec.md:53,174-179` 对比 `specs/im/personal-agent.md:19-26`、`specs/im/agents-nodes.md` 的目录发现条款。
- 证据：首文档明确“个人助手固定为私有”及他人的 PA 不可见；delta 则明确保留“团队公开（默认）/私有”两档，其他有效成员可联系公开 PA；D11 还继续安排团队披露审核语义。
- 后果：实施者无法同时满足首文档的隐私验收和 delta；也无法确定随包手册应告诉用户 PA 能否被同事联系。当前 canonical 本就允许 PA 两档，因此不能由 reviewer 擅自要求删除现有公开能力。
- 修订要求：作者回到需求确定唯一边界，区分“PA 对外发现/联系”与“私人 Work/记忆仅主人可见”，同步首文档、design、delta 和 Context 样例。若保留现有两档，须修正首文档的固定私有承诺；若改固定私有，须把对应实现与回归范围写全。

#### R1-W2 — 单人团队只开启公开申请时，规则仍隐藏唯一审批入口

- 位置：`design.md:330-334`、D6；`specs/im/desktop-client.md:19-24`。
- 证据：精简条件只有 `solo_mode && active_member_count===1 && !invite_enabled`，delta 明确隐藏成员管理与加入申请处理入口；同一设计又允许本机团队独立开启公开申请。新访客只进入 pending，active 数仍为 1，也没有开启 invitation，精简条件继续为真。真实 Web 的 `SoloHiddenTeamRoute` 还会据该条件将成员管理送回 chat。
- 后果：选择公开申请这条合法路径的本机 owner 看不到审批入口，无法按“聊天内直接处理”的要求批准首位同事；关闭公开申请后已有 pending 仍可能被隐藏。
- 修订要求：明确申请提醒/处理的显示优先级不受单人精简隐藏，覆盖“仅公开申请、无邀请、已有 pending”和“关闭申请但 pending 未清空”；需要的状态进入共享投影，保证配对客户端一致。

#### R1-W3 — 官网“有邀请链接”入口只能处理官网同源邀请码，无法完成自托管团队的加入

- 位置：`design.md:298-315`；`specs/im/auth-tenancy.md` 的“加入团队落地页按公开申请开关呈现”。
- 证据：官网入口统一指向自身 `/join`，该页只解析“同源邀请码”，delta 也只接受指向当前服务的邀请；而首文档场景 6 将官网定义为下载与凭邀请加入的公共入口，团队可由其他人的 Desktop 或服务器托管。
- 具体路径：访客从官网点击“有邀请链接？加入团队”，粘贴同事自部署服务地址的有效邀请，按设计只能报无法识别，或被引到官方团队的申请页；无法进入邀请所指的团队。
- 修订要求：区分官网的跨服务加入入口和某团队自身的准入页。前者应按邀请目标导航或交给客户端，明确目标团队并不携带官网会话凭据；后者可以保留同源限制。不需要新增跨团队身份或联邦。

#### R1-W4 — M1 的可独立发布承诺与 M2 范围、退出标准互相依赖

- 位置：`design.md:351-355,431-440,543-548`。
- 证据：M1 退出要求整条“邀请链接加入即成为成员”的各 Scenario 通过，包含邀请失效和客户端粘贴加入；这两个能力明确放在 M2。持邀请注册页的 must-match 同时投影到 M1，但 register 四态在 M2；M1 负责全部服务端准入与去掉 none/旧申请，M2 才负责注册即申请的入口和等待交互。M1 又写将 `docs/specs` 归并，而当前 delta 包含 M2 未完成保证。
- 后果：M1 不是可按所列范围验收的独立发布状态，可能提前把 M2 目标写成 current，或迫使 worker 越界先做 M2；“旧流程仍可完成”也没有明确哪些接口/页面暂留。
- 修订要求：保留用户同意的两期安排，但逐项分配每期可运行状态与 Scenario 子集；将 M1 必需的最小认证/等待适配归入 M1，明确过渡接口和 M2 替换时点，按实际完成部分归并 delta。不要通过跳过失败验收来维持两期声明。

#### R1-W5 — iOS delta 的旧成功分支仍要求所有注册/OAuth 成功直接进入主界面

- 位置：`specs/im/ios-client.md:106-115`，对比同文件新增等待页与 `specs/im/auth-tenancy.md` 准入条款。
- 证据：OAuth exchange 后仍无条件“激活聊天分区并进入主界面”；邮箱 Scenario 仅以“启用邮件或持邀请”为前置，仍要求“注册成功后直接进入主界面”。新公开申请返回正常会话且状态 pending，这两条仍适用，却与新增等待页矛盾。当前真正组装入口 `App/NanoIMApp.swift:89-97` 已按 `accountEnabled` 分支，恰好应保留这种资格判定。
- 后果：严格遵循旧 delta 的实现会把待审批账号当已入队；正确留等待页的实现反被现有验收文字判错。
- 修订要求：将成功认证与准入分开，明确按返回状态路由；`active` 才进入首次设置/主界面，pending/rejected/suspended 进入对应受限页，并覆盖邮箱和 OAuth 两条路径。

### Recommendations

无另加的可选功能、架构重构或验证 Gate。修订后按真实影响选择下一轮模式；本轮没有提出尚未实现功能必须现在执行验收的要求。

### 资源与交付边界

仅新增本文件；未修改 `spec.md`、`design.md`、delta、原型或代码，未创建分支、提交、push。复用已有 preview worktree，留待作者修订。临时静态 HTTP 服务 `127.0.0.1:18794` 与本轮 Playwright session `feat934-review` 已关闭；未启动产品服务或触碰生产数据。主仓原有 dirty/untracked 内容未动。

### Author Resolutions

- **R1-C1** — `accepted`：核实 `apps/im-server/src/conversation-access.ts:31-55` 与 `messaging.ts:394-415`，`observerOwners` 与 `readableConversationIds` 依赖现存参与者及其当前 owner，移出参与者后纯 Agent 私聊确实会令原主人失去读取入口且旧 `direct_key` 会阻断后续直聊。已修订 `design.md`（D13、访问判定表、G1 审查与 M1 范围/退出标准）及 `specs/im/agents-nodes.md`：新增 `conversation_historical_readers` 持久化原主人历史只读归属，交接前入库并移出转移 Agent、单聊清空 `direct_key` 并只读、合并进 `conversationRowAccess`/`readableConversationIds`/`conversations("joined")`、容错空参与者列表，并增补四类交接自动化测试。
- **R1-C2** — `accepted`：核实 `design.md` G3 与 Runbook 确有将 Docker 迁移降级为“或非本机源码 im-server”及用 `--headless-host` 替代真实打包 Desktop 主窗口的表述。已修订 `design.md`（G3、Runbook for Reviewer、M1/M2 范围与退出标准）：普通 Web 共享旅程保留隔离源码栈；Desktop 开箱/命名/邀请/切换/导出改为必跑真实构建的 `Crewden.app` 隔离主窗口；Docker 空白初始化与导出迁移包恢复改为必跑真实 `Dockerfile` 镜像与导出 `docker-compose.yml`（本地 Docker 或同步更新后的 GitHub Actions `.github/workflows/docker-im.yml` `ubuntu-24.04` 真实容器），显式禁止以源码进程替代，资源缺失记为未完成缺口。
- **R1-W1** — `accepted`：核实 `spec.md` 初稿将 PA 误写为“固定为私有”，与 `spec.md` 自身非目标（“不改变助手可见范围本身的规则”）及现行 `docs/specs/im/personal-agent.md` 冲突。已修订 `spec.md`（勘误说明、目标模型表、隐私 Scenario）、`design.md`（对齐头与访问判定表）与 `specs/im/auth-tenancy.md`（`成员之间的私有内容互不可见` Scenario），统一保留 PA「团队公开 / 私有」两档协作范围（单人本机默认私有）且私人配置、记忆、主人私聊历史与私人 Work 始终仅主人可见。
- **R1-W2** — `accepted`：核实单人团队精简条件仅检查 `active_member_count===1 && !invite_enabled` 会遮蔽“仅开启公开申请”或“关闭公开申请但仍有 pending”的审批入口与 `/settings/company` 路由。已修订 `design.md`（D5、D6、D9、原型契约表）、`specs/im/auth-tenancy.md`、`specs/im/desktop-client.md`、`specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md`：将 `public_application_enabled` 与 `pending_request_count` 加入 `/auth/me.team` 共享投影，收紧单人精简条件为 `solo_mode && active_member_count===1 && !invite_enabled && !public_application_enabled && pending_request_count===0`，并明确待审批入口与成员管理优先级高于单人精简。
- **R1-W3** — `accepted`：核实官网「加入团队」落到仅解析同源邀请码的 `/join` 会阻断加入自部署/本机托管团队。已修订 `spec.md`（官网 Scenario）、`design.md`（D7、原型契约表）、`specs/im/auth-tenancy.md`（`/join` Scenario）与 `prototype.html`（粘贴跨源邀请链接的目标主机确认卡片）：同源/纯邀请码直达 `/register?invite=<code>`；跨源合法 `http(s)` 邀请链接先校验安全协议并原位展示目标团队主机与“不携带当前站点登录状态”提示，经用户确认后再前往目标服务（Desktop WebView 交由宿主切服），防开放重定向且不引入跨团队身份/联邦。
- **R1-W4** — `accepted`：核实 M1/M2 边界存在交叉（M1 退出标准含 M2 场景、原型行重复投影、M1 提前写 `docs/specs` 归并、未写 M1 最小过渡认证/状态页）。已修订 `design.md`（D12、原型对齐契约表、G3、Milestones 表）：明确 M1 的独立可运行过渡适配（`/register` 携带 `?invite=` 直入 `active`、`/membership` 移除申请/个人使用按钮并展示基础状态、设置页暂留审批）与精确 M1 Scenario 子集；将全部原型 `must-match` 行与剩余 Scenario 子集严格归入 M2；将 17 份 delta-spec 的 canonical `docs/specs/**` 归并统一移至 M2 完成后执行。
- **R1-W5** — `accepted`：核实 `specs/im/ios-client.md:106-115` 的 OAuth 与邮箱注册 Scenario 仍要求成功后无条件进入主界面，与新增等待页矛盾。已修订 `specs/im/ios-client.md`，明确令牌写入 Keychain 后按服务端返回的 `membership_status` 分流：仅 `active` 激活聊天分区并进入首次设置/主界面，`pending`/`rejected`/`suspended` 停留在对应受限状态页。
