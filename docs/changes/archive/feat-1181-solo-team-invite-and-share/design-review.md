# Design Review: feat-1181-solo-team-invite-and-share

## Round 1

- **reviewer_target**: Independent Gate 2 Design & UX Reviewer (`change-design-reviewer` + `frontend-experience-review` design mode)
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 review covering `spec.md`, `design.md`, `prototype.html`, three delta-specs (`specs/im/desktop-client.md`, `specs/im/auth-tenancy.md`, `specs/im/agents-nodes.md`), and real codebase assembly points.
- **started_at**: `2026-12-27T03:21:26+09:00`
- **completed_at**: `2026-12-27T03:27:01+09:00`
- **duration**: `5m 35s`

### Verdict

**Issues Found** (`Changes Requested`) — **5 CRITICAL**, **5 WARNING**

### Coverage 与证据

- **现状断言与真实代码落点**：核实了 `packages/product-contracts/src/im-identity-http.ts`、`packages/product-contracts/src/im-http-query.ts`、`packages/product-contracts/src/desktop-http.ts`、`apps/im-server/src/schema.sql`、`apps/im-server/src/identity-routes.ts`、`apps/im-server/src/identity.ts`、`apps/im-server/src/contacts.ts`、`apps/im-server/src/messaging.ts`、`apps/im-server/src/agent-status.ts`、`apps/desktop/src/local_im/network.rs`、`apps/desktop/src/host_server/tests/solo_network.rs`、`src/IM/frontend/src/app/shell/app-shell.tsx`、`src/IM/frontend/src/desktop/desktop-workspace-switch-dialog.tsx`、`src/IM/frontend/src/desktop/team-invite.ts`、`src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx`、`agent-detail-page.tsx`、`agent-create-page.tsx`、`src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx`、`src/IM/frontend/src/features/auth/register-page.tsx`、`oauth-complete-page.tsx`、`team-invite-form.tsx`、`src/IM/frontend/src/features/people/people-directory-page.tsx`、`src/IM/frontend/src/features/settings/company/company-invites-card.tsx`、`src/IM/ios/NanoIM/Features/Auth/TeamInvite.swift`，以及 `scripts/docs_check.py`（通过：259 sources / 77 routes）、`scripts/check_platform_parity.py`、`scripts/ci_change_scope.py`、`scripts/check_desktop_acceptance.py`。
- **架构与复用判断**：整体架构方向成立。在 `AppShell` 挂载单一 `<SoloTeamInviteModalHost />` 承接多入口并把新逻辑抽离至独立 `features/team-invite/` 目录，既规避 `agent-detail-page.tsx`（2711 行）继续膨胀，也避免重复挂载和路由切换中断；复用既有 `getDesktopSoloNetwork` / `updateDesktopSoloNetwork`、`getSoloTeamHosting` / `updateSoloTeamHosting`、`updateTeamSettings`、`updateAgentConfig`、`renderSafeQrSvg`、`useClipboardWrite` 与 `createConversation`，无越权依赖或 DSH/节点边界违规；确认无 Agent Context 影响，无一次性迁移需求，Stage 4 审查编组（`change-code-review` + `frontend-experience-review` + `product-journey-review`）与 2 条关键旅程录屏安排与改动面相称。
- **原型独立实操与 UX 评审**（`frontend-experience-review` 设计模式）：使用 Playwright 无头 Chromium 实际加载并交互操作 `docs/changes/feat-1181-solo-team-invite-and-share/prototype.html`（`1320×920` 与 `960×680` 视口，0 条控制台/页面错误）。
  - 决策明确、环境真实、变化可辨、场景可控四项核心标准总体达标：实测「标出本次新增」开关切换对 `.desktop-rail-workspace-pill`、`.rail-subtle-action`、`.chat-header`、`.modal` 的布局坐标变化为精确 `0px`，且关闭后不残留评审标签、不重置弹窗内已输入的团队名称与勾选状态；模拟开启失败可原位报错并在重试后恢复。
  - 在交互完整性与日常体验中发现具体缺陷：缺失「重新生成邀请码 / 关闭团队邀请」控制（见 `R1-C3`），以及 Toast 叠压主按钮、展开二维码挤压助手列表、已开团改团队名未持久化（见 `R1-W5`）。
- **Delta-spec 核对**：核对了全部三份 delta-spec 与 `docs/specs/im/{desktop-client,auth-tenancy,agents-nodes}.md` 的锚点标题和既有 Scenario 保留情况。三份文件的 Requirement 标题锚点均准确匹配，但 `specs/im/agents-nodes.md` 误截断了既有收紧范围条款（见 `R1-C5`），且 `specs/im/desktop-client.md` 保留的「重新生成邀请码 / 关闭团队邀请」条款在方案与原型中均无落点（见 `R1-C3`）。

### Issues

#### `R1-C1` [CRITICAL] — `invite-preview` 契约漏改 `im-http-query.ts` 查询白名单且 `avatar_variant` 类型声明错误（将致运行时 500）
- **具体位置**：`design.md` 「现状分析 · 涉及范围」「接口与数据流 · 1. 共享契约增量」「Milestones (`M1-solo-team-invite-and-share`)」
- **证据**：
  1. `packages/product-contracts/src/im-http-query.ts:28` 定义了 `'GET /im/v1/auth/invite-preview': fields(['code'], [])`。`identityRequests.invitePreview` 调用的 `imRequestPath`、`apps/im-server/src/identity-routes.ts:965` 的 `query(request, identityHttp.invitePreview.route)` 以及 `scripts/generate-client-contracts.ts` 均以 `imHttpQueries` 为查询键唯一白名单。`design.md` 及 M1 文件范围完全遗漏 `packages/product-contracts/src/im-http-query.ts`。
  2. `design.md` §1 将 `invitePreviewAgent.avatar_variant` 声明为 `z.string().nullable().optional()`，但数据库 `apps/im-server/src/schema.sql:68` 定义为 `avatar_variant INTEGER CHECK (avatar_variant BETWEEN 0 AND 23)`，且全仓所有契约（`im-chat-http.ts:24`、`im-contacts.ts:9`、`im-control-catalog.ts:32`、`im-personal-http.ts:12`、`desktop-local-wire.ts:101`）均为整数 `number`（如 `z.number().int().min(0).max(23).nullable().optional()` 或 `z.int().nullish()`）。
- **未修后果**：
  - 未更新 `im-http-query.ts` 将导致前端 `imRequestPath` 或服务端 `query()` 直接拒绝 `?agent=` 参数，且生成的 `GeneratedContracts.swift` / `NativeHTTPValidation.js` 不同步。
  - `avatar_variant` 按 `z.string()` 解析时，只要被分享的数字员工设置了任意整数头像（`0..23`），`identityHttp.invitePreview.response.parse(...)` 将直接抛出 Zod 校验异常并返回 500。
- **修订要求**：将 `packages/product-contracts/src/im-http-query.ts` 纳入设计增量与 M1 文件范围（将 `GET /im/v1/auth/invite-preview` 改为 `fields(['code'], ['agent'])`），并将 `invitePreviewAgent.avatar_variant` 修正为整数类型（`z.number().int().min(0).max(23).nullable().optional()`）。

#### `R1-C2` [CRITICAL] — `invite-preview` 泄露仅主人可见的私有 `agent_profiles.description` 字段，且未校验 Owner 有效状态与 `space_id`
- **具体位置**：`design.md` 「接口与数据流 · 1 & 2」、`specs/im/auth-tenancy.md`
- **证据**：
  1. `docs/specs/im/agents-nodes.md:1595-1609`（「Requirement: 非个人助手签名与原可见范围一致」）明确规定：**「旧介绍（`agent_profiles.description`）仅主人可见」「旧介绍未经主动选择不公开」**，对外公开简介的唯一合法字段是 `agent_signatures.signature`（对照 `apps/im-server/src/contacts.ts:15,24`：`LEFT JOIN agent_signatures s ON s.agent_id=ap.agent_id AND s.owner_id=ap.owner_id`，对外始终返回 `s.signature` 而非 `ap.description`）。
  2. `design.md` §2 的 SQL 直接在未登录公开接口 `GET /im/v1/auth/invite-preview` 查询并返回 `p.description`，且未关联 `users` 校验 owner 真人账号处于 `membership_status = 'active'`（对照 `contacts.ts:38-51`）与 `p.space_id = 'company:default'`。按 `docs/specs/im/auth-tenancy.md` 契约，已停用成员名下 Agent 暂停服务且不可被其他成员访问/建聊。
- **未修后果**：未登录访客持任意有效邀请链接即可读到团队公开助手仅主人可见的私人 `description` 备注，构成隐私越权泄露；同时已停用成员名下的不可用助手仍会展示在注册落地页，导致新同事注册后建直聊必败。
- **修订要求**：
  - `invite-preview` 查询改为 `LEFT JOIN agent_signatures s ON s.agent_id = p.agent_id AND s.owner_id = p.owner_id`，仅返回公开签名字段（`signature` 或映射后的公开简介，空值不回退到 `p.description`），绝不读取/暴露 `agent_profiles.description`；
  - SQL 补充 `p.space_id = 'company:default'` 与 owner 真人账号 `membership_status = 'active'` 校验（与 `contacts.ts:38-51` 保持同一 owner 解析口径），并同步更新契约字段名与 `specs/im/auth-tenancy.md`。

#### `R1-C3` [CRITICAL] — 瘦身 `/settings/remote-access` 后丢失既有契约的「重新生成邀请码」与「关闭团队邀请」操作入口
- **具体位置**：`design.md` 「架构总览」「前端原型」「现有 UX grounding」、`prototype.html`、`specs/im/desktop-client.md`
- **证据**：
  - 本 unit 自写的 `specs/im/desktop-client.md` L48-49 明确保留了既有契约：
    > **WHEN** 所有者重新生成邀请码或关闭「开启团队邀请」
    > **THEN** 旧邀请码立即失效，关闭开关后阻止新账号注册，已加入成员与既有群聊继续正常工作
  - 现状 `src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx:705-780` 提供 `toggle-team-invite-btn`（`updateSoloTeamHosting({ invite_enabled: false })`）与 `rotate-team-invite-btn`（`updateSoloTeamHosting({ invite_enabled: true, rotate_invite: true })`）。
  - 本次方案撤掉了 `/settings/remote-access` 第 3 步卡片、仅留顶部「管理邀请」按钮呼出统一弹窗，但统一弹窗已开启态（见 `design.md` 与 `prototype.html` `renderInviteModal`）与瘦身后的多设备页均**未提供**「重新生成邀请码」与「关闭团队邀请」入口。
  - `/settings/company` 下的 `CompanyInvitesCard` 操作的是 `/im/v1/company/invites`，**不会更新 `solo_team_hosting.invite_enabled`**（见 `apps/im-server/src/identity.ts:2709-2830`），因此无法替代 Solo 托管邀请开关或 Solo 邀请码轮换。
- **未修后果**：所有者开启小团队后一旦链接外泄，在全应用内找不到关闭 Solo 团队邀请或轮换当前 Solo 邀请码的 UI 入口，直接违背 `specs/im/desktop-client.md` 契约并造成安全治理回归。
- **修订要求**：在统一「邀请同事」弹窗已开启态的次级管理区（如不抢占主按钮视觉权重的「重新生成链接 / 关闭邀请」轻量操作或折叠管理项）及/或 `/settings/remote-access` 顶部状态条明确承接 `rotate_invite` 与 `invite_enabled: false`，同步补齐 `prototype.html` 与 `M1-R2`/`M1-R5` 退出标准。

#### `R1-C4` [CRITICAL] — `updateDesktopSoloNetwork` 的 HTTP 200 软失败语义、双通道并存时的链接选择，以及「已开团但网络已关闭」断层态未闭环
- **具体位置**：`design.md` 「关键决策 · 3」「接口与数据流 · 4 & 5」
- **证据**：
  1. 核查 `apps/desktop/src/local_im/network.rs:153-176` 与 `apps/desktop/src/host_server/tests/solo_network.rs:199-208`：`PUT /desktop/v1/solo/network` 在 Tailscale 端口 443 被占用/未登录失败、或开启局域网但本机无可用局域网 IPv4 时，返回 **HTTP 200 OK**（通过 `tailscale_error` 非空、`active_share_origin: null` 表达失败），而非抛出 HTTP 异常。`design.md` §4 时序图假设非抛错即得到可用 `active_share_origin`，未规定对返回体中 `tailscale_error` 及目标通道 origin 非空的校验。
  2. 同处 `network.rs:154-157` 规定：当 `tailscale_enabled` 与 `lan_enabled` 同时为真时，`active_share_origin` 恒优先返回 `tailscale_origin`。若本机已开 Tailscale、用户又在弹窗中选「局域网」或先开局域网再开 Tailscale，前端若仅盲读 `active_share_origin` 拼链接，会生成与用户所选连接方式不符的地址。
  3. 当 `invite_enabled === true` 但用户随后在「多设备与远程连接」页关闭了 Tailscale 和局域网（此时 `active_share_origin === null`），再次打开「邀请同事」弹窗时，`design.md` 只划分了未开团/已开团两态，未定义「已开团但当前无对外可达入口」的恢复态。
- **未修后果**：Tailscale 开启失败（HTTP 200 + `tailscale_error`）时静默跳过报错并开启小团队，生成空链接或回环 `127.0.0.1` 死链；或已开团用户关闭网络后再点「邀请同事」看到坏邀请框且无法原地恢复。
- **修订要求**：
  - 在 `useSoloTeamInvite` 编排契约中明确：调用 `updateDesktopSoloNetwork` 后必须校验对应目标通道的实际结果（选择 Tailscale 时校验 `!next.tailscale_error && Boolean(next.tailscale_origin)`；选择局域网时校验 `next.lan_enabled && Boolean(next.primary_lan_origin)`），不满足即视为开启失败并中断后续步骤、原位展示真实原因（优先 `tailscale_error`）与「重试」；
  - 明确所选模式与链接源的映射规则（用户选局域网时取 `primary_lan_origin`，选 Tailscale 时取 `tailscale_origin`，已开团重进时按有效对外 origin 展示并允许必要时切回另一已启通道）；
  - 明确 `invite_enabled === true && !activeShareOrigin` 视为“待重新开启网络入口”分支，在主按钮上方展示与未开团一致的连接方式选择器并允许一键恢复网络后呈现邀请信息。

#### `R1-C5` [CRITICAL] — `CollaborationScopeField` 改动边界未收口（波及新建页与草稿冲突），且 `specs/im/agents-nodes.md` 误删既有收紧范围条款
- **具体位置**：`design.md` 「现状分析 · 涉及范围」「现有 UX grounding」、`specs/im/agents-nodes.md` L25-30
- **证据**：
  1. `CollaborationScopeField`（`src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx:223`）有两处生产调用：`agent-detail-page.tsx:2307`（编辑已有助手）与 `agent-create-page.tsx:729`（新建助手，无 `agentId`），且 `desktop-solo-switch.test.tsx:154` 断言 Solo 下无 `agentId` 渲染为空。`design.md` 未明确 Solo 下必须以 `Boolean(agentId && !personal)` 门控展示以保护新建页与 PA（按 `docs/specs/im/auth-tenancy.md` 单人团队新建助手默认私有）。
  2. 未明确 Solo 详情页下的控件形态：原型 `prototype.html` `renderAgentsPane` 在 Solo 下展示的是只读当前状态标签（「当前：私有」）+ 次级按钮「分享给同事」（不暴露可编辑下拉），而已开团后保留原有三态 `<select>` + 次级按钮。若未写清，worker 易在 Solo 详情页误放开三态下拉。
  3. 未处理 `agent-detail-page.tsx` 有未保存草稿或所属节点离线时的交互边界：弹窗调用 `updateAgentConfig` 会递增 `profile_version`，若详情页正处于编辑草稿态且不刷新/合并 `collaboration_scope` 与 `profile_version`，用户随后点页面「保存」将遭遇 409 版本冲突或把 `team` 覆盖回旧草稿；同时节点离线（`readOnly`）时，未公开助手无法在弹窗内成功升级为 `team`。
  4. 按 `docs/specs/im/agents-nodes.md:1372-1374`，将已处于 `owner_only` 的普通助手放宽至 `team` 时，界面须明确告知此前私有阶段积累的记忆、工作区与全局 Work 将对团队成员可见；弹窗勾选 `私有` 助手时目前仅提示「同事加入即可直接使用」，缺少该风险披露。
  5. `specs/im/agents-nodes.md` 的 `MODIFIED` `Scenario: 放宽风险确认与收紧/恢复范围` 误删了 canonical `docs/specs/im/agents-nodes.md:1375-1378` 中关于从「团队公开」收紧为「项目级」以及从「团队公开 / 项目级」收紧为「私有」的两段现行条款。
- **未修后果**：Solo 新建助手页误露分享入口或破坏单测；详情页编辑草稿与弹窗升级发生版本冲突/回滚；合并 delta-spec 时丢失两段既有权限收紧规范。
- **修订要求**：
  - 明确 `CollaborationScopeField` 在 `isSoloPersonalOnly` 下仅当 `Boolean(agentId && !personal)` 渲染只读「协作可见范围（当前：私有）」+「分享给同事」按钮（`agent-create-page.tsx` 与 PA 仍返回 `null`）；已开团态对普通数字员工在原三态 `<select>` 旁附次级按钮；
  - 明确弹窗成功升级某助手 `collaboration_scope` 后，同步失效/刷新 `["settings", "agents", agentId]` 查询并在详情页无针对 `collaboration_scope` 冲突改动时同步对齐 `profile_version` 与 `collaboration_scope`（或在详情页有未保存修改 / 节点离线时明确处理策略）；
  - 弹窗内勾选至少 1 个 `owner_only` 普通助手时，就地展示简短的放宽风险提示（说明其记忆、工作区与工作记录将对团队成员可见，而你的私人聊天与 PA 仍仅自己可见）；
  - 在 `specs/im/agents-nodes.md` 完整恢复 `Scenario: 放宽风险确认与收紧/恢复范围` 缺失的 4 行现行条款。

---

#### `R1-W1` [WARNING] — `DesktopWorkspaceSwitchDialog` 多入口复用与 `!hasRemotes` 直达加入表单冲突未拆解
- **具体位置**：`design.md` 「现状分析 · 涉及范围」「现有 UX grounding」
- **证据**：
  - `src/IM/frontend/src/desktop/desktop-workspace-switch-dialog.tsx:60-65` 在无已保存远端团队（`!hasRemotes`）时自动执行 `setShowAddForm(true)`，以「加入团队」为标题直达输入表单，且 `src/IM/frontend/src/desktop/desktop-solo-switch.test.tsx:287` 明确断言从聊天 `+` 菜单点「加入团队」会弹出标题为「加入团队」的该对话框。
  - 该组件被 7 处复用（`DesktopRailWorkspacePill`、`UserMenu`、`ChatWorkspacePage`、`OnboardingPage`、`DesktopServerBar`、`MePage`）。
- **未修后果**：若直接把 `DesktopWorkspaceSwitchDialog` 默认改成「本机团队 + 邀请同事 + 加入其他团队」列表，会令 `+` 菜单「加入团队」和首次引导「加入团队」多出一步点击并破坏既有单测；若保留 `!hasRemotes -> setShowAddForm(true)`，则左上角团队切换器无法呈现原型设计的并列入口；且未说明非 Solo 远端团队打开切换器时应隐藏「邀请同事，开启小团队」。
- **修订要求**：在 `design.md` 明确 `DesktopWorkspaceSwitchDialog` 的 `initialMode?: "switch" | "join"`（或等价 props）：左上角切换器 / 切换视图在 Solo 态打开时默认展示「当前团队 + 邀请同事，开启小团队（仅 `isSoloOwnerSession` 可见）+ 加入其他团队」，点击「加入其他团队」再进入输入表单；而明确标记「加入团队」的入口（如 `+` 菜单 `new-conv-join-team`、`OnboardingPage`）默认直达加入表单，保持零回归。

#### `R1-W2` [WARNING] — 被邀请人直达对话未闭合 OAuth 注册链路，且未写清 `invitePreview` 状态键与会话列表刷新
- **具体位置**：`design.md` 「接口与数据流 · 4」「现状分析 · 涉及范围」
- **证据**：
  - `src/IM/frontend/src/features/auth/register-page.tsx:125-133` 的 `handleOAuth` 仅把 `{ returnTo: from, inviteCode, locale }` 传给 `/im/v1/auth/oauth/:provider/start`，返回 `OAuthCompletePage`（`oauth-complete-page.tsx:86-94`）时彻底丢失 `?agent=` 参数。
  - `register-page.tsx:50-56` 的 `invitePreview` 仅以 `code` 作为状态键（`invitePreview?.code !== inviteCode`），未包含 `agentId`；注册成功后默认 `destination = config.solo_mode || isDesktopClient() ? "/chat" : "/onboarding"`，未在 `design.md` 写明「当存在有效 `preview.agent` 且 `from` 不以 `/bind/confirm` 开头、账号为 `active` 时，优先 `createConversation` + `invalidateQueries(["chat", "conversations"])` 跳转 `/chat/<id>`，异常才回退原 `destination`」。
- **未修后果**：启用 Google/GitHub 登录的团队使用「分享给同事」链接时，新同事点第三方登录注册后无法直达目标助手；非 Solo 浏览器直聊创建后左侧会话列表可能短暂缺少新会话。
- **修订要求**：明确密码/邮箱注册与 OAuth 注册两条路径的 `agent` 透传与落点优先级（例如若本次不覆盖 OAuth 需在范围/非目标明示，或通过在 `OAuthCompletePage` / `returnTo` 传递安全站内直聊落点闭合该链路），并补全 `invitePreview` 的 `(code, agentId)` 缓存键及 `["chat", "conversations"]` 刷新要求。

#### `R1-W3` [WARNING] — 剪贴板失败真实反馈与两项交付门禁（`check_platform_parity.py` 旅程留痕、桌面原生剪贴板验收）缺失
- **具体位置**：`design.md` 「接口与数据流 · 4」「五端对齐矩阵」「本次审查安排」「Milestones (`M1-W3`)」
- **证据**：
  1. `docs/specs/im/desktop-client.md`「桌面系统操作反馈真实结果 · 邮件与剪贴板」明确规定：「仅在剪贴板写入成功后提示已复制，失败时可手动复制原值」。`design.md` 时序图把「展示完整邀请信息 + 自动复制」与开启失败混写在一起，未区分「开启已成功、仅剪贴板写入被拒」时的非破坏性兜底（保持已开启态，借助 `useClipboardWrite` 的 `failed` 状态提示手动复制，不误报「已复制」也不触发开启重试）。
  2. 核查 `scripts/check_platform_parity.py:106-123,194` 与 `scripts/ci_change_scope.py:257-293`：修改 `packages/product-contracts/src/im-identity-http.ts`、`apps/im-server/src/identity-routes.ts` 与 `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx` 将自动命中 `account`（`Web` / `iOS`）与 `settings`（`iOS`）旅程门禁——**即使 `design.md` 声明了 `iOS: platform-exempt`**，`_journey_errors` 仍会在未于 `review.md` 填写 `| <journey>/<client> | retained | <test> | <reason> |` 表时直接令 `check_platform_parity.py` 失败！
  3. 按 `docs/development/frontend-experience.md`「桌面原生验收表」，新增主「剪贴板」入口（「复制邀请信息」）需在 `review.md` 记录 `剪贴板` 的 macOS WKWebView / Windows WebView2 实测结果或明确缺口。
- **未修后果**：开启成功后若剪贴板写入被拒易误导用户重跑开启或误报已复制；且 M1 交付跑 `M1-W3` 时会因缺少 `review.md` 旅程 `retained` 表与桌面剪贴板验收表而被 CI 拦截。
- **修订要求**：在 `design.md` 明确剪贴板拒绝时的真实反馈与手动复制兜底；在「五端对齐矩阵 / 本次审查安排 / M1 退出标准」中明确 `review.md` 需补齐 `account/Web`、`account/iOS`、`settings/iOS` 的 `retained` 理由以及 `剪贴板` 桌面原生验收记录（实测或明确缺口）。

#### `R1-W4` [WARNING] — M1 文件范围漏列 `people-directory-page.tsx` 及多处历史文案关联文件
- **具体位置**：`design.md` 「现状分析 · 涉及范围」「Milestones (`M1-solo-team-invite-and-share`)」
- **证据**：
  1. `design.md` 正文与 `specs/im/desktop-client.md` L15 均要求开团后可从「同事」页继续打开「邀请同事」弹窗，且 `prototype.html` `renderPeoplePane` 头部右侧放置了「邀请同事」主按钮；但 `src/IM/frontend/src/features/people/people-directory-page.tsx` 当前没有邀请按钮且**被遗漏在 M1 文件范围之外**。
  2. 全仓 `rg` 核实还有多处关联旧文案未纳入文件范围：
     - `src/IM/frontend/src/features/chat/components/new-conversation-menu.tsx:66` 硬编码「邀请同事 / 多设备」（若点击后改为打开纯邀请弹窗，继续写「/ 多设备」会让想配对手机的用户困惑，应与 `prototype.html` 同步改为「邀请同事」）；
     - `src/IM/frontend/src/features/auth/pair-redeem-page.tsx:88` 硬编码「请在主电脑的『多设备与团队邀请』中重新生成」；
     - `src/IM/frontend/src/i18n/zh.json:2017`（`chat.inAppLinks.remoteAccess: "多设备与团队邀请"`）与 `zh.json:555`（`settings.center.remoteAccess: "多设备与远程"`）及对应 `en.json`、`in-app-im-link.test.ts:43` 命名尚未统一到「多设备与远程连接」。
- **未修后果**：开团后「同事」页无邀请入口导致与 spec/原型不一致；`+` 菜单与配对失败提示仍残留旧页名或货不对板文案。
- **修订要求**：将 `people-directory-page.tsx`、`new-conversation-menu.tsx`、`pair-redeem-page.tsx` 及对应 `in-app-im-link.test.ts` 纳入 M1 文件范围并明确各处文案收口口径（同时确认 `/settings/remote-access` 在设置中心导航和页内标题的统一中英文名称）。

#### `R1-W5` [WARNING] — 原型 Playwright 实操发现 3 处 UX 交互细节缺陷及走查截图路径不可跨会话复查
- **具体位置**：`prototype.html`、`design.md` 「前端原型 · 原型对齐契约 / 原型走查」
- **证据**（本轮独立 Playwright 无头 Chromium 实操 `1320×920` 与 `960×680`）：
  1. **Toast 遮挡弹窗主按钮**：`prototype.html` 的 `.toast` 固定在 `bottom: 16px`，在开启小团队或复制后直接叠压在弹窗底部的「复制邀请信息」主按钮上（实测在 `1320×920` 与 `960×680` 均覆盖主按钮文字），违反 `docs/development/frontend-experience-cases.md`「状态与布局」关于浮层不得遮挡操作目标的规范。
  2. **展开二维码过度挤压助手列表**：在含 3 名数字员工的已开团态点击「显示二维码」时，固定底部操作区增高，将上方 `.modal-body-scroll` 压缩至仅剩约 1 行高度（2 名助手被藏进狭小滚动缝），在桌面最小窗口 `900×600` / `960×680` 下可读性差。
  3. **已开团态修改「团队名称」的持久化时机未定义**：原型已开团态允许直接编辑「团队名称」且邀请信息框实时变成新团队名，但点击「复制邀请信息」未触发保存。若真实产品不在复制/升级前先对已修改的团队名调用 `PUT /im/v1/team/settings`，用户发出的邀请文案团队名将与新同事点开链接看到的服务端团队名不一致。
  4. `design.md`「原型走查」仅列出 `v5-seg-tailscale.png` 等裸文件名，未提供可跨会话打开的相对/绝对路径或说明。
- **未修后果**：实施若直接照搬原型样式与交互，会在产品中引入浮层遮挡按钮、窄窗二维码裁切挤压以及邀请文案与落地页团队名不一致的真实体验问题。
- **修订要求**：
  - 真实实现与原型统一：复制反馈直接原位体现在主按钮状态（如「已复制邀请信息」+ 勾选图标）或不遮挡弹窗操作区的顶部位置，避免底部 Toast 压住主按钮；
  - 明确展开二维码时弹窗的垂直空间策略（例如使用轻量弹出层/紧凑排布或让弹窗主体整体平滑滚动，确保 `960×680` 下不出现 1 行高的迷你滚动槽）；
  - 明确已开团态编辑团队名后的保存契约：只要输入值与当前 `user.team.name` 不同，点击主按钮（升级/复制）时先自动调用 `PUT /im/v1/team/settings` 持久化并刷新状态，保存失败则原位报错不误复制旧/不一致文案；
  - 修订 `design.md`「原型走查」的证据定位描述。

### Recommendations

- **`R1-R1`**：在 `SoloTeamInviteDialog` 中当数字员工列表包含 `owner_only` / `project` 助手时，建议在 `useSoloTeamInvite` 串行升级多助手部分失败的提示里明确列出具体失败的助手名称与原因（例如「『代码审查官』所在节点当前离线」），帮助用户直接定位哪台节点需要上线。
- **`R1-R2`**：`specs/im/auth-tenancy.md` 的新 Scenario「持带目标数字员工上下文的邀请链接注册后直达一对一对话」可顺手注明与既有 `/bind/confirm` 绑定深链的优先级（已有 `/bind/confirm` 绑定深链时仍以绑定深链优先），减少与同文件既有注册条款的解读歧义。


### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 已将 `packages/product-contracts/src/im-http-query.ts`（`fields(['code'], ['agent'])`）纳入 `design.md` §现状分析、§接口与数据流及 M1 文件范围，并将 `invitePreviewAgent.avatar_variant` 修正为整数 `z.number().int().min(0).max(23).nullable().optional()`。
- **`R1-C2`**: `accepted` — 已修改 `design.md` §接口与数据流与 `specs/im/auth-tenancy.md`，将 `invite-preview` 返回字段改为公开签名 `signature`（仅查 `agent_signatures.signature`，绝不读取 `agent_profiles.description`），并在服务端校验 `p.space_id = 'company:default'` 与 owner 真人账号 `membership_status === 'active'`（对齐 `contacts.ts:38-51`）。
- **`R1-C3`**: `accepted` — 已在 `SoloTeamInviteDialog` 已开启态次级管理区补齐「重新生成链接」（`rotate_invite: true`）与「关闭邀请」（二次内联确认后 `invite_enabled: false`），并同步更新 `design.md`、`prototype.html`、`specs/im/desktop-client.md` 与 `M1-R2`。
- **`R1-C4`**: `accepted` — 已在 `design.md` §关键决策 3、§接口与数据流 4 & 5、`prototype.html`（新增「已开团但断网」演示态）与 `specs/im/desktop-client.md` 中明确：`updateDesktopSoloNetwork` HTTP 200 返回体须显式校验 `tailscale_error` 与目标通道 origin 非空，按所选通道选取 `tailscale_origin` / `primary_lan_origin`，并补齐 `invite_enabled === true && !activeShareOrigin` 的恢复态。
- **`R1-C5`**: `accepted` — 已在 `design.md` 与 `specs/im/agents-nodes.md` 明确：`CollaborationScopeField` 在 `isSoloPersonalOnly` 下仅对 `Boolean(agentId && !personal)` 渲染只读状态 + 分享按钮（保护 `agent-create-page.tsx` 与 PA）；明确升级后刷新并对齐详情页 `profile_version` 与离线节点处理；在弹窗与 `prototype.html` 补充勾选 `owner_only` 助手时的就地放宽风险提示；并在 `specs/im/agents-nodes.md` 完整恢复 `Scenario: 放宽风险确认与收紧/恢复范围` 缺失的 4 行现行收紧条款。
- **`R1-W1`**: `accepted` — 已在 `design.md` §现状分析、§关键决策 1 与 `M1-R1` 明确为 `DesktopWorkspaceSwitchDialog` 增加 `initialMode?: "switch" | "join"`，拆分团队切换器与「加入团队」直达入口，并仅在 `isSoloOwnerSession` 展示「邀请同事，开启小团队」。
- **`R1-W2`**: `accepted` — 已在 `design.md` §接口与数据流 3 与 `specs/im/auth-tenancy.md` 明确 `invitePreview` 使用 `(code, agentId)` 缓存键、注册后刷新 `["chat", "conversations"]`、保持 `/bind/confirm` 优先，并经 `/chat?openAgent=...` 闭合 OAuth 注册直达对话链路。
- **`R1-W3`**: `accepted` — 已在 `design.md` §关键决策 4、§接口与数据流 5、§五端对齐矩阵、§本次审查安排与 `M1-W3` 中明确剪贴板写入被拒时的 `ManualCopy` 非破坏性兜底（绝不误报已复制），并明确 Stage 4 `review.md` 需补齐 `account/Web`、`account/iOS`、`settings/iOS` 的 `retained` 表与 `剪贴板` 桌面原生验收表。
- **`R1-W4`**: `accepted` — 已将 `people-directory-page.tsx`、`new-conversation-menu.tsx`、`pair-redeem-page.tsx` 与 `in-app-im-link.test.ts` 全部纳入 `design.md` 涉及范围与 M1 文件范围，统一「多设备与远程连接」「邀请同事」「局域网」文案。
- **`R1-W5`**: `accepted` — 已在 `prototype.html` 与 `design.md` 中将状态反馈移至顶部不遮挡主按钮、改为弹窗整体平滑滚动确保展开二维码不挤压助手列表、明确已开团态编辑团队名后在主按钮先持久化再复制，并补齐 `design.md`「原型走查」的可复查证据路径，已在 Chromium 重新渲染验证（0 控制台错误）。
- **`R1-R1` / `R1-R2`**: `accepted` — 已在 `design.md` §接口与数据流 5 与 `M1-R2` 明确部分助手升级失败时点名具体助手与原因，并在 `specs/im/auth-tenancy.md` 明确 `/bind/confirm` 设备绑定回跳优先级。


## Round 2

- **reviewer_target**: Independent Gate 2 Design & UX Reviewer (`change-design-reviewer` + `frontend-experience-review` design mode)
- **review_mode**: `delta`
- **mode_reason**: Bounded design and prototype revisions addressing all Round 1 findings (`R1-C1`–`R1-C5`, `R1-W1`–`R1-W5`, `R1-R1`–`R1-R2`), including shared contract query allowlist / field changes, Solo invite rotate/disable controls, HTTP 200 soft-failure handling, OAuth `openAgent` pass-through, and prototype UX fixes. Unchanged core architecture, DSH/node boundaries, and Stage 4 review composition are retained from Round 1.
- **started_at**: `2026-12-27T03:33:06+09:00`
- **completed_at**: `2026-12-27T03:35:18+09:00`
- **duration**: `2m 12s`

### Verdict

**Issues Found** (`Changes Requested`) — **0 CRITICAL**, **1 WARNING**

### Coverage 与证据

- **本轮增量核对**：逐项复核修改后的 `design.md`、三份 delta-spec（`specs/im/{desktop-client,auth-tenancy,agents-nodes}.md`）及 `prototype.html`，并核对本轮新增 OAuth 透传路径所涉及的真实生产代码 `apps/im-server/src/oauth.ts`（`sanitizeReturnTo`）、`src/IM/frontend/src/features/auth/membership-page.tsx`（`safeReturnPath`）与 `src/IM/frontend/src/features/auth/oauth-complete-page.tsx:86-94`；重跑 `python3 scripts/docs_check.py` 通过（259 sources / 77 routes）。
- **原型 Round 2 实操复验**（Playwright 无头 Chromium，`1320×920` 与 `960×680`，0 条控制台/页面错误）：
  - 勾选 `owner_only` 助手时原地展示放宽风险披露（`HAS_WIDEN_DISCLOSURE: true`）；
  - Toast 移至顶部（`y=342`），与弹窗底部主按钮（`y=976`）零重叠；
  - 展开二维码时整弹窗平滑滚动，3 名数字员工行保持各自完整 `48px` 高度不被挤压，在 `960×680` 窄视口滚动到底部可清晰操作「已复制邀请信息 ✓」「重新生成链接」「关闭邀请」；
  - 已开团态编辑团队名后主按钮自动保存并更新文案，点击「重新生成链接」成功轮换邀请码（`ROTATED_CODE: true`），点击「关闭邀请 → 确认」成功切回未开启态；
  - 「已开团但断网」预设正确展示网络恢复引导与连接方式选择器；
  - 标注开关切换继续保持精确 `0px` 位移（`SHIFT_R2`: `rectOn === rectOff`）。
- **延续证据（`retained_from: Round 1`）**：核心架构复用与依赖边界（`AppShell` 单宿主挂载、不改动 `apps/desktop/`、无 Agent Context 影响、无一次性迁移）、Stage 4 审查编组与 2 条关键旅程录屏安排、以及三份 delta-spec 的 canonical target 标题锚点均未发生负面变化，沿用 Round 1 核查证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` 已纳入 `packages/product-contracts/src/im-http-query.ts`（`fields(['code'], ['agent'])`）并将 `invitePreviewAgent.avatar_variant` 修正为整数 `z.number().int().min(0).max(23).nullable().optional()`，M1 文件范围同步更新 | `closed` |
| `R1-C2` | `accepted` | `design.md` §2 与 `specs/im/auth-tenancy.md` 均改为仅联查公开 `agent_signatures.signature`（严禁读取 `agent_profiles.description`），并补充 `p.space_id = 'company:default'` 与 owner 真人账号 `membership_status === 'active'` 校验 | `closed` |
| `R1-C3` | `accepted` | `SoloTeamInviteDialog` 已开启态次级区补齐「重新生成链接」（`rotate_invite: true`）与「关闭邀请」（内联确认后 `invite_enabled: false`），Playwright 实操验证通过，`specs/im/desktop-client.md` 与 `M1-R2` 同步闭合 | `closed` |
| `R1-C4` | `accepted` | `design.md` §关键决策 3、§接口与数据流 4 & 5 与 `specs/im/desktop-client.md` 已明确校验 `updateDesktopSoloNetwork` HTTP 200 软失败（`tailscale_error` / 目标 origin 非空）、按所选模式取 `tailscale_origin` / `primary_lan_origin`，并补齐 `invite_enabled && !activeShareOrigin` 恢复态（原型「已开团但断网」实测通过） | `closed` |
| `R1-C5` | `accepted` | `design.md` 与 `specs/im/agents-nodes.md` 明确 Solo 下 `CollaborationScopeField` 仅对 `Boolean(agentId && !personal)` 只读展示（保护 `agent-create-page.tsx` 与 PA）、明确详情页 `profile_version` 同步与离线禁勾、弹窗补充勾选 `owner_only` 放宽风险提示（实测通过），且 `specs/im/agents-nodes.md` L27-30 完整恢复 canonical 收紧范围 4 行条款 | `closed` |
| `R1-W1` | `accepted` | `design.md` 明确为 `DesktopWorkspaceSwitchDialog` 新增 `initialMode?: "switch" | "join"`，拆分切换与直达加入表单并仅在 `isSoloOwnerSession` 展示建团项 | `closed` |
| `R1-W2` | `accepted` | `(code, agentId)` 缓存键、刷新 `["chat", "conversations"]` 与 `/bind/confirm` 优先已解决；但本轮新增的 Web OAuth `/chat?openAgent=...` 方案被现有 `oauth-complete-page.tsx:88-90` 拦截重定向至 `/onboarding`，且 `oauth-complete-page.tsx` 漏列在 M1 文件范围（收窄为 `R2-W1`） | `still-open` |
| `R1-W3` | `accepted` | `design.md` 与 `M1-W3` 已明确剪贴板拒绝时 `ManualCopy` 非破坏性兜底（绝不误报已复制），并补齐 `review.md` 需填写的 `account/Web`、`account/iOS`、`settings/iOS` 旅程 `retained` 表与桌面原生 `剪贴板` 验收表要求 | `closed` |
| `R1-W4` | `accepted` | `people-directory-page.tsx`、`new-conversation-menu.tsx`、`pair-redeem-page.tsx` 与 `in-app-im-link.test.ts` 已纳入 `design.md` 与 M1 文件范围，文案口径统一（`in-app-im-link.test.ts` 目录笔误见 `R2-R1`） | `closed` |
| `R1-W5` | `accepted` | Playwright 实测（`1320×920` & `960×680`）确认顶部 Toast 零遮挡、整弹窗滚动不挤压助手列表、已开团改团队名先持久化再复制，且 `design.md` 原型走查已补充完整可复查截图路径 | `closed` |
| `R1-R1` / `R1-R2` | `accepted` | 已写入 `design.md` §接口与数据流 5、`M1-R2` 及 `specs/im/auth-tenancy.md` | `closed` |

### Issues

#### `R2-W1` [WARNING] — Web 端新用户 OAuth 注册携带 `/chat?openAgent=...` 会被 `OAuthCompletePage` 拦截跳转 `/onboarding`，无法直达目标助手对话
- **具体位置**：`design.md` 「现状分析 · 涉及范围」「接口与数据流 · 3」「Milestones (`M1-solo-team-invite-and-share`)」
- **证据**：
  - 本轮 `design.md` §3 提出通过 `handleOAuth` 将 `returnTo` 设为 `/chat?openAgent=${encodeURIComponent(invitePreview.agent.agent_id)}` 闭合 OAuth 注册直达对话（并经核查确认 `apps/im-server/src/oauth.ts:28` `sanitizeReturnTo` 与 `membership-page.tsx:13` `safeReturnPath` 均放行该路径）。
  - 但核查真实生产入口 `src/IM/frontend/src/features/auth/oauth-complete-page.tsx:86-94`：
    ```ts
    const safeNext = safeReturnPath(exchanged.return_to ?? activeEntry.returnTo);
    if (exchanged.is_new_user && !isDesktopClient() && !safeNext.startsWith("/bind/confirm")) {
      navigate("/onboarding", { replace: true, state: { from: safeNext } });
      return;
    }
    navigate(safeNext, { replace: true });
    ```
    当新同事在普通 Web 浏览器（`!isDesktopClient()`）通过 Google/GitHub 完成首次注册（`exchanged.is_new_user === true`）时，`safeNext` 为 `/chat?openAgent=...`，命中上述 `if` 分支并被强制跳去 `/onboarding`，`ChatWorkspacePage` 根本不会挂载！
  - 此外，`ChatWorkspacePage` 消费 `openAgent` 调用 `createConversation({ type: "direct", title, participants: [{ type: "agent", id }] })` 时，服务端 `apps/im-server/src/messaging.ts:610-612` 要求 `title` 非空；`design.md` 应顺手明确 `ChatWorkspacePage` 从可见联系人目录查找该 `agent_id` 的 `display_name` 作为直聊 `title`（未命中或不可访问时静默清理 `openAgent` 留在 `/chat`），避免把原始 `agent_id` 当会话标题或传空 `title` 触发 422。
- **未修后果**：在启用 OAuth 的 Web 实例上，新同事通过 Google/GitHub 接受数字员工分享链接后被截流到 `/onboarding` 而非直达对话，直接违背本 unit `specs/im/auth-tenancy.md` 与 `M1-R4` 退出标准。
- **修订要求**：将 `src/IM/frontend/src/features/auth/oauth-complete-page.tsx` 纳入 `design.md` 涉及范围与 M1 文件范围，放行 `safeNext.startsWith("/chat?openAgent=")` 不被 `is_new_user` 重定向到 `/onboarding`（仍保持 `/bind/confirm` 优先与非 `active` 进 `/membership` 边界），并明确 `ChatWorkspacePage` 消费 `openAgent` 时通过可见助手目录解析非空 `display_name` 建直聊。

### Recommendations

- **`R2-R1`**：修正 `design.md`（§现状分析、M1 文件范围）中的一处测试文件路径笔误：实际文件位于 `src/IM/frontend/src/features/navigation/in-app-im-link.test.ts`（而非 `features/chat/in-app-im-link.test.ts`），以及 `hooks/use-clipboard-write.tsx`（扩展名为 `.tsx`）。


### Author Resolutions (Round 2)

- **`R2-W1`**: `accepted` — 已将 `src/IM/frontend/src/features/auth/oauth-complete-page.tsx` 纳入 `design.md` §现状分析、§接口与数据流 3 及 M1 文件范围，明确当账号已 `active` 且 `safeNext.startsWith("/chat?openAgent=")` 时豁免新用户 `/onboarding` 重定向；同时明确 `ChatWorkspacePage` 消费 `openAgent` 时先从可见 Agent 联系人（`listContacts("", "agent")`）解析非空 `display_name`（满足 `apps/im-server/src/messaging.ts:610-612` 非空标题校验）再调用 `createConversation`，目标助手不可见或建聊失败时静默清理查询参数并留在 `/chat`。
- **`R2-R1`**: `accepted` — 已修正 `design.md` 中的两处路径笔误（`features/navigation/in-app-im-link.test.ts` 与 `hooks/use-clipboard-write.tsx`）。


## Round 3

- **reviewer_target**: Independent Gate 2 Design & UX Reviewer (`change-design-reviewer`)
- **review_mode**: `closure`
- **mode_reason**: Only `design.md` was updated to close Round 2's single remaining WARNING (`R2-W1` / `R1-W2`) and Recommendation (`R2-R1`); no changes to `spec.md`, `prototype.html`, or delta-specs.
- **started_at**: `2026-12-27T03:36:35+09:00`
- **completed_at**: `2026-12-27T03:36:51+09:00`
- **duration**: `16s`

### Verdict

**Approved** — **0 CRITICAL**, **0 WARNING**

### Coverage 与证据

- **本轮闭环核实**：核对了 `design.md` §现状分析（L25-26）、§可复用能力（L41）、§接口与数据流 3（L156）与 Milestones（L320），确认 `oauth-complete-page.tsx` 豁免分支、`ChatWorkspacePage` 联系人 `display_name` 解析与安全回退、以及两处路径修正均已准确落地；重跑 `python3 scripts/docs_check.py` 通过（259 sources / 77 routes）。
- **延续证据（`retained_from: Round 1, Round 2`）**：核心架构、契约白名单与整数类型、公开签名过滤与隐私边界、HTTP 200 软失败与断网恢复态、轮换/关闭邀请控制、`CollaborationScopeField` / `DesktopWorkspaceSwitchDialog` 边界、三份 delta-spec 完整度、以及 Playwright 无头 Chromium（`1320×920` 与 `960×680`）原型交互实测证据均保持有效。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R2-W1`（承接 `R1-W2`） | `accepted` | `design.md` L26、L156、L320 已将 `src/IM/frontend/src/features/auth/oauth-complete-page.tsx` 纳入范围与 M1 文件列表，明确账号 `active` 且 `safeNext.startsWith("/chat?openAgent=")` 时与 `/bind/confirm` 同级豁免新用户 `/onboarding` 拦截，并明确 `ChatWorkspacePage` 通过 `listContacts("", "agent")` 解析非空 `display_name` 后建直聊（不可见/失败静默清理参数回退 `/chat`） | `closed` |
| `R2-R1` | `accepted` | `design.md` L25、L320 已修正为 `features/navigation/in-app-im-link.test.ts`，L41 已修正为 `hooks/use-clipboard-write.tsx` | `closed` |

### Issues

无。

### Recommendations

无。
