# Design Review: feat-1170-settings-center-and-team-ia

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`subagent`, `change-design-reviewer` + `frontend-experience-review`)
- **Review Target**: `docs/changes/feat-1170-settings-center-and-team-ia/`（`spec.md`、`design.md`、`prototype.html`、`specs/im/*.md`）及原型实渲染截图 `1170-desktop-admin-menu-open.png`、`1170-desktop-nodes-v2.png`、`1170-desktop-member.png`、`1170-desktop-storage.png`、`1170-mobile-me-v2.png`
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮独立全量审查，且用户明确要求重点把关产品设计与用户体验合理性、真实代码落点与跨端一致性。
- **started_at**: `2026-12-26T12:00:06+09:00`
- **completed_at**: `2026-12-26T12:08:00+09:00`
- **duration**: `7m 54s`

### Verdict

**Issues Found** — `5 CRITICAL / 4 WARNING`（另有 `3 Recommendations`）。

核心方向（瘦身头像菜单、建立「个人与本机 / 团队管理」两栏设置中心、全站统一「节点」命名、双端退役 6 个假策略字段、按接收端配置门控「产品使用统计」）符合用户目标，但方案在**后端 `summary_available` 权限与早退分支、桌面托盘/更新胶囊跨入口跳转断链、iOS 非管理员空白页死胡同、5 份 delta-spec 丢弃既有场景、以及若干高代价产品交互/响应式体验细节**上存在实质缺陷，须修订后再进入实施。

### Coverage 与证据

- **现状核实（从真实装配入口对照）**：已直接核对 worktree 内 `src/IM/frontend/src/app/{App,router}.tsx`、`src/app/shell/{app-shell,user-menu}.tsx`、`src/desktop/{desktop-rail-workspace-pill,desktop-local-computer-card,desktop-node-diagnostics,desktop-network-proxy-dialog,desktop-client-update-card,desktop-update-pill,use-desktop-updater}.tsx`、`src/desktop/desktop.css`、`src/app/shell/app-shell.css`、`src/features/settings/{settings-page-shell,account/account-page,account/display-preferences-card,account/desktop-sidebar-preferences,nodes/nodes-page,nodes/node-details,nodes/node-runtime-settings-section,models/models-page,models/model-proxy-dialog,policies/policies-page,policies/attachment-capacity-panel,company/company-members-page,company/company-invites-card,remote-access/remote-access-page}.tsx`、`src/features/usage/{usage-api,usage-consent,usage-page}.tsx`、`src/features/me/me-page.tsx`、`src/features/navigation/in-app-im-link.ts`、`apps/im-server/src/usage.ts`、`packages/product-contracts/src/im-usage-http.ts`、`apps/desktop/src/tray.rs`、`src/IM/ios/NanoIM/Features/Me/{MeView,SettingsPoliciesView,UsageConsentSection,SettingsModels}.swift`、`src/IM/ios/NanoIM/Client/{UsageTelemetry,Session}.swift`、`src/IM/ios/NanoIM/App/{NanoIMApp,InAppIMLink}.swift`、`scripts/{ci_change_scope,check_platform_parity}.py` 与 `bash scripts/docs-check`。
- **原型与视觉体验走查（`frontend-experience-review` 设计模式）**：已独立观察 5 张原型渲染截图与 `prototype.html` 源码，发现左上角团队药丸在真实 `68–72px` 宽度下被下拉箭头挤碎、`768px–960px` 中窄屏缺折叠方案且未实渲染 `960×720`、`prototype.html` 缺失 `design.md` 声称覆盖的「Solo 小团队」与「纯聊天未绑节点」态、低频「配置网络代理」按钮错用全页唯一紫色主按钮权重、以及多处内部变更日志文案泄露进产品 UI 区。
- **架构与复用判断**：
  - 复用 `DisplayPreferencesCard`、`DesktopClientUpdateCard`、`DesktopSidebarPreferencesCard`、`DesktopHistorySettings`、`DesktopNetworkProxyDialog`、`AttachmentCapacityPanel` 及 React Query `usage-consent` 缓存是正确的，避免重复造轮子；
  - `SettingsPageShell` 仅包裹设置中心白名单路径、放行 `/settings/agents*` 与 `/settings/nodes/:nodeId/agents/new` 保持 URL 兼容的方向合理，但必须同步治理跨组件隐式耦合点（`tray.rs`、`DesktopRailUpdatePill`、`DesktopNarrowUpdateBanner`、`in-app-im-link`）；
  - `Usage.preference()` 的职责边界须把“是否协商扩展协议（`usage=2`）”与“是否团队所有者（`teamRole === 'owner'`）”解耦，避免管理员权限语义被所有者标志误伤；
  - `Desktop (macOS)` / `Desktop (Windows)` 在五端矩阵中被错误声明为 `shared`（“不改动 Rust 托盘”），但托盘菜单项 `check_update` 硬编码跳转 `/settings/nodes`，实际须升级为 `native-sync` 并同步 `apps/desktop/src/tray.rs`。
- **delta-spec 与 milestone 核实**：6 份 delta-spec 均正确锚定 canonical 文件路径和 Requirement 标题，但 5 份 `MODIFIED Requirements` 均遗漏了大量仍适用的既有 canonical Scenarios（`R1-C4`）；审查安排中录屏计划写“不录”与 `journey-recording.md` 冲突（`R1-W4`）；`nanoassistant-docs/references/web-im-and-agents.md` 触发 CI `settings` 旅程门禁未在设计中预判（`R1-W4`）。

### Issues

#### CRITICAL

##### R1-C1: `summary_available` 后端实现与 `Usage.preference()` 现有签名/早退逻辑冲突，且遗漏 iOS `UsageConsentSection` 门控与 CI `usage` 旅程门禁

- **位置**：`design.md`（现状分析、关键决策 #3、五端对齐矩阵、Milestones M1）；真实代码 `apps/im-server/src/usage.ts:123-127, 164-179`、`src/IM/frontend/src/features/usage/usage-page.tsx:14-15`、`src/IM/ios/NanoIM/Client/UsageTelemetry.swift:3-15`、`src/IM/ios/NanoIM/Features/Me/UsageConsentSection.swift:52-54`、`scripts/ci_change_scope.py:229-239`。
- **证据**：
  1. `apps/im-server/src/usage.ts:123-127, 166, 178` 当前把协议协商和角色判断合并为单个布尔参数：`usage.preference(user.owner_id, req.headers.accept === usageExtendedAccept && ctx.identity.teamRole(user) === 'owner')`，并在 `preference()` 第 125 行写死 `if (!teamOwner || !state.available) return state;`。
     - **漏洞 1（非 Owner 管理员失效）**：团队普通管理员（`team_role === 'admin'`，`isTeamAdmin(user) === true`）的 `teamOwner` 为 `false`，按现有签名根本不会进入扩展分支，导致合法管理员在已开启集中统计接收的服务上也看不到「产品使用统计」入口。
     - **漏洞 2（纯接收端 IM 失效）**：若某中心统计接收服务只配置了 `IM_USAGE_ACCEPT_TOKEN` 接收统计、未配置对外发送 `IM_USAGE_RECEIVER_URL`（`this.receiver === ''`），则 `state.available === false`，`preference()` 在第 125 行早退，连 `owner` 也拿不到 `summary_available: true`。另须同时结合 `this.accepting`（worker 就绪）判定，避免 worker 初始化失败时误报看板可用。
  2. `usage-page.tsx:14-15` 当前无条件在 `enabled: admin` 时立即调用 `getUsageSummary(...)`。若未等待 `useUsageConsent()` 并按 `admin && consent?.summary_available === true` 门控查询，直访 `/settings/usage` 会先打出注定失败的 503 请求或空表请求。
  3. iOS `Session.swift:529` 已对 `.usageConsent` / `.usageSetConsent` 发送 `Accept: application/json; usage=2`，而 `UsageConsentSection.swift:52` 无条件向 `viewer?.canManageTeam == true` 渲染「在网页中查看产品使用统计」链接。`design.md` 漏改 `UsageTelemetry.swift`（解码可选 `summary_available: Bool?`）和 `UsageConsentSection.swift`（门控该链接），既会导致 iOS 自建团队管理员继续看到失效统计入口，也会因修改 `im-usage-http.ts` / `usage.ts` / `usage-consent.tsx` 命中 `scripts/ci_change_scope.py` 的 `usage` JOURNEY，在 CI 中直接失败 `[JOURNEY_MISSING] usage/iOS`。
- **未修后果**：中心化服务的普通管理员和纯接收服务无法进入产品使用统计看板；iOS 自部署/Solo 管理员仍看到死入口且 PR 无法通过 `check_platform_parity.py`。
- **修订方向**：将 `Usage.preference(owner, { extended, teamOwner })` 拆开，只要 `extended === true` 即在返回体附带 `summary_available: Boolean(this.options.acceptToken?.trim()) && this.accepting`（与 `teamOwner`、`state.available` 解耦），同时覆盖 `GET` 与 `PATCH /im/v1/usage/consent`；`UsagePage` 用 `useUsageConsent` 门控 `getUsageSummary`；同步更新 iOS `UsageTelemetry.swift`、`UsageConsentSection.swift` 与对应 `UsageTelemetryTests.swift`。

##### R1-C2: `DesktopClientUpdateCard` 迁至 `/settings/general` 后，桌面端系统托盘、左侧更新胶囊与窄窗更新条仍硬编码 `/settings/nodes` 与 `/me`，导致跨入口断链与双更新卡重叠

- **位置**：`design.md`（现状分析、关键决策 #2、五端对齐矩阵、范围与非目标）；真实代码 `apps/desktop/src/tray.rs:982-1009`、`src/IM/frontend/src/desktop/desktop-update-pill.tsx:40, 46, 64-68, 299`、`src/IM/frontend/src/app/shell/user-menu.tsx:67-73`。
- **证据**：
  1. `apps/desktop/src/tray.rs:993-1006` 在系统托盘「检查更新」的 `manual_install`、`installer_ready` 失败回退、`available` 与默认检查 4 个分支中全部调用 `ensure_main_window(&app_u, Some("/settings/nodes"))`。移除 `/settings/nodes` 顶部的 `DesktopClientUpdateCard` 后，用户点击托盘「检查更新 / 安装包引导」会被带去没有更新卡、没有下载进度、没有 DMG 拖拽说明的节点页。`design.md` 将 `Desktop (macOS)` / `Desktop (Windows)` 标为 `shared`（“不改动 Rust 托盘”）并在非目标排除了托盘变更，造成原生宿主与前端脱节。
  2. `desktop-update-pill.tsx:40, 46, 64-68` 中 `DesktopRailUpdatePill` 硬编码 `const onNodesPage = location.pathname.startsWith("/settings/nodes")`，导致：① 用户打开 `/settings/general` 时，页面内完整 `DesktopClientUpdateCard` 与左下角更新浮层**同时弹出重叠**；② 用户在 `/settings/nodes` 时更新浮层被错误抑制，点击左下角胶囊只执行找不到 DOM 的 `querySelector('[data-testid="desktop-client-update-card"]')`。
  3. `desktop-update-pill.tsx:299` 中 `DesktopNarrowUpdateBanner` 写死 `if (location.pathname.startsWith("/settings/nodes") || location.pathname === "/me") return null;`；移除 `/me` 的 `DesktopCompactUpdateBox` 且将更新卡迁至 `/settings/general` 后，抑制条件应改为 `/settings/general`。
  4. `user-menu.tsx:67-73` 在左下角头像上保留 `hasUpdateDot`（`user-menu-update-dot`）。移除 `DesktopCompactUpdateBox` 后若不明确移除该红点（因为正上方已有 `DesktopRailUpdatePill`）或在「设置」行给出对应状态，用户看到头像红点点开菜单却完全看不到更新入口。
- **未修后果**：桌面端最核心的系统托盘「检查更新」落地空页面；设置「通用与桌面」时双更新浮层叠压；头像红点误导点击。
- **修订方向**：将 `Desktop (macOS)` / `Desktop (Windows)` 在五端矩阵升级为 `native-sync`（同步修改 `apps/desktop/src/tray.rs` 中 `check_update` 的目标路由为 `/settings/general`，保留 `open_nodes` 指向 `/settings/nodes`）；同步更新 `DesktopRailUpdatePill`（将 `onNodesPage` 改为 `onGeneralPage = location.pathname.startsWith("/settings/general")`）与 `DesktopNarrowUpdateBanner`；明确移除 `UserMenu` 头像上的 `hasUpdateDot`（由紧邻其上的 `DesktopRailUpdatePill` 承担更新提示，并保留 `setDesktopUserMenuOpen` 互斥逻辑）。

##### R1-C3: 原生 iOS 非管理员点击「我的团队」会进入空白页死胡同，且 `/settings/policies` 深链在双端仍留旧文案与非管理员空弹窗缺口

- **位置**：`design.md`（现状分析、关键决策 #4、五端对齐矩阵）；真实代码 `src/IM/ios/NanoIM/Features/Me/MeView.swift:135-172`、`src/IM/ios/NanoIM/Features/Me/SettingsPoliciesView.swift:17-30`、`src/IM/ios/NanoIM/App/NanoIMApp.swift:1309-1312`、`src/IM/ios/NanoIM/App/InAppIMLink.swift:129, 270`、`src/IM/frontend/src/features/navigation/in-app-im-link.ts`。
- **证据**：
  1. `MeView.swift:135-172` 中 `teamAccess` 外层是对所有非简化团队成员渲染的 `NavigationLink`（标签为团队名 + 角色），二级页内仅包含 `SettingsCompanyView`（仅 `user.canManageTeam`）和 `SettingsPoliciesView` 两项。按 `design.md` 仅在二级页隐藏非管理员的 `SettingsPoliciesView` 行后，普通成员点击自己的团队卡片将推入一个**空无一物的 `CrewdenSection("团队管理")` 空白页**。
  2. `NanoIMApp.swift:1309-1311` 通过站内链接 `.settingsPolicies` 仍会弹出 `SettingsPoliciesView(client: client, isAdmin: user.canManageTeam)`。`design.md` 称“删除 6 个输入框、保存栏与非管理员只读分支”，若未给 `!isAdmin` 提供明确的“仅团队管理员可查看存储容量”提示视图，非管理员点击消息中的 `/settings/policies` 链接会看到空白弹窗。
  3. `InAppIMLink.swift:270` 与 Web `in-app-im-link.ts`（及 `zh.json` 的 `chat.inAppLinks.policies`）仍将 `/settings/policies` 友好标题标为「用量与规则 / Usage & policies」，且 Web `in-app-im-link.ts` 未登记新增路由 `/settings/general`。
- **未修后果**：所有 iOS 普通团队成员在「我的」页点自己团队名称必遇空白页；深链文案与新版「存储容量」及 `/settings/general` 割裂。
- **修订方向**：明确 iOS `MeView.swift` 在 `!user.canManageTeam` 时将 `teamAccess` 渲染为不可点击的静态团队身份展示（保留团队名与角色，无箭头不跳转）；`SettingsPoliciesView.swift` 对 `!isAdmin` 展示明确的“仅团队管理员可查看存储容量”提示并跳过容量请求；同步更新 Web `in-app-im-link.ts`（新增 `settings_general`，`settings_policies` 友好名改「存储容量」）与 iOS `InAppIMLink.swift`（`.settingsPolicies` 友好名改「存储容量 / Storage capacity」，并同步 `InAppIMLinkTests.swift`）。

##### R1-C4: 5 份 `MODIFIED Requirements` delta-spec 丢弃了大量仍适用的 canonical Scenarios，归并时会擦除既有行为契约

- **位置**：`docs/changes/feat-1170-settings-center-and-team-ia/specs/im/{agents-nodes,auth-tenancy,desktop-client,usage-telemetry,web-chat-ux}.md`。
- **证据**：按 OpenSpec / `change-design-reviewer` 归并规则，`## MODIFIED Requirements` 在归并时会完整替换目标 Requirement 块，所有仍然适用的既有 Scenario 必须保留在 delta 中：
  - `specs/im/agents-nodes.md`：两个 `MODIFIED` 块共丢弃 6 个仍适用 Scenario（`日常浏览与按需管理`、`编辑失败与实时状态变化`、`找到入口`、`按节点管理与支持统一模式及认证代理`、`继续连接`、`首次选用本机 CLI`）。
  - `specs/im/auth-tenancy.md`：丢弃账号设置下的 `修改资料、管理个人头像和查看资格`、`修改密码与纯第三方账号首次设置密码`、`绑定或更换邮箱以及管理第三方登录并防止锁死`，以及使用统计下的 `成员设置与管理员查看`。
  - `specs/im/desktop-client.md`：4 个 `MODIFIED` 块共丢弃 20 个仍适用 Scenario（登录自启、托盘退出、纯聊天更新、热切换保态、三模式与 407 认证代理、本机节点日志/ACP/Chrome 配对、Solo 首次引导与断网可用等）。
  - `specs/im/usage-telemetry.md`：丢弃 `选择发行统计能力` 与 `经受信代理上报`。
  - `specs/im/web-chat-ux.md`：丢弃 `默认 100% 视图查看聊天消息`。
- **未修后果**：一旦按 delta 归并进 `docs/specs/im/*.md`，大量既有产品行为保证会从权威 spec 中凭空消失。
- **修订方向**：在全部 5 份 `MODIFIED` delta-spec 中补全对应 Requirement 下仍适用的 canonical Scenarios，并仅对发生变化的条款作精准修订。

##### R1-C5: 产品体验与信息架构存在多处高代价硬伤（团队药丸在真实宽度下挤碎、`768–960px` 中窄屏两栏挤压未设计且未走查、Solo 小团队双重团队入口冲突、普通成员丢失团队角色与零节点继续引导入口）

- **位置**：`design.md`（前端原型、原型对齐契约、原型走查、关键决策 #1/#2）；`prototype.html`；截图 `1170-desktop-admin-menu-open.png`、`1170-mobile-me-v2.png`；真实代码 `src/IM/frontend/src/desktop/desktop.css:1316-1346`、`src/IM/frontend/src/app/shell/app-shell.css:4`、`src/IM/frontend/src/features/settings/account/account-page.tsx:504-580`、`src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx:610-700`。
- **证据**：
  1. **左上角团队药丸被下拉箭头挤碎**：真实 `.im-shell-rail` 宽 `88px`（`padding: 24px 10px 16px`，内容宽 `68px`），`.desktop-rail-workspace-pill` 固定 `width: 72px; padding: 4px 5px; gap: 4px`。从实渲染截图 `1170-desktop-admin-menu-open.png` 已可肉眼看到，强塞 `⌄` 后团队名被压成 `● Tes... ⌄`（仅剩 3 个字符），实际辨识度反不如改前。必须明确实装宽度与排布（例如把 rail 内该药丸横向放宽至 `78–80px`、收紧 `gap: 2px` 与左右 `padding: 3px 4px`、使用超紧 10px chevron，并在真实 `88px` rail 宽度下用中英文团队名复验）。
  2. **`768px–960px` 中窄屏未设计响应策略且缺少实渲染验证**：`useIsMobile()` 断点为 `768px`。`88px` 一级栏 + `224px` 设置侧栏 = `312px`，在 `768px` 视口下右侧仅剩 `456px`（`960px` 扣去 padding 约 `584px`），而既有子页 `CompanyMembersPage`（4 列表格）、`RemoteAccessPage`（双列网格）、`UsagePage`（双栏表）均依赖视口 `@media (max-width: 767px)` 而非容器宽度，会在 `768–1024px` 发生严重挤压与横向溢出。同时 `design.md` `原型对齐契约` 明确将 `960×720` 列为 `must-match`，但 `原型走查` 根本未渲染 `960×720` 截图。需明确中等视口（如 `768px–1023px`）的侧栏收窄或顶部水平分组标签条折叠方案，并在 `prototype.html` 实渲染 `960×720` / `800×720` 验证。
  3. **Solo 开启小团队后的双重团队管理入口与原型缺态**：`remote-access-page.tsx` 第 3 步内置了 `<TeamSettingsCard />`、邀请链接与助手可见性。当 Solo 所有者开启小团队后，`isSoloOwnerSession` 与 `!isSoloPersonalOnly && isTeamAdmin` 同时成立，导致「个人与本机 → 多设备与远程」与「团队管理 → 团队与成员」两处重复管理团队名/邀请，分工不清。且 `design.md` 声称 `prototype.html` 支持「Solo 小团队」与「纯聊天未绑节点」切换，但实查 `prototype.html:413-416` 仅有 4 个按钮，上述两态完全缺失，无法通过原型评审。
  4. **剥离 `AccountPage` 摘要卡导致信息与恢复路径丢失**：现有 `AccountPage` 的 `spaces` 与 `linked` 卡片承载了两项 canonical 保证（`docs/specs/im/auth-tenancy.md`）：① 展示当前用户的**所属团队名称与本人团队角色**（对普通成员这是设置页内查看自身角色的唯一位置）；② `computerCount === 0` 时的**「继续助手设置 → (`/onboarding`)」**恢复入口。整块删掉后，普通成员在设置中心找不到自己角色，零节点用户也失去从账号页续接引导的入口。
- **未修后果**：桌面端左上角团队名缩成无法辨认的 2–3 字符；中小桌面窗打开成员/远程/统计页出现排版崩溃；Solo 小团队用户困惑两处都能改团队和发邀请；普通成员看不到自身团队角色。
- **修订方向**：收紧并实测 `88px` rail 下的团队药丸；为 `768–1023px` 定义清晰的设置中心顶部横排/紧凑侧栏策略并补齐 `960×720` 原型走查；明确 Solo 开启小团队后 `RemoteAccessPage` 与 `CompanyMembersPage` 的职责边界（例如 `RemoteAccessPage` 开启后仅保留快速链接引导至「团队管理 → 团队与成员」，避免双份表单），并在 `prototype.html` 补齐「Solo 小团队」与「纯聊天未绑节点」切换；在「账号与安全」个人资料卡内以紧凑元信息行保留 `@username · 团队名 · 角色`，并明确零节点用户在「节点」或「账号」页的 `/onboarding` 承接。

#### WARNING

##### R1-W1: 视觉层级与原型产品文案违背 `frontend-experience-review` 原则（低频代理按钮抢占最高主按钮权重 + 内部变更说明泄露进产品 UI）

- **位置**：`prototype.html:727, 745, 775, 790, 810, 825`；截图 `1170-desktop-admin-menu-open.png`、`1170-desktop-storage.png`、`1170-desktop-nodes-v2.png`。
- **证据**：
  1. 在 `1170-desktop-admin-menu-open.png` 的「通用与桌面」页中，唯一实心紫色主按钮（`btn primary`）是低频覆盖入口「配置网络代理」，而用户明确强调“网络代理不是什么很特殊的”，该按钮应使用标准次级按钮样式，避免视觉权重倒挂。
  2. 原型产品区出现多处工程日志/评审说明口吻文案：`（已移除 6 个不生效的占位策略预设）`、`（桌面偏好已迁至「通用与桌面」）`、`（通过弹窗即时热生效，不与下方保存按钮冲突）`、`（已移除旧版不存在的头像/托盘错误指引）`、`（IM_USAGE_ACCEPT_TOKEN）`。这违反 *Let the UI speak for itself*，若实施期被照搬进 `zh.json` 会直接暴露内部实现。
- **未修后果**：页面视觉主次失衡；面向最终用户的正式界面混入“已移除旧版…”、“IM_USAGE_ACCEPT_TOKEN”等工程术语。
- **修订方向**：将「配置网络代理」改为常规次级按钮；彻底清除原型产品区内的工程/变更注释文案，只保留面向最终用户的自然产品语言（变动对比仅通过外层演示栏与「标出本次新增」橙色标注表达）。

##### R1-W2: 多处路由与移动端边界决策未收口（`/settings` 索引“或”字未定、移动端 `/me` 语言/退出/切换团队设计断层、`/settings/usage` 移动端缺返回、Solo 直访 `/settings/policies` 守卫未定义）

- **位置**：`design.md`（现状分析 `router.tsx`、`me-page.tsx`、`usage-page.tsx`、`policies-page.tsx`）；截图 `1170-mobile-me-v2.png`；真实代码 `src/IM/frontend/src/app/router.tsx:134-166`、`src/IM/frontend/src/features/me/me-page.tsx:76-323`。
- **证据**：
  1. `design.md` 对 `router.tsx` 写“默认 `/settings` 重定向保持指向 `/settings/agents` 或设置入口直达 `/settings/account`”，留下二选一歧义。实际必须明确锁定：`/settings` 索引保持 `<Navigate to="/settings/agents" replace />`（兼容 `InAppIMLink.swift:100` 等既有深链），而头像菜单「设置」直链 `/settings/account`。
  2. `1170-mobile-me-v2.png` 只画了两个分组卡片，省略了现有 `MePage` 的顶部个人身份卡、`EN | 中` 一键语言切换、`下载桌面端`、`切换团队/加入团队` 与 `退出登录`，且 `design.md` 未说明移动端 `/me` 是否保留 `EN | 中` 一键切换：若删掉一键切换、让移动浏览器用户多点一层进入只有 1 个语言下拉框的「通用与显示」，属于明显的交互倒退。
  3. `usage-page.tsx` 去掉硬编码 `← 账号设置` 后，桌面端由左侧设置栏导航，但移动端（`isMobile`）若不补 `<Link to="/me">‹ 我的</Link>`，移动 Web 从 `/me` 进入 `/settings/usage` 后会失去页内返回入口。
  4. `router.tsx:161-162` 中 `company` 有 `<SoloHiddenTeamRoute>`，但 `policies` 和 `usage` 没有；`design.md` 未明确纯个人 Solo 用户手动访问 `/settings/policies` 时应重定向还是展示单人本地附件容量。
- **未修后果**：实施者自行猜题导致路由/移动端行为与预期不符，或移动 Web 出现无法返回与切换语言变繁琐的回归。
- **修订方向**：在 `design.md` 逐项收口以上 4 个边界，并同步补全 `prototype.html` 移动 `390px` 态的完整上下文（身份头、快速语言策略、切换团队/退出登录与 `/settings/usage` 返回链）。

##### R1-W3: 全站「节点」命名清查遗漏多个高频硬编码中文组件，且移除 `onOpenDetails` 后未交代诊断恢复按钮去向

- **位置**：`design.md`（现状分析、关键决策 #5）；真实代码 `models-page.tsx:59, 64, 68`、`node-runtime-settings-section.tsx:66-86, 179, 319`、`desktop-node-diagnostics.tsx:24-26, 62-63`、`desktop-node-onboarding-banner.tsx:283-338`、`model-services-panel.tsx:149-176`。
- **证据**：
  1. `design.md` 仅列出 `zh.json`、`nodes-page.tsx` 和 `desktop-local-computer-card.tsx`，但紧邻「节点」的「AI 模型与 API」（`models-page.tsx`：“正在读取电脑… / 先连接运行助手的电脑 / 选择电脑 / 连接电脑 →”）、远端节点运行配置（`node-runtime-settings-section.tsx`：“电脑当前离线 / 刷新电脑可用模型失败”）、本机诊断条（`desktop-node-diagnostics.tsx`：“这台电脑暂时连不上 IM / 电脑服务仍在恢复 / 查看电脑设置”）以及节点引导横幅（`desktop-node-onboarding-banner.tsx`：“连接这台电脑 / 在「节点管理」中连接电脑”）均存在大量非 i18n 硬编码「电脑」文案。用户在同一设置中心内从「节点」切去「AI 模型与 API」马上又看到满屏「电脑」，命名统一会破功。
  2. `onOpenDetails` 在代码里的唯一消费点是 `desktop-node-diagnostics.tsx:62-63`（当本机节点 `catalog` 能力检查超时/繁忙时渲染「查看电脑设置」按钮）。移除冲突的远端 `NodeDetails` 抽屉是对的，但需明确该诊断按钮改为展开本机卡片的「高级运行设置」（或确认卡片已有「重新检查」足够替代并移除该死分支），不能静默删掉 prop 留下死代码。
- **未修后果**：设置中心相邻两页仍“左边叫节点、右边叫电脑”；诊断异常分支的按钮逻辑留死代码。
- **修订方向**：将上述硬编码「电脑」的设置中心高频组件纳入 M1 清查范围；明确 `DesktopNodeDiagnostics` 中 `catalog` 异常场景的替代交互并清理无用 `onDetails` 分支。

##### R1-W4: 关键旅程录屏计划与可见影响不相称，且未预判修改 `nanoassistant-docs` 触发的 CI `settings` 旅程门禁

- **位置**：`design.md`（本次审查安排、风险与回退、Milestones M1）；规范 `docs/development/journey-recording.md:11`、`scripts/ci_change_scope.py:240-258`。
- **证据**：
  1. 按 `docs/development/journey-recording.md:11`，“新入口、面板、设置或向导”属于**必须交付关键旅程录屏**的范围。本单新建两栏统一设置中心、新增 `/settings/general`、重塑头像菜单与团队药丸交互、跨多角色与 `/settings/agents` 隔离切换，可见交互变化大，`design.md` 写“**关键旅程录屏**: 不录”与规则不符。
  2. `design.md` 计划修改 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`，该路径位于 `scripts/ci_change_scope.py:255` 的 `JOURNEYS["settings"].shared` 中，会触发 `check_platform_parity.py` 强制校验 `settings/Web` 与 `settings/iOS`（须同步修改或由审查者在 `review.md` 记录 `retained` 理由与测试路径）。`design.md` 未识别此门禁依赖。
- **未修后果**：阶段 4 交付缺录屏返工；M1 末尾跑 `check_platform_parity.py` 时因未预留 `settings/Web`、`settings/iOS` 处置说明意外卡住 CI。
- **修订方向**：在 `design.md` 的「本次审查安排」中改为安排关键旅程录屏（列出必录旅程与视口）；在「既有约束」或「Milestones M1」中标明 `nanoassistant-docs` 触发 `JOURNEYS["settings"]` 及 `im-usage-http.ts` / `account-page.tsx` 触发 `usage` / `account` 旅程的 CI 闭环要求。

### Recommendations

- **R1-R1（设置中心激活态归属感）**：用户进入设置中心（`/settings/account`、`/settings/general` 等非 `/settings/agents` 路径）时，左侧主导航 4 个一级 tab 均不高亮；建议给左下角头像按钮外圈补轻量 `var(--im-accent)` 激活环，让用户一眼感知当前处于“个人/设置”空间。
- **R1-R2（审视纯 Web 浏览器端「通用与显示」单行空页问题）**：非桌面浏览器端 `/settings/general` 目前仅包含 1 个「界面语言」下拉框，相较改前多了一步点击且页面留白过空。建议评估：若 Web 端短期无其他通用偏好（主题、时区、通知等），纯浏览器端可考虑将语言保留在「账号与安全」或仅桌面端显示「通用与桌面」，避免为了双端对称制造单控件空页。
- **R1-R3（清理零引用组件 `DesktopCompactUpdateBox` 并迁移测试）**：从 `UserMenu` 和 `MePage` 移除 `DesktopCompactUpdateBox` 后，该组件在生产代码已无任何调用方，建议在 M1 明确删除死代码并将 `desktop-update-entry-points.test.tsx` 迁移至 `DesktopClientUpdateCard`（`/settings/general`）与 `DesktopRailUpdatePill` 的真实契约。


### Author Resolutions

- `R1-C1`: **accepted** — 在 `design.md`（现状分析、关键决策 #3、接口与数据流、五端矩阵、M1）、`spec.md` 与 `specs/im/{usage-telemetry,auth-tenancy,ios-client}.md` 中明确拆分解耦 `Usage.preference(owner, { extended, teamOwner })`，只要携带 `usageExtendedAccept` 即在 `GET`/`PATCH /im/v1/usage/consent` 返回 `summary_available: Boolean(this.options.acceptToken?.trim()) && this.accepting`（覆盖普通管理员与纯接收端服务）；`UsagePage` 先经 `useUsageConsent()` 门控 `getUsageSummary`；iOS 同步纳入 `UsageTelemetry.swift`、`UsageConsentSection.swift` 与 `UsageTelemetryTests.swift`（同步闭合 CI `JOURNEYS["usage"]`）。
- `R1-C2`: **accepted** — 在 `spec.md`、`design.md`（现状分析、关键决策 #2、五端矩阵升级 Desktop macOS/Windows 为 `native-sync`、M1）与 `specs/im/desktop-client.md` 中纳入 `apps/desktop/src/tray.rs`（`check_update` 4 个分支统一指向 `/settings/general`，保留 `open_nodes` → `/settings/nodes`）、`DesktopRailUpdatePill` 与 `DesktopNarrowUpdateBanner` 抑制路由改为 `/settings/general`、并明确移除 `UserMenu` 头像按钮上孤立的 `hasUpdateDot`（同时保留 `setDesktopUserMenuOpen` 互斥逻辑）。
- `R1-C3`: **accepted** — 在 `spec.md`、`design.md`（现状分析、关键决策 #4、五端矩阵、M1）与 `specs/im/ios-client.md` 中明确：iOS `MeView.swift` 对 `!user.canManageTeam` 将 `teamAccess` 改为不可点击的静态团队身份展示行（彻底避免空白二级页）；`SettingsPoliciesView.swift` 对 `!isAdmin` 经深链打开时展示「仅团队管理员可查看存储容量」提示并跳过 `loadCapacity()`；双端站内链接同步更新（Web `in-app-im-link.ts` 新增 `settings_general` 且 `/settings/policies` 改称「存储容量」，iOS `InAppIMLink.swift` 与 `InAppIMLinkTests.swift` 同步更新）。
- `R1-C4`: **accepted** — 已逐份核对 canonical specs，并在全部 6 份 delta-spec（`specs/im/{agents-nodes,auth-tenancy,desktop-client,usage-telemetry,web-chat-ux,ios-client}.md`）中完整保留所有仍适用的既有 canonical Scenarios 与规范正文，仅对本次变更的条款作精准修订。
- `R1-C5`: **accepted** — 在 `design.md`、`spec.md`、`specs/im/{auth-tenancy,desktop-client}.md` 与 `prototype.html` 中逐项解决：① 左上角团队药丸在真实 `88px` rail 宽度下放宽至 `78px` 并收紧内边距配 `10px` 箭头，实测中文/英文团队名清晰可读；② 定义 `768px–1023px` 中等视口顶部水平分组标签条折叠方案并实渲染 `960×720`（`1170-r2-medium-960-company.png`）验证 4 列表格零挤压；③ Solo 开启小团队后 `RemoteAccessPage` §3 隐藏重复团队表单并直链「团队管理 → 团队与成员」，并在 `prototype.html` 补齐「Solo 小团队」与「纯聊天未绑节点」两态实渲染；④ `AccountPage` 资料卡保留紧凑 `@username · 团队名 · 角色` 元信息行与零节点 `/onboarding` 恢复条。
- `R1-W1`: **accepted** — 已在 `prototype.html` 与 `design.md` 中将「配置网络代理」改为常规次级按钮（非紫色主按钮），并彻底清除原型产品区内全部工程/变更说明文案，仅通过外部演示栏与橙色标注表达变动。
- `R1-W2`: **accepted** — 已在 `design.md`、`spec.md`、`specs/im/{auth-tenancy,web-chat-ux}.md` 与 `prototype.html` 逐项收口：① 锁定 `/settings` 索引保持 `<Navigate to="/settings/agents" replace />`，头像菜单「设置」直链 `/settings/account`；② 移动端 `/me` 完整保留顶部身份卡、一键 `EN | 中` 语言快速切换、下载桌面端、切换团队与退出登录并实渲染 `1170-r2-mobile-me.png`；③ `/settings/usage` 移动端补 `<Link to="/me">‹ 我的</Link>` 返回链；④ `/settings/policies` 与 `/settings/usage` 补齐 `<SoloHiddenTeamRoute>` 守卫。
- `R1-W3`: **accepted** — 已在 `design.md`（现状分析、关键决策 #5、M1）将「节点」命名清查扩展至相邻设置中心硬编码「电脑」组件（`models-page.tsx`、`model-services-panel.tsx`、`node-runtime-settings-section.tsx`、`desktop-node-diagnostics.tsx`、`desktop-node-onboarding-banner.tsx`），并明确移除 `DesktopNodeDiagnostics` 死 `onDetails` prop 与分支（由卡片「重新检查」与高级设置承接）。
- `R1-W4`: **accepted** — 已在 `design.md`「本次审查安排」改为安排关键旅程录屏（覆盖桌面 `1280×800`、中等 `960×720` 与移动 `390×844` 设置中心连续旅程），并在「既有约束 / 风险 / M1」中明确 `usage`、`account`、`settings` 三条 CI 旅程门禁的 Web/IM/iOS 同步闭环。
- `R1-R1`: **accepted** — 采纳。在 `design.md` 与 `prototype.html` 中为处于设置中心路由时的左下角头像按钮增加轻量 `var(--im-accent)` 激活环。
- `R1-R2`: **accepted** — 采纳并折中优化：保留 `/settings/general`（「通用与显示」）作为 Web 端深链与 `DisplayPreferencesCard` 稳定承接页，同时在移动端 Web `/me` 保留顶部一键 `EN | 中` 切换，避免移动浏览器用户多点一层。
- `R1-R3`: **accepted** — 采纳。在 `design.md` 与 M1 明确删除零调用死组件 `DesktopCompactUpdateBox` 并将 `desktop-update-entry-points.test.tsx` 迁移至新契约。


---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`subagent`, same reviewer as Round 1, `change-design-reviewer` + `frontend-experience-review`)
- **Review Target**: 修订后的 `spec.md`、`design.md`、`prototype.html`、`specs/im/{agents-nodes,auth-tenancy,desktop-client,ios-client,usage-telemetry,web-chat-ux}.md` 及 8 张 R2 实渲染原型截图 `1170-r2-{desktop-admin-menu,desktop-admin-anno,medium-960-company,desktop-nodes,solo-team-remote,chat-only-account,desktop-member-account,mobile-me}.png`
- **review_mode**: `delta`
- **mode_reason**: 本轮基于 Round 1 全部 5 条 CRITICAL、4 条 WARNING 与 3 条 Recommendation 对共享接口（`Usage.preference` 解耦）、五端矩阵（Desktop 升级为 `native-sync` 并纳入 `tray.rs`）、iOS 权限与统计门控、三段响应式设置中心布局、原型全态与全部 6 份 delta-spec 进行了有界修订；未变更的既有架构边界沿用 Round 1 核验结果（`retained_from: Round 1`）。
- **started_at**: `2026-12-26T12:23:12+09:00`
- **completed_at**: `2026-12-26T12:25:00+09:00`
- **duration**: `1m 48s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`（另有 `2 Recommendations`，不阻断实施）。

Round 1 全部 9 项阻塞问题（`R1-C1`–`R1-C5`、`R1-W1`–`R1-W4`）及 3 项建议（`R1-R1`–`R1-R3`）均已实质性闭环；全部 6 份 delta-spec 完整保留了仍适用的 canonical Scenarios 且 `bash scripts/docs-check` 通过；8 张 R2 实渲染原型截图经独立肉眼走查，视觉层级、文案自明性、三段视口自适应与角色/模式边界均清晰成立。

### Coverage 与证据

- **变更范围复核**：逐项核验修订后的 `spec.md`、`design.md`、6 份 `specs/im/*.md` 及 8 张 R2 实渲染原型截图，并运行脚本对照 canonical specs 校验全部 `MODIFIED` 块场景保留率及 `bash scripts/docs-check`（`258 maintained Markdown sources, 77 required routes` 通过）。
- **未受影响基线**：`retained_from: Round 1`（既有 `SettingsPageShell` 白名单放行 `/settings/agents*` 与 `/settings/nodes/:nodeId/agents/new` 机制、`/im/v1/settings/policies` 后端兼容保留边界、复用既有 `DisplayPreferencesCard`/`DesktopNetworkProxyDialog`/`AttachmentCapacityPanel` 等组件选型及与 `feat-1168` 的并行隔离边界均未变化）。
- **前端体验独立走查结论（8 张 R2 原型截图）**：
  - `1170-r2-desktop-admin-menu.png` / `1170-r2-desktop-admin-anno.png`：`88px` rail 内放宽后的 `78px` 团队药丸清晰可读（`● 星火团队 ⌄` 不再挤碎）；左下角头像呈现轻量紫色激活环且无孤立红点；瘦身 4 项菜单克制清晰；「配置网络代理」已降为常规次级按钮，不再抢占主按钮权重；产品区已彻底清理工程变更说明文案，标注开关开启时无裁切遮挡。
  - `1170-r2-medium-960-company.png`：`960×720` 中等视口正确折叠为顶部水平分组标签条，「团队与成员」4 列表格舒展零挤压，左下角更新胶囊在非 `/settings/general` 页面正常露出。
  - `1170-r2-desktop-nodes.png`：统一采用「节点 / 本机节点」命名，顶部已无客户端更新卡，本机节点高级设置中「配置网络代理」为次级弹窗入口、与「保存运行设置」清晰分离。
  - `1170-r2-solo-team-remote.png`：Solo 开启小团队后「多设备与远程」§3 收敛为开关 + 摘要 +「前往团队与成员 →」，彻底消除与「团队管理」的双表单重复。
  - `1170-r2-chat-only-account.png` / `1170-r2-desktop-member-account.png`：纯聊天零节点与普通成员账号页完整保留 `@username · 团队名 · 角色` 元信息与零节点 `/onboarding` 继续设置条，普通成员完全隐藏「团队管理」分区。
  - `1170-r2-mobile-me.png`：`390×844` 移动 `/me` 完整呈现顶部身份卡、一键 `EN | 中` 切换、「个人与本机」与「团队管理」分组（含开启接收端后的「产品使用统计」）、以及「切换团队 / 退出登录」。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验依据 | 状态 |
|---|---|---|---|
| `R1-C1` | accepted | `design.md` 已明确拆分 `Usage.preference(owner, { extended, teamOwner })`，在 `extended === true` 时独立返回 `summary_available: Boolean(this.options.acceptToken?.trim()) && this.accepting`（覆盖普通 `admin` 与无外发 `receiver` 的纯接收服务），`UsagePage` 先经 `useUsageConsent()` 门控 `getUsageSummary`，iOS 同步纳入 `UsageTelemetry.swift` + `UsageConsentSection.swift` 并闭合 CI `usage` 旅程；`specs/im/{usage-telemetry,auth-tenancy,ios-client}.md` 同步落地。 | **closed** |
| `R1-C2` | accepted | `design.md` 五端矩阵已将 `Desktop (macOS)` / `Desktop (Windows)` 升级为 `native-sync` 并纳入 `apps/desktop/src/tray.rs`（`check_update` 4 个分支统一指向 `/settings/general`，保留 `open_nodes` → `/settings/nodes`）；`DesktopRailUpdatePill` 与 `DesktopNarrowUpdateBanner` 抑制路径同步改为 `/settings/general`（原型截图 `1170-r2-desktop-admin-menu.png` vs `1170-r2-medium-960-company.png` 亦验证切换抑制）；`UserMenu` 明确移除孤立 `hasUpdateDot` 并保留 `setDesktopUserMenuOpen` 互斥。 | **closed** |
| `R1-C3` | accepted | `spec.md`、`design.md` 与 `specs/im/ios-client.md` 已明确：iOS `MeView.swift` 对 `!user.canManageTeam` 改为不可点击的静态团队身份展示行（彻底消除空白二级页）；`SettingsPoliciesView.swift` 对 `!isAdmin` 深链打开展示「仅团队管理员可查看存储容量」并跳过 `loadCapacity()`；Web `in-app-im-link.ts`（新增 `settings_general`、`settings_policies` 改「存储容量」）与 iOS `InAppIMLink.swift` 同步对齐。 | **closed** |
| `R1-C4` | accepted | 脚本核对全部 6 份 `specs/im/*.md` 并逐份审读正文：所有 `MODIFIED Requirements` 均锚定正确 canonical 标题且完整保留了仍适用的既有 canonical Scenarios（零契约回退），`bash scripts/docs-check` 全绿。 | **closed** |
| `R1-C5` | accepted | ① 药丸在 `88px` rail 放宽至 `78px` + 紧凑内边距，`1170-r2-desktop-admin-menu.png` 实测清晰可读；② 定义 `768–1023px` 顶部水平分组条并在 `1170-r2-medium-960-company.png` 实渲染验证 4 列表格零挤压；③ Solo 小团队 `RemoteAccessPage` §3 已去重并直链 `/settings/company`，原型补齐「Solo 小团队」与「纯聊天未绑节点」两态并实渲染；④ `AccountPage` 资料卡保留 `@username · 团队名 · 角色` 元信息与零节点 `/onboarding` 恢复条。 | **closed** |
| `R1-W1` | accepted | `1170-r2-desktop-admin-menu.png` 验证「配置网络代理」已降为常规次级按钮；全部 8 张截图与 `prototype.html` 产品区已无工程/变更日志文案泄露。 | **closed** |
| `R1-W2` | accepted | ① 锁定 `/settings` 索引保持重定向 `/settings/agents`，头像菜单「设置」直链 `/settings/account`；② `1170-r2-mobile-me.png` 与 `design.md` 完整保留移动端身份卡、一键 `EN \| 中`、切换团队与退出；③ `/settings/usage` 移动端补 `<Link to="/me">‹ 我的</Link>`；④ `/settings/policies` 与 `/settings/usage` 补齐 `<SoloHiddenTeamRoute>`。 | **closed** |
| `R1-W3` | accepted | `design.md` 已将 `models-page.tsx`、`model-services-panel.tsx`、`node-runtime-settings-section.tsx`、`desktop-node-diagnostics.tsx`、`desktop-node-onboarding-banner.tsx` 全部纳入「节点」命名清查，并明确移除 `DesktopNodeDiagnostics` 无用 `onDetails` prop 与死分支。 | **closed** |
| `R1-W4` | accepted | `design.md`「本次审查安排」已改为安排关键旅程录屏并列明 `1280×800` / `960×720` / `390×844` 必录旅程；`既有约束`、`风险与回退` 与 M1 已显式覆盖 `usage`/`account`/`settings` 三条 CI 旅程门禁闭环。 | **closed** |
| `R1-R1` | accepted | 采纳，左下角头像设置空间激活环已在 `design.md`、`spec.md` 与 `1170-r2-desktop-admin-menu.png` 中落地。 | **closed** |
| `R1-R2` | accepted | 采纳，保留 `/settings/general` 作为统一深链承接页的同时在移动 Web `/me` 保留一键 `EN \| 中` 切换。 | **closed** |
| `R1-R3` | accepted | 采纳，`design.md` 与 M1 已明确删除零引用组件 `DesktopCompactUpdateBox` 并迁移 `desktop-update-entry-points.test.tsx`。 | **closed** |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **R2-R1（实施期两处文档路径/属性名小笔误提示）**：实施者按 M1 落地时注意三处实际源码位置与 `design.md` 个别行文字的细微出入，直接以真实仓路径为准即可（不影响设计语义）：
  1. `DesktopCompactUpdateBox` 实际定义在 `src/IM/frontend/src/desktop/desktop-update-pill.tsx:426`（而非 `desktop-client-update-card.tsx`）；
  2. iOS 单元测试目录为 `src/IM/ios/Tests/{UsageTelemetryTests,InAppIMLinkTests}.swift`（而非 `src/IM/ios/NanoIMTests/`）；
  3. `UsageConsentSection.swift` 中的状态属性名为 `@State private var consent: UsageConsent?`，门控表达式对应 `consent?.summary_available == true`（而非 `state.summaryAvailable`）。
- **R2-R2（设置侧栏「节点」零在线徽标颜色区分）**：在 `1170-r2-chat-only-account.png` 中，侧栏「节点」右侧的 `未连接` 徽标沿用了在线态绿底色；实际前端实现 `settings-center-nav.tsx` 时，对 `0 在线` / `未连接` 建议使用中性灰底色（`muted`），仅在 `onlineCount > 0` 时使用绿色在线态，避免视觉语义混淆。
