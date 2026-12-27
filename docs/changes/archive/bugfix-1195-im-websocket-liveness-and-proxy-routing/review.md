# Review — bugfix-1195-im-websocket-liveness-and-proxy-routing

- Reviewed HEAD: `de38bf6dc50bfcbe51ba8bd042c31cd4af530f1b`
- Validated At: `de38bf6dc50bfcbe51ba8bd042c31cd4af530f1b`
- Base: `origin/develop`

## Review Results

| Gate | Verdict | Notes |
|---|---|---|
| Independent Code Review (`change-code-review`) | Approved | Round 1 (`06f0b0f81`) blocking & non-blocking findings all resolved and verified closed in Round 2 (`de38bf6dc`). |
| Desktop Rust Test Suite | Pass | `cargo test --manifest-path apps/desktop/Cargo.toml`: 213 passed (203 lib + 9 `attachment_transfer` + 1 `instance_lock`), 0 failed, 0 warnings. |
| Frontend Vitest & Typecheck | Pass | `src/realtime/user-stream/`: 7 test files / 53 tests passed; `tsc -b --noEmit` passed. |
| Repo Gates (`docs-check`, `check_source_size`, `check_platform_parity`, contracts) | Pass | All checks passed with 0 blockers (`notifications.rs` = 796 lines <= 800; `Platform-Parity-Exempt` declared). |

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 通知 | macOS WKWebView | 缺口 | — | — | — | 本单仅加固 Desktop `notifications.rs` WebSocket 写超时与 ping/pong 活性断连重连逻辑，未改动系统通知弹窗展现或权限接口，未运行交互式桌面通知真机验收；已由 `cargo test`（213 passed，含 `notifications/stream_tests.rs` 半开断连与退避回归测试）覆盖 |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 当前开发机为 macOS，无交互式 Windows 桌面真机会话；`notifications.rs` 活性超时与分体代理 `ws://` 路由已由 Rust 单元测试（213 passed）与 Windows CI 构建覆盖 |

## Summary of Addressed Review Findings

- Added `liveness_failed` tracking and `WsLivenessConfig::healthy_uptime` in `notifications.rs` / `notifications/retry.rs` so unadmitted black-holed WebSocket connections that expire on `pong_deadline` or ping `write_timeout` always increment failure backoff instead of resetting failures via elapsed uptime.
- Guarded `nextSocket.onerror` in `user-stream-runtime.ts` against stale generations/sockets after intentional `CONNECTING` aborts.
- Moved `isolated_session` test helper to `notifications/stream_tests.rs` to keep `notifications.rs` cleanly formatted under 800 lines, bounded upstream HTTP upgrade request writes in `broker.rs`, and added proxied black-hole timeout test coverage in `broker_tests.rs`.
