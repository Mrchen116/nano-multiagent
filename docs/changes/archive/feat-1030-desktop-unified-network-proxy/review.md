# feat-1030-desktop-unified-network-proxy: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md) 及 3 份 delta-spec（[im/desktop-client.md](specs/im/desktop-client.md)、[im/agents-nodes.md](specs/im/agents-nodes.md)、[gateway/service-lifecycle.md](specs/gateway/service-lifecycle.md)）
- 实际 `executed_base` / `validated_at`：`27ea0d304` / `b28cf0810bab4c374e6fce35239ad883c577ecaf`
- 最终 `effective_base` / `effective_through` 与保留依据：`27ea0d304` / `b28cf0810bab4c374e6fce35239ad883c577ecaf`（后续仅归档、补写 `review.md` 与合入 `docs/specs/` 文档，无代码或运行时资产改动，沿用 `b28cf0810` 全部独立复审结论）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、契约同步、Broker 协议（HTTP/HTTPS/CONNECT/SOCKS5 远端 DNS/分块传输/Bypass/本地 256-bit 随机 token 鉴权）、OS 监听、Windows 宿主持久描述文件与异常兜底、Node 托管/无头分流与代次自愈、真实密码隔离与脱敏、`409` 并发冲突、老配置迁移及 delta-spec 校对 | `change-code-review`，独立子代理 `de18dbee-b616-440f-9dbc-113a898c81d8`（Gate 4 Round 1 + Round 2 复审，独立模式） | `pass` (`Approved`) | Round 1 全部 6 项发现（含 `409` 错误码包络、已验证 `lan://` 直连同步、chunked 明文代理死锁、`DesktopGatewayHost.cs` 读盘异常保护、冷启动代次自愈、`system_proxy_origin_mismatch` 与真实 Node+DSH `web_fetch` 集成测试）均在 `b28cf0810` 核实关闭；`cargo test --manifest-path apps/desktop/Cargo.toml network_proxy`（10/10，含真实 DSH `HttpFetchProvider`）、`pnpm check:client-contracts`、Node/Contract/Frontend 全部测试通过；3 份 delta-spec 逐条 `aligned`。仅留 1 条非阻塞注记：`ProxyProtocol::Https` 上游 TLS 代理已静态核对并由 URL 解析测试覆盖，未单建合成 TLS 代理集成测试。 |
| `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` 模型可见说明与 Desktop 全局代理真实行为一致性 | `agent-context-review`，独立子代理 `de18dbee-b616-440f-9dbc-113a898c81d8`（Gate 4 Round 1，独立模式，Round 2 沿用） | `pass` (`Approved`, `retained`) | 核对 `getting-started.md:10` 更新后与当前默认跟随系统代理、免重启热生效及三模式/SOCKS5/`407` 行为一致，不误导 Agent 要求用户手动配置或重启节点；Round 2 未改动该文件，结论有效沿用。 |
| 桌面多入口一致呈现、实时生效路线、模式切换、`407` 提示条与就地补密、SOCKS5 粘贴拆分、切离手动清密提示、`409` 冲突重载、焦点样式、文案去工程术语与 `1280×840` / `840×680` 视口布局 | `frontend-experience-review`，独立子代理 `e6725b30-65e2-44f8-aa95-a4ad1d9e2948`（Gate 4 Round 1 + Round 2 实操复验，独立模式） | `pass` (`Approved`) | Round 1 全部 6 项体验与样式发现（`ModelProxyDialog` 按钮样式覆盖、粘性底栏负边距溢出、Radix 弹窗蓝色焦点框、文案 `web_fetch` 工程词与重复提示、菜单网络图标辨识度、重开弹窗陈旧缓存）均在 `b28cf0810` 隔离 WebKit `1280×840` 与 `840×680` 真机实操核实关闭，见 `/Users/czj/.cache/nano-evidence/feat-1030/screenshots/01`–`08` 与关键旅程录屏。 |
| 隔离 Desktop + Node + DSH 跨进程真实旅程（启动免疫外部死代理环境变量、系统/手动/SOCKS5/Direct 免重启热切换与 Node PID 不变、真实 `web_fetch`、`407` 触发与就地填密恢复、`409` 并发冲突重载、真实密码零泄露与未授权 `407` 拦截、Web 只读边界、原生 macOS 托盘实测） | `product-journey-review`，独立子代理 `e6725b30-65e2-44f8-aa95-a4ad1d9e2948`（Gate 4 Round 1 + Round 2 隔离全链路实测）+ 用户本机 macOS 菜单栏托盘实测 | `pass` | 全部可编排跨进程真实旅程与安全隔离均在 `b28cf0810` 通过；macOS 原生托盘入口已由用户在候选 `crewden-desktop`（`b28cf0810`）真机点击实测并留存原生窗口截图 `/Users/czj/.cache/nano-evidence/feat-1030/macos-native-tray-network-proxy.jpg`；剩余 macOS 通知中心权限弹窗与 Windows WebView2 交互按《桌面原生验收表》如实标注缺口并由跨平台 Rust/C# 测试与 CI 构建兜底。 |

## 关键场景多端保留声明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift` | 本次仅在 `src/IM/frontend/src/features/onboarding/onboarding-page.tsx` 为 Desktop 全局代理保存后增加立即触发本机 CLI 重新探测的桌面专属回调，并因 `agent-health.ts` 凭据脱敏正则扩展至 `socks5?://` 同步重新生成了 `NativeHTTPValidation.js`；未触及任何 iOS Swift 源码、创建引导契约或服务端创建接口，iOS 网络请求继续由系统 `URLSession` 原生跟随系统代理。 |

## 桌面原生验收表

桌面操作范围：通知、托盘

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 托盘 | macOS WKWebView | 实测 | `b28cf0810` | 在 macOS 菜单栏点击候选 Crewden Desktop 托盘图标并点击「网络代理…」（应用处于未登录态） | 原生主窗口前置唤起并弹出完整 Network proxy 对话框，清晰展示当前 Direct (system proxy is off) 状态、三种模式切换与底部操作按钮，无异常焦点外框或布局错位 | `/Users/czj/.cache/nano-evidence/feat-1030/macos-native-tray-network-proxy.jpg` |
| 托盘 | Windows WebView2 | 缺口 | — | — | — | 当前执行机为 macOS，无可用 Windows 交互桌面会话；Windows 托盘入口与 `apps/desktop/src/tray.rs` 共用源码，由 Rust 跨平台编译、C# 宿主测试及 CI Windows 候选构建覆盖 |
| 通知 | macOS WKWebView | 缺口 | — | — | — | 隔离未签名 debug 候选进程未在 macOS 通知中心完成系统通知权限弹窗与点击通知唤起实测；`apps/desktop/src/notifications.rs` 经本地 Broker 与上游 HTTP CONNECT 代理的 WebSocket 建连隧道由 Rust 集成测试 `ws_connect_tunnels_through_broker_and_upstream_http_connect_proxy` 实测覆盖 |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 当前执行机为 macOS，无可用 Windows 交互桌面会话；Windows 通知隧道与代理描述文件注入由 Rust/C# 单测及 CI Windows 候选构建覆盖 |

## Findings 与关闭

- **`F-01`（High / 合约包络）**：`apps/desktop/src/network_proxy/mod.rs` 返回 `409` 冲突响应时使用 `error_code` 字段且前端仅匹配 `revision_conflict`，导致冲突提示与「加载最新配置」按钮未触发。**关闭**：`b28cf0810` 在 Rust 响应中同时输出 `"code": code` 与 `"error_code": code`，前端兼容 `'proxy_conflict' || 'revision_conflict'`；独立复审在隔离现场实测 `409` 展示正确文案且点击「加载最新配置」成功拉回最新修订。
- **`F-02`（High / 路由正确性）**：`ProxyManager::set_extra_direct_hosts` 已定义但未在启动与 `write_host_state_snapshot` 时同步已验证的 `lan://` 团队主机。**关闭**：`b28cf0810` 新增 `sync_verified_lan_direct_hosts` 并在启动与写盘时实时同步，新增 Rust 集成测试 `verified_lan_host_bypasses_upstream_proxy_and_chunked_http_post_succeeds_through_broker` 实测通过并由独立复审关闭。
- **`F-03`（High / 协议正确性）**：`apps/desktop/src/network_proxy/broker.rs` 明文 HTTP 转发对 `Transfer-Encoding: chunked` 请求体处理不完整且可能在上游提前返回 `407` 时阻塞。**关闭**：`b28cf0810` 重构为 `tokio::io::split` + `tokio::select!` 双向流转发与早到 `407` 检测，通过分块上传集成测试并由独立复审关闭。
- **`F-04`（High / 测试真执行）**：`apps/desktop/src/network_proxy/tests.rs` 中真实 Node+DSH `web_fetch` 集成测试在 pnpm 工作区路径下找不到 `@deepseek-ai/deepagents` 时静默提前返回。**关闭**：`b28cf0810` 修正模块解析路径覆盖 `node_modules/.pnpm/node_modules/@deepseek-ai/` 并在缺失时显式 `panic!`，复跑 `cargo test --manifest-path apps/desktop/Cargo.toml network_proxy -- --nocapture` 10/10 真实执行通过并由独立复审关闭。
- **`F-05`（Medium / Windows 容错 & 冷启动自愈 & 系统代理同源校验）**：`DesktopGatewayHost.cs` 读取 `proxy-broker.json` 未加 `try/catch`；`lib.rs` 中 `first_check` 门禁延迟冷启动后代次自愈；`update_config` 缺少 `system_proxy_origin_mismatch` 强制校验且多协议 OS 代理同源判断与 YAML 引号转义存在边界问题。**关闭**：均在 `b28cf0810` 修复并补全单测，独立复审逐行核验关闭。
- **`F-06`（Medium / 桌面前端样式与重开状态刷新）**：弹窗在非模型设置路由缺少自包含输入框样式、`ModelProxyDialog` 内 `.model-services button` 样式覆盖三模式分段控件、底部粘性栏负边距在卡片内偏移、WebKit Radix 弹窗出现 5px 蓝框、文案含工程词 `web_fetch` 且两处重复、通用菜单图标与相邻项重复、从 `407` 横幅重开弹窗时 React Query 缓存未刷新。**关闭**：`4d29ea30a`、`db99ecdba`、`b28cf0810` 完整修复并经独立 UX 复审在 `1280×840` 与 `840×680` 实时画面逐项核验关闭。

当前无存活未关闭 findings。

## 流程收口

- 重要目标和关键设计覆盖：本单全部需求与设计目标（默认跟随 macOS/Windows 系统代理、本地 256-bit 随机 token 动态 Broker、HTTP/HTTPS/CONNECT/SOCKS5 远端 DNS、启动环境免疫与 Solo 隔离、免重启热生效与零任务中断、`407` 认证提示条与按 origin 凭据隔离、切离手动自动清密、全入口统一 UI、老桌面 `config.yaml` 幂等迁移、代次自愈及无头节点零回归）已全部落地并通过验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已将 3 份 delta-spec（`specs/im/desktop-client.md`、`specs/im/agents-nodes.md`、`specs/gateway/service-lifecycle.md`）完整合入 `docs/specs/` 对应长青规范，并同步更新 `docs/specs/im/spec.md`（Desktop Client 条目数 `21 -> 22`）及对齐标记，独立复审逐条核对为 `aligned`。
- 版本变化后保留 / 补验的判断与依据：代码冻结于 `b28cf0810bab4c374e6fce35239ad883c577ecaf`；归档提交仅包含 `review.md`、目录归档移动与 `docs/specs/` 合入，零源码与运行时资产变更，所有自动化与真机复审结论完整保留。
- 关键旅程录屏（适用时）：已基于最终受审提交 `b28cf0810` 交付完整 35 秒 H.264 关键旅程录屏（`/Users/czj/.cache/nano-evidence/feat-1030/journey-desktop-proxy.mp4`）、关键帧拼图（`/Users/czj/.cache/nano-evidence/feat-1030/journey-keyframes-collage.png`）、8 张关键场景截图（`1280×840` 与 `840×680`）及原生 macOS 托盘实测截图（`/Users/czj/.cache/nano-evidence/feat-1030/macos-native-tray-network-proxy.jpg`）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：隔离 E2E 服务、合成代理与候选 `crewden-desktop` 进程已全部停止，临时目录 `/tmp/crewden-e2e-feat-1030` 已清除，核查无残留进程；持久化验收视频与截图保留在仓外 `/Users/czj/.cache/nano-evidence/feat-1030/`。
- 交付范围与剩余事项：本单已归档至 `docs/changes/archive/feat-1030-desktop-unified-network-proxy/` 并提交至 `develop` 目标 PR；开发 worktree 保留待 PR 合入后再按规则清理。第二期可选增强（PAC 脚本、NTLMv2/Kerberos、代理测速）不在本单范围内。
