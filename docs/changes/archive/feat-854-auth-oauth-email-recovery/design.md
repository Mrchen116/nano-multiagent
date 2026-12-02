# feat-854: 现代认证体系 Phase 1（Google/GitHub 登录、邮箱密码与找回、邀请码与自部署降级） — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

## 现状分析

### 涉及范围

- **IM 服务端（`apps/im-server/`）**：
  - `src/schema.sql`、`src/db.ts`：当前 `users` 表仅有 `username`、`password_hash`、`auth_epoch`、`personal_space_enabled`、`membership_status` 等字段，尚无邮箱、第三方 OAuth 绑定、邮箱验证码、一次性重置链接与邀请码表；注意 `db.ts:24` 先执行 `schema.sql` 再运行 `schema_migrations`，存量库新增列上的索引必须在 `db.ts` 迁移中创建。
  - `src/context.ts`、`src/identity.ts`、`src/identity-routes.ts`、`src/server.ts`、`src/main.ts`：承载账号注册/登录/刷新/登出、限流、公司成员准入与停用、`publicIdentity` 路由白名单、`onSend` 响应复鉴权门禁（`server.ts:148-156`）、SPA 静态回退路由正则（`server.ts:335-338`）、CSP/CORS 响应头及 `init-admin` CLI。
  - `src/contacts.ts`、`src/work.ts`：与 `identity.ts`/`identity-routes.ts` 一样，全仓共 6 处用 `password_hash IS NOT NULL` 作为“真人账号（非 `system`/`agent:*`/`shadow:*`）”的判断条件，引入无密码 OAuth 账号时必须统一替换。
  - 新增模块化文件：`src/auth-config.ts`（实例认证配置与能力发现）、`src/mailer.ts`（Resend/SMTP/none 抽象与双语模板）、`src/oauth.ts`（基于 `arctic` 的 Google/GitHub OAuth 编排）。
  - 隔离测试驱动脚本：`scripts/auth-e2e-server.mjs`（仅开发/验收隔离环境使用，通过 `createServer` 注入本地 Mock OAuth Provider 与内存捕获 Mailer，不进入生产 `main.js public-server`）。
- **Web 前端（`src/IM/frontend/src/`）**：
  - `app/router.tsx`：新增 `/forgot-password`、`/reset-password`、`/auth/oauth/complete` 路由（并在 `apps/im-server/src/server.ts` SPA 回退白名单同步放行）。
  - `features/auth/`：`login-page.tsx`、`register-page.tsx`、`auth-api.ts`、`auth-session.ts`、`auth-fetch.ts`、`auth-form-feedback.ts`、`auth-page.css`，接入能力发现、Google/GitHub 入口、邀请码输入/链接预填、邮箱注册 6 位验证码、忘记密码/重置链接页面、254 字符邮箱/登录标识上限与改密会话刷新。
  - `features/settings/account/account-page.tsx`：在个人资料 `<form>` 之外新增独立的“登录与安全”卡片（修改密码/首次设密、邮箱查看与绑定/换绑、Google/GitHub 绑定与防锁死解绑），加载/失败与重试状态与个人资料区隔离。
  - `features/settings/company/company-members-page.tsx`：管理员成员行补充“生成一次性重置链接”，并在同页补充“注册邀请码”管理区块。
  - `i18n/`：中英文文案同步补齐。
- **原生 iOS 客户端（`src/IM/ios/`）**：
  - `Config/Debug.plist`、`Config/Release.plist`：注册自定义回调 Scheme `crewden`（`CFBundleURLTypes`）。
  - `NanoIM/Client/IMClient.swift`、`Session.swift`、`CommonModels.swift`、`App/NanoIMApp.swift`：接入 `GET /im/v1/auth/config`、OAuth `ASWebAuthenticationSession` 短码换 Token、`Session` actor 原子改密接管（`changePassword` 内部调用 `install(pair)`）、切换服务地址后先清理旧分区再执行 OAuth 交换、邮箱验证码注册、忘记密码、邀请码、账号安全与管理员操作 API。
  - `NanoIM/Features/Auth/AuthView.swift`（同时将注册显示名改为可选、登录标识支持 254 字符邮箱）、`NanoIM/Features/Me/MeView.swift`（`SettingsAccountView`）、`NanoIM/Features/Me/SettingsCompanyView.swift`：按能力发现渲染对应原生流程。
- **运维文档（`docs/operations/`）**：
  - 补充 Resend/SMTP、Google/GitHub OAuth、注册模式环境变量与 `pnpm im create-reset-link` 运维命令说明（绝不进入终端用户 UI）。

### 既有约束

- **架构依赖红线（[SPEC.md](../../../SPEC.md)）**：`apps/im-server` 仅依赖 `@nano/product-contracts` 与自身 npm 依赖，不导入 Node/PA/Channels/DSH；Web 与 iOS 仅通过 IM HTTP/WS 契约通信。
- **既有会话与权限不变量（[auth-tenancy.md](../../specs/im/auth-tenancy.md)）**：
  - 浏览器必须继续使用 `X-IM-Session: browser` + `Origin` 白名单 + `HttpOnly; SameSite=Strict` 稳定 Cookie；程序端/iOS 继续使用 JSON 轮换 refresh token pair。
  - 登录与忘记密码接口必须防账号存在性枚举；错误凭据统一返回 401，忘记密码对未注册邮箱返回中性成功提示。
  - 注册不等于获得公司资格（仍先启用个人空间、`membership_status='none'`）。
  - 密码计算继续走独立 `worker_threads`（并发上限 2），不阻塞事件循环。
  - `IM_PUBLIC_MODE=1` 仍要求强 `IM_JWT_SECRET` 且单 worker；不把密钥写入仓库或前端产物。
- **Agent Context 影响评估**：本 unit 仅修改人类用户登录、注册、恢复与账号安全管理，不改变任何注入模型的 Prompt、Skill、Tool、Memory 或历史恢复链路，**无 Agent Context 影响**。

### 可复用能力

- **`Identity` 会话、限流与吊销体系（复用并扩展）**：[identity.ts](../../../apps/im-server/src/identity.ts) 的 `issuePair`、`refreshBrowser`、`auth_epoch` 递增、`rateLimit`、`passwordWork`、`browserSessionCookieName` 与 `ctx.gateway.closeUser` 直接复用于 OAuth 登录、邮箱验证限流、端口隔离 nonce Cookie 及密码重置/改密后的全设备踢出。
- **Hash Fragment 一次性令牌传递模式（复用）**：既有 `/bind/confirm#token=...` 已用 URL fragment 避免令牌进入 HTTP Referer 与代理日志，本次一次性密码重置链接 `/reset-password#token=...` 与 Web OAuth 短码回跳 `/auth/oauth/complete#code=...` 沿用同一模式。
- **Web 认证与设置视觉系统（复用）**：`AuthPageFrame`、`AuthTextField`、`AuthPasswordField`、`useAuthCooldown`、`settings-card` 与 `company-directory` 直接复用，不另造新视觉体系。
- **iOS Keychain 会话与本地分区隔离（复用）**：[Session.swift](../../../src/IM/ios/NanoIM/Client/Session.swift) 与 `AppModel` 的 `(origin, userID)` 分区隔离机制不变，OAuth 登录、邮箱注册与改密后的 `TokenPair` 统一经 `Session` actor 原子写入。
- **新增最小外部协议库（引入）**：运行时依赖仅新增 `arctic`（纯 TypeScript OAuth 2.0 协议库，不接管 DB/Session）与 `nodemailer`（开源通用 SMTP 客户端），开发类型依赖补充 `@types/nodemailer`；Resend 直接使用 Node 24 内置 `fetch` 调用 HTTPS API。拒绝引入 Better Auth / Auth.js / Clerk 等接管用户表与会话层的重型框架，避免与既有 `Identity`、双空间权限和 iOS 令牌契约冲突。

### 相关历史

- `bugfix-709`（最新对齐 [auth-tenancy.md](../../specs/im/auth-tenancy.md)）：确立了浏览器稳定 HttpOnly Cookie 续期、30 天滚动有效期与最近 10 次登录记录；本次保持完全兼容。
- `feat-780`（最新对齐 [ios-client.md](../../specs/im/ios-client.md)）：确立了原生 iOS 本地优先聊天分区隔离与退出清理机制；本次不改本地聊天存储，仅扩展登录认证来源与账号设置。

## 架构总览

本设计在 `apps/im-server` 内以既有 `Identity` 为唯一身份与会话权威，新增三个内聚薄模块（`auth-config`、`mailer`、`oauth`）并与 SQLite 增量表对接；Web 与原生 iOS 在认证入口统一先拉取实例能力发现，再按实例配置呈现对应能力，所有认证路径最终汇入同一会话签发与 `auth_epoch` 吊销总线。

```mermaid
flowchart LR
  subgraph Clients["客户端（能力驱动）"]
    Web["Web IM (React)"]
    iOS["原生 iPhone (SwiftUI + ASWebAuthenticationSession)"]
  end

  subgraph IM["apps/im-server"]
    Cfg["auth-config.ts\n注册策略 / 能力发现"]
    Routes["identity-routes.ts\nAuth / OAuth / Reset / Invite / Security"]
    Id["identity.ts\n唯一会话 / auth_epoch / 限流 / 空间权限"]
    OAuth["oauth.ts\n(arctic: Google / GitHub)"]
    Mail["mailer.ts\n(Resend API / nodemailer SMTP / none)"]
    DB[("SQLite\nusers + oauth + codes + resets + invites")]
  end

  ExtOAuth["Google / GitHub OAuth"]
  ExtMail["Resend / SMTP"]

  Web -->|"GET /auth/config + Auth APIs"| Routes
  iOS -->|"GET /auth/config + Auth APIs"| Routes
  Routes --> Cfg
  Routes --> Id
  Routes --> OAuth
  Routes --> Mail
  Id --> DB
  OAuth --> ExtOAuth
  Mail --> ExtMail
```

**Before → After 核心变化**：
- **Before**：固定开放的裸 `username + password` 注册登录；多处用 `password_hash IS NOT NULL` 判定真人账号；无邮箱、无 OAuth、无忘记密码、无邀请码、无账号改密/绑定。
- **After**：能力驱动的双形态认证（公网官网开箱即用 Google/GitHub + 邮箱密码验证/找回；零配置开源自部署保持无依赖可用 + 邀请码可选 + 管理员/CLI 重置链接）；统一真人账号判定谓词支持无密码 OAuth 用户；Web 与 iPhone 体验拉齐。

## 关键决策

### 决策 1：统一真人账号判定谓词，修复 6 处 `password_hash IS NOT NULL` 历史假设

**引入共享 `isHumanAccount` 判定（非保留系统/Agent/Shadow 用户名，且具备 `password_hash` 或至少一条 `user_oauth_accounts` 记录），替换全仓 6 处把 `password_hash IS NOT NULL` 当作“真人”的查询。**

- **理由**：代码取证发现 `identity.ts`（`validSession`、`initializeCompany`、`transition`）、`identity-routes.ts`（公司成员列表）、`contacts.ts` 与 `work.ts` 共 6 处直接检查 `password_hash IS NOT NULL`。若不统一替换，通过 Google/GitHub 注册的无密码账号将无法保持会话、无法出现在联系人或公司成员列表中，也无法接收 Work 实时通知。
- **拒绝备选**：为 OAuth 用户生成随机不可用假密码哈希。拒绝原因：污染“是否已设置密码”语义，会让账号设置页无法准确区分“首次设密码”与“修改当前密码”，也会埋下不可预期的登录边界 bug。
- **风险与约束**：解绑最后一个 OAuth 提供商时必须阻止“既无 `password_hash` 又无任何 `user_oauth_accounts`”的孤儿状态，确保该谓词恒成立。

### 决策 2：OAuth 采用服务端中转 + 一次性短码交换（Web 与 iOS 共享一套 Provider 配置）

**Google 与 GitHub 均只配置一套 IM 服务端回调 URL，由 `arctic` 完成授权码换取与用户资料拉取；登录成功后签发 30 秒一次性短码，Web 经 `/auth/oauth/complete#code=...`、iOS 经 `crewden://auth/callback?code=...` 调用 `POST /im/v1/auth/oauth/exchange` 换取会话；`exchange` 强制校验短码 `client_type` 与请求模式匹配。**

- **理由**：
  1. Web 复用既有 `X-IM-Session: browser` + `Origin` 校验 + `Set-Cookie: HttpOnly; SameSite=Strict` 链路，避开跨站 302 跳转时 `SameSite=Strict` Cookie 边界问题；同时强制 `exchange.client_type === 'web'` 只能走浏览器模式、`client_type === 'ios'` 只能走非浏览器 JSON 模式，防止 Web 短码被换出明文 JSON `refresh_token`。
  2. iOS 使用系统原生 `ASWebAuthenticationSession`，不引入任何 Google/GitHub 第三方 iOS SDK，也无需申请独立 iOS Client ID；Refresh Token 绝不出现在 URL 中。
  3. Web 侧使用端口隔离的 `oauthNonceCookieName(publicUrl)`（`im_oauth_nonce` 或 `im_oauth_nonce_<port>`，`HttpOnly; SameSite=Lax; Path=/im/v1/auth/oauth`）配合服务端 `auth_oauth_states`（PKCE + state 一次性消费），完整防御 OAuth Login CSRF 与多端口隔离环境串扰。
  4. `return_to` 在服务端统一清洗（仅允许以单个 `/` 开头且不含 `\`、控制字符或协议头的相对路径，否则回落到 `/chat` 或 `/settings/account`），杜绝开放重定向。
- **拒绝备选**：iOS 端接入 GoogleSignIn SDK / 前端直接做 Implicit Flow。拒绝原因：增加客户端密钥分发与 SDK 维护负担，且破坏开源自部署“只在服务端配一份环境变量”的简洁模型。

### 决策 3：邮箱关联红线——仅允许双方“已验证邮箱”自动合并，绝不静默合并未验证邮箱

**OAuth 回调拿到第三方 `provider_user_id` 后：先按 `(provider, provider_user_id)` 查找既有绑定；未命中时，仅在第三方明确返回已验证主邮箱（Google 校验 `email_verified === true`，GitHub 读取 `/user/emails` 中 `verified === true` 的主邮箱或已验证邮箱）且站内存在同邮箱（`trim().toLowerCase()`）且 `email_verified_at IS NOT NULL` 的账号时自动关联；若站内存在同邮箱但未验证的账号，直接拒绝并返回 `email_unverified_conflict`；若第三方未提供已验证邮箱，直接拒绝并返回 `missing_verified_email`。**

- **理由**：阻断预抢注劫持攻击（攻击者先用受害者邮箱注册未验证账号，等待受害者点 Google/GitHub 登录时自动合并接管），并对 Google 与 GitHub 施加同等已验证邮箱门槛。
- **自动生成用户名规则**：邮箱注册省略 `username` 或 OAuth 首次建号时，由 GitHub `login` 或邮箱本地部分清洗为 `[a-z0-9_-]`，截断至 `<= 64` 字符，若为空或命中保留身份（`system`、`agent:`、`shadow:` 前缀）则回退为 `user`，冲突时在事务内追加短随机后缀重试直至唯一。

### 决策 4：6 位邮箱验证码走 HMAC-SHA256 哈希存储，注册验证前置且日常登录零发信

**当实例启用发信服务（`IM_MAILER_PROVIDER` 为 `resend` 或 `smtp`）时，邮箱注册、绑定/换绑与忘记密码均使用 15 分钟有效、最多 5 次尝试、60 秒冷却的 6 位数字验证码；验证码以 `HMAC-SHA256(jwtSecret, purpose + ':' + normalizedEmail + ':' + code)` 落库，同 `(purpose, normalizedEmail)` 重发时立即作废先前未消费旧码。日常密码登录与 OAuth 登录均不触发发信。**

- **理由**：
  1. 6 位验证码在 Web 与原生 iPhone 上交互完全一致，不需要跨 App 邮件深链。
  2. 注册前/注册时完成验证码校验再落库，且发送注册验证码前先校验 `email_enabled`、`registration_mode`（`closed` 直接拒绝，`invite` 先只读校验 `invite_code` 有效）与邮箱未占用，既不累积僵尸账号，也杜绝未授权消耗发信配额。
  3. 带密钥 HMAC 防止数据库泄漏后离线暴力还原 6 位数字空间；重发作废旧码防止叠加尝试次数。
- **拒绝备选**：每次登录都发无密码验证码（用户明确否决，控制发信费用）；注册后先建未验证账号再发激活链接（在 iOS 上体验割裂且引入僵尸账号与抢注问题）。

### 决策 5：改密会话原子轮换——兼容 `server.ts` `onSend` 复鉴权门禁与双端就地接管

**`POST /im/v1/me/password` 变更密码并递增 `auth_epoch+1`、吊销全部旧会话后，在同一次请求内为当前调用方签发基于新 `auth_epoch` 的会话并将 `request.headers.authorization` 更新为新 `access_token`（使 `server.ts:148-156` 的 `onSend` 复鉴权门禁针对新会话完整校验而不绕过安全门禁）；Web 经 `X-IM-Session: browser` + `credentials: "include"` + `Origin` 白名单更新稳定 Cookie 与内存令牌，iOS 在 `Session` actor 内新增 `changePassword()` 原子调用 `install(pair)` 写入 Keychain。**

- **理由**：`server.ts:148-156` 的 `onSend` 钩子会对所有成功 `/im/v1/*` 响应重新校验 Bearer token。若不在改密响应前将请求头切到新签发的 `access_token`，每次改密都会被 `onSend` 打回 401，导致刚改完密码的当前设备也被立即踢出（iOS 还会触发 `.credentials` 清理本地聊天分区）。同时保持 Web 与 iOS 其他设备旧会话全部失效（`auth_epoch+1` + `ctx.gateway.closeUser`）。
- **拒绝备选**：将 `/im/v1/me/password` 加入 `publicIdentity` 豁免 `onSend`。拒绝原因：放宽响应门禁会弱化停用并发撤销保护；在 handler 内更新 `request.headers.authorization` 为新签发令牌后继续走 `onSend`，既保留了成员停用复核，又保证当前设备无感续接。

### 决策 6：无邮件自部署严格遵循“端侧只提示联系管理员 + 后台/CLI 一次性重置链接”与严格租户边界

**当 `IM_MAILER_PROVIDER=none` 时，`GET /im/v1/auth/config` 返回 `password_reset_mode: "admin"`；Web 与 iOS 忘记密码界面仅按当前界面语言提示“当前实例未开启邮件找回，请联系管理员重置密码”，绝不出现任何 CLI 指令。公司管理员在成员管理页仅能为满足 `isHumanAccount` 且 `membership_status IN ('active', 'pending')` 的公司成员生成 15 分钟限时一次性链接 `/reset-password#token=<raw>`（拒绝 `membership_status='none'` 的无关纯个人用户、`suspended` 成员及 `system`/`agent:*`/`shadow:*`）；运维本机 CLI（`pnpm im create-reset-link`）可对本实例任意真人账号生成同等链接。**

- **理由**：遵守用户明确要求，不向普通用户暴露命令行；限制管理员重置目标为本公司 `active`/`pending` 真人成员，杜绝多用户实例上公司管理员越权接管纯个人空间用户的账号；管理员全程不接触明文密码，重置成功后 `auth_epoch+1` 并踢出全部旧会话。

### 决策 7：注册策略开关与邀请码原子消费，兼容既有默认开放行为

**通过环境变量 `IM_REGISTRATION_MODE`（`open` | `invite` | `closed`，默认 `open`）控制新账号创建准入；`invite` 模式下邮箱注册与 OAuth 首次注册均校验并原子递增 `auth_invite_codes.use_count`（同一 SQLite `BEGIN IMMEDIATE` 事务内校验未撤销、未过期、未超次），老用户登录不受限制。**

- **交互细化**：在 `invite` 模式下，`/register` 页点击 Google/GitHub 前在前端本地校验邀请码非空，避免完成外部授权回跳后才报错；`/login` 页允许已注册老用户不填邀请码直接点 Google/GitHub，若回调发现为未注册账号则回跳并引导至带邀请码的注册页。`/settings/company` 的邀请码卡片在当前模式非 `invite` 时显示简短状态提示（说明切换为邀请码模式后生效）。

### 决策 8：Milestone 拆分为 M1（服务端 + Web 完整闭环）与 M2（原生 iOS 完整对齐）

**拆分为串行两阶段：`M1` 交付 IM 服务端全量能力、隔离验收驱动脚本与 Web 完整界面闭环，`M2` 依赖 M1 稳定契约交付原生 iOS 完整对齐与模拟器端到端验证。**

- **拆分理由**：M1 可独立构建、单测并通过真实浏览器端到端验收全部共享业务规则与 Web 交互；M2 涉及 Xcode/SwiftUI/`Info.plist` URL Scheme、`ASWebAuthenticationSession` 与 iOS 模拟器测试工具链，按独立可验证平台面拆分避免阻塞主线，且无并行冲突。

## 接口与数据流

### 1. 环境变量与启动配置（`apps/im-server/src/auth-config.ts`）

| 环境变量 | 可选值 / 默认值 | 说明 |
|---|---|---|
| `IM_REGISTRATION_MODE` | `open`（默认）\| `invite` \| `closed` | 新账号公开注册策略 |
| `IM_MAILER_PROVIDER` | `none`（默认）\| `resend` \| `smtp` | 邮件发送驱动；非 `none` 时要求 `IM_MAIL_FROM` |
| `IM_MAIL_FROM` | 如 `Crewden <noreply@mail.nanoim.win>` | 发件人地址（发信启用时必填） |
| `RESEND_API_KEY` | 字符串 | `resend` 驱动必填；不入库、不打日志 |
| `IM_SMTP_HOST` / `PORT` / `SECURE` / `USER` / `PASS` | `PORT` 默认 `587` | `smtp` 驱动配置；`HOST` 必填 |
| `IM_OAUTH_GOOGLE_CLIENT_ID` / `_SECRET` | 字符串 | 两者成对配置后启用 Google 登录 |
| `IM_OAUTH_GITHUB_CLIENT_ID` / `_SECRET` | 字符串 | 两者成对配置后启用 GitHub 登录 |

启动时强校验：部分配置（例如配了 `CLIENT_ID` 缺 `CLIENT_SECRET`，或 `IM_MAILER_PROVIDER=resend` 缺 `RESEND_API_KEY`/`IM_MAIL_FROM`）直接抛出清晰启动错误。`ServerOptions` 允许注入 `authConfig`、`mailer` 与 `oauthClient`（供进程内 Vitest 与独立隔离脚本 `scripts/auth-e2e-server.mjs` 复用，不向生产 `main.js public-server` 暴露任何测试后门）。

### 2. SQLite 增量表与迁移顺序（`schema.sql` + `db.ts` 迁移 `auth-phase1-v1`）

由于 `db.ts:24` 先执行 `schema.sql` 再执行 `schema_migrations`，存量库升级必须严格遵守以下顺序：
1. **`schema.sql`（仅含 `CREATE TABLE IF NOT EXISTS` 与新表索引，绝不包含依赖 `users.email` 的索引）**：
   - `user_oauth_accounts(id PK, user_id FK, provider IN ('google','github'), provider_user_id, provider_email, created_at)`，唯一约束 `(provider, provider_user_id)` 与 `(user_id, provider)`，索引 `user_oauth_accounts_user(user_id)`。
   - `auth_email_codes(id PK, purpose IN ('register','password_reset','bind_email'), email, user_id FK nullable, code_hash, attempts, max_attempts, expires_at, consumed_at, created_at)`，索引 `auth_email_codes_lookup(purpose, email, created_at DESC)`。
   - `auth_password_reset_links(token_hash PK, user_id FK, created_by, expires_at, consumed_at, created_at)`，索引 `auth_password_reset_links_user(user_id)`。
   - `auth_invite_codes(id PK, code UNIQUE, note, created_by, max_uses nullable, use_count, expires_at nullable, revoked_at nullable, created_at)`。
   - `auth_oauth_states(state_hash PK, provider, intent IN ('login','link'), client_type IN ('web','ios'), code_verifier, user_id FK nullable, return_to, invite_code, locale, nonce_hash, expires_at, consumed_at, created_at)`。
   - `auth_oauth_exchanges(code_hash PK, user_id FK, client_type IN ('web','ios'), is_new_user, return_to, expires_at, consumed_at, created_at)`。
2. **`db.ts` `schema_migrations`（`auth-phase1-v1`）**：
   - 检查 `PRAGMA table_info(users)`，缺失时按序执行 `ALTER TABLE users ADD COLUMN email TEXT`、`ALTER TABLE users ADD COLUMN email_verified_at TEXT`。
   - **在列补齐之后**执行 `CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users(lower(email)) WHERE email IS NOT NULL`。

### 3. HTTP 路由白名单、SPA 回退与接口清单

- **`server.ts` 公开路由判定 `isPublicAuthPath(path)`**：放行精确路径 `/im/v1/auth/config`、`/im/v1/auth/register`、`/im/v1/auth/login`、`/im/v1/auth/refresh`、`/im/v1/auth/logout`、`/im/v1/auth/me`、`/im/v1/auth/email-code/send`、`/im/v1/auth/password-reset/confirm`、`/im/v1/auth/password-reset/link/inspect`、`/im/v1/auth/password-reset/link/confirm`、`/im/v1/auth/oauth/exchange`，以及正则 `/^\/im\/v1\/auth\/oauth\/(google|github)\/(start|callback)$/`；全部 `/im/v1/auth/*` 返回 `Cache-Control: no-store`。
- **`server.ts` SPA 静态回退正则（L337）**：扩展为 `/^\/(chat|tasks|settings|bind\/confirm|login|register|forgot-password|reset-password|auth\/oauth\/complete|membership|onboarding|me)(\/|$)/`，确保构建/生产模式下直接打开或 302 跳转至 `/forgot-password`、`/reset-password#token=...`、`/auth/oauth/complete#code=...` 均返回 `dist/index.html`。
- **`identity-routes.ts` 浏览器 `Origin` 白名单（L83-101）**：在既有 `/register`、`/login`、`/refresh`、`/logout` 基础上，新增 `/im/v1/auth/oauth/exchange`、`/im/v1/me/password` 与 `/^\/im\/v1\/me\/oauth\/(google|github)\/start$/`（浏览器模式必带 `X-IM-Session: browser` + 许可 `Origin`）。

#### 公开认证接口

| 方法与路径 | 用途 | 关键请求 / 响应、校验与限流 |
|---|---|---|
| `GET /im/v1/auth/config` | 能力发现 | 返回 `{ registration_mode, email_enabled, email_verification_required, password_reset_mode, oauth_providers }` |
| `POST /im/v1/auth/email-code/send` | 发送注册/找回 6 位验证码 | `{ purpose: 'register'\|'password_reset', email, invite_code?, locale? }`；邮箱统一 `trim().toLowerCase()`（<=254 字符）；`email_enabled=false` 返回 `403 email_auth_disabled`；`purpose='register'` 时若 `closed` 返回 `403 registration_closed`、若 `invite` 先只读校验 `invite_code` 有效（不消费）、若邮箱已存在返回 `409 email_already_exists`；`password_reset` 对未注册或未验证邮箱返回中性 `{ ok: true, cooldown_seconds: 60 }` 防枚举；重发立即作废同 `(purpose, email)` 未消费旧码；限流：同 IP `10/900s`、同 `(purpose, email)` `1/60s` + `5/3600s`、全局 `200/3600s` |
| `POST /im/v1/auth/register` | 注册（兼容既有字段） | `{ username?, email?, email_code?, invite_code?, password, display_name?, locale? }`；`display_name` 可选（缺省回退 `username`）；`email_enabled=true` 时 `email`+`email_code` 必填且 `username` 可省略（自动清洗去重生成）；`invite` 模式下原子消费 `invite_code`；`closed` 返回 `403 registration_closed` |
| `POST /im/v1/auth/login` | 登录（兼容 `username` 与 `identifier`） | 接受 `{ username }` 或 `{ identifier }`（长度上限提升至 **254 字符**）+ `{ password }`；按 `username` 或 `lower(email)` 查找，无密码账号仍执行 dummy bcrypt 后统一返回 401 |
| `POST /im/v1/auth/password-reset/confirm` | 邮箱验证码重置密码 | `{ email, code, new_password }`；来源限流 `20/900s` + 单码最多 5 次失败即失效；校验通过后更新密码 + `auth_epoch+1` + 吊销旧会话 + `closeUser` + 异步发安全提醒邮件 |
| `POST /im/v1/auth/password-reset/link/inspect` | 检查一次性重置链接有效性 | `{ token }`；来源限流 `30/300s` → `{ valid: true, username, display_name, expires_at }` 或 `404/410` |
| `POST /im/v1/auth/password-reset/link/confirm` | 一次性重置链接设新密码 | `{ token, new_password }`；来源限流 `20/900s` → 消费链接 + 更新密码 + `auth_epoch+1` + 吊销旧会话 + `closeUser` |
| `GET /im/v1/auth/oauth/:provider/start` | 启动 OAuth 登录 | query: `client=web\|ios`, `return_to?`, `invite_code?`, `locale?`；来源限流 `30/300s`；清洗 `return_to`、写 `auth_oauth_states`（Web 同步种端口隔离 `oauthNonceCookieName(publicUrl)` `HttpOnly; SameSite=Lax; Max-Age=600; Path=/im/v1/auth/oauth`），302 跳转 Google/GitHub |
| `GET /im/v1/auth/oauth/:provider/callback` | OAuth 提供商回调 | 校验并消费 `state`（Web 核对端口隔离 nonce Cookie）→ `arctic` 换取资料并校验已验证主邮箱 → 执行登录/注册或绑定，按下方回调契约 302 回跳 |
| `POST /im/v1/auth/oauth/exchange` | 用一次性短码换取会话 | `{ code, client: 'web'\|'ios' }`；来源限流 `30/300s`；强制校验 `exchange.client_type === client` 且 `web` 必须带 `X-IM-Session: browser` + 许可 `Origin`（走 `respond()` 种稳定 Cookie，不返回明文 `refresh_token`），`ios` 必须非浏览器模式（返回 JSON `{ access_token, refresh_token, user, is_new_user, return_to }`） |

#### OAuth 回调重定向契约（覆盖 `login` / `link` 与全部成功/错误分支）

| 场景 | Web 重定向目标 | iOS 重定向目标 |
|---|---|---|
| `intent='login'` 成功 | `${publicUrl}/auth/oauth/complete#code=<30s-code>` | `crewden://auth/callback?code=<30s-code>` |
| `intent='login'` 失败（错误码：`oauth_cancelled`、`oauth_state_invalid`、`provider_error`、`missing_verified_email`、`email_unverified_conflict`、`registration_closed`、`invite_code_required`、`invite_code_invalid`） | `${publicUrl}/auth/oauth/complete#error=<code>&provider=<provider>&return_to=<encoded>`（SPA 解析后跳回 `/login` 或 `/register` 并展示本地化错误，保留安全 `return_to`） | `crewden://auth/callback?error=<code>&provider=<provider>` |
| `intent='link'` 成功 | `${publicUrl}/settings/account?oauth_linked=<provider>` | `crewden://auth/link?status=ok&provider=<provider>` |
| `intent='link'` 失败（错误码：`oauth_cancelled`、`oauth_already_linked`、`oauth_state_invalid`、`provider_error`） | `${publicUrl}/settings/account?oauth_error=<code>&provider=<provider>` | `crewden://auth/link?error=<code>&provider=<provider>` |

#### 已登录用户账号安全接口（走标准 Bearer 鉴权）

| 方法与路径 | 用途 | 关键行为 |
|---|---|---|
| `GET /im/v1/me/security` | 查看账号安全状态 | 返回 `{ email, email_verified, has_password, oauth_providers: [{ provider, provider_email, created_at }], available_oauth_providers, email_enabled }` |
| `POST /im/v1/me/password` | 修改密码 / 首次设置密码 | `{ current_password?, new_password }`；已有密码时必校验 `current_password`；成功后 `auth_epoch+1` + 吊销旧会话 + `closeUser` + 签发新会话，并将 `request.headers.authorization` 更新为新 `access_token` 通过 `onSend` 复鉴权；Web 带 `X-IM-Session: browser` + `credentials: "include"` + 许可 `Origin` 经 `respond()` 换发新 Cookie 并更新 `authStore`，iOS 在 `Session.changePassword()` 内原子 `install(pair)` |
| `POST /im/v1/me/email/send-code` | 发送绑定/换绑邮箱验证码 | `{ email, locale? }`；`email_enabled=false` 拒绝；校验未被他人占用 + 限流（IP `10/900s`、`(user, email)` `1/60s` + `5/3600s`）+ 作废同组合旧码后发送 `bind_email` 验证码 |
| `POST /im/v1/me/email/confirm` | 确认绑定/换绑邮箱 | `{ email, code }`；核验后原子更新 `users.email` 与 `email_verified_at` |
| `POST /im/v1/me/oauth/:provider/start` | 发起绑定 Google/GitHub | `{ client: 'web'\|'ios', return_to? }`；Web 调用必带 `X-IM-Session: browser` + `credentials: "include"`，返回 `{ authorize_url }` 并同步种端口隔离 `im_oauth_nonce` Cookie |
| `DELETE /im/v1/me/oauth/:provider` | 解绑 Google/GitHub | 事务内核对解绑后是否仍具备 `password_hash` 或其他 OAuth 绑定；若为最后一种方式返回 `409 last_auth_method` |

#### 公司管理员接口与运维 CLI（严格校验 `requireCompanyAdmin`）

| 入口 | 用途 | 关键行为 |
|---|---|---|
| `POST /im/v1/company/members/:user_id/password-reset-link` | 管理员为成员生成一次性重置链接 | 校验目标满足 `isHumanAccount` 且 `membership_status IN ('active','pending')`（`none`/虚拟身份返回 `404`，`suspended` 返回 `409`）；返回 `{ reset_url, expires_at }`（15 分钟有效、单次消费，管理员不接触明文密码） |
| `GET /im/v1/company/invites` | 查看邀请码列表 | 返回全部邀请码 `{ id, code, invite_url, note, max_uses, use_count, expires_at, revoked_at, created_at, status }` |
| `POST /im/v1/company/invites` | 创建邀请码 | `{ note?, max_uses?, expires_in_hours? }` → 生成高可读随机码与 `${publicUrl}/register?invite=<code>` |
| `POST /im/v1/company/invites/:invite_id/revoke` | 撤销邀请码 | 设置 `revoked_at = now()`，立即失效 |
| `pnpm im create-reset-link --username <name>` / `--email <email>` | 服务器本机运维 CLI（`apps/im-server/src/main.ts`） | 按 `--username` 或 `--email` 查找本实例真人账号并输出 15 分钟一次性重置链接（仅运维文档记载，绝不出现在用户 UI） |

### 4. 主流程时序图（Google/GitHub OAuth 跨端登录 & 账号安全关联）

以下时序图说明 Web 与原生 iOS 如何复用同一套服务端 OAuth 链路，并在不向 URL 暴露长效令牌的前提下完成安全关联与会话签发。

```mermaid
sequenceDiagram
  actor U as 用户 (Web / iPhone)
  participant C as Web SPA / iOS App
  participant IM as IM Server (oauth.ts + identity.ts)
  participant P as Google / GitHub

  C->>IM: GET /im/v1/auth/config
  IM-->>C: { registration_mode, oauth_providers, email_enabled, password_reset_mode }
  U->>C: 点击 Google / GitHub 登录（邀请模式注册页先本地校验邀请码非空）
  C->>IM: GET /im/v1/auth/oauth/:provider/start?client=web|ios&invite_code=...
  IM->>IM: 清洗 return_to，写 auth_oauth_states（Web 种端口隔离 HttpOnly Lax nonce Cookie）
  IM-->>C: 302 跳转至 Provider 授权页
  U->>P: 确认授权
  P-->>IM: GET /im/v1/auth/oauth/:provider/callback?code=...&state=...
  IM->>IM: 校验并消费 state (+ Web nonce Cookie)
  IM->>P: arctic 换取 token 并校验已验证主邮箱 (Google email_verified / GitHub verified email)
  alt 已绑定 (provider, provider_user_id)
    IM->>IM: 直接定位既有账号
  else 站内存在同邮箱且 email_verified_at 非空
    IM->>IM: 安全写入 user_oauth_accounts 自动关联
  else 站内存在同邮箱但未验证
    IM-->>C: 302 附错误码 email_unverified_conflict（拒绝静默合并）
  else 新用户
    IM->>IM: 检查 registration_mode（invite 时原子消费邀请码）并创建无密码真人账号
  end
  IM->>IM: 签发 30s 一次性短码写入 auth_oauth_exchanges
  IM-->>C: Web: 302 /auth/oauth/complete#code=... / iOS: 302 crewden://auth/callback?code=...
  C->>IM: POST /im/v1/auth/oauth/exchange { code, client } (校验 client_type 强绑定)
  IM-->>C: Web: Set-Cookie(HttpOnly Strict) + access_token / iOS: access+refresh JSON
```

### 5. Web 与 iOS 界面组织与交互约定（沿用现有设计系统，跳过独立 HTML 原型）

所有新增界面均直接复用既有设计语言，无待通过独立原型拍板的未知布局决定，按原型边界规则跳过冗余 `prototype.html` 与 iOS HTML 原型，以下明确各入口的信息层级与交互约束：

| 产品入口 | 现有基线 | 本次增量组织与交互约束 |
|---|---|---|
| Web `/login`（`login-page.tsx`） | `AuthPageFrame` + 用户名/密码表单 + 底部注册链接 | 表单顶部按 `oauth_providers` 展示 Google/GitHub 按钮（含品牌图标、全宽清晰边框）+ 分隔线「或」；账号输入框支持最长 254 字符，标题显示「邮箱或用户名」；密码行右侧放置次级链接「忘记密码」；`registration_mode === 'closed'` 时隐藏底部注册引导；`invite` 模式下老用户可直接点击 Google/GitHub 登录，若为新账号回跳提示并导向带邀请码的注册页。 |
| Web `/register`（`register-page.tsx`） | `AuthPageFrame` + 用户名/显示名/密码 | `closed` 模式直接展示“当前实例已关闭公开注册”与返回登录入口；否则顶部展示 OAuth 快捷注册（`invite` 模式下先本地校验邀请码非空再跳转）；`invite` 模式置顶展示邀请码输入框（从 `?invite=` URL 自动预填，并在 OAuth 注册与切换入口时保留）；`email_enabled=true` 时以「邮箱 + 发送验证码（60s 倒计时）+ 6 位验证码 + 密码 + 可选显示名」组织；`email_enabled=false` 时保持原用户名+可选显示名+密码表单。 |
| Web `/forgot-password` 与 `/reset-password` | 复用 `AuthPageFrame` | `/forgot-password`：若 `password_reset_mode === 'email'`，两步式（输入邮箱发送验证码 → 输入 6 位码与新密码确认，对未注册邮箱保持中性提示）；若 `'admin'`，按当前界面语言清晰说明实例未开启邮件找回、请联系管理员重置密码并提供返回登录按钮，**绝不出现任何 CLI 命令**。`/reset-password`：从 `#token=` 读取一次性链接令牌，先校验有效性并展示目标账号，再让用户设新密码，失效/已用给出清晰提示。 |
| Web `/settings/account`（`account-page.tsx`） | `settings-card` 个人资料 + 空间资格卡片 | 在个人资料 `<form>` **外部**新增独立「登录与安全」`settings-card`（读取失败与重试独立于个人资料与空间区域）：分三行清晰分组——① 邮箱（显示已验证/未绑定状态 + `email_enabled` 时支持展开验证码绑定/换绑）、② 密码（已有密码显示「修改密码」；纯 OAuth 账号显示「设置登录密码」，提交走浏览器模式刷新 Cookie 与内存令牌）、③ 第三方账号（按 `available_oauth_providers` 列出 Google / GitHub 绑定或解绑按钮，解绑最后一个登录方式时禁用或给出明确提示）。 |
| Web `/settings/company`（`company-members-page.tsx`） | 成员目录表 + 批准/停用操作 | `active`/`pending` 成员操作区新增「重置密码链接」按钮，点击弹窗展示新生成的 15 分钟一次性链接与一键复制按钮（不展示也不输入任何密码）；同页新增「注册邀请码」管理卡片（创建弹窗可填备注/次数上限/有效期，列表展示邀请码、状态、已用/上限、一键复制邀请链接与撤销按钮；当前模式非 `invite` 时附简短状态提示说明切至邀请码模式后生效）。 |
| iOS `AuthView.swift` / `SettingsAccountView` / `SettingsCompanyView` | 原生 SwiftUI `AuthView`、表单与 `List` | `AuthView` 启动与改服务地址时拉取 `/im/v1/auth/config`（改地址后发起 OAuth 登录前先复用 `AppModel` 分区切换与清理逻辑）；注册页显示名改为可选、登录标识支持 254 字符邮箱；按能力展示 Google/GitHub 按钮（走 `ASWebAuthenticationSession` + `crewden://`）、邀请码行、邮箱验证码注册行与「忘记密码」Sheet（无邮件时仅按当前语言提示联系管理员）；`SettingsAccountView` 补充登录与安全分区（走 `Session.changePassword` 改密/设密、邮箱绑定、Google/GitHub 绑定/解绑）；`SettingsCompanyView` 管理员视图补充成员一次性重置链接复制与邀请码管理。 |

## 五端对齐矩阵

| 端 | 同步方式 | 本次实现与对齐策略 |
|---|---|---|
| Web | shared | `src/IM/frontend` 桌面端与窄屏移动端完整支持能力发现、Google/GitHub OAuth、邮箱验证码注册与找回、邀请码注册与管理、账号安全设置与管理员重置链接，复用统一设计语言与浏览器稳定 HttpOnly Cookie 会话。 |
| Desktop (macOS) | shared | macOS 桌面客户端直接加载同一 Web IM 前端并在认证页保留 `DesktopServerBar` 切服能力，无需额外壳层改动。 |
| Desktop (Windows) | shared | Windows 桌面客户端直接加载同一 Web IM 前端并在认证页保留 `DesktopServerBar` 切服能力，无需额外壳层改动。 |
| iOS | native-sync | `src/IM/ios` 通过 `GET /im/v1/auth/config` 驱动登录/注册/找回密码 UI，Google/GitHub 走系统 `ASWebAuthenticationSession` + `crewden://` 回调与 `POST /im/v1/auth/oauth/exchange`，`SettingsAccountView` 与 `SettingsCompanyView` 同步支持改密不断线、邮箱绑定、OAuth 绑定解绑、管理员重置链接与邀请码管理。 |
| Node (macOS / Windows / Linux) | platform-exempt | Node 执行节点与 Gateway 中继协议不涉及人类账号登录交互；IM 服务端本机 CLI（`apps/im-server/src/main.ts`）新增 `pnpm im create-reset-link --username <name> \| --email <email>` 供运维兜底，仅记录在运维文档，不暴露给普通用户界面。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码与契约一致性审查 | 后端认证底座（真人谓词 6 处替换、OAuth 防 CSRF 与未验证邮箱防劫持、`exchange` 强绑定、改密 `onSend` 与会话轮换、SPA 回退白名单、`db.ts` 索引迁移顺序、HMAC 验证码、原子邀请码、管理员租户边界、限流与 CLI 重置）、Web/iOS 实现与 delta-spec 归并是否准确无遗漏？ | `change-code-review`（M1/M2 完成后及交付前） | 审阅 diff、核对安全边界、运行后端 Vitest（含旧库升级测试）、前端 Vitest/build、iOS `build.sh test` 与 `./scripts/docs-check` |
| 编组 2：Web 真实产品旅程与前端体验审查 | 官网完整模式与零配置自部署降级模式在桌面/窄屏 Web 上的登录、Google/GitHub OAuth（隔离 Mock Provider 全链路）、邮箱验证码注册、邀请码准入、忘记密码（邮件重置 + 管理员一次性重置链接 + 无邮件端侧提示）、账号安全设置（含改密不断线）是否真实可用、清晰易懂且无误导？ | `product-journey-review` + `frontend-experience-review`（M1 完成后共享同一隔离 `auth-e2e-server.mjs` 栈） | 启动 `scripts/auth-e2e-server.mjs`（分别以 `--mode full`、`--mode invite`、`--mode minimal`）通过真实浏览器操作并保留关键状态截图证据 |
| 编组 3：原生 iOS 平台认证集成与轻量原生体验审查 | 原生 iPhone 客户端的动态能力渲染、邮箱注册验证、邀请码、忘记密码（含无邮件仅提示联系管理员）、账号安全设置（含改密不断线）、`ASWebAuthenticationSession` OAuth 回调与取消恢复，以及新增表单的布局密度、键盘避让与 VoiceOver 标签是否在 iOS 模拟器真实跑通？ | `product-journey-review`（M2 完成后，连接同一隔离 `auth-e2e-server.mjs` 栈） | 运行 `./src/IM/ios/scripts/build.sh test` 及 iOS 模拟器实测（不重复 Web 共享后端矩阵，聚焦 iOS 布局、键盘、VoiceOver、系统浏览器回调与 Keychain 会话交接） |

## 契约层增量 (delta-spec)

- **IM — Auth and Tenancy**：目标 [docs/specs/im/auth-tenancy.md](../../specs/im/auth-tenancy.md)，delta 见 [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)（修改既有会话、Web 认证入口、公司准入与管理边界、Web 账号设置四条契约，新增实例能力发现、注册策略与邀请码、Google/GitHub 登录与安全关联、忘记密码与管理员/运维重置链接四条契约）。
- **IM — iOS Client**：目标 [docs/specs/im/ios-client.md](../../specs/im/ios-client.md)，delta 见 [specs/im/ios-client.md](specs/im/ios-client.md)（新增一条原生 iOS 同步支持第三方登录、邮箱验证、邀请码、忘记密码与账号安全设置的端侧契约）。
- **IM — 包入口索引**：目标 [docs/specs/im/spec.md](../../specs/im/spec.md)，delta 见 [specs/im/spec.md](specs/im/spec.md)（归并时同步 `Canonical Areas` 中 `auth-tenancy.md` 与 `ios-client.md` 的摘要与 Requirement 计数）。
- **Gateway / PA / Channels**：`no spec delta`（本 unit 不改变 Gateway 中继协议、节点设备认证、PA 路由或外部通道行为）。

## 风险与回退

1. **OAuth 回调地址与公网代理一致性**：生产环境通过 Cloudflare Tunnel 暴露 `https://im.nanoim.win`，回调 URI 严格从 `IM_PUBLIC_URL` 构造，避免从不受信任的 `Host` 头拼接导致回调劫持；`return_to` 经服务端相对路径白名单清洗。
2. **邮件滥用与配额风险**：`POST /im/v1/auth/email-code/send` 与 `POST /im/v1/me/email/send-code` 在发信前即按 `email_enabled` / `registration_mode` / 只读 `invite_code` 拦截，并叠加邮箱冷却（60s）、单邮箱小时上限（5次）、单 IP 15 分钟上限（10次）与全局小时上限（200次），确保开放注册下不会被刷爆 Resend 免费额度。
3. **无密码用户误操作锁死**：`DELETE /im/v1/me/oauth/:provider` 在事务内强制校验剩余登录方式，杜绝删掉最后一个登录方式。
4. **回滚方案**：数据库迁移纯增量且向后兼容（`users.email` 可空、`IM_REGISTRATION_MODE` 默认 `open`、`IM_MAILER_PROVIDER` 默认 `none`、未配 OAuth 环境变量时不暴露按钮）。若生产上线第三方登录或发信出现外部异常，只需移除对应环境变量并重启 IM 即可立即无损降级回基础账号密码模式，不丢任何账号数据。

## 一次性部署迁移

无一次性数据迁移。SQLite 表结构变更均为向后兼容增量，由 `apps/im-server/src/db.ts` 在启动时经 `schema_migrations`（`auth-phase1-v1`）幂等执行（先补 `users.email`/`email_verified_at` 列再建 `users_email_unique` 索引），存量无邮箱账号与会话保持完全可用。上线公网官网的 Resend 发信与 Google/GitHub 登录时，按运维文档在生产环境变量中填入发信域名、轮换后的 Resend API Key 与 Google/GitHub OAuth 凭证即可，不把任何密钥写入仓库。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离验收栈（含内置 IM + 本地 Mock OAuth Provider + 捕获 Mailer 控制接口） | `kill "$(cat <tmp>/auth-e2e.pid)"`（停止后核对 `<im-port>` 与 `<oauth-port>` 已释放） | 先构建：`pnpm --filter @nano/im-server build && npm --prefix src/IM/frontend run build`；再按需选择模式（`full` \| `invite` \| `closed` \| `minimal`）启动：`node apps/im-server/scripts/auth-e2e-server.mjs --mode full --port <im-port> --mock-oauth-port <oauth-port> --db <tmp>/im.sqlite3 --pid-file <tmp>/auth-e2e.pid` | `curl -sf http://127.0.0.1:<im-port>/im/v1/auth/config` 返回 JSON 200 且 `curl -sf http://127.0.0.1:<oauth-port>/__mock_oauth/health` 返回 200 |
| 隔离裸 IM 服务端（仅核验零配置生产入口 `main.js serve` 与 `create-reset-link` CLI） | `kill <pid>` | `IM_PUBLIC_URL=http://127.0.0.1:<im-port> IM_DB_PATH=<tmp>/im.sqlite3 IM_JWT_SECRET=<test-secret-32chars> node apps/im-server/lib/main.js serve --host 127.0.0.1 --port <im-port>` | `curl -sf http://127.0.0.1:<im-port>/im/v1/auth/config` 返回 `email_enabled: false, password_reset_mode: "admin", oauth_providers: []` |
| 原生 iOS 客户端（仅 M2） | `xcrun simctl terminate <UDID> <bundle-id>` | `NANO_IOS_SIMULATOR_ID=<UDID> ./src/IM/ios/scripts/build.sh test`；模拟器 UI 实测时以 `NANO_IM_BASE_URL=http://127.0.0.1:<im-port>` 连接上述隔离验收栈 | 模拟器测试通过且 App 登录页成功加载隔离服务的 `/im/v1/auth/config` |

**隔离测试控制接口（仅存在于 `scripts/auth-e2e-server.mjs` 的 `<oauth-port>`，不进入生产 `main.js`）**：
- 切换 Mock Google/GitHub 返回身份或错误分支：`curl -X POST http://127.0.0.1:<oauth-port>/__mock_oauth/persona -H 'Content-Type: application/json' -d '{"provider":"google","provider_user_id":"g_1","email":"alice@example.com","email_verified":true,"name":"Alice"}'`（支持 `cancel: true` / `email_verified: false` / `missing_email: true`）。
- 读取捕获邮件（提取 6 位注册/重置验证码与安全提醒正文）：`curl -sf "http://127.0.0.1:<oauth-port>/__test_mail/messages?email=alice@example.com"`；清空：`curl -X DELETE http://127.0.0.1:<oauth-port>/__test_mail/messages`。

**Review 驱动方式**：
- M1：运行后端 Vitest（覆盖能力发现、旧库迁移升级、邀请码、Mock OAuth 安全关联与防劫持、`exchange` 强绑定、改密 `onSend` 与会话轮换、内存 Mailer 注册验证/重置、管理员/CLI 重置链接、账号安全与 6 处真人谓词回归）、前端 Vitest + 生产构建；随后使用 `scripts/auth-e2e-server.mjs`（`full`、`invite`、`minimal`）与 `main.js serve` + `create-reset-link` CLI 通过真实浏览器核验桌面与窄屏完整旅程并留存截图证据。
- M2：在 M1 稳定基础上运行 `./src/IM/ios/scripts/build.sh test`，并在专用 iOS 模拟器连 `scripts/auth-e2e-server.mjs` 实测 Google/GitHub `ASWebAuthenticationSession` 回跳与取消、邮箱验证码注册、邀请码、忘记密码（含无邮件仅提示联系管理员）与账号安全设置（含改密不断线）。

**验收前置**：
- 隔离环境通过 `scripts/auth-e2e-server.mjs` 提供本地 Mock OAuth Provider 与捕获 Mailer，**不依赖**外部 Google/GitHub 生产密钥或真实外发邮件；
- M2 需本机可用 Xcode 26.4.1+ 与可用 iOS 模拟器（通过 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl list devices available` 检查）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | IM 服务端现代认证底座与 Web 完整体验 | 无 | — | `apps/im-server/`（`package.json`、`src/schema.sql`、`src/db.ts`、`src/context.ts`、`src/auth-config.ts`、`src/mailer.ts`、`src/oauth.ts`、`src/identity.ts`、`src/identity-routes.ts`、`src/server.ts`、`src/main.ts`、`src/contacts.ts`、`src/work.ts`、`scripts/auth-e2e-server.mjs`、tests）、`src/IM/frontend/`（`router.tsx`、`features/auth/*`、`features/settings/account/*`、`features/settings/company/*`、`i18n/*`、tests）、`docs/operations/` | `[reviewer]` 1. 官网完整模式与零配置自部署模式在 Web 桌面/窄屏下按实例配置正确展示入口，直接打开/刷新 `/forgot-password`、`/reset-password#token=...`、`/auth/oauth/complete` 均无 404，零配置忘记密码仅提示联系管理员且无任何 CLI 文案；2. 开放/邀请码/关闭三种注册策略及管理员邀请码创建、复制、撤销、过期/用尽拒绝全部按预期生效；3. Google/GitHub 登录（含首次注册、已验证邮箱自动关联、未验证邮箱防劫持、缺少已验证邮箱拒绝、取消/冲突回跳与邀请码校验）在 Web 端跑通；4. 邮箱+密码 6 位验证码注册、邮箱/用户名双标识登录（支持最长 254 字符且不发信）、存量无邮箱账号兼容跑通；5. 邮箱 6 位码忘记密码（中性防枚举 + 旧会话全踢 + 安全通知）与管理员后台（严格限定本公司 `active`/`pending` 真人成员）/本机 CLI 一次性重置链接（15 分钟、单次、不接触明文密码）跑通；6. 账号设置页修改密码（当前设备保持登录、其他设备失效）、无密码账号首次设密、邮箱绑定/换绑、Google/GitHub 绑定与防解绑最后登录方式跑通，且无密码 OAuth 账号在联系人、公司成员与实时 Work 中完全正常。<br>`[worker]` 1. 新增运行时依赖仅限 `arctic` 与 `nodemailer`（开发类型依赖允许 `@types/nodemailer`），`pnpm --filter @nano/im-server typecheck && pnpm --filter @nano/im-server test`（含 pre-`auth-phase1-v1` 存量 SQLite 库升级回归）与 `npm --prefix src/IM/frontend run test && npm --prefix src/IM/frontend run build` 全绿；2. `tests/contract/test_runtime_dependency_contract.py` 全绿；3. 通过 `scripts/auth-e2e-server.mjs` 与 `main.js serve` 保留 Web 桌面与窄屏关键状态截图及 CLI 验收证据。 |
| M2 | 原生 iOS 客户端 Phase 1 对齐与跨端验证 | M1 | — | `src/IM/ios/Config/Debug.plist`、`Release.plist`、`src/IM/ios/NanoIM/Client/*`、`App/NanoIMApp.swift`、`Features/Auth/AuthView.swift`、`Features/Me/MeView.swift`、`Features/Me/SettingsCompanyView.swift`、`src/IM/ios/Tests/*` | `[reviewer]` 1. 原生 iPhone 客户端按服务端能力动态呈现登录、注册（显示名可选、登录支持 254 字符邮箱）与找回入口，零配置自部署下忘记密码按当前界面语言仅提示联系管理员且无 CLI 文案；2. 官网通过 Google/GitHub 创建的无密码账号及新用户可在 iPhone 通过系统 `ASWebAuthenticationSession` 完成授权并安全返回 App 建立持久会话（切换服务地址后先完成旧分区清理），取消或失败可重试；3. iPhone 同步跑通邮箱 6 位验证码注册、邀请码注册、邮箱/用户名登录、邮箱验证码忘记密码，以及账号安全设置（改密不断线、设密、邮箱绑定、第三方绑定/防锁死解绑）与管理员邀请码/重置链接复制，表单密度、键盘避让与 VoiceOver 标签可用。<br>`[worker]` 1. `Debug.plist` 与 `Release.plist` 均正确注册 `crewden` URL Scheme，不引入第三方 iOS OAuth SDK；2. `./src/IM/ios/scripts/build.sh build` 与 `NANO_IOS_SIMULATOR_ID=<UDID> ./src/IM/ios/scripts/build.sh test` 全绿；3. 在专用 iOS 模拟器连接 `scripts/auth-e2e-server.mjs` 完成受影响认证、改密与 OAuth 回跳流程实测并留存证据。 |
