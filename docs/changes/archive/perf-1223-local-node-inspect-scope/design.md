# perf-1223: 电脑设置页与本机节点按需诊断开关、worker 探测缓存与停机降频 — 技术设计

## 整体思路

自底向上贯通 **产品契约与桌面壳协议 → Node 在线/CLI 双路径按需执行与探测缓存 → Desktop Rust 宿主参数解析与透传 → 前端场景分层请求与停机降频** 四层，彻底消除节点设置页与停机态的周期性重型诊断浪费：

1. **契约与协议层（向后兼容 + 壳协议对齐）**：
   - `packages/product-contracts/src/desktop-local-wire.ts`：为 `desktopBridgeRequests.inspect`（`local.inspect`）新增 4 个可选布尔字段：`includeLogs`、`includeBrowser`、`probeChrome`、`includeWorkers`（全部可选，缺省按 `true` 处理）。
   - `packages/product-contracts/src/desktop-http.ts`：为 `desktopQueries.localInspect.optional` 新增 `include_logs`、`include_browser`、`probe_chrome`、`include_workers`。
   - 因 `generated_desktop_http.rs` 的 `LocalInspectQuery` 启用 `#[serde(deny_unknown_fields)]`，为保证旧版 Desktop 壳不会被热更新前端发送的新 query 字段触发 HTTP 400，按协议门禁规范将 `packages/product-contracts/src/desktop-shell-protocol.json` 与 `packages/product-contracts/src/node-update.ts` 的 `shell_protocol` 递增至 macOS `13` / Windows `14`，并执行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 同步 `apps/desktop/src/{generated_desktop_http.rs,generated_desktop_local.rs}` 与 `tests/unit/test_desktop_packaging.py`。
2. **Node 侧（在线 IPC + 离线 CLI 双路径）**：
   - `apps/node/src/browser-pairing.ts`：`BrowserPairingDeps` 新增 `skipChromeProcessProbe?: boolean`，为 `true` 时跳过 `probeRunningChrome`（不 spawn `powershell.exe` / `ps`+`pgrep`），仍返回 Chrome 安装与 Profile/扩展元信息。
   - `apps/node/src/local-connection.ts` 与 `apps/node/src/local-admin.ts`：`LocalInspectInput` 新增 `includeLogs` / `includeBrowser` / `probeChrome` / `includeWorkers`（及可测试 DI `inspectDeps`）。`inspectConfiguredLocalNode` 在 `includeLogs === false` 时跳过 `readLogTail` 返回 `[]`；`includeBrowser === false` 时跳过 `inspectDailyBrowserStatus` 省略 `browser`；`probeChrome === false` 时透传 `skipChromeProcessProbe: true`；`includeWorkers === false` 时跳过 `probeDesktopWorkers` 与模型缓存读取（含 `unbound` 分支）省略 `workers`。
   - `apps/node/src/local-node-service.ts` 与 `apps/node/src/local-bridge.ts`：`local.inspect` 透传全部 4 个可选开关；`inspectLiveLocalNode` 严格按开关跳过对应诊断；启动 `localBridge.start()` 不再无条件触发 `triggerChromeRunningProbe()`，改为仅在 `probeChrome === true` 且缓存过期（20s）时懒触发；新增 30s TTL 的 `workerProbeCache`（按 `workerPath` + ACP 启动配置列表做 key，且在 `refreshWorkers` / `upsertAcpWorker` / `deleteAcpWorker` / `updateRuntimeSettings` / 外部 `config.yaml` mtime 变更时失效或强制刷新）。
   - `apps/node/src/cli.ts` 与 `apps/node/src/local-admin-cli.ts`：新增 `--no-logs`、`--no-browser`、`--no-chrome-probe`、`--no-workers` CLI 参数并透传至 `inspectLocalNode`；`probe-workers` 内部前置归属校验改走 `supervisionOnly: true` 避免冗余扫描。
3. **Desktop Rust 宿主层**：
   - `apps/desktop/src/local_node.rs`：新增 `LocalInspectOptions` 结构体与 `run_local_admin_inspect_sync`（保留 `run_local_admin_sync` 原签名零扰动），仅在对应开关为 `Some(false)` 时追加 `--no-logs` / `--no-browser` / `--no-chrome-probe` / `--no-workers`。
   - `apps/desktop/src/host_server/local_bridge.rs`：`inspect_local_bridge` 接收 `LocalInspectOptions` 并在 `Some(v)` 时写入 `includeLogs` / `includeBrowser` / `probeChrome` / `includeWorkers` 到 `local.inspect` JSON 帧。
   - `apps/desktop/src/host_server/node_admin.rs`：`handle_local_inspect` 严格解析 query 布尔参数（接受 `true`/`false`/`1`/`0`，非法值返回 `400 Bad Request`），同时透传至直连 `local.inspect` 与回退 CLI `run_local_admin_inspect_sync`。
4. **前端场景分层、无闪烁缓存合并与停机降频**：
   - `src/IM/frontend/src/desktop/desktop-api.ts`：扩展 `inspectDesktopLocalNode` 支持 `string | InspectDesktopLocalNodeOptions`，导出 `STATUS_ONLY_LOCAL_INSPECT_OPTIONS`、`DETAIL_LOCAL_INSPECT_OPTIONS`、`LOGS_ONLY_LOCAL_INSPECT_OPTIONS` 与 `mergeDesktopLocalInspect`（在同 `inspectionScope`、同 `node_id`、受管态下保留已加载的 `workers`/`browser`，避免轻量轮询清空详情页已渲染内容）。
   - `src/IM/frontend/src/desktop/use-desktop-local-node.ts`：支持 `{ scope?: "status" | "detail" }`（默认 `"detail"`）。`scope: "status"` 每次仅发轻量状态请求；`scope: "detail"` 仅在挂载、显式 `recheck()` 与 `desktopWindowEvents`（`autostart`/`context`）时请求单次详情（含 `browser`+`probe_chrome`+`workers`，不含 `logs`），随后后台周期轮询自动切为轻量状态请求并合并缓存。
   - 动态 `refetchInterval`：`localNodePollIntervalMs(data)` 在 `managed_online` / `running: true` 时保持 `10_000` ms 轻量轮询，在 `managed_stopped` / `unbound` / `foreign_owner` / `takeover_available` 等非运行态自动降频至 `60_000` ms，同时依赖窗口事件与 mutation 立即刷新。
   - 按需日志查询：`useDesktopLocalNode` 新增独立 `logsQuery`（`["desktop", "local-node", userId, "logs"]`，`refetchInterval: false`），仅在 `DesktopLocalNodeAdvancedCard` 展开（`advancedOpen === true`）或点击日志「刷新」时请求 `LOGS_ONLY_LOCAL_INSPECT_OPTIONS`；`DesktopNodeOnboardingBanner` 平时走轻量状态请求，仅当 `startupFailed` 为真时通过独立 `startupLogsQuery` 按需拉取日志。
   - 节点列表页（`nodes-page.tsx`）传 `scope: "status"`；详情页（`node-detail-page.tsx`）传 `scope: "detail"`；`use-desktop-local-agents.ts` 与 `use-desktop-updater.ts` 统一改为轻量状态请求并安全合并缓存。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/desktop/*` 与 `features/settings/nodes/{nodes-page,node-detail-page}.tsx` 与 Desktop 共享同一前端源码包；纯浏览器 Web 模式 `isDesktopClient() === false` 不触发本机节点 inspect，不改变 Web 既有功能 | Frontend Vitest (`use-desktop-local-node-scope.test.tsx`, `desktop-local-computer-card.test.tsx`, `nodes-page*.test.tsx`) + `tsc --noEmit` |
| `Desktop (macOS)` | `native-sync` | 同步更新 `apps/desktop/src/{local_node.rs,host_server/{node_admin,local_bridge,node_lifecycle}.rs,generated_desktop_http.rs,generated_desktop_local.rs}` 与前端按需诊断逻辑，`shell_protocol` 递增至 13 | `cargo test` (`local_bridge_fast_path`, `run_local_admin_inspect_sync`, `http_contract`) + `check:client-contracts` + `test_desktop_shell_protocol_versions` |
| `Desktop (Windows)` | `native-sync` | 共享同一 Rust Desktop 宿主代码与前端组件，消除 Windows 后台每 10s/20s `powershell.exe` 与停机态 CLI 风暴，`shell_protocol` 递增至 14 | 同 Desktop (macOS) + Windows 本地实跑 `cargo test` 与 Vitest |
| `iOS` | `platform-exempt` | iOS 客户端不托管本地节点，不调用 `/desktop/v1/local-node/inspect` 或本机 Chrome/PATH/日志诊断 | 无 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 同步更新 `apps/node/src/{browser-pairing,local-connection,local-admin,local-bridge,local-node-service,cli,local-admin-cli}.ts` 支持按需诊断开关与 `workers` 探测 30s TTL 缓存 | Node Vitest (`local-node-inspect-scope.test.ts`, `local-bridge-inspect.test.ts`, `desktop-local-admin.test.ts`) |

## 风险与回退

- **风险 1**：修改 `desktopQueries.localInspect` 会影响 `LocalInspectQuery`（`#[serde(deny_unknown_fields)]`）。通过递增 `desktop-shell-protocol.json` 与 `DESKTOP_SHELL_PROTOCOL`（macOS `12→13`、Windows `13→14`）并重新生成 Rust 绑定，确保热更新不会把含新 query 参数的前端包下发到旧壳。
- **风险 2**：前端多入口共享 `["desktop", "local-node", userId]` 缓存时，若轻量轮询直接覆盖整个对象会导致详情页 `workers`/`browser` 闪烁清空。通过统一 `mergeDesktopLocalInspect` 仅在同 `inspectionScope` + 同 `node_id` + 受管态下保留已加载详情字段，异主/切服/解绑立即清除，彻底避免闪烁与脏数据。
- **回退**：全部改动按清晰边界封装，缺省行为 100% 兼容，可整单安全回退。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 按需诊断开关契约、Node/Rust 双路径实现、前端分层与停机降频及回归测试 | — | A | `packages/product-contracts/src/{desktop-local-wire,desktop-http,node-update}.ts`、`packages/product-contracts/src/desktop-shell-protocol.json`、`apps/desktop/src/{generated_desktop_http,generated_desktop_local,local_node}.rs`、`apps/desktop/src/host_server/{node_admin,local_bridge,node_lifecycle}.rs`、`apps/node/src/{browser-pairing,local-connection,local-admin,local-bridge,local-node-service,cli,local-admin-cli}.ts`、`src/IM/frontend/src/desktop/*`、`src/IM/frontend/src/features/settings/nodes/{nodes-page,node-detail-page}.tsx` 及对应测试 | Node / Rust / Frontend 回归测试、`check:client-contracts`、`test_desktop_shell_protocol_versions`、`check_source_size.py`、`check_platform_parity.py`、`check_change_unit_archived.py`、`test_test_naming_and_size_contract.py` 全绿 |
