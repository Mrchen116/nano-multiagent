# bugfix-1075: 全端实时流准入前置与显式 ready 确认（消除假恢复闪烁与 1013 误报）

## Relations

- Related: bugfix-1066-gateway-ws-and-realtime-stream-fixes

## 原始报告

正常登录、切回前台或遇到单用户 5 连接上限 / 限流时，Web、Desktop 与 iOS 客户端存在“先假恢复再瞬断闪烁”的根因缺陷：

1. IM 服务端 `/im/ws/user` 在接受 HTTP `101 Switching Protocols` 升级后，才在 WS handler 内检查来源限流（30 次/60s）与单用户 5 连接上限，并在超限时立即下发 `Close(1013)`；同时在 `activeUserBrowserCount` 中把尚未完成关闭握手的 `CLOSING`/`CLOSED` socket 计入配额，且成功准入后未下发显式就绪确认帧。
2. Web 前端 `user-stream-runtime.ts` 在原始 `onopen` 上即清除了重连/冷却横幅、重置了 5 秒静默宽限并宣布读连续性，导致服务端一旦在下一 tick 下发 `Close(1013)`，横幅就会“熄灭 → 立即闪出『实时更新繁忙，稍后自动重试』”，且无法稳定保持状态。
3. Desktop Rust `network_proxy/mod.rs` 把上游 HTTP 429/503 升级拒绝抹平为通用字符串错误：`host_server.rs` 代理将其劣化为 HTTP 502，`notifications.rs` 则按普通失败快速重试而不进入冷却，且在收到任何服务端帧前就将 `ws_connected` 提前置为 `true`。
4. iOS `UserStream.swift` 在 `LiveUserStreamSocket` 中未提取 HTTP 429/503（含 `Retry-After`）和 `Close(1013)`，导致 `ChatStore` 将限流/超载误判为普通 `.offline` 并以 1s 起步重试；且 `receive` 泵失败不会立即打断握手确认，也没有显式消费 `stream.ready` 就绪确认。

## 现象 / 复现

- 用户已有 5 条活跃实时流连接（或触发来源 IP 限流）时，新开标签页或切回应用：服务端先回 HTTP 101，客户端 `onopen` 瞬间隐藏横幅，随后 1ms 内收到 `Close(1013)` 再次弹出“实时更新繁忙，稍后自动重试”。
- 标签页刷新/重载期间旧 socket 仍处于 `CLOSING` 状态，短时间内占据 5 连接配额导致新标签页误报繁忙。
- Desktop 代理遇到上游 HTTP 429/503 时向 WebView 返回 502；Desktop 后台通知守护进程对 HTTP 429/503 缺少冷却且提前标记 `ws_connected = true`。
- iOS 遇到 HTTP 429/503 或 `Close(1013)` 时落入 `.offline` 1s/2s/4s 重试，而不是 `.unavailable` + 30s 冷却。

## 根因

1. `/im/ws/user` 缺少升级前（`preHandler`）准入检查与并发预占计数，未区分 `OPEN` 与 `CLOSING`/`CLOSED` 连接，且缺少准入后的显式 `stream.ready` 帧。
2. Web、Desktop、iOS 客户端缺少“仅在服务端确认准入/就绪后才清除恢复/繁忙状态”的统一语义，且 Desktop/iOS 缺少对升级前 HTTP 429/503 与 `Retry-After` 的结构化透传与冷却。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 共享契约 `userStreamReady`、IM 升级前准入（HTTP 429/503 + 并发预占 + `OPEN`-only 计数 + `stream.ready`）、Web 准入确认与旧服务端 ping 探测、Desktop 代理透传与通知冷却、iOS `stream.ready` / 429/503/`1013` 分类与断流收口是否完整、向后兼容且无回归 | change-code-review | 共享契约校验、IM server vitest、Frontend `tsc -b` + vitest、Desktop Rust `cargo test`、iOS Xcode 编译/单测 |

**关键旅程录屏**: 不录：纯实时流传输协议准入、就绪确认与跨端重连状态机修复，无新页面或视觉样式改动。

## 修复

1. **共享协议契约（向后兼容旧版 Web / Desktop / iOS 客户端）**：
   - `packages/product-contracts/src/im-chat-frames.ts` 与 `im-chat-http.ts`：新增并导出 `userStreamReady = { op: 'event', event_type: 'stream.ready', data: {} }`。采用标准 `op: 'event'` 帧形态，确保已发布的旧版 iOS（`NativeHTTPValidation.js`）、旧版 Web 与旧版 Desktop 均天然兼容且无解析报错；同步重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
2. **IM 服务端升级前准入与显式 ready 确认**：
   - `apps/im-server/src/gateway.ts`：在 `Gateway` 暴露 `activeUserBrowserCount`（仅统计 `readyState === 1` 的活跃连接并清理已 `CLOSED` 连接）与 `userStreamCapacityBusy`（含 `pendingUserAdmissions` 并发预占计数）；在 `/im/ws/user` 的 `preHandler`（HTTP 101 升级之前）执行来源限流（超限返回 HTTP `429` + `Retry-After`）与单用户 5 连接准入检查（超限返回 HTTP `503` + `Retry-After: 30`）；并发预占同时监听 `req.raw` 与 `req.socket` 的 `close` 事件（并检查 `req.socket?.destroyed`），防止异常/400 升级中止造成配额泄漏；升级后保留原子 5 连接 `Close(1013)` 兜底，并在 `g.browsers.add(b)` 后立即发送 `userStreamReady`。
   - `apps/im-server/src/identity-routes.ts`：在 `POST /im/v1/auth/ws-ticket` 签发前窥探 `ws:source` 限流（不额外扣减配额）并检查 `ctx.gateway.userStreamCapacityBusy(user.id)`（超限直接返回 HTTP `503` + `Retry-After: 30`），让受限于 WHATWG WebSocket API 的浏览器与 Desktop WebView 也能直接获知繁忙冷却而非只看到模糊的 `1006`。
3. **Web 实时流准入就绪状态机与防卡死自愈**：
   - `src/IM/frontend/src/realtime/user-stream/index.ts`：对 `/im/v1/auth/ws-ticket` 返回的 `429` 或携带正数 `Retry-After` 的 `503` 抛出 `UserStreamCooldownError`（无 `Retry-After` 的普通反代 `503` 仍走可手动重试的指数退避）。
   - `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts`：取消原始 `onopen` 对横幅、静默宽限与 `readContinuity` 的提前清除；改为仅在收到 `stream.ready`（不向业务订阅者广播）或其他有效服务端帧时通过 `confirmStreamReady()` 清除恢复/冷却状态并恢复读连续性；对未发送 `stream.ready` 的旧版 IM 服务端或建连后黑洞卡死连接，在 `LEGACY_READY_PROBE_MS`（1.5s）后调用 `probeSocketLiveness()`（发送 `ping` 并挂载 5s 超时自愈），且允许在 `reconnecting` 状态下通过 `retryNow()` 手动切断卡死的未准入 socket 立即重连。
4. **Desktop Rust 代理透传与通知守护进程冷却**：
   - `apps/desktop/src/network_proxy/mod.rs`：引入 `WsConnectError::{HttpRejected { status, retry_after, detail }, Transport(String)}`，在直连与代理隧道两条路径均保留上游升级拒绝的 HTTP 状态码与 `Retry-After`。
   - `apps/desktop/src/host_server.rs`：`handle_im_ws_proxy` 遇到 `WsConnectError::HttpRejected` 时原样透传 4xx/5xx 状态码（如 429/503，非 4xx/5xx 兜底为 502）与 `Retry-After`，不再降级为 502 或先升 101。
   - `apps/desktop/src/notifications.rs`：对 `/im/v1/auth/ws-ticket` 的 `429` / 带 `Retry-After` 的 `503` 以及 `/im/ws/user` 升级前 HTTP `429`/`503` 均按 `Retry-After`（默认 30s）进入冷却并保留 `token`/`verified_user`；延迟到收到 `stream.ready` 或首个有效服务端帧时才设置 `ws_connected = true`（附 1.5s 旧服务端 `ping` 探测），并静默消费 `stream.ready`。
5. **iOS 实时流准入确认与繁忙错误分类**：
   - `src/IM/ios/NanoIM/Client/UserStream.swift`：抽出纯函数 `classifyUserStreamFailure(_:response:closeCodeRawValue:)` 供 `LiveUserStreamSocket` 调用与单测直测，把升级前 HTTP `429`/`503`（解析有限正数 `Retry-After`）与 `Close(1013)` 统一映射为带 `retryAfter` 的 `APIError`；通过 `HandshakeReadiness` 让 `stream.ready` 直接确认就绪（不透传到业务事件流且不误取消活跃 socket），并让 `receive` 泵的任何拒绝/断流错误立即中止握手，防止先闪 `.online` 或白等 10s 超时。
   - `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`：当实时流在非 `resync_required` 情况下意外干净结束时抛出断连错误进入退避重试，避免 0ms 紧循环。

## 验证

- `pnpm --filter @nano/im-server... build && pnpm exec tsx scripts/generate-client-contracts.ts --check`：工作区包编译与客户端契约一致性检查通过。
- `pnpm exec vitest run apps/im-server/tests/gateway-ws-ratelimit-and-eviction.test.ts apps/im-server/tests/selfhost-bootstrap.test.ts apps/im-server/tests/node-connection.test.ts apps/im-server/tests/team-admission-events.test.ts apps/im-server/tests/user-avatar.test.ts apps/im-server/tests/e2e/chat-relay-http-contract.test.ts apps/im-server/tests/e2e/trajectory.test.ts`：7 个测试文件、30/30 用例全部通过。
- `cd src/IM/frontend && npx tsc -b && npx vitest run src/realtime/user-stream/user-stream.test.ts src/realtime/user-stream/connection-notice.test.tsx src/app/App.test.tsx`：类型检查通过，3 个测试文件、35/35 用例通过。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- notifications::tests ws_proxy_rejects_unreachable_upstream_before_101_and_preserves_upstream_1013_close_code network_proxy::tests`：23/23 通过，零编译警告。
- `xcodebuild test -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'platform=iOS Simulator,id=1CE31893-672F-495A-B2B5-3ACF39A7A257'`（覆盖 `ChatConnectionContinuityTests` 及 `UserStreamHandshakeTests` / `ChatLocalFirstTests` 实时流与繁忙准入回归用例）：12/12 通过。
