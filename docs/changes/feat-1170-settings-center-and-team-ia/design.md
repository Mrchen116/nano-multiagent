# feat-1170: 统一设置中心与团队管理信息架构、节点命名收口及假策略页退役 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约与 IM 服务端（`packages/product-contracts/`、`apps/im-server/`）**：
  - `packages/product-contracts/src/im-usage-http.ts`：在 `usageConsent` schema 增加向后兼容的可选字段 `summary_available: z.boolean().optional()`。
  - `apps/im-server/src/usage.ts`（lines 123–127, 164–179）：重构 `Usage.preference(owner, { extended, teamOwner })`，将协议协商（`extended = req.headers.accept === usageExtendedAccept`）与团队所有者判断（`teamOwner = ctx.identity.teamRole(user) === 'owner'`）解耦；只要 `extended === true`，无论是否为 `owner`（团队普通 `admin` 同样生效）也无论当前服务是否配置了外发 `receiver`（`state.available`），均在 `GET` 与 `PATCH /im/v1/usage/consent` 响应体中附带 `summary_available: Boolean(this.options.acceptToken?.trim()) && this.accepting`；仅 `team_enabled` 继续受 `teamOwner && state.available` 门控。未携带 `usageExtendedAccept` 的旧严格解码器收到的字段集合完全不变。
- **Desktop 原生宿主（`apps/desktop/src/`）**：
  - `apps/desktop/src/tray.rs`（lines 982–1009）：将系统托盘「检查更新」4 个分支中的 `ensure_main_window(&app_u, Some("/settings/nodes"))` 统一更新为 `Some("/settings/general")`，使点击托盘「检查更新 / 安装包引导」准确落地到包含 `DesktopClientUpdateCard` 的「通用与桌面」页；托盘既有 `open_nodes` 菜单项继续指向 `/settings/nodes`。不新增托盘「网络代理」菜单项。
- **Web & Desktop 共享前端（`src/IM/frontend/src/`）**：
  - 顶层壳、菜单与更新提示联动：
    - `src/IM/frontend/src/app/shell/user-menu.tsx`（156 行）：瘦身弹窗，移除 `DesktopCompactUpdateBox`、平铺二级设置项、内联语言折叠及头像按钮上孤立的 `hasUpdateDot`（更新提醒由紧邻其上的 `DesktopRailUpdatePill` 承担，同时保留 `setDesktopUserMenuOpen` 互斥通知）；保留个人身份头、`设置`（直达 `/settings/account`）、`团队管理`（仅非纯个人 Solo 管理员，直达 `/settings/company`）、`切换团队 / 加入团队`（桌面端一级保留）、`下载桌面端`（仅浏览器 Web）与 `退出登录`（非 Solo）；当当前路由位于设置中心白名单内时，给左下角头像按钮增加轻量 `var(--im-accent)` 激活环，表达“当前在个人/设置空间”。
    - `src/IM/frontend/src/desktop/desktop-rail-workspace-pill.tsx`（93 行）与 `src/IM/frontend/src/desktop/desktop.css`（lines 1316–1346）：在左上角团队药丸补紧凑 `10px` `ChevronDown` 视觉指示，并将药丸在 `88px` rail 内横向放宽至 `78px`（`padding: 3px 4px; gap: 2px; margin-inline: -5px`），避免团队名被压成 2–3 字符，确保中英文团队名均可清晰辨识。
    - `src/IM/frontend/src/desktop/desktop-update-pill.tsx`（lines 40, 46, 64–68, 299）：`DesktopRailUpdatePill` 将 `onNodesPage` 改为 `onGeneralPage = location.pathname.startsWith("/settings/general")`，滚动定位到 `/settings/general` 的 `[data-testid="desktop-client-update-card"]`，并在用户处于 `/settings/general` 时抑制左下角重复浮层；`DesktopNarrowUpdateBanner` 抑制条件同步改为 `location.pathname.startsWith("/settings/general")`；删除已零调用的死组件 `DesktopCompactUpdateBox`（位于 `desktop-client-update-card.tsx`），并将 `desktop-update-entry-points.test.tsx` 迁移至新契约。
    - `src/IM/frontend/src/app/router.tsx`（168 行）：锁定 `/settings` 索引路由保持 `<Navigate to="/settings/agents" replace />`（兼容既有深链与 `InAppIMLink`）；新增 `/settings/general` → `GeneralSettingsPage`；为 `/settings/policies` 与 `/settings/usage` 补齐 `<SoloHiddenTeamRoute>` 保护（与 `/settings/company` 一致，纯个人 Solo 直访时平滑重定向至 `/chat`）。
    - `src/IM/frontend/src/features/navigation/in-app-im-link.ts`：新增 `/settings/general`（`settings_general`）站内链接解析，并将 `/settings/policies` 友好标签由「用量与规则」更新为「存储容量 / Storage capacity」。
  - 统一设置中心（新增独立组件与样式，控制单文件行数远低于 800 行门禁）：
    - `src/IM/frontend/src/features/settings/settings-page-shell.tsx`（9 行 → 统一设置中心壳，仅对设置中心白名单路径渲染导航壳，对 `/settings/agents*` 与 `/settings/nodes/:nodeId/agents/new` 原样透传 `<Outlet />`）。
    - 新增 `src/IM/frontend/src/features/settings/settings-center-nav.tsx` + `settings-center.css`：
      - 宽屏（`>= 1024px`）：`224px` 左侧固定分组导航（「个人与本机」+ 管理员专属「团队管理」）+ 右侧自适应内容区；
      - 中等视口（`768px–1023px`）：自动折叠为**顶部水平分组标签条**（将「个人与本机」与「团队管理」分排或带轻量分隔横排可滚动展示），把整块 `680px–935px` 内容宽度完整让给 `CompanyMembersPage` 4 列表格、`RemoteAccessPage` 双列网格与 `UsagePage` 双栏表，杜绝中窄屏挤压与横向溢出；
      - 移动端（`< 768px`）：沿用 `/me` 一级列表进入各设置子页并保留页内「‹ 我的」返回链。
    - 新增 `src/IM/frontend/src/features/settings/general/general-settings-page.tsx`：承载 `DisplayPreferencesCard`（语言 + 桌面缩放）、桌面端 `DesktopProxySummaryCard`（只读当前生效路线 + 常规次级样式「配置网络代理」按钮触发 `DesktopNetworkProxyDialog`）、`DesktopClientUpdateCard`、`DesktopSidebarPreferencesCard`、`DesktopHistorySettings`。普通 Web 浏览器端标题为「通用与显示」，紧凑呈现 `DisplayPreferencesCard`；桌面端标题为「通用与桌面」，完整呈现上述 5 项且在纯聊天未绑节点模式下同样可用。
  - 既有设置页清理、去重与「节点」命名统一：
    - `src/IM/frontend/src/features/settings/account/account-page.tsx`（584 行）：剥离 `DisplayPreferencesCard`、`DesktopSidebarPreferencesCard`、`DesktopHistorySettings` 与冗余的团队/节点跳转大卡片；在顶部个人资料卡内以紧凑单行元信息保留 `@username · 团队名 · 本人角色`（确保普通成员也能在设置中心核对自身身份），当 `computerCount === 0` 时保留轻量的「尚未连接节点，继续助手设置 → (`/onboarding`)」引导条，不丢失既有 canonical 恢复路径。
    - `src/IM/frontend/src/features/settings/nodes/nodes-page.tsx`（153 行）：移除顶部 `<DesktopClientUpdateCard />`；文案统一使用「节点」；移除传给 `DesktopLocalComputerCard` 的 `onOpenDetails`（消除打开第二套冲突远端 `NodeDetails` 抽屉）；零节点空态继续提供清晰连接引导与 `/onboarding` 续接入口。
    - `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`：移除高级运行设置中内嵌的 `DesktopNetworkProxyEditor variant="card"` 双保存块，改为只读代理路线摘要 + 次级样式「配置网络代理」弹窗按钮；移除对本机节点打开远端详情抽屉的入口；文案统一为「本机节点」。
    - `src/IM/frontend/src/desktop/desktop-node-diagnostics.tsx`：同步清理硬编码「电脑」文案为「节点 / 本机节点」，并移除不再使用的 `onDetails` prop 与“查看电脑设置”死分支（`catalog` 繁忙/超时时由卡片内置「重新检查」与「高级运行设置」直接承接）。
    - `src/IM/frontend/src/features/settings/models/model-proxy-dialog.tsx`（119 行）：修正指引文案，从不存在的“左下角头像 → 网络代理 / 系统托盘 → 网络代理…”改为真实的「设置 → 通用与桌面 → 网络代理」。
    - 相邻设置中心硬编码「电脑」文案清查：`src/IM/frontend/src/features/settings/models/models-page.tsx`、`src/IM/frontend/src/features/settings/models/model-services-panel.tsx`、`src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx`、`src/IM/frontend/src/desktop/desktop-node-onboarding-banner.tsx`（将可见中文中的「电脑 / 连接电脑 / 这台电脑」统一为「节点 / 连接节点 / 本机节点」，仅保留系统硬件语境如“本台电脑未安装”的必要表述）。
    - `src/IM/frontend/src/features/settings/remote-access/remote-access-page.tsx`：当 Solo 所有者已开启小团队（`!isSoloPersonalOnly`）时，第 3 步不再重复渲染与「团队管理 → 团队与成员」冲突的第二份 `<TeamSettingsCard />` 与重复团队名/邀请编辑区，收敛为开启开关 + 清晰摘要与直达「前往团队与成员管理 → (`/settings/company`)」按钮（仍保留助手公开可见性快捷切换与局域网/Tailscale 配对及 Docker 导出）。
    - `src/IM/frontend/src/features/settings/policies/policies-page.tsx`（307 行）：删除 6 个不生效策略字段及提交表单，重构为管理员专属「存储容量」页（仅渲染 `AttachmentCapacityPanel`，非管理员展示明确「仅团队管理员可查看存储容量」提示且不请求容量接口）。
    - `src/IM/frontend/src/features/settings/company/company-invites-card.tsx`（504 行）：修复 `mode === "closed"` 时指向 `/settings/policies` 的死链（Solo 指向 `/settings/remote-access`，非 Solo 提示联系部署管理员）。
    - `src/IM/frontend/src/features/usage/usage-consent.tsx`（197 行）与 `usage-page.tsx`（104 行）：仅当 `isTeamAdmin(user) && consent?.summary_available === true` 时向管理员展示「产品使用统计」入口；`UsagePage` 先读取 `useUsageConsent()` 并严格按 `enabled: admin && consent?.summary_available === true` 门控 `getUsageSummary(...)`（不发必败 503 请求）；桌面端移除硬编码 `← 账号设置`，移动端（`isMobile`）保留 `<Link to="/me">‹ 我的</Link>` 返回入口。
    - `src/IM/frontend/src/features/me/me-page.tsx`（324 行）：移动端 Web 完整保留顶部个人身份卡、一键 `EN | 中` 语言快速切换（不让移动浏览器用户多点一层）、下载桌面端、切换/加入团队与退出登录；移除 `DesktopCompactUpdateBox`；设置列表按「个人与本机」（账号与安全、通用与显示、节点、AI 模型与 API、多设备与远程）+ 管理员专属「团队管理」（团队与成员、存储容量、按 `summary_available` 门控的产品使用统计）清晰分组，节点入口统一称「节点」。
    - `src/IM/frontend/src/i18n/{zh,en}.json`：统一节点命名（「我的电脑」→「节点」等）、新增设置中心分组/「通用与桌面 / 通用与显示」/「存储容量」/「团队管理」及 `chat.inAppLinks` 中英文文案。
- **原生 iOS 客户端（`src/IM/ios/NanoIM/`）**：
  - `Features/Me/SettingsPoliciesView.swift`（235 行）：删除 6 个不生效占位策略字段与保存栏，收敛为管理员专属「存储容量」页（仅展示 `AttachmentCapacity` 加载、刷新与各成员占比）；当 `!isAdmin`（例如经消息站内深链打开）时明确展示「仅团队管理员可查看存储容量」提示并跳过 `loadCapacity()`。
  - `Features/Me/MeView.swift`（870 行，存量超限，仅做局部精简与文案修正，净行数只减不增）：对 `!user.canManageTeam` 将 `teamAccess` 渲染为不可点击的静态团队身份展示行（保留团队名与本人角色，无跳转箭头，彻底消除非管理员点击进入空白页的死胡同）；管理员进入二级页时标题与副标题对齐「存储容量」。
  - `Client/UsageTelemetry.swift` & `Features/Me/UsageConsentSection.swift`（line 52）& `NanoIMTests/UsageTelemetryTests.swift`：在 `UsageConsent` 解码可选 `summary_available: Bool?`，仅当 `viewer?.canManageTeam == true && state.summaryAvailable == true` 时渲染「在网页中查看产品使用统计」链接，同步补齐单测（同时闭合 CI `JOURNEYS["usage"]`）。
  - `App/InAppIMLink.swift`（line 270）& `NanoIMTests/InAppIMLinkTests.swift`：将 `.settingsPolicies` 友好标题更新为「存储容量 / Storage capacity」并同步单测。
- **随包内置产品手册 Skill（`packages/personal-assistant/assets/skills/nanoassistant-docs/`）**：
  - 核对并同步 `references/getting-started.md` 与 `references/web-im-and-agents.md` 中提及「我的电脑 / 系统策略 / 头像菜单 / 网络代理路径」的过时导航指引。

### 既有约束

- 严守 800 行源码门禁（`scripts/check_source_size.py`）：新增设置中心导航与通用设置页均独立建文件，不撑大 `account-page.tsx`、`desktop-local-computer-card.tsx`、`tray.rs`（仅原地替换 4 处路径字符串，净增量 0 行）或 `MeView.swift`（净行数只减不增）。
- 严守 `im-usage-http.ts` 向后兼容与 CI 旅程门禁（`scripts/check_platform_parity.py`）：
  - 旧客户端不传 `Accept: application/json; usage=2` 时，服务端不返回新增 `summary_available` 字段；修改 `packages/product-contracts` 后同步执行 `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts`；
  - 本单触及 `im-usage-http.ts` / `usage.ts` / `usage-consent.tsx`（命中 `JOURNEYS["usage"]`）、`account-page.tsx`（命中 `JOURNEYS["account"]`）以及 `nanoassistant-docs/references/web-im-and-agents.md`（命中 `JOURNEYS["settings"]`），本单在 Web 与 iOS 端同步落地（`UsageTelemetry.swift` + `UsageConsentSection.swift`、`MeView.swift` + `SettingsPoliciesView.swift`）并补齐对应单测，确保 `check_platform_parity.py` 全部旅程绿灯。
- 严守 `feat-1168` 并行隔离：`desktop-local-computer-card.tsx`、`nodes-page.tsx`、`models-page.tsx` 仅做与本单强相关的代理弹窗化、去冲突详情入口、去顶部更新卡和「节点」命名统一，不改写 LLM Gate / 外部 CLI 主引擎或安全审核模型业务逻辑。
- 严守 `/settings/agents/*` 与 `/settings/nodes/:nodeId/agents/new` 不受设置中心侧栏侵入：这两个路径归属主导航「智能体」，必须保持全宽展示。
- 严守 Solo 与团队权限隔离：`isSoloPersonalOnly` 下隐藏「团队管理」分区并用 `<SoloHiddenTeamRoute>` 守卫 `/settings/company`、`/settings/policies`、`/settings/usage`；`isSoloOwnerSession` 下展示「多设备与远程」；保留 `/im/v1/settings/policies` 后端兼容端点不删。

### 可复用能力

- `DisplayPreferencesCard`（`feat-1158` 已落盘）：已内置语言切换 + 桌面缩放，直接从 `AccountPage` 迁入 `GeneralSettingsPage`。
- `DesktopClientUpdateCard`、`DesktopSidebarPreferencesCard`、`DesktopHistorySettings`、`DesktopNetworkProxyDialog`、`AttachmentCapacityPanel`、`DesktopWorkspaceSwitchDialog`：均为现成独立组件，直接重组归位即可，零重复造轮子。
- `useUsageConsent` / `getUsageConsent`：已在应用壳和账号页复用同一个 React Query 缓存键，设置中心导航、`UsagePage` 与 `MePage` 共享读取 `summary_available` 而无额外轮询开销。

### 相关历史

- `feat-1158`（桌面端界面缩放与聊天默认排版微调）：刚将 `DisplayPreferencesCard` 落入 `AccountPage`；本单将其平滑迁移至统一的「通用与桌面」页并保留全部缩放/语言功能与 `data-testid` 契约。
- `feat-1168`（LLM Gate 与第三方 Harness 体验重构，并行分支中）：改动 `nodes-page.tsx` / `desktop-local-computer-card.tsx` 的安全审核模型展示；本单不触碰安全审核模型字段逻辑，保持低冲突面。

## 架构总览

```mermaid
flowchart LR
  subgraph Rail["左侧一级导航 (AppShell, 88px)"]
    PILL["团队药丸 (Desktop, 78px)\n● Team Name ⌄"]
    TABS["聊天 / 同事 / 任务 / 智能体"]
    UPPILL["有新版时：DesktopRailUpdatePill\n(在 /settings/general 时隐藏)"]
    AVATAR["左下角头像 (UserMenu)\n极简 3-4 项 + 设置中心激活环"]
  end

  subgraph Tray["桌面系统托盘 (tray.rs)"]
    T_UPD["检查更新 → /settings/general"]
    T_NODE["节点管理 → /settings/nodes"]
  end

  subgraph Menu["瘦身后的头像弹窗"]
    M_SET["设置 → /settings/account"]
    M_TEAM["团队管理 (仅管理员) → /settings/company"]
    M_SW["切换团队 / 加入团队 (仅桌面)"]
    M_OUT["退出登录 (非 Solo)"]
  end

  subgraph Shell["统一设置中心 (SettingsPageShell)"]
    direction TB
    subgraph Nav["二级导航 (settings-center-nav.tsx)\n>=1024px 左侧栏 224px | 768-1023px 顶部水平分组条"]
      G1["【个人与本机】\n• 账号与安全 (/settings/account)\n• 通用与桌面 (/settings/general)\n• 节点 (/settings/nodes)\n• AI 模型与 API (/settings/models)\n• 多设备与远程 (/settings/remote-access, Solo)"]
      G2["【团队管理】(仅非纯Solo管理员)\n• 团队与成员 (/settings/company)\n• 存储容量 (/settings/policies)\n• 产品使用统计 (/settings/usage, 仅 summary_available=true)"]
    end
    CONTENT["右侧内容区 (<Outlet />)"]
  end

  PILL --> SWDLG["DesktopWorkspaceSwitchDialog"]
  M_SW --> SWDLG
  AVATAR --> Menu
  M_SET --> Shell
  M_TEAM --> Shell
  T_UPD --> Shell
  T_NODE --> Shell
  Nav --> CONTENT
```

- **改前**：`SettingsPageShell` 仅透传 `<Outlet />`；头像弹窗堆叠巨型更新卡和 10 项设置且头像带孤立红点；「账号」混杂缩放/浏览器/缓存/团队摘要；「节点」页标题叫「我的电脑」且顶着客户端更新卡，托盘「检查更新」与更新胶囊硬编码跳 `/settings/nodes`；本机节点既有内嵌双保存代理又能打开第二套远端抽屉；`/settings/policies` 在 Web/iOS 展示 6 个假策略字段且 iOS 普通成员点击团队会进空白页；`/settings/usage` 入口在 Web/iOS 对所有自建团队管理员暴露且后端 `preference()` 把协议协商与 `teamOwner` 混在一起。
- **改后**：头像弹窗精简至身份 + 设置 + 团队管理（管理员）+ 切换团队（桌面）+ 退出；设置中心按 `>=1024px` 左侧两栏 / `768-1023px` 顶部水平分组条 / `<768px` 移动 `/me` 入口三段自适应；托盘与更新胶囊全部对齐 `/settings/general`；全站设置与模型/诊断页统一称「节点」；假策略表单双端下线且 iOS 非管理员静态展示团队身份不跳空页；产品使用统计在后端、Web、iOS 全链路严格按 `summary_available` 门控。

## 关键决策

### 1. `SettingsPageShell` 按路径精确分流，并定义三段响应式导航（`>=1024px` / `768–1023px` / `<768px`）

- **结论**：
  - `SettingsPageShell` 仅包裹设置中心白名单路径（`/settings/account`、`/settings/general`、`/settings/nodes` 精确匹配、`/settings/models`、`/settings/remote-access`、`/settings/company`、`/settings/policies`、`/settings/usage`），对 `/settings/agents*` 与 `/settings/nodes/:nodeId/agents/new` 继续原样透传 `<Outlet />`。
  - 锁定 `/settings` 索引重定向保持 `<Navigate to="/settings/agents" replace />`（兼容既有深链），而头像菜单「设置」直达 `/settings/account`，「团队管理」直达 `/settings/company`。
  - 视口自适应三段策略：
    1. `>= 1024px`：左 `224px` 固定分组侧栏 + 右侧主内容区；
    2. `768px–1023px`：侧栏自动折叠为顶部水平分组标签条，将完整内容宽度（`680px–935px`）留给 `CompanyMembersPage` 4 列表格、`RemoteAccessPage` 双列网格与 `UsagePage` 统计表，彻底避免两栏挤压与横向溢出；
    3. `< 768px`（`useIsMobile()`）：继续由 `/me` 进入各单页并保留页内「‹ 我的」返回链（含补齐 `/settings/usage` 移动端返回链接）。
  - 处于设置中心路由时，左下角头像按钮展示轻量 `var(--im-accent)` 激活环，提供清晰的全局位置归属感。
- **理由**：既保持既有 URL 与「智能体」主导航零破坏，又确保中小桌面窗和宽表格页面完全不崩版。

### 2. 新增 `/settings/general`（「通用与桌面 / 通用与显示」），并全链路同步桌面更新跨入口（托盘 / 胶囊 / 窄窗条）

- **结论**：
  - 将 `DisplayPreferencesCard`、`DesktopNetworkProxySummaryCard`（次级按钮触发 `DesktopNetworkProxyDialog`）、`DesktopClientUpdateCard`、`DesktopSidebarPreferencesCard` 与 `DesktopHistorySettings` 统一收口到 `/settings/general`（纯聊天模式同样可用）；桌面端标题「通用与桌面」，浏览器端标题「通用与显示」。
  - 移动端 Web `/me` 保留顶部一键 `EN | 中` 快速切换按钮，避免移动浏览器用户多点一层进入「通用与显示」。
  - 全链路同步更新入口：`apps/desktop/src/tray.rs` 中 `check_update` 的 4 个跳转分支统一由 `/settings/nodes` 改为 `/settings/general`（保留 `open_nodes` → `/settings/nodes`）；`DesktopRailUpdatePill` 与 `DesktopNarrowUpdateBanner` 的抑制路由统一改为 `/settings/general`；删除头像按钮上孤立的 `hasUpdateDot` 与零调用死组件 `DesktopCompactUpdateBox`。
  - `AccountPage` 在剥离桌面偏好后，于顶部个人资料卡内保留紧凑单行 `@username · 团队名 · 本人角色` 身份元信息，并在 `computerCount === 0` 时保留「继续助手设置 → (`/onboarding`)」恢复入口。
- **理由**：让所有客户端更新入口指向唯一权威落点，杜绝托盘跳空页和双更新浮层叠压，同时不丢失普通成员查看自身角色和零节点继续引导的既有能力。

### 3. 解耦 `Usage.preference()` 协议协商与 `teamOwner`，在 Web 与 iOS 双端全链路门控「产品使用统计」

- **结论**：
  - `packages/product-contracts/src/im-usage-http.ts` 增加 `summary_available: z.boolean().optional()`。
  - `apps/im-server/src/usage.ts` 将 `preference(owner, { extended, teamOwner })` 拆清职责：只要 `extended === true`（`Accept: application/json; usage=2`），在 `GET` 与 `PATCH /im/v1/usage/consent` 响应中均返回 `summary_available: Boolean(this.options.acceptToken?.trim()) && this.accepting`——既不再把普通团队 `admin` 误排在外，也不因纯接收端未配 `receiver` 触发早退。
  - Web 前端：`SettingsCenterNav`、`MePage`、`UsageConsentCard` 仅在 `isTeamAdmin(user) && consent?.summary_available === true` 时展示「产品使用统计」入口；`UsagePage` 先读取 `useUsageConsent()` 并严格按 `enabled: admin && consent?.summary_available === true` 门控 `getUsageSummary`，未开启时直接展示清晰说明而不发必败查询；`/settings/usage` 同时加 `<SoloHiddenTeamRoute>`。
  - iOS 原生：`UsageTelemetry.swift` 解码可选 `summary_available: Bool?`，`UsageConsentSection.swift` 仅在 `viewer?.canManageTeam == true && state.summaryAvailable == true` 时展示 Web 统计看板链接，并补充 `UsageTelemetryTests.swift`。
- **理由**：修复普通管理员和纯接收服务拿不到标志的边界漏洞，防止自建团队在 Web 或 iOS 露出死看板入口，同时一次闭合 CI `JOURNEYS["usage"]`。

### 4. Web 与 iOS 同步退役 6 个假策略字段，收敛为管理员专属「存储容量」，并消除 iOS 非管理员空页与 Solo 小团队双表单

- **结论**：
  - Web `PoliciesPage` 保留 `/settings/policies` 路由兼容并加 `<SoloHiddenTeamRoute>`，删除 6 个占位策略输入与提交逻辑，标题改为「存储容量」，管理员直出 `AttachmentCapacityPanel`，非管理员展示明确无权限说明且不发起容量请求；`CompanyInvitesCard` 修复 `mode === "closed"` 死链。
  - iOS `SettingsPoliciesView.swift` 同步删除 6 个输入框与保存栏，非管理员经深链打开时展示「仅团队管理员可查看存储容量」提示并跳过 `loadCapacity()`；`MeView.swift` 在 `!user.canManageTeam` 时将 `teamAccess` 改为不可点击的静态团队身份展示行（保留团队名与角色，无跳转箭头）。
  - 双端站内链接同步：Web `in-app-im-link.ts` 新增 `settings_general` 并将 `settings_policies` 友好标签改为「存储容量 / Storage capacity」；iOS `InAppIMLink.swift` 同步 `.settingsPolicies` 标签并更新 `InAppIMLinkTests.swift`。
  - Solo 小团队去重：当 Solo 所有者开启小团队（`!isSoloPersonalOnly`）后，`RemoteAccessPage` §3 隐藏重复的 `<TeamSettingsCard />` 表单，改为状态摘要 + 「前往团队与成员管理 → (`/settings/company`)」直链，避免两处改团队名/发邀请。
- **理由**：消灭假功能和空二级页死胡同，让 Solo 开启小团队后自然汇入统一团队管理模型。

### 5. 全站设置与相邻页面统一「节点」命名，并彻底清理本机节点双管理、双保存与死分支

- **结论**：
  - 将 `zh.json` 节点相关词条以及 `nodes-page.tsx`、`desktop-local-computer-card.tsx`、`desktop-node-diagnostics.tsx`、`desktop-node-onboarding-banner.tsx`、`models-page.tsx`、`model-services-panel.tsx`、`node-runtime-settings-section.tsx` 中的硬编码「电脑 / 我的电脑 / 连接电脑」统一收口为「节点 / 本机节点 / 连接节点」。
  - `DesktopLocalComputerCard` 移除打开冲突远端 `NodeDetails` 抽屉的入口，将内嵌双保存代理块替换为只读当前路线摘要 + 次级样式「配置网络代理」弹窗按钮；`DesktopNodeDiagnostics` 移除无用 `onDetails` prop 与死分支，由卡片内置「重新检查」和高级运行设置承接。
  - `ModelProxyDialog` 将不存在路径文案修正为「设置 → 通用与桌面 → 网络代理」。
- **理由**：消除相邻设置页“左边叫节点、右边叫电脑”的割裂感，确保诊断分支无死代码。

## 接口与数据流

- **扩展接口（向后兼容）**：`GET /im/v1/usage/consent` 与 `PATCH /im/v1/usage/consent`（在 `Accept: application/json; usage=2` 时）：
  - 响应新增可选字段 `summary_available?: boolean`，值为 `Boolean(this.options.acceptToken?.trim()) && this.accepting`，与 `teamOwner` 及外发 `receiver` 配置独立；
  - 未携带 `usageExtendedAccept` 的旧严格客户端收到的字段集合保持不变。
- **前端与桌面原生路由契约**：
  - `/settings` 索引保持 `<Navigate to="/settings/agents" replace />`；
  - 新增 `/settings/general` → `GeneralSettingsPage`（Web `in-app-im-link.ts` 同步登记 `settings_general`）；
  - 桌面托盘 `tray.rs` `check_update` 4 个分支均跳转 `/settings/general`，`open_nodes` 保持 `/settings/nodes`；
  - `DesktopRailUpdatePill` 与 `DesktopNarrowUpdateBanner` 仅在 `/settings/general` 抑制；
  - `/settings/policies` 与 `/settings/usage` 增加 `<SoloHiddenTeamRoute>`，同时保留全部既有路径兼容。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 左上角团队药丸在真实 `88px` rail 宽度下（放宽至 `78px`、紧凑 `10px` 箭头）展示中英文团队名是否清晰不被挤碎，且瘦身后的左下角头像弹窗（无更新大卡、无孤立红点、带设置空间激活环）是否紧凑自明；
  2. 统一设置中心在宽屏（`1280×800` 左侧两栏）、中等视口（`960×720` 顶部水平分组标签条）与窄屏移动态（`390×844` 完整 `/me` 上下文：顶部身份卡 + `EN | 中` 一键切换 + 分组 + 切换团队/退出）下的空间节奏是否自然无挤压；
  3. 全角色与运行态显隐矩阵：**团队管理员 / 普通成员 / Solo 个人 / Solo 小团队 / 纯聊天未绑节点 / 普通浏览器 Web** 以及 **集中统计接收端开/关** 切换是否精准无死角、无双份团队表单、无工程日志文案泄露；
  4. 「通用与桌面」内 5 张卡片的视觉层级（「配置网络代理」采用次级按钮权重，不喧宾夺主）、「节点」页统一命名与单保存代理摘要、以及「存储容量」清爽形态是否符合 Crewden 视觉语言。
- **原型入口**：[prototype.html](prototype.html)
- **用户目标与体验方案**：延续 Crewden 浅暖灰画布、白色圆角卡片与 `--im-accent` 紫色强调；全部产品区文案严格使用面向最终用户的自然产品语言（不混入“已移除旧版…”或环境变量名等工程说明），变动提示仅通过外层演示条与可开关的橙色标注呈现。
- **用户需要判断的问题**：瘦身头像弹窗与放宽后的团队药丸是否顺手可读；`768–1023px` 顶部水平分组条是否比硬塞左侧栏更舒展；「通用与桌面」内次级按钮层级与卡片顺序是否舒适；Solo 小团队去重后的「多设备与远程」与「团队与成员」分工是否清晰。
- **呈现方式与覆盖范围**：现有主壳（真实 `88px` 左侧一级栏）+ 可交互设置中心连续旅程；顶部演示栏支持实时切换 6 种角色/模式（团队管理员 / 普通成员 / Solo 个人 / Solo 小团队 / 纯聊天未绑节点 / 普通浏览器）、集中统计接收端开关、3 档视口（桌面 `1280` / 中等 `960` / 移动 `390`）以及“标出本次新增”标注开关。
- **交互边界**：头像弹窗、切换团队弹窗、设置中心各 Tab（含中等视口顶部水平条）、网络代理弹窗、语言/缩放切换、检查更新、角色/模式/接收端切换均可真实交互；表单保存、节点启停与容量数据为本地模拟状态，主导航聊天/同事/任务/智能体仅作真实外壳背景。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| 左下角头像弹窗 (`UserMenu`) | 用户截图 `media_1798252667527_07b4a545.jpg` 与 `user-menu.tsx`：堆叠巨型更新卡、10 项菜单与头像孤立红点 | 保留左下角位置与身份头；拿掉更新盒、平铺项与孤立红点，进入设置中心时给头像加轻激活环 | 极简 3–4 项（身份 + 设置 + 团队管理 + 切换团队 + 退出） |
| 左上角团队药丸 (`DesktopRailWorkspacePill`) | 截图左上角 `• Test Us...` 宽 `72px` 无下拉指示 | 保留位置与绿点；适度放宽至 `78px` 并收紧内边距配 `10px` 下拉箭头，确保团队名可读且可点自明 | 清晰可读的 `● 团队名 ⌄`，打开同一切换弹窗 |
| 设置页容器 (`SettingsPageShell`) | `settings-page-shell.tsx` 仅 `<Outlet />`，各设置页孤立 | 保留所有 URL 兼容与 `.settings-card`；新增三段自适应导航（宽屏左侧两栏 / 中屏顶部横排 / 移动 `/me`） | 「个人与本机」+ 管理员专属「团队管理」 |
| 账号页 (`AccountPage`) | `account-page.tsx` 混杂资料、安全、缩放、浏览器、缓存与大摘要卡 | 剥离桌面偏好至「通用与桌面」；在资料卡内以紧凑元信息行保留团队名与角色，零节点保留 `/onboarding` 恢复条 | 回归纯粹「账号与安全」且不丢身份与引导恢复 |
| 节点页与相邻页 (`NodesPage` / `ModelsPage`) | 截图背景「我的电脑」顶着更新卡，本机卡内嵌双保存代理且模型页也写「电脑」 | 全站统一「节点 / 本机节点」；去顶部更新卡与冲突抽屉；代理改只读摘要 + 次级弹窗按钮 | 命名一致、单管理视图、单保存无冲突 |
| 策略页 (`PoliciesPage` & iOS) | 双端顶着 6 个不生效假策略字段；iOS 普通成员点团队进空页 | 保留真实附件容量；双端删除假表单并对非管理员隐藏入口（iOS 非管理员改静态展示行） | 收敛为管理员专属「存储容量」 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 瘦身头像弹窗 + 放宽团队药丸 + 设置激活环 | must-match | `UserMenu` / `DesktopRailWorkspacePill` | `1280×800` Desktop 管理员 / 普通成员 / Solo 个人 / Solo 小团队 / 纯聊天 / Web | M1 `[reviewer]` S1 |
| 统一设置中心三段自适应导航与显隐矩阵 | must-match | `SettingsPageShell` / `/settings/*` | `1280×800`、`960×720`（顶部水平分组条）；全部 6 态 + 接收端开/关；验证 `/settings/agents` 无侧栏 | M1 `[reviewer]` S2, S6 |
| 「通用与桌面」页（含次级代理按钮、更新卡、托盘/胶囊对齐） | must-match | `/settings/general` | `1280×800` Desktop（含纯聊天未绑节点）& Web | M1 `[reviewer]` S3 |
| 「节点」页统一命名、去更新卡、本机节点单保存代理摘要 | must-match | `/settings/nodes` | `1280×800` Desktop 本机节点展开高级设置态 | M1 `[reviewer]` S4 |
| 「存储容量」页去 6 个假表单 + 非管理员保护 + Solo 小团队去重 | must-match | `/settings/policies`、`/settings/remote-access` & iOS | `1280×800` 管理员 / 非管理员直访 / Solo 小团队 | M1 `[reviewer]` S5 |
| 移动端 Web `MePage` 完整上下文与原生 iOS `MeView` 对齐 | may-adapt | `/me` (`390×844`) & iOS `MeView` | 保留顶部身份卡、`EN | 中` 一键切换、分组、切换团队/退出与 `/settings/usage` 返回 | M1 `[reviewer]` S5, S7 |

### 原型走查

- **实际渲染与走查范围**：已使用无头 Chromium 实渲染并肉眼核对 `prototype.html` 全部核心状态与视口（截图落盘于会话临时目录 `scratch/proto-shots/1170-r2-*.png`）：
  1. `1280×800` 桌面管理员打开瘦身头像菜单（`1170-r2-desktop-admin-menu.png` 与标注开启 `1170-r2-desktop-admin-anno.png`）；
  2. `960×720` 中等视口团队与成员页（`1170-r2-medium-960-company.png`）；
  3. `1280×800` 桌面节点页（`1170-r2-desktop-nodes.png`）；
  4. `1280×800` Solo 小团队多设备与远程页（`1170-r2-solo-team-remote.png`）；
  5. `1280×800` 纯聊天未绑节点账号页（`1170-r2-chat-only-account.png`）与普通成员账号页（`1170-r2-desktop-member-account.png`）；
  6. `390×844` 移动完整 `/me` 态（`1170-r2-mobile-me.png`）。
- **体验判断与修正结论**：
  - 左上角 `78px` 团队药丸在真实 `88px` rail 宽度下清晰显示 `● 星火团队 ⌄` 不再挤碎；左下角头像具备设置空间激活环且无孤立红点，瘦身菜单紧凑清晰；
  - `960×720` 中等视口自动折叠为顶部水平分组导航条，「团队与成员」4 列表格舒展零横向溢出；左侧更新胶囊在 `/settings/general` 自动隐藏、在 `/settings/company` 与 `/settings/remote-access` 正常露出；
  - 「通用与桌面」内「配置网络代理」已降为常规次级按钮，不再抢占主按钮权重；产品区已彻底清除所有工程/变更日志文案；
  - Solo 小团队下「多设备与远程」第 3 步已去重为状态摘要 + 「前往团队与成员 →」；纯聊天零节点与普通成员账号页完整保留 `@username · 团队名 · 角色` 元信息行与 `/onboarding` 继续设置条；移动 `390×844` `/me` 完整保留身份卡、一键 `EN | 中`、双分组与切换团队/退出登录。
- **未验证项**：无（真实前端交互、Rust 托盘与原生 iOS 界面留在 M1 实施与 Stage 4 验收）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 实施统一设置中心（含 `>=1024px` / `768–1023px` / `<768px` 三段自适应）、头像菜单瘦身与激活环、`/settings/general`、「节点」全站命名统一、「存储容量」退役假表单、邀请死链修复、Solo 小团队去重、`summary_available` 门控、站内链接更新与移动端 `MePage` 对齐；Vitest + 真实浏览器走查与录屏验证。 |
| `Desktop (macOS)` | `native-sync` | 主窗口共享 `src/IM/frontend` 全部改造，并同步修改原生宿主 `apps/desktop/src/tray.rs` 将系统托盘「检查更新」4 个跳转分支由 `/settings/nodes` 更新为 `/settings/general`（保留 `open_nodes` → `/settings/nodes`）；配合 `DesktopRailUpdatePill` / `DesktopNarrowUpdateBanner` 路由对齐与 `cargo test` 验证。 |
| `Desktop (Windows)` | `native-sync` | 与 `Desktop (macOS)` 共享同一份 `apps/desktop/src/tray.rs` 托盘更新路由修正与前端主窗口 WebView2 改造，执行同等 `cargo test` 与共享前端验证。 |
| `iOS` | `native-sync` | 同步修改 `SettingsPoliciesView.swift`（移除 6 个假策略字段与保存栏，非管理员深链展示无权限说明并跳过请求）、`MeView.swift`（非管理员改为不可点击静态团队身份行，彻底避免空白二级页）、`UsageTelemetry.swift` + `UsageConsentSection.swift`（解码并按 `summary_available` 门控 Web 统计链接）、`InAppIMLink.swift`（`.settingsPolicies` 标签改「存储容量」）；补齐 `UsageTelemetryTests.swift` / `InAppIMLinkTests.swift` 并执行 Swift 编译与单元测试。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本单仅涉及 IM 服务端 `UsageConsent.summary_available` 字段、Desktop 托盘路由及 Web/Desktop/iOS 前端设置信息架构与展示文案，不改动 `apps/node` 运行时逻辑或节点 RPC 协议。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码正确性 + 契约 + 随包文档） | `summary_available` 解耦与向后兼容契约、托盘 `tray.rs` 与胶囊跨入口对齐、路由守卫（不误包 `/settings/agents*`、`SoloHiddenTeamRoute`）、双端假表单清理与 iOS 非管理员空页修复、800 行门禁、CI `usage`/`account`/`settings` 旅程闭环、随包 `nanoassistant-docs` 同步与 delta-spec 一致性 | `change-code-review` + `agent-context-review`（实施后 Stage 4） | 完整 diff、IM server `usage` 单测、Rust `cargo test`、前端 Vitest + build、iOS Swift 编译/测试、`docs-check`、`check_platform_parity.py`、`check_source_size.py` |
| 编组 2（前端体验 + 产品设计 + 真实旅程） | 放宽团队药丸可读性、瘦身头像菜单与激活环、三段响应式设置中心（`1280×800`、`960×720`、`390×844`）、全角色/接收端显隐矩阵、Solo 小团队去重、「通用与桌面」视觉层级与「节点」全站命名一致性是否自明且无回归 | `frontend-experience-review` + `product-journey-review`（设计期 Gate 2 先审原型与方案；实施后 Stage 4 审真实隔离 Web/Desktop 前端现场） | Gate 2 核查全套 `prototype.html` 实渲染截图与设计合理性；Stage 4 在隔离 IM + 前端真实浏览器遍历管理员/普通成员/Solo/多视口旅程并留存截图与录屏证据 |

**关键旅程录屏**: 需要录制（遵循 `docs/development/journey-recording.md`“新入口、面板、设置”必录规则）。
- **必录旅程与场景**：
  1. 桌面 `1280×800`：打开左下角瘦身头像菜单 → 点击「设置」进入统一设置中心（核对头像激活环）→ 连续切换「账号与安全」「通用与桌面（打开/关闭网络代理弹窗）」「节点（核对无顶部更新卡与只读代理摘要）」「AI 模型与 API」→ 切到「团队管理」下「团队与成员」「存储容量」（及启用接收端时「产品使用统计」）→ 切至一级「智能体」验证不出现设置侧栏；
  2. 中等视口 `960×720` 与移动视口 `390×844`：展示 `960×720` 顶部水平分组标签条下宽表格零挤压，以及 `390×844` `/me` 完整上下文与进入「存储容量 / 产品使用统计」并返回；
- **是否前后对照**：无需录改前对照（已有用户真实改前截图 `media_1798252667527_07b4a545.jpg` 作静态对照），聚焦录制改后完整连续旅程。

## 契约层增量 (delta-spec)

- `im/auth-tenancy`: [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md) — 保留所有仍适用既有 Scenario，移除系统策略 6 字段假表单契约，收敛为管理员专属「存储容量」视图，明确账号页保留紧凑团队角色元信息与零节点恢复入口，以及邀请关闭时的有效恢复引导。
- `im/desktop-client`: [specs/im/desktop-client.md](specs/im/desktop-client.md) — 保留所有仍适用既有 Scenario，明确桌面端头像菜单瘦身、托盘「检查更新」与更新胶囊统一指向「设置 → 通用与桌面」、全局网络代理收口与指引修正、本机节点取消冲突抽屉与双保存代理、放宽团队药丸下拉切换指示及 Solo 小团队表单去重。
- `im/agents-nodes`: [specs/im/agents-nodes.md](specs/im/agents-nodes.md) — 保留所有仍适用既有 Scenario，统一节点管理页及相邻模型/诊断页命名为「节点 / 本机节点」，更新代理指引路径指向「设置 → 通用与桌面 → 网络代理」。
- `im/usage-telemetry`: [specs/im/usage-telemetry.md](specs/im/usage-telemetry.md) — 保留所有仍适用既有 Scenario，明确「产品使用统计」看板入口仅在当前 IM 服务端配置统计接收端且就绪（`summary_available=true`，覆盖所有者与普通管理员、含纯接收端服务）时在 Web 与 iOS 向管理员展示。
- `im/web-chat-ux`: [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md) — 保留所有仍适用既有 Scenario，同步「界面与显示」卡片从账号设置迁入统一设置中心「通用与桌面 / 通用与显示」。
- `im/ios-client`: [specs/im/ios-client.md](specs/im/ios-client.md) — 保留所有仍适用既有 Scenario，原生 iOS「我的团队」移除 6 个不生效策略字段、非管理员改静态展示行且深链展示无权限提示、隐私卡片按 `summary_available` 门控 Web 统计看板链接，站内链接友好标签同步为「存储容量」。

## 风险与回退

- **现有前端与 iOS 测试依赖旧路径/旧文案**（如 `user-menu`、节点页断言「我的电脑」或 `DesktopClientUpdateCard`、`desktop-update-entry-points.test.tsx`、`InAppIMLinkTests.swift`）：实施期同步更新测试断言并保留稳定 `data-testid` 语义。
- **与并行分支 `feat-1168` 的潜在合并冲突**：`nodes-page.tsx`、`desktop-local-computer-card.tsx`、`models-page.tsx`、`zh.json`/`en.json` 为共同触及文件，本单严格将改动控制在最小、局部块内，不重构安全审核模型区域。
- **CI 旅程门禁**：本单触及 `usage`、`account`、`settings` 三条 CI 旅程，已将对应的 Web、IM Server 与 iOS 改动及单测纳入 M1，确保 `check_platform_parity.py` 一次性通过。
- **回退**：所有改动为 UI/IA 重组、托盘跳转路由修正与向后兼容的可选字段 `summary_available`，无数据库 schema 变更，可直接整单回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM Server + Web 前端（预览/验证） | 结束对应终端进程（或 `./scripts/e2e-down.sh` 若用隔离栈） | `pnpm --filter @nano/im-server build && pnpm --filter @nano/im-frontend test` / 启动隔离 IM + Vite dev server | `curl -fsS http://127.0.0.1:<port>/health` |

**Review 驱动方式**:
1. 后端与契约：`pnpm --filter @nano/im-server test -- tests/usage*.test.ts` 与 `pnpm run check:client-contracts`；
2. 桌面原生托盘单测：`cargo test --manifest-path apps/desktop/Cargo.toml`（核对 `tray.rs` 更新目标路由为 `/settings/general`）；
3. 前端单测与构建：`pnpm --filter @nano/im-frontend test` 与 `pnpm --filter @nano/im-frontend build`；
4. 真实 Web/Desktop 界面走查与录屏：在隔离 IM 服务（覆盖 `IM_USAGE_ACCEPT_TOKEN` 未配置与已配置、纯接收端、管理员与普通成员、Solo 个人与小团队）用真实浏览器遍历 `1280×800`、`960×720`、`390×844` 全设置中心路径及 `/settings/agents`；
5. iOS 编译/单测：核对 `SettingsPoliciesView.swift`、`MeView.swift`、`UsageTelemetry.swift`、`UsageConsentSection.swift`、`InAppIMLink.swift` 及 Swift 测试。

**验收前置**: 无外部账号或收费凭据依赖；仅需本机 Node/pnpm、Rust cargo 与 macOS Swift 工具链。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 统一设置中心 IA、节点命名统一、双端假策略退役与跨入口对齐 | — | A | `packages/product-contracts/src/im-usage-http.ts`、`apps/im-server/src/usage.ts`、`apps/desktop/src/tray.rs`、`src/IM/frontend/src/app/`、`src/IM/frontend/src/desktop/`、`src/IM/frontend/src/features/{settings,usage,me,navigation}/`、`src/IM/frontend/src/i18n/`、`src/IM/ios/NanoIM/{Features/Me/{MeView,SettingsPoliciesView,UsageConsentSection}.swift,Client/UsageTelemetry.swift,App/InAppIMLink.swift}`、`src/IM/ios/NanoIMTests/{UsageTelemetryTests,InAppIMLinkTests}.swift`、`packages/personal-assistant/assets/skills/nanoassistant-docs/` | `[reviewer]` S1 桌面/Web/Solo 头像菜单瘦身（无更新大卡与孤立红点、设置态头像激活环）且左上角 `78px` 团队药丸中英文清晰可读可切换；S2 统一设置中心「个人与本机 / 团队管理」在 `1280×800`（左栏）与 `960×720`（顶部水平分组条）切换流畅且 `/settings/agents` 不受侵入；S3 「通用与桌面」含语言/缩放/次级网络代理按钮/客户端更新/浏览器/离线缓存（纯聊天可配代理），托盘「检查更新」与胶囊/窄窗条均对齐 `/settings/general` 无双更新卡重叠，错指引消失；S4 「节点」与相邻模型/诊断页全站命名统一、去客户端更新卡、本机节点无冲突抽屉与双保存且清除死诊断分支；S5 Web 与 iOS 退役 6 个假策略字段并收敛为管理员专属「存储容量」（iOS 非管理员静默展示团队身份行不进空页，双端深链与 Solo 路由守卫闭合）、修复邀请死链与 Solo 小团队双表单去重；S6 产品使用统计在后端（解耦 `extended`/`teamOwner`/外发 `receiver`）、Web 与 iOS 严格按服务端集中接收端启用状态门控；S7 移动端 `MePage` 完整保留身份卡/一键 `EN|中`/分组/退出及 `/settings/usage` 返回。<br>`[worker]` `usage` 后端与契约测试（覆盖非 owner 管理员与纯接收端）、桌面 `tray.rs` Rust 测试、前端受影响单测与新增设置中心单测全绿（含清理 `DesktopCompactUpdateBox` 并迁移测试）；`pnpm --filter @nano/im-frontend build`、`pnpm run check:client-contracts`、`scripts/docs-check`、`scripts/check_source_size.py`、`scripts/check_platform_parity.py`（`usage`/`account`/`settings` 全绿）通过；iOS 对应 Swift 编译/单测通过；真实浏览器多视口走查截图与关键旅程录屏落盘。 |
