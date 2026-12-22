# Review: bugfix-1066-gateway-ws-and-realtime-stream-fixes

- **Verdict**: Approved
- **validated_at**: `d736639f61538a788e6306e053b4f0f0befd1fa3`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Open Questions**: None (closed)

## Verdict Summary

| 审查维度 | Verdict | 说明 |
|---|---|---|
| Overall Review | `Approved` | 6 项修复均准确命中根因，无阻断或高危缺陷，边界清晰 |
| Code Correctness & Invariants | `pass` | 限流源地址、僵尸连接清理、RPC 超时优先级、前端/Rust 重连状态机与代理握手关闭排空逻辑严密 |
| Design / Fix Alignment | `aligned` | 实现与 `fix.md` 所列 6 项问题及退出标准逐项一致 |
| Spec Delta | `no spec delta` | 纯传输层/网关限流、重连状态机与代理握手缺陷修复，无长期 spec 变更 |
| Regression Tests | `pass` | 4 个测试文件覆盖各核心故障场景（IM 18/18、frontend 26/26、Desktop Rust 2/2 零警告） |

## 桌面原生操作验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 不涉及 | `d736639f6` | 无桌面系统通知交互改动 | 仅修复后台 `/im/ws/user` WS 关闭码 `1013` 冷却与 token 复用状态机，不改动系统通知弹窗、权限、点击跳转或展示逻辑 | `apps/desktop/src/notifications.rs` 仅变更 `run_single_session_stream` 的 `Close(1013)` 冷却与 `retry.token` 保留逻辑，已由 `cargo test --lib ws_close_1013_enters_cooldown_and_normal_close_preserves_access_token` 覆盖 |
| 通知 | Windows WebView2 | 不涉及 | `d736639f6` | 无桌面系统通知交互改动 | 仅修复后台 `/im/ws/user` WS 关闭码 `1013` 冷却与 token 复用状态机，不改动系统通知弹窗、权限、点击跳转或展示逻辑 | `apps/desktop/src/notifications.rs` 仅变更 `run_single_session_stream` 的 `Close(1013)` 冷却与 `retry.token` 保留逻辑，已由 `cargo test --lib ws_close_1013_enters_cooldown_and_normal_close_preserves_access_token` 覆盖 |

## Review Rounds

1. **Round 1 (`d736639f6`) — Approved**:
   - 无阻断/高危问题。
   - 核实了反代 `rateLimitSource(req)`、`Browser.lastSeen` + 45s ping / 90s 驱逐、`MODEL_SETUP_ACTION_TIMEOUT_MS` 30s 与 `CONSUMED_LATE_REPLIES`、前端 `reconcileSession()` 同账号保活/冷却与切账号清理、Desktop `notifications.rs` `1013` 冷却与 token 复用、`host_server.rs` 先连上游再 101 与 500ms Close 排空全部逻辑闭环。
