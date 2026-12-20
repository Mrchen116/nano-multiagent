# feat-1030: Desktop 统一网络代理（默认跟随系统代理与全链路动态生效）— 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

> 基线说明：现状核对覆盖当前本地 checkout 与最新 `origin/develop`（含 `workPrepare`/`workSocket` 契约与 `desktop-client.md` 增量）；实施 `M1`/`M2` 时从最新 `origin/develop` 切出分支并重跑契约生成器。

### 涉及范围

- **Desktop 原生宿主网络、代理与进程托管**（`apps/desktop/`）：
  - `apps/desktop/Cargo.toml`：当前 `reqwest`（`0.12`）设为 `default-features = false, features = ["json", "rustls-tls", "stream"]`，未启用系统代理能力，也未直接声明 `base64`/`rustls`/`tokio-rustls`/`webpki-roots` 或 macOS `system-configuration`；Windows 侧已有 `winreg = "0.52"` 与 `windows = "0.61"`（需增 `Win32_System_Registry` 特性）。
  - `apps/desktop/src/host_server.rs`：`http_client` 直接采用默认 `reqwest::Client::builder()`（会静默继承父进程 `HTTP_PROXY`/`HTTPS_PROXY` 环境变量，但不读 OS 系统代理）；`bridge_upstream_ws` 直接调用 `tokio_tungstenite::connect_async(req)`，完全绕过任何代理。
  - `apps/desktop/src/notifications.rs`：后台桌面通知长连接直接调用 `tokio_tungstenite::connect_async(req)`，同样不走代理。
  - `apps/desktop/src/updater.rs`：`download_http_builder` 新建默认 `reqwest::Client::builder()`，受父进程残留代理环境变量影响；获取更新清单处直接传入 `&state.http_client` 而非 `state.im_client(&storage_key)`。
  - `apps/desktop/src/lib.rs`：单实例 IPC 客户端构造默认 `reqwest::Client` 访问 `127.0.0.1:<port>`，未显式 `.no_proxy()`；`supervise_node`（L519-L540）负责决定是否向运行中托管节点发出 `"restart"`，当前仅在 `bundle.version != "source"` 且版本不匹配时重启，未核对代理 Broker 代次。
  - `apps/desktop/src/local_node.rs`：`run_local_admin_sync` 负责注入 `CREWDEN_DESKTOP_MANAGED=1` 等环境变量并唤起本机节点管理子进程，当前未清理父进程残留代理环境变量，也未注入统一的本机动态代理入口与代次。
  - `apps/desktop/src/local_im.rs`：启动 Solo `im-server`（承担 `IM_OFFICIAL_RELEASE_FALLBACK=1` 官方发布清单拉取与 `IM_USAGE_RECEIVER_URL` 上报）时未清理父进程残留代理环境变量，也未接入 Broker；健康轮询复用 `&state.http_client` 访问 `http://127.0.0.1:<solo_port>`。
  - `apps/desktop/src/tray.rs`：菜单栏/托盘菜单当前无「网络代理…」直达入口，且现有路由跳转事件仅由登录后挂载的 `AppShell` 消费。
- **Windows 托管节点任务宿主**（`packaging/desktop/windows/`）：
  - `packaging/desktop/windows/DesktopGatewayHost.cs`：Windows 托管 Gateway 与 `update-worker.js` 均经 Windows Task Scheduler（`Schedule.Service`）独立拉起，**不会继承** `run_local_admin_sync` 的环境变量；`ApplyDesktopHostEnv` 当前仅注入 `CREWDEN_DESKTOP_MANAGED`、`CREWDEN_DESKTOP_HOME`、`NANO_INSTALL_ROOT`，且 Windows 登录计划任务可能早于 `crewden-desktop.exe` 启动。
- **共享契约与代码生成**（`packages/product-contracts/` & `scripts/`）：
  - `packages/product-contracts/src/desktop-http.ts`：声明 `/desktop/v1/*` 桌面宿主 HTTP 路由与 `context` 响应结构。
  - `packages/product-contracts/src/window-bridge.ts`：声明 Desktop 宿主向 WebView 派发的窗口事件常量（如 `context`、`navigate`），需新增托盘打开网络代理弹窗事件。
  - `packages/product-contracts/src/desktop-local.ts`：`splitDesktopProxyUrl` / `validateDesktopProxyOrigin` / `composeDesktopProxyUrl` / `redactUrlCredentials` 目前仅允许 `http:`/`https:`，显式拒绝 `socks5:`。
  - `packages/product-contracts/src/desktop-local-wire.ts`：`inspect` 输出缺少 `desktop_proxy_generation`；`local-node/config` 将 `proxy` 作为节点配置必填字段。
  - `scripts/generate-desktop-http.ts`：同步生成 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`。
- **本机节点生命周期与管理**（`apps/node/`）：
  - `apps/node/src/lifecycle.ts`：`applyGatewayEnvironment` 读取 `config.gateway.environment` 并调用 `setGlobalProxyFromEnv()`，未区分“Desktop 托管态由宿主统一提供本地动态 Broker”与“无头节点自行持有 `gateway.environment`”；`manageGateway(..., 'ensure-started')` 见到任意存活进程即直接返回，不校验代理 Broker 代次。
  - `apps/node/src/local-admin.ts`：`updateLocalNodeConfig` 的 `envChanged` 比较整份 `gateway.environment`，且 `clearRemovedProcessEnvKeys` 会清理 `process.env` 中的托管代理键；`inspectLocalNode` 需从 `.gateway-state.json` 透出 `desktop_proxy_generation`。
- **共享前端多入口代理 UI**（`src/IM/frontend/src/`）：
  - `src/IM/frontend/src/app/App.tsx`：顶层应用壳（位于 `RequireAuth` 之上），负责承载未登录态也可打开的全局代理弹窗、托盘打开事件订阅与全局 `407` 认证提示条。
  - `src/IM/frontend/src/app/shell/user-menu.tsx`：Desktop 实际用户通用菜单入口（Desktop 下 `/me` 重定向至 `/settings/account`）。
  - `src/IM/frontend/src/desktop/desktop-proxy-fields.tsx`：已承载粘贴拆分、掩码密码与只写保护，仅支持开关 + 手动 `http(s)://`。
  - `src/IM/frontend/src/features/settings/models/model-proxy-dialog.tsx` 与 `model-services-panel.tsx`：前者读写 `local-node/inspect` 与 `local-node/config`，后者保存后进入 `proxyState = 'waiting'`（“Crewden 正在重新连接…”）禁用态且报错处仅在 `network_unreachable` 展示代理入口（未覆盖 `407`）。
  - `src/IM/frontend/src/features/onboarding/onboarding-page.tsx`：首次引导 CLI 代理分支（`cliProxy`）保存后等待节点重连再调 `refreshCli`；改为热生效直接触发重探（并触及 `scripts/ci_change_scope.py` 的 `JOURNEYS["creation"]`）。
  - `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`：高级运行设置区当前将代理表单计入 `envChanged` 触发节点重启确认。
  - `src/IM/frontend/src/desktop/desktop-server-bar.tsx`、`src/IM/frontend/src/realtime/user-stream/connection-notice.tsx`：登录前连服与离线提示条当前无网络代理快捷入口。
- **随包内置文档 Skill**（`packages/personal-assistant/assets/skills/`）：
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`（L10）：简述桌面端代理管理能力，需同步更新“默认跟随系统代理与统一网络代理”表述。

### 既有约束

1. **DSH 接入红线**（`AGENTS.md` / `SPEC.md`）：主执行运行时仅通过已声明的 DSH 公开 exports 接入，禁止 fork/patch DSH。`@deepseek-ai/dsh-http-proxy` 原生读取启动环境中的 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`（支持 `http://user:pass@host:port` 的 Basic 鉴权，不支持 `socks5://` 且启动时静态固化一次），本方案必须在零修改 DSH 的前提下实现动态切换、SOCKS5 兼容与真实密码隔离。
2. **契约代码生成红线**：`apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs` 严禁手改，必须通过 `pnpm exec tsx scripts/generate-desktop-http.ts` 同步生成并通过 `--check`。
3. **跨平台与无头节点兼容**：Mac mini / Linux 无头服务器节点不运行 Desktop 宿主，必须 100% 保留既有 `config.yaml -> gateway.environment` 行为；Windows 托管节点与更新 Worker 通过 Task Scheduler 启动，必须不依赖父进程环境变量继承即可获取当前 Broker；Desktop 老用户升级不能因迁移导致原有代理断网或密码丢失。
4. **凭据与隐私红线**：代理密码绝不回显给前端、绝不进入命令行参数、绝不写入明文日志或报错摘要；`network-proxy.json` 与 `proxy-broker.json` 以私有权限（Unix `0o600` / Windows 受保护用户目录）原子落盘；不同上游代理地址的凭据严格隔离。
5. **关键场景、内置 Skill 与桌面原生验收约束**：
   - 改动 `onboarding-page.tsx` 命中 `scripts/ci_change_scope.py` 的 `JOURNEYS["creation"]`，收尾 `review.md` 须显式记录 `creation/iOS | retained` 复核表项；
   - 改动 `apps/desktop/src/notifications.rs` 与 `apps/desktop/src/tray.rs` 命中 `scripts/check_desktop_acceptance.py` 的 `通知` 与 `托盘` 桌面原生验收项，收尾须按 `docs/development/frontend-experience.md` 逐端记录；
   - 仅同步 `nanoassistant-docs/references/getting-started.md` 一处文案，纳入 `agent-context-review` 核对无漂移；不触及离线评测底座（`runtime-assembly.ts`、`apps/im-server/src/evaluation.ts`、`packages/dsh-integration/src/evaluation/`）。

### 可复用能力

- **共享代理 URL 拆分、编码与脱敏纯函数**（`packages/product-contracts/src/desktop-local.ts`）：直接复用并扩展支持 `socks5:`（保留 `encodeURIComponent` 无损编码、`safeDecodeUserinfoComponent`、`redactUrlCredentials` 与冲突凭据校验）。
- **`DesktopProxyFields` 与 `ModelProxyDialog` 既有容器体系**（`src/IM/frontend/src/desktop/desktop-proxy-fields.tsx`、`model-proxy-dialog.tsx`）：直接复用粘贴拆分、掩码密码、只写清除/撤销状态机以及首次引导右栏 `proxyContainer` 嵌页容器，升级为 3 模式统一组件。
- **`ui_bridge.notify_host_context_updated()`**（`apps/desktop/src/host_server.rs`、`tray.rs`、`lan.rs`）：直接复用既有宿主上下文推送桥接，实时通知前端刷新 `effective` 路线与 `407` 认证提示。
- **`lan.rs` 的 `direct_client()` 与 `lan::check`**：继续复用，保持已验证 `lan://` 局域网 IM 与 loopback 强制直连。
- **Node 24 `NODE_USE_ENV_PROXY=1` + `setGlobalProxyFromEnv()` + `dsh-http-proxy`**：继续复用其对 `http://user:pass@127.0.0.1:<port>` 的原生支持（已在 `feat-1015` 实测验证）。

### 相关历史

- `docs/changes/archive/feat-940-model-network-proxy/`：在首次引导与日常模型页建立 `ModelProxyDialog` 与右栏嵌页形态。
- `docs/changes/archive/feat-1015-authenticated-model-proxy/`：补齐带账密 HTTP/HTTPS 代理的粘贴拆分、特殊字符编码、只写保护与全链路 URL 脱敏；本 unit 在完整保留其交互体验与安全契约的基础上，升级为 Desktop 全局统一代理、新增默认跟随系统代理 + `socks5://` + `407` 闭环，并通过本机 Broker 取消代理保存时的节点重启并隔离真实密码。
- `docs/changes/bugfix-498-im-websocket-proxy-bypass/`、`docs/changes/archive/bugfix-639-production-proxy/`：解决了 Node 侧 `ws` 与 `fetch` 的代理一致性，本 unit 进一步补齐 Desktop Rust 宿主侧 `tokio_tungstenite` WebSocket 的代理隧道盲区。

## 架构总览

```mermaid
flowchart TB
  subgraph OS["操作系统系统代理"]
    MAC["macOS SCDynamicStore<br/>State:/Network/Global/Proxies"]
    WIN["Windows Registry<br/>Internet Settings + RegNotify"]
  end

  subgraph Desktop["Crewden Desktop 宿主 (apps/desktop · Rust)"]
    PM["ProxyManager<br/>network-proxy.json (0600)<br/>mode: system / manual / direct<br/>system_credentials[origin]<br/>407 状态 &amp; 乐观锁 revision"]
    BROKER["LocalProxyBroker<br/>127.0.0.1:&lt;ephemeral_port&gt;<br/>启动期随机一次性 token<br/>proxy-broker.json (供 Win 任务读取)<br/>HTTP / CONNECT / SOCKS5(远端DNS) 转发<br/>动态 Bypass / 出口加 Basic Auth"]
    HOST_HTTP["Host HTTP &amp; Updater<br/>RwLock&lt;reqwest::Client&gt; (.no_proxy + Broker)"]
    HOST_WS["Host WS 代理 &amp; 通知<br/>connect_ws_via_broker (CONNECT + TLS)"]
    API["/desktop/v1/network-proxy<br/>/desktop/v1/context (+ui_bridge推送)"]

    OS -->|实时变更事件| PM
    PM <-->|读写热策略 &amp; 上报 407| BROKER
    API <--> PM
    HOST_HTTP --> BROKER
    HOST_WS --> BROKER
  end

  subgraph Managed["Desktop 托管子进程 (环境变量只含本地 Broker URL + 随机 token + 最小 loopback NO_PROXY)"]
    NODE["apps/node (Gateway)<br/>macOS: 环境变量继承<br/>Win: DesktopGatewayHost.cs 读 proxy-broker.json"]
    SOLO["Solo im-server (local_im.rs)<br/>官方发布清单 &amp; 用量上报"]
    DSH["DSH 子进程<br/>web_fetch / web_search / LLM / MCP / Channels"]
    CLI["派生 CLI 工具<br/>bash / curl / git / Codex / Claude"]
    NODE --> DSH --> CLI
  end

  subgraph UI["共享前端 (src/IM/frontend)"]
    TOP["App.tsx 顶层挂载 (RequireAuth 之上)<br/>全局弹窗 + 407 提示条 + 托盘事件"]
    ENTRIES["登录前/离线条 · 托盘/user-menu<br/>模型引导/设置 · 本机节点卡片"]
    ENTRIES --> TOP
    TOP <-->|GET / PUT / context 推送| API
  end

  NODE -->|HTTP_PROXY=127.0.0.1:port| BROKER
  SOLO -->|HTTP_PROXY=127.0.0.1:port| BROKER
  DSH -->|HTTP_PROXY=127.0.0.1:port| BROKER
  CLI -->|HTTP_PROXY=127.0.0.1:port| BROKER

  BROKER -->|命中 loopback / lan:// / bypass / Direct| DIRECT(("目标直连"))
  BROKER -->|System / Manual 上游| UPSTREAM(("HTTP/HTTPS/SOCKS5 上游代理<br/>出口附加真实 Basic 凭据"))
```

- **Before**：Desktop 宿主不管理代理、直接继承父进程环境变量（可能为失效端口），WS 不走代理；Solo `im-server` 与 Windows 计划任务节点未隔离或未接管代理；Node/DSH 仅在单个工作区的 `config.yaml` 中手工配置 `http(s)://` 环境变量，修改需重启节点，不支持 `socks5://`、不跟随 OS 系统代理，且真实密码直接暴露在子进程环境变量中。
- **After**：Desktop 宿主内建 `ProxyManager` + `LocalProxyBroker`，以 `network-proxy.json` 作为本机全局唯一真相源，默认跟随并实时监听 OS 系统代理；Desktop（HTTP + WS + Updater）、Solo `im-server`、Node（含 macOS 与 Windows Task Scheduler 托管节点及更新 Worker）、DSH（`web_fetch`/`web_search`/模型/MCP/渠道）与派生 CLI 统一通过本地 Broker 出网，免重启热切换，真实代理密码永不进入子进程环境。

## 关键决策

### 1. 在 Desktop Rust 宿主内建「本机动态代理 Broker」，实现全链路热生效、SOCKS5 远端 DNS 与零密码泄漏

**结论**：Desktop 启动时先于 `host_server`、`local_im` 与 `local_node` 监督器启动 `LocalProxyBroker`（监听 `127.0.0.1:0` 随机空闲端口），生成本次启动专属的 256-bit 纯小写十六进制随机本地凭证 `crewden:<ephemeral_hex>`；所有受管流量统一接入该 Broker，由 `ProxyManager` 在内存中热更新上游路由。

- **协议与传输约束**：
  1. **本地鉴权与防泄漏**：Broker 对每条入站请求以常量时间校验 `Proxy-Authorization: Basic` 是否匹配 `crewden:<ephemeral_hex>`，缺失或错误一律返回 `407 Proxy Authentication Required`（拒绝本机无关陌生进程蹭用）；校验通过后立即剥离本地 `Proxy-Authorization` 头，绝不向外部目标或上游代理转发。
  2. **SOCKS5 远端 DNS（`ATYP=0x03`）**：上游为 `socks5://` 时，Broker 内建 RFC 1928 / RFC 1929 SOCKS5 客户端（不引入未维护第三方 crate），对域名目标一律使用 `ATYP=0x03` 交由上游 SOCKS5 代理远端解析（等价 `socks5h://`），IPv4/IPv6 字面量使用 `0x01`/`0x04`，避免国内/企业内网本地 DNS 污染或隔离导致海外网站解析失败。
  3. **`https://` 上游代理 TLS 与 plain HTTP 转发**：`apps/desktop/Cargo.toml` 显式声明直接依赖 `base64`、`rustls`、`tokio-rustls`、`webpki-roots`（对齐现有 `Cargo.lock` rustls 版本族）。上游为 `https://` 代理时，Broker 先通过 `tokio-rustls` + `webpki-roots` 与上游代理完成 TLS 握手，再发送 `CONNECT` 或 absolute-form HTTP 请求；plain HTTP 请求经 `socks5://` 上游时，Broker 先建立到目标 `(host, port)` 的 SOCKS5 隧道，再改写为 origin-form HTTP（剥离 `Proxy-Connection`/`Proxy-Authorization`）直接透传。
  4. **最小回环 `NO_PROXY` 与动态 Bypass 分工**：Desktop 注入给所有受管子进程（Node、DSH、CLI、Solo `im-server`）的 `NO_PROXY` / `no_proxy` 固定为最小回环集 `localhost,127.0.0.1,::1,[::1]`（Node 连已验证 `lan://` 时由 `applyLanRoute` 追加对应 LAN host）；用户手工填写的 `no_proxy` 与 OS 系统代理的 `ExceptionsList`/`ProxyOverride` 全部留在 `LocalProxyBroker` 内逐请求动态匹配（支持后缀/通配、端口、IPv4 CIDR、macOS 简写网段如 `169.254/16` 与 Windows `<local>`），从而保证修改绕过列表也能免重启热生效。
  5. **Desktop 内部 HTTP 客户端回环直连与连接池热刷新**：
     - 单实例 IPC 客户端（`lib.rs`）显式 `.no_proxy()`；
     - `host_server.rs` 的 `http_client` 与 `updater.rs` 的 `download_http_builder` 均显式 `.no_proxy()` 后挂载 `reqwest::Proxy::custom`，对 loopback（`127.0.0.0/8`、`::1`、`localhost`）直接返回 `None`（确保 `local_im.rs` 复用 `&state.http_client` 轮询 `http://127.0.0.1:<solo_port>` 直连不绕 Broker），其余目标返回 Broker URL；`updater.rs` 清单获取同步统一走 `state.im_client(&storage_key)`；
     - `host_server.rs` 将 `http_client` 置于 `RwLock<reqwest::Client>` 包装中，用户经 `PUT /desktop/v1/network-proxy` 显式切换模式/代理后重建一份新 `reqwest::Client` 原子替换（安全丢弃旧连接池中的空闲 keep-alive 隧道，不影响已在途请求的旧克隆引用）。
  6. **全子进程环境隔离**：`local_node.rs`（`run_local_admin_sync`）与 `local_im.rs`（启动 Solo `im-server`）在派生子进程前均显式 `env_remove` 父进程继承的 8 个代理变量，再注入当前 Broker 入口、`CREWDEN_DESKTOP_PROXY_GENERATION`、最小回环 `NO_PROXY` 与 `NODE_USE_ENV_PROXY=1`。
- **拒绝备选**：修改/fork DSH 直接读系统代理（违反 `AGENTS.md` 红线且覆盖不到 CLI 子进程与 Desktop WS）；或启动时把 OS 代理写成静态环境变量（关 Clash 变死代理且暴露明文密码）。

### 2. Windows Task Scheduler 托管节点通过受保护运行时文件获取 Broker，并与 macOS 统一代次自愈闭环

**结论**：
- Desktop 启动 `LocalProxyBroker` 后，在 `<desktop_home>` 原子写入仅当前用户可读的运行时描述文件 `proxy-broker.json`（Unix `0o600` / Windows 沿用受保护用户数据目录私有 ACL），内容仅包含 `{ "port": u16, "token": "<ephemeral_hex>", "generation": "<boot_nonce>", "pid": u32 }`（**绝不含任何真实上游代理凭据**），Desktop 优雅退出（`quit.rs`）时清理该文件。
- **Windows 托管节点与更新 Worker（`packaging/desktop/windows/DesktopGatewayHost.cs`）**：`ApplyDesktopHostEnv`（同时覆盖 `Serve` 托管 Gateway 与 `Worker` 更新器）先清除任务环境中可能残留的外部代理变量，随后读取 `<CREWDEN_DESKTOP_HOME>\proxy-broker.json` 并核验 `pid` 仍为存活的 `crewden-desktop` 进程；校验通过即合成 `http://crewden:<token>@127.0.0.1:<port>` 写入 `CREWDEN_DESKTOP_PROXY_BROKER_URL`、`CREWDEN_DESKTOP_PROXY_GENERATION`、`HTTP_PROXY`/`http_proxy`/`HTTPS_PROXY`/`https_proxy`/`ALL_PROXY`/`all_proxy`、最小回环 `NO_PROXY`/`no_proxy` 及 `NODE_USE_ENV_PROXY=1`。若 Windows `TASK_TRIGGER_LOGON` 早于 `crewden-desktop.exe` 启动导致文件尚不存在或 `pid` 已过期，Gateway 正常启动并记录 `desktop_proxy_generation = null`。
- **统一代次自愈落点（macOS + Windows）**：
  - `apps/node/src/lifecycle.ts` 在写入 `.gateway-state.json` 时同步持久化非敏感字段 `desktop_proxy_generation`（来源于 `CREWDEN_DESKTOP_PROXY_GENERATION`）；
  - `packages/product-contracts/src/desktop-local-wire.ts` 的 `inspect` 输出新增可选 `desktop_proxy_generation: str.optional()`，由 `inspectLocalNode` 透出；
  - Rust `apps/desktop/src/lib.rs:supervise_node`（不受 `bundle.version != "source"` 限制）在托管节点 `online` 且 `inspect.body["desktop_proxy_generation"] != current_boot_nonce` 时自动发出一次 `"restart"`；
  - `apps/node/src/lifecycle.ts:manageGateway(..., 'ensure-started')` 在 `CREWDEN_DESKTOP_MANAGED=1` 且带 `CREWDEN_DESKTOP_PROXY_GENERATION` 时，若发现存活 Gateway 的 `state.desktop_proxy_generation` 与当前代次不匹配，同样执行平滑 `"restart"` 而非直接返回。

- **理由**：彻底打通 Windows Task Scheduler 计划任务不继承父进程环境的鸿沟，同时一次性覆盖 Windows 登录早起与 macOS/Windows Desktop 异常崩溃重启后的 Broker 端口刷新自愈。

### 3. OS 系统代理采用原生事件监听 + 轻量防抖，并做好自回路与 PAC 降级提示

**结论**：
- **macOS**：新增 `system-configuration`（及 `core-foundation`）依赖，读取 `SCDynamicStoreCopyProxies`（HTTP/HTTPS/SOCKS 启用态、主机、端口、`ExceptionsList` 与 `ProxyAutoConfigEnable`），在独立后台线程运行 `CFRunLoop` 监听 `State:/Network/Global/Proxies` 变更回调（200ms 防抖刷新 `ProxyManager`）。
- **Windows**：复用 `winreg = "0.52"` 读取 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`（`ProxyEnable`、`ProxyServer`、`ProxyOverride`、`AutoConfigURL`），解析单一 `host:port` 及分协议格式（`http=...;https=...;socks=...`）与 `<local>` 规则，并在独立后台线程通过 `windows::Win32::System::Registry::RegNotifyChangeKeyValue` 监听键变更（辅以 30s 兜底校准）。
- **自回路防护**：若 OS 系统代理或手动配置指向 `127.0.0.1:<broker_port>`，或入站目标为 Broker 自身端口，一律拦截/回退直连并记警告日志。
- **PAC 提示边界**：若检测到系统启用了 PAC 脚本且未开启固定 HTTP/HTTPS/SOCKS 端口，`system_observed.pac_detected = true`，前端清晰提示一期暂不支持自动解析 PAC 脚本、可切「手动代理」填写地址。

### 4. `ProxyManager` 状态机、`revision` 边界与上游 `407` 语义隔离及推送

**结论**：
- **持久化状态**（`<desktop_home>/network-proxy.json`，私有权限原子落盘）：保存 `mode`（`system` | `manual` | `direct`）、`manual`（`url`/`username`/`password`/`no_proxy`）、`system_credentials`（`Map<canonical_origin, { username, password }>`）、`revision`（单调递增整数）与 `migrated_from_legacy`。
- **`PUT /desktop/v1/network-proxy` 凭据写入与清除规则**：
  1. **切离手动代理清密**：当 `previous.mode == "manual"` 且新 `mode` 变为 `"system"` 或 `"direct"` 时，立即清除 `manual.password`（绝不在切离手动代理后继续保留旧密码，对齐 `spec.md` L113）；
  2. **手动模式只写规则**：延续 `feat-1015` 完整语义——`password` 为空且 `username` 保持非空（或原先为无账号 token 密码）时沿用原密码；原本 `username` 非空而本次清空为空字符串且未填新 `password` 时自动清除 `manual.password`；`clear_password: true` 显式清除 `manual.password`；地址栏含嵌凭据且独立凭据区非空/勾选清除时返回 `invalid_proxy_credentials`；
  3. **系统代理 `system_auth` 规则**：凭据严格按 `canonical_origin`（`scheme://host:port`）索引存取，遵循同款只写/留空沿用/清账号自动清密/`clear_password` 规则；当 OS 代理切换至不同 origin 时绝不复用旧 origin 凭据。
- **`revision` 并发锁边界**：`revision` **仅在用户持久化配置变更（`PUT /desktop/v1/network-proxy`）及首次启动迁移时递增**，**绝不**因后台 OS 系统代理变更事件或 `407` 观测而递增，防止用户在编辑表单期间因系统网络波动被误报 `proxy_conflict`。
- **上游 `407` 语义隔离、清除条件与实时推送**：
  - Broker 收到上游 HTTP `407` 或 SOCKS5 RFC 1929 认证需求/失败时，**不向本地客户端透传原始 `407`**（避免误判本地随机 token 失败），而是返回 `502 Bad Gateway`（脱敏诊断消息），同时在 `ProxyManager` 记录 `auth_required = Some({ source: "system" | "manual", proxy_url, realm, detected_at_ms })`；
  - `auth_required` 在以下任一条件满足时自动清除：① 用户经 `PUT /desktop/v1/network-proxy` 保存了对应 origin 的凭据；② 用户切换了代理 `mode`；③ OS 系统代理变更至其他 origin 或关闭；④ 后续经该 origin 的任意上游请求建连成功；
  - 每当 `effective` 路线或 `auth_required` 发生变化（来自 OS 监听、`407` 触发或 `PUT` 保存），`ProxyManager` 调用既有 `state.ui_bridge.notify_host_context_updated()`（触发 `desktopWindowEvents.context`），驱动前端实时刷新状态与 `407` 提示条。

### 5. Desktop 宿主 WebSocket 统一经 `connect_ws_via_broker` 建立隧道

**结论**：在 `apps/desktop/src/network_proxy.rs` 提供 `connect_ws_via_broker(proxy, req, bypass_direct)`，统一替换 `host_server.rs:bridge_upstream_ws` 与 `notifications.rs` 中的 `tokio_tungstenite::connect_async`：
- `bypass_direct == true`（loopback 或已验证 `lan://`）直接 `tokio_tungstenite::connect_async(req)`；
- 否则连 `127.0.0.1:<broker_port>` 发带本地随机 `Proxy-Authorization` 的 `CONNECT <host>:<port> HTTP/1.1`，收到 `200` 后对 `wss://` 用 `tokio_tungstenite::client_async_tls_with_config(req, stream, None, None)`（复用 `rustls-tls-webpki-roots`）、对 `ws://` 用 `tokio_tungstenite::client_async(req, stream)`。

### 6. 老用户升级自动迁移、遗留 `config.yaml` 零误重启与无头节点严格分离

**结论**：
- **Desktop 启动迁移**：若 `<desktop_home>/network-proxy.json` 不存在，按优先级（当前活跃 `im_origin` → 其他已保存远端工作区 → Solo）扫描已有 `connections/*/config.yaml` 的 `gateway.environment`；若发现已启用手动代理，解析地址/账号/密码/`no_proxy` 并原子初始化为 `mode: "manual"`；否则初始化为 `mode: "system"`。
- **保护老 `config.yaml` 且杜绝误重启与误清 Broker 环境**：
  - 迁移**不改写原 `config.yaml`**（保障回退 `v2.11.0` 不断网）；
  - 在 `apps/node/src/local-admin.ts`（`CREWDEN_DESKTOP_MANAGED === "1"` 且存在 `CREWDEN_DESKTOP_PROXY_BROKER_URL`）中：`local-node/config` 的 `proxy` 字段改为可选（`proxyInput.optional()`）；Desktop 托管态省略 `proxy` 时原样保留 `config.yaml` 中的遗留代理键，且 `envChanged` **仅比较非代理的用户自定义环境变量**，杜绝老用户修改执行引擎/安全审核模型时被遗留代理键误判为需要重启；
  - `clearRemovedProcessEnvKeys` 在 Desktop 托管 Broker 生效时**严禁删除** `DESKTOP_PROXY_MANAGED_KEYS`；`applyGatewayEnvironment` 在检测到 `CREWDEN_DESKTOP_PROXY_BROKER_URL` 时始终忽略 `config.yaml` 中的遗留代理键，显式重设 `HTTP_PROXY`/`http_proxy`/`HTTPS_PROXY`/`https_proxy`/`ALL_PROXY`/`all_proxy` = `CREWDEN_DESKTOP_PROXY_BROKER_URL`、`NODE_USE_ENV_PROXY=1` 与最小回环 `NO_PROXY`/`no_proxy`（叠加 `applyLanRoute`），并调用 `setGlobalProxyFromEnv()`。
- **无头节点**：无 `CREWDEN_DESKTOP_PROXY_BROKER_URL` 时 100% 沿用既有 `config.yaml -> gateway.environment` 逻辑，零回归。

### 7. 前端顶层挂载、全入口统一与去假重连状态机（无原型声明）

**结论**：
- **顶层挂载（解决未登录态与全局 `407`）**：在 `src/IM/frontend/src/app/App.tsx`（`RequireAuth` 之上）挂载全局 `DesktopNetworkProxyDialog` 与非阻塞 `DesktopProxyAuthBanner`，监听 `desktopWindowEvents.context`（实时同步 `network_proxy_effective` 与 `network_proxy_auth_required`）以及在 `packages/product-contracts/src/window-bridge.ts` 新增并经 `generate-desktop-http.ts` 生成的托盘事件 `openNetworkProxy`（`tray.rs` 点击「网络代理…」时直接唤起主窗口并派发该事件，未登录停在 `/login` 或连服失败页同样立即可打开）。
- **多入口收口**：
  1. Desktop 托盘菜单「网络代理…」与 `src/IM/frontend/src/app/shell/user-menu.tsx` 的「网络代理」入口；
  2. 登录前连服条（`DesktopServerBar`）、离线缓存条（`UserStreamConnectionNotice`）与顶层 `407` 认证提示条；
  3. 首次引导与日常模型设置（`ModelProxyDialog`、`model-services-panel.tsx`、`onboarding-page.tsx`）：保留 `proxyContainer` 右栏嵌页与居中弹窗形态；保存改为调 `PUT /desktop/v1/network-proxy` **免重启立即生效**——移除 `model-services-panel.tsx` 保存后 `proxyState = 'waiting'`（“Crewden 正在重新连接…”）假重连禁用态并在模型报错处同时响应 `network_unreachable` 与 `407`；`onboarding-page.tsx` 的 `cliProxy` 保存后直接触发一次 `refreshCli`（不再等待重启轮询），按 `JOURNEYS["creation"]` 要求在 `review.md` 记录 `creation/iOS | retained`；
  4. 「本机节点」卡片（`DesktopLocalComputerCard`）：将代理区改为读取/编辑 `/desktop/v1/network-proxy`（独立热保存，不再计入 `envChanged` 触发节点重启确认）。
- **原型决策**：不单独制作一次性 HTML 原型。理由：本次沿用既有已验收的 `ModelProxyDialog`（右栏嵌页 + 居中弹窗）、`DesktopProxyFields` 凭据表单与 `DesktopLocalComputerCard` 视觉系统，仅增 3 态模式分段切换、1 行实时生效状态与 `407` 提示条；改为在 M2 中通过真实隔离 macOS 桌面窗口实测并留存截图与录屏。

## 接口与数据流

### 1. 桌面网络代理 HTTP 与窗口事件契约

- **`packages/product-contracts/src/window-bridge.ts`**：
  - `desktopWindowEvents` 新增 `openNetworkProxy: 'crewden:open-network-proxy'`（经 `generate-desktop-http.ts` 同步到 Rust `desktop_http` 常量，由 `tray.rs` 派发、`App.tsx` 消费）。
- **`packages/product-contracts/src/desktop-http.ts`** 新增两条受能力 Cookie 保护路由（不要求远端 IM 登录态）：
  - `GET /desktop/v1/network-proxy` → `DesktopNetworkProxySnapshot`
    ```ts
    const proxyMode = z.enum(['system', 'manual', 'direct']);
    const proxyProtocol = z.enum(['http', 'https', 'socks5']);
    const networkProxySnapshot = z.object({
      revision: z.number().int(), // 仅用户 PUT 持久化与启动迁移递增
      mode: proxyMode,
      manual: z.object({
        url: z.string(),          // 脱敏规范 origin，支持 http/https/socks5
        username: z.string().optional(),
        has_password: z.boolean(),
        no_proxy: z.string(),
      }),
      system_observed: z.object({
        enabled: z.boolean(),
        http_url: z.string().nullable(),
        https_url: z.string().nullable(),
        socks_url: z.string().nullable(),
        bypass_list: z.string(),
        pac_detected: z.boolean(),
        active_origin: z.string().nullable(),
        saved_username: z.string().optional(),
        has_saved_password: z.boolean(),
      }),
      effective: z.object({
        route: z.enum(['direct', 'system_proxy', 'manual_proxy']),
        display_url: z.string().nullable(),
        protocol: proxyProtocol.nullable(),
      }),
      auth_required: z.object({
        source: z.enum(['system', 'manual']),
        proxy_url: z.string(),
        realm: z.string().nullable(),
        detected_at_ms: z.number().int(),
      }).nullable(),
    });
    ```
  - `PUT /desktop/v1/network-proxy` → 输入 `DesktopNetworkProxyUpdateInput`，返回最新 `DesktopNetworkProxySnapshot`（错误码沿用 `invalid_proxy_scheme` / `invalid_proxy_url` / `invalid_proxy_credentials` / `proxy_conflict`）：
    ```ts
    type DesktopNetworkProxyUpdateInput = {
      expected_revision?: number;
      mode: 'system' | 'manual' | 'direct';
      manual?: {
        url: string;
        no_proxy: string;
        username?: string;
        password?: string;
        clear_password?: boolean;
      };
      system_auth?: {
        proxy_url: string;        // 必须匹配当前系统代理或 407 origin
        username?: string;
        password?: string;
        clear_password?: boolean;
      };
    };
    ```
  - `GET /desktop/v1/context` 增量字段（随 `ui_bridge.notify_host_context_updated()` 实时推送刷新）：
    - `network_proxy_effective`: `{ mode: 'system' | 'manual' | 'direct', route: 'direct' | 'system_proxy' | 'manual_proxy', display_url: string | null }`
    - `network_proxy_auth_required`: `{ source: 'system' | 'manual', proxy_url: string, realm: string | null } | null`
- **`packages/product-contracts/src/desktop-local-wire.ts`**：
  - `inspect` 新增 `desktop_proxy_generation: str.optional()`；
  - `config` 中 `proxy` 改为 `proxyInput.optional()`（Desktop 托管态不再经 `local-node/config` 保存代理，无头节点仍兼容传入）。

### 2. 核心请求与热切换主流程

```mermaid
sequenceDiagram
  participant User as 用户 / OS (Clash)
  participant UI as App.tsx / 代理弹窗
  participant PM as Desktop ProxyManager
  participant Broker as LocalProxyBroker (127.0.0.1:P)
  participant Agent as Node / DSH (web_fetch)
  participant Up as 上游代理 (Clash / 企业代理)

  User->>PM: OS 开启/关闭 Clash（SCDynamicStore / WinReg 通知）
  PM->>PM: 200ms 防抖，热更新 EffectiveProxyState（revision 不变、零重启）
  PM-->>UI: ui_bridge.notify_host_context_updated()

  Agent->>Broker: CONNECT docs.example.com:443 + 本地随机 Basic token
  Broker->>Broker: 常量时间校验本地 token（失败→407）；剥离本地头；检查动态 bypass
  alt 命中 loopback / lan:// / bypass 或 Direct 模式
    Broker->>Up: (跳过代理，直连目标)
  else 上游为 HTTP / HTTPS(TLS) / SOCKS5(ATYP=0x03远端DNS) 代理
    Broker->>Up: 建连 + 附加真实 Basic 凭据（仅匹配当前 origin）
    alt 上游返回 407 / SOCKS5 认证失败
      Broker->>PM: record_auth_required(source, origin, realm)
      PM-->>UI: ui_bridge.notify_host_context_updated()
      Broker-->>Agent: 502 Bad Gateway（脱敏错误）
      User->>UI: 点击顶部提示条或弹窗填写账密 (PUT /desktop/v1/network-proxy)
      UI->>PM: 绑定 system_credentials[origin] / 更新 manual，revision+1 并清除 auth_required
    else 隧道成功
      Broker-->>Agent: 200 Connection Established（双向透传）
    end
  end
```

### 3. 共享纯函数扩展（`packages/product-contracts/src/desktop-local.ts`）

- `splitDesktopProxyUrl`、`validateDesktopProxyOrigin`、`composeDesktopProxyUrl` 扩展允许 `socks5:`（仍拒绝 `ftp:`/`socks4:`；对 `socks://` 明确报错提示改用 `socks5://` 或 `http://`）。
- `redactUrlCredentials` 正则扩展为 `/((?:https?|socks5?):\/\/[^\s/'"`<>:]*:)[^\s/'"`<>]*@/gi`，覆盖 `http://`、`https://`、`socks://`、`socks5://` 全链路日志与报错脱敏。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| `Web` | `shared` | 共享前端源码识别非 Desktop 环境时保持既有“只读指路、不代改他机代理”边界，不渲染桌面全局代理控制或系统代理状态，由前端组件测试与隔离 Web 验证覆盖 |
| `Desktop (macOS)` | `native-sync` | Rust 宿主 `ProxyManager` + `LocalProxyBroker` + macOS `SCDynamicStore` 监听 + `reqwest`/`tokio_tungstenite`/Updater/Solo `im-server` 接入 + 启动环境隔离 + 托盘入口 + 共享前端统一 UI，由 Rust 单元/集成测试与隔离 macOS 原生桌面窗口实测及录屏覆盖 |
| `Desktop (Windows)` | `native-sync` | Rust 宿主 `ProxyManager` + `LocalProxyBroker` + Windows `winreg` 读取与 `RegNotifyChangeKeyValue` 监听 + `<local>` 绕过规则 + `proxy-broker.json` 与 `DesktopGatewayHost.cs` 托管读取（覆盖 Gateway 与更新 Worker）+ 托盘入口 + 共享前端统一 UI；由 Rust/C# 跨平台编译、单测与 CI Windows 构建验证，原生 Windows 真机交互在无可用交互机时按 `frontend-experience.md` 如实标注缺口 |
| `iOS` | `platform-exempt` | 原生 SwiftUI 移动客户端不运行本机节点或桌面代理宿主，网络由 iOS `URLSession` 原生跟随系统代理，不涉及任何 Swift 源码或协议改动；因 `M2` 调整 `onboarding-page.tsx` 命中 `JOURNEYS["creation"]`，在 `review.md` 补录 `creation/iOS | retained` 复核项 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 识别 `CREWDEN_DESKTOP_PROXY_BROKER_URL` 与 `desktop_proxy_generation`，Desktop 托管态忽略旧 `config.yaml` 代理键、不因遗留键误触发重启并支持代次自愈；无头 CLI/Linux 节点保留既有 `gateway.environment` 行为不变，由 Node 单测与真实 Node+DSH `web_fetch` 集成测试覆盖 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1（代码、安全、内置文档与关键场景核对） | 契约/生成校验器/Rust Broker（HTTP·HTTPS·SOCKS5 远端 DNS·Bypass·随机 token）/OS 监听/`DesktopGatewayHost.cs`/Solo `im-server`/Node 托管与无头分流/代次自愈/老配置迁移是否完整闭合？真实密码是否完全不进子进程环境与日志、切离手动代理是否清密、未授权进程是否被 `407` 拒绝？`nanoassistant-docs` 同步是否准确？`JOURNEYS["creation"]` 的 `creation/iOS | retained` 与 delta-spec 是否一致？ | `change-code-review` + `agent-context-review`（交付验收阶段） | 核查完整 diff、契约生成 `--check`、Rust/Node/Frontend/C# 自动化测试结果、凭据隔离与脱敏专项测试、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` 模型可见说明及 `creation/iOS | retained` 核对 |
| 组 2（跨进程真实旅程与桌面原生 UX） | 真实隔离 Desktop + Node + DSH 能否在零手动配置下经系统代理/手动 HTTP·HTTPS·SOCKS5 代理完成远端 IM（含实时 WS 与通知）、Solo 官方清单、模型测试与真实 `web_fetch`？切换模式/开关系统代理/触发并解决 `407` 时是否免重启、不断网、不中断在途任务？登录前/托盘/通用菜单/模型引导/本机节点等多入口呈现、实时状态、`407` 提示与窄视口（`840×680`）是否清晰一致？ | `product-journey-review` + `frontend-experience-review`（交付验收阶段，共享同一隔离运行现场） | 启动隔离 IM + 合成 HTTP/HTTPS/SOCKS5/`407` 代理 + 候选构建的 macOS `crewden-desktop` 原生窗口 + 真实 Node/DSH 栈，按 `spec.md` 全部 Scenario 实操并核对代理出站日志与界面呈现；按 `frontend-experience.md` 桌面原生验收表逐端记录 **`通知、托盘`**（macOS WKWebView 实测与 Windows WebView2 状态） |

**关键旅程录屏**: 需要录制。在隔离 macOS Desktop 窗口（标准 `1280×840` 与首次引导 `840×680`）录制连续旅程：① 跟随系统代理查看实时生效状态并完成 `web_fetch`；② 中途切换至手动认证代理 / `直接连接` 展示免重启热生效与状态变化；③ 触发上游 `407` 认证提示并就地填写凭据恢复连通；④ 未登录态通过托盘打开网络代理设置。录屏与代表性截图随验收证据保存。

## 契约层增量 (delta-spec)

- `im/desktop-client`: [specs/im/desktop-client.md](specs/im/desktop-client.md) — **ADDED** Desktop 本机全局统一网络代理（默认跟随系统代理、三种模式、全链路含 WS 与 Solo 覆盖、启动环境隔离、免重启热生效、SOCKS5、`407` 闭环、真实密码与防蹭网隔离、老配置平滑迁移）；**MODIFIED** `Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`（本机节点卡片中的代理接入全局统一代理并免重启生效）。
- `im/agents-nodes`: [specs/im/agents-nodes.md](specs/im/agents-nodes.md) — **MODIFIED** `Web 与桌面端接入模型时可处理所选节点的网络代理`（桌面端接入模型与首次引导读写本机全局网络代理，支持三模式与 `socks5://`，免重启热生效直接重试；Web 与非本机节点边界不变）。
- `gateway/service-lifecycle`: [specs/gateway/service-lifecycle.md](specs/gateway/service-lifecycle.md) — **MODIFIED** `macOS Gateway 的登录自启意图和稳定运行环境由本地配置拥有`（保留全部 6 个既有 Scenario 并限定 `持久代理配置作用于真实网络客户端` 为无头节点）与 `Desktop 受管节点按单实例接管已有配置并复用已下载运行环境`（保留全部 3 个既有 Scenario，收窄配置回退场景中代理表述并新增 Desktop 托管本地动态代理与代次自愈 Scenario）。

## 风险与回退

- **风险 1（macOS / Windows 系统代理格式差异与监听漏通知）**：Windows `ProxyServer` 支持分协议字符串与 `<local>` 标记，macOS `ExceptionsList` 支持简写 CIDR（如 `169.254/16`）。**缓解**：提取纯 Rust 解析与 Bypass 匹配模块做详尽跨平台单元测试；Windows 监听线程增加 30s 兜底状态校准。
- **风险 2（异常崩溃或 Windows 登录早起导致旧 Gateway 指向失效/空 Broker）**：Desktop 异常退出重启后 Broker 端口与 token 刷新，或 Windows 登录任务早于 Desktop 启动。**缓解**：通过 `proxy-broker.json` 与 `.gateway-state.json` 的 `desktop_proxy_generation` 对比，由 `supervise_node`（全版本生效）与 `manageGateway('ensure-started')` 自动执行一次平滑重启挂接当前 Broker。
- **风险 3（CLI 工具对本地 Broker URL 兼容差异）**：极少数工具对含特殊字符的代理密码解析不统一。**缓解**：Broker 随机本地 token 仅使用纯小写十六进制字符 `[0-9a-f]`，确保所有 HTTP 客户端、Node `undici`、`curl`、`git`、Python `urllib`/`httpx` 100% 兼容。
- **回退方案**：启动迁移不破坏性删除旧 `config.yaml` 中的历史代理配置，且无头节点路径零改动；若新版本出现严重问题，回退至 `v2.11.0` 安装包后老配置可直接恢复使用。

## 一次性部署迁移

无。所有桌面端老用户的已有手动代理迁移均在 Desktop 启动期幂等自动完成，不涉及中心 IM 服务或生产无头节点的一次性运维迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Node） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily`（或专用隔离 IM 端口） | `curl -fsS "http://127.0.0.1:<IM_PORT>/health"` |
| 候选 Crewden Desktop 隔离实例 | `apps/desktop/target/debug/crewden-desktop --isolated-root <DIR> --stop` | `cargo build --manifest-path apps/desktop/Cargo.toml && apps/desktop/target/debug/crewden-desktop --isolated-root <DIR> --im-origin http://127.0.0.1:<IM_PORT> --dev-repo-root "$(pwd)"` | 读取 `<DIR>/host-state.json` 确认 `ready: true` 与 `host_ready: true`，并验证 `GET /desktop/v1/network-proxy` 返回 `200` |

**Review 驱动方式**：
1. 自动化层：运行 `pnpm exec tsx scripts/generate-desktop-http.ts --check`、`cargo test --manifest-path apps/desktop/Cargo.toml`、`pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/node test`、`pnpm --filter @nano/im-frontend test`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`。
2. 真实隔离旅程层：在隔离目录起合成 HTTP/HTTPS/SOCKS5/`407` 代理服务器与隔离 IM，使用候选构建的 `apps/desktop/target/debug/crewden-desktop` 实测：① 在带死 `HTTPS_PROXY=http://127.0.0.1:1` 环境变量下启动桌面端不受污染（含 Solo `im-server`）；② 系统代理/手动 HTTP·HTTPS·SOCKS5/Direct 切换热生效（核对 Node PID 与运行中任务不变）；③ 真实 `web_fetch`、模型连通、IM HTTP 与实时 WS/后台通知均经代理日志可验证；④ 触发并解决 `407`、验证切离手动代理清密与切换系统代理不串发凭据、验证子进程环境不含真实密码且无 token 连 Broker 返回 `407`；⑤ 老 `config.yaml` 启动迁移不断网；⑥ 按桌面原生验收表实测 macOS WKWebView 下的 **`通知、托盘`**（点击托盘「网络代理…」在未登录/已登录态均打开弹窗；经代理隧道收到后台原生桌面通知并可唤起目标窗口）。

**验收前置**：无外部收费账号或生产依赖；隔离测试全部使用本机回环合成代理（HTTP/HTTPS/SOCKS5/407）与隔离 IM/桌面实例。桌面原生验收范围申报为 **`通知、托盘`**；Windows 真机交互若当前机器无可用 Windows 会话，按 `docs/development/frontend-experience.md` 在 `review.md` 桌面原生验收表中如实记为缺口并依赖 CI Windows 编译/单测验证。

## Milestones

> 拆分依据：M1 承载完整的跨平台原生 Broker 引擎、macOS/Windows OS 监听、Windows Task Scheduler 跨进程传递、WS 隧道、Solo 隔离、Node 托管接入与老配置迁移，体量与网络风险集中，先通过隔离真进程与合成代理/WS/DSH `web_fetch` 端到端闭环验证底座稳定性；M2 在稳固底座上统一改造顶层挂载与全入口桌面前端 UI、`407` 提示闭环、托盘入口与内置文档，并完成完整原生桌面旅程与录屏验收。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 桌面统一代理引擎、OS 监听、Windows 任务传递、全链路接管与 Node 托管整合 | 无 | `G1` | `packages/product-contracts/`（`desktop-http.ts`/`desktop-local.ts`/`desktop-local-wire.ts`/`window-bridge.ts`）、`scripts/generate-desktop-http.ts`、`apps/desktop/Cargo.toml`、`apps/desktop/src/`（新增 `network_proxy` 模块及 `host_server.rs`/`notifications.rs`/`updater.rs`/`lib.rs`/`local_node.rs`/`local_im.rs`/`quit.rs`/`generated_*.rs`）、`packaging/desktop/windows/DesktopGatewayHost.cs`、`apps/node/src/`（`lifecycle.ts`/`local-admin.ts`）及对应单元/集成测试 | **`[reviewer]`** 桌面端启动免疫外部残留死代理环境变量（含 Solo `im-server`）；默认跟随 OS 系统代理并在变更时热生效不重启 Node/DSH；手动支持 HTTP/HTTPS/SOCKS5（远端 DNS）与 Basic 账密；切离手动代理自动清除旧密码；Desktop HTTP、实时聊天/通知 WS、更新、Solo、Node、DSH `web_fetch` 全链路走统一策略且自动绕过 loopback/`lan://`/动态 bypass；上游 `407` 正确上报（返回脱敏 `502` 且推送 context）、按代理 origin 隔离凭据且满足四类清除条件；真实密码不出现在子进程环境与日志中，未授权进程连本机 Broker 被 `407` 拒绝；异常重启/Windows 早起均能按代次自愈对齐；老桌面 `config.yaml` 启动自动迁移不断网且修改非代理设置不误重启，无头节点回归零破坏。<br/>**`[worker]`** 契约生成器 `--check` 全绿；Rust 单元+集成测试覆盖 HTTP/HTTPS(TLS)/CONNECT/SOCKS5(`ATYP=0x03`)/`407` 语义隔离与清除/Bypass（含 CIDR 与 `<local>`）/切离手动代理清密/`revision` 仅持久化递增/随机本地 token 鉴权/WS 经代理隧道/启动迁移幂等性/父环境变量免疫（含 Solo）；`DesktopGatewayHost.cs` 覆盖 `proxy-broker.json` 读取、存活校验与 Gateway/Worker 注入；Node 测试覆盖托管态 Broker 注入、非代理编辑 `envChanged=false`、崩溃代次自愈（`supervise_node` + `ensure-started`）与无头兼容；实测真实 Node+DSH `web_fetch` 经本地 Broker 与合成 HTTP/SOCKS5 代理端到端通过并保留证据。 |
| `M2` | 桌面统一多入口前端 UI、`407` 认证闭环、托盘与内置文档同步及真实旅程验收 | `M1` | `G2` | `src/IM/frontend/src/app/`（`App.tsx`、`shell/user-menu.tsx`）、`src/IM/frontend/src/desktop/`、`src/IM/frontend/src/features/settings/models/`（`model-proxy-dialog.tsx`、`model-services-panel.tsx`）、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx`、`src/IM/frontend/src/realtime/user-stream/`、`src/IM/frontend/src/i18n/`、`apps/desktop/src/tray.rs`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` 及前端测试/真机旅程证据 | **`[reviewer]`** 登录前/连服失败页、菜单栏/托盘（含未登录态点击打开）、通用用户菜单、首次引导与日常模型设置（无假重连态、支持 `network_unreachable` 与 `407` 入口、CLI 保存即刻重探）、本机节点卡片全部统一读写同一份本机全局代理配置并实时展示生效路线；三种模式切换与账密保存免重启立即生效且不弹出在途任务中断确认，切工作区保持一致；`407` 认证提示条实时弹出并可就地补填恢复；Web 端与非本机节点保持只读指路边界；`840×680` 与 `1280×840` 布局清晰、草稿保留、脱敏无泄密；`nanoassistant-docs` 表述与新行为一致；`review.md` 覆盖 `creation/iOS \| retained` 与 `通知、托盘` 桌面原生验收表。<br/>**`[worker]`** 前端单测与构建全绿；`check:client-contracts`、`docs-check`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 通过；在隔离 macOS 原生 Desktop 窗口完成关键旅程实测（含 `通知、托盘`）、截图与录屏，按桌面原生验收表如实记录 macOS 实测与 Windows 状态。 |
