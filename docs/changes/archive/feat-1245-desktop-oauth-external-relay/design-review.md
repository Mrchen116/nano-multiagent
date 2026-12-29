# Design Review — feat-1245-desktop-oauth-external-relay

## Round 1

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `83f91eff-0f39-416b-a71a-72fb623ce151`)
- **Review target**: `docs/changes/feat-1245-desktop-oauth-external-relay/{spec.md,design.md}` @ worktree HEAD `4b4e800b0` (untracked change unit docs)
- **review_mode**: `full`
- **mode_reason**: R1 initial Gate 2 independent review covering full design, codebase grounding, security boundaries, contract/migration safety, five-platform parity, and review plan.
- **started_at**: `2026-12-29T10:09:58+08:00`
- **completed_at**: `2026-12-29T10:17:00+08:00`
- **duration**: `7m02s`

### Verdict

**Changes Requested** (`Issues Found`) — **4 CRITICAL, 6 WARNING** (2 Recommendations)

### Coverage 与证据

1. **现状断言与组装入口核实**：
   - `packages/product-contracts/src/{im-identity-http.ts,desktop-http.ts,desktop-local-wire.ts,im-http-query.ts,desktop-shell-protocol.json,node-update.ts,im-http-error.ts,window-bridge.ts}` 与 `scripts/generate-desktop-http.ts`、`scripts/contract-inventory/desktop-shell-protocol.ts`：已逐一核对。`compareDesktopShellProtocolTransition` 确认修改 `desktopBoot`（新增 `capabilities.externalOAuth`）与新增非可选 `desktopHttp` 路由必然要求递增 `shell_protocol`（`desktop-darwin-arm64: 14→15`、`desktop-win32-x64: 15→16`）；同时保留 `capabilities.externalOAuth` 能力声明用于旧壳降级与测试隔离是合理的。但存在生成器接线遗漏（`R1-W5`）与 `desktopHttpError` 错误信封校验冲突（`R1-C2`）。
   - `apps/im-server/src/{schema.sql,db.ts,oauth.ts,auth-config.ts,identity.ts,identity-routes.ts}`：已核实 `auth_oauth_states`（`schema.sql:1244-1258`）与 `auth_oauth_exchanges`（`schema.sql:1260-1270`）仅引用 `users(id)`、不被其他表外键引用、无二级索引，因此 `BEGIN IMMEDIATE` 内重建安全；但 `schema.sql` 先于 `migrate(...)` 执行（`db.ts:46` vs `db.ts:74`），需显式兼容新库与存量库列数差异（`R1-W5`）。
   - `apps/desktop/src/{config/origin.rs,host_server.rs,host_server/auth_routes.rs,host_server/host_control.rs,host_server/sessions.rs,host_server/server_switch.rs,host_server/boot_context.rs,host_server/im_proxy.rs,host_server/startup.rs,lan.rs,tray.rs,local_node/shell.rs}`：已核实单实例转发、`handle_deep_link_url`、冷启动 `load_or_init_host_config`、`persist_auth_session_from_im` 与 `checked_json_response`。发现三处实质缺口：`open_external_url` 明文落盘敏感 URL 到 `open-actions.jsonl`（`R1-C1`）、`handle_oauth_link` 经 `checked_json_response` 透传 IM 对象 `detail` 会变 500（`R1-C2`）、以及 `tray.rs::ensure_main_window` 冷创建窗口分支未消费 `pending_route` 导致短码二次重放登出（`R1-C3`）。
   - `src/IM/frontend/src/{main.tsx,app/providers.tsx,app/router.tsx,app/shell/app-shell.tsx,desktop/desktop-context.ts,desktop/desktop-api.ts,desktop/use-desktop-unsaved-form.tsx,features/auth/{auth-api.ts,auth-session.ts,auth-store.ts,oauth-complete-page.tsx,oauth-buttons.tsx,login-page.tsx,register-page.tsx,optional-invite-field.tsx,join-page.tsx},features/settings/account/account-security-card.tsx}`：已核实 `<AccountAvatarDirectory>` 通过 `<AvatarIdentities key={user?.id ?? ""}>` 包裹 `<RouterProvider router={router} />`（`providers.tsx:38`、`main.tsx:18-20`），发现 `OAuthCompletePage` hash 清理残留竞态（`R1-W2`）、`getDesktopCapability('externalOAuth') !== false` 旧壳逻辑反转（`R1-W3`）与 `RegisterPage` 选填邀请码未解析即发起 OAuth（`R1-W4`）。
2. **架构职责与复用判断**：
   - 方案整体架构方向（D1 Option A：Rust 宿主签发高熵 `desktop_nonce` + 系统浏览器中转 IM + 受校验深链 + 宿主代换短码并隔离 `refresh_token`）与本仓架构红线一致，避免在 WebView 中引入第二套认证态，并正确将 OAuth 状态机下沉至独立模块 `apps/desktop/src/host_server/oauth.rs` 与 `src/IM/frontend/src/{desktop/desktop-oauth-api.ts,features/auth/use-desktop-oauth-flow.ts}`，避免推爆 `desktop-api.ts`（779 行）和 `register-page.tsx`（661 行）的 800 行源码上限（`scripts/check_source_size.py`）。
   - 将 `desktopShellReady` 与 `crewden:navigate` 监听从 `AppShell` 上移至根级 `DesktopRouteAttentionLayout` 合理且避免了登录/注册与已登录态导航链路分裂。
3. **五端对齐矩阵、`JOURNEYS["account"]` 与源码体积**：
   - `## 五端对齐矩阵` 完整覆盖 5 个标准平台行且处置方式合法（`scripts/docs_check.py:986-1028`、`scripts/check_platform_parity.py`）。
   - `JOURNEYS["account"]` 命中判断与 `account/Web`、`account/iOS` 在 `review.md` 的 `retained` 登记说明与 `scripts/ci_change_scope.py:322-330` 一致。
   - 受影响生产文件行数均受控（`identity.ts` 3005、`identity-routes.ts` 1239、`tray.rs` 1549 属存量豁免；其余均 `< 800`，仅 `desktop-api.ts` 为 779 行需注意共享 helper 出口，见 `R1-W6`）。
4. **本次审查安排与录屏/桌面原生验收核查**：
   - 漏选 `product-journey-review` 与 `scripts/check_desktop_acceptance.py` 必检的 `外链与协议` 双端桌面原生验收表（`R1-C4`），并漏写关键旅程录屏计划与新等待/降级 UI 态的桌面紧凑视口体验校验（`R1-W1`）。

### Issues

#### CRITICAL

- **`R1-C1`：`open_external_url` 会将含 `desktop_nonce` / `invite_code` / IM `state` 的完整 OAuth URL 明文写入 `open-actions.jsonl`，违反设计自身的日志脱敏防线**
  - **位置**：`design.md` §3.2（`handle_oauth_start`、`handle_oauth_link`）、§安全与失败路径分析（「日志脱敏」）
  - **证据**：`apps/desktop/src/local_node/shell.rs:190-205` 中 `open_external_url` 在调用系统浏览器前无条件执行：
    ```rust
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({ "action": "external_url", "url": &clean }),
    );
    ```
    而 `handle_oauth_start` 传入的 URL 含 `desktop_nonce=<192-bit-secret>`（及可选 `invite_code`），`handle_oauth_link` 传入的 `authorize_url` 含 IM 签发的 10 分钟单次 `state` 令牌。这直接违背 `design.md` 安全表声明的“宿主日志严禁输出 `code`、`desktop_nonce`、`access_token`、`refresh_token` 或带凭据 URL”。
  - **未修后果**：实时有效的 `desktop_nonce`、邀请码与 OAuth `state` 持久明文落盘在本地日志文件 `open-actions.jsonl` 中，存在本机日志采集/排查泄露敏感授权凭据的安全缺陷。
  - **修订要求**：在 `apps/desktop/src/local_node/shell.rs` 增加脱敏外链打开方法（如 `open_external_url_redacted` 或带脱敏选项的内部函数），向 `open-actions.jsonl` 仅记录剥离 query/fragment 后的安全前缀（如 `scheme://host/path`，或隐藏敏感 query 值），同时仍向 `/usr/bin/open` / `shell_execute_windows_sta` 传递完整目标 URL 并保留 `CREWDEN_SUPPRESS_OS_OPEN=1` 测试开关。

- **`R1-C2`：`handle_oauth_link` 声明为 `jsonRoute` 并受 `checked_json_response` 校验，直接透传 IM 非 2xx JSON 错误会被改写为 `500 Invalid Desktop operation response`**
  - **位置**：`design.md` §1（`desktopHttp.authOAuthLink`）、§3.2.2（`POST /desktop/v1/auth/oauth/link`：“透传上游非 2xx 错误（401/404/422 等）”）
  - **证据**：`scripts/generate-desktop-http.ts:68-73` 会为所有 `jsonRoute` 自动挂载 `checked_json_response` 中间件；`apps/desktop/src/host_server.rs:584-596` 对所有 4xx/5xx 响应强制用 `desktop_http::valid_http_error` 校验响应体，而 `desktopHttpError`（`packages/product-contracts/src/im-http-error.ts:34`）要求 `detail` 必须是 `string`（`z.object({ detail: z.string(), code: z.string().optional(), ... })`）。反观 IM `POST /im/v1/me/oauth/:provider/start`（`apps/im-server/src/identity-routes.ts:863-865`、`identity.ts`）在 403/404/422 等失败路径返回对象结构 `detail`（例如 `{"detail":{"code":"oauth_provider_disabled","message":"..."}}`、`{"detail":{"code":"company_membership_required",...}}`、`{"detail":{"code":"invalid_desktop_nonce","message":"..."}}`）。
  - **未修后果**：凡 IM 返回结构化对象 `detail` 的非 2xx 响应，若原样透传字节流，`checked_json_response` 会校验失败并将其强行改写为 `500 Invalid Desktop operation response`——不仅丢失真实错误码（403/404/422），一旦 401 响应体带对象 `detail` 还会破坏 `authFetch` 的 401 自动续期重放。
  - **修订要求**：在 §3.2.2 明确 `handle_oauth_link` 收到上游 IM 非 2xx 响应时，解析并归一化 `imHttpError` 信封（将 `{ detail: { code, message } }` 转换为 `json_error_code(status, code, message)`，将 `{ detail: string }` 转换为 `json_error(status, detail)`），同时严格保留上游 HTTP 状态码（特别是 `401`，确保 `authFetch` 自动 `forceRefreshSession()` 并重试）。

- **`R1-C3`：`tray.rs` 的 `pending_route` 单次消费方案遗漏冷创建主窗口分支，导致 `useDesktopAttentionReporter` 回放一次性 `#code=` 并立刻踢出刚登录的用户**
  - **位置**：`design.md` §3.3.3（注：实际修改函数为 `apps/desktop/src/tray.rs:355-490` 的 `ensure_main_window`，由 `ensure_main_window_or_report` 调用）
  - **证据**：`design.md` §3.3.3 仅在 `MAIN_WINDOW_LABEL` 已存在并派发 `wv.eval(&js)` 后 `.take()` 消费 `self.pending_route`，并明确写出“仅在窗口尚未创建、需通过 `build_bootstrap_url` 冷启主窗口时保留至首次加载”。但在窗口尚未创建分支（如 `--background` 后台常驻启动后首次唤起，见 `tray.rs:416-490`）：
    1. `build_bootstrap_url(initial_route)` 已将 `/auth/oauth/complete#code=...` 写入 307 重定向，WebView 首次加载已到达该路由；
    2. `OAuthCompletePage` 挂载后立即剥离 `#code=...`，同时 `DesktopRouteAttentionLayout` 内的 `useDesktopAttentionReporter`（`use-desktop-unsaved-form.tsx:66`）上报 `current_route = "${location.pathname}${location.search}"`（**不含 hash**，即 `"/auth/oauth/complete"`）给 `/desktop/v1/attention`；
    3. `tray.rs::update_current_route`（`tray.rs:766-782`）读到尚未消费的 `pending_route = "/auth/oauth/complete#code=..."`，因 `target != "/auth/oauth/complete"` 成立而返回 `navigate_to: "/auth/oauth/complete#code=..."`；
    4. 前端执行 `navigate("/auth/oauth/complete#code=...")` 重放已消费短码，触发 `completeOAuthExchange` 首行 `useAuthStore.getState().clear()`（`auth-session.ts:454`）清空刚建立的会话，随后 IM 返回 `401 oauth_code_invalid`，把刚登录成功的用户踢回 `/login`。
  - **未修后果**：无窗口后台常驻态（`--background`）下经外部浏览器完成 OAuth 登录会稳定触发短码二次重放并立即登出失败；账号绑定同理会重复弹出绑定结果提示。
  - **修订要求**：在 `tray.rs::ensure_main_window` 的**两条**送达分支均在成功送达后立即 `.take()` 消费 `self.pending_route`：（1）已有窗口路径在 `wv.eval(&js)` 成功后；（2）冷创建窗口路径在 `win.add_child(main_wv_builder, ...)` 成功后（此时 `initial_route` 已由 `build_bootstrap_url` 送达 WebView）。同时将文档中函数名更正为 `ensure_main_window`。

- **`R1-C4`：`## 本次审查安排` 漏选 `product-journey-review` 与 CI 强制的桌面原生验收表（`外链与协议`），将跨组件用户旅程降级为纯单测**
  - **位置**：`design.md` §本次审查安排（lines 257–264）
  - **证据**：
    1. `change-design-reviewer/SKILL.md` 明确规定：“凡方案涉及……跨组件用户旅程与容器镜像/安装包等真实交付载体，却在审查安排中漏选 `product-journey-review` / `agent-context-review`，或把证据方法降级为纯静态读码、单测、受控桩或内部 RPC 驱动的，必须作为 `CRITICAL` 阻断项打回修订。”本次改造横跨 Desktop Rust 宿主（外链唤起与协议回调）、远端 IM 服务端与前端认证/账号安全界面，属于典型跨组件用户旅程。
    2. 本次改动修改 `apps/desktop/src/`、`src/IM/frontend/src/` 与 `packages/product-contracts/src/desktop-http.ts` 中的 `open_external` / `deep_link` 路径，必然命中 `scripts/check_desktop_acceptance.py:51` 的 `外链与协议` 检测正则（`open_?(?:external|mail)|...|deep_link|ShellExecuteW`）。CI 要求 `review.md` 具备 `桌面原生验收表` 并逐端登记 `外链与协议 / macOS WKWebView` 与 `外链与协议 / Windows WebView2`（实测或明确诚实 `缺口`，严禁以单测/mock 冒充 `实测`）。
  - **未修后果**：缺少真实端到端旅程独立观察；实施提交 PR 时将在 `scripts/check_desktop_acceptance.py` CI 门禁直接失败。
  - **修订要求**：在 `## 本次审查安排` 中补齐 `product-journey-review`（使用隔离 IM + mock OAuth IdP + 真实 Desktop 宿主/主窗口走通登录、注册、绑定、取消/非法深链拒收与旧版 IM 降级，清晰界定真实 Google/GitHub 个人外部账号豁免范围）以及 `外链与协议` 的双端桌面原生验收表计划（`macOS WKWebView`、`Windows WebView2`）。

#### WARNING

- **`R1-W1`：缺少关键旅程录屏计划（`关键旅程录屏`）及新增桌面等待/降级 UI 态的前端体验核验**
  - **位置**：`design.md` §本次审查安排（lines 257–264）、§4（`oauth-buttons.tsx`、`account-security-card.tsx`）
  - **证据**：按 `docs/development/change-workflow.md#关键旅程录屏` 与 `change-design-reviewer/SKILL.md`，本次在 Desktop 登录页、注册页与账号安全卡片新增了外部浏览器等待提示条（「重新打开」/「取消」）及旧版服务端不支持的降级提示，属于可见交互与等待反馈变化，但 `design.md` 未写明录屏计划（旅程、平台与视口）或客观限制豁免依据；同时未纳入 `frontend-experience-review` / 桌面紧凑视口（`900×600` 及 `380×560` 无整页垂直滚动，`docs/specs/im/desktop-client.md`）核对。
  - **未修后果**：违反 `change-workflow.md#关键旅程录屏` 要求，且存在等待条或降级提示撑破 Desktop 紧凑登录视口的风险。
  - **修订要求**：在 `## 本次审查安排` 补充 1–2 条关键旅程的录屏计划（隔离 mock-OAuth 现场下 Desktop/Web 的等待→回调完成与旧版 IM 降级；若原生桌面录屏受平台条件客观限制，写明具体原因及顺序截图替代方案）并纳入新增交互/紧凑视口体验检查。

- **`R1-W2`：`OAuthCompletePage` 读取 `useLocation().hash || window.location.hash` 但仅用 `window.history.replaceState` 清理 hash，在 `<AvatarIdentities key={user?.id}>` 重挂时残留旧 hash**
  - **位置**：`design.md` §4（`src/IM/frontend/src/features/auth/oauth-complete-page.tsx`）
  - **证据**：`src/IM/frontend/src/app/providers.tsx:38` 将 `<RouterProvider router={router} />` 包裹在 `<AvatarIdentities key={user?.id ?? ""}>` 内，调用 `setSession` 切换 `user.id` 时整个路由树与 `OAuthCompletePage` 会卸载重挂。现有 `oauth-complete-page.tsx:63` 使用 `window.history.replaceState(null, "", window.location.pathname)`，该调用**不会**更新 React Router 单例 `router.state.location.hash`。若改为读取 `useLocation().hash || window.location.hash`，`location.hash` 在整个路由切换前始终保留 `#code=...`；一旦发生重挂或 `pendingExchange` 清理与路由跳转交错，二次触发 `useEffect` 会再次读取旧 `#code=...` 并重放短码，触发 `useAuthStore.getState().clear()` 导致登出。
  - **未修后果**：在真实 Desktop `BrowserRouter` 环境下，特定时序（含 StrictMode、同账号重登或重挂完成前后）可能二次发起 `/im/v1/auth/oauth/exchange` 导致登录失败。
  - **修订要求**：在消费 `#code=` / `#error=` 时同时经 React Router 清理 hash（或使用模块级已消费 `code` 记录表 / `lastHandledCode` 闩锁配合 `navigate(location.pathname, { replace: true })`），确保同一 `code` 在组件重挂或重复 effect 下绝不发起二次交换。

- **`R1-W3`：`resolveOAuthClientMode` 使用 `getDesktopCapability('externalOAuth') !== false`，会把未声明该能力的旧版 Desktop 壳误判为支持**
  - **位置**：`design.md` §4（`use-desktop-oauth-flow.ts`）
  - **证据**：`src/IM/frontend/src/desktop/desktop-context.ts:229-233` 中 `getDesktopCapability` 返回 `boolean | undefined`。所有旧版 Desktop 宿主（`shell_protocol <= 14/15`）注入的 `capabilities` 仅含 `imageViewer` 与 `directoryPicker`，`capabilities.externalOAuth` 为 **`undefined`** 而非 `false`。按设计中的 `!== false` 判断会返回 `true`，在旧壳上渲染可点击按钮并请求不存在的 `/desktop/v1/auth/oauth/start`（404），直接违背 `spec.md`「连接旧版 IM 服务端或旧版宿主能力缺失时优雅降级」场景。
  - **未修后果**：旧版 Desktop 壳或未声明 `externalOAuth: true` 的宿主环境无法优雅降级，用户点击后触发 404 错误。
  - **修订要求**：改为严格肯定判断 `getDesktopCapability('externalOAuth') === true`（并在前端单测中为新版 Desktop 用例显式提供 `capabilities: { externalOAuth: true }`，为旧壳降级用例省略该字段）。

- **`R1-W4`：`RegisterPage` 点击 OAuth 前未调用 `resolveInviteCodeForSubmission()`，表内选填邀请码存在竞态丢码与无效/跨站邀请绕过风险**
  - **位置**：`design.md` §4（`register-page.tsx`：“完整透传 `returnTo`、`effectiveInviteCode`、`locale`”）
  - **证据**：`src/IM/frontend/src/features/auth/register-page.tsx:96, 159-169` 的 `effectiveInviteCode` 仅读取防抖完成后的 `optionalInvite.validPreview?.code`（`optional-invite-field.tsx:92` 防抖 220ms），而 `handleOAuth` 不像 `requestEmailCode`（line 189）和 `handleSubmit`（line 274）那样调用 `resolveInviteCodeForSubmission()`。用户粘贴有效邀请码后若在 220ms 内立即点击 Google/GitHub，`effectiveInviteCode` 为空，用户会无邀请码注册落入 `pending` 审批态；若填入了无效或跨站邀请码，点击 OAuth 也会静默忽略校验错误继续发起登录。
  - **未修后果**：违背 `spec.md`「注册页（含受邀链接或表内选填有效邀请码）点击第三方登录」验收场景。
  - **修订要求**：在 `RegisterPage` 的 OAuth 点击处理中，对非 URL 受邀场景先 `await resolveInviteCodeForSubmission()`（校验失败或命中跨站邀请时中止并交由现有表单原位提示/跨站确认，校验成功则使用返回的 `code` 及对应 `previewAgent`），并在 `optionalInvite.busy || Boolean(optionalInvite.crossTarget)` 时禁用 OAuth 按钮。

- **`R1-W5`：缺少 `scripts/generate-desktop-http.ts` 路由/常量注册清单与 `db.ts` 迁移对新库/存量库列差异的明确约束**
  - **位置**：`design.md` §1（`packages/product-contracts`）、§2.1（`apps/im-server/src/db.ts`）
  - **证据**：
    1. `scripts/generate-desktop-http.ts:24-96` 维护硬编码的 `handlers` 映射与 `clients` 导出数组。新增 `authOAuthStart` / `authOAuthLink` / `authOAuthCancel` / `authOAuthExchange` 必须同步登记 `handlers`，且 `authOAuthExchange` 必须加入 `clients` 数组才会生成 `desktop_http::AUTH_OAUTH_EXCHANGE` 常量（§1 未列出此文件变更）。
    2. `apps/im-server/src/db.ts:46-74` 先执行 `schema.sql` 再进入 `migrate(...)`。因此全新数据库执行 `desktop-oauth-client-v1` 时，`auth_oauth_states` 已有 14 列（含 `desktop_nonce`）及新 `CHECK`；存量旧库则只有 13 列且无 `desktop_nonce`。若迁移使用 `SELECT *` 或假设存在/不存在 `desktop_nonce` 均会在其中一类库失败。
  - **未修后果**：代码生成无法编译通过或测试/生产启动迁移报错。
  - **修订要求**：在 §1 补充 `scripts/generate-desktop-http.ts`（`handlers` 与 `clients` 变更）；在 §2.1 明确 `desktop-oauth-client-v1` 先检查表定义是否已包含 `'desktop'` 且含 `desktop_nonce` 列（全新库跳过重建），重建旧库时显式列出 13 个既有列名执行 `INSERT INTO ... SELECT ... WHERE consumed_at IS NULL AND expires_at > ?`。

- **`R1-W6`：三处跨端边界细节未收口（Windows 大写深链路径匹配、LAN 工作区 `im_api_client` 及 `desktop-api.ts` 779/800 行导出边界）**
  - **位置**：`design.md` §3.1、§3.2.2（`handle_oauth_link`）、§3.3.1（`origin.rs`）、§4（`desktop-oauth-api.ts`）
  - **证据**：
    1. `url::Url::parse("CREWDEN-DESKTOP://AUTH/CALLBACK?...")` 只会将 scheme 和 host（`auth`）转为小写，**不会**转换 path（仍为 `/CALLBACK`）。若 `classify_deep_link_oauth` 仅做大小写敏感路径匹配，Windows 全大写转发会误判为 `NotOAuthUrl` / `Invalid`。
    2. `handle_oauth_link` 需调用 `state.im_api_client(&storage_key)`（而非 `state.http_client()`）以遵循 LAN 工作区直连绕过代理策略（`apps/desktop/src/lan.rs:288-294`）；同时 `lan::relocate` 变更 `im_origin` 与 `context_epoch` 时建议同步清空 `pending_oauth_flows`。
    3. `src/IM/frontend/src/desktop/desktop-api.ts:116-150` 当前为 **779 行**（距 `scripts/check_source_size.py` 800 行阻断红线仅剩 21 行），且 `hostFetchJson` / `authedDesktopJson` 为模块私有未导出函数；若不在设计中明确导出方式或拆出轻量基础传输模块，实施时容易重复造轮子或把 `desktop-api.ts` 推超 800 行。
  - **未修后果**：Windows 大写深链兼容失效、LAN 环境代理异常、或触发 CI 源码体积阻断。
  - **修订要求**：在 §3.3.1 明确 path 段使用 `eq_ignore_ascii_case`；在 §3.2.2 明确使用 `state.im_api_client(&storage_key)` 并在 §3.1 补充 `lan::relocate` 清理；在 §4 明确将 `hostFetchJson` / `authedDesktopJson` 导出（或抽入极简共享 helper）供 `desktop-oauth-api.ts` 复用并保证 `desktop-api.ts <= 800` 行。

### Recommendations

- **`R1-R1`**：在 `apps/im-server/src/identity-routes.ts` 的 `oauthCallback` 中，若消费到的 `desktop` `stateRow` 意外缺少非空 `desktop_nonce`（如异常数据行），防御性回退至 Web 错误页 `${base}/auth/oauth/complete#error=oauth_state_invalid`，绝不构造空 `desktop_nonce=` 的桌面深链。
- **`R1-R2`**：`packages/product-contracts/src/im-identity-http.ts:328-341` 的私有 `request()` 辅助函数当前仅在 `options.browser === true` 时附加 `credentials: 'include'`；建议在 §1 顺手注明为 `request()` 增加独立 `credentials?: RequestCredentials` 选项以服务 `oauthExchange(code, 'desktop')`。另因 `desktop-shell-protocol.json` / `node-update.ts` 的 `shell_protocol` 递增可能与 `develop` 上并行 PR 冲突，合入前 rebase 后务必重跑 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol`。

### Author Resolutions (Round 1)

| Finding | Severity | Resolution in `design.md` |
|---|---|---|
| `R1-C1` | CRITICAL | 新增 §3.2 脱敏外链打开辅助函数 `open_external_url_redacted`（`apps/desktop/src/local_node/shell.rs`），向 `open-actions.jsonl` 仅记录剥离 query/fragment 后的 `scheme://host[:port]/path`（加 `"redacted": true`），绝不落盘 `desktop_nonce`、`invite_code` 或 IdP `state`，同时向 OS 浏览器传递完整 URL 并保留 `CREWDEN_SUPPRESS_OS_OPEN=1`；`handle_oauth_start` 与 `handle_oauth_link` 均改用该函数，并补充 Rust 单测断言 `open-actions.jsonl` 不含敏感参数。 |
| `R1-C2` | CRITICAL | 在 §3.3.2（`handle_oauth_link`）明确对上游 IM 非 2xx 响应执行错误信封归一化：将 `{ detail: { code, message } }` 转换为符合 `desktopHttpError`（`checked_json_response`）的 `json_error_code(status, code, message)` / `json_error(status, detail)`，严格保留原始 HTTP 状态码（含 `401` 触发前端 `authFetch` 自动 `forceRefreshSession()` 重试及 `403`/`404`/`422`/`429` + `Retry-After`），避免被改写为 `500 Invalid Desktop operation response`。 |
| `R1-C3` | CRITICAL | 在 §3.4.3 更正函数名为 `tray.rs::ensure_main_window`，并明确在**已有主窗口**（`wv.eval` 后）与**冷创建主窗口**（`win.add_child` 成功后）两条分支均立即 `.take()` 消费 `self.pending_route`，彻底消除 `--background` / 托盘冷建窗口后 `/desktop/v1/attention` 回放 `#code=` 导致刚登录用户被踢回 `/login` 的竞态，并补充 `tray.rs` 双分支单测。 |
| `R1-C4` | CRITICAL | 在 `## 本次审查安排` 补齐 `product-journey-review`（隔离 IM + mock OAuth IdP + 真实 Desktop 宿主/主窗口，明确个人 Google/GitHub 凭据豁免边界）与 `### 桌面原生验收表要求`（精确 7 列表头 `桌面操作 \| 客户端 \| 验收 \| 受审提交 \| 系统输入 \| 最终观察 \| 证据或原因`，覆盖 `外链与协议` 的 `macOS WKWebView` 与 `Windows WebView2`，对接 `scripts/check_desktop_acceptance.py` 及 PR `桌面操作范围：外链与协议`）。 |
| `R1-W1` | WARNING | 在 `## 本次审查安排` 纳入 `frontend-experience-review`（含 `900×600` / `380×560` 紧凑桌面视口无整页滚动核验）并新增 `### 关键旅程录屏计划`（2 条核心旅程、平台视口与客观受限时的顺序截图替代说明）。 |
| `R1-W2` | WARNING | 在 §4 `oauth-complete-page.tsx` 明确同时引入模块级 `consumedCodes` 闩锁与 React Router `navigate(location.pathname, { replace: true })` 真实清理 `router.state.location.hash`，防止 `<AvatarIdentities key={user?.id}>` 重挂时二次读取 `#code=` 触发 `clear()` 登出，并补充对应前端单测。 |
| `R1-W3` | WARNING | 在 §4 `use-desktop-oauth-flow.ts` 与 `account-security-card.tsx` 将旧壳能力判断收紧为严格肯定判断 `getDesktopCapability('externalOAuth') === true`（旧壳返回 `undefined` 必然走优雅降级），并明确前端单测分别覆盖新壳显式 `capabilities: { externalOAuth: true }` 与旧壳缺省降级。 |
| `R1-W4` | WARNING | 在 §4 `register-page.tsx` 明确非 URL 受邀场景点击 OAuth 时将 `handleOAuth` 改为 `async` 并先 `await resolveInviteCodeForSubmission()`（校验失败或跨站邀请中止，成功透传解析后的 `code` 与 `previewAgent`），同时在 `optionalInvite.busy \|\| Boolean(optionalInvite.crossTarget)` 时禁用 `OAuthButtons`。 |
| `R1-W5` | WARNING | 在 §1 补充 `scripts/generate-desktop-http.ts` 的 `handlers` 与 `clients` 精确注册清单；在 §2.1 明确 `desktop-oauth-client-v1` 迁移先检查表 DDL 与列信息（全新库幂等跳过），存量旧库重建时显式列出既有 13 列 / 8 列执行 `INSERT INTO ... SELECT ... WHERE consumed_at IS NULL AND expires_at > ?`（严禁 `SELECT *`）。 |
| `R1-W6` | WARNING | 三项均已收口：（1）§3.4.1 `origin.rs` 明确对 `auth` host 与 `callback`/`link` path 段均使用 `eq_ignore_ascii_case`，完整兼容 Windows 全大写 `CREWDEN-DESKTOP://AUTH/CALLBACK`；（2）§3.3.2 `handle_oauth_link` 改用 `state.im_api_client(&storage_key)`，§3.1 补充 `lan::relocate` 同步清空 `pending_oauth_flows`；（3）§4 明确 `desktop-api.ts` 仅导出既有 `hostFetchJson`/`authedDesktopJson`（净增 0 行，维持 779 ≤ 800 行）供 `desktop-oauth-api.ts` 复用。 |
| `R1-R1` | Recommendation | 在 §2.3 `oauthCallback` 增加防御性校验：`desktop` `stateRow` 若意外缺少有效 `desktop_nonce`，直接回退至 Web 错误页 `${base}/auth/oauth/complete#error=oauth_state_invalid`，绝不构造空 `desktop_nonce=` 深链。 |
| `R1-R2` | Recommendation | 在 §1 明确为 `im-identity-http.ts` 私有 `request()` 增加独立 `credentials?: RequestCredentials` 选项以服务 `oauthExchange(code, 'desktop')`，并注明合入 `develop` 前若并行 PR 递增过 `shell_protocol` 须 rebase 后重跑 `scripts/generate-desktop-http.ts --ack-shell-protocol`。 |


## Round 2

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `83f91eff-0f39-416b-a71a-72fb623ce151`)
- **Review target**: `docs/changes/feat-1245-desktop-oauth-external-relay/{spec.md,design.md}` @ worktree HEAD `4b4e800b0` (revised `design.md` after Round 1)
- **review_mode**: `closure`
- **mode_reason**: Re-verifying closure of all Round 1 findings (`R1-C1`..`R1-C4`, `R1-W1`..`R1-W6`, `R1-R1`, `R1-R2`) and checking for regressions introduced by the Round 1 revisions; unchanged architecture, scope, and five-platform matrix retained from Round 1.
- **started_at**: `2026-12-29T10:21:46+08:00`
- **completed_at**: `2026-12-29T10:23:10+08:00`
- **duration**: `1m24s`

### Verdict

**Approved** — **0 CRITICAL, 0 WARNING**

### Coverage 与证据

- `retained_from: Round 1`：总体 D1 Option A 架构边界、`spec.md` 需求与场景覆盖、`## 五端对齐矩阵`（5 个平台行及处置方式）、`JOURNEYS["account"]` 门禁投影及生产文件 800 行红线分析均未发生破坏性变化，沿用 Round 1 已核实证据。
- 本轮逐项核对 `design.md` 修订文本与现有代码库组装入口（`apps/desktop/src/local_node/shell.rs`、`apps/desktop/src/host_server.rs`、`apps/desktop/src/tray.rs`、`apps/desktop/src/lan.rs`、`packages/product-contracts/src/im-http-error.ts`、`scripts/generate-desktop-http.ts`、`scripts/check_desktop_acceptance.py`、`scripts/check_change_unit_archived.py`、`apps/im-server/src/schema.sql`、`apps/im-server/src/db.ts`、`src/IM/frontend/src/desktop/desktop-api.ts`、`src/IM/frontend/src/features/auth/{oauth-complete-page.tsx,register-page.tsx}`）：
  - 核实 `design.md` §2.1 显式列出的 `auth_oauth_states`（13 列）与 `auth_oauth_exchanges`（8 列）与 `apps/im-server/src/schema.sql:1244-1270` 逐列完全一致。
  - 核实 `design.md` §1 `scripts/generate-desktop-http.ts` 的 `handlers` 路径（`oauth::handle_oauth_*`、`handle_im_auth_oauth_exchange`）与 `host_server.rs` 既有子模块命名约定（`image_viewer::*`、`directory_picker::*`）一致。
  - 核实 `design.md` `## 本次审查安排` 已选中 `product-journey-review` 与 `frontend-experience-review`，且 `### 桌面原生验收表要求` 的 7 列表头与 `scripts/check_desktop_acceptance.py:34` 完全匹配，不会误触发 `agent-context-review`（位于「说明」列而非「能力」列）。

### 历史问题闭环

| 原 Issue ID | Author Resolution 摘要 | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 新增 §3.2 `open_external_url_redacted` 剥离 query/fragment 写 `open-actions.jsonl`，OAuth 登录与绑定均改用该函数并补单测 | `design.md` §总体时序、§3.2、§3.3.1–3.3.2、§安全表、§自动化验证清单 #3 均已闭合；与 `local_node/shell.rs:190-205` 一致 | `closed` |
| `R1-C2` | §3.3.2 明确 `handle_oauth_link` 将 IM `{ detail: { code, message } }` 归一化为 `desktopHttpError` 并保留状态码（含 401）与 `Retry-After` | `design.md` §3.3.2、§安全表、§自动化验证清单 #3；归一化产物满足 `im-http-error.ts:34` 与 `host_server.rs:584-596` `checked_json_response` | `closed` |
| `R1-C3` | §3.4.3 更正为 `tray.rs::ensure_main_window`，已有窗口（`wv.eval` 后）与冷创建窗口（`win.add_child` 成功后）双分支均 `.take()` 消费 `pending_route` | `design.md` §3.4.3、§安全表、§自动化验证清单 #3；与 `tray.rs:355-490` 及 `update_current_route` 行为闭环 | `closed` |
| `R1-C4` | `## 本次审查安排` 补齐 `product-journey-review`（含 mock OAuth IdP 不可豁免边界）与 `### 桌面原生验收表要求`（`外链与协议` 双端精确 7 列表） | `design.md` §本次审查安排、§桌面原生验收表要求；满足 `change-design-reviewer/SKILL.md` 与 `scripts/check_desktop_acceptance.py:34,51` | `closed` |
| `R1-W1` | 纳入 `frontend-experience-review`（含 `900×600`/`380×560` 紧凑视口）并补充 `### 关键旅程录屏计划`（2 条核心旅程及客观受限替代方案） | `design.md` §本次审查安排、§关键旅程录屏计划、§4 `oauth-buttons.tsx` | `closed` |
| `R1-W2` | §4 `oauth-complete-page.tsx` 增加模块级 `consumedCodes` 闩锁并通过 React Router `navigate(location.pathname, { replace: true })` 真正清理 `location.hash` | `design.md` §4 `oauth-complete-page.tsx`、§安全表、§自动化验证清单 #4；消除 `<AvatarIdentities key={user?.id}>` 重挂重放隐患 | `closed` |
| `R1-W3` | §4 `use-desktop-oauth-flow.ts` 与 `account-security-card.tsx` 改为严格肯定判断 `getDesktopCapability('externalOAuth') === true` 并补新/旧壳双用例 | `design.md` §4、§安全表、§自动化验证清单 #4；旧壳返回 `undefined` 正确降级 | `closed` |
| `R1-W4` | §4 `register-page.tsx` 的 `handleOAuth` 改为 `async` 先 `await resolveInviteCodeForSubmission()`，并在 `optionalInvite.busy \|\| Boolean(optionalInvite.crossTarget)` 时禁用按钮 | `design.md` §4 `register-page.tsx`、§自动化验证清单 #4；与 `optional-invite-field.tsx` 防抖语义闭合 | `closed` |
| `R1-W5` | §1 补齐 `scripts/generate-desktop-http.ts` `handlers`/`clients` 清单；§2.1 明确全新库跳过重建、存量旧库显式 13/8 列迁移（禁 `SELECT *`） | `design.md` §1、§2.1、§自动化验证清单 #2；列名与 `schema.sql:1244-1270` 精确一致 | `closed` |
| `R1-W6` | §3.4.1 `origin.rs` 大小写不敏感匹配 path；§3.3.2 改用 `state.im_api_client(&storage_key)` + §3.1 `lan::relocate` 清空；§4 `desktop-api.ts` 仅导出两 helper（维持 779 ≤ 800 行） | `design.md` §3.1、§3.3.2、§3.4.1、§4、§自动化验证清单 #1/#3 | `closed` |
| `R1-R1` | §2.3 `oauthCallback` 对缺失有效 `desktop_nonce` 的 `desktop` `stateRow` 防御性回退 Web 错误页 | `design.md` §2.3、§自动化验证清单 #2 | `closed` |
| `R1-R2` | §1 为 `im-identity-http.ts` `request()` 补充独立 `credentials?: RequestCredentials` 选项并注明 rebase 后重跑 `--ack-shell-protocol` | `design.md` §1 | `closed` |

### Issues

无（0 CRITICAL, 0 WARNING）。

### Recommendations

无新增建议。
