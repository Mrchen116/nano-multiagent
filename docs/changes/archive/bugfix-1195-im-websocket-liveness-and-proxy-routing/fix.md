# bugfix-1195-im-websocket-liveness-and-proxy-routing

## 1. 背景与问题

IM 实时消息 WebSocket（前端与 Desktop 原生守护进程）以及 Desktop 本地代理通道在弱网、代理黑洞、休眠恢复和 Windows 分体系统代理场景下存在两类根因缺陷：

1. **WebSocket 握手与连接失活无界挂起**（External `14`）：
   - **前端 `user-stream-runtime.ts`**：
     - `beginConnection()` 创建 WebSocket 后没有任何握手超时，若代理或网络黑洞卡死在 `CONNECTING (0)`，连接永久挂起且不会触发重连。
     - `retryNow()` 在 `socket` 处于 `CONNECTING` 且 `retryTimer === null` 时直接返回，导致手动点击「重试」、`online` 与 `visibilitychange` 均无法中止卡死的握手并重新发起连接。
     - 25s 周期 `pingTimer` 仅发送 `{ op: "ping" }` 而不设 pong 截止时间，半开 `OPEN` 连接在休眠/NAT 切换后长期假活而不触发重连。
   - **Desktop Rust 代理与通知守护进程**：
     - `network_proxy::connect_ws` 的直连 `connect_async`、本地 broker TCP 连接、`CONNECT` 读写及 `client_async_tls_with_config` 握手均无超时。
     - `network_proxy/broker.rs` 的客户端首包读取、上游 HTTP/HTTPS 代理 TCP/TLS 建连与 `CONNECT` 握手、直连 TCP 建连以及 `socks5.rs` 握手均无超时。
     - `notifications.rs` 的 25s `ping` 与 `legacy_ready_probe` 未绑定 pong/读活性超时，且 WS 写帧无界等待，导致半开连接永久阻塞通知与未读角标。
2. **分体系统代理下 `ws://` 误走 HTTPS 代理规则**（Candidate `S`）：
   - `ProxyManager::connect_ws` 对 `ws://` 和 `wss://` 统一通过本地 broker 发送裸 `CONNECT host:port`，而 `broker.rs::handle_connect` 硬编码 `manager.resolve_route("https", ...)`，导致在系统分别配置 `http_url` 与 `https_url` 代理时，非绕过的明文 `ws://` 被错误路由至 `https_url` 而非 `http_url`。

## 2. 根因修复方案

1. **前端 `user-stream-runtime.ts` 握手超时、卡死可中止与周期 ping/pong 活性检测**：
   - 新增 `HANDSHAKE_TIMEOUT_MS = 15_000` 与 `handshakeTimer`：在 `createSocket(url)` 后启动，进入 `onopen` 或清理连接时取消；超时仍未打开则主动关闭该 socket 并进入重连退避。
   - 抽取 `abortActiveSocket()` 消除重复清理逻辑；`retryNow()` 对 `CONNECTING` 状态 socket 主动中止并立即重新 `beginConnection()`（联动 `online` 与 `visibilitychange`）。
   - 25s 周期心跳统一走 `probeSocketLiveness(PERIODIC_LIVENESS_TIMEOUT_MS)`（发送 `{ op: "ping" }` 并武装 10s pong 截止计时器，与 Desktop Rust 侧 `WS_PONG_TIMEOUT = 10s` 对齐，避免弱网 5s 短抖动误断；前台切回/联网恢复仍使用 5s `FOREGROUND_LIVENESS_TIMEOUT_MS` 快检；收到任意服务端帧即解除计时器，超时则判定半开并关闭重连）。
2. **Rust `network_proxy` 协议感知路由与全链路有界超时**：
   - 拆分 `apps/desktop/src/network_proxy/ws_tunnel.rs` 承载 `connect_ws`、`WsConnectError` 及有界超时（`WS_CONNECT_TIMEOUT = 15s`，含测试可注入超时入口 `connect_ws_with_timeout`）。
   - `connect_ws` 向本地认证 broker 发送内部路由提示头 `X-Crewden-Target-Scheme: http|https`；`broker.rs::handle_connect` 解析该头（仅作本地路由选择，绝不透传至上游代理），同时 `resolve_route` 将 `"http"` / `"ws"` 归入 HTTP 代理优先、`https` / `wss` 归入 HTTPS 代理优先。
   - 为 `broker.rs`（客户端请求头读、直连 TCP、上游代理 TCP/TLS 建连与 `CONNECT`/Upgrade 响应读）与 `socks5.rs` 握手统一施加有界超时（超时返回 `504 Gateway Timeout` / `502 Bad Gateway`，绝不影响已建立长连接的双向转发）。
3. **Rust `notifications.rs` WS 写超时与 ping/pong 活性截止**：
   - 在 `notifications/retry.rs` 定义 `WS_PING_INTERVAL`、`WS_PONG_TIMEOUT`、`WS_WRITE_TIMEOUT` 与超时配置；`notifications.rs` 在发送 `resume` / `ping` 时施加有界写超时，发送 `ping`（含 `legacy_ready_probe`）后武装 `pong_deadline`，收到任意有效服务端帧即清除，超期则主动断开进入退避重连。

## 3. 验证计划

- 前端 Vitest：`src/IM/frontend/src/realtime/user-stream/*.test.ts`（覆盖握手超时自动重连、`retryNow`/`online`/`visibilitychange` 中止 `CONNECTING` socket、25s 周期 ping 无 pong 触发半开关闭重连，以及全套既有单测回归）。
- Rust Desktop 测试：`cargo test --manifest-path apps/desktop/Cargo.toml`（覆盖分体系统代理下 `ws://` 走 `http_url`、`wss://` 走 `https_url`、黑洞 TCP/代理/SOCKS5/WS 握手有界超时、`notifications` 半开连接 ping 无 pong 超时退出并重连）。
- 仓库门禁：`check_source_size.py`、`check_platform_parity.py`、`docs-check`、`test_runtime_dependency_contract.py`、`test_test_naming_and_size_contract.py`、`check_change_unit_archived.py`。

Platform-Parity-Exempt: 本单修复桌面端 Rust `network_proxy`/`notifications` 与 Web/Desktop 前端 `user-stream-runtime` 的 WebSocket 握手/活性超时与分体代理路由；iOS 原生 Swift 端无 `LocalProxyBroker` 且独立管理 URLSessionWebSocketTask。
