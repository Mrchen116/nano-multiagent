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
   - `packages/product-contracts/src/im-chat-frames.ts` 与 `im-chat-http.ts`：新增并导出 `userStreamReady = { op: 'event', event_type: 'stream.ready', data: {} }`，以及用于单用户连接池 LRU 淘汰的专用关闭码常量 `USER_STREAM_CLOSE_REPLACED = 4009` 与 `USER_STREAM_CLOSE_REPLACED_REASON = 'replaced'`。`stream.ready` 采用标准 `op: 'event'` 帧形态，确保旧版 Web / Desktop / iOS 客户端天然兼容且无解析报错；同步重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
2. **IM 服务端升级前来源限流、单用户 LRU 淘汰与显式 ready 确认**：
   - `apps/im-server/src/gateway.ts`：在 `Gateway` 保留 `activeUserBrowserCount`（仅统计 `readyState === 1` 的活跃连接并清理已 `CLOSED` 连接），新增 `evictOldestUserBrowsers(userId, maxRemaining)`；在 `/im/ws/user` 的 `preHandler`（HTTP 101 升级之前）保留来源 IP 限流（超限返回 HTTP `429` + `Retry-After` 防重连风暴），不再对合法用户的第 6 个活跃设备/窗口返回 `503` 拒绝；升级后准入新连接前按最近活跃时间（`lastSeen` / `connectedAt`）淘汰同一用户最旧/最久未活跃的既有连接并下发 `Close(4009, "replaced")`，随即加入 `g.browsers` 并立即发送 `userStreamReady`（真实过载与慢消费者仍保留 `Close(1013)`）。
   - `apps/im-server/src/identity-routes.ts`：在 `POST /im/v1/auth/ws-ticket` 签发前保留对 `ws:source` 限流的非扣减窥探（超限返回 HTTP `429` + `Retry-After`），移除单用户 5 连接的 `503` 拒绝拦截，使合法新设备/新窗口直接拿到 ticket 并触发服务端平滑 LRU 接管。
3. **Web 同源多标签共享 WebSocket、准入就绪状态机与 `4009` 防乒乓暂停**：
   - `src/IM/frontend/src/realtime/user-stream/tab-coordinator.ts` 与 `index.ts`：基于 `BroadcastChannel` + `navigator.locks` 实现按 `origin + desktopScopedKey(storageKey) + userId` 严格隔离的同源多标签单连接共享。Leader 持有唯一 `/im/ws/user` WebSocket 并广播服务端事件、连接状态（`online`/`reconnecting`/`cooldown`/`replaced`）、`resync` 与 `membership_changed`，处理 Follower 转发的 `retryNow()` / 探活 / 唤醒请求；Leader 关闭或卸载时 Web Lock 立即释放，Follower 无缝晋升并沿 `lastEventId` 续传；在缺少 `BroadcastChannel` 或 `navigator.locks`（如非 localhost 明文 HTTP 或受限环境）时自动回退单标签直连。
   - `src/IM/frontend/src/realtime/user-stream/index.ts`：对 `/im/v1/auth/ws-ticket` 返回的 `429` 或携带正数 `Retry-After` 的 `503` 抛出 `UserStreamCooldownError`。
   - `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts` 与 `connection-notice.tsx`：仅在收到 `stream.ready`（不向业务订阅者广播）或其他有效服务端帧时通过 `confirmStreamReady()` 清除恢复/冷却状态并恢复读连续性；保留 `LEGACY_READY_PROBE_MS`（1.5s）旧服务端探测与 5s 探活自愈；收到 `Close(4009)`（`replaced`）时，若标签页处于后台（`document.visibilityState === "hidden"`）则进入静默暂停状态且忽略后台 token 刷新，绝不后台重连乒乓，待切回前台（`visibilitychange -> visible` / `focus`）或点击“立即重试”再平滑重连；若被淘汰时仍在前台则采用 20s 冷静退避并支持手动重试。
4. **Desktop Rust 代理透传与通知守护进程 `4009` 冷静冷却**：
   - `apps/desktop/src/network_proxy/mod.rs`：引入 `WsConnectError::{HttpRejected { status, retry_after, detail }, Transport(String)}`，在直连与代理隧道两条路径均保留上游升级拒绝的 HTTP 状态码与 `Retry-After`。
   - `apps/desktop/src/host_server.rs`：`handle_im_ws_proxy` 遇到 `WsConnectError::HttpRejected` 时原样透传 4xx/5xx 状态码与 `Retry-After`；`bridge_upstream_ws` 完整透传上游 `Close(1013)` 与 `Close(4009, "replaced")` 给 WebView。
   - `apps/desktop/src/notifications.rs`：对 HTTP `429` / 带 `Retry-After` 的 `503` 及 `Close(1013)` 进入冷却，对 `Close(4009)`（`replaced`）进入 60s 冷静冷却（保留 `token`/`verified_user`，期间保持 HTTP sync 刷新未读且不抢占活跃聊天窗口连接）；延迟到收到 `stream.ready` 或首个有效服务端帧时才置 `ws_connected = true`（附 1.5s 旧服务端 `ping` 探测）并静默消费 `stream.ready`。
5. **iOS 实时流准入确认与 `4009` 前后台差异化处理**：
   - `src/IM/ios/NanoIM/Client/UserStream.swift`：`classifyUserStreamFailure(_:response:closeCodeRawValue:)` 将升级前 HTTP `429`/`503`（解析有限正数 `Retry-After`）、`Close(1013)` 及 `Close(4009)`（`code: "stream_replaced"`, `retryAfter: 30`）统一映射为结构化 `APIError`；通过 `HandshakeReadiness` 让 `stream.ready` 直接确认就绪且不透传到业务事件流，并让 `receive` 泵的任何拒绝/断流错误立即中止握手。
   - `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`：遇到 `Close(4009)`（`stream_replaced`）时，若应用已退后台则直接暂停等待回到前台重启，若在前台则执行 30s 冷静退避而不触发 0ms 重连循环；非 `resync_required` 干净 EOF 同样走退避重试。

## 验证

- `pnpm --filter @nano/im-server... build && pnpm check:client-contracts`：工作区包编译与客户端契约一致性检查通过。
- `pnpm exec vitest run apps/im-server/tests/gateway-ws-ratelimit-and-eviction.test.ts apps/im-server/tests/selfhost-bootstrap.test.ts apps/im-server/tests/node-connection.test.ts apps/im-server/tests/team-admission-events.test.ts apps/im-server/tests/user-avatar.test.ts apps/im-server/tests/e2e/chat-relay-http-contract.test.ts apps/im-server/tests/e2e/trajectory.test.ts`：7 个测试文件、30/30 用例全部通过（含 6+/并发突增连接准入与 LRU `Close(4009, "replaced")` 淘汰、IP 限流 `429`、400 升级中止无配额泄漏与僵尸清理）。
- `cd src/IM/frontend && npx tsc -b && npx vitest run src/realtime/user-stream/ src/app/App.test.tsx`：类型检查通过，5 个测试文件、45/45 用例全部通过（含同源多标签 `BroadcastChannel` + `navigator.locks` 单连接共享、Leader 故障切换续传、异步选举/token 轮换竞态防护、后台 Leader + 前台 Follower `4009` 冷静恢复、多账号/多工作区隔离、锁不可用回退以及 `Close(4009)` 后台静默暂停 / 前台恢复与冷静退避）。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- notifications::tests ws_proxy network_proxy::tests`：24/24 通过，零编译警告（含上游 `Close(4009, "replaced")` 代理透传与后台通知守护进程 60s 冷静冷却）。
- `xcodebuild test -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'platform=iOS Simulator,id=1CE31893-672F-495A-B2B5-3ACF39A7A257'`（覆盖 `ChatConnectionContinuityTests`、`UserStreamHandshakeTests` 及 `ChatLocalFirstTests` 实时流、`stream.ready`、`4009` 后台暂停与前台冷静退避用例）：全部通过。
