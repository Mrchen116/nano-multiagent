# Code Review & Closure — `feat-1245-desktop-oauth-external-relay`

## 范围与版本

- **Change Unit**: `feat-1245-desktop-oauth-external-relay` (Full, R3-03 / Decision D1 Option A)
- **Base Ref**: `origin/develop` (`4b4e800b0`)
- **Reviewed HEAD**: `93b69a6a5fb58468d0707368d61b8287bad81776`
- **Validated At**: `93b69a6a5fb58468d0707368d61b8287bad81776`
- **Spec Delta**: `aligned`（`docs/specs/im/auth-tenancy.md`、`docs/specs/im/desktop-client.md`）
- **Overall Verdict**: `Approved`

## 审查结果

| 审查维度 | 能力与执行者 | 判断 | 关键结论与证据 |
|---|---|---|---|
| 四层代码实现与安全边界（Contracts / IM Server / Desktop Rust / Frontend） | `change-code-review`（独立 Code Reviewer，只读全量审查 `eb4c103ca` + `CR-01` 补丁 `93b69a6a5`） | pass | 0 阻塞缺陷；`oauthClients` 扩展 `desktop`、13 列/8 列 SQLite 历史表迁移与新库幂等跳过、192-bit `desktop_nonce` 单次消费防 CSRF/跨团队/错用户、`open_external_url_redacted` 脱敏写盘、`handle_oauth_link` 规范化错误封装保 401/429、`tray.rs` 现有窗口与冷建窗口双路径消费 `pending_route`、前端 `externalOAuth === true` 与 `resolveInviteCodeForSubmission()` 均验证闭合；已顺手关闭独立审查建议项 `CR-01`（`OAuthCompletePage` 快速失败防 `unhandledrejection`）。 |
| 最终规范 Delta 校对 | `change-code-review`（`corrected-delta`） | aligned | `docs/specs/im/auth-tenancy.md` 与 `docs/specs/im/desktop-client.md` 与实际 wire 契约、安全边界及旧 IM/旧壳降级行为一致，无冲突条款。 |
| 跨进程端到端用户旅程验证 | `product-journey-review`（真实编译 `crewden-desktop.exe --headless-host` + 真实 `apps/im-server` Node 进程 + Mock OAuth IdP） | pass | 隔离 loopback 实跑通过完整旅程（`imOrigin=http://127.0.0.1:57490`, `desktopPort=57501`）：校验 `externalOAuth: true` 与 `desktop_oauth_supported: true`、`POST /desktop/v1/auth/oauth/start` 脱敏记录 `open-actions.jsonl`、拒绝伪造 Windows 大写 `CREWDEN-DESKTOP://AUTH/CALLBACK`、`cancel` 取消、完整 `start -> callback -> POST /im/v1/auth/oauth/exchange` 将 `refresh_token` 持久化至 `sessions.json` 并剥离返回体保留 `is_new_user`/`return_to`，以及 `/desktop/v1/auth/oauth/link` 携带 Bearer 调通 IM `/im/v1/me/oauth/github/start`；注：个人真实 Google/GitHub 账号与安装版 OS 协议弹框拉起 GUI 窗口因环境限制豁免并在下方桌面原生验收表诚实标为 `缺口`。 |
| 桌面等待条、旧版降级与紧凑视口交互检查 | `frontend-experience-review`（前端组件集成测试 + 样式与构建核验） | pass | `desktop-oauth-flow.test.tsx` + `auth-phase1-flows.test.tsx` + `auth-session.test.ts` + `account-page.test.tsx` 共 46/46 通过，`tsc -b --noEmit` 与 `vite build` 0 错误；等待条提供「重新打开浏览器」与「取消」、旧 IM / 旧桌面壳明确隐藏不可用 OAuth 按钮并展示降级指引，紧凑登录视口布局保持无冗余滚动。 |
| 契约生成、源码体积、测试体积与仓库治理门禁 | `ci-contracts`（自动门禁脚本全量验证） | pass | `generate-desktop-http.ts --check`、`generate-client-contracts.ts --check`、`http-contracts.test.ts`（6/6）、IM OAuth + 契约清单（10/10）、Desktop Rust 全库（265/265）、`check_source_size.py`（0 阻断）、`test_test_naming_and_size_contract.py`（2/2，3 个新测试文件均 <= 332 行）、`check_change_unit_archived.py`、`check_platform_parity.py` 与 `check_desktop_acceptance.py` 全部通过。 |

## 多端旅程保留说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 浏览器 Web 端账号安全页 OAuth 绑定与解绑流程保持既有 `client: "web"` + `X-IM-Session: browser` 契约不变，已通过 `account-page.test.tsx` 与 `desktop-oauth-flow.test.tsx` 回归验证 |
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | iOS 端继续使用既有 `client: "ios"` 与 `crewden://auth/callback` / `crewden://auth/link` 原生深链契约，本单仅新增 `client: "desktop"` 与可选 `desktop_oauth_supported` 字段，已同步重新生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js` |

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 外链与协议 | macOS WKWebView | 缺口 | `93b69a6a5` | 点击登录/注册/账号绑定 OAuth 拉起系统默认浏览器，授权后经 `crewden-desktop://auth/callback` 或 `auth/link` 返回桌面客户端 | 当前执行环境为 Windows，未在 macOS 真机安装版完成外部浏览器与 `crewden-desktop://` 深链唤起实测；已完成 macOS `#[cfg]` 静态审查、`open_external_url_redacted` 与全套跨端协议单测 | macOS 原生编译与安装版真机协议接力依赖 macOS CI 及真机安装版验收补齐；Rust/IM/前端核心逻辑已在 Windows 全量单测与跨进程 loopback 联调通过 |
| 外链与协议 | Windows WebView2 | 缺口 | `93b69a6a5` | 点击登录/注册/账号绑定 OAuth 拉起系统默认浏览器，授权后经 `crewden-desktop://auth/callback` 或 `auth/link` 返回桌面客户端 | 已通过真实编译的 `crewden-desktop.exe --headless-host` + 真实 `apps/im-server` loopback 跨进程端到端验证及 Rust 265/265 单测，但尚未在签名安装版真机交互窗口中完成外部浏览器点击系统协议弹框回唤 WebView2 实测 | 签名安装版 Windows 注册表协议唤起与真实 Google/GitHub 凭据回归待发布候选安装版真机验收补齐 |

## Findings 与关闭

- **已关闭（`CR-01`, non-blocking）**：`src/IM/frontend/src/features/auth/oauth-complete-page.tsx` 在 `location.hash` 剥离早退期间若 `completeOAuthExchange` 在微任务内快速失败可能短暂触发 `unhandledrejection`。已在 `93b69a6a5` 于 `beginExchangeOnce` 中挂载 `void entry.promise.catch(() => {})` 消除该窗口并重跑 `desktop-oauth-flow.test.tsx` + `auth-phase1-flows.test.tsx`（14/14）与 `tsc` 通过。
- **非阻断后续建议（`CR-02`/`CR-03`）**：生产代码已独立审验正确，后续可在迭代中按需补充 `oauth_relay.rs` 中 `wrong_user`/`lan::relocate` 与 `RegisterPage` 非法内联邀请码阻断的附加单测。
- **当前存活阻塞 Findings**：无。

## 流程收口

- **归档路径**: `docs/changes/archive/feat-1245-desktop-oauth-external-relay/`
- **总评**: Approved
- **开放问题**: 无
