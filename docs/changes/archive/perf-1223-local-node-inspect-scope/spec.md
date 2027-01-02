# perf-1223: 电脑设置页与本机节点按需诊断开关、worker 探测缓存与停机降频

## 原始需求与决策记录

- **原始审计来源**：性能审计问题 **R2-P01**（电脑设置页每 10 秒运行昂贵完整检查），在已合入的 `#1009 perf-1219`（在线直连 IPC 快路径 + 60s autostart 缓存 + 20s Chrome 探测缓存）基础上继续消除剩余高频 I/O 与子进程浪费。
- **采纳决策（D1）**：向后兼容地新增按需诊断开关（缺省全开、不破坏旧调用方），结合详情页按需分层拉取（日志折叠不拉取、背景轮询仅拉轻量状态）、Node 在线侧 `workers` 探测 TTL 缓存，以及停机/未绑定/可接管态轮询降频至 60s 兜底（操作与窗口事件仍即时刷新）。

## 现状与根因

1. **在线直连快路径仍每 10s 执行重型诊断**（`apps/node/src/local-node-service.ts`）：
   - 每次 `local.inspect` 均无条件调用 `readLogTail`（读取 400KB~4MB `gateway.log` 并做正则脱敏与 JSON 序列化）、`probeDesktopWorkers`（全量 PATH 扫描与 ACP 可执行探测）、`inspectDailyBrowserStatus`（遍历全部 Chrome Profile 读 `Local State` 与扩展 `manifest.json`），并在每 20s 后台触发 `spawn powershell.exe`（Windows）/ `ps`+`pgrep`（macOS）；
   - 即便用户停留在不需要日志/浏览器/引擎明细的节点列表页（`nodes-page.tsx`）、或侧栏/更新器/引导条等纯状态入口，或在节点详情页日志卡片处于折叠状态（`advancedOpen = false`），上述开销仍持续每 10 秒发生。
2. **停机 / 未绑定 / 异主态仍每 10s 触发全量 CLI 风暴**（`apps/desktop/src/host_server/node_admin.rs` + `apps/node/src/local-admin.ts` + `src/IM/frontend/src/desktop/use-desktop-local-node.ts`）：
   - 节点处于 `managed_stopped` / `unbound` / `foreign_owner` / `takeover_available` 时，`useDesktopLocalNode` 仍以固定 10s 间隔发起完整 inspect，每次触发 `spawn node.exe cli.js local-admin inspect` 并无缓存地执行 `probeDesktopWorkers`、`inspectDailyBrowserStatus`（含 `powershell.exe` / `ps`）与 `readLogTail`。

## 需求与验收标准

### Requirement: 本机节点 inspect 支持向后兼容的按需诊断开关，消除不必要的日志、Chrome、PATH 扫描与停机轮询风暴

#### Scenario: 缺省调用保持 100% 向后兼容
- **GIVEN** 既有或外部调用方不携带任何新诊断开关请求 `GET /desktop/v1/local-node/inspect`、`local.inspect` IPC 或 `local-admin inspect` CLI
- **WHEN** 节点在线或离线执行检查
- **THEN** 行为与此前完全一致，返回完整 `workers`、`browser`、`logs` 与基础状态字段

#### Scenario: 节点列表页与纯状态入口仅请求轻量状态
- **GIVEN** 用户在 Desktop 端停留在节点列表页（`/settings/nodes`）或其他仅需在线/身份状态的组件（`useDesktopLocalAgentMap`、`useDesktopLocalNodeId`、`useDesktopUpdater`、`DesktopNodeOnboardingBanner`）
- **WHEN** 发起初始化或周期性检查
- **THEN** 请求携带 `include_logs=false&include_browser=false&include_workers=false`；Node 侧（在线 IPC 与离线 CLI 均）执行 0 次 `readLogTail`、0 次 `inspectDailyBrowserStatus` / `powershell.exe` / `ps`、0 次 `probeDesktopWorkers` PATH 扫描，返回 `logs: []` 且省略 `workers`/`browser`，且不破坏前端共享缓存中已加载的详情字段

#### Scenario: 节点详情页首屏不读日志、后台轮询轻量无闪烁、日志折叠按需加载
- **GIVEN** 用户打开本机节点详情页（`/settings/nodes/:nodeId`）
- **WHEN** 首次挂载或触发显式重检 / 窗口事件刷新
- **THEN** 发起单次详情请求（`include_logs=false&include_browser=true&probe_chrome=true&include_workers=true`），不读取 `gateway.log`
- **WHEN** 后台 10 秒周期轮询触发
- **THEN** 仅请求轻量状态（`include_logs=false&include_browser=false&include_workers=false`），并在合并缓存时保留既有 `workers`/`browser` 展示不闪烁、不清空；Node 在线侧对重复 `include_workers=true` 复用 30s TTL 缓存，显式刷新/变更时立即失效重扫
- **WHEN** 用户展开「高级与诊断」日志面板或点击日志「刷新」
- **THEN** 按需发起仅拉日志请求（`include_logs=true&include_browser=false&include_workers=false`）；启动失败横幅需展示失败日志时亦仅在失败态按需拉取日志

#### Scenario: 停机 / 未绑定 / 异主态自动降频且事件与操作即时刷新
- **GIVEN** 本机节点处于 `managed_stopped` / `unbound` / `foreign_owner` / `takeover_available` 静态非运行态
- **WHEN** 后台轮询持续运行
- **THEN** 轮询间隔自动降频至 `60_000` ms，且每次请求依然保持轻量模式；用户点击启动/保存或宿主派发 `desktopWindowEvents.autostart` / `context` 事件时仍立即触发刷新

## 范围与非目标

- **范围**：
  - 契约与生成物：`packages/product-contracts/src/{desktop-local-wire.ts,desktop-http.ts,desktop-shell-protocol.json,node-update.ts}`、`apps/desktop/src/{generated_desktop_http.rs,generated_desktop_local.rs}`、`tests/unit/test_desktop_packaging.py`；
  - Node 侧：`apps/node/src/{browser-pairing.ts,local-connection.ts,local-admin.ts,local-bridge.ts,local-node-service.ts,cli.ts,local-admin-cli.ts}`；
  - Desktop Rust 宿主：`apps/desktop/src/{local_node.rs,host_server/{node_admin.rs,local_bridge.rs,node_lifecycle.rs}}`；
  - 前端：`src/IM/frontend/src/desktop/{desktop-api.ts,use-desktop-local-node.ts,desktop-local-node-advanced-card.tsx,desktop-node-onboarding-banner.tsx,use-desktop-local-agents.ts,use-desktop-updater.ts}` 与 `src/IM/frontend/src/features/settings/nodes/{nodes-page.tsx,node-detail-page.tsx}`；
  - 配套 Node / Rust / Frontend 自动化回归测试。
- **非目标**：
  - 不改变节点详情页可见信息结构或既有配置保存/热更新/启停语义；
  - 不引入新的独立 HTTP 端点（复用现有 `/desktop/v1/local-node/inspect` 与 `local.inspect` 可选参数）。
