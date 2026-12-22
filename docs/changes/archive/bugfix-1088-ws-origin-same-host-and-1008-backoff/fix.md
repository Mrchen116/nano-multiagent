# bugfix-1088: 修复 WS 同源 IP Origin 误拒触发 1008 重连循环与顶部横幅常驻

## Relations

- Related: bugfix-1075-realtime-stream-admission-and-ready-ack

## 原始报告

Windows 复测新-5：节点在线时，顶部「正在恢复实时更新。」反复出现。

已核实的根因：
1. Desktop WS 代理 `apps/desktop/src/host_server.rs:5921-5923` 代理 `/im/ws/user` 时携带 `Origin: <im_origin>`（例如 `http://10.0.2.2:18021` 或局域网 IP）；
2. 当 IM 以 `im-server serve --host 0.0.0.0 --port 18021` 启动且未显式设置 `IM_PUBLIC_URL` 时，`apps/im-server/src/main.ts:123-129` 与 `apps/im-server/src/server.ts:122-156` 默认 `publicUrl = http://localhost:18021`，`allowedBrowserOrigins` 仅信任 `localhost`/`127.0.0.1`/`[::1]`，不信任同主机同端口的请求 `Host` Origin（例如通过 `http://10.0.2.2:18021` 访问 `Host: 10.0.2.2:18021` 的同源升级请求）；
3. `apps/im-server/src/gateway.ts:1885, 1904-1907` 没有在升级前拒绝非法 Origin，而是先返回 HTTP 101 建立 WebSocket 再立刻 `Close(1008)`；
4. 前端 `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts:863-876` 对 `1008` 未做策略拒连退避收口与诊断日志，持续按 `scheduleReconnect(0, "reconnecting")`（1s/2s/4s/...30s 循环）重连，5 秒后持续显示「正在恢复实时更新。」。

## 现象 / 复现

- 以 `im-server serve --host 0.0.0.0 --port 18021`（未设置 `IM_PUBLIC_URL`、`IM_PUBLIC_MODE`、`IM_SOLO_MODE`）启动 IM 服务；
- 客户端（如 Desktop WS 代理或浏览器）通过 `http://10.0.2.2:18021` 或局域网 IPv4/IPv6 地址访问 `ws://10.0.2.2:18021/im/ws/user?ticket=...`，请求头包含 `Host: 10.0.2.2:18021` 和 `Origin: http://10.0.2.2:18021`；
- 服务端先返回 HTTP 101，随即下发 `Close(1008)`，客户端重连并在 5 秒后持续显示「正在恢复实时更新。」；
- 跨站恶意页面（如 `Origin: https://evil.example` 访问 `Host: 10.0.2.2:18021`）目前同样先拿到 HTTP 101 再收到 `Close(1008)`，而不是在握手前被 HTTP 403 拒绝。

## 根因

1. `apps/im-server/src/server.ts` 的 `isTrustedBrowserOrigin` 仅比对静态 `allowedBrowserOrigins(ctx.publicUrl)` 与 `soloMode` 策略，未在非 `IM_PUBLIC_MODE`、非 `soloMode`、HTTP 本地/局域网部署下接受与请求 `Host` 严格同源（同 scheme + 同 IP 字面量主机 + 同有效端口）的浏览器 `Origin`。
2. `apps/im-server/src/gateway.ts` 在 `/im/ws/user` 的 `preHandler` 中遇到不受信任的 `Origin` 时直接 `return` 放行至 HTTP 101 升级，直到 WS handler 内才 `socket.close(1008)`。
3. `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts` 在收到 `Close(1008)` 时未记录明确诊断日志，也未对连续未准入 `1008` 策略拒连做指数冷却收口（修复前无限停留在 `reconnecting` 态，`retryNow`/`online`/`visibilitychange` 可不断提前重试且永不收敛）；此外需核查 `SILENT_RECONNECT_GRACE_MS`（5s）和 `FOREGROUND_LIVENESS_TIMEOUT_MS`（5s）是否与 `bugfix-1075` 契约一致且无误断/闪条。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 同源 IP `Origin` 校验是否严格保持 CSWSH / DNS Rebinding / `IM_PUBLIC_MODE` / `soloMode` 防护；非法 `Origin` 是否在 `/im/ws/user` 升级前返回 HTTP 403；前端 `1008` 策略拒连是否带清晰日志并进入退避冷却而不破坏 `bugfix-1075` `stream.ready` 及既有 `user-stream` 测试 | change-code-review | IM Server `vitest`（含新增同源 IP / 跨站 / 跨端口 / 跨协议 / DNS Rebinding / `soloMode` / `IM_PUBLIC_MODE` 测试）、Frontend `tsc -b` + `vitest`、仓内门禁脚本 |

**关键旅程录屏**: 不录：WS 握手 Origin 校验与前端 `1008` 退避收口修复，无新页面或视觉样式改动。

## 修复

1. **IM 服务端同源 IP `Origin` 校验（`apps/im-server/src/server.ts`）**：
   - 新增并导出 `BrowserOriginRequest` 接口，扩展 `isTrustedBrowserOrigin(ctx, origin, request?)`（完全向后兼容既有 2 参数调用）。
   - 在非 `IM_PUBLIC_MODE=1`、非 `soloMode` 且 `ctx.publicUrl` 为 `http:` 的本地/局域网部署下，当 `Origin` 为规范 `http:`/`https:` URL、无 userinfo、主机名为 IP 字面量（`node:net` `isIP`，IPv4/IPv6，防止 DNS Rebinding）且与请求 `Host` 解析出的规范 origin（同 scheme + 同 host + 同有效端口；`https` 仅信任 `socket.encrypted` 或 `IM_TRUSTED_PROXY` 匹配的 `x-forwarded-proto: https`）严格一致时，视为合法同源连接予以放行（如 `http://10.0.2.2:18021` 或局域网 IP 访问监听 `0.0.0.0:18021` 的 IM）。
   - 保持 `IM_PUBLIC_MODE=1`、`https:` `publicUrl` 以及 `soloMode`（含 `IM_SOLO_ALLOW_LAN` 开关、RFC1918 与 `activeListenerPort` 约束）原有边界不变，绝不放行第三方跨站、跨端口、跨协议或域名 DNS Rebinding `Origin`。
2. **WS `/im/ws/user` 握手前 HTTP 403 拒连（`apps/im-server/src/gateway.ts`）**：
   - 在 `preHandler` 中传入 `req` 调用 `isTrustedBrowserOrigin(ctx, req.headers.origin, req)`，不信任的 `Origin` 直接在 HTTP 101 升级前返回 `403 { detail: "browser origin not allowed" }`，消除先 101 再 `Close(1008)` 的闪烁与误连；handler 内保留同名校验作为防御兜底。
   - 更新 `apps/im-server/tests/selfhost-bootstrap.test.ts` 中 `/im/ws/user` 非法跨站 `Origin` 断言为握手前 HTTP `403`。
3. **Web 前端 `Close(1008)` 诊断日志与指数冷却收口（`src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts`）**：
   - 放宽 `UserStreamSocket.onclose` 参数类型以接收可选 `reason`。
   - 追踪连续未准入 `Close(1008)` 次数 `consecutivePolicyCloses`（在 `confirmStreamReady`、`invalidateConnection`、`handleReplacedClose` 及非 `1008` 关闭时清零）：每次收到 `1008` 均通过 `reportError` 输出包含关闭码、原因与尝试次数的清晰诊断日志；前 3 次保留既有 `1s/2s/4s` 指数退避以兼容瞬态票据失效与既有 `user-stream.test.ts` 契约，自第 4 次（`POLICY_CLOSE_COOLDOWN_THRESHOLD = 4`）起进入 `cooldown` 指数冷却（`30s -> 60s -> 120s -> 240s -> 300s` 封顶），阻断 `retryNow()`/`online`/`visibilitychange` 触发的重连风暴。
   - **宽限与探活阈值核查**：确认 `SILENT_RECONNECT_GRACE_MS`（5s）与 `FOREGROUND_LIVENESS_TIMEOUT_MS`（5s）为 `bugfix-1075` 既有契约且被既有 `user-stream.test.ts` 显式断言（分别覆盖 5s 挂起提示与黑洞 socket 探活自愈），本轮反复闪条根因确为 `1008` 循环而非宽限过紧，故保持原值不变。
4. **回归测试与多端影响确认**：
   - 新增 `apps/im-server/tests/gateway-ws-origin.test.ts`（299 行，覆盖 `10.0.2.2`/LAN IPv4 同源 HTTP 101 + `stream.ready`、跨站/跨端口/跨协议/缺失/`null`/DNS Rebinding/伪造 `X-Forwarded-Proto` 握手前 HTTP 403 与错误体断言，以及 IPv6、`IM_PUBLIC_MODE`、`https` `publicUrl`、trusted proxy、`soloMode` 边界）。
   - 新增 `src/IM/frontend/src/realtime/user-stream/user-stream-policy-close.test.ts`（193 行，覆盖 `1008` 诊断日志、第 4/5 次进入 `30s -> 60s` 冷却与 `retryAt` 断言、阻止 `retryNow`/`online`/`visibilitychange` 绕过、`stream.ready` 恢复与切号重置，并在 `afterEach` 恢复 `document.visibilityState`）。
   - 已核实 iOS `src/IM/ios/NanoIM/Client/UserStream.swift:222` 已发送与 `server` 同源的 `Origin` 请求头，服务端修复同步惠及 iOS/Desktop/Web，无需修改 Swift 或桌面 Rust 代码。

## 验证

- `./node_modules/.bin/tsc -b packages/product-contracts apps/im-server packages/channels`：通过。
- `./node_modules/.bin/vitest run apps/im-server/tests/gateway-ws-origin.test.ts apps/im-server/tests/gateway-ws-ratelimit-and-eviction.test.ts apps/im-server/tests/selfhost-bootstrap.test.ts apps/im-server/tests/windows-sqlite-and-loopback.test.ts`：4 个文件、15/15 通过（含 `gateway-ws-origin.test.ts` 3/3 单独复跑通过）。
- `./node_modules/.bin/vitest run apps/im-server/tests/team-admission-events.test.ts apps/im-server/tests/e2e/trajectory.test.ts apps/im-server/tests/node-connection.test.ts apps/im-server/tests/e2e/chat-relay-http-contract.test.ts`：4 个文件、17/17 通过（`team-admission-events` 1/1、`trajectory` 9/9、`node-connection` 5/5、`chat-relay-http-contract` 2/2）。
- `cd src/IM/frontend && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vitest run src/realtime/user-stream/`：类型检查通过，5 个文件、42/42 通过（含 `user-stream-policy-close.test.ts` 2/2 及既有 `user-stream.test.ts` 30/30、`tab-coordinator.test.ts` 6/6、`connection-notice.test.tsx` 2/2、`delivery-receipts.test.ts` 2/2）。
- `GITHUB_BASE_REF=develop /Users/czj/Repos/nano-multiagent/.venv/bin/python -m pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py`：18/18 通过（新增测试文件分别为 299 行和 193 行，均 <= 400 行）。
