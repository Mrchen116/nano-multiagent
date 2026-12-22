# bugfix-1084 修复本地节点 `.gateway-state.json` 路径失配导致的静默启动失败与界面无提示

## 原始报告与确认决策

- 目标问题（问题 #11）：本地节点 `.gateway-state.json` 中的 `config_path` 与当前配置路径不一致时，旧死进程残留永远无法自愈，且活进程冲突在检查接口和桌面端界面中被静默掩盖，用户只看到“已停止”而无任何可操作提示。
- 已与用户对齐的设计方案：
  1. **死进程状态文件自动安全自愈**：在 `apps/node/src/lifecycle.ts`（`ownedState` / `manageGateway`）检查 `.gateway-state.json` 路径失配时，复用 PID + `processBirth` 活体校验（严防 PID 复用误判）；若旧进程已死亡/不存在，安全清理陈旧 `.gateway-state.json` 并记清晰日志后继续正常启动/接管；若旧进程仍在运行（或缺少 `process_start` 无法证明已退出）且属于另一份配置，严禁发信号或误杀，继续安全拒绝并返回结构化错误码 `gateway_config_mismatch`。
  2. **活进程冲突向 UI 透出明确中文可操作报错**：将受管节点后台监督失败（含配置失配等持久错误）以及 `inspectConfiguredLocalNode` 检出的活进程配置冲突，通过 `HostSharedState` → `/desktop/v1/context` / `/desktop/v1/local-node/inspect` + `ui_bridge.notify_host_context_updated()` 暴露给前端节点管理界面；前端以清晰中文提示冲突与可操作指引，不再只显示“已停止”或弹出原始英文 stderr 堆栈；冲突解除/启动成功后自动清除错误态。

## 现象 / 复现

1. 在某个连接目录的 `.gateway-state.json` 中写入另一份 `config_path`：
   - 若记录的 PID 已退出（或已被 OS 复用到不同 `process_start` 的进程），执行节点启动或监督检查时仍直接抛出 `"Gateway state belongs to another config; refusing to signal it"`，永远无法清理残留文件并恢复启动。
   - 若记录的 PID 仍存活且属于另一份配置，`/desktop/v1/local-node/inspect` 仅返回 `ownership: "managed_stopped"`，桌面端后台监督仅写 WARN 日志并做 30s→300s 退避，界面完全无冲突提示；手动点击「启动」仅展示原始英文错误。

## 根因

1. `apps/node/src/lifecycle.ts:117-123`（`ownedState`）：在检查 `state.config_path !== config` 时直接抛错，早于清理陈旧状态文件的逻辑（`:816`、`:849` 早于 `:870`），未先校验旧 PID 是否仍在运行。
2. `apps/node/src/local-admin.ts:928-988`（`inspectConfiguredLocalNode`）：只读取 `gatewayState()` 并对比 `processBirth`，未校验 `config_path` 归属，导致活进程配置失配被伪装成 `ownership: "managed_stopped"`。
3. `apps/desktop/src/lib.rs:260-287, 467-489`（`spawn_managed_node_supervisor`）：虽然已对 `"Gateway state belongs to another config"` 做了 30s→300s 指数退避与 WARN 日志去重，但错误仅保存在线程私有 `slots` 和 `host_log` 中，未写入 `HostSharedState`、未暴露到 `/desktop/v1/context`、也未调用 `ui_bridge.notify_host_context_updated()`。

## 多端说明

Platform-Parity-Exempt: 本次修复覆盖受影响的 Node（macOS/Windows/Linux 共享 `apps/node/src/lifecycle.ts` 与 `local-admin.ts`）、Desktop（macOS/Windows 共享 `apps/desktop/src/lib.rs`、`host_server.rs`、`local_node.rs`）及 Desktop 内嵌前端（`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`），并同步更新对应共享线契约（`packages/product-contracts/src/desktop-local-wire.ts`、`desktop-http.ts`）；纯 Web 浏览器端无受管本地节点生命周期管理，原生 iOS 客户端不托管本地 Node 进程且不读取 `.gateway-state.json`，故无需 iOS 或纯 Web 页面改动。

## 修复

1. **共享契约（`packages/product-contracts/` + 自动生成校验器）**：
   - `desktop-local-wire.ts`：为 `inspect` 增加可选字段 `state_conflict: { code, message, config_path? }` 并导出 `DesktopLocalStateConflict`，覆盖 `localAdminCommands` 的 `inspect` / `supervise` 以及 `desktop-http.ts` 中复用 `inspect` 的 `localInspect` / `localLifecycle` / `localConfig` 响应校验。
   - `desktop-http.ts`：为 `GET /desktop/v1/context` 增加可选可空字段 `local_node_error: { code, message, config_path? } | null` 并导出 `DesktopLocalNodeError`。
   - 运行 `scripts/generate-desktop-http.ts` 同步 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`（`GeneratedWKBridge.swift` 无变动）。
2. **Node 运行时与管理接口（`apps/node/`）**：
   - `src/lifecycle.ts`：导出 `GATEWAY_CONFIG_MISMATCH_CODE`、`GATEWAY_CONFIG_MISMATCH_MESSAGE`、`GatewayConfigMismatchError` 与只读分类函数 `inspectGatewayStateConflict()`（对 `configPath` 与 `state.config_path` 均做 `realpath` 归一，避免 macOS `/var -> /private/var` 等系统软链误报失配）。路径失配时先复用 Windows boot filetime + `processBirth(pid)` 活体校验：PID 不存在、属于上一轮 Windows 启动、或记录了非空 `process_start` 且与当前活 PID birth 不同（PID 已复用）时判为 `dead_mismatch`；活 PID 且 birth 匹配或缺失 `process_start`（不可证实已退出）时 fail closed 判为 `live_mismatch`。`ownedState()` 仅在持 `.gateway-lifecycle.lock` 的变更路径（`stop`/`restart`/`start`/`ensure-started`）传 `{ cleanupStaleMismatch: true }` 安全删除陈旧 `.gateway-state.json` 并输出明确 stderr 日志；`status`、`autostart-off`、`waitForStartup` 与 `stopForDesktopExit` 保持只读/不删文件。
   - `src/local-admin.ts`：`inspectConfiguredLocalNode` 改用 `inspectGatewayStateConflict(config.path)`，`dead_mismatch` 不泄露旧外配置 release 元数据且不报冲突，`live_mismatch` 在 `inspect` 与 `supervisionOnly` 中均返回 `state_conflict`（含 `code: 'gateway_config_mismatch'` 与 `config_path`）；`controlLocalNodeLifecycle` 捕获 `GatewayConfigMismatchError` 并转为 HTTP 409 `LocalAdminHttpError('gateway_config_mismatch', ..., { config_path })`。
3. **Desktop Rust 宿主（`apps/desktop/`）**：
   - `src/local_node.rs`：将 `local-admin` 失败 JSON 中的可选 `config_path` 透传到 `LocalAdminResult.body`。
   - `src/host_server.rs`：在 `HostSharedState` 中增加按 `storage_key` 隔离的 `node_supervision_errors` 与 `set_node_supervision_error` / `clear_node_supervision_error`（仅状态实际变化且命中当前活动 `storage_key` 时触发 `ui_bridge.notify_host_context_updated()`，释放写锁后再读活动配置与通知，避免锁序风险）；`build_context_payload` 仅输出当前活动 `storage_key` 的 `local_node_error`；`handle_local_lifecycle` 在 `gateway_config_mismatch` 时写入错误、在 `start`/`restart`/`stop` 成功后清除错误，`handle_local_connect` 成功后也清除错误。
   - `src/lib.rs`：新增结构化 `SupervisionFailure`、`apply_supervision_failure`、`apply_supervision_success`；`supervise_node` 同时识别 `inspect.body["state_conflict"]` 与失败响应的 `code`/`detail`/`config_path`（修复原本对 `detail` 调用 `.to_string()` 带引号的问题）；后台监督保持 30s→300s 指数退避与 WARN 日志去重，同时在状态变化时写入/清除 `HostSharedState`（含退出登录、切换账号与启动升级回滚分支）。
4. **前端节点管理界面（`src/IM/frontend/`）**：
   - `src/desktop/desktop-local-computer-card.tsx`：订阅 `desktopWindowEvents.context` 拉取 `/desktop/v1/context` 的 `local_node_error`（带序列号与 `storage_key` 隔离）并失效 `["desktop", "local-node", userId]`；综合 `inspect.state_conflict` 与 `contextError`（`running === true` 时自动清零），状态徽章从「已停止运行」升级为「配置冲突 · 无法启动」/「启动异常」，并渲染清晰的中文可操作告警卡片（提示“检测到另一份配置的本地节点仍在运行，无法启动当前配置节点”、先停止旧节点或检查 `.gateway-state.json` 及冲突配置路径）；同时对手动点击「启动」的 `gateway_config_mismatch` 与通用错误做中文化与首行脱敏，避免重复告警和原始英文 stderr 堆栈泄露。
5. **当前规格同步（`docs/specs/gateway/service-lifecycle.md`）**：
   - 更新 `stop 只向已证明的进程实例发信号` 条款，明确死进程/PID 复用失配在持锁变更操作中的安全自愈与活进程/缺 birth 失配的 fail-closed 保护。

## 本次审查安排

- 独立 `change-code-review`（只读 `research` subagent）：审查 `origin/develop...HEAD` 完整 diff、PID 活体/复用校验与 fail-closed 安全边界、契约生成产物、Desktop Rust 状态并发与通知语义、前端展示与错误清除逻辑、以及三端新增回归单测；并核对 `docs/specs/gateway/service-lifecycle.md` 当前规格。

## 验证

- **契约生成与类型检查**：
  - `./node_modules/.bin/tsx scripts/generate-desktop-http.ts --check` 通过。
  - `./node_modules/.bin/tsc -p packages/product-contracts/type-tests` 与 `apps/node` build/typecheck 通过。
  - `packages/product-contracts/tests/desktop-local.test.ts`：10/10 通过。
- **Node 侧单测**：
  - `apps/node/tests/desktop-local-admin.test.ts`：11/11 通过（含新增用例 `exposes live foreign config conflict from inspect and lifecycle while hiding dead stale mismatch`，以及 macOS `/var -> /private/var` 软链下的既有 `Desktop broker overrides...` 回归通过）。
  - `apps/node/tests/lifecycle.test.ts`：新增 `self-heals stale foreign .gateway-state.json for dead or reused PIDs while refusing live foreign configs` 通过（1/1，验证只读 `status` 不删文件、`stop` 清理并记日志、真实 `apps/node/lib/cli.js start` 自愈启动、PID 复用清理且不向无关活进程发信号、活外配置与缺 `process_start` 拒绝信号并保留状态文件）；另已跑通 `reads login registration`、`acknowledges a repeated Desktop bind`、`manages one real node`（3/3）。
- **Desktop Rust 单测**：
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib supervision_`：2/2 通过（含既有退避去重用例，及新增 `supervision_config_mismatch_exposes_to_context_dedupes_notify_and_clears_on_recovery` 验证 `HostSharedState` → `/desktop/v1/context` 暴露、重复错误不重复发通知、跨 `storage_key` 隔离与恢复自动清除）。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib enforces_deep_link_confirmation`：1/1 通过。
- **Frontend 单测**：
  - `src/IM/frontend` 下 `vitest run src/desktop/desktop-local-computer-card.test.tsx src/desktop/desktop-client.test.tsx src/desktop/desktop-workspace-offline-ux.test.tsx`：3 个文件 22/22 通过（含新增 `desktop-local-computer-card.test.tsx` 3 个用例覆盖 `inspect.state_conflict` 中文告警、`context.local_node_error` 透出与恢复自动清除、手动启动 HTTP 409 中文指引）。
  - 限制记录：工作区复用了主仓现有 `src/IM/frontend/node_modules`，其中缺少最新 `develop` 依赖 `@xterm/*`，导致全量 `tsc -b` 仅在无关文件 `sidebar-terminal-runtime.ts` 报 11 条缺失模块错误；本单修改与新增文件无 TS 错误。
