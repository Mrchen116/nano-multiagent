# Review: bugfix-1075-realtime-stream-admission-and-ready-ack

- **Verdict**: Approved
- **Reviewed HEAD**: `0731c0cc69fce1668fa87b018f234100dc28c2f1`
- **validated_at**: `0731c0cc69fce1668fa87b018f234100dc28c2f1`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Open Questions**: None (closed)

## 审查结果

| 审查维度 | 判断 | 说明 |
|---|---|---|
| Overall Review | `Approved` | 商业级升级（Web 同源多标签共享 WebSocket + IM 服务端单用户 LRU `4009` 淘汰 + 全端防乒乓处理）Round 3 发现的 4 项问题均已在 `0731c0cc6` 闭环修复并复审通过 |
| Shared Contracts | `pass` | `userStreamReady = { op: 'event', event_type: 'stream.ready', data: {} }`、`USER_STREAM_CLOSE_REPLACED = 4009` 与 `USER_STREAM_CLOSE_REPLACED_REASON = 'replaced'` 前后向兼容所有新旧客户端，契约产物已同步校验 |
| IM Server (`gateway.ts` & `identity-routes.ts`) | `pass` | `/im/v1/auth/ws-ticket` 与 `/im/ws/user` `preHandler` 保留来源 IP `429` 限流防风暴；升级后 `evictOldestUserBrowsers` 按 `lastSeen` / `connectedAt` 同步淘汰最旧活跃连接并下发 `Close(4009, "replaced")`，随即准入新连接并发送 `stream.ready`，保留 `Close(1013)` 用于真实过载/慢消费者 |
| Web Frontend (`user-stream`) | `pass` | 基于 `BroadcastChannel` + `navigator.locks` 实现按 origin / `storageKey` / `userId` 隔离的同源多标签单连接共享与无缝 Leader 故障切换，不支持/受限环境安全回退直连；`stream.ready` 门控清除横幅；`Close(4009)` 后台静默暂停、前台 20s 冷静退避并支持隐藏 Leader + 可见 Follower 协同恢复与手动重试 |
| Desktop Rust (`network_proxy` / `host_server` / `notifications`) | `pass` | `WsConnectError` 保留升级拒绝状态码与 `Retry-After`，`host_server.rs` 完整透传 `Close(1013)` 与 `Close(4009, "replaced")`；`notifications.rs` 对 `4009` 执行 60s 冷静冷却并保留 `token`/`verified_user`（期间继续 HTTP sync 刷新未读）且在 `stream.ready` 后才置 `ws_connected` |
| iOS (`UserStream.swift` & `ChatStore.swift`) | `pass` | `classifyUserStreamFailure` 准确映射 HTTP `429`/`503`、`Close(1013)` 与 `Close(4009)`（`status: 409, code: "stream_replaced", retryAfter: 30`）；`ChatStore.run()` 对 `stream_replaced` 后台暂停、前台 30s 冷静退避且无 0ms 重连循环 |
| Design / Fix Alignment | `aligned` | 实现与 `fix.md` 所列根因、多标签共享、LRU `4009` 淘汰、全端防乒乓语义及回归验证证据完全一致 |
| Spec Delta | `no spec delta` | Bugfix lite，实时流准入、就绪确认、多标签连接共享与 LRU `4009` 淘汰未引入长期 spec 变更 |

## 受影响共享路径场景保留说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | `src/IM/frontend/src/features/people/people-directory-page.test.tsx` | `packages/product-contracts/src/im-chat-http.ts` 仅新增导出实时流常量（`userStreamReady`、`USER_STREAM_CLOSE_REPLACED`、`USER_STREAM_CLOSE_REPLACED_REASON`），未修改通讯录/成员列表 HTTP 契约或页面逻辑 |
| people/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | `packages/product-contracts/src/im-chat-http.ts` 仅新增导出实时流常量，未修改 iOS 通讯录/成员列表契约或界面逻辑 |
| account/Web | retained | `src/IM/frontend/src/features/settings/account/account-page.test.tsx` | `apps/im-server/src/identity-routes.ts` 仅在 `POST /im/v1/auth/ws-ticket` 保留 `ws:source` 限流窥探并移除单用户 503 拦截，未改动账号资料/安全路由 |
| account/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | `apps/im-server/src/identity-routes.ts` 仅调整 `POST /im/v1/auth/ws-ticket`，未改动 iOS 账号与安全流程 |

## 桌面原生操作验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 缺口 | `0731c0cc6` | 本轮未执行 macOS 原生桌面安装包 GUI 实测 | 未改动系统通知弹窗、权限或点击跳转逻辑；仅修改后台 `/im/ws/user` 守护进程的 HTTP 429/503、`Close(1013)`/`Close(4009)` 冷却与 `stream.ready` 就绪状态机 | 后台状态机与本地 WS 代理（含 `Close(4009, "replaced")` 透传与 60s 冷静冷却）已由 `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- notifications::tests ws_proxy network_proxy::tests`（24/24 通过）覆盖；原生 macOS 桌面打包通知 UI 留待桌面候选包集成验收 |
| 通知 | Windows WebView2 | 缺口 | `0731c0cc6` | 本机为 macOS 环境，未执行 Windows WebView2 原生实测 | 未改动 Windows Toast 通知展示、AUMID 或点击跳转逻辑；仅修改共享 Rust 后台实时流冷却与 `stream.ready` 消费逻辑 | 共享 Rust 通知守护进程与代理逻辑已由 `cargo test --manifest-path apps/desktop/Cargo.toml --lib`（24/24 通过）验证；Windows WebView2 原生安装包留待 Windows 候选包验收 |

## Review Rounds

1. **Round 1 (`7114482bc`) — Changes Requested**:
   - **Finding 1 (high)**: `gateway.ts` `preHandler` 仅监听 `req.raw.once("close")`，在 HTTP 400/异常中止升级时 `req.raw` 不触发 `close` 导致 `pendingUserAdmissions` 永久泄漏。
   - **Finding 2 (high)**: 仅在 `GET /im/ws/user` 返回升级前 HTTP 503/429 时，浏览器 WHATWG WebSocket API 只暴露 `1006`，导致 Web / Desktop WebView 丢失 30s 繁忙 `cooldown` 判定。
   - **Finding 3 (medium)**: Web 端停留在 `SOCKET_OPEN` 但未收到 `stream.ready` 的黑洞连接缺少探活超时与 `retryNow()` 手动脱困路径。
   - **Non-blocking 1 & 2**: `host_server.rs` 透传非 4xx/5xx 状态码需钳位到 `502`；iOS `classifyFailure` 需抽出纯函数以便直测。
2. **Round 2 (`fc52f33b8`) — Approved**:
   - 上述 3 项阻断与 2 项非阻断意见均已修复并补齐全端回归单测（IM 7 文件 30/30、Web 3 文件 35/35、Desktop Rust 23/23、iOS Simulator XCTest 12/12），无遗留问题。
3. **Round 3 (`8fd8babd5`, Commercial Multi-Tab + LRU `4009` Upgrade) — Changes Requested**:
   - **Finding 1 (high)**: 隐藏 Leader + 可见 Follower 在 `Close(4009)` 后，`scheduleReplacedVisibleBackoff` 20s 定时回调仅检查 Leader 自身 `isHidden()`，会反复回落 `retryAt: null` 导致无限 20s 乒乓而不重连。
   - **Finding 2 (high)**: 异步 `navigator.locks` 选举期间 `tabRole` 仍为 `"direct"`，若此时发生 token 刷新，`reconcileSession()` 会误调 `beginConnection()` 造成 Follower 泄漏多余连接/定时器。
   - **Finding 3 (medium)**: `startFollowerSession()` 等待 `ensureSession()` 期间若同账号 token 轮换，严格比对 `latest.accessToken !== readiness.accessToken` 会提前退出导致 Follower 永久卡在未同步状态。
   - **Finding 4 (low)**: 全标签页隐藏且因 `Close(4009)` 暂停时，若 Leader 关闭，隐藏 Follower 晋升为 Leader 后会立即后台重连。
4. **Round 4 (`0731c0cc6`) — Approved**:
   - Round 3 全部 4 项问题已在 `0731c0cc6` 闭环修复（`requestedByVisibleFollower` 标志、`"electing"` 状态、同用户 token 轮换续传、`promoteToLeader` 保留隐藏暂停态），并补齐 3 组专项多标签回归单测（Web 5 文件 45/45、IM 7 文件 30/30、Desktop Rust 24/24、iOS Simulator XCTest 12/12 全绿），无遗留问题。

## 流程收口

- 受审提交：`0731c0cc69fce1668fa87b018f234100dc28c2f1`
- 独立审查结论：Approved
- 开放问题：无
