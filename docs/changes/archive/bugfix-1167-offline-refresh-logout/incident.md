# bugfix-1167: 断网重连后 Desktop 误退回登录页

## 原始报告

> 为什么我刚刚断网了一下，我本机的crewden desktop就退出到登录页了，这和任何商业IM不一致

> 需要彻底修掉

## 澄清记录

- Q1: 当前 `auth-tenancy` 契约规定程序端（Desktop / iOS）每次 refresh 都一次性作废旧令牌。要彻底解决断网/丢回包误退登录，服务端 Refresh 策略希望采用哪种方案？
  - 选项 A（推荐）：改为设备级稳定可撤销 Refresh 凭据（同 Web 端与商业 IM）：续期滑动延长有效期、不单次作废旧凭据；登出/改密/停用/撤销设备仍立即失效。断网任意时长或休眠崩溃都不会因丢回包误退，且兼容旧版 Desktop/iOS 客户端。
  - 选项 B：保留每次续期轮换 Refresh Token + 服务端短宽限窗（如 60s 内允许上一代凭据幂等重放）。
  - A: `(Recommended) 改为设备级稳定可撤销 Refresh 凭据（同 Web 端与商业 IM）：续期滑动延长有效期、不单次作废旧凭据；登出/改密/停用/撤销设备仍立即失效。断网任意时长或休眠崩溃都不会因丢回包误退，且兼容旧版 Desktop/iOS 客户端。`

## 现象与复现

### 环境与本机现场证据

- 客户端：Crewden Desktop `v2.14.0`（macOS Apple Silicon），连接远端团队 `https://im.nanoim.win`（本机配置手动网络代理 `http://127.0.0.1:7895`）。
- 本机日志时间线（2026-12-25，JST）：
  1. `17:16:17.247`（UTC `08:16:17.247Z`）：本地托管节点日志记录 `im_relay` 心跳超时断开（`Heartbeat failed` / `TimeoutError`）。
  2. `17:16:24.750`（UTC `08:16:24.750Z`）：网络恢复，节点重新注册就绪（断网时长 `outage_ms: 7503`）。
  3. `17:16:25.933`（恢复联网仅 1.18 秒后）：Desktop 宿主清空本地会话状态——`sessions.json` 被覆写为空对象 `{"by_origin": {}}`，同毫秒清理 `read-history`、`sidebar-state` 与 `sidebar-partitions.json`。
  4. `17:16:28.523`：`desktop-host.log` 记录 `Node supervisor waiting for active sign-in session on https://im.nanoim.win`（此前同一台机器日志中也曾多次出现相同记录），随后主窗口退回登录页。

### 期望 vs 实际

- **期望**：短暂断网、长时断网、网络抖动、代理切换或系统休眠恢复后，只要当前设备会话未被用户退出、改密、管理员停用或显式撤销，客户端应保持已登录态并在网络恢复后静默续期重连，绝不退出到登录页。
- **实际**：仅短暂断网约 7.5 秒并恢复后，客户端本地会话被永久清空并强制退回登录页，必须重新输入账号密码登录。

## 影响范围

- **受影响端**：
  - **Desktop（macOS / Windows）**：高概率受影响。后台常驻通知流在断网重连时会反复触发 refresh，最容易命中单次轮换丢回包窗口；同时宿主对上游 `403` 无条件清会话。
  - **iOS**：中概率受影响。iOS 客户端与 Desktop 共用服务端同一套程序端 `POST /im/v1/auth/refresh` 单次轮换逻辑，弱网/蜂窝与 Wi-Fi 切换期间若 refresh 响应丢失，下次重试也会被服务端 `401` 踢回登录页。
  - **Web**：低概率受影响。Web 端使用服务端不轮换的 Cookie 会话，不受单次轮换丢回包影响，但前端 `auth-session.ts` 同样将 `403` 直接等同于会话吊销，遇到代理/WAF 瞬时 `403` 时会误清本地缓存并退出。
- **严重程度**：高（核心 IM 连续性与信任问题，直接打断用户使用并导致本机托管节点随之停服等待重新登录）。
- **数据影响**：不会损坏云端消息数据，但误清本地会话会连带清除 Desktop 已读历史缓存、侧边栏工作态与页面状态，且需人工重新登录。

## 根因分析（RCA）

### 1. 症状与直接触发点（已核实）

在 Desktop 宿主（`apps/desktop`）中，除用户主动点击退出外，唯一会清空 `sessions.json`、清理 `read-history` / `sidebar-state` 并推动主窗口退回登录页的路径是 `exchange_refresh_token`（`apps/desktop/src/host_server/sessions.rs`）在上游 `POST /im/v1/auth/refresh` 收到 HTTP `401` 或 `403` 时调用 `clear_auth_session_for_origin`。

### 2. 三层叠加根因（已核实）

1. **服务端程序会话采用「单次消耗、零宽限期」Refresh 轮换（契约与实现源头）**
   - 既有契约 `docs/specs/im/auth-tenancy.md` 规定 Web 端通过稳定 Cookie 续期（不轮换），但规定程序客户端（Desktop / iOS）每次 `POST /im/v1/auth/refresh` 均一次性轮换并立即作废旧 refresh 令牌。
   - `apps/im-server/src/identity.ts` 的 `refresh()` → `issuePair()` 在收到旧令牌 `T1` 后，原子覆写 `auth_sessions.refresh_hash = digest(T2)` 且不保留宽限期。
   - 断网边缘或高延迟代理环境下，只要上行请求已到达 IM 服务端并完成覆写，而回包因断网或 Desktop `AUTH_REFRESH` 8 秒超时丢失，客户端本地仍保留旧令牌 `T1`；网络恢复后重试 `T1`，服务端即返回 `401 session revoked or expired`，触发本地永久清盘。
2. **Desktop 后台通知守护进程在网络错误时仍强行刷新 Refresh 令牌（放大器）**
   - `apps/desktop/src/notifications/reads.rs` 的 `stream_credentials()` 虽然注释声称「不在每次网络错误时轮换持久化会话」，但实际在 `GET /im/v1/auth/me` 因网络超时或上游 `5xx` 失败时，未区分瞬时传输错误与 `401`，直接回退调用 `refresh_stored_session_serialized()`；外层重连又先 `retry.token.take()` 消费了尚未过期的 `access_token`，导致断网期间每次重连都在不断发起 refresh 请求，大幅放大丢回包命中率。
3. **Desktop 与 Web 将 refresh 上的 `403` 无条件当作「会话吊销」（次级误清路径）**
   - `apps/im-server/src/identity-routes.ts` 对程序客户端的 `/im/v1/auth/refresh` 从不以 `403` 表示会话过期或撤销（仅返回 `401`；停用/待审批账号在 refresh 上仍返回 `200` 并携带 `membership_status`）。
   - 但 Desktop `exchange_refresh_token` 和前端 `auth-session.ts` 均对 `401 || 403` 一律清会话；若断网/切代理瞬间网关、WAF 或代理返回 `403`，会被误判为账号登出（iOS 客户端已仅在 `401` 时清理凭据）。

### 3. 仍未知的现场细节（可观测性缺口）

`exchange_refresh_token` 在清空会话时未向 `desktop-host.log` 记录上游 HTTP 状态码及错误摘要，因此无法事后从旧日志直接读出 `17:16:25.933` 当次上游响应究竟是 `401`（轮换丢回包后的旧 token 拒绝）还是代理/网关产生的 `403`。本次修复一并补齐脱敏后的会话清理与非 `401` 拒绝诊断日志。

## 修复方向

1. **IM 服务端（`apps/im-server`）**：按已确认方案，将程序客户端 `POST /im/v1/auth/refresh` 改为设备级稳定可撤销会话续期——复用同一会话凭据标识并滑动延长 30 天有效期，不再单次作废旧凭据；保持退出登录、改密/重置密码、设备撤销及会话到期立即失效，保持与存量 Desktop/iOS 客户端和历史会话无缝兼容。
2. **Desktop 宿主与通知守护进程（`apps/desktop`）**：
   - 后台通知守护进程在 `GET /im/v1/auth/me` 遇到网络错误、超时或非 `401` 上游故障时保留现有 `access_token` 并退避重试，仅在明确 `401` 或尚无 `access_token` 时触发 refresh。
   - `exchange_refresh_token` 仅在收到上游 `401` 时清空本地会话（Solo 模式沿用既有自愈规则），上游 `403` 视为可重试的中介/临时拒绝并保留本地会话；同时记录不含敏感凭据的诊断日志。
3. **Web 前端（`src/IM/frontend`）**：刷新会话仅在明确 `401` 时清理登录态与本地缓存，`403` 视为可重试失败而不误清当前登录态。

## 验收标准

### Requirement: 断网、丢回包或超时后重连不误退登录，显式撤销仍立即生效

程序客户端（Desktop 与 iOS）使用设备级稳定可撤销会话凭据续期，不再因一次 refresh 响应丢失、超时、长时断网或进程中断而使本地凭据作废；退出登录、改密、重置密码或撤销设备仍立即吊销该会话。

#### Scenario: refresh 响应丢失后任意时长重连仍保持登录
- **GIVEN** 用户已在 Desktop 或 iOS 登录远端 IM 团队
- **WHEN** 客户端发起会话续期且服务端已处理该续期，但回包因断网、代理断开或超时丢失，客户端在短暂断网后或较长时间恢复联网后再次用原保存凭据续期
- **THEN** 续期成功返回新的有效访问凭据并延长会话有效期，用户保持已登录状态不退回登录页

#### Scenario: 显式登出、改密、密码重置或撤销设备仍立即失效
- **GIVEN** 用户在 Desktop 或 iOS 持有已多次续期的有效设备会话
- **WHEN** 用户主动退出登录、修改/重置账号密码，或该设备会话被显式撤销
- **THEN** 原保存凭据及该会话之前签发的任意续期凭据均立即被服务端拒绝（无法继续续期或访问团队数据），客户端清除本地会话并回到登录页

### Requirement: 瞬时网络故障与非 401 中介拒绝不清空本地登录态

Desktop 后台重连与前端会话恢复在遇到断网、超时、服务 `5xx` 或代理/网关 `403` 时保留已登录会话与有效本地状态并等待重试，仅在服务端明确返回凭据失效（`401`）时清除本地会话。

#### Scenario: 后台通知重连遇到网络错误或 5xx 不触发无意义 refresh
- **GIVEN** Desktop 后台通知流已持有尚未过期的访问凭据并因断网断开重连
- **WHEN** 重连校验遇到网络不可达、请求超时或服务端 `5xx`
- **THEN** 客户端保留已有访问凭据并按退避等待下次重连，不向服务端发起 refresh 请求；网络恢复后直接复用有效凭据恢复实时连接

#### Scenario: refresh 遇到网关或代理 403 保留会话且不退回登录页
- **GIVEN** 用户已在 Desktop 或 Web 登录团队
- **WHEN** 断网恢复或代理切换期间，会话续期请求收到上游中介或网关返回的 HTTP `403`
- **THEN** 客户端保留本地登录会话与已加载界面内容，按连接异常状态重试而不退出到登录页；仅在收到明确 `401` 时才清除本地会话与缓存并退回登录页
