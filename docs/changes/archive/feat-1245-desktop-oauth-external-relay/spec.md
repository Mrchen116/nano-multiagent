# feat-1245: Desktop 外部浏览器 OAuth 登录、注册与账号绑定中继

> 关联审计项：R3-03 · 架构决策：D1（Option A — 系统浏览器 + `crewden-desktop://` 深链回调 + 单次 `desktop_nonce` 绑定）

## 背景与问题

当前 Crewden Desktop（macOS WKWebView 与 Windows WebView2）主窗口复用 `src/IM/frontend`，在启用 Google / GitHub 第三方登录的远端团队服务器上存在以下阻断问题：

1. **登录 / 注册页无法完成 OAuth**：`LoginPage` 与 `RegisterPage` 直接在主窗口 WebView 内执行 `window.location.assign("/im/v1/auth/oauth/:provider/start?client=web...")`。这会触发本地代理透传 302 跳转至第三方身份提供商——Google 明确拦截嵌入式 WebView（`403 disallowed_useragent`）；即使提供商放行，回调也会将 WebView 导航离开本地回环源 `http://127.0.0.1:<port>` 并落到远端 `im_origin`，同时 `im_oauth_nonce` / `im_refresh` Cookie 与 Desktop 宿主持久化会话完全脱节。
2. **账号安全页绑定第三方账号失败**：`AccountSecurityCard` 调用 `POST /im/v1/me/oauth/:provider/start { client: "web" }` 并携带 `X-IM-Session: browser`，而 Desktop 本地代理（`im_proxy.rs`）不透传 `X-IM-Session` 头，导致 IM 服务端直接拒绝（`403 web oauth link requires browser session mode`）；即便放行，后续跳转仍会在 WebView 内发生同样断链。
3. **旧版 IM 服务端无能力探测**：Desktop 连接到尚未支持桌面端 OAuth 协议的旧版 IM 服务端时，界面仍渲染第三方登录/绑定按钮，点击后必然触发坏链或 403。

## 目标与用户场景

1. **Desktop（macOS / Windows）经外部系统浏览器完成第三方登录与注册**：
   - 用户在 Desktop 登录页、公开注册页或受邀注册页点击 Google / GitHub 按钮后，Desktop 宿主生成一次性绑定上下文并在系统默认浏览器中打开授权流程，主窗口原地显示紧凑的「请在外部浏览器完成授权」等待提示与取消/重试入口。
   - 用户在外部浏览器完成授权后，IM 服务端验证一次性 `state` 并将浏览器重定向至 `crewden-desktop://auth/callback?...`；操作系统唤起并前置 Crewden Desktop 主窗口，宿主校验来源、上下文代次与单次 `desktop_nonce` 后导航至 `/auth/oauth/complete#code=...`，由宿主代为调用 `POST /im/v1/auth/oauth/exchange` 完成短码换取、持久化 `refresh_token` 并剥离敏感长期凭据后返回 WebView 建立会话。
   - 新老用户、受邀直入、公开申请待审批（`/membership`）、开放加入免审批、分享助手直达（`?openAgent=`）、设备绑定回跳（`/bind/confirm`）及各类错误回传（取消授权、未验证邮箱冲突、缺少已验证邮箱、邀请码无效等）均与 Web/iOS 保持一致。
2. **Desktop（macOS / Windows）在「设置 → 账号」完成第三方账号绑定**：
   - 已登录用户在「账号安全」卡片点击绑定 Google / GitHub，Desktop 宿主携带当前用户的 Bearer 凭据向 IM 申请 `client: "desktop"` 的授权链接并在外部浏览器打开；授权完成后 IM 回调 `crewden-desktop://auth/link?...`，宿主校验通过后唤起主窗口导航至 `/settings/account?oauth_linked=<provider>`（或 `?oauth_error=<code>&provider=<provider>`），界面展示明确反馈并刷新已绑定列表。
3. **跨版本与跨模式优雅降级**：
   - 连接尚未升级的旧版 IM 服务端（`/im/v1/auth/config` 与 `/im/v1/me/security` 未声明 `desktop_oauth_supported: true`）时，Desktop 自动隐藏/禁用第三方登录与绑定按钮并给出清晰说明（建议使用账号密码或联系管理员升级服务端），绝不呈现点击即 302/403 的死按钮。
   - 本机托管团队（Solo 模式）与未启用 OAuth 的实例不展示第三方登录入口。
4. **安全防线（防登录 CSRF、防跨团队串扰、防未授权深链劫持）**：
   - 所有 Desktop 发起的 OAuth 流程均绑定单次随机 `desktop_nonce`、目标 `im_origin`、当前 `context_epoch`、流程意图（`login` / `link`）及 10 分钟有效期（绑定流程额外锁定当前 `user_id`）。
   - 用户取消等待、切换团队服务器、退出登录、切换账号，或客户端重启/冷启动后收到历史/伪造/过期/跨团队的 `crewden-desktop://auth/callback` 或 `crewden-desktop://auth/link` 深链，一律 fail-closed 拒绝且不修改当前会话、不触发自动登录、不改变当前服务地址。

## 验收标准

### Requirement: IM 服务端支持 `client=desktop` 第三方登录、绑定与能力声明

#### Scenario: 能力接口声明桌面端 OAuth 支持且向后兼容旧端
- **WHEN** 客户端请求 `GET /im/v1/auth/config` 或已登录用户请求 `GET /im/v1/me/security`
- **THEN** 新版 IM 响应包含 `desktop_oauth_supported: true`；既有字段保持不变，旧版 Web/iOS 客户端忽略该可选字段正常运行；旧版 IM 未返回该字段时 Desktop 按 `false` 处理

#### Scenario: `client=desktop` 登录启动、回调与短码交换遵循程序会话边界
- **GIVEN** IM 实例已启用 Google 或 GitHub OAuth
- **WHEN** 外部浏览器访问 `GET /im/v1/auth/oauth/:provider/start?client=desktop&desktop_nonce=<valid_nonce>[&return_to=...&invite_code=...&locale=...]`
- **THEN** 服务端校验 `desktop_nonce`（16–128 位 URL 安全字符，缺失或非法返回 `422`），创建 10 分钟一次性 `auth_oauth_states`（`client_type = 'desktop'`，不写入 `im_oauth_nonce` Cookie）并 302 跳转至提供商授权页
- **WHEN** 提供商回调 `GET /im/v1/auth/oauth/:provider/callback` 且 `state` 有效
- **THEN** 登录成功时生成 30 秒一次性 `auth_oauth_exchanges`（`client_type = 'desktop'`）并 302 重定向至 `crewden-desktop://auth/callback?code=...&origin=<public_origin>&desktop_nonce=<nonce>`；失败或用户取消时 302 重定向至 `crewden-desktop://auth/callback?error=...&provider=...&origin=<public_origin>&desktop_nonce=<nonce>[&return_to=...]`
- **WHEN** Desktop 宿主（不带 `X-IM-Session: browser`）调用 `POST /im/v1/auth/oauth/exchange { code, client: "desktop" }`
- **THEN** 返回程序会话 JSON `{ access_token, refresh_token, user, is_new_user, return_to, lan_im_id? }` 且不写 Cookie；携带 `X-IM-Session: browser` 或跨端混用 `web`/`ios` 短码均被拒绝（`403` / `401`）

#### Scenario: `client=desktop` 账号绑定无需浏览器会话 Cookie
- **GIVEN** 已登录用户携带有效 Bearer 令牌
- **WHEN** Desktop 宿主调用 `POST /im/v1/me/oauth/:provider/start { client: "desktop", return_to?: "/settings/account", desktop_nonce }`（不带 `X-IM-Session: browser`）
- **THEN** 服务端校验 `desktop_nonce` 并创建 `intent = 'link'`、`client_type = 'desktop'` 的一次性 `state`，返回 `{ authorize_url }`
- **WHEN** 提供商回调完成绑定（成功或冲突/取消）
- **THEN** 服务端 302 重定向至 `crewden-desktop://auth/link?provider=...&status=linked&origin=...&desktop_nonce=...` 或 `crewden-desktop://auth/link?provider=...&status=error&error=...&origin=...&desktop_nonce=...`

### Requirement: Desktop（macOS / Windows）通过系统浏览器与受校验深链完成中继且保持会话隔离

#### Scenario: Desktop 发起登录/注册/绑定并正确完成回调与持久化
- **GIVEN** Desktop（macOS 或 Windows）连接支持 `desktop_oauth_supported: true` 且已启用 Google/GitHub 的远端 IM
- **WHEN** 用户在登录页、注册页（含受邀链接或表内选填有效邀请码）或「设置 → 账号」安全卡片点击第三方登录或绑定
- **THEN** 宿主生成高熵单次 `desktop_nonce` 并绑定 `(im_origin, context_epoch, purpose, provider, expected_user_id?, expires_at)`，拉起操作系统默认浏览器（不携带 IM 凭据），界面展示紧凑等待状态与取消/重新打开按钮
- **WHEN** 浏览器授权完成后系统通过 `crewden-desktop://auth/callback` 或 `crewden-desktop://auth/link` 唤起 Desktop（含窗口最小化、后台托盘常驻及 Windows 二次进程转发场景）
- **THEN** 宿主原子消费匹配的 `desktop_nonce` 并校验 `origin`、`context_epoch` 与 `purpose`（绑定场景同时校验 `user_id` 与 `provider`），前置主窗口并导航至 `/auth/oauth/complete#code=...`（或错误 `#error=...`）或 `/settings/account?oauth_linked=...`（或 `?oauth_error=...`）
- **AND** 登录短码经 Desktop 宿主 `POST /im/v1/auth/oauth/exchange` 转发至 IM，宿主将 `refresh_token` 仅持久化至本机私有 `sessions.json` 并从返回 WebView 的响应中剥离 `refresh_token`，WebView 完成登录并落至目标路由，且不会因后台 attention 轮询重放已消费的 `#code=` 或 `?oauth_linked=`

#### Scenario: 拒绝未发起、过期、重复使用、已取消、跨服务或跨账号的 OAuth 深链
- **WHEN** Desktop 收到 `desktop_nonce` 缺失/不匹配/已消费/超时（>10 分钟）、用户在应用内点击取消后到达、切换服务导致 `context_epoch` 或 `im_origin` 变更、`purpose` 不匹配（如登录流收到 `auth/link`）、绑定流程中账号已退出/切换，或冷启动时传入的 `crewden-desktop://auth/callback|link`
- **THEN** 宿主一律拒绝并写入脱敏 `WARN` 日志，不登录、不导航至回调完成页、不修改已保存服务地址或当前会话

#### Scenario: 连接旧版 IM 服务端或旧版宿主能力缺失时优雅降级
- **GIVEN** Desktop 连接到未声明 `desktop_oauth_supported: true` 的旧版 IM 服务端（即使其返回了 `oauth_providers: ["google"]`）
- **WHEN** 用户打开 Desktop 登录页、注册页或「设置 → 账号」安全卡片
- **THEN** 不允许点击触发坏链 302/403，清晰提示当前团队服务器版本暂不支持桌面端第三方登录/绑定并引导使用密码登录或升级服务端；已绑定的第三方账号仍可查看与解绑（非最后登录方式时）

#### Scenario: Web 与 iOS 既有 OAuth 体验零回归
- **WHEN** 用户在普通浏览器（Web）或原生 iPhone（iOS）使用 Google / GitHub 登录、注册与账号绑定
- **THEN** Web 继续使用浏览器模式 + 同站 nonce Cookie + HttpOnly 稳定会话 Cookie；iOS 继续使用 `client=ios` + `crewden://auth/callback|link` + 程序令牌对，行为完全不变

## 范围与非目标

- **在范围**：
  - `packages/product-contracts`：扩展 `oauthClients`、`authConfigResponse`、`accountSecurityResponse`、`startOAuthLinkBody`、`imHttpQueries`、`desktopHttp`、`desktopUpstreamHttp`、`desktopShellCapabilities`、`desktop-shell-protocol.json`、`node-update.ts` 及对应生成产物。
  - `apps/im-server`：SQLite schema 与存量库迁移、`client=desktop` 启动/回调/交换/绑定路由与单测。
  - `apps/desktop`：macOS / Windows 通用 Rust 宿主 OAuth 启动/绑定/取消/交换路由、`PendingOAuthFlow` 存储与上下文失效清理、深链解析与严格校验、`pending_route` 单次消费修复与 Rust 单测。
  - `src/IM/frontend`：Desktop OAuth API 与状态 Hook、`LoginPage` / `RegisterPage` / `OAuthCompletePage` / `AccountSecurityCard` 适配、根级 `crewden:navigate` 监听、中英文文案与前端 Vitest 单测。
- **非目标**：
  - 新增除 Google / GitHub 之外的新 OAuth 提供商。
  - 在 Desktop 内嵌 WebView 中直接渲染第三方登录页（与 Google 政策及安全边界冲突）。
  - 改动 iOS 原生 SwiftUI 认证界面或 Node 后台运行时协议。
  - 本机 Solo 工作区支持第三方 OAuth（Solo 为本机免登录模式）。
