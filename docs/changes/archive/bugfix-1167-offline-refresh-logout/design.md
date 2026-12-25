# bugfix-1167: 断网重连后 Desktop 误退回登录页 — 技术方案

> 对齐: incident.md v1

## Changelog

## 现状分析

### 涉及范围

- `apps/im-server/src/identity.ts`（`refresh()`、`issuePair()`、`decode()`）：当前对非浏览器客户端（Desktop / iOS）采用一次性轮换 `refresh_hash`，旧 `refresh_token` 在服务端处理完即刻作废；与 `refreshBrowser()` 的稳定可撤销语义分裂。全文件仅 `refresh()` 向 `issuePair()` 传递 `sid`/`oldJti`。
- `apps/desktop/src/host_server/sessions.rs`（`exchange_refresh_token()`、`refresh_stored_session_serialized()`、`RefreshFlight`、`clear_auth_session_for_origin()`）：
  - 当前将上游 `/im/v1/auth/refresh` 返回的 `401 || 403` 均视为会话失效并直接清空 `sessions.json`、`read-history`、`sidebar-state`，且未向 `desktop-host.log` 记录脱敏诊断日志。
  - `RefreshFlight` 单飞槽位在完成 `send_replace` 后不清理 `state.refresh_flight`，原实现依赖刷新后 `entry.refresh_token` 必然变化（`T1 -> T2`）来避免新调用加入已结案 flight；在稳定同秒 JWT 或 `403 -> 503` 保留 token 场景下会误复用已结案 flight。
- `apps/desktop/src/host_server/identity.rs`（`authenticate_at()`）：当前将上游 `GET /im/v1/auth/me` 返回的 `403` 与 `401` 一并改写为 `401 Unauthorized ("Invalid or expired session")`，而 IM 服务端 `/im/v1/auth/me`（`requireActive = false`）从不返回 `403`，代理/WAF `403` 会被伪造成认证失效并诱发无效 refresh。
- `apps/desktop/src/notifications/reads.rs`、`apps/desktop/src/notifications.rs` 与 `apps/desktop/src/delivery_receipts.rs`（`stream_credentials()`、`stream_read()`、`run_single_session_stream_with_receipts()`）：当前在重连前通过 `retry.token.take()` 消费尚有效的 `access_token`，并在 `GET /im/v1/auth/me` 遇到传输错误、超时、`5xx` 或 `2xx` 断流读体失败时未区分 `401`，直接回落调用 `refresh_stored_session_serialized()`；同时 `delivery_receipts.rs:172` 与 `reads.rs:78` 均在无 token / 收到 `401` 时调用 `stream_credentials(..., None)`。
- `src/IM/frontend/src/features/auth/auth-session.ts`（`startRefresh()`、`restoreSession()`）：当前对 `refreshTokens()` 抛出的 `401 || 403` 一律调用 `useAuthStore.getState().clear()` 清空登录态与本地缓存。

### 既有约束

- 遵守 `AGENTS.md` 包边界：`apps/im-server`、`apps/desktop`、`src/IM/frontend`、`src/IM/ios` 继续通过既有 `/im/v1/auth/refresh` 契约交互，不新增运行时依赖或变更数据库表结构。
- 保持既有安全不变量：退出登录（`POST /im/v1/auth/logout`）、成员停用（`transition(..., "suspend")`）、改密与重置密码（`auth_epoch` 递增与 `revokeAllUserSessions`）、设备撤销（`revokeSoloDevice`）、会话到期（`expires_at <= now`）及 `browser_session` 与程序会话隔离必须立即生效。
- 保持向后兼容：不改变 `ProgramSession` 响应结构（仍返回标准三段 JWT `access_token`、`refresh_token` 与 `user`），已登录的存量 Desktop / iOS 设备在 IM 服务端升级后无需重新登录。
- 日志不得泄露 `access_token`、`refresh_token`、`Bearer ...` 或 Cookie 凭据。

### 可复用能力

- **复用** `apps/im-server/src/identity.ts` 既有的 `auth_sessions` 表结构与 `decode(token, "refresh")` / `revokeSession()` / `revokeAllUserSessions()` 机制，无需新增迁移或数据库列。
- **复用** `apps/desktop/src/host_server/sessions.rs` 既有的 `RefreshFlight` 单飞串行化与 `append_host_log` 日志通道。
- **沿用** `src/IM/ios/NanoIM/Client/Session.swift` 既有客户端逻辑：iOS 端仅在 `access == nil` 或明确 `401` 时触发 `refresh()`，且仅在 `status == 401` 时清理 Keychain（不对 `403` 清盘），服务端改为设备级稳定可撤销续期后 iOS 自动受益。

### 相关历史

- 既有 `docs/specs/im/auth-tenancy.md` 此前已将 Web 浏览器从轮换令牌迁移为稳定不可消耗 Cookie（`refreshBrowser()`），但程序客户端仍保留了早期单次轮换设计。
- `docs/specs/im/desktop-client.md` 已明确「短暂断网不误退登录，仅服务端明确拒绝凭据或账号停用时才清除内容与本地缓存」。

## 架构总览

改动落在认证续期链路的 3 个边界（IM 服务端续期语义、Desktop 宿主/身份校验/通知重连容错、Web 前端刷新错误处理），不引入新组件：

```mermaid
flowchart LR
  subgraph Desktop["Crewden Desktop (macOS & Windows)"]
    Notif["notifications daemon\n(reads.rs / notifications.rs /\ndelivery_receipts.rs)"]
    WebUI["WebView / Web Frontend\n(auth-session.ts)"]
    Host["Desktop Host\n(sessions.rs / identity.rs)"]
    Notif -->|"IM_ME 仅 401 才 refresh;\n网络/5xx/断流保留 access_token"| Host
    WebUI -->|"POST /im/v1/auth/refresh\n仅 401 清登录态; 403 重试"| Host
  end
  subgraph IM["IM Server (apps/im-server)"]
    Auth["identity.ts\nextendProgramSession()\n保留同 sid+jti, 滑动延长 exp\n登出/停用/改密/撤销即刻 401"]
  end
  Host -->|"POST /im/v1/auth/refresh\n仅 401 清盘并记脱敏 WARN;\n403 返 503 保会话并记 WARN;\nRefreshFlight 完成后清槽防复用"| Auth
```

- **Before**：程序客户端每次 refresh 都覆写 `refresh_hash` 作废旧令牌；通知守护进程在 `IM_ME` 网络/5xx/断流失败时盲目 refresh 并丢弃有效 `access_token`；Desktop（`sessions.rs` 与 `identity.rs`）和 Web 把中介 `403` 当作会话吊销/认证失效处理且无日志；`RefreshFlight` 依赖 token 变化防止复用已结案 flight。
- **After**：程序客户端续期复用同一 `sid + jti` 并滑动延长 30 天有效期，响应丢失后任意时长重试都幂等成功；通知守护进程仅在明确 `401` 或无 `access_token` 时 refresh；Desktop 与 Web 仅在明确 `401` 时清盘/返回认证失效（Desktop 额外记录脱敏诊断日志），`403` 保留会话按可重试连接异常处理；`RefreshFlight` 显式按未结案状态过滤并在完成时清理槽位。

## 关键决策

1. **程序客户端 `POST /im/v1/auth/refresh` 改为设备级稳定可撤销续期（复用同 `sid + jti`，重签滑动 30 天 `exp`）**
   - **理由**：与用户已确认方案一致，从根源消除「上行到达服务端、回包在断网/代理断开/8 秒超时/进程崩溃中丢失」导致的永久自锁；同时保持标准三段 JWT 格式与 30 天滑动续期，零数据库迁移、零强制重登、天然兼容旧版 Desktop / iOS 客户端；并移除 `issuePair()` 中不再使用的旧旋转分支。
   - **拒绝备选**：保留轮换 + 60s 宽限窗（长时断网或系统休眠超过宽限窗后仍会误退登录，且需新增 DB 状态列与更复杂的并发清理）。
   - **风险与缓解**：设备本地 `refresh_token` 在单次会话期间固定，仍受 `0600` 文件权限 / iOS Keychain 与 `revoked=1` / `auth_epoch` 保护；登出、成员停用、改密、密码重置、设备撤销及 30 天到期仍立即全局失效。

2. **Desktop 后台通知守护进程在 `IM_ME` 遇到传输错误、非 `401` 状态或 `2xx` 断流读体失败时保留 `access_token` 且不触发 refresh**
   - **理由**：`GET /im/v1/auth/me` 在断网、超时、代理故障、上游 `5xx`/`429`/`403` 或响应体截断时均不表明 `access_token` 已失效；盲目丢弃 `retry.token` 并回退 refresh 会放大无效请求与限流消耗。仅当 `IM_ME` 返回明确 `401` 或无可用 `access_token` 时才调用 `refresh_stored_session_serialized`。
   - **拒绝备选**：继续在任意 `IM_ME` 失败时回退 refresh（违背 `reads.rs` 原本不因网络错误刷新会话的设计意图）。

3. **Desktop 宿主（`sessions.rs`、`identity.rs`）与 Web 前端统一为仅 `401` 表示会话/凭据失效，`403` 视为可重试的中介/临时拒绝，并补齐 Desktop 脱敏诊断日志与 `RefreshFlight` 槽位清理**
   - **理由**：`apps/im-server/src/identity-routes.ts` 对程序客户端 `/im/v1/auth/refresh` 与 `/im/v1/auth/me`（`requireActive = false`）均从不返回 `403` 表示会话失效（吊销/过期统一返回 `401`，停用账号在 refresh 返回 `200` + `membership_status` 或在停用时撤销会话）；上游 `403` 只能来自代理、WAF 或网关拦截。对齐 iOS `Session.swift` 仅在 `401` 清盘的策略，避免三端不一致；同时 `RefreshFlight` 不再隐式依赖 `refresh_token` 字符串变化来区分在途与已结案 flight。
   - **风险与缓解**：前端若在同源浏览器环境极罕见遇到跨域 `403`，仍受服务端拒绝保护且不泄漏数据；真实会话失效与主动退出仍由 `401` 立即清盘。

## 接口与数据流

### 1. IM 服务端：`IdentityService.refresh()`（`apps/im-server/src/identity.ts`）

- 输入：有效程序会话 refresh JWT（`POST /im/v1/auth/refresh`）。
- 校验：`decode(token, "refresh")` 校验签名、未过期、`type === "refresh"`、会话存在且 `revoked = 0`、`browser_session = 0`、`expires_at > now`、`session.epoch === user.auth_epoch`、`equal(session.refresh_hash, digest(p.jti))`。
- 续期：抽出 `extendProgramSession(user, p.sid, p.jti)` 执行条件更新：
  `UPDATE auth_sessions SET expires_at=?, last_seen_at=? WHERE session_id=? AND refresh_hash=? AND revoked=0 AND browser_session=0 AND expires_at>? AND epoch=(SELECT auth_epoch FROM users WHERE id=auth_sessions.user_id)`；若受影响行数 `!== 1` 抛出 `401 session revoked or expired`。同步移除 `issuePair()` 中不再被任何调用方使用的旧旋转更新分支。
- 输出：新签发 15 分钟 `access_token`、以同 `sid + jti` 重签发滑动 30 天 `exp` 的 `refresh_token`（`exp - iat === refreshTtl`）以及 `user`。

### 2. Desktop 宿主：`exchange_refresh_token()`、`RefreshFlight` 与 `authenticate_at()`（`apps/desktop/src/host_server/sessions.rs`、`identity.rs`）

- **`RefreshFlight` 单飞生命周期**：
  - 复用条件新增 `f.result.borrow().is_none()`，仅允许合并到仍在途（未结案）的 flight；
  - 后台刷新任务在调用 `sender.send_replace(Some(result))` 前，先获取 `host.refresh_flight` 锁并在当前槽位仍指向本 flight（`Weak::ptr_eq`）时清空槽位，确保同秒返回相同 `refresh_token` 字符串或返回 `503` 后，下一次请求必然发起新的真实刷新而不误读已结案结果。
- **`exchange_refresh_token()` 响应分流与脱敏日志**：
  - 新增错误摘要脱敏辅助函数：优先读取响应 JSON 中的 `detail` 字段；若非 JSON 则读取有界字节并按 UTF-8 字符边界（`chars().take(160)`）截断、折叠控制字符/换行；显式替换剥离请求 `token` 原文以及 `Bearer ...` / `eyJ...` 令牌样式片段，避免代理回显敏感凭据。
  - `code == 401`：Solo 模式沿用 `rebootstrap_active_solo_session`；远端模式先提取脱敏摘要，执行 `clear_auth_session_for_origin(state, storage_key, Some(token))`；**只要确实从 `sessions.by_origin` 移除了该 `storage_key` 的会话**（含切服后非活跃 origin 的延迟清理），即通过 `append_host_log(Some(&state.paths), "WARN", ...)` 记录清理事件（含 `storage_key`、`status=401` 与脱敏摘要），当前活跃 origin 返回 `401`，非活跃 origin 保持既有 `session_changed()` 语义。
  - `code == 403`：**不调用** `clear_auth_session_for_origin`，记录脱敏 `WARN` 日志（`storage_key`、`status=403`、摘要），向前端返回 `503 Service Unavailable`（`"Upstream IM refresh rejected by intermediary (HTTP 403); session preserved"`）。
  - `code >= 500` 或传输/超时错误：保持既有 `503` 行为，保留本地会话。
- **`authenticate_at()`（`apps/desktop/src/host_server/identity.rs`）**：
  - 仅在 `res.status() == reqwest::StatusCode::UNAUTHORIZED` 时返回 `401 Invalid or expired session`；
  - 当上游 `IM_ME` 返回 `FORBIDDEN`（代理/WAF 拦截）时，不再伪造 `401`，直接走可重试上游故障响应（`503 Service Unavailable`），避免诱发前端无效 refresh 或误报认证失效。

### 3. Desktop 后台通知流与回执队列：`stream_credentials()`（`apps/desktop/src/notifications/reads.rs`、`notifications.rs`、`delivery_receipts.rs`）

- 拆清两个职责明确的内部入口（保持 `delivery_receipts.rs` 与 `stream_read` 编译与语义清晰）：
  - `refresh_stream_credentials(host, active) -> Option<(String, Value)>`：用于冷启动（无 token）或明确 `401` 后调用 `refresh_stored_session_serialized` 获取新凭据；`delivery_receipts.rs:172` 与 `reads.rs:78`（`stream_read` 收到 `401` 分支）直接调用该入口。
  - `stream_credentials(host, active, retry_token: &mut Option<String>) -> Option<(String, Value)>`：供 `run_single_session_stream_with_receipts` 传入 `&mut retry.token`（不再提前 `retry.token.take()`）。
- `stream_credentials` 状态机（严格闭合所有分支）：
  1. `lan::check(...).await.ok()?` 失败：保持 `*retry_token` 不变，返回 `None`。
  2. 当 `let Some(token) = retry_token.clone()` 存在时，调用 `GET /im/v1/auth/me`：
     - `Ok(response)` 且 `response.status().is_success()`：解析 JSON `user`；仅当解析成功且 `user["id"] == active.session.user_id` 时返回 `Some((token, user))`。若 `response.json().await` 因弱网断流失败，保持 `*retry_token` 不变并返回 `None`（**绝不回落 refresh**）；若 `user["id"]` 不匹配，返回 `None`（**绝不回落 refresh**）。
     - `Ok(response)` 且 `response.status() == reqwest::StatusCode::UNAUTHORIZED`：仅此分支清空 `*retry_token = None`，随后调用 `refresh_stream_credentials`，成功后写入 `*retry_token` 并返回。
     - `Ok(response)` 且为其他非成功状态（`403`、`429`、`5xx` 等）或 `Err(_)`（网络不可达、超时、代理断开）：保持 `*retry_token` 不变，直接返回 `None` 交由外层退避重试（**绝不调用 refresh**）。
  3. 当 `retry_token.is_none()` 时，调用 `refresh_stream_credentials`，成功后写入 `*retry_token` 并返回。

### 4. Web 前端：`startRefresh()`（`src/IM/frontend/src/features/auth/auth-session.ts`）

- 仅当 `error instanceof AuthApiError && error.status === 401` 时调用 `stopOfflineRecovery()`、`useAuthStore.getState().clear()` 并返回 `{ status: "signed_out" }`。
- `403` 与 `5xx` / 网络错误同样返回 `{ status: "retry" }`，保留 `offline_cached` 或已挂载主界面与本地缓存。
- 同步更新 `restoreSession()` JSDoc 注释（`signed-out (401)`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 修改 `src/IM/frontend/src/features/auth/auth-session.ts`，刷新遇 `403` 时保留登录态与本地缓存并按重试处理，仅 `401` 清盘 | `auth-session.test.ts`、`offline-resilience.test.tsx` |
| `Desktop (macOS)` | `native-sync` | 修改 `apps/desktop/src/host_server/sessions.rs`、`apps/desktop/src/host_server/identity.rs`、`apps/desktop/src/notifications/reads.rs`、`apps/desktop/src/notifications.rs`、`apps/desktop/src/delivery_receipts.rs`：上游 `403` 保会话、`401` 清盘记脱敏日志、`RefreshFlight` 槽位清理、后台通知重连遇网络/5xx/断流不触发 refresh 且保留 `access_token` | `cargo test`（单测 + 真实 `im-server` 跨进程故障注入集成测试） |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共用同一 `apps/desktop/src/host_server/*`、`apps/desktop/src/notifications/*`、`apps/desktop/src/delivery_receipts.rs` 源码，无平台分叉逻辑 | 同 `Desktop (macOS)` Rust 测试集与 CI Windows 构建 |
| `iOS` | `platform-exempt` | iOS `src/IM/ios/NanoIM/Client/Session.swift` 已实现仅在 `access == nil` 或 `401` 时调用 `refresh()`、且仅在 `401` 清 Keychain（不对 `403` 清盘）；本次 IM 服务端改为设备级稳定可撤销 JWT 后 iOS 零改动自动受益并保持协议兼容 | 核对 `Session.swift` 与 `apps/im-server/tests/identity.test.ts` 程序客户端响应格式兼容 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | Node 节点通过设备绑定凭据与中继认证连接 IM，不参与真人交互式 `/im/v1/auth/refresh` 会话续期 | 无 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `G1` | 服务端稳定可撤销 refresh 幂等性与即时吊销（登出/停用/改密/重置/撤销）、Desktop 宿主 `401`/`403` 分流与日志脱敏、`RefreshFlight` 同秒稳定 token 与 `503` 后不复用已结案 flight、`identity.rs` `403` 不伪造 `401`、后台通知重连 `IM_ME` 故障/5xx/断流零 refresh、Web 前端 `403` 保会话、以及 delta-spec 与五端矩阵一致性 | `change-code-review` + `product-journey-review`（合并在同一独立审查者完成，共享同一隔离真栈与测试产物） | 1) 代码与契约审查：核对最终 diff、canonical/delta-spec、`scripts/docs-check` 与 `scripts/check_platform_parity.py`。2) 真实跨组件端到端旅程验证：在隔离临时目录启动真实 `apps/im-server` 进程（隔离 SQLite），经隔离 loopback 故障注入代理对接真实 `apps/desktop` 宿主与后台通知守护进程，实测并核验磁盘 `sessions.json` 与 `desktop-host.log` 原件：(a) `POST /im/v1/auth/refresh` 服务端已提交但代理丢弃回包，随后重连（含同秒重放）仍续期成功、保持已登录态；(b) 代理对 `/im/v1/auth/refresh` 与 `/im/v1/auth/me` 注入 `403` 时保留 `sessions.json`、不返回伪造 `401` 且写入脱敏 `WARN` 日志（零凭据泄露）；(c) 断网/`503` 期间后台通知重连保留 `access_token` 且对真实 `im-server` 零额外 refresh 请求；(d) 在真实 `im-server` 触发显式登出/改密/停用后，下一次 refresh 立即 `401` 清空 `sessions.json` 并写入脱敏 `WARN` 日志。3) 组件回归单测：`pnpm --filter @nano/im-server test`、`cargo test`（`session_lifecycle`、`refresh`、`notifications::reads`、真实跨进程集成用例）、`pnpm --dir src/IM/frontend test`（`auth-session`、`offline-resilience`）。 |

**关键旅程录屏**: 不录 — 本次改动无新增或变更的视觉界面、布局与交互流程，属于服务端会话续期协议语义与客户端断网重试容错修复，通过真实 `im-server` ↔ 故障注入代理 ↔ Desktop 宿主跨进程端到端验证及组件回归测试即可完整验证。

## 契约层增量 (delta-spec)

- `docs/specs/im/auth-tenancy.md`：见 [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)（MODIFIED：程序客户端 `POST /im/v1/auth/refresh` 由单次消耗轮换改为设备级稳定可撤销续期，重放幂等且登出/停用/改密/密码重置/设备撤销立即拒绝）。
- `docs/specs/im/desktop-client.md`：见 [specs/im/desktop-client.md](specs/im/desktop-client.md)（MODIFIED：明确 Desktop 断网/丢回包/后台重连网络故障及 refresh 收到非 `401` 中介 `403` 均不误退登录，仅明确 `401` 才清盘并记录脱敏诊断信息）。
- `docs/specs/im/ios-client.md`：no spec delta（既有 iOS 离线与凭据失效契约已声明仅服务端明确拒绝凭据或账号不可用时退出，无需改写条款）。
- `docs/specs/im/web-chat-ux.md`：no spec delta（不涉及聊天界面与交互变化）。

## 风险与回退

- **风险**：单次会话的 `refresh_token` 在续期后旧 JWT 副本在其剩余有效期内（最多 30 天）若尚未登出/停用/改密仍可续期。
  - **缓解**：与 Crewden 既有 Web 稳定 Cookie 会话与主流商业 IM 安全模型一致；凭据仅保存在本机 `0600` 文件 / iOS Keychain；用户主动退出、成员停用、改密、重置密码、撤销设备或会话过期均立即在服务端全局失效。
- **回退**：改动无数据库 schema 变更，若需回退直接 revert 本次 commit 即可，不影响既有会话表数据。

## 一次性部署迁移

无。服务端不修改 `auth_sessions` 表结构，升级后存量已登录的 Desktop / iOS 会话自动按稳定可撤销模式续期，无需迁移脚本或用户重新登录。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 `apps/im-server`（由跨进程端到端验证测试在独立临时 SQLite 与随机回环端口上按需拉起并在结束时自动清理） | 测试退出自动 `kill` 隔离子进程；若手动验证可用 `kill <pid>` 停止该隔离进程 | 先构建 `pnpm --filter @nano/im-server build`，再在隔离目录运行跨进程端到端验证用例（见下方驱动方式） | `GET http://127.0.0.1:<ephemeral_port>/health` 返回 `200` |

**Review 驱动方式**:
1. 在本 worktree 先执行 `pnpm --filter @nano/im-server build` 确保真实 `apps/im-server/lib/main.js` 与当前受审 HEAD 一致。
2. 执行 `cargo test --manifest-path apps/desktop/Cargo.toml` 跑真实跨进程端到端用例（隔离启动真实 `apps/im-server` + loopback 故障注入代理 + 真实 `apps/desktop` `start_host_server` & `spawn_notification_daemon`，并落盘验证隔离目录内 `sessions.json` 与 `desktop-host.log` 原件）及 `session_lifecycle`、`refresh`、`notifications::reads` 定向测试。
3. 执行 `pnpm --filter @nano/im-server test -- tests/identity.test.ts` 与 `pnpm --dir src/IM/frontend test -- src/features/auth/auth-session.test.ts src/features/auth/offline-resilience.test.tsx`。
4. 执行 `./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py` 核对契约与五端一致性。

**验收前置**: 本机 Node/pnpm、Rust/Cargo 与 Python3 环境（仓库标准开发环境，全程零触碰本机正式 `~/Library/Application Support/CrewdenDesktop` 与远端生产 IM）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-resilient-refresh` | 服务端稳定可撤销 refresh、Desktop 与 Web 断网容错及跨进程端到端回归保护 | 无 | `G1` | `apps/im-server/src/identity.ts`、`apps/im-server/tests/identity.test.ts`、`apps/desktop/src/host_server/sessions.rs`、`apps/desktop/src/host_server/identity.rs`、`apps/desktop/src/host_server/tests/session_lifecycle.rs`、`apps/desktop/src/host_server/tests/refresh.rs`、`apps/desktop/src/notifications/reads.rs`、`apps/desktop/src/notifications.rs`、`apps/desktop/src/delivery_receipts.rs`、`src/IM/frontend/src/features/auth/auth-session.ts`、`src/IM/frontend/src/features/auth/auth-session.test.ts`、`src/IM/frontend/src/features/auth/offline-resilience.test.tsx` | `[reviewer]` 1) 经真实 `apps/im-server` + loopback 故障注入代理 + 真实 `apps/desktop` 宿主跨进程实测：refresh 服务端提交但回包丢弃后（含同秒重放与服务重启后）重连仍续期成功并保持 `sessions.json` 有效，不退回登录页；显式登出、成员停用、改密或密码重置后新旧续期凭据均立即 `401` 拒绝并清空 `sessions.json` 且写入脱敏 `WARN` 日志。2) Desktop 后台通知重连遇网络错误、`5xx`、`403` 或 `2xx` 断流读体失败时保留原 `access_token` 且零 refresh 请求，仅 `401` 时 refresh。3) Desktop 宿主（`sessions.rs`、`identity.rs`）与 Web 前端在遇中介 `403` 时保留会话与本地缓存按可重试故障处理且不伪造 `401`，Desktop 写入脱敏 `WARN` 日志且不泄露凭据。`[worker]` 1) 全部实现与回归保护落地：含真实跨进程故障注入集成测试、`RefreshFlight` 同秒相同 `refresh_token` 及 `503` 后不误复用已结案 flight 回归、`identity.rs` `403` 不转 `401` 回归、`identity.test.ts`（含旧已消费 JWT 升级与停用/登出/改密即刻吊销）及前端 `vitest`（`401` 清盘 / `403` 保会话）。2) `docs-check`、`check_platform_parity.py` 与受影响包构建/测试全绿，无遗留无关修改与临时进程。 |
