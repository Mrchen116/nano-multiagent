# feat-1245: Desktop 外部浏览器 OAuth 中继设计

> 关联首文档：[spec.md](spec.md) · 对应审计项：R3-03 · 架构决策：D1（Option A）

## 总体架构与端到端时序

Desktop（macOS / Windows）不直接让主窗口 WebView 跳往 Google / GitHub，而是通过「**Rust 宿主签发单次 `desktop_nonce` → 系统默认浏览器走 IM 服务端中转 OAuth → `crewden-desktop://` 深链回传至同一宿主并严格校验 → 主窗口 WebView 经宿主代换短期访问令牌并落盘 `refresh_token`**」闭环完成登录、注册与账号绑定。

```mermaid
sequenceDiagram
    participant UI as Desktop WebView<br/>(127.0.0.1:port)
    participant Host as Desktop Rust Host<br/>(HostSharedState)
    participant OS as OS Browser +<br/>Protocol Handler
    participant IM as Remote IM Server<br/>(im_origin)
    participant IdP as Google / GitHub

    Note over UI,IdP: 1. 登录 / 注册流程 (purpose = Login)
    UI->>Host: POST /desktop/v1/auth/oauth/start<br/>{context_epoch, provider, return_to?, invite_code?, locale?}
    Host->>Host: 校验 epoch/非Solo/LAN<br/>生成 flow_id + 192-bit desktop_nonce<br/>记录 PendingOAuthFlow(TTL=10m)
    Host->>OS: open_external_url_redacted(im_origin/im/v1/auth/oauth/:p/start?client=desktop&desktop_nonce=...)
    Host-->>UI: 200 {ok: true, flow_id} (UI 进入等待/可取消态)
    OS->>IM: GET /im/v1/auth/oauth/:p/start?client=desktop&desktop_nonce=...
    IM->>IM: 校验 desktop_nonce，落库 auth_oauth_states(client_type='desktop')
    IM-->>OS: 302 IdP authorize_url
    OS->>IdP: 用户确认授权
    IdP-->>OS: 302 im_origin/im/v1/auth/oauth/:p/callback?code=...&state=...
    OS->>IM: GET /im/v1/auth/oauth/:p/callback
    IM->>IM: 消费 state，换取 profile，生成 30s 短码(client_type='desktop')
    IM-->>OS: 302 crewden-desktop://auth/callback?code=...&origin=im_origin&desktop_nonce=...
    OS->>Host: handle_deep_link_url (macOS Opened / Win single-instance forward)
    Host->>Host: 原子消费 desktop_nonce<br/>校验 TTL + origin + context_epoch + purpose
    Host->>UI: activate_route("/auth/oauth/complete#code=...")
    UI->>Host: POST /im/v1/auth/oauth/exchange {code, client: "desktop"}
    Host->>IM: POST /im/v1/auth/oauth/exchange (无 X-IM-Session 头)
    IM-->>Host: 200 {access_token, refresh_token, user, is_new_user, return_to}
    Host->>Host: persist_auth_session_from_im (refresh_token 仅写 sessions.json)
    Host-->>UI: 200 {access_token, user, is_new_user, return_to, lan_im_id?} (剥离 refresh_token)
    UI->>UI: setSession + 导航至 return_to / /membership
```

账号绑定流程（`purpose = Link`）与上述对称：
1. WebView 调用 `POST /desktop/v1/auth/oauth/link { context_epoch, provider, return_to? }`（经 `authFetch` 附带 `Authorization: Bearer <access_token>`）。
2. Rust 宿主校验 capability Cookie、`context_epoch`、非 Solo、存在当前会话（记录 `expected_user_id`），生成 `desktop_nonce`，通过 `state.im_api_client(&storage_key)` 调用上游 `POST ${im_origin}/im/v1/me/oauth/${provider}/start { client: "desktop", return_to, desktop_nonce }`（携带 Bearer，**不带** `X-IM-Session: browser`）。
3. IM 返回 `{ authorize_url }`；Rust 宿主校验 `authorize_url` 为合法 `https://`（测试环境允许回环 `http://`）且无嵌入凭据，确认 `context_epoch` 未漂移后记录 `PendingOAuthFlow(Link)` 并调用 `open_external_url_redacted`。
4. 浏览器回调 IM 绑定成功后，IM 302 至 `crewden-desktop://auth/link?provider=<p>&status=linked&origin=<im_origin>&desktop_nonce=<nonce>`（失败时 `status=error&error=<code>`）。
5. Rust 宿主校验 `desktop_nonce` + `origin` + `context_epoch` + `purpose == Link` + 当前会话 `user_id == expected_user_id` + `provider`，通过后调用 `activate_route("/settings/account?oauth_linked=<p>")`（或 `?oauth_error=<code>&provider=<p>`），`AccountSecurityCard` 展示结果并刷新 `["settings", "account", "security"]`。

---

## 分层详细设计

### 1. 共享契约层（`packages/product-contracts` 与生成器）

| 文件 | 变更内容 | 兼容性说明 |
|---|---|---|
| `packages/product-contracts/src/im-identity-http.ts` | 1. `oauthClients = z.enum(['web', 'ios', 'desktop'])`<br/>2. `authConfigResponse` 新增 `desktop_oauth_supported: z.boolean().optional()`<br/>3. `accountSecurityResponse` 新增 `desktop_oauth_supported: z.boolean().optional()`<br/>4. `startOAuthLinkBody` 新增 `desktop_nonce: textField(16, 128).optional()`<br/>5. 私有 `request()` 辅助函数新增独立 `credentials?: RequestCredentials` 选项（与 `browser?: boolean` 解耦）；`identityRequests.oauthExchange(code, client: 'web' \| 'desktop' = 'web')`：`web` 保持 `browser: true`（写 `X-IM-Session: browser` + `credentials: 'include'`），`desktop` 设 `credentials: 'include'` 且不写 `X-IM-Session: browser`，均按 `oauthExchangeSessions.browser` 解码 | 全为向后兼容增量扩展；旧 IM 缺省 `desktop_oauth_supported` 时前端视作 `false`；旧 Web/iOS 客户端忽略新可选字段 |
| `packages/product-contracts/src/im-http-query.ts` | `'GET /im/v1/auth/oauth/:provider/start'` 可选查询参数新增 `'desktop_nonce'`（`['client','return_to','invite_code','locale','desktop_nonce']`） | 防止 `validateImQuery` 以 400 拒绝 `desktop_nonce` |
| `packages/product-contracts/src/desktop-http.ts` | 1. `desktopHttp` 新增：<br/>- `authOAuthStart`: `POST /desktop/v1/auth/oauth/start` → `{ ok: true, flow_id }`<br/>- `authOAuthLink`: `POST /desktop/v1/auth/oauth/link` → `{ ok: true, flow_id }`<br/>- `authOAuthCancel`: `POST /desktop/v1/auth/oauth/cancel` → `{ ok: true }`<br/>- `authOAuthExchange`: `authRoute('POST', '/im/v1/auth/oauth/exchange', 'json', 'bootstrap')`<br/>2. `desktopUpstreamHttp` 新增：<br/>- `startOAuthLink`: `upstream('/im/v1/me/oauth/:provider/start', 'POST', 'fast_api')`<br/>3. `Bodies` 补充上述 4 项输入类型 | 显式声明在 `auth_routes` 拦截 `/im/v1/auth/oauth/exchange`（优先于 `/im/*path` 通用代理），与 `authLogin` / `authRegister` / `authPairRedeem` 同模式 |
| `packages/product-contracts/src/desktop-local-wire.ts` | `desktopShellCapabilities` 新增 `externalOAuth: bool.optional()` | 向前端声明当前桌面宿主支持外部浏览器 OAuth 中继 |
| `packages/product-contracts/src/desktop-shell-protocol.json` & `src/node-update.ts` | 因新增 `desktopBoot` 能力字段与非可选 `authOAuthExchange` 宿主路由，按 `compareDesktopShellProtocolTransition` 契约递增壳协议版本：`desktop-darwin-arm64: 14 → 15`、`desktop-win32-x64: 15 → 16` | 确保旧版 Desktop 壳通过原生安装包升级而不是静默热更前端包导致 404；合入 `develop` 前若并行 PR 递增过壳协议，rebase 后须基于最新基准递增并重跑 `--ack-shell-protocol` |
| `scripts/generate-desktop-http.ts` | 1. `handlers` 映射补充：`authOAuthStart: 'oauth::handle_oauth_start'`、`authOAuthLink: 'oauth::handle_oauth_link'`、`authOAuthCancel: 'oauth::handle_oauth_cancel'`、`authOAuthExchange: 'handle_im_auth_oauth_exchange'`<br/>2. `clients` 数组：将 `'authOAuthExchange'` 加入生产常量列表（生成 `desktop_http::AUTH_OAUTH_EXCHANGE`），将 `'authOAuthStart'`、`'authOAuthLink'`、`'authOAuthCancel'` 加入 `#[cfg(test)]` 列表；`desktopUpstreamHttp.startOAuthLink` 自动生成 `desktop_http::START_OAUTH_LINK` | 保持 Rust 路由表、常量与契约 100% 同步 |
| 生成产物 | 运行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 与 `pnpm exec tsx scripts/generate-client-contracts.ts` 更新 `apps/desktop/src/generated_desktop_http.rs`、`apps/desktop/src/generated_desktop_local.rs`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` | `scripts/generate-desktop-http.ts --check` 与 `pnpm check:client-contracts` 自动守卫防漂移 |

### 2. IM 服务端（`apps/im-server`）

#### 2.1 SQLite Schema 与存量迁移（`src/schema.sql`, `src/db.ts`）

现有 `schema.sql` 中 `auth_oauth_states`（13 列）与 `auth_oauth_exchanges`（8 列）均存在 `CHECK(client_type IN ('web','ios'))` 约束，直接插入 `'desktop'` 会在新库与存量库双双触发 SQLite CHECK 约束失败；同时 `db.ts` 先执行 `schema.sql` 再执行 `migrate(...)`，因此迁移必须安全兼容全新库（已有 14 列与新 `CHECK`）与存量旧库（13 列、旧 `CHECK`、无 `desktop_nonce`）。

- `src/schema.sql`：
  - `auth_oauth_states`：`client_type TEXT NOT NULL CHECK(client_type IN ('web','ios','desktop'))`，并新增列 `desktop_nonce TEXT`。
  - `auth_oauth_exchanges`：`client_type TEXT NOT NULL CHECK(client_type IN ('web','ios','desktop'))`。
- `src/db.ts`：
  - 新增不可变版本迁移 `desktop-oauth-client-v1`（执行于 `BEGIN IMMEDIATE` 事务内；这两张表仅引用 `users(id)`、不被任何表外键引用、无额外二级索引，且仅存 10 分钟 / 30 秒短期票据）：
    1. 读取 `sqlite_master` 中 `auth_oauth_states` 与 `auth_oauth_exchanges` 的 `sql` 以及 `PRAGMA table_info(auth_oauth_states)`。
    2. **全新库跳过**：若两张表 DDL 均已包含 `'desktop'` 且 `auth_oauth_states` 已含 `desktop_nonce` 列，则跳过重建直接登记版本。
    3. **存量旧库显式列重建（严禁 `SELECT *`）**：
       - 对 `auth_oauth_states`：创建 `auth_oauth_states_v2`（14 列，含 `'desktop'` 与 `desktop_nonce TEXT`），显式按既有 13 列执行 `INSERT INTO auth_oauth_states_v2(state_hash,provider,intent,client_type,code_verifier,user_id,return_to,invite_code,locale,nonce_hash,expires_at,consumed_at,created_at) SELECT state_hash,provider,intent,client_type,code_verifier,user_id,return_to,invite_code,locale,nonce_hash,expires_at,consumed_at,created_at FROM auth_oauth_states WHERE consumed_at IS NULL AND expires_at > ?`（`desktop_nonce` 自动置 `NULL`），再 `DROP TABLE auth_oauth_states; ALTER TABLE auth_oauth_states_v2 RENAME TO auth_oauth_states;`。
       - 对 `auth_oauth_exchanges`：创建 `auth_oauth_exchanges_v2`（8 列，含 `'desktop'`），显式按既有 8 列执行 `INSERT INTO auth_oauth_exchanges_v2(code_hash,user_id,client_type,is_new_user,return_to,expires_at,consumed_at,created_at) SELECT code_hash,user_id,client_type,is_new_user,return_to,expires_at,consumed_at,created_at FROM auth_oauth_exchanges WHERE consumed_at IS NULL AND expires_at > ?`，再 `DROP TABLE` + `RENAME`。

#### 2.2 校验与深链构造（`src/oauth.ts`）

为控制 `identity-routes.ts` 体积增长，新增纯函数集中放入 `src/oauth.ts`（当前仅 117 行）：

- `validateDesktopNonce(raw: unknown): string`：强校验 `typeof raw === 'string'`、长度 `16..128`、字符集 `/^[A-Za-z0-9_-]+$/`，非法时抛出 `IdentityError(422, { code: 'invalid_desktop_nonce', message: '...' })`。
- `buildDesktopOAuthCallbackUrl(input: { origin: string; desktopNonce: string; code?: string; error?: string; provider?: OAuthProviderName; returnTo?: string })`：统一生成 `crewden-desktop://auth/callback?...`，使用 `URLSearchParams` 严格编码。
- `buildDesktopOAuthLinkUrl(input: { origin: string; desktopNonce: string; provider: OAuthProviderName; status: 'linked' | 'error'; error?: string })`：统一生成 `crewden-desktop://auth/link?...`。

#### 2.3 路由与状态机（`src/auth-config.ts`, `src/identity.ts`, `src/identity-routes.ts`）

- **能力暴露**：`publicAuthCapabilities()` 返回 `desktop_oauth_supported: true`；`GET /im/v1/auth/config` 与 `GET /im/v1/me/security` 均透出 `desktop_oauth_supported: true`。
- **`GET /im/v1/auth/oauth/:provider/start`**：
  - `client` 支持 `'web' | 'ios' | 'desktop'`（空缺默认 `'web'`；其他非法值返回 `422`）。
  - 当 `client === 'desktop'`：强制校验 `q.desktop_nonce`（无 nonce 直接 422 拒绝），落库 `desktop_nonce`，不设置 `im_oauth_nonce` Cookie。
- **`POST /im/v1/me/oauth/:provider/start`**：
  - 保持 `identity.authenticateRequest(request)` Bearer 鉴权。
  - 规则对称：`payload.client === 'web'` 强制要求 `browser(request)`（缺省 403）；`payload.client === 'ios' || payload.client === 'desktop'` 强制禁止 `browser(request)`（带浏览器头返回 403）。
  - 当 `payload.client === 'desktop'`：强制校验 `payload.desktop_nonce`，落库 `desktop_nonce`，返回 `{ authorize_url }`。
- **`GET /im/v1/auth/oauth/:provider/callback`**：
  - `consumeOAuthState` 对 `web` 保持校验 `nonce_hash` Cookie，对 `ios` 与 `desktop` 跳过 Cookie 校验（由 `state_hash` 原子单次消费 + Desktop 端 `desktop_nonce` 校验闭环）。
  - `stateRow` 不存在/已过期/已消费，或消费到的 `desktop` `stateRow` 防御性检查发现 `desktop_nonce` 缺失/非法（`R1-R1`）时：安全回退到 Web 提示页 `${base}/auth/oauth/complete#error=oauth_state_invalid&provider=...`（绝不构造空 `desktop_nonce=` 或未验证的 `crewden-desktop://` 深链）。
  - `stateRow.client_type === 'desktop'` 且 `desktop_nonce` 有效时，使用 `origin = effectivePublicOrigin().replace(/\/$/, '')` 与 `stateRow.desktop_nonce`：
    - 登录成功 → `crewden-desktop://auth/callback?code=...&origin=...&desktop_nonce=...`（`return_to` 已绑定在 `auth_oauth_exchanges` 行内，由 exchange 响应权威返回）。
    - 登录失败/取消 → `crewden-desktop://auth/callback?error=...&provider=...&origin=...&desktop_nonce=...&return_to=...`。
    - 绑定成功 → `crewden-desktop://auth/link?provider=...&status=linked&origin=...&desktop_nonce=...`。
    - 绑定失败/取消 → `crewden-desktop://auth/link?provider=...&status=error&error=...&origin=...&desktop_nonce=...`。
- **`POST /im/v1/auth/oauth/exchange`**：
  - `payload.client === 'desktop'` 禁止 `browser(request)`（403）；调用 `identity.exchangeOAuthCode(payload.code, 'desktop')`（强制匹配 `auth_oauth_exchanges.client_type === 'desktop'`，防止跨端短码复用）；按 `oauthExchange.session.program` 返回 `{ access_token, refresh_token, user, is_new_user, return_to, lan_im_id? }` 且 `Cache-Control: no-store`、无 `Set-Cookie`。

### 3. Desktop Rust 宿主（`apps/desktop`）

为保持各文件远低于 800 行上限，新增独立模块 `apps/desktop/src/host_server/oauth.rs`（预计 ~280 行），并做精准集成修改：

#### 3.1 `PendingOAuthFlow` 存储与生命周期（`host_server/oauth.rs`, `host_server.rs`, `server_switch.rs`, `sessions.rs`, `lan.rs`）

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PendingOAuthPurpose { Login, Link }

#[derive(Debug, Clone)]
pub(crate) struct PendingOAuthFlow {
    pub flow_id: String,
    pub desktop_nonce: String,
    pub provider: String,
    pub purpose: PendingOAuthPurpose,
    pub storage_key: String,
    pub im_origin: String,
    pub context_epoch: u64,
    pub expected_user_id: Option<String>,
    pub expires_at: Instant,
}
```

- 在 `HostSharedState` 新增 `pending_oauth_flows: Mutex<HashMap<String, PendingOAuthFlow>>`（以 `desktop_nonce` 为键，TTL = 600 秒，每次写入先淘汰过期项并清理同一 `(storage_key, purpose)` 的旧挂起流，上限 ≤ 8 条防内存膨胀）。
- **强制全量清空时机**：
  - 团队/工作区切换（`server_switch.rs`：`apply_server_switch` 及 `handle_put_server` 的 Solo 热切/冷切分支）
  - LAN 团队地址迁移（`lan.rs::relocate` 的 `apply` 闭包，与 `auth_cache` / `trajectory_tickets` / `work_tickets` / `workspace_html_tickets` 同步清空）
  - 登出或会话失效（`sessions.rs`：`clear_auth_session_for_origin_with_outcome` 清理当前活跃工作区时）
  - 当前活跃工作区发生账号切换（`sessions.rs`：`persist_auth_session_from_im` 中 `replaces_active == true`）
  - 用户主动点击取消（`POST /desktop/v1/auth/oauth/cancel` 按 `flow_id` 移除或清空当前挂起流）
- **冷启动天然安全**：`pending_oauth_flows` 仅存内存不落盘，客户端未运行或重启后到达的任何历史/未发起 `crewden-desktop://auth/callback|link` 均自动因查无 nonce 而被拒绝。

#### 3.2 脱敏外链打开辅助函数（`local_node/shell.rs`）

- 现有 `open_external_url` 会把完整 `clean` URL 原样写入 `open-actions.jsonl`，若用于 OAuth 会导致 `desktop_nonce`、`invite_code` 与 IdP `state` 明文落盘。
- 在 `apps/desktop/src/local_node/shell.rs` 抽取内部共享实现 `open_external_url_inner(paths, raw_url, redact_query_and_fragment: bool)` 并公开 `pub fn open_external_url_redacted(paths: &DesktopPaths, raw_url: &str) -> Result<(), String>`：
  - 保持相同的 scheme（`http`/`https`）、无嵌入凭据与合法 host 校验，以及 `CREWDEN_SUPPRESS_OS_OPEN=1` 测试开关、macOS `/usr/bin/open` 与 Windows `shell_execute_windows_sta` 调用；
  - 当 `redact_query_and_fragment == true` 时，向 `open-actions.jsonl` 仅写入剥离 query 与 fragment 后的安全前缀（`parsed.set_query(None); parsed.set_fragment(None);` + `"redacted": true`），绝不落盘 `desktop_nonce`、`invite_code`、`state` 或任何查询参数，而传给 OS 默认浏览器的仍是完整目标 URL。
- `handle_oauth_start` 与 `handle_oauth_link` 统一调用 `open_external_url_redacted`。

#### 3.3 新增与扩展的宿主路由

1. **`POST /desktop/v1/auth/oauth/start`**（`host_server/oauth.rs::handle_oauth_start`）：
   - 校验 `verify_capability_guard`；校验 `provider ∈ {"google","github"}`；校验 `body.context_epoch == cfg.context_epoch`（不匹配返回 `409`）；拒绝 Solo 模式（`400`）；执行 `lan::check`。
   - 校验并净化 `return_to`（仅允许 `/` 开头、非 `//`、无 `\`、无控制字符、≤512 字符）、`invite_code`（无控制字符、≤128 字符）、`locale`（≤8 字符）。
   - 生成 `flow_id = random_hex_token(16)`、`desktop_nonce = random_hex_token(24)`（48 位 hex，192-bit 熵）。
   - 用 `url::Url` + `query_pairs_mut()` 构造 `${im_origin}/im/v1/auth/oauth/${provider}/start?client=desktop&desktop_nonce=...&...`（杜绝查询串注入）。
   - 先写入 `pending_oauth_flows` 再调用 `open_external_url_redacted(&state.paths, url.as_str())`；若拉起浏览器失败则立即回滚移除该 `desktop_nonce` 并返回 `500`。
2. **`POST /desktop/v1/auth/oauth/link`**（`host_server/oauth.rs::handle_oauth_link`）：
   - 校验 `verify_capability_guard` + 提取 `Authorization: Bearer <token>`（缺失返回 `401`）；校验 `provider`、`context_epoch`、非 Solo、存在本机持久化会话并锁定 `expected_user_id = entry.user_id`；执行 `lan::check`。
   - 生成 `flow_id` 与 `desktop_nonce`，通过 **`state.im_api_client(&storage_key)`**（而非 `state.http_client()`，确保 LAN 工作区遵循直连绕过代理策略）调用上游 `desktop_http::START_OAUTH_LINK.with_id(&client, &im_origin, &provider, &json!({ "client": "desktop", "return_to": return_to, "desktop_nonce": desktop_nonce })).bearer_auth(token)`（不带 `X-IM-Session`）。
   - **上游非 2xx 错误归一化（满足 `checked_json_response` 的 `desktopHttpError` 契约）**：因 `authOAuthLink` 为 `jsonRoute`，`checked_json_response` 要求错误响应体中 `detail` 必须为 `string`（不可为 IM 原生 `{ detail: { code, message } }` 对象）。`handle_oauth_link` 收到非 2xx 响应时，解析上游响应体：
     - 若 `detail` 为对象 `{ code?, message? }` → 归一化为 `json_error_code(status, code, message)`（无 `code` 时用 `json_error(status, message)`）；
     - 若 `detail` 为字符串 → 归一化为 `json_error(status, detail)`（若顶层含字符串 `code` 则用 `json_error_code`）；
     - 其余情况 → `json_error(status, status.canonical_reason().unwrap_or("OAuth link failed"))`。
     - 严格保留上游 HTTP 状态码（尤其是 **`401`** 以便前端 `authFetch` 自动触发 `forceRefreshSession()` 重试，以及 `403`/`404`/`422`/`429`）并透传 `Retry-After` 头。
   - 上游 200 时解析 `authorize_url`，校验 scheme 为 `https`（或在回环测试源下允许回环 `http`）且无嵌入凭据，再次核对 `context_epoch` 未漂移后存入 `pending_oauth_flows(Link)` 并调用 `open_external_url_redacted`；失败回滚。
3. **`POST /desktop/v1/auth/oauth/cancel`**（`host_server/oauth.rs::handle_oauth_cancel`）：
   - 校验 `verify_capability_guard`，移除指定 `flow_id`（或清空全部挂起流），返回 `{ ok: true }`。
4. **`POST /im/v1/auth/oauth/exchange`**（`host_server/auth_routes.rs::handle_im_auth_oauth_exchange`）：
   - 解析入参 JSON，强制校验 `client == "desktop"` 且 `code` 为非空字符串（否则返回 `400`），调用 `forward_im_auth_establish(state, headers, desktop_http::AUTH_OAUTH_EXCHANGE, body)`。
   - **会话持久化与返回字段修正（`host_server/sessions.rs::persist_auth_session_from_im`）**：在既有保留 `access_token`、`user`、`lan_im_id`、`kind` 并剥离 `refresh_token` 的基础上，同时透传 `upstream_json` 中的 `is_new_user`（bool）与 `return_to`（string 或 null），使 WebView 获得完整的 `{ access_token, user, is_new_user, return_to, lan_im_id? }`（与 `oauthExchangeSessions.browser` 完全契合，且 `refresh_token` 仅写 `sessions.json`、绝不进入 WebView）。

#### 3.4 深链解析、严格校验与导航防重放

1. **`apps/desktop/src/config/origin.rs`**：
   - 新增 `DeepLinkOAuthOutcome` 枚举与 `classify_deep_link_oauth(raw: &str) -> DeepLinkOAuthOutcome`：
     - 识别 `crewden-desktop://auth/callback?...` 与 `crewden-desktop://auth/link?...`：对 host（`auth`）与 path 段（`callback` / `link`）均采用 ASCII 大小写不敏感匹配（`eq_ignore_ascii_case`），完整兼容 Windows 协议转发产生的大写 `CREWDEN-DESKTOP://AUTH/CALLBACK?...` 与 `CREWDEN-DESKTOP://AUTH/LINK?...`（`url::Url::parse` 仅小写化 scheme/host，不小写化 path）。
     - 复用 `normalize_im_origin` 校验 `origin`（拒绝公网明文 HTTP、嵌入凭据、路径/查询串）。
     - 校验 `desktop_nonce`（16–128 位 `[A-Za-z0-9_-]`）、`code`/`error`/`provider` 字符安全性与 `return_to` 同源相对路径边界。
     - `classify_deep_link_connect` 保持对 `auth/*` 返回 `NotConnectUrl`，确保冷启动 `load_or_init_host_config` 不会误将 OAuth 回调当作 `connect` 切服请求。
2. **`apps/desktop/src/host_server/host_control.rs` (`handle_deep_link_url`)**：
   - 在 `DeepLinkConnectOutcome::NotConnectUrl` 分支优先调用 `classify_deep_link_oauth(raw_url)`，若非 `NotOAuthUrl` 则交由 `oauth::handle_oauth_deep_link(state, outcome)` 处理；否则沿用原 `parse_notification_link` 逻辑。
   - `handle_oauth_deep_link` 执行原子校验与消费：
     - `Invalid(reason)` → 记录脱敏 `WARN` 日志，仅前置窗口，不改任何状态。
     - `Callback` / `Link` → 在互斥锁下先按 `desktop_nonce` `remove` 取出（**单次消费**，重放必败）；校验：
       1. 记录存在且未超过 `expires_at`；
       2. `flow.purpose` 与深链类型严格匹配（`Login`↔`Callback`、`Link`↔`Link`）；
       3. 当前 `cfg.im_origin == flow.im_origin && parsed_origin == flow.im_origin` 且 `!cfg.is_solo()`；
       4. 当前 `cfg.context_epoch == flow.context_epoch`；
       5. 若为 `Callback` 且携带 `provider`，须与 `flow.provider` 一致；若为 `Link`，须校验 `parsed_provider == flow.provider` 且当前 `sessions.by_origin[storage_key].user_id == flow.expected_user_id`。
     - 任一校验失败 → 写脱敏 `WARN` 日志（绝不记录 `code` / `desktop_nonce` 原文），前置窗口，静默丢弃（不设置 `pending_server_switch`，不跳转，不改会话）。
     - 校验通过 → 清空 `deep_link_error`，构造受控站内路由并调用 `state.ui_bridge.activate_route(&target)`：
       - `Callback` 成功：`/auth/oauth/complete#code=<encoded_code>`
       - `Callback` 错误：`/auth/oauth/complete#error=<encoded_err>&provider=<provider>[&return_to=<encoded_return_to>]`
       - `Link` 成功：`/settings/account?oauth_linked=<provider>`
       - `Link` 错误：`/settings/account?oauth_error=<encoded_err>&provider=<provider>`
3. **关键竞态修复：`pending_route` 双分支单次消费与未登录路由 SPA 导航**（`apps/desktop/src/tray.rs` & `src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx`）：
   - **发现的隐蔽竞态**：现有 `tray.rs::ensure_main_window`（由 `ensure_main_window_or_report` 调用）在主窗口已存在与冷创建窗口两条路径均仅 `.clone()` `self.pending_route` 而不 `.take()`。当 `OAuthCompletePage` 挂载后剥离 `#code=...` 或 `AccountSecurityCard` 清理 `?oauth_linked=...` 时，`useDesktopAttentionReporter` 上报不含 hash 的 `current_route = "${location.pathname}${location.search}"` 给 `/desktop/v1/attention`，`update_current_route` 会再次返回未消费的 `pending_route`，导致 WebView 重放已消费短码触发 `useAuthStore.getState().clear()` 踢出刚登录的用户，或重复弹出绑定提示。
   - **修复方案**：
     - 在 `tray.rs::ensure_main_window` 的**两条**送达分支均在成功送达后立即 `.take()` 消费 `self.pending_route`：
       1. **已有主窗口分支**：向 `MAIN_WEBVIEW_LABEL` 派发 `wv.eval(&js)` 后立即执行 `self.pending_route.lock().unwrap().take()`；
       2. **冷创建主窗口分支**（如 `--background` 后台常驻或主窗口关闭至托盘后收到回调）：在 `win.add_child(main_wv_builder, ...)` 成功后（此时 `initial_route` 已写入 `build_bootstrap_url` 并送达新 WebView）立即执行 `self.pending_route.lock().unwrap().take()`。
     - 将 `window[desktopShellReady] = true` 与 `desktopWindowEvents.navigate` 监听从 `AppShell`（仅登录后挂载）上移至根布局 `DesktopRouteAttentionLayout`（覆盖 `/login`、`/register`、`/auth/oauth/complete`、`/settings/account`、`/chat` 全部路由），使登录/注册页与账号安全页均通过 React Router SPA `navigate(target)` 平滑跳转而无需整页重载 WebView。
4. **`apps/desktop/src/host_server/boot_context.rs`**：
   - 在注入的 `capabilities` 对象新增 `"externalOAuth": true`。

### 4. Web / Desktop 前端（`src/IM/frontend`）

为保持 `desktop-api.ts`（当前 779 行，距 800 行红线仅 21 行）与 `register-page.tsx`（当前 661 行）均不超 800 行上限，采用薄模块化拆分：

| 文件 | 职责与改动 |
|---|---|
| `src/desktop/desktop-api.ts` | 仅将既有 `hostFetchJson` 与 `authedDesktopJson` 添加 `export` 关键字（净增 0 行，维持 779 ≤ 800 行），供 `desktop-oauth-api.ts` 直接复用同一套 capability Cookie / `authFetch` / `DesktopApiError` 链路 |
| `src/desktop/desktop-oauth-api.ts`（新增，~70 行） | 复用导出的 `hostFetchJson` / `authedDesktopJson`，封装 `startDesktopOAuthLogin`（`POST /desktop/v1/auth/oauth/start`）、`startDesktopOAuthLink`（`POST /desktop/v1/auth/oauth/link`）、`cancelDesktopOAuth`（`POST /desktop/v1/auth/oauth/cancel`），自动附带最新 `context_epoch` |
| `src/features/auth/use-desktop-oauth-flow.ts`（新增，~120 行） | 提供统一可用性判定与等待状态 Hook：<br/>- `resolveOAuthClientMode(providers, desktopOAuthSupported)` → `'none' \| 'web' \| 'desktop_relay' \| 'desktop_unsupported'`：Desktop 远端模式下**严格肯定判断** `desktopOAuthSupported === true && getDesktopCapability('externalOAuth') === true`（未声明该能力的旧版 Desktop 壳返回 `undefined`，必然走 `desktop_unsupported` 优雅降级而不误判为支持）；Solo 模式返回 `'none'`<br/>- `useDesktopOAuthFlow()`：管理 `{ provider, flowId }` 挂起态、启动/重新打开/取消动作、以及切服事件（`crewden:host-context-updated`）和卸载时自动清理 |
| `src/features/auth/auth-api.ts` & `auth-session.ts` | `oauthExchange(code, client?: 'web' \| 'desktop')` 与 `completeOAuthExchange(code)`：在 `isDesktopClient()` 为真时传 `client: 'desktop'`，Web 端维持 `client: 'web'` |
| `src/features/auth/oauth-complete-page.tsx` | 1. 读取 `location.hash || window.location.hash` 并监听 `location.hash` 变化，兼容 SPA `navigate("/auth/oauth/complete#code=...")` 与冷启动；<br/>2. **防 `<AvatarIdentities key={user?.id}>` 重挂重放（`R1-W2`）**：引入模块级已消费短码闩锁（`consumedCodes: Set<string>`，仅在 `resetPendingOAuthExchangeForTest()` 中清空），并在消费 `#code=` / `#error=` 时通过 React Router `navigate(location.pathname, { replace: true })` 真正清理 `router.state.location.hash`；若同一 `code` 已被消费且非当前在途 `pendingExchange.code`，绝不再次触发 `completeOAuthExchange` 或 `useAuthStore.getState().clear()` |
| `src/features/auth/oauth-buttons.tsx` | 支持展示紧凑的 Desktop 外部浏览器等待状态条（"已在外部浏览器打开 Google/GitHub 授权，请在浏览器中完成确认" + "重新打开" / "取消"）或旧版服务端/旧壳不支持的轻量降级提示，确保 `900×600` 及 `380×560` 紧凑桌面视口无整页垂直滚动 |
| `src/features/auth/login-page.tsx` & `register-page.tsx` | 接入 `useDesktopOAuthFlow`：<br/>- Web 端保持原 `window.location.assign(oauthStartUrl(...))` 零变化；<br/>- Desktop `desktop_relay` 模式调用 `startDesktopOAuthLogin`；<br/>- **`RegisterPage` 选填邀请码一致性（`R1-W4`）**：`handleOAuth` 改为 `async`，在非 URL `?invite=` 场景点击 OAuth 前先 `await resolveInviteCodeForSubmission()`（校验失败或命中跨站邀请时中止并由表单原位提示/展示跨站确认，校验成功则透传解析后的 `code` 及对应 `previewAgent` 的 `returnTo`）；当 `optionalInvite.busy \|\| Boolean(optionalInvite.crossTarget)` 时禁用 `OAuthButtons`；<br/>- Desktop `desktop_unsupported` 模式禁用/隐藏按钮并展示明确降级提示 |
| `src/features/settings/account/account-security-card.tsx` | 严格校验 `security.desktop_oauth_supported === true && getDesktopCapability('externalOAuth') === true`（仅 Desktop 模式）：Web 端保持原 `startOAuthLink` + `window.location.assign`；Desktop `desktop_relay` 模式调用 `startDesktopOAuthLink` 并显示等待/取消条，回调命中 `?oauth_linked=` 或 `?oauth_error=` 时自动结束等待态并刷新安全信息；Desktop `desktop_unsupported` 模式禁用「绑定」按钮并给出升级服务端/客户端提示（不影响查看已绑定账号与解绑） |
| `src/desktop/use-desktop-unsaved-form.tsx` & `src/app/shell/app-shell.tsx` | 将 `desktopShellReady` 与 `desktopWindowEvents.navigate` 监听统一迁至 `DesktopRouteAttentionLayout`，避免未登录页与已登录页分裂 |
| `src/i18n/zh.json` & `src/i18n/en.json` | 补齐 Desktop OAuth 等待提示、重新打开、取消、打开浏览器失败与旧版服务端/旧壳不支持的中英文文案 |

---

## 安全与失败路径分析

| 威胁 / 失败场景 | 防护与恢复机制 |
|---|---|
| **登录 CSRF / 攻击者诱骗点击 `crewden-desktop://auth/callback?code=attacker_code`** | Desktop 要求携带本次宿主生成的 192-bit `desktop_nonce` 且仅能消费一次；攻击者无法获知内存中的 `desktop_nonce`，回调被宿主直接拒绝并记脱敏 `WARN` 日志 |
| **跨团队串扰（团队 A 发起 OAuth 后切到团队 B 或 LAN 地址迁移）** | 切服（`server_switch.rs`）与 LAN 迁移（`lan.rs::relocate`）均清空 `pending_oauth_flows` 且递增 `context_epoch`；回调强校验 `origin == flow.im_origin == cfg.im_origin` 且 `context_epoch == flow.context_epoch` |
| **账号绑定串号（用户 A 发起绑定，切换或退出后回调到达）** | 登出/换号清空 `pending_oauth_flows`；绑定回调强校验 `purpose == Link`、`provider == flow.provider` 且当前会话 `user_id == flow.expected_user_id` |
| **Web / iOS / Desktop 短码混用或 Cookie 越权** | IM 在 `auth_oauth_exchanges.client_type` 强绑定端类型：`exchangeOAuthCode` 校验 `row.client_type === payload.client`，且 `desktop` 禁止携带 `X-IM-Session: browser`；Desktop Rust `handle_im_auth_oauth_exchange` 仅接受 `client: "desktop"` 并始终剥离 `refresh_token` |
| **本地日志泄漏敏感凭据（`open-actions.jsonl` / 宿主日志）** | OAuth 外链强制经 `open_external_url_redacted` 剥离 query/fragment 后再写 `open-actions.jsonl`；宿主日志严禁输出 `code`、`desktop_nonce`、`invite_code`、`state`、`access_token`、`refresh_token` 或带凭据 URL |
| **用户关闭主窗口至托盘或 `--background` 启动后在浏览器完成授权** | `activate_route` 记录 `pending_route` 后经 `ensure_main_window` 冷建主窗口并通过 `bootstrap?next=...` 307 送达，随后在 `add_child` 成功后立即 `.take()` 消费 `pending_route`，彻底避免 `/desktop/v1/attention` 二次重放 `#code=` 触发登出 |
| **React `<AvatarIdentities key={user?.id}>` 重挂重放短码** | `OAuthCompletePage` 通过 React Router `navigate(location.pathname, { replace: true })` 真实清理 `location.hash` 并维护模块级 `consumedCodes` 闩锁，保证同一短码最多发起一次交换 |
| **上游 IM 401/403/404/422 错误经 `authOAuthLink` 透传** | `handle_oauth_link` 将 IM `{ detail: { code, message } }` 归一化为符合 `desktopHttpError` 的 `{ code?, detail: string }` 并保留原始 HTTP 状态码（含 401 触发 `authFetch` 续期重试），避免被 `checked_json_response` 改写为 500 |
| **连接旧版 IM 服务端或运行在旧版 Desktop 壳上** | `resolveOAuthClientMode` 严格要求 `desktop_oauth_supported === true && getDesktopCapability('externalOAuth') === true`；任一不满足时静默降级为禁用/隐藏 OAuth 并给出明确提示 |

---

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 更新 `src/IM/frontend/src/` 认证 API、OAuth 完成页、登录/注册页、账号安全卡片与根布局导航监听（保留 Web 端 `client=web` + 同站 nonce Cookie + HttpOnly 稳定会话行为零回归） | `src/IM/frontend` Vitest（`auth-phase1-flows.test.tsx`、`auth-session.test.ts`、`account-page.test.tsx` 及新增 Desktop OAuth 测试） |
| `Desktop (macOS)` | `native-sync` | 更新 `apps/desktop/src/` Rust 宿主 OAuth 启动/绑定/取消/交换路由、`open_external_url_redacted`、`PendingOAuthFlow` 管理、`origin.rs` 大小写不敏感深链解析、`host_control.rs` 校验、`lan.rs` 清理与 `tray.rs::ensure_main_window` 双分支 `pending_route` 消费；macOS 通过 `/usr/bin/open` 与 `RunEvent::Opened` 走统一路径；壳协议 `14 → 15` | `apps/desktop` `cargo test` + 桌面原生验收表（`外链与协议 / macOS WKWebView`） |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共用全部 Rust 宿主 OAuth 路由与深链校验，外部浏览器经 `shell_execute_windows_sta` 拉起、回调经 Windows 单实例 `POST /desktop/internal/deep-link`（含全大写 `CREWDEN-DESKTOP://AUTH/CALLBACK` 兼容）进入同一 `handle_deep_link_url`；壳协议 `15 → 16` | `apps/desktop` `cargo test`（Windows 编译与含大小写 `CREWDEN-DESKTOP://` 转发单测）+ 桌面原生验收表（`外链与协议 / Windows WebView2`） |
| `iOS` | `platform-exempt` | iOS 原生客户端继续使用既有 `client=ios` + `crewden://auth/callback\|link` + 程序令牌对流程，行为与 UI 零变更；`im-identity-http.ts` 仅扩充 `oauthClients` 枚举并增加可选字段，通过 `generate-client-contracts.ts` 同步 `NativeHTTPValidation.js` | `pnpm check:client-contracts`；`JOURNEYS["account"]` 下 `account/iOS` 在 `review.md` 记录为 `retained`（对应 `src/IM/ios/UITests/LocalFirstLaunchUITests.swift`） |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次仅涉及 IM 服务端身份认证面与 Desktop/Web 客户端 OAuth 中继，不涉及 `apps/node` 运行时、本地桥接或 Gateway 协议，无需修改节点代码 | 无节点代码改动 |

---

## 关键场景与测试验证计划

### `JOURNEYS["account"]` 门禁说明

因本次变更触及 `packages/product-contracts/src/im-identity-http.ts` 与 `apps/im-server/src/identity-routes.ts`，CI 平台对齐门禁（`scripts/check_platform_parity.py`）将命中 `JOURNEYS["account"]`：

- **`account/Web`**：本次修改 `src/IM/frontend/src/features/settings/account/account-security-card.tsx`（未修改 `account-page.tsx` 与 `im-settings-api.ts`）。须执行并扩展 `src/IM/frontend/src/features/settings/account/account-page.test.tsx` 验证账号安全卡片在 Web / Desktop（支持与旧版降级）下的渲染与绑定流程，并在收尾 `review.md` 的 `场景/端 | 判断 | 测试 | 理由` 表中登记 `account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | ...`。
- **`account/iOS`**：iOS 原生账号页（`MeView.swift` / `SettingsModels.swift`）不受本次向后兼容可选字段影响，在 `review.md` 中登记 `account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | ...`。

### 自动化验证清单

1. **契约与生成物检查**：
   - `pnpm exec tsx scripts/generate-desktop-http.ts --check`
   - `pnpm check:client-contracts`
   - `pnpm --filter @nano/product-contracts build`
   - `python scripts/check_source_size.py`（核验所有修改/新增生产文件 `<= 800` 行，尤其 `desktop-api.ts` 与 `register-page.tsx`）
2. **IM 服务端测试（`apps/im-server`）**：
   - 扩展 `apps/im-server/tests/auth-oauth.test.ts`：
     - `GET /im/v1/auth/config` 与 `GET /im/v1/me/security` 返回 `desktop_oauth_supported: true`；
     - `client=desktop` 登录启动（缺/非法 `desktop_nonce` 422）、成功回调 `crewden-desktop://auth/callback?code=...&origin=...&desktop_nonce=...`、取消/错误回调、异常缺 `desktop_nonce` 行回退 Web 错误页、短码换取返回程序令牌对且拒绝 `X-IM-Session: browser`、拒绝与 `web`/`ios` 跨端混用短码；
     - `POST /im/v1/me/oauth/:provider/start { client: "desktop", desktop_nonce }` 仅需 Bearer（拒绝 `X-IM-Session: browser`）、成功与冲突回调 `crewden-desktop://auth/link?...`；
     - 存量 13 列旧 schema 数据库升级迁移 `desktop-oauth-client-v1`（保留未过期行）与全新库初始化幂等跳过双分支验证；
     - 既有 `web` 与 `ios` OAuth 用例全部通过。
3. **Desktop Rust 测试（`apps/desktop`）**：
   - `config/origin.rs` 单测：`crewden-desktop://auth/callback`、`crewden-desktop://auth/link`（含 Windows 全大写 `CREWDEN-DESKTOP://AUTH/CALLBACK?...` 与 `CREWDEN-DESKTOP://AUTH/LINK?...`、公网明文 HTTP 拒绝、缺失/非法 nonce 拒绝、非 `connect` 不污染冷启配置）。
   - `local_node/shell.rs` 单测：`open_external_url_redacted` 在 `CREWDEN_SUPPRESS_OS_OPEN=1` 下向 `open-actions.jsonl` 仅写入剥离 query/fragment 的安全前缀，不含 `desktop_nonce` / `invite_code` / `state`。
   - `host_server` 集成测试：模拟 upstream IM 完成 `auth/oauth/start` → `handle_deep_link_url` → `POST /im/v1/auth/oauth/exchange`（验证 `sessions.json` 持久化 `refresh_token` 且返回体剥离 `refresh_token` 但保留 `access_token`/`user`/`is_new_user`/`return_to`）；完整覆盖 `auth/oauth/link` 绑定闭环（含上游 401/403/404/422 对象 `detail` 经 `checked_json_response` 归一化不变成 500、LAN `im_api_client` 路径与 `lan::relocate` 清空挂起流）；以及负例（错误/重放/超时 nonce、取消后到达、切服/epoch 变更、跨 `origin`、跨 `user_id`、`purpose` 错配、Solo 模式拒绝）。
   - `tray.rs` 单测：验证 `ensure_main_window` 已有窗口与冷创建窗口两条分支消费 `pending_route` 后，后续 `update_current_route` 不会二次重放一次性路由。
4. **前端 Vitest 测试（`src/IM/frontend`）**：
   - 覆盖 `LoginPage`、`RegisterPage`（含 URL 受邀、表内选填邀请码 220ms 防抖内立即点击 `resolveInviteCodeForSubmission()` 校验、无效/跨站邀请拦截）、`OAuthCompletePage`（含 `<AvatarIdentities key={user?.id}>` 重挂与重复 hash 不二次交换）、`AccountSecurityCard` 在四种模式下行为：Web 模式（回归）、Desktop 新壳（显式 `capabilities: { externalOAuth: true }`）+ 新 IM、Desktop 新壳 + 旧 IM（无 `desktop_oauth_supported`）、Desktop 旧壳（缺省 `capabilities.externalOAuth` 优雅降级）。
   - 运行 `account-page.test.tsx`、`auth-phase1-flows.test.tsx`、`auth-session.test.ts` 与前端构建 `npm run build`。

---

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 说明 |
|---|---|---|---|
| 独立设计审查（Gate 2） | 协议兼容性、`desktop_nonce` 安全模型、`open_external_url_redacted` 脱敏、`handle_oauth_link` 错误归一化、SQLite 迁移、`pending_route` 双分支消费与 `shell_protocol` 递增是否闭环 | `change-design-review`（审阅 `spec.md` + `design.md` 并产出 `design-review.md` `Approved`） | 实施代码前必过门禁 |
| 跨组件产品旅程与桌面原生协议验收 | 隔离 IM + mock OAuth IdP + 真实 Desktop 宿主/主窗口是否完整走通外部浏览器发起、深链回跳登录/注册/绑定、取消与伪造深链拒收及旧版 IM 降级；双端 `外链与协议` 原生交付状态是否如实登记 | `product-journey-review` + `桌面原生验收表`（`外链与协议`：`macOS WKWebView` & `Windows WebView2`）+ `scripts/check_desktop_acceptance.py` | 个人真实 Google/GitHub 外部账号凭据豁免仅限于真实第三方 IdP 上游登录，本地隔离 mock OAuth IdP 端到端旅程不可豁免 |
| 桌面认证等待态与紧凑视口前端体验 | 登录页、注册页（含选填邀请码）与账号安全卡片新增的外部浏览器等待条（重开/取消）及旧版服务端降级提示在桌面标准与紧凑视口（`900×600`、`380×560`）下是否一屏清晰、无整页垂直滚动且文案无歧义 | `frontend-experience-review` + 关键旅程录屏 / 顺序截图证据 | 覆盖等待态、取消态、降级态与回调成功/失败反馈 |
| 代码正确性、安全边界与跨端回归 | IM 迁移与状态机、Desktop Rust 深链校验与凭据隔离、前端防重放、契约生成物及 `JOURNEYS["account"]` 核验 | `change-code-review` + `cargo test` / Vitest / IM 服务端单测 / `check:client-contracts` / `check_platform_parity.py` / `check_source_size.py` | 不涉及随包内置 Skills（`packages/personal-assistant/assets/skills/`），不适用 `agent-context-review` |

### 桌面原生验收表要求（`scripts/check_desktop_acceptance.py`）

因本次修改 `apps/desktop/src/`、`src/IM/frontend/src/` 与 `packages/product-contracts/src/desktop-http.ts` 中命中 `外链与协议` 正则（`open_external*` / `deep_link`）的源码，收尾 `review.md` **必须**包含以下精确 7 列表头并逐端填写 `外链与协议`（PR 正文另起一行声明 `桌面操作范围：外链与协议`）：

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 外链与协议 | macOS WKWebView | `实测` 或 `缺口` | `<7-40位提交SHA>` 或 `—` | 真实点击 Desktop Google/GitHub 按钮触发默认浏览器并经 `crewden-desktop://auth/callback\|link` 回唤 | 实际观察浏览器目标、主窗口前置、会话建立/绑定成功及非法深链被拒 | 原生证据路径（或具体环境缺口原因，严禁以 Chromium/Playwright/单测/mock 冒充 `实测`） |
| 外链与协议 | Windows WebView2 | `实测` 或 `缺口` | `<7-40位提交SHA>` 或 `—` | 真实点击 Desktop Google/GitHub 按钮触发默认浏览器并经 `crewden-desktop://`（含单实例转发）回唤 | 实际观察浏览器目标、主窗口前置、会话建立/绑定成功及非法深链被拒 | 原生证据路径（或具体环境缺口原因，严禁以 Chromium/Playwright/单测/mock 冒充 `实测`） |

### 关键旅程录屏计划

在隔离 worktree 现场（隔离 IM + mock OAuth IdP）执行 `product-journey-review` 与 `frontend-experience-review` 时，在同一现场同步记录以下 2 条关键旅程的录屏（若原生桌面窗口录屏因当前宿主机无可用交互桌面会话或平台限制无法录制，须在 `review.md` 写明具体客观原因，并保留隔离 Web/Desktop 关键状态顺序截图作为补充证据）：

1. **旅程 A — Desktop 外部浏览器 OAuth 登录与账号绑定闭环**（目标平台：Windows WebView2 / macOS WKWebView，视口 `1280×840` + `900×600`）：点击登录页 OAuth 按钮 → 等待条呈现与取消重开 → mock IdP 回调 `crewden-desktop://auth/callback` → 唤起主窗口完成登录落入 `/chat` → 进入 `/settings/account` 触发绑定回调显示已绑定。
2. **旅程 B — 旧版 IM 降级与紧凑视口验证**（目标平台：Desktop 前端视口 `900×600` 与 `380×560`）：连接缺省 `desktop_oauth_supported` 的旧版 IM 响应，核对登录页、注册页（含选填邀请码）与账号安全卡片均呈现明确降级提示且登录页无整页垂直滚动。

## Canonical 文档影响

归并收尾时同步更新：
- `docs/specs/im/auth-tenancy.md`：补充 `GET /im/v1/auth/config` 与 `GET /im/v1/me/security` 的 `desktop_oauth_supported` 能力声明，及 Google/GitHub 第三方登录与绑定对 `client=desktop` 的支持契约。
- `docs/specs/im/desktop-client.md`：补充 Desktop（macOS / Windows）外部浏览器 OAuth 登录、注册与账号绑定中继、`crewden-desktop://auth/*` 单次 `desktop_nonce` 校验及旧版服务端优雅降级契约。
