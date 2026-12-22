# Review: bugfix-1088-ws-origin-same-host-and-1008-backoff

- **Verdict**: Approved
- **Reviewed HEAD**: `4f474747e40329ef86774ab1518b78d9a5f1526f`
- **validated_at**: `4f474747e40329ef86774ab1518b78d9a5f1526f`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Open Questions**: None (closed)

## 审查结果

| 审查维度 | 判断 | 说明 |
|---|---|---|
| Overall Review | `Approved` | 两轮审查（`ca77199f7` -> `4f474747e`）完成收口，Finding #2–#5 已全部闭环，Finding #1（`trajectory.ts`）作为明确后续范围记录，无阻断问题 |
| IM Server Same-Origin IP Check (`server.ts`) | `pass` | 仅在非 `IM_PUBLIC_MODE=1`、非 `soloMode` 且 `publicUrl` 为 `http:` 时放行与 `Host` 严格同源的规范 IP 字面量 `Origin`；`scheme` 仅由 `socket.encrypted` 与 `IM_TRUSTED_PROXY` 验证的 `x-forwarded-proto` 推导；`rawHost` 拒绝控制字符与异常定界符；CSWSH、DNS Rebinding、跨端口、跨协议、`https` `publicUrl` 及 `soloMode` 边界完整保留 |
| WS Pre-upgrade HTTP 403 (`gateway.ts`) | `pass` | `/im/ws/user` `preHandler` 在 `reply.hijack()` / HTTP 101 升级前校验 `Origin` 并返回 `403 { detail: "browser origin not allowed" }`，且位于 `ws:source` 限流前避免跨站请求耗尽受害者 IP 配额；handler 内保留 `1008` 防御兜底 |
| Frontend `Close(1008)` Backoff (`user-stream-runtime.ts`) | `pass` | 每次 `1008` 输出含关闭码、可选原因与尝试次数的诊断日志；前 3 次保留 `1s/2s/4s` 退避，第 4 次起进入 `30s -> 60s -> 120s -> 240s -> 300s` 冷却并阻止 `retryNow()`/`online`/`visibilitychange` 绕过；恢复/切号/`4009`/非 `1008` 均清零计数；完整保持 `bugfix-1075` `stream.ready` 契约以及 `SILENT_RECONNECT_GRACE_MS`（5s）/`FOREGROUND_LIVENESS_TIMEOUT_MS`（5s）既有阈值 |
| Tests & Size Guardrails | `pass` | `gateway-ws-origin.test.ts`（299 行）与 `user-stream-policy-close.test.ts`（193 行）均 <= 400 行，覆盖同源 `10.0.2.2`/LAN IPv4 101 + `stream.ready`、非法 `Origin` 403 与错误体断言、安全边界、诊断日志、冷却 `retryAt` 与 `visibilityState` 恢复 |
| Design / Fix Alignment | `aligned` | 实现、测试与 `fix.md` 描述的根因、范围、宽限阈值核查结论完全一致 |
| Spec Delta | `no spec delta` | Bugfix lite，不修改长期 `docs/specs/` 契约 |
| Multi-Platform Impact (`iOS` / `Desktop`) | `retained` | 已核实 `src/IM/ios/NanoIM/Client/UserStream.swift:222` 发送与 `server` 同源的 `Origin`，`apps/desktop/src/host_server.rs:5921-5923, 5935-5950` 携带 `Origin: <im_origin>` 并原样透传上游 HTTP 403；服务端修复同步惠及 Web、Desktop 与 iOS，无需修改 Swift 或 Rust 代码 |

## Review Rounds

1. **Round 1 (`ca77199f7`) — Approved（附非阻断改进建议）**:
   - **Finding 1 (medium, deferred follow-up)**: `apps/im-server/src/trajectory.ts:339` 仍使用 2 参数 `isTrustedBrowserOrigin(ctx, request.headers.origin)` 且在升级后关闭 `1008`；为保持本次 diff 聚焦 `/im/ws/user` 并保留 `selfhost-bootstrap.test.ts` 既有 `agent-trajectory` 断言，记录为独立后续改进项。
   - **Finding 2 (low)**: `fix.md:28` 关于 `retryNow`/`online`/`visibilitychange` 的括号措辞与实现矛盾。
   - **Finding 3 (low)**: `BrowserOriginRequest` 缺少 JSDoc、`requestOriginForHost` 建议不再依赖 `request.protocol` 并拒绝控制字符。
   - **Finding 4 (low)**: `gateway-ws-origin.test.ts` 未断言 HTTP 403 JSON 错误体。
   - **Finding 5 (low)**: `user-stream-policy-close.test.ts` 未在 `afterEach` 恢复 `document.visibilityState`，且第 5 次冷却应直接断言 `retryAt`。
2. **Round 2 (`4f474747e`) — Approved**:
   - Finding #2–#5 已全部闭环并经复审确认；复跑 `tsc -b packages/product-contracts apps/im-server`、`gateway-ws-origin.test.ts`（3/3）、`selfhost-bootstrap.test.ts`（5/5）及 `src/IM/frontend` `user-stream/`（42/42）全部通过。

## 后续跟踪

- `/im/ws/agent-trajectory`（`apps/im-server/src/trajectory.ts:339`）接入 3 参数 `isTrustedBrowserOrigin(ctx, request.headers.origin, request)` 与握手前 HTTP 403 拒连留作独立后续小修。

## 流程收口

- 受审提交：`4f474747e40329ef86774ab1518b78d9a5f1526f`
- 独立审查结论：Approved
- 开放问题：无
