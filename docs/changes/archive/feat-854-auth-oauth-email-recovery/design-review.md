# Design Review Report: feat-854-auth-oauth-email-recovery

## Round 1

### Metadata

- **reviewer_target**: Independent Gate 2 `change-design-reviewer` (subagent `59c058dd-2e9a-455f-a94c-65a54c85789b`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，全量覆盖冻结文档（`spec.md`、`design.md`、`specs/im/auth-tenancy.md`、`specs/im/ios-client.md`、`specs/im/spec.md`、`milestones/M1`、`milestones/M2`）并与真实代码组装入口核对。
- **started_at**: `2026-12-02T21:12:23+09:00`
- **completed_at**: `2026-12-02T21:18:05+09:00`
- **duration**: `5m 42s`

### Verdict

**Issues Found** (`3 CRITICAL` / `4 WARNING` / `3 Recommendations`)

### Coverage 与证据

1. **现状断言核对（真实产品组装入口）**
   - `password_hash IS NOT NULL` 历史假设：通过 `rg -n "password_hash" apps/im-server/src/ src/IM/` 与 `rg -n "(FROM|JOIN)\s+users\b" apps/im-server/src/` 独立核实，全仓确实恰有 6 处将 `password_hash IS NOT NULL` 等价为真人账号（`identity.ts:300, 534, 557`、`identity-routes.ts:214`、`contacts.ts:20`、`work.ts:136`），断言准确。
   - `pnpm im` CLI 入口：核实根 `package.json:16` 已定义 `"im": "node apps/im-server/lib/main.js"`，`apps/im-server/src/main.ts` 现有 `init-admin` / `enroll-device` 模式可直接扩展 `create-reset-link`。
   - iOS 配置与代码：核实 `src/IM/ios/NanoIM.xcodeproj/project.pbxproj:208, 228` 使用 `Config/Debug.plist` 与 `Config/Release.plist`（`GENERATE_INFOPLIST_FILE = NO`），`Debug.plist:23-40` 已允许 `127.0.0.1`/`localhost` 本地明文 HTTP；但发现 `AuthView.swift:22` 当前强制要求注册时 `displayName` 非空、`Session.swift:19-20, 261` 的令牌读写与 `install()` 为 actor 私有。
   - IM 服务端装配与路由钩子：核实 `apps/im-server/src/server.ts` 发现两处关键未覆盖落点——`onSend` 复鉴权门禁（`server.ts:148-156`）与 SPA 静态回退正则白名单（`server.ts:335-338`）；同时核实 `apps/im-server/src/db.ts:24` 先执行 `schema.sql` 再执行 `schema_migrations`（L42-138），存在存量库升级崩溃风险；核实 `identity-routes.ts:83-101, 116` 与 `auth-form-feedback.ts:36` 存在 Origin 白名单缺漏及登录标识 64 字符上限限制。

2. **设计决定与架构判断**
   - **模块职责与依赖方向**：`apps/im-server` 继续作为唯一账号、会话与空间权限权威；新增 `auth-config.ts`、`mailer.ts`、`oauth.ts` 三个薄模块，由 `identity-routes.ts` 编排并统一汇入 `identity.ts` 的 `issuePair` / `refreshBrowser` / `auth_epoch` / `rateLimit` / `passwordWork` 总线，不引入重型外部 Auth 框架接管用户表或会话层，不触碰 Node/PA/Channels/DSH 边界，符合 [SPEC.md](../../../SPEC.md) 与 [test_runtime_dependency_contract.py](../../../tests/contract/test_runtime_dependency_contract.py)。
   - **复用 vs 新增机制**：复用既有 `Identity` 会话/限流/`worker_threads` 密码计算、`/bind/confirm#token=...` 的 URL fragment 一次性令牌模式、Web `AuthPageFrame`/`settings-card`/`company-directory` 与 iOS `Session`/`ChatStorageController` 分区隔离合理；仅新增 `arctic`（纯协议 OAuth 库）与 `nodemailer`（SMTP 传输），Resend 直走内置 `fetch`，维护代价可控。
   - **安全与数据流闭环**：发现 3 处阻断级缺陷（`R1-C1`、`R1-C2`、`R1-C3`）与 3 处重要边界缺口（`R1-W1`、`R1-W2`、`R1-W3`），分别涉及改密会话轮换被 `onSend` 打回 401、SPA 回退 404、Runbook 隔离验收无法驱动 Mock OAuth/捕获 Mailer、OAuth `intent='link'` 与 `exchange` 绑定边界、发信/限流/长度上限以及管理员重置目标租户边界与旧库迁移顺序。

3. **用户约束核对**
   - 已核对 `spec.md` 全部用户原话与澄清（Q1–Q5）：Phase 1 边界清晰（Turnstile、飞书/OIDC、Sign in with Apple、细粒度多设备会话管理均明确排在非目标）；无发信服务时端侧仅提示联系管理员且绝不暴露 CLI 指令的要求已贯穿 `spec.md`、`design.md`、Web/iOS delta 与 M1/M2 退出标准；不将生产密钥写入仓库。
   - 存在一处与“注册时显示名可选”不完全一致的细部（`specs/im/auth-tenancy.md:13` 与 iOS `AuthView.swift:22`，归入 `R1-W4`）。

4. **Delta-Spec 审查**
   - 目标锚定准确：`specs/im/auth-tenancy.md` -> `docs/specs/im/auth-tenancy.md`（16 + 4 = 20 Requirements，3 条 `MODIFIED` 标题与 canonical 完全一致）；`specs/im/ios-client.md` -> `docs/specs/im/ios-client.md`（20 + 1 = 21 Requirements）；`specs/im/spec.md` 计数同步准确。
   - 但发现与现有 canonical 条款的冲突遗漏（`docs/specs/im/auth-tenancy.md:192` 的“不要求邀请或 Cloudflare 登录”未同步修订）、`MODIFIED` 漏留一条原 Scenario 约束及一处 iOS 中文字面量过约束（归入 `R1-W4`）。

5. **前端体验、原型边界与审查安排**
   - **原型边界判断**：本 unit 所有 Web/iOS 页面均沿用既有 `AuthPageFrame`、`settings-card`、`company-directory` 与 SwiftUI `AuthView`/`Form`/`List` 结构，无待通过静态画稿拍板的新空间范式，按 [prototype-and-runbook.md](../../../docs/development/frontend-experience.md) 跳过 `prototype.html` 与 iOS HTML 原型判断合理，不因无原型阻断。
   - **审查安排与验收前置**：三组审查分工（`change-code-review`、Web `product-journey-review + frontend-experience-review`、iOS `product-journey-review`）避免机械双端重复验证，符合 [frontend-experience.md](../../../docs/development/frontend-experience.md)；但 Runbook 未给出独立进程运行本地 Mock OAuth 与读取捕获验证码邮件的可执行驱动方式，构成验收前置缺口（`R1-C3`）。
   - **Agent Context**：本 unit 不改动注入模型的 Prompt、Skill、Tool、Memory 或历史恢复链路，确认无 Agent Context 影响。

6. **Milestone 与一次性迁移**
   - M1（IM 服务端 + Web + 运维文档）-> M2（原生 iOS）按独立可验证平台面串行拆分，无并行范围冲突，退出标准区分 `[reviewer]` 与 `[worker]`。
   - 确认无需一次性生产数据迁移与 `deployment-prompt.md`；但需修正 `db.ts` 中 `users_email_unique` 索引的创建时机（`R1-W3`）。

### 历史问题闭环

N/A（Round 1 首次审查）。

### Issues

#### CRITICAL

- **`R1-C1`**: `POST /im/v1/me/password` 改密递增 `auth_epoch` 后会被 `server.ts` `onSend` 复鉴权钩子直接拒绝为 401，且 Web/iOS 缺少同端新会话接管链路
  - **位置**: `design.md` §接口与数据流 #3 (`POST /im/v1/me/password`, L197)；真实代码 `apps/im-server/src/server.ts:148-156`、`apps/im-server/src/identity-routes.ts:83-101`、`src/IM/frontend/src/features/auth/auth-fetch.ts:36`、`src/IM/ios/NanoIM/Client/Session.swift:19-20, 261-270`
  - **证据**:
    1. `server.ts:148-156` 的 `onSend` 钩子会对所有非 `publicIdentity` 且 `statusCode < 400` 的 `/im/v1/*` 响应重新执行 `ctx.messaging.principal(req)` -> `identity.authenticateRequest(req)`，继续校验请求头中的**旧 Bearer token**。`POST /im/v1/me/password` 按设计在 handler 内执行 `auth_epoch+1` 并吊销旧会话后，旧 token 的 `epoch` 与 `sid` 均已失效，`onSend` 必然抛出 `IdentityError(401, "session revoked or expired")`。
    2. Web 端 `authFetch`（`auth-fetch.ts:36`）默认不发送 `X-IM-Session: browser` 与 `credentials: "include"`，`identity-routes.ts:83-101` 的浏览器 `Origin` 白名单也只包含 `/register`、`/login`、`/refresh`、`/logout`，未覆盖 `/im/v1/me/password`；响应返回新 `access_token` 后也未定义通过 `auth-session.ts` 刷新当前标签页内存令牌并通知同源标签页。
    3. iOS 端 `Session` actor 的 `stored`/`access`/`install()` 为私有（`Session.swift:19-20, 261`），普通 `IMClient.send()` 不会将新返回的 `TokenPair` 写入 Keychain 与内存。
  - **未修后果**: 每次改密或纯第三方账号首次设密都会在修改数据库后返回 401，新 Cookie/令牌无法生效；随后 Web `forceRefreshSession()` 与 iOS `Session.refresh()` 用旧凭据续期全部 401，直接把刚改完密码的当前设备踢出登录（iOS 还会触发 `.credentials` 清除本地聊天分区），直接违背 `specs/im/auth-tenancy.md:147`“保持当前设备继续登录，其他设备的旧会话立即失效”。

- **`R1-C2`**: `server.ts` SPA 静态回退路由白名单未覆盖新增认证页面，生产/构建模式下 OAuth 回调与重置链接将直接 404
  - **位置**: `design.md` §现状分析 (L13, L17)、§接口与数据流 #3 (L186-190)、§Runbook for Reviewer (L292)；真实代码 `apps/im-server/src/server.ts:106-123, 335-338`
  - **证据**:
    1. `server.ts:335-338` 仅对 `/`、`/about` 及匹配 `/^\/(chat|tasks|settings|bind\/confirm|login|register|membership|onboarding|me)(\/|$)/` 的 GET 请求返回 `dist/index.html`，其余路径返回 `404 {"detail":"not found"}`。
    2. `design.md` 新增 `/forgot-password`、`/reset-password`（含 `#token=...`）与 `/auth/oauth/complete`（含 `#code=...`），但只列出了 `router.tsx` 修改，未在 `server.ts` 回退白名单中放行这三条路径；同时 `server.ts:106-112` 的 `publicIdentity` 是精确匹配 `Set`，需明确带 `:provider` 参数的 `/im/v1/auth/oauth/:provider/(start|callback)` 及全部新增公开接口的匹配方式。
  - **未修后果**: 在生产部署和 Runbook 规定的 `dist` 构建服务下，Web OAuth 登录 302 回跳 `/auth/oauth/complete#code=...`、管理员/CLI 发放的 `/reset-password#token=...` 链接、以及用户直接访问/刷新 `/forgot-password` 均返回 404，核心链路不可用。

- **`R1-C3`**: 隔离验收的 Mock OAuth 与捕获 Mailer 驱动方式未在 Runbook 落地，与 `main.js serve` 启动命令脱节
  - **位置**: `design.md` §接口与数据流 #1 (L163)、§本次审查安排 (L267-268)、§Runbook for Reviewer (L290-301)；真实代码 `apps/im-server/src/main.ts:57`、`apps/im-server/src/server.ts:25-34`
  - **证据**:
    1. `design.md:163` 仅声明 `ServerOptions` 支持测试注入 `authConfig`/`mailer`/`oauthClient`（仅进程内 Vitest 可用），而 Runbook（L292）给出的隔离服务启动命令是直接运行 `node apps/im-server/lib/main.js serve ...`。
    2. `arctic` 的 Google/GitHub 客户端硬编码外部公网授权与令牌地址，`main.js serve` 既无法指向本地 Mock OAuth 服务，Runbook 也未提供启动本地 Mock OAuth Provider 或查询捕获邮件验证码的任何命令/入口，却在 M1/M2 验收标准中要求独立 reviewer 通过真实浏览器与 iOS 模拟器在隔离栈上跑通 Google/GitHub OAuth 与 6 位邮箱验证码全流程。
  - **未修后果**: 验收前置未落实，阻塞 Gate 2（见 [frontend-experience.md](../../../docs/development/frontend-experience.md)）；M1/M2 产品 reviewer 无法按 Runbook 复现 OAuth 完整跳转与邮件验证码收发，只能被迫依赖真实公网 OAuth 密钥/真实发信或跳过关键验收。建议在 M1 提供隔离测试专用启动脚本（通过 `createServer({ authConfig, mailer, oauthClient })` 启动本地 Mock OAuth + 捕获邮箱接口，绝不进入 `IM_PUBLIC_MODE=1` 生产入口），并在 Runbook 写明启动、停止、Mock 账号切换与验证码读取命令。

#### WARNING

- **`R1-W1`**: OAuth 跨端契约存在三处未闭环边界：`intent='link'` 回调路径未定义、`/oauth/exchange` 缺 `client_type` 与浏览器模式强绑定、`return_to` 缺少服务端安全校验
  - **位置**: `design.md` §决策 2 (L103-110)、§决策 3 (L114-116)、§接口与数据流 #3 (L188-190, L200)；真实代码 `apps/im-server/src/identity-routes.ts:83-101`、`apps/im-server/src/identity.ts:23-26`、`src/IM/frontend/src/features/auth/auth-fetch.ts:36`
  - **证据**:
    1. `GET /im/v1/auth/oauth/:provider/callback`（L189）只给出了 `intent='login'` 的成功跳转（Web `/auth/oauth/complete#code=...`、iOS `crewden://auth/callback?code=...`），未定义 `intent='link'`（账号设置绑定）成功与冲突失败时的 Web/iOS 回调 URL 契约，也未定义 `intent='login'` 各类失败（用户取消授权、`email_unverified_conflict`、`registration_closed`、`invite_code_required`、`missing_verified_email`、state 过期/篡改）的回跳地址与错误码映射；另外 Web 调用 `POST /im/v1/me/oauth/:provider/start` 种 `im_oauth_nonce` Cookie 需明确传 `credentials: "include"`，且 Cookie 名需效仿 `browserSessionCookieName(publicUrl)` 做端口隔离，避免多端口隔离 IM 同域覆盖。
    2. `POST /im/v1/auth/oauth/exchange`（L190）未规定强制校验 `exchange.client_type === 'web'` 必须携带 `X-IM-Session: browser` + 许可 `Origin`、`exchange.client_type === 'ios'` 必须非浏览器模式（且 `/im/v1/auth/oauth/exchange` 必须加入 `identity-routes.ts:83-101` 的 `Origin` 白名单），否则 Web 短码可被无浏览器标记请求直接换出明文 JSON `refresh_token`。
    3. `start` 接口接收 `return_to` 但未声明服务端白名单清洗规则（必须以 `/` 开头、非 `//`、不含 `\` 与 scheme），存在开放重定向风险；Google 回调亦应明确校验 `email_verified === true`（不仅限 GitHub）。
  - **未修后果**: M1（服务端/Web）与 M2（iOS）在绑定回跳与错误码解析上极易契约失配；Web 短码存在绕过 HttpOnly Cookie 边界的风险；多端口隔离环境出现 nonce 串扰。

- **`R1-W2`**: `POST /im/v1/auth/email-code/send` 未按 `registration_mode` / `email_enabled` 拦截，新接口限流与登录邮箱长度上限未闭环
  - **位置**: `design.md` §接口与数据流 #3 (L182-190)、§风险与回退 #2 (L280)；真实代码 `apps/im-server/src/identity-routes.ts:74-82, 116`、`src/IM/frontend/src/features/auth/auth-form-feedback.ts:36`
  - **证据**:
    1. `email-code/send`（L182）未明确：当 `IM_MAILER_PROVIDER=none` 时拒绝；当 `purpose='register'` 且 `registration_mode='closed'` 时返回 `403 registration_closed`；当 `purpose='register'` 且 `registration_mode='invite'` 时须先只读校验 `invite_code` 有效（不消费）才发信，否则关闭注册或邀请码实例仍会被未授权调用消耗 Resend 额度，且合法用户输错邀请码要等到收完验证码提交注册才失败。
    2. `spec.md:198` 与 `specs/im/auth-tenancy.md:220` 要求“验证码发送与校验均受冷却、尝试次数上限和来源限流约束”，但 `design.md` 仅列出 `email-code/send` 限流，未明确 `password-reset/confirm`、`password-reset/link/inspect`、`password-reset/link/confirm`、`oauth/:provider/start`、`oauth/exchange` 的来源限流，也未明确重发验证码时作废同 `(purpose, email)` 未消费旧码及全链路邮箱 `trim().toLowerCase()` 归一化。
    3. 既有 `identity-routes.ts:116` 与 `auth-form-feedback.ts:36` 将登录 `username` 上限硬编码为 64 字符，而合法邮箱最长可达 254 字符，`design.md` 未明确将登录 `identifier` 与邮箱字段上限提升至 254 字符。
  - **未修后果**: 关闭注册/邀请码模式下发信额度可被刷空；暴力尝试重置码/重置链接缺少来源级限流；多次重发可叠加有效验证码规避 5 次尝试上限；超过 64 字符的真实邮箱无法登录。

- **`R1-W3`**: 管理员生成一次性重置链接缺少目标成员租户边界约束，且 `users_email_unique` 索引在存量库升级时存在启动崩溃风险
  - **位置**: `design.md` §接口与数据流 #2 (L165-167)、#3 (L207, L211)；真实代码 `apps/im-server/src/db.ts:24, 42-138`、`apps/im-server/src/identity.ts:557`、`apps/im-server/src/identity-routes.ts:214`
  - **证据**:
    1. `POST /im/v1/company/members/:user_id/password-reset-link`（L207）未限定目标账号必须满足 `isHumanAccount` 且属于公司成员（`membership_status !== 'none'`，与 `identity.transition` L557 及成员列表 L214 一致，并应明确 `pending`/`suspended` 是否允许）。若允许管理员对 `membership_status='none'` 的纯个人空间用户生成重置链接，在公网多用户实例上将越权接管无关用户的私人账号；亦必须拒绝 `system`/`agent:*`/`shadow:*`。
    2. `apps/im-server/src/db.ts:24` 在执行 `schema_migrations`（L42-138）**之前**直接执行完整 `schema.sql`。对存量数据库，`CREATE TABLE IF NOT EXISTS users` 不会添加 `email` 列；若将 `CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users(lower(email)) WHERE email IS NOT NULL` 放在 `schema.sql` 中，旧库首次升级启动时会在运行 `auth-phase1-v1` 的 `ALTER TABLE users ADD COLUMN email TEXT` 之前即刻以 `SQLITE_ERROR: no such column: email` 崩溃。
  - **未修后果**: 多用户实例存在公司管理员越权接管私人账号的高危租户越界；任意存量开发/生产 SQLite 库在升级部署后无法启动。需在 `design.md` 明确该索引必须在 `db.ts` 完成 `ALTER TABLE users ADD COLUMN email` 之后创建，并补充旧库升级回归测试。

- **`R1-W4`**: `delta-spec` 遗漏既有 `auth-tenancy.md` 冲突条款的同步修订，且修改项漏留一条原 Scenario 约束并存在两处细部偏差
  - **位置**: `specs/im/auth-tenancy.md:13, 78`、`specs/im/ios-client.md:28`；对应规范 `docs/specs/im/auth-tenancy.md:94, 190-195`；对应代码 `src/IM/ios/NanoIM/Features/Auth/AuthView.swift:22`
  - **证据**:
    1. 既有 `docs/specs/im/auth-tenancy.md:190-192`（`Requirement: 公司成员资格由管理员批准和停用` / `Scenario: 准入与管理边界`）写有“当真人完成普通公开注册……不要求邀请或 Cloudflare 登录”。新增 `invite` 注册策略后，未同步将该条纳入 `MODIFIED Requirements` 以收窄适用条件，归并后两处条款将直接冲突。
    2. `specs/im/auth-tenancy.md:78` 改写 `Scenario: 认证入口延续当前 Web IM 设计语言` 时，遗漏了原 `docs/specs/im/auth-tenancy.md:94` 仍适用的条款：“注册时只需理解账号要求，连接电脑、接入模型和建立助手职责的说明分别在相应任务中提供。”
    3. `specs/im/auth-tenancy.md:13` 的注册请求体将 `display_name` 标为必填（未加 `?`），与 `spec.md:68, 171`“可选显示名”及邮箱注册省略 `username` 时的行为不完全一致（同时 iOS `AuthView.swift:22` 当前强制要求 `displayName` 非空，M2 需明确改为可选）。
    4. `specs/im/ios-client.md:28` 写死了中文原句 `「当前实例未开启邮件找回，请联系管理员重置密码」`，对英文界面实现构成过度字面约束，应改为按当前界面语言表达语义（与 `specs/im/auth-tenancy.md:169` 对齐）。
  - **未修后果**: 契约归并后 canonical spec 内部出现前后矛盾并静默丢失既有产品约束；iOS 英文态与可选显示名可能在验收时产生误判。

### Recommendations

- **`R1-R1`**: 明确邀请码模式下 `/login` 与 `/register` 的 OAuth 入口交互区分及管理页模式提示
  - 在 `invite` 模式下：`/register` 页点击 Google/GitHub 前可在前端本地校验邀请码非空，避免完成外部授权回跳后才报错；`/login` 页允许已注册老用户不填邀请码直接点 Google/GitHub，若回调发现为未注册账号再清晰引导前往带邀请码的注册页。`/settings/company` 的“注册邀请码”卡片在当前模式非 `invite` 时可附简短状态提示（说明切换为邀请码模式后生效），减少管理员疑惑。
- **`R1-R2`**: 补全自动生成用户名安全规则、M1 文件/依赖明细与编组 3 原生轻量体验覆盖
  - 由邮箱前缀或 OAuth 资料自动生成 `username` 时，建议明确清洗非法字符、截断至 <=64 字符并规避 `system`/`agent:`/`shadow:` 保留前缀；注意 `nodemailer` 在 TypeScript 下通常需在 `devDependencies` 添加 `@types/nodemailer`（建议在 M1 退出标准把“新增依赖仅限 `arctic` 与 `nodemailer`”精确为“新增运行时依赖仅限 `arctic` 与 `nodemailer`”）；M1 范围列表可补记 `apps/im-server/src/context.ts`；审查编组 3 建议明确附带对 iOS 新增认证/安全表单的轻量原生体验核对（布局密度、键盘遮挡、VoiceOver 可读名称）。
- **`R1-R3`**: 保持账号设置安全区与个人资料表单状态隔离，并确保 iOS 切换服务地址后 OAuth 复用分区清理逻辑
  - Web `/settings/account` 新增“登录与安全”卡片应放在个人资料 `<form>` 之外，且其独立请求失败时仅本卡片展示失败与重试、不阻断个人资料/空间/电脑区域（遵循 `auth-tenancy.md:276`）；iOS `AuthView` 在“连接设置”修改服务地址后若直接发起 OAuth 登录，应与 `AppModel.authenticate()` 保持一致，先完成旧 origin 分区清理与 `client` 切换再执行短码换取与 `install()`。


### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 核实 `apps/im-server/src/server.ts:148-156` 的 `onSend` 复鉴权钩子与 Web `auth-fetch.ts` / iOS `Session.swift` 私有写入路径确属真实阻断。已在 `design.md` §决策 5、§接口与数据流 #3 与 M1/M2 退出标准补全完整闭环：`POST /im/v1/me/password` 签发新 `auth_epoch` 会话后更新 `request.headers.authorization` 以通过 `onSend` 复核；将 `/im/v1/me/password` 加入 `identity-routes.ts` 浏览器 `Origin` 白名单；Web 经 `X-IM-Session: browser` + `credentials: "include"` 刷新 Cookie 与 `authStore`，iOS 在 `Session` actor 内新增 `changePassword()` 原子 `install(pair)`。
- **`R1-C2`**: `accepted` — 核实 `apps/im-server/src/server.ts:335-338` 的 SPA 回退正则与 `publicIdentity` 精确 `Set` 确有缺口。已在 `design.md` §接口与数据流 #3 与 M1 退出标准明确将 `/forgot-password`、`/reset-password`、`/auth/oauth/complete` 加入 SPA 回退白名单，并将 `publicIdentity` 升级为 `isPublicAuthPath(path)` 精确覆盖全部新增公开路径与参数化 OAuth 路由。
- **`R1-C3`**: `accepted` — 核实 `main.js serve` 与隔离验收需要 Mock OAuth/捕获 Mailer 驱动之间存在落差。已在 `design.md` §现状分析、§接口与数据流 #1、§Runbook for Reviewer 与 M1/M2 退出标准新增独立隔离验收脚本 `apps/im-server/scripts/auth-e2e-server.mjs`（支持 `--mode full|invite|closed|minimal`，内含本地 Mock OAuth Provider + 身份切换接口 + 捕获 Mailer 查询接口，不进入生产 `main.js`），并在 Runbook 补齐完整启停、健康检查与控制命令。
- **`R1-W1`**: `accepted` — 已在 `design.md` §决策 2 与 §接口与数据流 #3 补全 `intent='login'`/`intent='link'` 全量 Web/iOS 成功与错误回调重定向契约、`POST /im/v1/auth/oauth/exchange` 对 `client_type` 与浏览器模式/`Origin` 的强绑定、`return_to` 服务端相对路径白名单清洗、Google `email_verified === true` 显式校验、端口隔离 `oauthNonceCookieName(publicUrl)` 与 `/im/v1/me/oauth/:provider/start` 的 `credentials: "include"` 要求。
- **`R1-W2`**: `accepted` — 已在 `design.md` §决策 4 与 §接口与数据流 #3 补全 `email-code/send` 按 `email_enabled`/`registration_mode`/只读 `invite_code` 的前置拦截、同 `(purpose, email)` 重发即作废旧码、全链路邮箱 `trim().toLowerCase()` 归一化、全部新增 confirm/link/OAuth 路由来源限流，以及将登录标识与邮箱长度上限提升至 254 字符（同步至 `specs/im/auth-tenancy.md` 与 `specs/im/ios-client.md`）。
- **`R1-W3`**: `accepted` — 核实 `db.ts:24` 先于 `schema_migrations` 执行 `schema.sql` 确会导致存量库升级崩溃。已在 `design.md` §决策 6、§接口与数据流 #2/#3、§一次性部署迁移与 `specs/im/auth-tenancy.md` 明确：① `users_email_unique` 索引仅在 `db.ts` `auth-phase1-v1` 补完 `users.email` 列之后创建并补旧库升级回归测试；② 管理员重置链接严格限定目标为满足 `isHumanAccount` 且 `membership_status IN ('active','pending')` 的本公司成员（`none`/虚拟身份 404、`suspended` 409）。
- **`R1-W4`**: `accepted` — 已同步修订 `specs/im/auth-tenancy.md` 与 `specs/im/ios-client.md`：① 新增 `MODIFIED Requirement: 公司成员资格由管理员批准和停用` 收窄“开放注册不要求邀请码、邀请码模式须有效邀请码”；② 恢复 `auth-tenancy.md:94` 原句“注册时只需理解账号要求，连接电脑、接入模型和建立助手职责的说明分别在相应任务中提供”；③ 将注册 `display_name?` 明确为可选并在 `design.md` M2 同步放开 iOS `AuthView.swift` 显示名必填限制；④ 将 `specs/im/ios-client.md` 硬编码中文改为按当前界面语言表达语义。
- **`R1-R1`**: `accepted` — 已在 `design.md` §决策 7 与 §接口与数据流 #5 明确 `invite` 模式下 `/register` 与 `/login` 的 OAuth 交互区分及管理页非 `invite` 模式的简短状态提示。
- **`R1-R2`**: `accepted` — 已在 `design.md` §决策 3、§现状分析、§本次审查安排与 M1 退出标准补全自动生成 `username` 清洗与保留前缀规避规则、明确运行时依赖与 `@types/nodemailer` 开发依赖、补充 `context.ts` 至 M1 范围，并在审查编组 3 附带轻量 iOS 原生体验（布局密度、键盘避让、VoiceOver）核对。
- **`R1-R3`**: `accepted` — 已在 `design.md` §现状分析、§接口与数据流 #5 与 `specs/im/ios-client.md` 明确 Web 账号设置安全区置于个人资料 `<form>` 之外独立容错，以及 iOS 切换服务地址后先执行旧分区清理再完成 OAuth 短码换取与 `install()`。


## Round 2

### Metadata

- **reviewer_target**: Independent Gate 2 `change-design-reviewer` (subagent `59c058dd-2e9a-455f-a94c-65a54c85789b`)
- **review_mode**: `delta`
- **mode_reason**: 本轮基于 Round 1 反馈对 `design.md`、`specs/im/auth-tenancy.md`、`specs/im/ios-client.md` 进行了有界设计修订（新增 `scripts/auth-e2e-server.mjs` 隔离验收驱动、改密会话原子轮换与 `onSend` 兼容、OAuth `login`/`link` 全量回调与 `exchange` 强绑定、新接口限流与 `db.ts` 索引迁移顺序、以及一条新增的 `MODIFIED Requirement`），未改变需求边界、架构红线、原型取舍或 M1/M2 平台拆分；按复审规则执行 `delta` 审查，逐项核实全部修订与波及范围，未受影响项沿用 Round 1 证据。
- **started_at**: `2026-12-02T21:23:21+09:00`
- **completed_at**: `2026-12-02T21:24:14+09:00`
- **duration**: `53s`

### Verdict

**Approved** (`0 CRITICAL` / `0 WARNING` / `0 Recommendations`)

### Coverage 与证据

- **未受影响范围（`retained_from: Round 1`）**：
  - 全仓 6 处 `password_hash IS NOT NULL` 真人谓词取证、`pnpm im` CLI 入口、`NanoIM.xcodeproj` plist 接线与 `Debug.plist` loopback 例外、架构依赖红线与 `test_runtime_dependency_contract.py` 边界、无 Agent Context 影响、跳过独立 HTML 原型的原型边界判断、无一次性生产数据迁移、M1/M2 按平台面串行拆分，均未发生实质变化，沿用 Round 1 核实证据。
- **本轮变化与波及范围核查**：
  1. **改密会话轮换与 `server.ts` `onSend` 复鉴权闭环（`design.md` §决策 5, L189, L220）**：对照 `apps/im-server/src/server.ts:148-156` 与 `apps/im-server/src/identity.ts:111-115, 350-361` 核实：`POST /im/v1/me/password` 签发基于新 `auth_epoch` 的会话并将 `request.headers.authorization` 更新为新 `access_token` 后，`onSend` 钩子调用 `ctx.messaging.principal(req)` -> `bearer(req)` 会完整校验新令牌，既保留并发停用复核门禁又消除 401 误杀；Web 走 `X-IM-Session: browser` + `credentials: "include"` + `Origin` 白名单更新 Cookie 与 `authStore`，iOS 在 `Session` actor 内新增 `changePassword()` 原子调用 `install(pair)`，链路完整闭合。
  2. **路由公开白名单与 SPA 静态回退（`design.md` L187-189）**：核实 `isPublicAuthPath(path)` 精确放行全部公开认证路由及 `/^\/im\/v1\/auth\/oauth\/(google|github)\/(start|callback)$/`，未误放行需鉴权的 `/im/v1/auth/ws-ticket`；SPA 回退正则补齐 `forgot-password|reset-password|auth\/oauth\/complete`，且浏览器 `Origin` 白名单同步覆盖 `/im/v1/auth/oauth/exchange`、`/im/v1/me/password` 与 `/im/v1/me/oauth/(google|github)/start`。
  3. **隔离验收栈与 Runbook 落地（`design.md` L16, L169, L290-291, L311-329, L335-336）**：核实新增的 `apps/im-server/scripts/auth-e2e-server.mjs` 通过 `createServer` 注入本地 Mock OAuth 与捕获 Mailer，仅绑定隔离端口且不进入 `main.js` 生产入口；Runbook 给出了构建、启停、PID/端口清理、健康检查、Mock OAuth 身份与异常分支切换及捕获邮件读取/清空命令，并保留裸 `main.js serve` + `create-reset-link` CLI 核验路径，验收前置完整可执行。
  4. **OAuth 跨端契约、发信拦截、限流、租户边界与 `db.ts` 迁移顺序（`design.md` L104-127, L139-147, L171-235）**：核实 `login`/`link` 全量成功与失败回调 URL 映射完整（Web `intent='link'` 回跳 `/settings/account` 后由同源 SPA 发起 `hydrate()` 发送 `SameSite=Strict` Cookie 恢复会话，无跨站 Cookie 阻塞）；`exchange` 强绑定 `client_type` 与浏览器模式；`return_to` 服务端清洗、Google `email_verified === true`、端口隔离 `oauthNonceCookieName` 均明确；`email-code/send` 按 `email_enabled`/`closed`/`invite` 只读预检拦截、重发作废旧码、邮箱小写归一化、新接口来源限流、登录标识 254 字符上限均已补齐；管理员重置目标严格限定本公司 `active`/`pending` 真人成员；`users_email_unique` 索引明确置于 `db.ts` `auth-phase1-v1` 补列之后并在 M1 覆盖旧库升级回归。
  5. **Delta-Spec 校对（`specs/im/auth-tenancy.md`、`specs/im/ios-client.md`、`specs/im/spec.md`）**：逐条核对 canonical `docs/specs/im/auth-tenancy.md:94, 188-199` 与 `docs/specs/im/spec.md`——新增的 `MODIFIED Requirement: 公司成员资格由管理员批准和停用` 标题与原条款完全匹配，完整保留两条既有 Scenario 并消除与 `invite` 模式的矛盾；`auth-tenancy.md:94` 原句已恢复；`display_name?` 与 iOS 可选显示名、254 字符登录标识、语言感知无邮件提示均一致；`specs/im/spec.md` 计数（`auth-tenancy.md`: 20，`ios-client.md`: 21）准确无误。

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` §决策 5 (L130-135)、L189、L220、L281、L283 与 M1/M2 退出标准已完整闭环 `request.headers.authorization` 更新通过 `onSend`、Web 浏览器 Cookie/Origin/`authStore` 刷新与 iOS `Session.changePassword()` 原子 `install(pair)` | `closed` |
| `R1-C2` | `accepted` | `design.md` L187-188 与 M1 退出标准已补全 `server.ts` SPA 正则（含 `forgot-password\|reset-password\|auth\/oauth\/complete`）与 `isPublicAuthPath(path)` 参数化 OAuth 路由匹配 | `closed` |
| `R1-C3` | `accepted` | `design.md` L16、L169、§Runbook for Reviewer (L311-329) 与 M1/M2 退出标准已落地独立隔离脚本 `apps/im-server/scripts/auth-e2e-server.mjs` 及完整启停、健康检查、Mock 身份切换与捕获邮件查询命令 | `closed` |
| `R1-W1` | `accepted` | `design.md` §决策 2 (L104-110)、§决策 3 (L115)、L189、L202-214、L223 与 `specs/im/auth-tenancy.md:56, 213, 222` 已补全 `login`/`link` 全量回跳表、`exchange` `client_type` 强绑定、`return_to` 服务端清洗、Google `email_verified === true` 与端口隔离 nonce Cookie | `closed` |
| `R1-W2` | `accepted` | `design.md` §决策 4 (L122-127)、L196-205、L221、L278、L283 与两份 delta-spec 已补齐 `email-code/send` 按模式/邀请码只读预检拦截、重发作废旧码、全链路小写归一化、新接口来源限流与 254 字符上限 | `closed` |
| `R1-W3` | `accepted` | `design.md` L12、§决策 6 (L139-141)、L171-184、L230、L309、M1 退出标准与 `specs/im/auth-tenancy.md:237-239`、`specs/im/ios-client.md:35` 已明确 `db.ts` 先加列再建 `users_email_unique` 索引（含旧库升级测试）及管理员重置限定本公司 `active`/`pending` 真人成员 | `closed` |
| `R1-W4` | `accepted` | `specs/im/auth-tenancy.md:13-14, 78, 135-146` 与 `specs/im/ios-client.md:10, 15, 28` 已同步修订 `公司成员资格由管理员批准和停用`、恢复 `auth-tenancy.md:94` 原句、统一 `display_name?` 可选语义并改用按界面语言表达的语义条款 | `closed` |
| `R1-R1` | `accepted` | `design.md` §决策 7 (L147) 与 L278-282 已补全 `invite` 模式 `/register` vs `/login` OAuth 交互区分与管理页非 `invite` 模式提示 | `closed` |
| `R1-R2` | `accepted` | `design.md` L13、L47、L118、L291、M1 退出标准已补全自动生成 `username` 清洗与保留前缀规避、`@types/nodemailer` 开发依赖、`context.ts` 范围及编组 3 轻量 iOS 原生体验核对 | `closed` |
| `R1-R3` | `accepted` | `design.md` L20、L25、L281、L283 与 `specs/im/ios-client.md:20` 已明确 Web 安全卡片置于个人资料 `<form>` 之外独立容错及 iOS 切换服务地址后先清理旧分区再执行 OAuth 交换 | `closed` |

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

### Recommendations

无。
