# bugfix-1084: Desktop 12 处短接口/鉴权/轮询调用补齐 per-request 短超时 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖桌面端 12 处（13 个请求构造点）短接口/鉴权/轮询调用的 per-request 短超时补齐、遗漏调用点与长超时保护核查以及 3 组挂起 mock 服务端真实超时回归测试。
- Reviewed HEAD: `2e0885b3f76fe9a4103d161b564d666ec1739abd`
- executed_base: `9088db43e`
- validated_at: `2e0885b3f76fe9a4103d161b564d666ec1739abd`
- effective_base: `9088db43e`
- effective_through: `2e0885b3f76fe9a4103d161b564d666ec1739abd`
- 审查者：Independent Code Reviewer（只读独立子代理）
- 整体结论：Approved

## 审查结果

| 审查维度 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| 代码正确性与并发/超时边界 | `change-code-review` | `pass` | 7 个命名 `pub(crate) const` 常量集中于 `host_server.rs:67-75`；全部 12 处（13 个 `.timeout(...)` 行）均已核实；`reqwest::RequestBuilder::timeout()` 覆盖建连、发送、响应头与完整响应体读取；`AUTH_LOGOUT`（3s）在清理本地会话后执行且 `lan::check` 已有 5s 上限；`CONFIGURE_AGENT`（15s）抽离为 `patch_cloned_agent_config` 并在超时回退 `heartbeat_synced: false`；`SYNC`/`CONVERSATIONS`（各 10s）位于 `stream_read` 闭包内同时约束 401 刷新重试；`WS_TICKET`（8s）超时后走 `retry.record_failure()` 退避；`NODE_UPDATE`/`CANCEL_NODE_UPDATE`（15s）超时返回 `Err` 且不提前污染状态；`NODES`（10s）超时后退避继续轮询 |
| 遗漏调用点与长超时保护核查 | `change-code-review` | `pass` | 逐一核查 `apps/desktop/src/` 所有非测试 `.send()`、`im_client`、`direct_client`、`http_client`、`desktop_http::`（无 `.execute(` 调用）：其余短调用均已有显式短超时（`lan.rs:388,431` 5s、`host_server.rs:2160` 800ms、`host_server.rs:5421` 8s、`notifications.rs:1261,1306` 8s、`updater.rs:1982` 15s、`local_im.rs:1164,1749,2041` 8s/10s/<=1.2s、`usage.rs:305,437` 4s、`lib.rs:205` 10s）；`direct_client`、`http_client` 保持 `5s connect_timeout + 150s` 总超时，`handle_im_proxy`、`transfer`、`CREATE_NODE_AGENT` 与下载客户端均保留长超时 |
| 实现与 `fix.md` 对齐 | `change-code-review` | `aligned` | 12 处目标位置、服务端核对结论与实现逐项一致；审查指出的 `fix.md` 表述微调（区分直接 `CREATE_NODE_AGENT` 默认 150s 与代理路径 `POST /im/v1/nodes/:node_id/agents` 的 410s、标注新增常量范围与基线行号）已在归档提交中同步修正 |
| 长期 Spec 校对（corrected-delta） | `change-code-review` | `no spec delta` | 通读 `docs/specs/im/desktop-client.md`，未定义具体 per-request HTTP 超时数值；本次修复仅收紧挂起短请求的等待上限，不改变对外协议或产品契约 |
| 回归测试覆盖 | `change-code-review` | `pass` | 3 组测试均使用真实回环 `axum` 服务端挂起（`std::future::pending`），验证命中计数、回退/错误返回值及耗时上下界（均远低于 150s）并清理服务：`short_im_requests_time_out_without_inheriting_proxy_default`、`hung_notification_http_calls_time_out_without_waiting_150s`、`hung_updater_im_calls_time_out_without_waiting_150s`；沙盒外全量 `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- --skip real_node_dsh_web_fetch_hot_switches_http_and_socks5_without_leaking_real_password` 151 passed, 0 failed, 2 ignored（22.68s） |

## Findings 与关闭

- **Round 1（`2e0885b3f76fe9a4103d161b564d666ec1739abd`）— Approved（无 High/Medium 发现）**：
  - **Low #1（已关闭）**：`fix.md` 原文将 `im_proxy_request` 的 `POST /im/v1/nodes/:node_id/agents`（410s）与 `handle_local_clone_solo_agent` 直接调用的 `CREATE_NODE_AGENT`（150s client 默认）混写，且未标明基线行号与“本次新增/补齐”范围。已在归档时修正 `fix.md` 表述。
  - **Low #2（非阻塞记录）**：`updater.rs` 单测中 `begin`/`cancel` 未额外断言错误文本含超时字样（已有耗时下界与 `hit_count == 1` 防止空转误过），`mock /im/v1/auth/refresh` 路由当前未被触发；`notifications.rs` 未单独构造 401 刷新重试超时用例（已静态核实 `.timeout(IM_SYNC_TIMEOUT)` 位于 `stream_read` 闭包内同时覆盖首请求与重试）。

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 不涉及 | — | — | — | 误命中：`apps/desktop/src/notifications.rs` 仅给后台 HTTP 同步/拉取接口（`SYNC`/`CONVERSATIONS`/`WS_TICKET`）补充 `.timeout(...)`，未改动系统通知权限、原生弹窗展示或点击跳转逻辑。 |
| 通知 | Windows WebView2 | 不涉及 | — | — | — | 误命中：`apps/desktop/src/notifications.rs` 仅给后台 HTTP 同步/拉取接口（`SYNC`/`CONVERSATIONS`/`WS_TICKET`）补充 `.timeout(...)`，未改动系统通知权限、原生弹窗展示或点击跳转逻辑。 |

## 流程收口

- 重要目标和关键设计覆盖：桌面端 12 处短接口/鉴权/轮询调用均已补齐命名常量 per-request 短超时，长超时路径与客户端默认配置保持不变，3 组挂起服务端测试及全量桌面端 lib 单测通过。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（`aligned`）。
- 关键旅程录屏：不录（无 UI 变更，由挂起回环服务端回归测试覆盖）。
- 测试资源回收结果：隔离 worktree 内未遗留后台服务，测试临时目录均由 `tempfile::tempdir()` 自动回收；开发 worktree 依规则保留至 PR 合入后清理。
- 交付范围与剩余事项：提交归档文档并推送 `unit/bugfix-1084-desktop-short-request-timeouts` 创建 PR 至 `develop`，等待远端 CI 与人工审查合入。
