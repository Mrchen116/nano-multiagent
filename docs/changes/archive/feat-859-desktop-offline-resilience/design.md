# feat-859: Desktop 与 Web 离线保壳、会话列表缓存及实时连接降噪 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约层 (`packages/product-contracts`)**：
  - `packages/product-contracts/src/desktop-local-wire.ts`：`desktopBootPayload` 定义 Desktop 宿主注入 `window.__CREWDEN_DESKTOP__` 的启动上下文契约；由 `scripts/render-desktop-local.ts` 与 `scripts/generate-desktop-http.ts` 生成 Rust 校验器 `apps/desktop/src/generated_desktop_local.rs`。
- **Desktop 宿主层 (`apps/desktop`)**：
  - `apps/desktop/src/config.rs`：`StoredSessionEntry`（`sessions.json`）持久化各 `im_origin` 的 `user_id / owner_id / username / refresh_token / updated_at`。
  - `apps/desktop/src/host_server.rs`：`persist_auth_session_from_im`（L1843）、`clear_auth_session_for_origin`（L1890）与 `inject_desktop_boot_script`（L2346）管理会话持久化与 HTML 启动注入。
- **Web / Desktop 共享前端 (`src/IM/frontend/src`)**：
  - 鉴权状态与门禁：`features/auth/auth-store.ts`、`features/auth/auth-session.ts`、`features/auth/auth-fetch.ts`、`features/auth/require-auth.tsx`、`features/auth/membership-page.tsx`、`features/auth/login-page.tsx`、`features/auth/use-auth-config.ts`、`features/auth/user-timezone.ts`、`features/home/public-home-page.tsx`、新增 `features/auth/cached-profile.ts` 与 `features/auth/auth-recovery-screen.tsx`。
  - 应用壳层与桌面上下文：`app/App.tsx`、`app/providers.tsx`、`app/shell/app-shell.tsx`、`app/shell/user-menu.tsx`、`desktop/desktop-context.ts`、`desktop/desktop-server-bar.tsx`、`desktop/desktop-server-switch-modal.tsx`。
  - 实时连接与顶部状态条：`realtime/user-stream/user-stream-runtime.ts`、`realtime/user-stream/index.ts`、`realtime/user-stream/connection-notice.tsx`、`styles/global.css`、`i18n/zh.json`、`i18n/en.json`。
  - 本地存储、头像与聊天列表：`features/chat/chat-local-db.ts`（现有按 `desktopScopedKey('im-message-attempts')` 分库的 IndexedDB v2）、新增 `features/chat/chat-list-cache.ts`、`features/chat/chat-workspace-page.tsx`、`features/chat/use-membership-cache.ts`、`features/chat/components/avatar-blob-store.ts`。

### 既有约束

- **零持久会话令牌红线**（`docs/specs/im/auth-tenancy.md`）：页面可读持久存储（`localStorage` / `sessionStorage` / `IndexedDB`）严禁保存 `access_token` 或 `refresh_token`，历史键 `im_auth_v1` 持续清理。
- **服务与账号双隔离**（`docs/specs/im/desktop-client.md`、`docs/specs/im/ios-client.md`）：Desktop 共用固定回环端口，所有前端持久键与 IndexedDB 名称必须通过 `desktopScopedKey()` 按 `imOrigin` 分区；库内记录以 `userId` 作为主键前缀区分同机多账号；切换服务地址时保留原服务数据而不误删。
- **受保护媒体不落盘**：本地持久层仅保存非敏感资料与列表元数据（含 `avatar_version`），不缓存受保护图片/附件/真人自定义头像二进制字节；离线时真人头像稳定回退首字母圆章，联网恢复后自动重新拉取。
- **热更新前向兼容**：Desktop 支持旧版原生宿主运行新版热更新前端包，新增的 `desktopBootPayload` 字段必须为可选（`.optional()`），`sessions.json` 字段使用 `#[serde(default)]`。
- **契约生成与依赖边界**：修改 `desktop-local-wire.ts` 后须重编 `@nano/product-contracts`、重新生成 `apps/desktop/src/generated_desktop_local.rs` 并通过全部跨边界契约测试；不触及 `apps/im-server`、`apps/node` 或 DSH 运行时。
- **Agent Context 与内置 Skill 影响**：无。本 unit 不改变模型可见上下文、工具、协议字段或随包内置 Skill。

### 可复用能力

- **`chat-local-db.ts`（复用并升版 v2 → v3）**：已实现按 `desktopScopedKey('im-message-attempts')` 隔离的 IndexedDB 打开与升级逻辑；新增 `chat_snapshots` store 即可复用既有库与隔离边界，无需新建第二个数据库。
- **`PendingConversationPane`（复用）**：`chat-workspace-page.tsx:2004` 已存在未拉取详情时的会话壳子，直接从侧栏列表取标题/头像并渲染 `historyStatus`；只需补充离线态诚实文案与重试按钮即可，不新增重复页面组件。
- **`AuthPageFrame` + `DesktopServerBar`（复用）**：`features/auth/auth-page-frame.tsx`（`intent="login"` 含 Desktop 紧凑/缩放视口自适应样式）与 `desktop/desktop-server-bar.tsx` 已提供完整 Crewden 视觉框架和 Desktop 切服栏；复用于共享组件 `<AuthRecoveryScreen>`，彻底替换 `RequireAuth`、`MembershipPage` 及 `LoginPage` 恢复失败态。
- **`AppProviders` 账号订阅与 `useAuthStore.clear()`（复用并区分场景）**：`app/providers.tsx:63-81` 已在账号切换/停用时统一清理内存态与草稿；本设计显式区分「退登/撤权/停用（清持久化缓存）」与「Desktop 切服 / 成员状态升级（保留持久化缓存）」。
- **`useMembershipCache`（复用并扩展）**：`features/chat/use-membership-cache.ts` 已监听 `conversation.deleted`、`conversation.membership_changed` 与重连后全量 `refresh()`；在此同步更新/剔除 IndexedDB 列表快照即可保证撤销收敛。

### 相关历史

- **`bugfix-853-frontend-stale-while-error`**：修复了 `<App />` 内部 18 处业务页在 TanStack Query 后台刷新失败时卸载子组件的问题，但未覆盖最外层 `RequireAuth` / `MembershipPage` 与冷启动离线场景，且 `personalAgent` 5s 轮询在单次瞬时失败时仍会弹出侧栏「个人助手暂不可用 · 重试」；此外本机当前 Desktop `2.5.0`（`3e8a4236f`）尚未包含该提交。
- **`bugfix-818-auth-session-lock-recovery`**：为 `/im/v1/auth/refresh` 和 `/im/v1/me` 增加 10s 超时与非安全上下文降级，将挂起收敛到 `hydrationError` / `failed`，但沿用了 `require-auth.tsx:37,40` 历史遗留的无样式裸 `<div>`。
- **`refactor-840-cross-boundary-contracts`**：引入 `desktop-local-wire.ts` → `generated_desktop_local.rs` 的双向契约校验；修改 `window.__CREWDEN_DESKTOP__` 结构必须走合同定义与生成器同步。

## 架构总览

本设计在 **不改变后端协议与令牌存储安全边界** 的前提下，将 Desktop 与 Web 的启动恢复、列表缓存与实时连接统一为一套「本地优先展示 + 后台静默校正 + 明确失效即清理」状态机：

```mermaid
flowchart LR
  subgraph Host["Desktop 宿主 (apps/desktop)"]
    S["sessions.json\n(+ cached_user)"] --> B["__CREWDEN_DESKTOP__\n(hasStoredSession, cachedUser)"]
  end

  subgraph WebStorage["浏览器/WebView 本地存储 (零令牌)"]
    LS["localStorage\ndesktopScopedKey(im_cached_profile_v1)"]
    IDB["IndexedDB v3\ndesktopScopedKey(im-message-attempts)\nstore: chat_snapshots"]
  end

  subgraph AuthLayer["前端鉴权与恢复 (auth-store / auth-session)"]
    B --> Store["useAuthStore\nsessionMode: unknown | offline_cached | online | signed_out"]
    LS --> Store
    Store --> Gate["RequireAuth / MembershipPage / LoginPage"]
    Gate -->|offline_cached 或 online| App["AppShell + ChatWorkspacePage\n(全局远端查询按 accessToken 门控)"]
    Gate -->|signed_out| Login["/login\n(含 DesktopServerBar + online 自动恢复)"]
    Gate -->|unauthenticated + error| Recovery["AuthRecoveryScreen\n(AuthPageFrame intent=login + DesktopServerBar + online 重试)"]
  end

  subgraph RealtimeAndData["实时连接与列表缓存"]
    IDB <-->|"首绘读(await 后复检) / 在线写 / 撤权删"| App
    WS["UserStreamRuntime\n(跨重连 5s 静默宽限 + online/visible 立即重连)"] --> Banner["ConnectionNotice\n(统一顶部轻量状态条)"]
    Store -->|"offline_cached 重试倒计时"| Banner
  end
```

**Before → After 关键变化**：
- **启动门禁**：之前必须等线上 `/im/v1/auth/refresh` 返回 `200` 才挂载 `<App />`，失败即落入裸 `<div>` 白屏（或 `LoginPage` 无切服栏的恢复块）；现在若存在已登录非敏感资料快照，立即进入 `offline_cached`（`hydrated: true`）挂载 `<App />` 并后台单飞刷新，仅在 `401/403` 或停用时清缓存跳登录/准入页；无已登录快照且离线时统一展示带 `AuthPageFrame(intent="login")`、`DesktopServerBar` 与 `online` 自动重试的 `AuthRecoveryScreen`。
- **全局在线门控与头像恢复**：`<App />` 挂载时所有远端请求（`AppShell`、`ChatWorkspacePage`、`ContactAvatarSource`、`UserMenu`、`useUserTimezone`、`avatar-blob-store`）统一按 `Boolean(accessToken)` 门控，避免 `offline_cached` 并发请求风暴及离线头像卡死在 `failedKeys`。
- **会话列表与 PA 轮询降噪**：通过 IndexedDB `chat_snapshots` 按 `imOrigin + userId` 缓存最多 200 条会话摘要与 `PersonalAgentState`，冷启动即时渲染、联网无缝覆盖、撤权/退登立即清除；`personalAgent` 已有数据时忽略单次 5s 瞬时轮询抖动，仅连续失败（`>= 2` 次）才展示侧栏重试条。
- **实时连接横幅**：之前断线 0ms 即弹带「重新登录」的整行提示；现在增加跨重连尝试存活的 5s 静默重连宽限期，监听 `online` 与切回前台立即重连，持续断网时展示统一轻量顶部条 +「立即重试」（普通断网不含「重新登录」）。

## 关键决策

1. **前端统一采用「零令牌资料快照 (`localStorage`) + 会话列表快照 (`IndexedDB v3`)」，Desktop 宿主额外在 `sessions.json` 持久化 `cached_user` 并作为 Desktop 单一真源**
   - **理由**：浏览器端与旧版 Desktop 宿主（热更新前端包）都能直接通过 `localStorage` + `IndexedDB` 实现已登录断网不白屏；新版 Desktop 宿主同时注入 `hasStoredSession` 与 `cachedUser`，既避免 WebView 存储被清空时丢快照，又能以 `hasStoredSession === false` 权威作废遗留的浏览器资料快照与该 origin 的 IndexedDB `chat_snapshots`（防止后台通知守护遇 401 吊销后残留）。全程不写入任何 `access_token` 或 `refresh_token`，严格符合 `auth-tenancy.md` 零令牌红线。
   - **拒绝备选**：① 仅在 Desktop 宿主存缓存——无法满足浏览器端刷新/重开断网不白屏的要求；② 持久化 `access_token`——违反零持久令牌安全约束。
   - **风险**：隐私模式下 `localStorage` 或 `IndexedDB` 可能抛 `SecurityError` / `QuotaExceededError`。全部读写封装在 `try/catch` 内，失败静默降级为纯内存行为且不阻塞主流程。

2. **用显式 `sessionMode`（`unknown | offline_cached | online | signed_out`）全链路门控 `<App />` 全部远端请求，并在 `authFetch` 层面兜底返回合成 `503`**
   - **理由**：`offline_cached` 状态下 `hydrated === true`、`user !== null` 而 `accessToken === null`。必须同时门控挂载 `<App />` 时的**全部 6 处调用方**：`ChatWorkspacePage`、`AppShell`（共享 `["chat", "conversations"]` 查询）、`ContactAvatarSource`、`UserMenu`（`createNodesQuery`）、`useUserTimezone` 与 `avatar-blob-store`（`useUserAvatarUrl`）。同时在 `authFetch` 入口对 `sessionMode === "offline_cached" && !accessToken` 直接返回合成 `503` JSON `Response`（不抛异常、不走 `send(null)`、不进入 `401` 分支），确保后台仅运行单飞 `refreshTokens()` 循环；一旦 `accessToken` 落地，所有查询、`useUserTimezone` 与头像加载自动重新触发。
   - **拒绝备选**：仅门控 `ChatWorkspacePage`——`AppShell` 会立即污染共享 `["chat", "conversations"]` 为 `isError`，`avatar-blob-store` 会把离线头像永久记入 `failedKeys`，`UserMenu`/`useUserTimezone` 也会发出无 token 请求且联网后不自动重拉。
   - **风险**：`avatar-blob-store` 的 `resetFailedAvatarBlobs()` 若仅触发 `notifyListeners()` 而不改变 hook 依赖，联网后仍不会重新拉取失败头像；通过引入 `retryRevision` 订阅并在 `useUserAvatarUrl` 中以 `[userId, avatarVersion, online, retryRevision]` 驱动 `useEffect` 彻底闭合。

3. **IndexedDB `chat_snapshots` 按 `['userId', 'kind']` 单记录原子覆盖（上限 200 条会话），并严格区分「退登/撤权/停用清理」与「切服/成员升级保留」**
   - **理由**：会话列表上限 200 条摘要（按 `last_message_at ?? created_at` 降序截断），单记录原子 `put` 在全量同步后自动消除已解散或失权会话。缓存清理必须区分边界：
     - `useAuthStore.clear(options?: { preservePersistence?: boolean })`：默认清内存并清理当前 origin 的 `im_cached_profile_v1` 与关联账号的 `chat_snapshots`（即使处于未水合 `/login` 标签页 `previousUserId === null`，也能通过读取当前持久快照中的 `userId` 或按当前 origin 清库彻底清理）；
     - Desktop 切服（`desktop-server-bar.tsx`、`desktop-server-switch-modal.tsx`）传入 `{ preservePersistence: true }`，保留原服务 S1 的隔离快照与列表缓存；
     - 账号切换（`previousUserId !== nextUserId`）清理旧账号 `chat_snapshots`；账号停用/待审批（`!accountEnabled(user)`）清理该账号 `cached-profile` 与 `chat_snapshots`；成员状态升级（`previousUserId === nextUserId && accountEnabled(user)`，如 `none → pending → active`）只刷新 `queryClient`，**不清理** `cached-profile` 或 `chat_snapshots`。
   - **拒绝备选**：在 `AppProviders` 现有 `previousMembership !== nextMembership` 分支或无参数 `clear()` 里一刀切清持久化缓存——会导致切服误删原服务缓存、成员升级丢快照以及未水合标签页登出漏清。
   - **风险**：异步 IDB 读取若晚于在线列表返回会倒灌旧数据；异步写盘若晚于退登会残留旧数据。通过「读后复检 `queryClient.getQueryData(key) === undefined && currentUserId === selfUserId`」与「每账号单调 `cacheGeneration` 写前校验」双栅栏闭合。

4. **实时连接 5 秒静默宽限期跨重连尝试存活，并同步消除侧栏 `personalAgent` 5 秒轮询的瞬时抖动误报**
   - **理由**：`UserStreamRuntime` 的 `graceTimer` 与 `disconnectedSince` 不得被 `beginConnection()` 内的 `clearTimers()` 清除（仅在 `onopen`、服务端 `cooldown` 或 `invalidateConnection()` 时重置），确保即使首次重连挂起在 `ensureSession()`/`sync()` 中，5 秒到期仍能准时弹出顶部状态条；同时暴露 `retryNow()` 并监听 `window` `online` 与 `document` `visibilitychange`。普通断网顶部条仅展示重连状态与「立即重试」，不含「重新登录」。同时，`ChatWorkspacePage` 侧栏的 `personalAgent` 5 秒轮询在 `personalAgent.data !== undefined` 时，连续失败 `< 2` 次保持静默、不闪出「个人助手暂不可用 · 重试」，仅首次冷加载无数据失败或连续失败 `>= 2` 次（超过瞬断窗口）时提示，彻底闭环图 1 反馈的两处闪烁。
   - **拒绝备选**：只降噪 WS 顶部横幅而保留 `personalAgent` 单次失败即弹侧栏报错——1–2 秒网络抖动恰逢 5s 轮询时仍会频繁闪烁侧栏报错。

5. **统一 `AuthRecoveryScreen`（基于 `AuthPageFrame(intent="login")`）收口 `RequireAuth`、`MembershipPage`、`LoginPage` 与 `PublicHomePage` 全部未登录/恢复失败入口**
   - **理由**：三处页面共用 `<AuthRecoveryScreen>`，始终提供 Crewden 品牌视觉框架、紧凑 Desktop 视口适配（`intent="login"`）、`<DesktopServerBar />` 切服栏、`role="alert"` 明确离线/服务不可达提示、明显可点击的主重试按钮以及 `window` `online` 自动恢复。同时修正 `LoginPage` 在 `offline_cached` 态的自动重定向逻辑，以及 `useAuthConfig` 监听 `online` 自动重试，确保 Desktop 无已存会话离线冷启动到达 `/login` 时既可切服又可联网自愈。

## 接口与数据流

### 1. Desktop 启动上下文与会话存储（`packages/product-contracts` & `apps/desktop`）

- **`packages/product-contracts/src/desktop-local-wire.ts`**：
  - 导入 `identityUser`（来自 `./im-identity-http.js`，无循环依赖、全部为标准 JSON Schema 基元，兼容 `scripts/render-desktop-local.ts`）。
  - `desktopBootPayload` 新增两个可选字段（保持旧版宿主向后兼容）：
    - `hasStoredSession: z.boolean().optional()`
    - `cachedUser: identityUser.nullable().optional()`
  - 运行 `pnpm --filter @nano/product-contracts build && npx tsx scripts/generate-desktop-http.ts` 同步更新 `apps/desktop/src/generated_desktop_local.rs`。
- **`apps/desktop/src/config.rs`**：
  - `StoredSessionEntry` 新增 `#[serde(default, skip_serializing_if = "Option::is_none")] pub cached_user: Option<Value>`。
- **`apps/desktop/src/host_server.rs`**：
  - `persist_auth_session_from_im`：在校验 `desktop_http::ProgramSession` 成功后，将 `user` 对象写入 `entry.cached_user`（显式确认仅含用户对象，不含任何 `access_token`/`refresh_token` 字段）。
  - `inject_desktop_boot_script`：读取当前 `im_origin` 的 `StoredSessionEntry`，组装含 `hasStoredSession` 与 `cachedUser` 的候选 `payload`；若 `!generated_desktop_local::valid_desktop_boot(&payload)`，将 `payload["cachedUser"] = Value::Null` 回退后再执行 `assert!(generated_desktop_local::valid_desktop_boot(&payload))`（不改代码生成器即可对损坏/旧版磁盘数据安全降级）。
  - `clear_auth_session_for_origin`：删除对应 `im_origin` 记录时一并移除 `cached_user`。

### 2. 前端鉴权、全局门控与离线恢复状态机

- **非敏感资料快照模块（`features/auth/cached-profile.ts`）**：
  - 键：`desktopScopedKey('im_cached_profile_v1')`（独立于已退役的 `AUTH_STORAGE_KEY = 'im_auth_v1'`）。
  - 写入前经 `identityUser.safeParse()` 投影，仅序列化合法的 `AuthUser` 字段，严禁出现任何令牌键；不写入 `!accountEnabled(user)` 的停用/待审批账号。
  - `readBootCachedProfile()`：
    - Desktop 且 `boot.hasStoredSession === false` → 清理当前 origin 的 `im_cached_profile_v1` **并调用 `forgetAllOriginChatListCaches()`** 清除同 origin 的 IndexedDB `chat_snapshots`，返回 `null`。
    - Desktop 且 `boot.hasStoredSession === true && boot.cachedUser` → 若 `accountEnabled(boot.cachedUser)` 则同步写入 `im_cached_profile_v1` 并返回，否则清理并返回 `null`。
    - 否则（Web 或旧版 Desktop 宿主 `hasStoredSession === undefined`）→ 从 `localStorage` 读取、用 `identityUser.safeParse()` 校验并确认 `accountEnabled(user)` 后返回。
- **`useAuthStore` 字段与生命周期（`features/auth/auth-store.ts` & `auth-session.ts`）**：
  - 新增：`sessionMode: "unknown" | "offline_cached" | "online" | "signed_out"`、`offlineRecovering: boolean`、`offlineRetryAt: number | null`。
  - `offline_cached` 态同时设 `hydrated: true`（防止 `RequireAuth`/`PublicHomePage`/`LoginPage` 重复触发 `hydrate()`）。
  - **后台恢复循环生命周期**：在 `auth-session.ts` 维护单一模块级离线恢复控制器（指数退避 `2s → 4s → 8s → 16s → 30s` + `window` `online` 与 `document` `visibilitychange` 监听，暴露 `retryOfflineSessionNow()` 与测试清理函数 `stopOfflineRecovery()`）；凡 `setSession()`、`clear()`、`logout()` 或 `revision` 变更时**立即取消定时器并解绑全局监听**。
  - **`startRefresh()` 拒绝处理**：对 `AuthApiError` 的 `status === 401 || status === 403` 均视为明确凭据拒绝，执行 `clear()` 并返回 `{ status: "signed_out" }`；若刷新返回 `200` 但 `!accountEnabled(session.user)`，调用 `setSession(session, true)` 同时清理 `cached-profile` 与 `forgetChatListCache(session.user.id)`。
  - **`clear(options?: { preservePersistence?: boolean })`**：
    - `preservePersistence !== true`（默认）：同时清理 `im_cached_profile_v1` 与 `chat_snapshots`（若内存中 `user` 为空，优先取 `im_cached_profile_v1` 中的 `id` 或清当前 origin 全部 `chat_snapshots`，确保未水合标签页登出不漏清）。
    - `preservePersistence === true`：供 `desktop-server-bar.tsx` 与 `desktop-server-switch-modal.tsx` 切服前调用，仅清内存并保留原服务隔离持久化数据。
  - **`authFetch` 离线契约（`features/auth/auth-fetch.ts`）**：
    - 当 `initialSession.sessionMode === "offline_cached" && !initialToken` 时，直接返回合成 `new Response(JSON.stringify({ detail: "Offline session awaiting reconnection" }), { status: 503, headers: { "Content-Type": "application/json" } })`，不调用 `send(null)`，不进入 `401` 刷新分支，不抛出异常。
    - `forceRefreshSession()` 放宽前置判断为 `if (!current.user || (!current.accessToken && current.sessionMode !== "offline_cached")) return { status: "signed_out" }`。

```mermaid
sequenceDiagram
  participant Page as RequireAuth / LoginPage / PublicHomePage
  participant Store as useAuthStore
  participant Cache as cached-profile & IDB
  participant Auth as POST /im/v1/auth/refresh

  Page->>Store: hydrate()
  Store->>Cache: readBootCachedProfile()
  alt 存在合法本地资料快照
    Store-->>Page: hydrated=true, sessionMode="offline_cached", user=cachedUser (挂载 AppShell + 读 IDB)
    Store->>Auth: 后台单飞 refreshTokens()
    alt 200 OK 且 accountEnabled
      Auth-->>Store: { access_token, user }
      Store->>Cache: 更新 cached-profile (停止离线恢复定时器)
      Store-->>Page: sessionMode="online" (全部门控 Query / 头像 / 时区 / WS 自动激活)
    else 200 OK 但停用/待审批
      Auth-->>Store: { access_token, user }
      Store->>Cache: clearCachedProfile() + forgetChatListCache(user.id)
      Store-->>Page: sessionMode="online" (RequireAuth 跳转 /membership)
    else 401 / 403
      Auth-->>Store: 凭据无效
      Store->>Cache: clear() -> clearCachedProfile() + forgetChatListCache(userId)
      Store-->>Page: sessionMode="signed_out" (跳转 /login)
    else 网络错误 / 503 / 超时
      Store-->>Page: offlineRecovering=true, offlineRetryAt=now+backoff (顶部轻提示 + online/visible 立即重试)
    end
  else 无本地资料快照
    Store->>Auth: refreshTokens()
    alt 200 OK
      Store-->>Page: hydrated=true, sessionMode="online"
    else 401 / 403
      Store-->>Page: hydrated=true, sessionMode="signed_out" (跳转 /login)
    else 网络错误 / 503 / 超时
      Store-->>Page: hydrated=false, hydrationError=true (渲染 AuthRecoveryScreen: AuthPageFrame intent=login + DesktopServerBar + online 重试)
    end
  end
```

- **壳层与全局在线门控清单（均按 `Boolean(user && accessToken)` 门控）**：
  1. `app/shell/app-shell.tsx`：`const authedOnline = useAuthStore((s) => Boolean(s.user && s.accessToken));` 控制 `["chat", "conversations"]` 查询的 `enabled`（仍可读取已灌入 QueryClient 的缓存列表以正确展示未读角标）。
  2. `features/chat/components/avatar-blob-store.ts`：`useUserAvatarUrl` 订阅 `online = useAuthStore((s) => Boolean(s.accessToken))` 与 `retryRevision`（`resetFailedAvatarBlobs()` 递增 `retryRevision` 并通知订阅者）；`!online` 时跳过拉取稳定回退首字母圆章，`online` 变真或 `retryRevision` 变化时自动触发加载。
  3. `app/providers.tsx`：`ContactAvatarSource` 改为 `enabled: Boolean(user && accessToken && accountEnabled(user))`。
  4. `app/shell/user-menu.tsx`：`useQuery({ ...createNodesQuery, enabled: Boolean(user && accessToken) })`。
  5. `features/auth/user-timezone.ts`：`useUserTimezone` 依赖 `[userId, hasAccessToken]`，离线不发 `PATCH`，拿到 `accessToken` 后自动补报。
  6. `features/chat/chat-workspace-page.tsx`：所有远端业务查询统一受 `isOnlineAuth = Boolean(selfUserId && accessToken)` 门控。
- **路由门禁与恢复页收口**：
  - 新建 `features/auth/auth-recovery-screen.tsx`：封装 `<AuthPageFrame intent="login">` + `<DesktopServerBar />` + `<AuthAlert>` + `<button className="im-auth-submit">` 重试按钮 + `window` `online` 自动重试监听。
  - `RequireAuth`：`offline_cached` 或 `verifiedAt !== null` 直接渲染 `{children}`（已验证在线态后续路由切页复核遇网络/5xx 失败不卸载 `{children}`）；`!hydrated && hydrationError` 或未验证会话（`verifiedAt === null`）`/me` 失败时渲染 `<AuthRecoveryScreen>`。
  - `MembershipPage`：`!hydrated && hydrationError` 渲染 `<AuthRecoveryScreen>`。
  - `LoginPage`：`!signOut && !hydrated && hydrationError` 改用 `<AuthRecoveryScreen>`（确保 Desktop 切服栏与 `online` 自动恢复完整可用）；L126 重定向条件更新为 `if (!signOut && !loginSubmitted.current && user && (accessToken || sessionMode === "offline_cached"))`。
  - `useAuthConfig`：在 `error === true` 时监听 `window` `online` 自动调用 `load()`，保证无已存会话 Desktop 离线到达 `/login` 后联网自愈。
  - `PublicHomePage`（`/`）：`desktop && sessionMode === "offline_cached" && user` 直接跳转 `accountEnabled(user) ? '/chat' : '/membership'`；`desktop && !user && hydrationError` 跳转 `/login`。

### 3. 本地会话列表缓存与 PA 轮询降噪（`chat-local-db.ts` v3 + `chat-list-cache.ts`）

- **`chat-local-db.ts`**：`indexedDB.open(desktopScopedKey('im-message-attempts'), 3)`，在 `onupgradeneeded` 中保留 `attempts`、`watermarks` 并新增 `chat_snapshots` store（`keyPath: ['userId', 'kind']`，索引 `user` 指向 `userId`）。
- **`features/chat/chat-list-cache.ts`**：
  - `MAX_CACHED_CONVERSATIONS = 200`（按 `last_message_at ?? created_at` 降序截断）。
  - `loadChatListCache(userId)`: 读取 `{ conversations: Conversation[] | null, personalAgent: PersonalAgentState | null }`。
  - `saveConversationsCache(userId, items, gen)` / `savePersonalAgentCache(userId, data, gen)`: 代际校验通过后异步 `put`。
  - `removeConversationFromCache(userId, conversationId)`: 收到 `conversation.deleted` / `conversation.membership_changed` 时立即从缓存快照剔除该条目。
  - `forgetChatListCache(userId)` / `forgetAllOriginChatListCaches()`: 递增代际并清理对应账号或当前 origin 在 `chat_snapshots` 中的全部记录。
- **`ChatWorkspacePage` 接线**：
  - 挂载时若 `conversationsQuery` / `personalAgent` 无内存数据，则异步读取 `loadChatListCache(selfUserId)`；`await` 返回后**再次核验** `!disposed && useAuthStore.getState().user?.id === selfUserId && queryClient.getQueryData(key) === undefined`，通过后才以 `{ updatedAt: 0 }` 灌入 QueryClient（绝不覆盖已到达的服务端最新数据）。
  - 每次 `conversationsQuery.dataUpdatedAt > 0` 或 `personalAgent.dataUpdatedAt > 0` 时异步回写缓存（带 `cacheGeneration` 校验）。
  - `useMembershipCache` 在 `refresh()` 成功后同步调用 `saveConversationsCache(userId, conversations)`，收到 `conversation.deleted` / `conversation.membership_changed` 立即调用 `removeConversationFromCache(userId, id)`。
  - **PA 5s 轮询闪断降噪**：在 `ChatWorkspacePage` 记录 `personalAgent` 连续失败次数（成功或切回 `offline_cached` 时清零）；当 `personalAgent.data !== undefined` 时，仅在线且连续失败 `>= 2` 次才展示侧栏 `pa-notice` 重试条，避免单次 1–2s 抖动闪现「个人助手暂不可用 · 重试」；首次冷加载无缓存失败（`personalAgent.data === undefined && personalAgent.isError && isOnlineAuth`）保持立即可重试提示。
  - **离线态 UI 边界**：
    - 离线点击未缓存消息历史的会话时，`<PendingConversationPane>` 展示缓存标题/头像并在 `historyStatus` 渲染清晰离线提示（「当前离线，恢复连接后读取消息历史」+「立即重试」）；
    - 首次登录尚无本地会话缓存且离线时，禁用 `showFirstUseWelcome`，侧栏展示「当前离线，恢复连接后加载会话」而非「暂无聊天」。

### 4. 实时连接静默重连与统一顶部状态条（`user-stream-runtime.ts` / `connection-notice.tsx`）

- **`user-stream-runtime.ts`**：
  - `SILENT_RECONNECT_GRACE_MS = 5_000`。
  - `graceTimer` 与 `disconnectedSince` 独立于 `clearTimers()`（后者在每次 `beginConnection()` 开头运行），仅在 `onopen`、服务端显式 `cooldown`（429 / 1013）或 `invalidateConnection()` 时清除与重置。
  - 维护 `pendingRetryAt: number | null`；首次断连记录 `disconnectedSince = Date.now()` 并启动 `graceTimer(SILENT_RECONNECT_GRACE_MS)`，宽限期内保持 `connectionStatus = null`；若宽限期到期仍未连通（即使当前正处于 `beginConnection()` 挂起等待、`retryTimer === null`），发布 `{ kind: "reconnecting", retryAt: pendingRetryAt ?? Date.now() }`。
  - 收到服务端 `cooldown` 立即清除 `graceTimer` 并发布 `{ kind: "cooldown", retryAt }`（不延迟）。
  - 暴露 `retryNow()`：若当前处于等待重连态（非 `cooldown`），清掉 `retryTimer`、重置 `reconnectAttempt = 0` 并立即发起 `beginConnection()`；自动绑定并在无订阅者时解绑 `window` `online` 与 `document` `visibilitychange`（`visible`）监听。
- **`connection-notice.tsx`**：
  - 统一订阅 `useAuthStore`（`sessionMode === "offline_cached" && offlineRecovering`）与 `subscribeUserStream`，最多只渲染一条 `.im-stream-notice`（`role="status"`）。
  - 普通离线/重连态：展示克制的重连/倒计时文案 + 内联 `<button type="button">`「立即重试」（分别调用 `retryOfflineSessionNow()` 或 `retryUserStreamNow()`），**不渲染「重新登录」链接**。
  - 限流冷却态：如实提示限流冷却倒计时，无「重新登录」链接。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响范围与理由 | 验证投影 |
|---|---|---|---|
| `Web` | `shared` | 共享 `src/IM/frontend` 全部能力：WS 5s 静默重连与低打扰顶部条、`online`/切回前台立即重连、PA 轮询闪断降噪、零令牌资料快照与 IndexedDB 会话列表缓存、断网刷新/冷启动保壳不白屏、未登录断网完整恢复页 | M1 `[worker]` 前端单测 + `[reviewer]` 隔离 E2E 真实浏览器旅程 |
| `Desktop (macOS)` | `native-sync` | 主窗口 WebView 共享 `src/IM/frontend`；原生宿主 `apps/desktop` 同步在 `sessions.json` 持久化 `cached_user` 并经 `desktopBootPayload` 注入 `hasStoredSession`/`cachedUser`（向下兼容旧宿主热更新），未登录断网恢复页与 `/login` 恢复态均带 `DesktopServerBar` 切服入口 | M1 `[worker]` Rust 宿主单测 + 契约生成校验 + Desktop 模式前端测试与真实视图核验 |
| `Desktop (Windows)` | `native-sync` | 与 `Desktop (macOS)` 共享同一套 `apps/desktop` Rust 宿主源码、`packages/product-contracts` 契约与 `src/IM/frontend` 产物，无 Windows 专属路径/管道分支差异 | M1 `[worker]` `apps/desktop` Rust 测试、契约测试与前端共享套件覆盖 |
| `iOS` | `platform-exempt` | iOS 原生客户端已在 `docs/specs/im/ios-client.md` 具备本地聊天首绘、离线阅读、静默重连校正与账号/服务隔离清理；本 unit 不修改后端 API/WS 协议或 iOS 消费契约 | 无 iOS 代码变更；`scripts/check_platform_parity.py` 校验放行 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | Node Gateway 为后台执行守护进程，无前端页面、会话列表缓存或浏览器鉴权门禁；`im_relay` 已有独立指数退避重连机制 | 无 Node 代码变更；`scripts/check_platform_parity.py` 校验放行 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 代码、契约与隔离安全审查 | 实现是否完整覆盖 `spec.md` 与 `design.md` 全部要求；零令牌存储、6 处壳层与全局在线门控、账号/服务双隔离（切服保留/退登与后台吊销清理/成员升级不误清）、撤权清理、IDB 读后复检与 `cacheGeneration`、定时器/监听回收、旧宿主热更新兼容性及 delta-spec 归并是否准确无遗漏 | `change-code-review`（实施收口独立审查） | 独立只读子代理审查完整 diff、自动化测试结果（Vitest、`cargo test`、`@nano/product-contracts` 构建/测试、`check:client-contracts`、`pytest tests/contract/`、`docs-check`）与最终 delta-spec 校对 |
| G2 真实浏览器与 Desktop 模式离线交互及视觉验收 | 真实隔离 IM 栈 + 真实 Chromium 浏览器下，闪断 5s 内是否顶部无横幅且侧栏无 PA 报错闪烁、持续断网是否顶部轻提示无「重新登录」、已登录断网刷新是否秒出缓存会话列表且点进未缓存会话诚实提示离线、联网后是否无缝收敛失权会话并恢复真人头像、未登录断网（含 `/chat` 与 `/login`）是否呈现完整样式恢复页与 Desktop `DesktopServerBar` 切服栏而非裸文本白屏 | `product-journey-review` + `frontend-experience-review`（实施收口合并同栈验证） | 在同一套隔离 E2E 栈（`./scripts/e2e-up.sh`）上用真实 Chromium 通过网络拦截/离线切换走查完整旅程并留存代表性桌面/移动视口截图，结束后执行 `./scripts/e2e-down.sh` 回收 |

## 契约层增量 (delta-spec)

- **IM / Web Chat UX**：[specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（修改 `docs/specs/im/web-chat-ux.md` 既有 Requirement `Web IM 实时体验在连接恢复后保持一致且不重复消息或时间线边界`，保留全部 4 条既有 Scenario 并新增 2 条覆盖实时连接静默重连降噪与离线会话列表/PA 缓存；Requirement 总数不变）。
- **IM / Auth and Tenancy**：[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)（修改 `docs/specs/im/auth-tenancy.md` 既有 Requirement `程序客户端轮换 refresh，浏览器通过稳定 Cookie 续期，两类会话均可撤销`，保留全部 14 条既有 Scenario，修订其中 2 条恢复场景并新增 1 条主界面复核保壳场景；Requirement 总数不变）。
- **IM / Desktop Client**：[specs/im/desktop-client.md](specs/im/desktop-client.md)（修改 `docs/specs/im/desktop-client.md` 既有 Requirement `Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离`，保留全部 6 条既有 Scenario 并扩充其中 `切换 IM 服务地址或账号时隔离数据，短暂断网不误退登录`；Requirement 总数不变）。
- **IM / 入口索引**：`docs/specs/im/spec.md` `no spec delta`（仅修订 3 个既有 area 内既有 Requirement 的 Scenario，无新增/移除 area 或 Requirement 数量变化）。

## 风险与回退

- **风险 1：旧版 Desktop 原生宿主热更新加载新版前端**
  - 缓解：`desktopBootPayload` 新增的 `hasStoredSession` 与 `cachedUser` 均为 `.optional()`；当字段缺省时前端自动降级使用 `localStorage` 的 `im_cached_profile_v1`，不依赖宿主同步升级即可享受方案 A 全部体验。
- **风险 2：离线期间凭据已被撤销或群已被解散，造成短暂过期视图**
  - 缓解：与 iOS 端既有契约一致（`ios-client.md:138`），离线期间仅呈现本机已知摘要并明确展示顶部离线提示；网络恢复后首次同步即刻收敛，凭据被拒（401/403）或账号停用立即清缓存退回登录/准入页。
- **风险 3：`localStorage` 或 `IndexedDB` 在受限隐私模式下报错或超额**
  - 缓解：缓存列表封顶 200 条；所有本地存储读写均有异常兜底，失败静默降级为内存模式，不影响正常登录与使用。
- **回退方案**：纯前端 + Desktop 宿主增量改动，无后端数据库变更或不可逆迁移；回退对应 PR 即可恢复原行为，IndexedDB v3 的新增 `chat_snapshots` store 不影响既有 `attempts` 与 `watermarks`。

## 一次性部署迁移

无。`sessions.json` 新增的 `cached_user` 字段使用 `#[serde(default)]` 自动兼容存量文件；IndexedDB 由 v2 无缝原地升级至 v3；不涉及服务端数据库或配置迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Gateway E2E 栈（用于验证真实 Web/Desktop 前端离线、断连、刷新与撤权收敛） | `./scripts/e2e-down.sh --wt <worktree_path>` | `./scripts/e2e-up.sh --wt <worktree_path>` | `curl -fsS "http://127.0.0.1:${IM_PORT}/healthz"` 返回 `{"status":"ok"}`（端口见 `<worktree_path>/.e2e-ports.env`） |

**Review 驱动方式**：
1. 自动化与契约核验：
   - 共享契约构建、生成与校验：`pnpm --filter @nano/product-contracts build && pnpm --filter @nano/product-contracts typecheck && pnpm run check:client-contracts && pnpm test packages/product-contracts`
   - 仓级 Python 契约测试：`pytest -m "not e2e" -q tests/contract/`
   - Rust Desktop 宿主测试：`cargo test --manifest-path apps/desktop/Cargo.toml`
   - 前端构建与单测：`cd src/IM/frontend && npx tsc -b && npx vite build && npm run test`
   - 文档与五端矩阵校验：`./scripts/docs-check && python3 scripts/check_platform_parity.py`
2. 真实入口与视觉体验验收：使用上述隔离 E2E 栈启动真实 IM + 构建后的 Web/Desktop 前端，通过 Chromium（含 Desktop 注入上下文模拟与普通浏览器模式）验证闪断 5s 静默（顶部与侧栏 PA 均无闪烁）、持续断网轻量顶部条、已登录断网刷新呈现缓存会话列表与点击未缓存会话提示、恢复联网撤权收敛及头像恢复、以及未登录断网（`/chat` 与 `/login`）完整恢复框架与切服入口，留存桌面/移动视口截图后执行 `./scripts/e2e-down.sh` 回收并核实端口释放。

**验收前置**：无外部模型密钥依赖（纯 IM 鉴权、会话列表与实时连接旅程；如验证 PA 入口显示可用隔离栈既有节点/测试夹具数据）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Desktop 与 Web 离线保壳、会话列表缓存及实时连接降噪 | 无 | P1 | `packages/product-contracts/src/desktop-local-wire.ts`、`apps/desktop/src/{config.rs,host_server.rs,generated_desktop_local.rs}`、`src/IM/frontend/src/{desktop/{desktop-context.ts,desktop-server-bar.tsx,desktop-server-switch-modal.tsx},features/auth/{auth-store.ts,auth-session.ts,auth-fetch.ts,require-auth.tsx,membership-page.tsx,login-page.tsx,use-auth-config.ts,user-timezone.ts,cached-profile.ts,auth-recovery-screen.tsx},features/home/public-home-page.tsx,features/chat/{chat-local-db.ts,chat-list-cache.ts,chat-workspace-page.tsx,use-membership-cache.ts,components/avatar-blob-store.ts},realtime/user-stream/*,app/{App.tsx,providers.tsx,shell/{app-shell.tsx,user-menu.tsx}},styles/global.css,i18n/{zh,en}.json}` | **[reviewer]** 1) Web 与 Desktop 实时连接 5s 内闪断静默重连无横幅且侧栏 PA 不因单次 5s 轮询闪烁报错，持续断网顶部轻提示且无「重新登录」，恢复联网/切回前台立即重连，限流冷却如实提示；2) 已登录 Desktop 与 Web 断网冷启动/刷新直接进完整主界面呈现缓存会话列表与 PA 入口，点击未缓存会话留主壳诚实提示离线，首次无缓存离线不误报空聊天，联网后无缝同步、移除失权会话并恢复真人头像；3) 凭据被拒(401/403)/停用/退登/切号/后台吊销立即清缓存且零令牌/零媒体字节落盘，切服与成员升级不误清原缓存；4) 已进主界面复核失败不卸载，未登录断网打开 `/chat`/`/membership`/`/login` 呈现完整 Crewden 视觉框架（Desktop 均带 `DesktopServerBar` 与 `online` 自动重试）绝无裸文本白屏。<br>**[worker]** 1) `@nano/product-contracts` 构建类型通过、`generated_desktop_local.rs` 同步生成且 `check:client-contracts`、`pnpm test packages/product-contracts` 与 `pytest tests/contract/` 全绿；2) `cargo test --manifest-path apps/desktop/Cargo.toml` 覆盖 `cached_user` 持久化、清退、boot 注入与损坏旧数据容错；3) Vitest 新增并全绿覆盖跨重连 5s 宽限期/`online`/切回前台重连、PA 连续失败阈值、`cached-profile` 零令牌与旧宿主回退、6 处壳层/全局 `accessToken` 门控与 `authFetch` 合成 503、`avatar-blob-store` 联网恢复重载、IndexedDB v3 200 条封顶/撤权/退登/后台吊销清理/切服保留/读后复检与 `cacheGeneration`、定时器监听回收及 `<AuthRecoveryScreen>`；4) `tsc -b`、`vite build`、隔离 E2E Chromium 真实旅程与桌面/移动截图留档、`./scripts/docs-check` 与 `scripts/check_platform_parity.py` 全部通过。 |
