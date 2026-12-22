# bugfix-1084: Desktop 12 处短接口/鉴权/轮询调用补齐 per-request 短超时

## Relations

- Related: bugfix-1072-desktop-gc-logs-timeouts-and-host-hygiene

## 现象 / 复现

在基线 commit `9088db43e` 上，桌面端共享 HTTP client 均使用 `5s connect_timeout + 150s` 总超时：
- `apps/desktop/src/lan.rs:377-378`（`direct_client`）
- `apps/desktop/src/host_server.rs:847-851`（`http_client`）

客户端级 150s 默认超时不能调低，因为 `handle_im_proxy`（`host_server.rs:5762`）、文件下载 `transfer`（`system_actions.rs:334`）以及创建 agent（`host_server.rs:3353`）明确依赖 150s（乃至更长）超时。

但以下 12 处短接口/鉴权/轮询调用（无论 LAN `direct_client` 还是远端 `http_client`）未覆盖 `.timeout(...)`，在服务端 TCP 建连成功但响应卡死时会挂满 150s：

1. `apps/desktop/src/host_server.rs:1109`（`IM_ME` in `authenticate_at`）
2. `apps/desktop/src/host_server.rs:3431`（`CONFIGURE_AGENT`）
3. `apps/desktop/src/host_server.rs:4371`（`TRAJECTORY_AUTHORIZE`）
4. `apps/desktop/src/host_server.rs:4948`（`ATTACHMENT_AUTHORIZE`）
5. `apps/desktop/src/host_server.rs:5232`（`forward_im_auth_establish`：登录/注册/初始化/配对）
6. `apps/desktop/src/host_server.rs:5484`（`AUTH_LOGOUT`：甚至丢弃返回值却同步等待最长 150s）
7. `apps/desktop/src/notifications.rs:1408`（`SYNC`）
8. `apps/desktop/src/notifications.rs:1423`（`CONVERSATIONS`）
9. `apps/desktop/src/notifications.rs:1579`（`WS_TICKET`）
10. `apps/desktop/src/updater.rs:2233`（`IM_ME` in `obtain_im_access_token`）
11. `apps/desktop/src/updater.rs:2799`/`2884`（`NODE_UPDATE`）与 `3110`/`2896`（`CANCEL_NODE_UPDATE`）
12. `apps/desktop/src/updater.rs:2951`（`NODES` in `spawn_online_node_update_poller`）

## 根因与不变量

- 根因：上述 12 处调用复用 `state.im_client(...)`（返回 `direct_client` 或 `http_client`）且未在 `RequestBuilder` 上设置 `.timeout(...)`，TCP 建连成功后若服务端迟迟不返回响应头或响应体，请求会继承客户端默认的 150s 总超时（`notifications.rs:1261`、`usage.rs:437`、`host_server.rs:5392`、`lan.rs:388,431`、`updater.rs:1982` 等既有短调用已显式配置 4~15s）。
- 服务端核对补充：`node-updates.ts` 的 `begin` / `cancel` 为本地 SQLite 事务 + 异步 WS 派发，无同步长 RPC；`control-routes.ts` 的 `CONFIGURE_AGENT`（`ops.update`）会经过节点 RPC，但 `host_server.rs:3429` 仅在 `CREATE_NODE_AGENT` 成功后做 best-effort 心跳同步（失败回退 `heartbeat_synced: false`），因此设为 15s 既避免挂满 150s 也给常规节点确认留出缓冲。
- 必须保住的不变量：
  - `direct_client`（`lan.rs`）与 `http_client`（`host_server.rs`）保持 `5s connect_timeout + 150s` 总超时不变；
  - `handle_im_proxy`（`host_server.rs:5762`）、`transfer`（`system_actions.rs:334`）、`CREATE_NODE_AGENT`（`host_server.rs:3353`）保持长超时不变；
  - `stream_read` 中的 `SYNC` / `CONVERSATIONS` 超时写在请求构造闭包内，确保 401 刷新重试同样受短超时约束；
  - 本次新增/补齐的短超时均使用 `host_server.rs` 集中定义的命名 `pub(crate) const` 常量，不散落魔法数字（既有多处已带显式短超时的调用保持原字面量，避免扩大 diff）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 12 处短调用是否全部补齐合理命名常量 per-request 超时、无遗漏短调用点、未破坏 3 处长超时路径，且慢服务端测试覆盖真实超时与错误/回退语义 | change-code-review | `cargo test --manifest-path apps/desktop/Cargo.toml --lib`（含针对本地挂起 mock server 的真实超时回归测试）+ `git diff --check` |

**关键旅程录屏**: 不录：本次为桌面端宿主 HTTP 请求超时上限修复，无 UI 交互变更，由连接挂起 mock 服务端的 Rust 自动化回归测试覆盖。

## 修复

- 在 `apps/desktop/src/host_server.rs` 集中定义 7 个命名 `pub(crate) const` per-request 短超时常量，避免魔法数字散落：
  - `IM_AUTH_VERIFY_TIMEOUT = 8s`（鉴权/授权/票据校验）
  - `IM_AUTH_ESTABLISH_TIMEOUT = 15s`（登录/注册/初始化/配对）
  - `IM_AUTH_LOGOUT_TIMEOUT = 3s`（best-effort 登出撤销，防止拖住 UI）
  - `IM_AGENT_CONFIG_TIMEOUT = 15s`（克隆助手后的 best-effort `CONFIGURE_AGENT` 补丁，超期回退 `heartbeat_synced: false`）
  - `IM_SYNC_TIMEOUT = 10s`（通知守护进程 `SYNC` / `CONVERSATIONS` 快照同步）
  - `IM_NODE_UPDATE_CONTROL_TIMEOUT = 15s`（`NODE_UPDATE` / `CANCEL_NODE_UPDATE`）
  - `IM_NODE_STATUS_POLL_TIMEOUT = 10s`（在线节点更新状态轮询 `NODES`）
- 补齐全部 12 处（13 个请求构造点）per-request `.timeout(...)`：
  1. `apps/desktop/src/host_server.rs`：`authenticate_at` 中 `IM_ME` -> `IM_AUTH_VERIFY_TIMEOUT`
  2. `apps/desktop/src/host_server.rs`：提取 `patch_cloned_agent_config` 包装 `CONFIGURE_AGENT` -> `IM_AGENT_CONFIG_TIMEOUT`（`CREATE_NODE_AGENT` 保持原长超时）
  3. `apps/desktop/src/host_server.rs`：`handle_local_trajectory_prepare` 中 `TRAJECTORY_AUTHORIZE` -> `IM_AUTH_VERIFY_TIMEOUT`
  4. `apps/desktop/src/host_server.rs`：`authorize_chat_attachment` 中 `ATTACHMENT_AUTHORIZE` -> `IM_AUTH_VERIFY_TIMEOUT`
  5. `apps/desktop/src/host_server.rs`：`forward_im_auth_establish` -> `IM_AUTH_ESTABLISH_TIMEOUT`
  6. `apps/desktop/src/host_server.rs`：`handle_im_auth_logout` 中 `AUTH_LOGOUT` -> `IM_AUTH_LOGOUT_TIMEOUT`
  7. `apps/desktop/src/notifications.rs`：`sync_conversations_and_cursor` 中 `SYNC`（位于 `stream_read` 闭包内，覆盖 401 重试）-> `IM_SYNC_TIMEOUT`
  8. `apps/desktop/src/notifications.rs`：`sync_conversations_and_cursor` 中 `CONVERSATIONS`（位于 `stream_read` 闭包内，覆盖 401 重试）-> `IM_SYNC_TIMEOUT`
  9. `apps/desktop/src/notifications.rs`：`run_single_session_stream` 中 `WS_TICKET` -> `IM_AUTH_VERIFY_TIMEOUT`
  10. `apps/desktop/src/updater.rs`：`obtain_im_access_token` 中 `IM_ME` -> `IM_AUTH_VERIFY_TIMEOUT`
  11. `apps/desktop/src/updater.rs`：`begin_node_update`（`NODE_UPDATE`）与 `request_node_cancellation`（`CANCEL_NODE_UPDATE`）-> `IM_NODE_UPDATE_CONTROL_TIMEOUT`
  12. `apps/desktop/src/updater.rs`：`spawn_online_node_update_poller` 中 `NODES` -> `IM_NODE_STATUS_POLL_TIMEOUT`
- 核查其余 `im_client` / `direct_client` / `http_client` 调用点（以下行号为基线 `9088db43e` 位置）：
  - `lan.rs:388,431`（5s）、`host_server.rs:2147`（800ms）、`host_server.rs:5392`（8s）、`notifications.rs:1261,1306`（8s）、`updater.rs:1982`（15s）、`usage.rs:305,437`（4s）、`local_im.rs:1164,1749,2041`（8s/10s/<=1.2s）均已带显式短超时，无遗漏短调用点；
  - `direct_client`（`lan.rs:377-378`）与 `http_client`（`host_server.rs:847-851`）继续保留 `5s connect_timeout + 150s` 总超时；
  - `handle_im_proxy`（`host_server.rs:5762`）、`transfer`（`system_actions.rs:334`）与直接调用的 `CREATE_NODE_AGENT`（`host_server.rs:3353`）保持 150s 默认超时不变，代理路由 `POST /im/v1/nodes/:node_id/agents` 仍由 `im_proxy_request` 覆盖为 410s。
- 新增 3 组并发慢服务端（`std::future::pending` 建连后永久挂起）真实超时回归测试：
  - `host_server::tests::short_im_requests_time_out_without_inheriting_proxy_default`（覆盖全部 6 处 `host_server.rs` 短调用 + 验证 `im_proxy_request` 未给普通代理覆盖短超时且代理路径 `POST /im/v1/nodes/:node_id/agents` 仍为 410s）
  - `notifications::tests::hung_notification_http_calls_time_out_without_waiting_150s`（覆盖 `SYNC`、`CONVERSATIONS` 回退及 `WS_TICKET`）
  - `updater::tests::hung_updater_im_calls_time_out_without_waiting_150s`（覆盖 `IM_ME`、`NODE_UPDATE`、`CANCEL_NODE_UPDATE` 及 `NODES` 轮询超时后下一轮恢复）

## 验证

- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- time_out_without`（沙盒外，因沙盒限制回环 TCP 建连）：3 passed, 0 failed（20.04s）。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- --skip real_node_dsh_web_fetch_hot_switches_http_and_socks5_without_leaking_real_password`（沙盒外）：151 passed, 0 failed, 2 ignored（22.68s）。
- `git diff --check`：无空白/格式问题。
