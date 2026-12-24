# Design: `feat-1151-macos-bundled-computer-use`

## 1. 设计目标与核心决策

围绕「**装一次 Crewden，给这台 Mac 授一次权，以后只管选哪些助手能用**」的目标，本设计解决四个断层：

1. **随包分发与 TCC 身份保护**：在 macOS `arm64` 打包链中随 `Crewden.app/Contents/Resources/seed-archives/` 附带经 SHA-256 校验的官方 `cua-driver-rs-0.38.0-darwin-arm64.tar.gz`（内含 Apple Developer ID `YCK386LBJ7` 签名且已公证装订的 `CuaDriver.app`）。将其保留为 `seed-archives/` 内的压缩包（而非直接解包放进 `Crewden.app/Contents/`）有三重收益：
   - `scripts/package-macos-desktop.py` 执行 `codesign --force --deep` 对 `Crewden.app` 签名时不会破坏 `CuaDriver.app` 原有的公证签名与 TCC Designated Requirement；
   - 不进入 `desktop-app-darwin-arm64.tar.gz`，常规前端/JS 热更新不会重复下载 85 MB 组件；
   - 若本机已有 `/Applications/CuaDriver.app`，不重复解包第二份副本，避免 macOS LaunchServices 出现双份 `com.trycua.driver` 冲突并直接复用既有授权。
2. **统一组件解析、跨进程安全解包与静默拉起**：
   - 在 `@nano/cli-runtime` 中收口 `resolveCuaDriverApp()` 与 `ensureDesktopDriverRunning()`，消除分散在各处的硬编码 `/Applications/CuaDriver.app/...`（包含 `DesktopBackend.client()` 中的 `openMcp(binaryPath, ['mcp'])` 与错误提示）。
   - 解析优先级：① 显式测试/运维覆写 `CREWDEN_CUA_DRIVER_APP` / `NANO_CUA_DRIVER_APP`（仅当对应可执行文件存在时生效，否则回落）；② 系统 `/Applications/CuaDriver.app`（支持测试覆写 `CREWDEN_SYSTEM_CUA_DRIVER_APP`）；③ `<CREWDEN_DESKTOP_HELPERS_DIR>/CuaDriver.app` → `<CREWDEN_DESKTOP_HOME>/helpers/CuaDriver.app` → `~/Library/Application Support/CrewdenDesktop/helpers/CuaDriver.app`。Desktop host 不再覆盖写死 `CREWDEN_CUA_DRIVER_APP`，避免遮蔽随后安装的 `/Applications/CuaDriver.app`。
   - Rust Desktop 与 Node 共享同一跨进程解包锁（`<helpers>/.cua-driver-extract.lock`）和原子替换流程；SHA-256 校验通过并解压后执行 `xattr -dr com.apple.quarantine <helpers>/CuaDriver.app`，防止首次静默后台启动触发 Gatekeeper 弹窗。
   - 正常静默启动采用 `/usr/bin/open -g -j -a <appPath> --args serve --no-permissions-gate`（经 LaunchServices 以 `com.trycua.driver` 身份后台静默运行、不抢前台、不弹组件自带首启门禁），并用单实例 in-flight 锁串行防重入。当 `repair: true`（用户点「重试」或探测卡死）时，先有界执行 `<binaryPath> stop` 清理异常驻留实例再重新 `open -g -j -a`，避免 LaunchServices 对已运行进程忽略 `--args`。
3. **三处自动拉起与重启恢复**：
   - **首次开启开关**：`apps/node` 在 `agent.config.apply` 成功落盘且本次使助手开启 `computer_use` 时触发 `ensureDesktopDriverRunning()`（`.catch(reportError)` 绝不回滚配置保存），随后能力刷新即可呈现真实权限状态而非「未运行」；
   - **Mac 重启 / 节点冷启动**：`apps/node/src/desktop-control-recovery.ts`（由 `apps/node/src/main.ts` 在 `store` 初始化后调用 1–2 行）检查是否存在任意未停用（`store.lifecycle.snapshot(agent.agentId)?.desired !== 'disabled'`）且开启 `computer_use` 的助手；若是，异步静默调用 `ensureDesktopDriverRunning()`（失败仅记日志不阻断节点上线，遇刚开机瞬态失败 3s 后自动重试一次）；
   - **桌面工具执行兜底**：`packages/cli-runtime/src/computer/desktop.ts` 在 `DesktopBackend.client()` 发现 `daemon_running === false` 时自动调用一次 `ensureDesktopDriverRunning(signal)`，随后使用动态解析出的 `binaryPath` 启动 `openMcp(binaryPath, ['mcp'])`。
4. **结构化权限契约 + 本机一键直达系统设置 + 切回自动复检**：
   - 在 `packages/product-contracts/src/node-rpc.ts` 统一定义并导出 `desktopPermissionState` 与 `desktopPermissions`（`im-control-catalog.ts` 直接复用，消除重复定义），向后兼容增加可选字段 `state`、`app_name`、`install_source`；
   - 新增节点恢复 RPC `node.desktop_control.ensure`（同步登记 `apps/im-server/src/node-rpc-policy.ts`）与 IM 路由 `POST /im/v1/nodes/:node_id/desktop-control/ensure`（同步登记 `im-http-routes.ts` 与 `im-control-http.ts`，设置 `Cache-Control: private, no-store`）；
   - 新增 Desktop 本机安全白名单路由 `POST /desktop/v1/system/open-desktop-permissions`（薄 handler 放在 `apps/desktop/src/host_server/host_control.rs`，核心逻辑在 `apps/desktop/src/local_node/desktop_driver.rs`，遵循 `verify_capability_guard`、`CREWDEN_SUPPRESS_OS_OPEN` 与 `open_actions_log_path()`，非 macOS 返回带 `code` 与 `detail` 的 HTTP 400），仅允许打开 3 个静态 macOS 隐私面板深链（`Privacy_ScreenCapture` / `Privacy_Accessibility` / `Privacy`）；
   - Web/Desktop 在 `needs_permissions` / `starting` 时监听窗口 `focus` 与 `visibilitychange`（400ms 防抖 + 1.5s 完成节流 + `refreshingPermissions` 去重），切回 Crewden 自动触发 `?refresh=1` 复检，本机卡片不再依赖手动「重新检测」；iOS 在 `.onChange(of: scenePhase)` 回前台时自动刷新并准确提示应去哪台 Mac 操作；同时更新 Web 与 iOS 后台生效 toast 文案，不再提示用户手工打开 `CuaDriver`。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更范围与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 消费扩展后的 `desktop_permissions`（`state`/`app_name`/`install_source`，含旧节点回落），通过独立组件 `agent-desktop-permissions-card.tsx` 呈现区分「网页可用」与实际缺失项的引导文案、跨设备提示、切回标签页自动复检、失败「重试」调用 `POST /im/v1/nodes/:node_id/desktop-control/ensure`，并同步更新 `agent-config-toast-host.tsx`；Vitest 单测覆盖全部状态分支 |
| `Desktop (macOS)` | `native-sync` | 随 `seed-archives/` 打包并非阻塞按需解包官方公证 `CuaDriver.app`（已有 `/Applications/CuaDriver.app` 时复用，解包后清除 quarantine 属性）；向本机 Node 透传 `CREWDEN_DESKTOP_SEED_ARCHIVES_DIR` 与 `CREWDEN_DESKTOP_HELPERS_DIR`（复用 `CREWDEN_DESKTOP_HOME`）；新增白名单路由 `POST /desktop/v1/system/open-desktop-permissions` 一键打开 macOS 系统设置对应面板并在确认同机节点（`platform === 'darwin-arm64'` 且 `localNodeId === agent.node_id`）时展示「打开系统设置」与窗口获焦自动复检；Rust 单测 + 打包脚本测试 + 隔离 Mac `.app` 实测验证 |
| `Desktop (Windows)` | `platform-exempt` | 原生桌面控制当前仅支持 macOS（`desktop_permissions.platform === 'win32'`, `state: 'unsupported'`）；Windows 打包链不附带 macOS `CuaDriver.app`，`POST /desktop/v1/system/open-desktop-permissions` 在非 macOS 返回 `{ code: 'unsupported_platform', detail: '...' }`（HTTP 400，通过 `checked_json_response` 校验）；由桌面契约与编译检查确认零回归 |
| `iOS` | `native-sync` | 同步解码 `DesktopPermissions` 新字段（`state`、`app_name`、`install_source`），对齐 `AgentConfigView.swift` 权限卡文案（区分网页可用与实际缺失项、明确指名对应 Mac 电脑与勾选 `Cua Driver`、故障态提供「重试」调用 `POST /im/v1/nodes/:node_id/desktop-control/ensure`），在 `.onChange(of: scenePhase)` 回前台时自动刷新，并更新 `NanoIMApp.swift` 后台生效提示；`xcodebuild` 编译与单测验证 |
| `Node (macOS / Windows / Linux)` | `native-sync` | macOS 实现组件路径解析、跨进程锁保护的种子解包、静默后台启动与重启自动恢复（按 `store.lifecycle` 过滤停用助手）、工具执行前自愈与动态 MCP 路径、`agent.capabilities.resolve` 按需自启与 `node.desktop_control.ensure` RPC 处理；Windows / Linux 保持 `available: false, state: 'unsupported'` 不触发 macOS 逻辑；Node / cli-runtime / im-server Vitest 全覆盖 |

## 3. 详细技术方案

### 3.1 打包与种子解包（macOS arm64）

- **上游固定资产**（同步在 `scripts/contract-inventory/external.ts` 的 `[archives]` 中登记字面量 URL）：
  - 版本：`0.38.0`
  - URL：`https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.38.0/cua-driver-rs-0.38.0-darwin-arm64.tar.gz`
  - SHA-256：`5f71191c082ca07c9dfc13b7c9a6eec60a82818c245a93534cc0eb7911471d72`
- **`scripts/build-desktop-archives.py`**（保持在 800 行以内，新增加测试放在独立 `tests/unit/test_macos_cua_driver_packaging.py`）：
  - 为 `desktop-darwin-arm64` 增加 `ensure_official_cua_driver(cache_dir, explicit_archive=None)`：
    - 支持 `--cua-driver-archive <path>`（用于离线打包或单元测试夹具）与 `--skip-cua-driver`（用于不需要桌面组件的纯测试夹具）；默认使用 `--cache-dir`（`ROOT / ".cache/desktop-archives"`）缓存，缺失或校验不通过时直接以字面量调用 `download_url_to_file("https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.38.0/cua-driver-rs-0.38.0-darwin-arm64.tar.gz", archive_path)` 并校验 SHA-256。
    - 在 `out_dir` 输出 `desktop-cua-driver-darwin-arm64.tar.gz` 与描述符 `desktop-cua-driver-darwin-arm64.json`（含 `version`、`archive`、`sha256`、`size`、`bundle_id: "com.trycua.driver"`、`app_name: "Cua Driver"`）。
- **`scripts/package-macos-desktop.py`**：
  - 透传 `--cua-driver-archive`、`--skip-cua-driver` 与 `--cache-dir` 给 `build-desktop-archives.py`。
  - 将 `desktop-cua-driver-darwin-arm64.tar.gz` 与 `desktop-cua-driver-darwin-arm64.json`（若存在）复制到 `Crewden.app/Contents/Resources/seed-archives/`。
  - `codesign --force --deep --sign - Crewden.app` 不修改 `.tar.gz` 内容，因此 `CuaDriver.app` 的 Apple Developer ID 签名与装订公证票据原封不动。
- **`apps/desktop/src/local_node/desktop_driver.rs`**（新建独立模块）：
  - `resolve_existing_system_cua_driver() -> Option<PathBuf>`：检查 `CREWDEN_SYSTEM_CUA_DRIVER_APP`（默认 `/Applications/CuaDriver.app`）下 `Contents/MacOS/cua-driver` 是否存在。
  - `ensure_bundled_cua_driver_extracted(paths: &DesktopPaths, seed_dir: Option<&Path>) -> Result<Option<PathBuf>, String>`：
    1. 若系统路径 `/Applications/CuaDriver.app` 已可用，直接返回 `Ok(Some(system_app))`（不重复解包）。
    2. 否则定位 `seed-archives/desktop-cua-driver-darwin-arm64.json` 与 `.tar.gz`，获取跨进程锁 `<helpers>/.cua-driver-extract.lock`，校验 `.tar.gz` 的 SHA-256 后检查 `<helpers>/.cua-driver-ready.json` 与 `<helpers>/CuaDriver.app/Contents/MacOS/cua-driver` 是否一致且完整。
    3. 若缺失或哈希变更，在 `<helpers>/` 下创建临时目录并使用 `/usr/bin/tar -xzf` 解压，原子替换至 `<helpers>/CuaDriver.app`，执行 `/usr/bin/xattr -dr com.apple.quarantine <helpers>/CuaDriver.app`（尽力清除隔离标记以防首次静默拉起被 Gatekeeper 拦截），再写 `.cua-driver-ready.json`。
  - **非阻塞生命周期**：在 `host_server.rs` 启动时（无论 `needs_seed_unpack` 真假，覆盖全新安装与已就绪升级 Mac）在后台异步尽力调用 `ensure_bundled_cua_driver_extracted`（失败仅记 host log，绝不阻断 `SeedPreparationState::Ready`）；点击「打开系统设置」时也按需触发。
  - **环境变量注入**：将 `seed_archives_dir: Option<&Path>` 传给 `run_local_admin_sync`（保留现有默认定位回落），向受管 Node 注入 `CREWDEN_DESKTOP_SEED_ARCHIVES_DIR` 与 `CREWDEN_DESKTOP_HELPERS_DIR`（`CREWDEN_DESKTOP_HOME` 已注入）；不写死 `CREWDEN_CUA_DRIVER_APP`。

### 3.2 共享契约扩展与生成登记

1. **`packages/product-contracts/src/node-rpc.ts` & `im-control-catalog.ts`**：
   - 在 `node-rpc.ts` 定义并导出 `desktopPermissionState` 与 `desktopPermissions`（`im-control-catalog.ts` 直接导入复用）：
     ```ts
     export const desktopPermissionState = z.enum([
       'ready',
       'needs_permissions',
       'starting',
       'start_failed',
       'not_installed',
       'unsupported',
     ]);
     export const desktopPermissions = z.object({
       platform: z.enum(['darwin', 'win32', 'linux', 'other']),
       available: z.boolean(),
       state: desktopPermissionState.optional(),
       accessibility: z.boolean().optional(),
       screen_recording: z.boolean().optional(),
       app_name: z.string().optional(),
       install_source: z.enum(['system', 'bundled', 'missing']).optional(),
       message: z.string().optional(),
     });
     ```
   - 客户端对旧节点（省略 `state`）的确定性回落规则：`platform !== 'darwin'` → `'unsupported'`；`available && accessibility === true && screen_recording === true` → `'ready'`；`available` → `'needs_permissions'`；`!available` → `'start_failed'`。
   - 新增节点 RPC：`node.desktop_control.ensure`（输入 `{ repair?: boolean }`，输出 `{ desktop_permissions: DesktopPermissions, recovered: boolean }`）。
   - 在 `apps/im-server/src/node-rpc-policy.ts` 的 `NODE_RPC_POLICIES` 注册 `'node.desktop_control.ensure': control`（15s 有界、可取消）。
2. **`packages/product-contracts/src/im-http-routes.ts` & `im-control-http.ts`**：
   - 新增 `POST /im/v1/nodes/:node_id/desktop-control/ensure` 与 `controlHttp.ensureDesktopControl`（`imJsonOperation`）。
   - 在 `apps/im-server/src/node-control-helpers.ts` 实现 `ensureNodeDesktopControl(ctx, ownerId, nodeId, body)`（执行 `requireOwnedNode`、`ctx.updates?.gate(nodeId)` 409、`settingsConnection` 503、转发 `node.desktop_control.ensure`、`catalogReads(ctx).invalidateNode(nodeId)`，并兼容旧节点不支持该 RPC 时返回结构化错误），在 `apps/im-server/src/control-routes.ts` 以 6 行挂载并设置 `Cache-Control: private, no-store`。
3. **`packages/product-contracts/src/desktop-http.ts` & `scripts/generate-desktop-http.ts`**：
   - 新增 `openDesktopPermissions: jsonRoute('POST', '/desktop/v1/system/open-desktop-permissions', 'json', ok)`，在 `Bodies` 补充 `openDesktopPermissions: { target: 'accessibility' | 'screen_recording' | 'privacy'; ensure_running?: boolean }`，在 `scripts/generate-desktop-http.ts` 映射至 `handle_open_desktop_permissions`。
   - 执行 `pnpm exec tsx scripts/generate-desktop-http.ts` 与 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步生成 Rust 与 Swift 契约。

### 3.3 组件发现、静默拉起与重启恢复（`@nano/cli-runtime` & `apps/node`）

- **`packages/cli-runtime/src/computer/desktop-status.ts`**：
  - `resolveCuaDriverApp()`：按优先级检查：① `CREWDEN_CUA_DRIVER_APP` / `NANO_CUA_DRIVER_APP`（仅当二进制存在时采用）；② 系统 `CREWDEN_SYSTEM_CUA_DRIVER_APP`（默认 `/Applications/CuaDriver.app`）；③ `<CREWDEN_DESKTOP_HELPERS_DIR>/CuaDriver.app` → `<CREWDEN_DESKTOP_HOME>/helpers/CuaDriver.app` → `~/Library/Application Support/CrewdenDesktop/helpers/CuaDriver.app`。返回 `{ appPath, binaryPath, installSource: 'system' | 'bundled' | 'missing' }`。
  - `desktopStatus(signal)`：纯只读探测（不拉起进程、不弹系统授权），返回完整 `{ platform, available, state, accessibility?, screen_recording?, app_name: 'Cua Driver', install_source, message? }`。
  - `ensureDesktopDriverRunning(signal, opts?: { repair?: boolean; timeoutMs?: number })`：
    - 串行单飞（共享 `inFlightEnsure` Promise；若 `repair: true` 进入则等待当前单飞完成后执行修复）。
    - 先做只读 `desktopStatus`；若已 `available === true` 且非 `repair`，直接返回。
    - 若缺失组件且存在 `CREWDEN_DESKTOP_SEED_ARCHIVES_DIR`（含 `desktop-cua-driver-darwin-arm64.json`）与 helpers 目录（`CREWDEN_DESKTOP_HELPERS_DIR` 或 `<CREWDEN_DESKTOP_HOME>/helpers`），获取同一跨进程锁 `<helpers>/.cua-driver-extract.lock`，校验 SHA-256，用 `/usr/bin/tar -xzf` 原子解压至 `<helpers>/CuaDriver.app`，并尽力执行 `xattr -dr com.apple.quarantine`。
    - 若 `repair === true`，先尽力执行 `<binaryPath> stop`（短超时 1500ms）以清理假死或非 `serve` 启动的驻留实例，避免 LaunchServices 忽略 `--args`。
    - 执行 `/usr/bin/open -g -j -a <appPath> --args serve --no-permissions-gate`（支持测试注入覆写），按 250ms 间隔轮询 `desktopStatus` 最多 `timeoutMs`（默认 3500ms）直到 `available === true`；若仍未就绪返回 `state: 'start_failed'`。
- **`packages/cli-runtime/src/computer/desktop.ts`**：
  - `DesktopBackend.client()`：通过 `desktopStatus(signal)` / `ensureDesktopDriverRunning(signal)` 自动恢复组件，并使用动态解析得到的 `resolved.binaryPath` 调用 `openMcp(resolved.binaryPath, ['mcp'])`（彻底移除硬编码 `cuaDriver`）；同步更新缺失权限报错文案，仅指引在系统设置中勾选 `Cua Driver`。
- **`apps/node/src/desktop-control-recovery.ts`**（新建独立小模块，避免 `main.ts` 超过 800 行）：
  - `scheduleDesktopControlBootRecovery({ agents, store, reportError, stopping })`：在 `main.ts` 完成 `store` 初始化后调用 1 行；仅在 macOS 且存在至少一个未停用（`store.lifecycle.snapshot(a.agentId)?.desired !== 'disabled'`）且开启 `computer_use` 的助手时，异步调用 `ensureDesktopDriverRunning`（遇刚开机瞬态失败 3s 后自动重试一次；绝不阻塞节点启动）。
- **`apps/node/src/agent-configuration-service.ts`**：
  - 当 `agent.config.apply` 成功落盘且本次更新使目标助手开启了 `computer_use`（且 `process.platform === 'darwin'`），有界等待（≤ 3000ms）调用 `ensureDesktopDriverRunning` 并 `.catch(reportError)`，**绝不因组件启动失败而回滚开关保存**。
- **`apps/node/src/capability-requests.ts` & `apps/node/src/node-command-handlers.ts`**：
  - 在 `capability-requests.ts` 仅当存在 `agent`（即 `agent.capabilities.resolve`）、`agent.features?.computer_use === true` 且未在 `store.lifecycle` 停用时，若只读探测发现已安装/有种子但未运行，自动静默拉起一次（探测总预算在自启路径放宽至 3500ms，纯只读保持 1500ms）；`node.capabilities.resolve` 与未启用/已停用助手保持纯只读不拉起。
  - 在 `node-command-handlers.ts` 注册 `node.desktop_control.ensure` RPC，调用 `ensureDesktopDriverRunning(signal, { repair: input.repair ?? true })` 返回 `{ desktop_permissions, recovered }`（非 macOS 直接返回 `{ desktop_permissions: { platform, available: false, state: 'unsupported' }, recovered: false }`）。

### 3.4 Desktop 本机设置深链与跨端 UI（Web / Desktop / iOS）

- **`apps/desktop/src/host_server/host_control.rs` & `apps/desktop/src/local_node/desktop_driver.rs`**：
  - `handle_open_desktop_permissions` 校验 `verify_capability_guard(&state, &headers)`，请求体使用 `#[serde(deny_unknown_fields)]`：
    - `screen_recording` → `x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture`
    - `accessibility` → `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility`
    - `privacy` → `x-apple.systempreferences:com.apple.preference.security?Privacy`
  - 非 macOS 返回 `(StatusCode::BAD_REQUEST, Json(json!({ "code": "unsupported_platform", "detail": "Desktop permissions settings are only available on macOS" })))`（通过 `checked_json_response` 的 `desktopHttpError` 校验）。
  - 每次调用记录到 `paths.open_actions_log_path()`，并尊重 `CREWDEN_SUPPRESS_OS_OPEN=1`（便于自动化单测不弹系统设置）。
  - 点击「打开系统设置」且 `ensure_running !== false` 时，先确保 `CuaDriver.app` 已解包并在后台静默拉起；若为干净 Mac 上从未在 TCC 登记过 `Cua Driver`，文案同步提醒若列表中暂未出现可点击左下角 `+` 或随包路径选择（并在隔离验证中实测 `serve --no-permissions-gate` 后 TCC 列表可见性）。
- **Web / Desktop 前端（`src/IM/frontend/src/features/settings/agents/`）**：
  - 新建独立组件 `agent-desktop-permissions-card.tsx`（保持 `agent-detail-page.tsx` 精简）：
    - 判定「本机 Mac Desktop」：`getDesktopPlatform() === "darwin-arm64"` 且经缓存 `GET /desktop/v1/local-node/inspect`（复用 `useDesktopLocalAgentMap` 同一查询键）确认 `localNodeId === agent.node_id`；未确认前安全回落为远程电脑提示，防止在 MacBook Air 上查看 Mac mini 助手时误弹本机系统设置。
    - **`state === 'ready'`**：安静隐藏警告卡。
    - **`state === 'needs_permissions'`**：
      - 按实际缺项精准组织文案（区分网页可用与实际缺失项）：
        - 两者皆缺：`{{agent}}可以操作网页。要让它看见窗口并操作 Mac 应用，还需要开启「屏幕录制」和「辅助功能」。`
        - 仅缺屏幕录制：`{{agent}}可以操作网页。要让它看见 Mac 应用窗口，还需要开启「屏幕录制」。`
        - 仅缺辅助功能：`{{agent}}可以操作网页。要让它操作 Mac 应用，还需要开启「辅助功能」。`
      - 本机 Mac Desktop：附指引 `在系统设置中勾选「{{appName}}」即可，切回 Crewden 后会自动生效。`，主按钮 **「打开系统设置」**（优先打开首个缺失项面板）；挂载时监听 `window` `focus` 与 `document` `visibilitychange` 自动触发 `onRefresh()`（`?refresh=1`，400ms 防抖 + 1.5s 完成节流 + `refreshingPermissions` 去重），不再展示多余的「重新检测」。
      - 远程设备 / 浏览器：指名目标 Mac：`{{agent}}可以操作网页。要让它看见窗口并操作 Mac 应用，请前往「{{computer}}」开启「{{missing}}」（在系统设置中勾选「{{appName}}」）。`，切回标签页同样自动刷新并提供轻量「刷新状态」。
    - **`state === 'start_failed'` 或 `'not_installed'`**：
      - 文案：`{{agent}}可以操作网页。{{computer}}上的桌面控制组件暂未启动，请重试恢复。`
      - 主按钮：**「重试」**（调用 `POST /im/v1/nodes/:node_id/desktop-control/ensure`，展示「正在恢复…」，成功拿到 `ready` 卡片静默消失，拿到 `needs_permissions` 无缝切入授权引导；若目标节点为旧版不支持该接口，提示可重试或升级节点）。
  - 同步更新 `agent-config-toast-host.tsx`、`agent-detail-page.tsx`、`zh.json`、`en.json`：不再提示手工打开 `CuaDriver`，统一使用 `app_name ?? "Cua Driver"` 与结构化 `state`。
- **iOS 原生（`src/IM/ios/NanoIM/Features/Agents/` & `App/NanoIMApp.swift`）**：
  - `AgentModels.swift` 的 `DesktopPermissions` 增加可选 `state: String?`、`app_name: String?`、`install_source: String?` 与旧节点回落计算属性 `resolvedState`。
  - `AgentConfigView.swift` 的 `desktopPermissionsCard` 按 `resolvedState` 渲染：`ready` 隐藏；`needs_permissions` 区分网页可用并指名 `<电脑名>` + 实际缺失项 + `Cua Driver`；`start_failed` / `not_installed` 提供「重试」按钮调用 `POST /im/v1/nodes/:node_id/desktop-control/ensure`；在 `.onChange(of: scenePhase)` 回前台时，若当前在能力页且 `computer_use` 开启且需处理，自动触发 `refreshPermissionsNow()`。
  - 更新 `NanoIMApp.swift` 后台生效 toast 文案，与 Web/Desktop 保持一致，不再提示手工打开 `CuaDriver`。

### 3.5 规范文档同步清单

- `docs/specs/desktop/packaging-and-updates.md`（或对应桌面打包与系统动作 spec）
- `docs/specs/gateway/agent-capabilities.md`（`desktop_permissions` 扩展字段与 `node.desktop_control.ensure`）
- `docs/specs/im/agents-nodes.md`（`POST /im/v1/nodes/:node_id/desktop-control/ensure` 与权限引导体验）
- `packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md`（与「自动准备组件、系统设置勾选 `Cua Driver`」对齐）

## 4. 里程碑与验证计划（Runbook for Reviewer）

- **M1（契约、打包与运行时自启/恢复）**：扩展 `product-contracts` + 代码生成 + `node-rpc-policy` + `external.ts`；实现 `scripts/build-desktop-archives.py` & `package-macos-desktop.py` 随包打包及 `tests/unit/test_macos_cua_driver_packaging.py`；实现 `apps/desktop` `desktop_driver.rs`（非阻塞种子解包 + 跨进程锁 + quarantine 清除 + 白名单打开系统设置）；实现 `@nano/cli-runtime` & `apps/node` 发现、静默拉起、开机恢复、执行兜底（动态 MCP 路径）与 `node.desktop_control.ensure` RPC；实现 `apps/im-server` `ensureNodeDesktopControl`。
- **M2（Web / Desktop / iOS 引导体验与端到端验证）**：实现 `agent-desktop-permissions-card.tsx`、更新 `agent-detail-page.tsx` 与 `agent-config-toast-host.tsx`、对齐 iOS `AgentModels.swift` / `AgentConfigView.swift` / `NanoIMApp.swift`；同步 `docs/specs/` 与 skill 文档。
- **三类核心场景的实测与边界说明**：
  1. **全新安装（模拟干净 Mac，屏蔽 `/Applications/CuaDriver.app`）**：使用包含官方签名公证 `desktop-cua-driver-darwin-arm64.tar.gz` 的隔离 `Crewden.app` 与 `CREWDEN_SYSTEM_CUA_DRIVER_APP=/nonexistent`，验证自动从 `seed-archives/` 校验 SHA-256、清除 quarantine 并完整解包出保留官方 Apple Developer ID（`YCK386LBJ7`）签名与公证票据的 `helpers/CuaDriver.app`；验证组件自动启动、未授权态文案与「打开系统设置」深链、切回自动复检。
  2. **已有授权升级（本机已存在 `/Applications/CuaDriver.app`）**：验证识别并直接复用 `/Applications/CuaDriver.app`（`install_source: 'system'`）、不解包重复副本、无二次安装提示；若已授权直接静默就绪，若缺权限准确列出实际缺项。
  3. **重启恢复（模拟重启后节点冷启动，不重启真实 Mac）**：在隔离节点停止并重启后，验证「有助手开启 `computer_use` 时自动静默拉起组件、无助手开启或已停用时不拉起、关闭单助手开关不影响同机其他已开启助手、模拟启动失败时卡片显示「重试」且点击后经 `stop` + 静默重启自动恢复」。
  - **诚实边界**：不在本机重启真实 Mac、不替用户改动真实 macOS 系统 TCC 权限、不触碰日用 Crewden/Chrome 或 `/tmp/nano-936-real-v2/`。真实系统授权与重启后全真桌面任务最终由 J 在隔离新版 `Crewden.app` 中亲手体验确认。
