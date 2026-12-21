# bugfix-1066: 修复 IM 网关 WS 限流源地址/僵尸连接清理、非 Windows setup 超时与延迟回包、前端及 Desktop 实时流重连与 WS 代理握手

## Relations

- Related: bugfix-1064-onboarding-model-setup-and-stream-fixes, bugfix-1065-node-dsh-lifecycle-and-bridge-fixes

Platform-Parity-Exempt: iOS 客户端使用原生 URLSession WebSocket 直连 IM，不经过 Desktop host_server 本地代理或 Rust 通知守护进程，且无浏览器同源多实例与前端 token 刷新重建循环，因此本次不修改 iOS 代码；IM 网关侧限流源地址与僵尸连接回收对 Web / Desktop / iOS 三端统一生效。

## 原始报告

基于最新 `develop`（`7ce7b2c6f`）的系统性缺陷审计，定位到 6 个确切、无产品决策争议的实时流与网关缺陷：

1. `apps/im-server/src/gateway.ts:1834` 的用户 WebSocket 入口限流使用 `req.ip` 而非 `rateLimitSource(req)`，在反代/Cloudflare（`IM_TRUSTED_PROXY`）后所有用户共享反代 IP 的 30 次/60s 配额，触发全局 WS `1013` 误限流。
2. `apps/im-server/src/gateway.ts` / `apps/im-server/src/server.ts` 的 `Gateway.browsers` 集合缺少心跳活跃追踪与僵尸连接驱逐，半开 TCP 连接永久占据单用户 5 连接上限，导致正常终端持续收到 `1013`。
3. `apps/im-server/src/node-rpc.ts` 对非 Windows 节点的 `node.setup.request`（`discover` / `login` / `save` / `verify_save` / `confirm_save`）仅给默认 10s 超时（低于冷启动 DSH 与外部模型探测的 15s-30s），且 `CONSUMED_LATE_REPLIES` 漏掉 `node.setup` 与 `node.browser`，超时后迟到回包会向节点误发 `unsupported_frame`。
4. `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts:546` 的 `reconcileSession()` 在同账号 access token 刷新时无条件调用 `beginConnection()`，既会拆毁已健康的 WS、又会打断 `1013`/`429` 冷却窗口；切账号时也未先调用 `invalidateConnection()` 清理前用户的横幅、重连计数和冷却状态。
5. `apps/desktop/src/notifications.rs:1619,1645,1871` 的 Rust 通知守护进程在 WS 收到 `Close(1013)` 时因 `msg.into_text()` 忽略 Close 帧而未进入 30s 冷却，且每次 WS 退出前已将 `retry.token` 置 `None`，导致任意断线都强行触发一次 refresh token 轮换并与 WebView 争抢会话。
6. `apps/desktop/src/host_server.rs:5655,5735` 的 Desktop 本地 WS 代理先对 WebView 返回 HTTP 101 再连上游（上游不可达时 WebView 先触发 `onopen` 再立即断线，闪烁清除断连提示），且转发上游 `Close` 帧后立即 drop socket，容易以 TCP RST 将 `1013`/`1008` 劣化为 `1006`。

## 现象 / 复现

- 反代部署下多用户同时连 `/im/ws/user` → `req.ip` 全是反代地址，30 次/分即返回 `1013`。
- 客户端网络突断产生半开连接 → `g.browsers` 计数永远不降，超过 5 条后所有新连接收到 `1013`。
- macOS/Linux 节点调用 `discover` 或冷唤醒 `verify_save` 耗时 >10s → IM 网关 504，随后节点回包 `node.setup` 被网关拒为 `unsupported_frame`。
- 前端 access token 刷新 → 正在正常运行的 WS 被断开重建，或正在 30s 冷却期间直接重打 `/ws-ticket`。
- Desktop 通知进程遇到服务端 `1013` → 无冷却高速重试并反复刷新 refresh token。
- Desktop 本地代理在上游不可达时仍先 101 升级 WebView，或转发 `1013` Close 帧后立刻 RST 导致 WebView 仅看到 `1006`。

## 根因

1. `gateway.ts` 未复用 `context.ts` 导出的 `rateLimitSource(req)`。
2. `Browser` 结构无 `lastSeen`，`server.ts` 5s 巡检仅校验 `browserValid(b)`，未对静默连接发 WS `ping` 或驱逐超时死连接。
3. `node-rpc.ts` 未给非 Windows `node.setup.request` 慢操作分配 30s 超时，`CONSUMED_LATE_REPLIES` 遗漏 `'node.setup'` 与 `'node.browser'`。
4. `reconcileSession()` 未区分同账号刷新与跨账号切换，也未避让健康连接与 `cooldown` 冷却。
5. `notifications.rs` 未解析 `TungsteniteMsg::Close(frame)` 的关闭码，且在握手后立即清空 `retry.token` 而未在常规断线退出时写回。
6. `host_server.rs` 把上游 `connect_ws` 放在 `ws.on_upgrade` 回调内部，且转发 `Close` 帧后未做短时关闭握手排空。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 反代 WS 限流、僵尸连接 ping/terminate 清理、`node-rpc` 30s 超时与延迟回包吸收、`reconcileSession` 同账号保活/冷却与切账号清理、Desktop `notifications.rs` `1013` 冷却与 token 复用、`host_server.rs` 先连上游再 101 与 Close 排空是否准确无副作用 | change-code-review | IM server vitest、frontend `tsc -b` + `user-stream.test.ts`、Desktop `cargo test` |

**关键旅程录屏**: 不录：纯传输层/网关限流、实时流状态机与 Desktop 本地代理握手修复，无新页面或视觉改动。

## 修复

1. **IM 网关 WS 限流与僵尸浏览器连接回收**：
   - `apps/im-server/src/gateway.ts`：引入 `rateLimitSource(req)` 替换 `req.ip` 作为 `/im/ws/user` 的连接限流键；在 `Browser` 记录新增 `lastSeen` 并在收到有效消息帧与 WS `pong` 时刷新。
   - `apps/im-server/src/server.ts`：5 秒 `guard` 巡检中，对静默 >45s 的浏览器连接发 WS `ping()`，对静默 >90s 的半开/僵尸连接立即从 `ctx.gateway.browsers` 移除并 `terminate()` 释放单用户 5 连接配额。
2. **非 Windows `node.setup.request` 超时与延迟回包吸收**：
   - `apps/im-server/src/node-rpc.ts`：导出 `MODEL_SETUP_ACTION_TIMEOUT_MS = 30_000`，为非 Windows 的慢速 setup 操作（`discover`/`login`/`save`/`verify_save`/`confirm_save`）赋予 30s 超时与 `deadline_at`（保留 `refresh_cli` 与 Windows 的 60s）；在 `CONSUMED_LATE_REPLIES` 加入 `'node.setup'` 与 `'node.browser'` 吸收超时后的迟到回包。
3. **前端实时流 `reconcileSession()` 保活、冷却保护与切账号清理**：
   - `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts`：同账号 access token 刷新时，若当前 socket 处于 `OPEN` 或正处于服务端 `cooldown` 冷却期，仅更新 `activeToken` 而不拆毁健康连接或打断冷却；切换账号时先调用 `invalidateConnection()` 清理前用户的横幅、冷却和重连计数。
4. **Desktop 通知守护进程 `1013` 冷却与 token 复用**：
   - `apps/desktop/src/notifications.rs`：显式处理 `TungsteniteMsg::Close(frame)`，收到 `1013` 时写入 30s `retry.ticket_after`、保留 `retry.token` / `retry.verified_user` 并复位失败计数；常规断线（非 `membership_changed`、非 `1008`）退出时保留 `retry.token` 避免每次断线强制轮换 refresh token。
5. **Desktop 本地 WS 代理先连上游再 101 升级与 Close 握手排空**：
   - `apps/desktop/src/host_server.rs`：将 `connect_ws` 与 `epoch_rx.changed()` 移到 `ws.on_upgrade(...)` 之前（工作区切换返回 409，上游不可达返回 502，避免先 101 再瞬断）；转发上游 `Close` 帧后最长等待 500ms 排空 WebView 的关闭响应帧，防止 TCP RST 将 `1013`/`1008` 劣化为 `1006`。

## 验证

- `pnpm --filter @nano/im-server... build`：3 个工作区包编译通过。
- `pnpm exec vitest run apps/im-server/tests/node-rpc.test.ts apps/im-server/tests/node-rpc-windows-and-disconnect.test.ts apps/im-server/tests/gateway-ws-ratelimit-and-eviction.test.ts`：3 个测试文件、18 个用例全部通过。
- `cd src/IM/frontend && npx tsc -b && npx vitest run src/realtime/user-stream/user-stream.test.ts`：类型检查通过，26/26 用例通过。
- `cd apps/desktop && cargo test --lib -- ws_proxy_rejects_unreachable_upstream_before_101_and_preserves_upstream_1013_close_code ws_close_1013_enters_cooldown_and_normal_close_preserves_access_token`：2/2 通过（零警告）。
