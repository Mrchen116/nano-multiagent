# Review: bugfix-1075-realtime-stream-admission-and-ready-ack

- **Verdict**: Approved
- **Reviewed HEAD**: `fc52f33b8d99dfc803783ff6bd70b618b011de82`
- **validated_at**: `fc52f33b8d99dfc803783ff6bd70b618b011de82`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Open Questions**: None (closed)

## 审查结果

| 审查维度 | 判断 | 说明 |
|---|---|---|
| Overall Review | `Approved` | Round 1 的 3 项阻断问题与 2 项非阻断建议均已在 `fc52f33b8` 闭环修复并复审通过 |
| Shared Contracts | `pass` | `userStreamReady = { op: 'event', event_type: 'stream.ready', data: {} }` 前后向兼容所有新旧客户端，契约产物已同步校验 |
| IM Server (`gateway.ts` & `identity-routes.ts`) | `pass` | `/im/v1/auth/ws-ticket` 与 `/im/ws/user` `preHandler` 双层升级前准入、`pendingUserAdmissions` 双监听防泄漏、`OPEN`-only 计数及 `stream.ready` 下发闭环 |
| Web Frontend (`user-stream`) | `pass` | 仅在 `stream.ready` 或有效服务端帧后清除恢复/繁忙状态；支持 429 与带 `Retry-After` 的 503 冷却、1.5s 旧服务端探测与 5s 探活超时、以及 `retryNow()` 手动脱困 |
| Desktop Rust (`network_proxy` / `host_server` / `notifications`) | `pass` | `WsConnectError` 保留升级拒绝状态码与 `Retry-After`，代理透传 4xx/5xx，通知守护进程按 `Retry-After` 冷却并在 `stream.ready` 后才标记 `ws_connected` |
| iOS (`UserStream.swift` & `ChatStore.swift`) | `pass` | `classifyUserStreamFailure` 准确映射 HTTP 429/503 与 `Close(1013)`，`HandshakeReadiness` 消费 `stream.ready` 且断流立即中止握手，非 `resync_required` 干净 EOF 走退避重试 |
| Design / Fix Alignment | `aligned` | 实现与 `fix.md` 所列根因、跨端一致语义及回归验证证据完全一致 |
| Spec Delta | `no spec delta` | Bugfix lite，实时流准入与就绪确认修复未引入长期 spec 变更 |

## 受影响共享路径场景保留说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | `src/IM/frontend/src/features/people/people-directory-page.test.tsx` | `packages/product-contracts/src/im-chat-http.ts` 仅新增导出 `userStreamReady` 常量，未修改通讯录/成员列表 HTTP 契约或页面逻辑 |
| people/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | `packages/product-contracts/src/im-chat-http.ts` 仅新增导出 `userStreamReady` 常量，未修改 iOS 通讯录/成员列表契约或界面逻辑 |
| account/Web | retained | `src/IM/frontend/src/features/settings/account/account-page.test.tsx` | `apps/im-server/src/identity-routes.ts` 仅在 `POST /im/v1/auth/ws-ticket` 补充实时流容量/来源限流前置检查，未改动账号资料/安全路由 |
| account/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | `apps/im-server/src/identity-routes.ts` 仅在 `POST /im/v1/auth/ws-ticket` 补充实时流容量/来源限流前置检查，未改动 iOS 账号与安全流程 |

## 桌面原生操作验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 缺口 | `fc52f33b8` | 本轮未执行 macOS 原生桌面安装包 GUI 实测 | 未改动系统通知弹窗、权限或点击跳转逻辑；仅修改后台 `/im/ws/user` 守护进程的 HTTP 429/503 冷却与 `stream.ready` 就绪状态机 | 后台状态机与本地 WS 代理已由 `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- notifications::tests ws_proxy_rejects_unreachable_upstream_before_101_and_preserves_upstream_1013_close_code network_proxy::tests`（23/23 通过）覆盖；原生 macOS 桌面打包通知 UI 留待桌面候选包集成验收 |
| 通知 | Windows WebView2 | 缺口 | `fc52f33b8` | 本机为 macOS 环境，未执行 Windows WebView2 原生实测 | 未改动 Windows Toast 通知展示、AUMID 或点击跳转逻辑；仅修改共享 Rust 后台实时流冷却与 `stream.ready` 消费逻辑 | 共享 Rust 通知守护进程与代理逻辑已由 `cargo test --manifest-path apps/desktop/Cargo.toml --lib`（23/23 通过）验证；Windows WebView2 原生安装包留待 Windows 候选包验收 |

## Review Rounds

1. **Round 1 (`7114482bc`) — Changes Requested**:
   - **Finding 1 (high)**: `gateway.ts` `preHandler` 仅监听 `req.raw.once("close")`，在 HTTP 400/异常中止升级时 `req.raw` 不触发 `close` 导致 `pendingUserAdmissions` 永久泄漏。
   - **Finding 2 (high)**: 仅在 `GET /im/ws/user` 返回升级前 HTTP 503/429 时，浏览器 WHATWG WebSocket API 只暴露 `1006`，导致 Web / Desktop WebView 丢失 30s 繁忙 `cooldown` 判定。
   - **Finding 3 (medium)**: Web 端停留在 `SOCKET_OPEN` 但未收到 `stream.ready` 的黑洞连接缺少探活超时与 `retryNow()` 手动脱困路径。
   - **Non-blocking 1 & 2**: `host_server.rs` 透传非 4xx/5xx 状态码需钳位到 `502`；iOS `classifyFailure` 需抽出纯函数以便直测。
2. **Round 2 (`fc52f33b8`) — Approved**:
   - 上述 3 项阻断与 2 项非阻断意见均已修复并补齐全端回归单测（IM 7 文件 30/30、Web 3 文件 35/35、Desktop Rust 23/23、iOS Simulator XCTest 12/12），无遗留问题。

## 流程收口

- 受审提交：`fc52f33b8d99dfc803783ff6bd70b618b011de82`
- 独立审查结论：Approved
- 开放问题：无
