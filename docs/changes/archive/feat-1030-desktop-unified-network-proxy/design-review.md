# Design Review: feat-1030-desktop-unified-network-proxy

## Round 1

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `02ee5bbf-bad2-4f20-ba55-ac19ffd73045`)
- **Target**:
  - `docs/changes/feat-1030-desktop-unified-network-proxy/spec.md`
  - `docs/changes/feat-1030-desktop-unified-network-proxy/design.md`
  - `docs/changes/feat-1030-desktop-unified-network-proxy/specs/im/desktop-client.md`
  - `docs/changes/feat-1030-desktop-unified-network-proxy/specs/im/agents-nodes.md`
  - `docs/changes/feat-1030-desktop-unified-network-proxy/specs/gateway/service-lifecycle.md`
  - `docs/changes/feat-1030-desktop-unified-network-proxy/milestones/M1/.gitkeep`
  - `docs/changes/feat-1030-desktop-unified-network-proxy/milestones/M2/.gitkeep`
- **Baseline Checked**: local checkout `e1eeb4ff8a493b25daa81c84a77f1b594d0c02be` + `origin/develop` (`c073e9e5e18a04c20181b93fac5e6fb02e82e5f2`, 47 commits ahead)
- **review_mode**: `full`
- **mode_reason**: 首次独立设计审查（Round 1），全量核对需求覆盖、真实代码与 `origin/develop` 产品组装入口、跨包/DSH/契约生成/安全/热切换/迁移、前端体验与 Agent Context 设计模式、五端对齐、审查安排、delta-spec 及 milestone 闭合度。
- **started_at**: `2026-12-20T21:36:02+09:00`
- **completed_at**: `2026-12-20T21:44:02+09:00`
- **duration**: `8m 0s`

### Verdict

**Issues Found** — **3 CRITICAL / 4 WARNING**

### Coverage 与证据

1. **核心架构与职责边界（已核实，整体方向正确但存在 Windows 托管组装断链与两处真实代码落点偏差）**
   - **DSH 接入红线与复用合理**：已核对 `node_modules/.../@deepseek-ai/dsh-http-proxy/lib/index.js`（L19-L430）及 `packages/dsh-integration/src/web.ts`（L4, L88-L110）。DSH 原生支持 `http://user:pass@host:port` 的 Basic 鉴权与 `LOOPBACK_NO_PROXY`，不支持 `socks5://` 且在进程启动时固定策略。在 `apps/desktop`（Rust 宿主）内建 `ProxyManager` + `LocalProxyBroker`（监听 `127.0.0.1:0`，以 256-bit 随机十六进制本地 token 鉴权）是零修改 DSH 即可同时实现热切换、SOCKS5 协议转换、动态 CIDR Bypass、真实企业代理密码隔离与防蹭网的最合理边界。
   - **共享契约与代码生成链路核实**：已核对 `origin/develop:packages/product-contracts/src/desktop-http.ts`、`packages/product-contracts/src/desktop-local.ts`、`packages/product-contracts/src/desktop-local-wire.ts`、`packages/product-contracts/src/agent-health.ts` 及 `origin/develop:scripts/generate-desktop-http.ts`。Axum 0.7 已支持同路径不同 HTTP 方法注册（如现有 `/desktop/v1/solo/network` 的 `GET`/`PUT` 与 `/desktop/v1/usage/preference` 的 `GET`/`POST`）；复用 `splitDesktopProxyUrl`/`validateDesktopProxyOrigin`/`composeDesktopProxyUrl`/`redactUrlCredentials` 扩展 `socks5:` 方向正确。
   - **产品组装入口核实发现 3 处关键断链**：
     1. **Windows 托管节点经 Scheduled Task 启动不继承 `local-admin` 环境变量**（见 `R1-C1`）：核对 `apps/node/src/lifecycle.ts:851-856` → `apps/node/src/windows-platform.ts:39-76` → `packaging/desktop/windows/DesktopGatewayHost.cs:132-138, 374-384, 495-542`，Windows Desktop 托管 Gateway 与 `update-worker.js` 均由 Windows Task Scheduler（`Schedule.Service`）在独立环境中拉起，仅经 `run_local_admin_sync` 注入环境变量无法到达 Windows Gateway。
     2. **代次自愈重启与遗留 `config.yaml` 清理与真实 `supervise` / `local-admin` 冲突**（见 `R1-C3`）：`apps/node/src/local-admin-cli.ts:28` 中 `supervise` 是纯只读 `inspectLocalNode(..., { supervisionOnly: true })`，真正决定 `"restart"` 的在 Rust `apps/desktop/src/lib.rs:519-540`（`supervise_node`）；同时 `apps/node/src/local-admin.ts:1227-1271` 的 `envChanged` 与 `clearRemovedProcessEnvKeys` 会因顺带清理遗留代理键而误触发重启并删掉 `process.env` 中的 Broker 代理键。
     3. **Solo `im-server` 子进程漏出环境隔离与 Broker 覆盖**（见 `R1-C3`）：`apps/desktop/src/local_im.rs:1563-1596` 启动 Solo `im-server`（承担 `IM_OFFICIAL_RELEASE_FALLBACK=1` 官方版本拉取与 `IM_USAGE_RECEIVER_URL` 上报）时未清理父进程残留代理环境变量，也未接入 Broker。
2. **需求覆盖与安全契约核对**
   - 对照 `spec.md` 全部 4 组 Requirement / 11 个 Scenario 及 Q1/Q2/Q3 澄清：默认跟随系统代理、三模式统一、多入口一致、全链路覆盖（含 Desktop `host_server.rs` + `notifications.rs` WS 隧道经 `connect_ws_via_broker`、`updater.rs` + `updater/installer_download.rs` via `download_http_builder`、`usage.rs` 复用 `state.http_client`、`lib.rs:195` 单实例 IPC `.no_proxy()`）、SOCKS5、`407` 语义隔离与 origin 绑定凭据、老配置非破坏性迁移、非目标（PAC / NTLM·Kerberos）均有明确设计承接。
   - 但 `ProxyManager` 写入规则遗漏了 `spec.md` L113 明确的“切离手动代理后清除不再使用的旧凭据”及完整只写密码规则，且未界定 `revision` 递增边界、`407` 清除/主动推送机制、SOCKS5 远端 DNS（`ATYP=0x03`）、`https://` 上游代理 TLS 握手依赖及子进程最小 loopback `NO_PROXY` 分工（见 `R1-W1`、`R1-W2`）。
3. **前端体验设计模式与原型边界核对**
   - **原型边界判定合理**：本次复用既有已验收的 `ModelProxyDialog`（含右栏 `proxyContainer` 嵌页与居中弹窗）、`DesktopProxyFields`（粘贴拆分/掩码密码/只写状态机）与 `DesktopLocalComputerCard` 视觉体系，增量仅为 3 态模式分段切换、1 行实时生效状态与 `407` 认证提示条，不单独制作 `prototype.html` 符合 `prototype-and-runbook.md#原型的判断范围`。
   - **实际入口与交互状态机存在 4 处漏配**（见 `R1-W3`）：未登录态从托盘打开代理设置无法依赖认证后才挂载的 `AppShell` 导航；通用设置实际用户菜单入口在 `src/IM/frontend/src/app/shell/user-menu.tsx`（不在 M2 范围中）；`model-services-panel.tsx:506-510, 549` 仍有保存后 `reconnecting`（“Crewden 正在重新连接…”）假重连态且 `operationFeedback` 未覆盖 `407`；`onboarding-page.tsx:205-210, 652` 若改为热生效即刻重探 CLI，触及 `scripts/ci_change_scope.py` 的 `JOURNEYS["creation"]`。
4. **Agent Context 设计模式核对**
   - 全仓检索 `origin/develop` 下 `packages/personal-assistant/assets/skills/nanoassistant-docs/` 及全部随包内置 Skills，确认仅 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:10` 提及桌面端代理管理；本次不新增/修改工具 schema、返回状态字段或行为引导 prompt。审查安排在组 1 纳入 `agent-context-review` 核对随包文档表述准确与无漂移，安排恰当。
5. **审查安排、五端对齐矩阵、录屏计划、一次性部署迁移与 Runbook 核对**
   - 审查安排覆盖 `change-code-review` + `agent-context-review`（组 1）与 `product-journey-review` + `frontend-experience-review`（组 2，真机隔离现场驱动，无降级为纯静态或桩验收）；关键旅程录屏与可见影响相称（macOS `1280×840` 与 `840×680` 三段连续旅程）。
   - 一次性部署迁移：确认为 Desktop 启动期幂等自动迁移，不触及中心 IM 或生产无头节点，无需 `deployment-prompt.md`。
   - Runbook 存在构建路径错误（`target/debug/crewden-desktop` 实为 `apps/desktop/target/debug/crewden-desktop`），且未显式列出 `scripts/check_desktop_acceptance.py` 命中的 `通知、托盘` 桌面原生验收项（见 `R1-W4`）。
6. **Delta-spec 与 Milestone 闭合度核对**
   - `specs/im/desktop-client.md`：锚定正确，`ADDED` 与 `MODIFIED` 均保留既有 4 个 Scenario 且未过度约束内部 Broker 实现。
   - `specs/im/agents-nodes.md`：锚定正确，`MODIFIED` 保留全部 4 个 Scenario 并合理更新热生效、`socks5://` 与 `407` 语义。
   - `specs/gateway/service-lifecycle.md`：**存在严重遗漏**（见 `R1-C2`），两项 `MODIFIED Requirements` 删掉了既有正文与 9 个仍适用 Scenario。
   - `milestones/`：`M1 -> M2` 串行切分合理，但 `M1` 漏列 `packaging/desktop/windows/DesktopGatewayHost.cs` 与 `apps/desktop/src/local_im.rs`，`M2` 漏列 `src/IM/frontend/src/app/`、`packages/product-contracts/src/window-bridge.ts` 及（若改动）`src/IM/frontend/src/features/onboarding/onboarding-page.tsx`。

### 历史问题闭环

无（本轮为 Round 1）。

### Issues

#### `R1-C1` [CRITICAL] Windows 托管节点与更新 Worker 经 Task Scheduler (`DesktopGatewayHost.cs`) 启动，无法继承 `local-admin` 注入的 Broker 环境变量

- **位置**：`design.md` 关键决策 #1（L108, L114, L118）、关键决策 #5（L151）、五端对齐矩阵 `Desktop (Windows)` / `Node`（L278, L280）、Milestones `M1`（L327）。
- **证据**：
  - `apps/node/src/lifecycle.ts:851-856` 在 Windows（`process.platform === "win32"`）不走 `background()` 直接 `spawn(..., { env: process.env })`，而是调用 `windowsHost("start", ...)`。
  - `apps/node/src/windows-platform.ts:39-76` 路由至 `DesktopGatewayHost.exe`，源码 `packaging/desktop/windows/DesktopGatewayHost.cs:132-138` 通过 COM `Schedule.Service` 注册并触发计划任务 `task.Run(origin)`；Task Scheduler 拉起 `DesktopGatewayHost.exe serve ...` 时使用全新任务环境，**不会继承** `run_local_admin_sync` 注入的 `CREWDEN_DESKTOP_PROXY_BROKER_URL`、`CREWDEN_DESKTOP_PROXY_GENERATION`、`HTTP_PROXY`/`HTTPS_PROXY`/`NODE_USE_ENV_PROXY`。
  - `DesktopGatewayHost.cs:374-384`（`ApplyDesktopHostEnv`）仅设置 `CREWDEN_DESKTOP_MANAGED=1`、`CREWDEN_DESKTOP_HOME`、`NANO_INSTALL_ROOT`；`DesktopGatewayHost.cs:385-402`（`Worker`）经 Task Scheduler 启动 `update-worker.js` 同样缺失 Broker 入口。
  - Windows 登录触发（`TASK_TRIGGER_LOGON`）还可能早于 `crewden-desktop.exe` 启动，使旧/冷启动 Gateway 处于无 Broker 状态。
- **未修后果**：Windows 桌面端托管的本机节点、DSH（`web_fetch`/`web_search`/模型/MCP/渠道）、派生 CLI 及节点更新器将完全绕过 `LocalProxyBroker`，无法跟随 Windows 系统代理、无法热切换、无法使用 SOCKS5 或 `407` 认证，直接破坏 `spec.md` 在 Windows 平台的核心交付承诺。
- **修订要求**：在 `design.md` 明确 Windows Desktop 托管 Gateway 与 `update-worker` 获取当前活跃 Broker 入口与代次的跨进程传递机制（例如 Desktop 启动 Broker 后在 `<desktop_home>` 写入受当前用户私有 ACL 保护的运行时描述文件如 `proxy-broker.json`（仅含 `port`/`token`/`generation`/`pid`，绝不含真实上游代理密码，退出时清理），由 `DesktopGatewayHost.cs` / `apps/node` 在 `CREWDEN_DESKTOP_MANAGED=1` 时读取并校验存活/代次，并在 `crewden-desktop` 随后启动时通过代次不一致触发一次平滑重启对齐），同时将 `packaging/desktop/windows/DesktopGatewayHost.cs` 及对应 Windows 契约/单元测试纳入 `M1` 范围与退出标准。

#### `R1-C2` [CRITICAL] `specs/gateway/service-lifecycle.md` 两项 `MODIFIED Requirements` 丢弃了既有正文与 9 个仍适用的 Scenario

- **位置**：`docs/changes/feat-1030-desktop-unified-network-proxy/specs/gateway/service-lifecycle.md`（L1-L18）。
- **证据**：对照 `origin/develop:docs/specs/gateway/service-lifecycle.md`：
  1. `### Requirement: macOS Gateway 的登录自启意图和稳定运行环境由本地配置拥有`（原文件 L37-L106）包含 1 段 Requirement 声明正文与 7 个 Scenario，而 delta-spec 仅保留了 `持久代理配置作用于真实网络客户端`，遗漏了其余 6 个仍适用的 Scenario（`缺省配置默认开启登录自启`、`显式开启登录自启`、`显式关闭登录自启`、`登录自启关闭未完整应用时不虚报成功`、`只编辑配置不改变当前运行方式`、`配置环境在两种后台模式中保持一致`）及 Requirement 正文。
  2. `### Requirement: Desktop 受管节点按单实例接管已有配置并复用已下载运行环境`（原文件 L458-L474）包含 3 个既有 Scenario（`平滑接管同一 IM 连接的已有后台节点配置`、`纯业务与应用界面更新复用既有运行环境缓存`、`本机配置原子更新与启动失败回退`），而 delta-spec 仅写了新增的 1 个 Scenario，删掉了全部 3 个既有 Scenario（且原第 3 个 Scenario 中“代理”二字需明确区分非 Desktop 无头节点或剩余受管节点配置，避免与 Desktop 代理免重启语义冲突）。
- **未修后果**：按 `MODIFIED Requirements` 整块替换规则归并至 `docs/specs/gateway/service-lifecycle.md` 后，将静默删除 9 个核心长青契约 Scenario，导致规范回归与验收契约丢失。
- **修订要求**：在 `specs/gateway/service-lifecycle.md` 的两项 `MODIFIED Requirements` 下完整保留所有仍适用的 Requirement 正文与 Scenario，并同步调整 `本机配置原子更新与启动失败回退` 中关于代理重启的表述使其与 Desktop 全局代理免重启一致。

#### `R1-C3` [CRITICAL] 代次自愈落点、遗留 `config.yaml` 代理键清理与 Solo `im-server` 子进程隔离同真实代码装配冲突

- **位置**：`design.md` 关键决策 #1（L118）、关键决策 #5（L151-L155）、现状分析（L11-L26）、Milestones `M1`（L327）。
- **证据**：
  1. **代次自愈重启落点错误**：`design.md` L118 写“`local-admin supervise` 发现运行中托管 Gateway 的代次与当前 `CREWDEN_DESKTOP_PROXY_GENERATION` 不一致时自动执行一次平滑重启”。但实际代码中 `apps/node/src/local-admin-cli.ts:28` 的 `supervise` 是纯只读 `inspectLocalNode({ ...opts, supervisionOnly: true })`，其返回契约（`packages/product-contracts/src/desktop-local-wire.ts:53-61, 122`）不含 `desktop_proxy_generation`；真正决定 `"restart"` 的在 Rust `apps/desktop/src/lib.rs:519-540`（`supervise_node`），且当前 `bundle.version != "source"` 条件会跳过源码/开发态重启。此外 `apps/node/src/local-admin.ts:1036`（`connectLocalNode`）调用 `manageGateway(..., 'ensure-started')`，而 `apps/node/src/lifecycle.ts:735-736` 在 `ensure-started` 见到任意存活进程即直接返回，不校验代次。
  2. **遗留 `config.yaml` 代理键清理导致误重启并清空 Broker 环境**：`design.md` L153-L154 写“待后续用户在 `local-node/config` 保存其他配置时再顺带清理遗留托管代理键”。但实际代码 `apps/node/src/local-admin.ts:1175-1242` 中，若 `mergeDesktopEnvironment` 在 `proxy` 省略时删除 `config.yaml` 中遗留的 `DESKTOP_PROXY_MANAGED_KEYS`，会导致 `envChanged = !sameEnvironment(previousConfiguredEnv, mergedEnvironment)` 为 `true`，**使升级老用户仅修改执行引擎或安全审核模型时被误判为需要重启节点并弹出在途任务确认**（违反 `specs/im/desktop-client.md`）；且 `local-admin.ts:1269` 的 `clearRemovedProcessEnvKeys` 会把当前进程 `process.env` 里的所有 `DESKTOP_PROXY_MANAGED_KEYS`（含 Broker `HTTP_PROXY`/`NODE_USE_ENV_PROXY`）清空，若 `applyGatewayEnvironment` 未从 `CREWDEN_DESKTOP_PROXY_BROKER_URL` 重新显式写入并调用 `setGlobalProxyFromEnv()`，重启后的 Gateway 将失去代理配置。
  3. **Solo `im-server` 子进程漏出环境隔离与 Broker 覆盖**：`apps/desktop/src/local_im.rs:1563-1596` 派生本机 Solo `im-server`（运行 `IM_OFFICIAL_RELEASE_FALLBACK=1` 官方发布清单拉取与 `IM_USAGE_RECEIVER_URL` 统计上报）时未清理父进程残留的 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`，也未注入 Broker 代理环境；桌面端从含失效代理环境变量的终端拉起或在 Clash 系统代理下使用 Solo 时，Solo 官方更新清单与出网请求会受残留环境污染或无法跟随代理。
- **未修后果**：Desktop 崩溃重启后旧节点无法自愈重挂 Broker；已迁移老用户修改非代理设置会被意外触发重启甚至重启后失联 Broker；Solo 模式在残留死代理或需系统代理环境下更新检查失效。
- **修订要求**：
  - 明确代次字段在 `desktop-local-wire.ts`（`inspect` 输出可选 `desktop_proxy_generation`）的契约落点，并明确由 `apps/desktop/src/lib.rs:supervise_node`（不受 `bundle.version != "source"` 限制）及 `manageGateway('ensure-started')` 共同执行代次不一致平滑重启；
  - 明确 Desktop 托管态下 `updateLocalNodeConfig` 的 `envChanged` 仅比较用户非代理环境变量（不因遗留代理键差异触发重启，且不破坏老版本回退所需保留或明确清理时机），并明确 `applyGatewayEnvironment` 在托管态始终从 Broker 入口重新合成并应用 `NODE_USE_ENV_PROXY=1` + 大小写代理变量 + 最小 `NO_PROXY`（不受 `clearRemovedProcessEnvKeys` 误清）；
  - 将 `apps/desktop/src/local_im.rs` 纳入 `M1` 范围，启动 Solo `im-server` 前同样清理父进程代理变量并按托管策略接入 Broker。

#### `R1-W1` [WARNING] `ProxyManager` 写入、凭据清除、`revision` 语义与 `407` 状态推送边界未完整收口

- **位置**：`design.md` 关键决策 #3（L129-L138）、接口与数据流 #1（L169-L233）。
- **证据**：
  - `spec.md` L113 与 `specs/im/agents-nodes.md` L13 明确要求“显式清除密码、清空原非空账号且未填新密码、或**切离手动代理后清除不再使用的旧凭据**”。`design.md` 的 `PUT /desktop/v1/network-proxy` 未定义 `ProxyManager` 在 `mode` 从 `manual` 切往 `system` 或 `direct` 时清除 `manual` 已存密码（以及 `manual`/`system_auth` 的只写留空沿用、清账号自动清密、冲突凭据拦截规则）。
  - `DesktopNetworkProxySnapshot` 引入了乐观锁 `revision` 与 `expected_revision`，但未声明 `revision` **仅在用户持久化配置变更（`PUT /desktop/v1/network-proxy` 与启动迁移）时递增**，不因后台 OS 系统代理变化或 `407` 观测而递增；否则用户在弹窗输入期间若 OS 代理波动或后台请求触发 `407`，保存将误报 `proxy_conflict`。
  - `GET /desktop/v1/context` 的增量字段如何实时推给前端未写明：现有代码（`apps/desktop/src/lan.rs:152`、`host_server.rs:479`、`tray.rs:666`）已提供 `state.ui_bridge.notify_host_context_updated()`（触发 `desktopWindowEvents.context`），`design.md` 未说明 `ProxyManager` 在 `effective` 或 `auth_required` 变化时调用该桥接推送，也未定义 `auth_required` 的完整清除条件（保存对应 origin 凭据、切换模式、OS 代理变更/关闭、上游后续建连成功）及 `manual` 模式下发生 `407` 时的来源区分与展示行为。
- **未修后果**：实施阶段容易漏掉切离手动代理清密（违背安全验收标准）、引入随机并发冲突误报或前端无法实时弹出 `407` 认证提示。
- **修订要求**：在 `design.md` 接口与数据流节补齐 `PUT /desktop/v1/network-proxy` 的凭据留空/清除/切离清密规则、`revision` 递增边界、`auth_required` 来源与清除条件，以及 `ProxyManager -> ui_bridge.notify_host_context_updated()` 推送链路。

#### `R1-W2` [WARNING] `LocalProxyBroker` 协议传输细节（SOCKS5 远端 DNS、`https://` 上游 TLS、子进程最小 `NO_PROXY` 与 `http_client` 回环直连）未收口

- **位置**：`design.md` 关键决策 #1（L108-L114）、#2（L123-L127）、接口与数据流 #2（L235-L265）、`apps/desktop/Cargo.toml`（L12）。
- **证据**：
  - **SOCKS5 远端 DNS**：在开启 Clash 或企业内网隔离 DNS 的场景下，被墙/外网域名在本地 DNS 常被污染或不可解析；`design.md` 未明确 Broker 连接 SOCKS5 上游时必须使用 RFC 1928 `ATYP=0x03`（域名远端解析，等价 `socks5h`），而非先本地 DNS 解析再用 `ATYP=0x01`。
  - **`https://` 上游代理 TLS 与 Cargo 依赖**：`spec.md` 要求支持 `https://` 代理，`apps/desktop/Cargo.toml` 当前仅间接依赖 rustls（无直接 `tokio-rustls`/`rustls`/`webpki-roots`/`base64` 声明），`design.md` 未明确 Broker 连接 `https://` 上游代理时的 TLS 握手与信任根来源（复用 `webpki-roots`），也未明确 plain HTTP 请求经 `https://` 或 `socks5://` 上游代理时的转发方式。
  - **子进程 `NO_PROXY` 与动态 bypass 分工**：`design.md` 未明确注入给 Node/DSH/CLI/Solo IM 的 `NO_PROXY` 必须固定为最小回环集（`localhost,127.0.0.1,::1,[::1]`，叠加 `applyLanRoute` 的已验证 `lan://` host），而将用户手工 `no_proxy` 与 OS `ExceptionsList`/`ProxyOverride` 完全留给 Broker 动态匹配；否则将用户/OS bypass 写入子进程 `NO_PROXY` 会导致运行时修改绕过列表无法热生效。
  - **Desktop `http_client` 回环直连**：核对 `apps/desktop/src/local_im.rs:1001, 1452, 1662`，Solo 启动与健康轮询直接复用 `&state.http_client` 访问 `http://127.0.0.1:<solo_port>`；`design.md` 应明确 `http_client` 的 `reqwest::Proxy::custom` 对 loopback 直接返回 `None`，避免本机回环流量绕道 Broker。
- **未修后果**：SOCKS5 下访问海外站点因本地 DNS 污染失败；`https://` 代理或 plain HTTP over SOCKS5 漏实现；动态修改 `no_proxy` 不生效。
- **修订要求**：在 `design.md` 决策 #1 / 接口与数据流中明确上述 4 项传输与绕过约束及 `Cargo.toml` 所需新增依赖。

#### `R1-W3` [WARNING] 前端多入口、未登录态托盘打开与免重启状态机未对齐实际挂载点与 CI 关键场景

- **位置**：`design.md` 关键决策 #6（L157-L165）、Milestones `M2`（L328）。
- **证据**：
  - **未登录态托盘打开与通用设置真实落点**：`apps/desktop/src/tray.rs:828` 当前依赖 `crewden:navigate`，仅由已登录的 `AppShell`（`src/IM/frontend/src/app/shell/app-shell.tsx:57`）消费；若用户未登录（停在 `/login` 或连服失败页）从托盘点击「网络代理…」，路由跳转会被 `RequireAuth` 拦截。同时 Desktop 下 `/me` 重定向至 `/settings/account`，实际用户菜单入口在 `src/IM/frontend/src/app/shell/user-menu.tsx`。全局 `DesktopNetworkProxyDialog`、托盘打开事件（需在 `packages/product-contracts/src/window-bridge.ts` 声明并经 `generate-desktop-http.ts` 生成常量）与全局 `407` 提示条必须挂载在 `src/IM/frontend/src/app/App.tsx`（`RequireAuth` 之上），而非仅放在 `AppShell` 内；上述 `src/IM/frontend/src/app/` 与 `window-bridge.ts` 均未列入 `M2` 范围。
  - **`model-services-panel.tsx` 残留假重连态与缺少 `407` 入口**：核对 `src/IM/frontend/src/features/settings/models/model-services-panel.tsx:154, 429, 506-510, 549`，当前 `ModelProxyDialog` 的 `onSaved` 会置 `proxyState = 'waiting'`（禁用表单并显示“代理设置已保存，Crewden 正在重新连接…”），且报错处仅在 `error.code === 'network_unreachable'` 显示代理按钮，未覆盖系统代理 `407`（对应 `specs/im/agents-nodes.md` L7）。
  - **`onboarding-page.tsx` CLI 代理保存后重探与 `JOURNEYS["creation"]`**：核对 `src/IM/frontend/src/features/onboarding/onboarding-page.tsx:205-210, 651-656`，当前 `cliProxy` 在保存后进入 `'waiting'` 等待一次新状态轮询再调 `refreshCli`；改为热生效直接触发 `refreshCli` 时将触及 `onboarding-page.tsx`，而该文件在 `scripts/ci_change_scope.py:245` 属于 `JOURNEYS["creation"]`，要求在 `review.md` 记录 `creation/iOS | retained`（`design.md` 与 `M2` 未提及该联动与范围）。
- **未修后果**：未登录连不上服务器时点击托盘「网络代理…」无反应；模型设置页保存代理后仍出现误导性的“正在重新连接…”禁用态；CI 关键场景复核在收尾阶段被意外拦下。
- **修订要求**：在 `design.md` 决策 #6 与 `M2` 范围中明确 `App.tsx` 顶层挂载、`window-bridge.ts` 托盘事件、`user-menu.tsx` 入口、`model-services-panel.tsx` 去重连态与 `407` 入口、以及 `onboarding-page.tsx`（若修改则同步声明 `creation/iOS | retained` 复核义务）。

#### `R1-W4` [WARNING] Runbook 候选桌面可执行路径错误，且未显式申报 `check_desktop_acceptance.py` 命中的桌面原生验收项

- **位置**：`design.md` Runbook for Reviewer（L313）、Milestones `M2`（L328）。
- **证据**：
  - 仓库根目录无 Cargo workspace `Cargo.toml`，`apps/desktop/Cargo.toml` 为独立 crate，执行 `cargo build --manifest-path apps/desktop/Cargo.toml` 的输出路径为 `apps/desktop/target/debug/crewden-desktop`，而非 `design.md` L313 所写的 `target/debug/crewden-desktop`。
  - 核对 `scripts/check_desktop_acceptance.py:43-51`，修改 `apps/desktop/src/notifications.rs` 与 `apps/desktop/src/tray.rs` 将自动命中桌面原生验收项 **`通知`** 与 **`托盘`**。`design.md` 虽提及运行 `check_desktop_acceptance.py`，但未在 Runbook / M2 明确申报需在 `review.md` 桌面原生验收表逐端记录 `通知` 与 `托盘` 的 macOS WKWebView 实测与 Windows WebView2 缺口。
- **未修后果**：验收者按 Runbook 启动候选桌面进程将直接报文件不存在，且收尾阶段可能因桌面原生验收表漏报 `通知` 或 `托盘` 导致 `check_desktop_acceptance.py` 失败。
- **修订要求**：将 Runbook 路径修正为 `apps/desktop/target/debug/crewden-desktop`，并在 Runbook 与 `M2` 退出标准中明确桌面原生验收范围为 `通知、托盘`（逐端记录 macOS 实测与 Windows 状态）。

### Recommendations

- **`R1-R1`（可选，提升切换至 `direct` / 换代理的即时性）**：在 `apps/desktop/src/host_server.rs` 中，当用户经 `PUT /desktop/v1/network-proxy` 显式切换模式或代理配置时，可将 `http_client` 置于原子可替换包装（如 `RwLock<reqwest::Client>` 或 `ArcSwap`）并重建新客户端实例，安全丢弃旧连接池中的空闲 keep-alive CONNECT 隧道，同时不影响已持有旧 `reqwest::Client` 克隆的在途请求。
- **`R1-R2`（可选，统一 LAN 直连习惯）**：`apps/desktop/src/updater.rs:1564-1567` 获取更新清单时目前传入 `&state.http_client`，可顺手统一为 `state.im_client(&storage_key)`，与同文件其余 `IM_ME`/`NODES` 调用保持一致。
- **`R1-R3`（实施基线提示）**：`design.md` 现状分析所引行号基于落后 `origin/develop` 47 个提交的本地分支，而 `origin/develop` 已新增 `workPrepare`/`workSocket`（修改了 `desktop-http.ts`、`desktop-local-wire.ts`、`generate-desktop-http.ts`、`host_server.rs` 与 `docs/specs/im/desktop-client.md`）；实施 `M1` 时请务必基于最新 `origin/develop` 建分支并重新生成契约校验器。

### Author Resolutions

- **`R1-C1` (`accepted`)**：核对 `packaging/desktop/windows/DesktopGatewayHost.cs:374-402` 属实，Windows 计划任务不继承 `local-admin` 环境变量。已在 `design.md` 关键决策 #2、架构总览、五端对齐矩阵与 `M1` 范围/退出标准中补齐 `<desktop_home>/proxy-broker.json` 受保护运行时文件传递、`DesktopGatewayHost.cs` 的 `ApplyDesktopHostEnv`（覆盖 Gateway 与 `Worker`）读取与存活校验，以及 Windows 登录早起后的代次自愈重启。
- **`R1-C2` (`accepted`)**：核对 `origin/develop:docs/specs/gateway/service-lifecycle.md` 属实。已在 `specs/gateway/service-lifecycle.md` 完整补回两项 `MODIFIED Requirements` 下的全部既有正文与 9 个既有 Scenario，并收窄 `本机配置原子更新与启动失败回退` 的代理重启表述以与 Desktop 热生效语义一致。
- **`R1-C3` (`accepted`)**：核对 `apps/desktop/src/lib.rs:519-540`、`apps/node/src/local-admin.ts:1175-1271` 与 `apps/desktop/src/local_im.rs:1563-1596` 属实。已在 `design.md` 关键决策 #1/#2/#6、接口与数据流与 `M1` 范围/退出标准中明确：① `desktop-local-wire.ts` 新增 `desktop_proxy_generation`，由 Rust `supervise_node`（不受 `bundle.version != "source"` 限制）与 `manageGateway('ensure-started')` 共同执行代次不一致平滑重启；② Desktop 托管态不清理旧 `config.yaml` 代理键且 `envChanged` 仅比对非代理用户环境变量，`clearRemovedProcessEnvKeys` 不删 Broker 代理键并由 `applyGatewayEnvironment` 显式重设 Broker 环境；③ `local_im.rs` 启动 Solo `im-server` 时同样清理父代理环境变量并接入 Broker。
- **`R1-W1` (`accepted`)**：已在 `design.md` 关键决策 #4 与接口与数据流 #1 补齐切离手动代理清密规则、`manual`/`system_auth` 完整只写规则、`revision` 仅在用户持久化与迁移递增边界、`auth_required` 来源与 4 类清除条件，以及 `ProxyManager -> ui_bridge.notify_host_context_updated()` 实时推送链路。
- **`R1-W2` (`accepted`)**：已在 `design.md` 关键决策 #1 明确 SOCKS5 远端 DNS（`ATYP=0x03` / `socks5h`）、`Cargo.toml` 新增依赖与 `https://` 上游 TLS / plain HTTP over SOCKS5 转发、子进程固定最小 loopback `NO_PROXY`（动态 bypass 留给 Broker）、以及 Desktop `http_client` 对 loopback 直接返 `None`（保障 `local_im.rs` 健康轮询直连）。
- **`R1-W3` (`accepted`)**：已在 `design.md` 关键决策 #7、接口与数据流 #1、五端对齐矩阵、审查安排与 `M2` 范围/退出标准中补齐 `App.tsx` 顶层挂载、`window-bridge.ts` 新增 `openNetworkProxy` 托盘事件、`user-menu.tsx` 通用入口、`model-services-panel.tsx` 移除 `waiting` 假重连态与补充 `407` 报错入口、以及 `onboarding-page.tsx` 热重探 CLI 联动与 `JOURNEYS["creation"]` 的 `creation/iOS | retained` 复核义务。
- **`R1-W4` (`accepted`)**：已在 `design.md` Runbook for Reviewer、审查安排与 `M2` 退出标准修正候选桌面二进制路径为 `apps/desktop/target/debug/crewden-desktop`，并显式申报 `check_desktop_acceptance.py` 命中的 `通知、托盘` 桌面原生验收范围。
- **`R1-R1` / `R1-R2` / `R1-R3` (`accepted`)**：已一并采纳——在 `design.md` 中将 `http_client` 纳入 `RwLock<reqwest::Client>` 切换重建、`updater.rs` 清单获取统一走 `state.im_client(&storage_key)`，并在现状分析首部显式注明实施分支基于最新 `origin/develop` 切出并重新生成契约校验器。

## Round 2

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `02ee5bbf-bad2-4f20-ba55-ac19ffd73045`)
- **Target**:
  - `docs/changes/feat-1030-desktop-unified-network-proxy/design.md`（修订版）
  - `docs/changes/feat-1030-desktop-unified-network-proxy/specs/gateway/service-lifecycle.md`（修订版）
  - 未改动项沿用 Round 1 冻结快照：`spec.md`、`specs/im/desktop-client.md`、`specs/im/agents-nodes.md`、`milestones/M1/.gitkeep`、`milestones/M2/.gitkeep`
- **Baseline Checked**: local checkout `e1eeb4ff8a493b25daa81c84a77f1b594d0c02be` + `origin/develop` (`c073e9e5e18a04c20181b93fac5e6fb02e82e5f2`)
- **review_mode**: `delta`
- **mode_reason**: 本轮针对 Round 1 的全部 7 项问题与 3 项建议对 `design.md`（新增 Windows `proxy-broker.json` 与 `DesktopGatewayHost.cs` 集成、`window-bridge.ts` 托盘事件、`auth_required.source`、`desktop_proxy_generation`、细化 Broker/ProxyManager 语义及 `M1`/`M2` 范围与 Runbook）和 `specs/gateway/service-lifecycle.md` 做了有界修订；需求与核心架构方向未变，故对所有修订面与波及范围逐项复核，未受影响项引用 Round 1 证据。
- **started_at**: `2026-12-20T21:48:12+09:00`
- **completed_at**: `2026-12-20T21:49:05+09:00`
- **duration**: `53s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**

### Coverage 与证据

1. **变化与波及范围复核（本轮新增验证）**
   - **Windows 托管跨进程 Broker 传递（`proxy-broker.json` + `DesktopGatewayHost.cs` + `quit.rs`）**：核对 `design.md` 关键决策 #2（L137-L148）与实际代码 `packaging/desktop/windows/DesktopGatewayHost.cs:374-402, 495-542` 及 `apps/desktop/src/quit.rs`。`ApplyDesktopHostEnv` 同步覆盖 `Serve` 托管 Gateway 与 `Worker` 更新器，先清任务环境残留代理变量再读取 `<CREWDEN_DESKTOP_HOME>\proxy-broker.json` 并校验 `pid` 存活；`proxy-broker.json` 仅存非敏感运行时端口/随机 token/代次/PID（绝不含真实上游代理密码），优雅退出时在 `quit.rs` 清理；Windows 登录早起场景以 `desktop_proxy_generation = null` 启动并在 Desktop 启动后由代次自愈平滑重启对齐。设计闭合无安全回归。
   - **代次自愈、遗留 `config.yaml` 兼容与 Solo `im-server` 隔离**：核对 `design.md` 关键决策 #1（L134）、#2（L142-L146）、#6（L182-L185）与 `M1`（L363）。`desktop-local-wire.ts` `inspect` 新增可选 `desktop_proxy_generation`，由 Rust `apps/desktop/src/lib.rs:supervise_node`（全版本生效）与 `apps/node/src/lifecycle.ts:manageGateway('ensure-started')` 共同执行代次不一致平滑重启；Desktop 托管态省略 `proxy` 时原样保留旧 `config.yaml` 代理键且 `envChanged` 仅比对非代理用户环境变量，`clearRemovedProcessEnvKeys` 不删托管 Broker 代理键并由 `applyGatewayEnvironment` 显式重设；`apps/desktop/src/local_im.rs` 纳入环境隔离与 Broker 覆盖。
   - **`ProxyManager` 写入/清密/并发锁/`407` 推送与 `LocalProxyBroker` 传输协议**：核对 `design.md` 关键决策 #1（L125-L134）、#4（L158-L170）与接口与数据流（L203-L301）。切离手动代理清密、只写留空/清账号规则、`revision` 仅在用户持久化与迁移递增、`auth_required` 增加 `source: 'system' | 'manual'` 与四类清除条件、复用 `ui_bridge.notify_host_context_updated()` 实时推送，以及 SOCKS5 `ATYP=0x03` 远端 DNS、`Cargo.toml` 新增依赖与 `https://` 上游 TLS / plain HTTP over SOCKS5、子进程最小 loopback `NO_PROXY`、`http_client` 回环直连与 `RwLock<reqwest::Client>` 切换重建均已明确收口。
   - **前端顶层挂载、托盘事件代码生成与 CI 约束对齐**：核对 `scripts/render-window-bridge.ts:5-8`，在 `packages/product-contracts/src/window-bridge.ts` 的 `desktopWindowEvents` 新增 `openNetworkProxy: 'crewden:open-network-proxy'` 会自动生成 Rust 常量供 `tray.rs` 派发、`App.tsx`（`RequireAuth` 之上）顶层消费，解决未登录态托盘打开问题；`user-menu.tsx`、`model-services-panel.tsx`（去 `waiting` 假重连态与补 `407` 入口）、`onboarding-page.tsx`（热重探 CLI 与 `JOURNEYS["creation"]` 的 `creation/iOS | retained` 复核义务）及 Runbook 路径（`apps/desktop/target/debug/crewden-desktop`）与 `check_desktop_acceptance.py` 命中的 `通知、托盘` 桌面原生验收范围均已完整落入 `design.md` 与 `M2`。
   - **`specs/gateway/service-lifecycle.md` 逐行 diff 核对**：对照 `origin/develop:docs/specs/gateway/service-lifecycle.md`（L37-L106, L458-L474）执行 `diff -u` 确认两项 `MODIFIED Requirements` 完整保留原有正文与全部 6 + 3 个既有 Scenario，仅按预期收窄无头节点代理前置与回退场景表述，并新增 Desktop 托管动态代理与代次自愈 Scenario，归并安全。
2. **未受影响项（`retained_from: Round 1`）**
   - `spec.md` 需求覆盖与非目标边界、DSH 零修改接入红线（`@deepseek-ai/dsh-http-proxy`）、`specs/im/desktop-client.md` 与 `specs/im/agents-nodes.md` delta-spec 锚定与 Scenario 保留、免原型判定、随包内置文档 `nanoassistant-docs/references/getting-started.md` 与 `agent-context-review` 安排、一次性部署迁移（无）、关键旅程录屏计划：`retained_from: Round 1`（本轮未变更上述文件或决策，Round 1 核查证据仍然有效）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`：新增 `<desktop_home>/proxy-broker.json`、`DesktopGatewayHost.cs` 读取与存活校验及登录早起代次对齐 | 核对 `design.md` L22-L23, L80, L93, L137-L148, L314, L363 及 `DesktopGatewayHost.cs:374-402`、`quit.rs` | `closed` |
| `R1-C2` | `accepted`：在 `specs/gateway/service-lifecycle.md` 完整补回两项 `MODIFIED Requirements` 既有正文与 9 个 Scenario | 对照 `origin/develop:docs/specs/gateway/service-lifecycle.md` 执行 `diff -u`，6 + 3 个既有 Scenario 与正文完整保留且代理表述收窄一致 | `closed` |
| `R1-C3` | `accepted`：明确 `desktop-local-wire.ts` 代次字段 + Rust `supervise_node` / `ensure-started` 自愈、保留旧 `config.yaml` 代理键且 `envChanged` 仅比对非代理键 + `clearRemovedProcessEnvKeys` 保护、以及 `local_im.rs` Solo 隔离与接入 | 核对 `design.md` L18-L20, L31-L32, L134, L142-L146, L182-L185, L266-L268, L363 | `closed` |
| `R1-W1` | `accepted`：补齐切离手动代理清密、完整只写规则、`revision` 仅持久化/迁移递增、`auth_required` 来源与四类清除条件及 `ui_bridge.notify_host_context_updated()` 推送 | 核对 `design.md` L59, L158-L170, L210-L265, L283, L293, L363 | `closed` |
| `R1-W2` | `accepted`：补齐 SOCKS5 `ATYP=0x03` 远端 DNS、`Cargo.toml` TLS 依赖与 `https://`/plain HTTP over SOCKS5、最小 loopback `NO_PROXY`、以及 `http_client` 回环直连 | 核对 `design.md` L14, L125-L133, L289, L363 | `closed` |
| `R1-W3` | `accepted`：补齐 `App.tsx` 顶层挂载、`window-bridge.ts` `openNetworkProxy`、`user-menu.tsx`、`model-services-panel.tsx` 去重连态与 `407` 入口、`onboarding-page.tsx` 热重探与 `creation/iOS \| retained` | 核对 `design.md` L26, L34-L38, L51, L188-L197, L203-L204, L315, L322, L364 及 `scripts/render-window-bridge.ts:5-8` | `closed` |
| `R1-W4` | `accepted`：修正 Runbook 路径为 `apps/desktop/target/debug/crewden-desktop` 并显式申报 `通知、托盘` 桌面原生验收范围 | 核对 `design.md` L52, L323, L349, L353, L355, L364 | `closed` |

### Issues

无。

### Recommendations

无新增建议（Round 1 的 `R1-R1`、`R1-R2`、`R1-R3` 均已在本轮 `design.md` 中完整采纳落地）。
