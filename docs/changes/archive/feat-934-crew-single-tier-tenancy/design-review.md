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

## Round 2

### Metadata

- reviewer: Codex `/root`（沿用 Round 1 独立 reviewer，未参与作者修订）
- reviewer target: `origin/preview/desktop-solo-all-phases` / `740c49dd679126a82fe69983f6354333c2f5039a`
- checkout: `/Users/czj/Repos/nano-multiagent/.worktrees/preview-desktop-solo-all-phases`
- review_mode: `full`
- mode_reason: 修订不只是问题消歧，还新增历史读取授权表、扩展共享 `/auth/me` 状态、调整 milestone 和跨源加入交互；按 skill 用 full 复核这些变化与全局约束。未变化实现及原型区域沿用 Round 1 已取得证据，不重复启动产品验收。
- started_at: `2026-12-11T21:07:58+09:00`
- completed_at: `2026-12-11T21:11:55.000+09:00`
- duration: `237s`
- 能力: `change-design-reviewer` + 前端体验、Agent Context、产品旅程的设计模式；新增原型交互用 Playwright CLI 实际观察。

### Verdict

**Issues Found — 1 CRITICAL / 0 WARNING。**

原 7 项问题中 **6 项 closed，R1-C2 still-open**。产品模型与交接历史权限的主要修订已收口；剩余问题集中于真实产物验收 runbook 的可执行性与版本/资源隔离。没有新增产品功能或架构方向要求，不把尚未实施视为缺陷。

### Coverage 与证据

| 范围 | 本轮判断与证据 |
|---|---|
| 版本与独立性 | fetch 确认远端和本地 checkout 都是 `740c49dd6`，开工时 clean。对比 `fc90ab0ec..740c49dd6`，9 个变更文件全部属于本 unit 文档/原型，无产品代码变化；阅读全部本轮 diff 和 Author Resolutions，并核对受影响代码的真实入口。 |
| 用户约束与需求 | 单服务单团队、preview 基线、邀请和公开申请、不新增全局账号/联邦、不为存量单独承诺迁移体验均保留。PA 首文档现以勘误说明与既有两档契约、非目标对齐。用户本轮前确认的“交接后旧主人不能继续使用两个 Agent、只为看历史”由 D13 的历史读者和 direct 只读承接，不授予旧主人新 owner 的控制权。 |
| 现状与架构 | `retained_from: Round 1`：IM 负责成员与会话权限、共享契约负责状态、Desktop 负责本机宿主、PA/DSH 消费语义的边界未改。重新核对 `conversation-access.ts`、`messaging.ts:394-405` 和 `task-graphs.ts:609-650`：将历史只读资格落在会话授权层并接入列表/搜索，能服务消息和按会话读取的附件/任务详情；没有另造 Agent 使用权限或执行循环。D13 的独立只读记录有具体必要性，纯参与者关系无法表达原 owner 非 participant 的历史读取权。 |
| 新 D13 的数据/授权闭合 | `design.md:347-364` 在更新 owner 前记录历史读者，删除转移 Agent，清空 direct key，归档 direct 的留下主体也只读；覆盖 X↔Y 都转移、X↔Z 部分转移、A↔X、新 direct 隔离。账号停用仍先失权，旧主人不靠历史记录获得新 Agent 控制权。本机 Work/workspace 转移边界仍显式保留。`specs/im/agents-nodes.md:44-47` 对应用户可观察的列表/搜索/历史/附件与禁止重用旧会话保证。 |
| 共享接口与客户端 | D5 新增 `public_application_enabled` / `pending_request_count`；普通成员 count 恒为 0，审批状态不泄露。D6/D9 与 Desktop/Web/iOS delta 一致赋予申请处理优先级，覆盖关闭申请但 pending 留存。邮箱和 OAuth 的 iOS 成功分支现按成员状态进入，符合真实 `App/NanoIMApp.swift:89-97` 的资格分流入口。 |
| delta 完整性 | 完整检查本轮 5 份修改后的 area delta，其他 10 份 `retained_from: Round 1`（diff 证明未变）；canonical targets 不变。用“仅公开申请、仅 owner active、存在 pending”以及“邮箱/OAuth 成功返回 pending”检查条件交叠，原先冲突已消除。后者可正确停留等待页而不再被旧成功条款误判。 |
| 模型 Context | `retained_from: Round 1`：D11 与四类 Consumer 的样例/真实模型证据安排未变；更新 PA 首文档后与现行公开/私有权限语义一致。D9 修改单人精简条件后，`agent_creation` 默认档位也在 auth delta 中同步，需按既有 M1 真实创建轨迹计划验收。此处只判断方案与证据方法，不声称已运行模型。 |
| 前端新增设计 | D7 将跨源目标解析、原位确认、Desktop 宿主承接写清；确认前不导航，目标凭据不从当前站传递，满足官网加入自托管团队的目标。亲自打开受审原型 `/prototype.html#s3`，粘贴 `https://design-team.example.com/register?invite=demo-r2`，观察目标主机卡片，取消保留输入并回焦点，再确认进入模拟邀请注册态。1280×900 和 390×844 下目标主机、取消和前往动作均可辨认，窄屏主机换行不遮挡操作。静态模拟不证明真实跨源导航/鉴权正确，这些仍由 M2 旅程兑现。 |
| 未变原型/平台 | `retained_from: Round 1`：申请/等待/审批浮层和抽屉的结构与行为本轮未改；沿用前轮实际画面与操作结论。iOS 仍由原生设计说明和后续模拟器旅程承接，不要求补 HTML 原型。当前产品视觉基线的证据限制保持原记录，不把静态背景当作运行产品。 |
| milestone 与 current 边界 | D12 和 M1/M2 表现已指定最小过渡准入/等待页及设置审批，邀请失效、自动进入、聊天审批、跨源与粘贴加入归 M2；持邀请 must-match 只归 M2。canonical 归并明确在 M2 完成后，避免提前宣称未来目标已实现；顺序执行无并行文件冲突。 |
| 迁移、载体与录屏 | 启动事务迁移及副本验证、三条关键录屏安排保留。G3 已明确 Desktop 必用 `.app`、Docker 必用真实镜像且无资源时记缺口。进一步读实际打包脚本和 compose 后发现 runbook 仍不能按其声称得到受审隔离产物，详见 R1-C2。 |

本轮原型证据：`/Users/czj/.codex/visualizations/2026/12/11/01a2648e-489b-7363-ba67-5826b0638d5b/output/playwright/feat-934-r2/`，含 `feat934-r2-wide.png`、`feat934-r2-narrow.png` 和 `page-*.yml` 操作状态。没有访问示例目标服务器，确认动作是原型内部模拟。

### 历史问题闭环

| Issue | Author Resolution | 本轮独立核实 | 状态 |
|---|---|---|---|
| R1-C1 | 新增历史读者表、交接前记录、清 direct key、扩展读取投影与四类测试 | D13 与 agents-nodes delta 已把原主人的只读历史权和 Agent 当前使用权分开，真实会话读取与任务写入校验落点能够承接；不再依赖已移除的两个参与者来找原 owner | **closed** |
| R1-C2 | 必用真实 `.app` 与 Docker，补本地/CI runbook | 强制真实载体原则已修正；但 `.app` 命令带提前返回参数，空白容器命令仍使用发布镜像/默认资源，未满足可执行且隔离的受审产物验收 | **still-open** |
| R1-W1 | PA 固定私有改为两档，私人数据仍仅主人 | 首文档勘误、目标模型、隐私 Scenario、auth delta 与 PA 既有条款一致 | **closed** |
| R1-W2 | 共享投影增加申请开关/数量并提高审批入口优先级 | D5/D6/D9 与 Web/Desktop/iOS delta 均覆盖仅申请与关申请留 pending 情形 | **closed** |
| R1-W3 | 跨源邀请先展示目标主机，经确认前往 | D7 与 auth delta 闭合；新增原型宽窄屏已观察取消、返回输入与确认路径 | **closed** |
| R1-W4 | M1 过渡适配、准确 Scenario 子集、M2 才归并 | D12/原型投影/Milestones 一致，不再要求 M1 验 M2 邀请失效与粘贴功能 | **closed** |
| R1-W5 | 邮箱/OAuth 按状态路由 | iOS delta:107-116 显式区分 active 与 pending/rejected/suspended | **closed** |

### Issues

#### R1-C2 — 仍开放：真实产物要求已补齐，但 runbook 尚不能生成/选择本轮隔离产物

沿用同一 Issue ID，不重新创建重复问题。本轮范围已收窄到 `design.md:548-549` 的具体命令：

1. **Desktop 命令不会生成其下一步要启动的 `Crewden.app`。** `package-macos-desktop.py ... --app-out "$PKG_DIR/Crewden.app" --skip-dmg` 看起来像只跳过 DMG，实际 `scripts/package-macos-desktop.py:132-135` 在生成 seed archives 后立即 `return`；创建 `.app` 的逻辑从 `:143` 才开始。新 `$PKG_DIR` 中下一条启动命令会找不到文件；若目录恰有旧包，则可能启动旧产物。**修订最小动作**：使用该脚本实际支持的完整打包命令（去掉 `--skip-dmg` 即可），并确保主窗口运行包对应受审构建。不要求为此新增打包功能。
2. **空白 Docker 分支没有使用刚构建的镜像，且缺少本机隔离。** 文档先构建 `crewden-im:feat-934`，随后只说按根 `docker-compose.yml` 启空白实例；该文件 `:3` 固定为 `ghcr.io/mrchen116/crewden-im:latest`，并不读取 `CREWDEN_IM_IMAGE`，`:6` 固定 `container_name: crewden-im`，`:26-30` 使用默认 project 下的命名卷。清理命令也直接对根 compose 执行 `down -v`。因此本地分支会检查发布版，而不是本轮构建；若宿主已有同默认项目栈，还会与其容器/数据卷冲突，清理不能证明仅删除本轮资源。**修订最小动作**：明确生成空白验收专用 compose/override，绑定当前构建镜像、独立 project/容器名/卷，启动与清理使用同一组隔离参数；或只选已隔离的 CI 路径。当前 `.github/workflows/docker-im.yml:157-165` 已有 image override 可复用；其干净 CI runner 前提不能直接搬成通用本机命令。迁移包分支已有 `CREWDEN_IM_IMAGE` 和 `-p feat934-mig`，本条并不否定它。

这些是源码与命令的直接证据，不是对将来实现的猜测。本轮没有实际执行打包或 Docker 清理命令。修正两处即可针对 R1-C2 做 closure 复审，无需重开产品设计或重跑全量原型。

### Recommendations

- **R2-R1（非阻塞）**：D12、Milestones 和 Author Resolution 中写“17 份 delta-spec”，当前 `specs/` 实际为 15 份；建议改为“全部 delta-spec”避免以后数量再漂移。这不影响本轮需求覆盖判断。

### 资源与交付边界

仅向本文件追加 Round 2，保留 Round 1 与作者 resolutions；未修改设计、原型、契约或代码，未提交/推送。临时静态服务 `127.0.0.1:18795` 与 Playwright session `feat934-r2` 已关闭；未运行产品栈或操作任何 Docker 资源。既有 preview worktree 保留供作者修订。

### Author Resolutions

- **R1-C2** — `accepted`：核实 `package-macos-desktop.py` 的 `--skip-dmg` 在创建 `.app` 前返回，根 compose 固定发布镜像和容器名。已修订 Runbook：完整打包并显式记录受审 SHA，使用全新产物目录、校验二进制；空白 Docker 用覆盖 image/container_name 的 override 和唯一 project 隔离卷，启动/清理参数一致，并检查实际 image ID。迁移实例也使用本轮镜像及唯一 project。此轮仅核对命令与源码，不宣称尚未实施的真实产物验收通过。
- **R2-R1** — `accepted`：当前确为 15 份 delta；设计改写为“全部 delta-spec”，保留前轮 reviewer 与 author 历史原文。


## Round 3

### Metadata

- reviewer: Codex `/root/feat934_design_review`（本轮独立 reviewer，未参与作者修订）
- reviewer target: `preview/desktop-solo-all-phases` / `740c49dd679126a82fe69983f6354333c2f5039a` 加本轮未提交 `design.md` 与 Round 2 后 Author Resolutions。
- checkout: `/Users/czj/Repos/nano-multiagent/.worktrees/preview-desktop-solo-all-phases`
- review_mode: `closure`
- mode_reason: 独立核对工作区 diff 后确认本轮仅修改 Runbook 和 delta 数量措辞；产品决定、接口、delta 内容、原型与 milestone 责任边界未变。围绕 R1-C2 的命令可执行性和产物隔离闭环，未扩大为实现验收。
- started_at: `2026-12-11T21:46:39+09:00`
- completed_at: `2026-12-11T21:48:15+09:00`
- duration: `96s`
- 能力: `change-design-reviewer`；`product-journey-review` 仅用于设计阶段核对真实产物与证据方法。

### Verdict

**Issues Found — 1 CRITICAL / 0 WARNING。**

R1-C2 的 Docker 部分已关闭，Desktop 提前返回问题也已修复；但新加入的签名前后二进制 SHA256 必须相等这一前置条件不符合实际打包脚本，会阻断正常 `.app` 的启动验收，因此 R1-C2 仍开放。其余 6 项问题沿用 Round 2 的 closed 判断。本轮不要求尚未实施的产品提前验收。

### Coverage 与证据

- `retained_from: Round 2`：需求、架构职责、历史只读授权、共享投影、模型 Context、原型、客户端准入与 M1/M2 范围保持原结论。依据是 `git diff -- design.md` 仅 30 行新增、4 行删除，内容限于 Runbook 与“全部 delta-spec”；所有 delta 和原型本轮无 diff，故未重复全量审查或原型操作。
- Desktop：`design.md:548,575` 已去掉 `--skip-dmg`，与 `scripts/package-macos-desktop.py:134-155` 的控制流一致；`--source-commit` 在脚本 `:67,83-124` 被解析并传给 archive 构建，`scripts/build-desktop-archives.py:458-476` 将其写入 metadata。新建目录与干净受审提交约束能防止旧 `.app` 复用。但 `package-macos-desktop.py:170-173` 会在复制 binary 后重新签名，新增 SHA256 相等判据未考虑这一步，见 Issues。
- Docker：`docker-compose.yml:3,6,26-30` 的发布 image、固定 container_name 与 project 内命名卷都已被本轮方案正确处理。`design.md:549,553-577` 的 override 覆盖 image/container_name，唯一 `BLANK_PROJECT` 隔离命名卷；启动和清理都带同一 `-p`、基础 compose、override 与端口。展开配置与实际容器 image ID 核验可确认本轮镜像，端口占用时替换并保持一致的约定已写明。
- 迁移 compose：`apps/im-server/src/docker-migration-export.ts:200-240` 的 init 与主服务均消费 `CREWDEN_IM_IMAGE`，无固定 container_name，卷无外部 name；独立 `MIG_PROJECT` 和本轮导出目录与实际生成器一致。源码中的旧注册变量属于 M1 已列明的实施范围，不要求本阶段已完成替换。
- R2-R1：实际 `specs/` 为 15 份，D12 和 M2 已改为“全部 delta-spec”；保留旧 reviewer/author 原文正确，不需改写历史证据。

### 历史问题闭环

| Issue | Author Resolution | 本轮独立核实 | 状态 |
|---|---|---|---|
| R1-C2 | 完整打包、受审 SHA、新目录、二进制校验；Docker override、唯一 project、image ID 与同参数清理 | Docker 及提前返回均已修正；新 SHA256 相等判据会被打包内的 codesign 改写破坏 | **still-open** |
| R2-R1 | 17 份改为全部 delta-spec | 当前 15 份，设计现已去除易漂移的硬编码数量 | **closed** |
| R1-C1、R1-W1～R1-W5 | Round 2 已关闭 | `retained_from: Round 2`，本轮 diff 不触及相应决定或证据 | **closed** |

### Issues

#### R1-C2 — 仍开放：打包后 SHA256 必须等于原始 release binary 的条件与 codesign 冲突

- 位置：`design.md:575`。
- 直接源码证据：`scripts/package-macos-desktop.py:154` 复制 release binary，随后 `:170-173` 执行 `/usr/bin/codesign --force --deep --sign - <app_bundle>`。签名会修改 app 内 Mach-O 的签名数据；不能将签名后的完整文件 hash 与原始 cargo 产物相等当作启动前置。
- 独立受控核验：在系统临时目录用 clang 构建最小 Mach-O，复制到具有 `CFBundleIdentifier=work.crewden.desktop`、`CFBundleExecutable=crewden-desktop` 的 `Crewden.app`，执行与打包脚本完全相同的 codesign 参数。复制后 `before_sign_equal: True`，签名后 `after_sign_equal: False`；raw SHA256 为 `fde1239b9adb12fc54eaca66f6b5a6c70d1f95587952baad023a21900c7e6d95`，app binary SHA256 为 `e0ad4906a7848ab8755b608ab5303b72b7084055bce2487923526493786eeeb9`。这是签名阶段语义核验，不是假称构建了本产品。
- 后果：按照 Runbook 严格执行会把正常签名产物误判为不是本轮构建，无法进入必验的真实 Desktop 主窗口旅程。问题仍属于同一 R1-C2 的验收前置可执行性，沿用原 Issue ID，不新增产品要求。
- 最小修订：保留干净受审 SHA、全新产物目录、构建日志及 seed metadata；将签名后 `.app` hash 作为独立产物指纹记录，不要求与签名前 release binary 相等。如果需要复制一致性检查，应限定到签名前阶段。无需修改打包功能或增加新的验收 Gate。

### Recommendations

无其他阻塞项或可选功能建议。修订上述一句签名判据即可再次做 closure；无需重开产品设计或重跑全部原型。

### 资源与交付边界

仅追加本 Round 3，保留全部历史及 Author Resolutions；未修改 design、delta、原型或代码，未提交/推送。未启动产品、Docker 或操作生产；临时签名语义实验目录已由 TemporaryDirectory 自动清除。现有 preview worktree 及作者未提交修改保留。

### Author Resolutions

- **R1-C2** — `accepted`：打包脚本复制后执行 codesign，签名会修改 Mach-O，签名前后 hash 相等并非正确成功判据。Runbook 改为记录签名后可执行文件及 DMG 的 SHA256，以干净受审 checkout、完整构建日志及 seed manifest 的 source_commit 核对来源；不比较签名前后二进制相等。


## Round 4

### Metadata

- reviewer: Codex `/root/feat934_design_review`（沿用 Round 3 独立 reviewer，未参与作者修订）
- reviewer target: `preview/desktop-solo-all-phases` / `740c49dd679126a82fe69983f6354333c2f5039a` 加当前未提交设计与 Round 3 后 Author Resolutions。
- checkout: `/Users/czj/Repos/nano-multiagent/.worktrees/preview-desktop-solo-all-phases`
- review_mode: `closure`
- mode_reason: 本次只将签名前后 hash 必须相等改为签名后产物指纹及 seed 来源核验；不改变产品方案、接口、delta、原型、milestone 或真实载体验收要求。核实 R1-C2 剩余问题即可。
- started_at: `2026-12-11T21:48:52+09:00`
- completed_at: `2026-12-11T21:49:36+09:00`
- duration: `44s`
- 能力: `change-design-reviewer`；沿用产品旅程设计模式的真实载体要求。

### Verdict

**Approved — 0 CRITICAL / 0 WARNING。**

R1-C2 已关闭，全部历史阻塞项闭环。此裁决是 Gate 2 设计批准，不代表尚未实施的 Desktop、Docker 或其他产品旅程已通过验收。

### Coverage 与证据

- `design.md:575` 现要求在干净受审提交和新目录完整打包，记录签名后 `.app` executable 与 DMG 的 SHA256，核对 seed manifest 的 `source_commit == REVIEW_SHA`，并明确不比较签名前后 binary 的 hash。与 `package-macos-desktop.py:154,170-184` 的复制、codesign 和生成 DMG 顺序一致，已消除 Round 3 实验确认的错误前置条件。
- 来源核验仍保留：`package-macos-desktop.py:83-124` 解析并传递受审 SHA；`build-desktop-archives.py:475-476,552-573` 将 `source_commit` 写入 descriptor 与 manifest release metadata；`package-macos-desktop.py:158-164` 将这两份 JSON 放入新 `.app` 的 seed archives。记录签名后产物指纹不会削弱受审版本归属。
- `retained_from: Round 3`：Desktop 完整打包不提前返回、新建隔离目录，以及 Docker override、唯一 project、image ID、端口和同参数清理结论保留。本次未改这些命令，也未增加打包功能要求。
- `retained_from: Round 2`：其他 6 项历史问题闭环、需求与架构职责、delta、共享状态、Context、原型及 M1/M2 责任边界保持。工作区仍仅 design 与 design-review 两文件有改动；本轮修订限于签名判据，不触发全量重审。
- `git diff --check` 通过。未重复签名实验，其直接证据保留在 Round 3；本次修改与该证据完全对应，无需重复实验或提前构建产品。

### 历史问题闭环

| Issue | Author Resolution | 本轮独立核实 | 状态 |
|---|---|---|---|
| R1-C2 | 记录签名后 executable/DMG 指纹，以干净 checkout、完整构建日志与 seed source_commit 核对来源 | 新判据与复制后 codesign 的真实顺序一致；Round 3 已核实 Docker 隔离和完整打包，本轮消除最后的签名 hash 冲突 | **closed** |
| R2-R1 | 数量改为全部 delta-spec | `retained_from: Round 3`，无进一步变化 | **closed** |
| R1-C1、R1-W1～R1-W5 | Round 2 已完成对应修订 | `retained_from: Round 2`，本次不触及对应设计和证据 | **closed** |

### Issues

无。

### Recommendations

无新增建议或 Gate。进入实施后按现有 G1/G2/G3 与 M1/M2 计划完成真实产品验收。

### 资源与交付边界

仅追加 Round 4，保留前轮结论、实验和全部 Author Resolutions；未改设计、delta、原型或代码，未提交/推送。未启动任何临时服务或产品，没有待回收的新资源。preview worktree 与作者未提交修改保留。

## Round 5 · 邀请与切换增量

独立审查 invite_delta_design，Approved，0 critical / 0 warning。核实普通和本机邀请均保存创建者，不能推断转发者。按 s1 在 1280 / 390 保留浅色横幅与次行。失效时不提供邀请人字段，既有公开团队名仍可能包含人名。桌面切换沿用已保存团队和宿主管理接口。
