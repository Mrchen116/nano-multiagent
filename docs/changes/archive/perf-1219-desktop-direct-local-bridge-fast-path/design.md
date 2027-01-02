# Design: `perf-1219-desktop-direct-local-bridge-fast-path`

## Architecture Overview

This change introduces a **thin, contract-generated cross-platform IPC fast-path** in the Desktop Rust host (`apps/desktop/src/host_server/local_bridge.rs`) that calls the running Node daemon's `LocalNodeBridge` directly over Unix Domain Socket (macOS) or Named Pipe (Windows) for online hot-state operations, while keeping `apps/node` as the single source of truth for all validation, persistence, and projection logic and falling back cleanly to `local-admin` CLI for offline, lifecycle, restart, or older-daemon cases.

```mermaid
flowchart LR
  UI["Desktop WebView UI"] --> HTTP["Rust Axum Host (macOS + Windows)"]
  HTTP -->|"Online hot-state fast-path\n(0 node.exe / 0 GatewayHost.exe)"| Bridge["local_bridge.rs\nUnixStream / NamedPipe"]
  Bridge -->|"JSON-line IPC\n(generated_desktop_local.rs)"| Node["Running apps/node Daemon\nLocalNodeBridge (Single Truth)"]
  HTTP -->|"Offline / env restart / Unreachable /\nolder daemon fallback"| CLI["local-admin CLI\n(existing path)"]
```

### Core Design Invariants

1. **Zero Business Logic Duplication**:
   - Rust never parses `config.yaml`, merges `gateway.environment`, redacts proxy credentials, validates `tool_approval_model` / `worker_runtimes`, or probes worker binaries.
   - All of these stay exclusively in `apps/node` (`LocalNodeBridge` handlers in `apps/node/src/local-node-service.ts` + `apps/node/src/local-admin.ts` helpers).
2. **macOS + Windows 100% Shared Code Path**:
   - Transport abstraction `connect_local_bridge_ipc` in `apps/desktop/src/host_server/local_bridge.rs` already unifies `tokio::net::UnixStream` (`#[cfg(unix)]`) and `tokio::net::windows::named_pipe` (`#[cfg(windows)]`) into `(BoxedIpcRead, BoxedIpcWrite)`.
   - All new request/reply helpers and HTTP handler fast-paths are platform-independent Rust code (only reusing existing `get_desktop_login_autostart` merge semantics from `local_node.rs`).
3. **Explicit 4-State Bridge Outcome (`Ok` / `BusinessError` / `Timeout` / `Unreachable`)**:
   - `Ok(Value)`: Reply matches request `id` and passes generated `LocalBridgeReply::<Variant>.valid(&parsed)`.
   - `Error { status, code, message }`: Reply matches `LocalBridgeReply::Failure` (mapped to HTTP 403/404/409/422/500).
     - Special control codes `restart_required`, `unknown_method`, `unsupported`, and `invalid_params` (older daemon compatibility or env changed) trigger clean CLI fallback (`FallbackToCli`).
   - `Timeout`: Socket stayed open past deadline -> returns structured `504` (`runtime_settings_bridge_timeout` or `acp_worker_bridge_timeout` or `local_node_bridge_timeout`), **never** silently triggering a full service restart or disk overwrite.
   - `Unreachable`: Pipe/socket absent, connection refused, or premature EOF -> transparently falls back to existing `local-admin` CLI (which handles stopped nodes, offline edits, `503 local_node_bridge_unavailable` when live for ACP, or restart-with-rollback).
4. **No Desktop Shell Protocol Bump**:
   - External HTTP routes (`desktop-http.ts`), query params, response schemas, and `desktopBootPayload` are completely unchanged.

---

## Detailed Design

### 1. Contract Promotion (`packages/product-contracts/src/desktop-local-wire.ts` & `apps/desktop/src/generated_desktop_local.rs`)

Promote the existing admin bridge methods from `nodeAdminBridgeRequests` to `desktopBridgeRequests` (preserving `localBridgeRequests = { ...desktopBridgeRequests, ...nodeAdminBridgeRequests }` for all TS consumers) and add `inspect`:

| Method Key | Wire `method` | Request Fields | Reply Shape (`desktopBridgeReplies`) |
|---|---|---|---|
| `inspect` (new) | `local.inspect` | `{ ownerId: str.min(1), logQuery?: str }` | `{ id, ok: true, result: inspect }` |
| `updateRuntimeSettings` (promoted) | `local.runtime_settings.update` | `{ ownerId: str, worker_runtimes?: runtimes, tool_approval_model?: str \| null, environment?: environment }` | `{ id, ok: true, result: { worker_runtimes: catalog, tool_approval_model: str \| null, guardrail? } }` |
| `refreshWorkers` (promoted) | `local.workers.refresh` | `{ ownerId: str }` | `{ id, ok: true, result: { worker_runtimes: catalog, workers?: worker[] } }` |
| `probeAcpWorker` (promoted) | `local.acp_workers.probe` | `{ ownerId: str, ...customAcpWorkerProbeInputSchema }` | `{ id, ok: true, result: { probe: customAcpWorkerProbeResultSchema } }` |
| `upsertAcpWorker` (promoted) | `local.acp_workers.upsert` | `{ ownerId: str, ...acpWorkerUpsert }` | `{ id, ok: true, result: { worker_runtimes: catalog, catalog_item, workers?: worker[] } }` |
| `deleteAcpWorker` (promoted) | `local.acp_workers.delete` | `{ ownerId: str, runtime_id }` | `{ id, ok: true, result: { worker_runtimes: catalog, workers?: worker[] } }` |

Notes:
- Optional fields (`environment` on request; `workers` on replies) preserve strict backward compatibility with older Node daemons and existing `local-admin.ts` bridge callers.
- Re-run `scripts/generate-desktop-http.ts` to regenerate `apps/desktop/src/generated_desktop_local.rs`.

### 2. Node Daemon `LocalNodeBridge` Enhancements (`apps/node/src/`)

#### 2.1 `apps/node/src/local-bridge.ts`
- Add `inspect?: (input: { logQuery?: string }) => Promise<DesktopLocalInspectResponse>` to `LocalNodeBridgeOptions`.
- Handle `local.inspect`: verify `msg.ownerId === this.options.ownerId()`, invoke `this.options.inspect({ logQuery: msg.logQuery })`, and reply with `localBridgeReply('inspect', { id: rpcId, ok: true, result })`.
- Forward optional `environment` in `local.runtime_settings.update` to `this.options.updateRuntimeSettings(patch)`.
- Keep `LocalNodeBridgeOptions.refreshWorkers` backward-compatible via union return type `() => Promise<WorkerRuntimeCatalogItem[] | { worker_runtimes: WorkerRuntimeCatalogItem[]; workers?: DesktopWorkerProbeItem[] }>` (normalizing bare arrays in `local-bridge.ts` so existing fixtures/tests such as `apps/desktop/tests/local-wire-fixture.mjs` and `apps/node/tests/worker-models-bridge.test.ts` keep passing untouched). Likewise allow optional `workers?: DesktopWorkerProbeItem[]` on `upsertAcpWorker` and `deleteAcpWorker` replies.
- Update `apps/im-server/tests/desktop-local-inventory.test.ts` to mutate a method that remains in `nodeAdminBridgeRequests` (e.g., `workerSnapshot` or `diagnostics`) since `refreshWorkers` is promoted to `desktopBridgeRequests`.

#### 2.2 `apps/node/src/local-node-service.ts`
- **Coordination with `bugfix-1218` (PR #1007)**: `perf-1219` is branched from `origin/develop` (`d5cb2300c`) and has zero git merge conflicts with `bugfix-1218`. Full `<100 ms` `PUT /desktop/v1/local-node/config` SLA under cold probes or slow partitions is realized when combined with `bugfix-1218`'s non-blocking `applyNodeRuntimeSettings` (already on PR #1007 targeting `develop`).
- **`inspect` handler in `local-node-service.ts`**:
  - Checks `existsSync(desktopActiveFilePath(configPath))`; if false, throws `{ error_code: 'not_desktop_managed' }` so Rust falls back to CLI (`takeover_available`).
  - Reads `.gateway-state.json` via `gatewayState(configPath)` (fast local JSON read, no `GatewayHost.exe birth` spawn since the daemon itself is alive with `pid: process.pid`):
    - Verifies `rawState` ownership: if `rawState` exists and (`rawState.pid !== process.pid` or canonical `rawState.config_path` does not match canonical `configPath`, case-insensitive on Windows), throws `{ error_code: 'state_mismatch' }` so Rust falls back to `LocalAdminCommand::Inspect` CLI for full `inspectGatewayStateConflict` reporting.
    - Uses `ready: rawState ? Boolean(rawState.ready) : !options.stopping()` matching `inspectConfiguredLocalNode`.
  - **Out-of-band `autostart` / `scheduled_at_login` consistency (zero stale flips)**:
    - Because `POST /desktop/v1/local-node/lifecycle` (`action: "autostart"`) mutates `gateway.autostart` on disk and updates the Windows Scheduled Task in a separate `local-admin` process, `local.inspect` checks `stat(configPath).mtimeMs` (<0.2 ms).
    - Whenever `configPath` mtime changed since the daemon's last observed mtime (or on first inspect), the daemon re-reads `gateway.autostart` from `config.yaml` (syncing `configuration.value.gateway.autostart` so subsequent `persistRuntimeSettings` writes cannot clobber out-of-band autostart edits) **and** immediately invalidates the Windows `scheduled_at_login` cache.
    - On Windows (`process.platform === 'win32'`), `scheduled_at_login` (`manageGateway(configPath, config, 'autostart-status')`) is warmed asynchronously at daemon startup and cached with a 60s TTL; if `local.inspect` arrives while the cache is cold or was invalidated by a `config.yaml` mtime change, it **awaits** the single-flight refresh rather than returning a synthetic `false` (after which steady-state 10s polls and hot config saves hit warm cache with 0 `GatewayHost.exe` spawns).
  - **Zero-spawn Chrome status SWR cache for `inspectDailyBrowserStatus`**:
    - `inspectDailyBrowserStatus` spawns `powershell.exe` on Windows (500–1,500 ms) or `ps`/`pgrep` on macOS when probing whether Chrome is running.
    - `local-node-service.ts` maintains a daemon-side SWR cache for `chromeRunning` (20s TTL, warmed asynchronously on daemon startup and refreshed in the background on expiry, skipped when Chrome is not installed) and passes `{ chromeRunning }` via `BrowserPairingDeps` into `inspectDailyBrowserStatus` inside `local.inspect`—so local pairing JSON files (`browserPairingFile`, profile `manifest.json`) are always read freshly on disk while 10s polls and hot config saves spawn **zero** `powershell.exe`/`ps` processes. (`POST /desktop/v1/local-node/browser` keeps probing fresh without cache.)
  - **Non-blocking `workers` projection**:
    - Uses `workerModelCatalog.cachedSnapshot()` (non-blocking; if warm, annotates against pure-`fs.stat` `probeDesktopWorkers(workerPath, acpLaunches)`; if cold, builds from `probeDesktopWorkers` + `readWorkerModelsCache` without blocking on 5s CLI auth probes).
  - Reads `readLogTail(configPath, logQuery)` (~1–2 ms) and in-memory `diagnostics()`, `activeProductTasks()`, `configuration.guardrailStatus()`, `extractDesktopProxySettings(config.gateway?.environment)` — returning the exact `DesktopLocalInspectResponse` shape in **~5–20 ms**.
- **`environment` diff guard in `updateRuntimeSettings` (`local-node-service.ts`)**:
  - When `patch.environment !== undefined`:
    - Runs `mergeDesktopEnvironment(config.gateway?.environment, undefined, patch.environment)` (which validates key/value syntax and preserves `DESKTOP_PROXY_MANAGED_KEYS` + `NANO_OWNER_CONFIG_ROOT` verbatim; invalid env throws `error_code: 'invalid_env_var'` -> HTTP 422).
    - Compares against `config.gateway?.environment` via `sameEnvironment`.
    - If any non-proxy environment key changed, throws `{ error_code: 'restart_required' }` so Rust immediately hands off to `LocalAdminCommand::Config` (active-task confirmation + restart + rollback).
    - Otherwise syncs any out-of-band `gateway.autostart` mtime edit first and invokes `applyNodeRuntimeSettings({ worker_runtimes, tool_approval_model })` directly!
- **Annotated `workers` on `refreshWorkers` / `upsertAcpWorker` / `deleteAcpWorker`**:
  - After obtaining `worker_runtimes` from `refreshWorkerCatalogAndBroadcast` / `applyNodeAcpWorkerUpsert` / `applyNodeAcpWorkerDelete`, runs fast pure-`fs.stat` `probeDesktopWorkers(workerPath, await configuration.resolveAcpWorkerLaunchConfigs())` and includes `workers: annotateRestartRequiredWorkers(worker_runtimes, localProbes)` in the bridge reply.

### 3. Rust Desktop Host Fast-Path (`apps/desktop/src/host_server/`)

#### 3.1 `apps/desktop/src/host_server/local_bridge.rs`
- Add `pub(super) enum LocalBridgeCallOutcome`:
  - `Ok(Value)` — extracted `reply["result"]`
  - `Error { status: u16, code: String, message: String }`
  - `Timeout`
  - `Unreachable`
- Explicit `map_local_bridge_error_status(code: &str) -> u16`:
  - `403`: `"foreign_owner"`
  - `404`: `"acp_worker_not_found"`
  - `409`: `"node_updating" | "node_busy" | "cannot_delete_last_enabled_runtime" | "acp_worker_in_use_by_main_agent"`
  - `422`: `"invalid_env_var" | "invalid_worker_runtimes" | "unregistered_approval_model" | "invalid_node_runtime_settings" | "invalid_acp_worker" | "acp_worker_probe_failed"`
  - default: `500`
- Note on `valid_local_bridge_reply`: `generated_desktop_local::valid_local_bridge_reply` classifies untyped `{ id, ok: true, result }` frames as `Ping` and is strictly for streaming loops (`trajectory.rs`, `work.rs`). All 6 RPC helpers validate their exact expected variant via `LocalBridgeReply::<Variant>.valid(&parsed)` (plus `LocalBridgeReply::Failure.valid(&parsed)`), and a comment in `scripts/render-desktop-local.ts` documents this boundary.
- Add 6 concise typed wrappers, each calling `write_local_bridge(&mut writer, LocalBridgeMethod::<Variant>, ...)` directly (satisfying `scripts/contract-inventory/native.ts` static analysis with zero scanner changes):
  - `inspect_local_bridge(endpoint, owner_id, log_query, timeout)`
  - `update_runtime_settings_local_bridge(endpoint, owner_id, worker_runtimes, tool_approval_model, environment, timeout)`
  - `refresh_workers_local_bridge(endpoint, owner_id, timeout)`
  - `probe_acp_worker_local_bridge(endpoint, owner_id, body, timeout)`
  - `upsert_acp_worker_local_bridge(endpoint, owner_id, body, timeout)`
  - `delete_acp_worker_local_bridge(endpoint, owner_id, body, timeout)`
- Helper `resolve_workspace_config_path(paths, storage_key) -> Option<PathBuf>` delegating to `paths.connection_config_path(storage_key)` (which already handles Solo, LAN, legacy LAN, remote, and `legacy_connections` identically to `local_node.rs`), and deriving `.desktop-active.json` via `config_path.parent()?.join(".desktop-active.json")`.
- Helper `apply_desktop_autostart_flag(paths, body: &mut Value)` extracting the exact `scheduled_at_login` + `get_desktop_login_autostart(paths)` merge from `local_node.rs:602-607` (invoked **only** on bridge-originated inspect bodies; never double-applied when falling back to `run_local_admin_sync` which already merges and strips `scheduled_at_login`).

#### 3.2 `apps/desktop/src/host_server/node_lifecycle.rs` (`handle_local_config`)
Inside `change_local_node` (holding `node_lifecycle_lock` on a `spawn_blocking` thread; `Handle::current().block_on(...)` drives the async IPC cleanly without ever holding `std::sync::MutexGuard` across `.await`; unit tests exercise it via async `.await` or `#[tokio::test(flavor = "multi_thread", worker_threads = 2)]`):
1. Validate input up front: `if !LocalAdminCommand::Config.valid_input(&body) { return Err("Invalid local-admin Config request".into()); }` (matching `run_local_admin_sync` semantics so malformed payloads or missing `environment` are never accepted by the fast-path).
2. Gate fast-path on `body.get("proxy").is_none() && body.get("environment").is_some() && body.get("worker_runtimes").is_some()` (legacy payloads sending only `worker_runtime` fall back cleanly to CLI!) and `config_path.is_file() && desktop_active_path.is_file()`:
   - Execute `update_runtime_settings_local_bridge(&endpoint, &owner_id, worker_runtimes, tool_approval_model, environment, Duration::from_secs(20))`:
     - `Ok(_)` -> immediately call `inspect_local_bridge(&endpoint, &owner_id, None, Duration::from_secs(5))`:
       - If `Ok(mut inspect_body)` and `LocalAdminCommand::Inspect.valid_output(&inspect_body)`: apply `apply_desktop_autostart_flag(&state.paths, &mut inspect_body)`, set `inspect_body["restarted"] = json!(false)`, and return `Ok(LocalAdminResult { status: 200, ok: true, body: inspect_body })`!
       - If bridge inspect unexpectedly fails/unreachable after a successful update, fall back to `LocalAdminCommand::Inspect` CLI (stamping `restarted: false`, without calling `apply_desktop_autostart_flag` a second time).
     - `Error { code, .. }` if `matches!(code.as_str(), "restart_required" | "unknown_method" | "unsupported" | "invalid_params")` -> fall through to `LocalAdminCommand::Config` + `LocalAdminCommand::Inspect`.
     - `Error { status, code, message }` -> return `Ok(LocalAdminResult { status, ok: false, body: json!({ "code": code, "detail": message }) })`.
     - `Timeout` -> return `Ok(LocalAdminResult { status: 504, ok: false, body: json!({ "code": "runtime_settings_bridge_timeout", "detail": "本机节点热更新设置超时，未重启本机服务，请稍候刷新状态或重试" }) })`.
     - `Unreachable` -> fall through to `LocalAdminCommand::Config` + `LocalAdminCommand::Inspect`.
3. Otherwise -> existing `LocalAdminCommand::Config` + `LocalAdminCommand::Inspect` runs unchanged.

#### 3.3 `apps/desktop/src/host_server/node_admin.rs`
- **`handle_local_inspect`**:
  - Check `context_epoch == epoch` first; resolve `config_path` and verify `config_path.is_file() && desktop_active_path.is_file()` -> call `inspect_local_bridge(&endpoint, &owner_id, log_query.as_deref(), Duration::from_secs(3))`.
  - If `Ok(mut inspect_body)` and `LocalAdminCommand::Inspect.valid_output(&inspect_body)`:
    - Re-check `context_epoch == epoch`; if changed, return `409 Conflict` directly (never falling back to CLI!).
    - Call `apply_desktop_autostart_flag(&state.paths, &mut inspect_body)` and return `200 OK` immediately (zero `node.exe`, `GatewayHost.exe`, or `powershell.exe` spawns!).
  - Otherwise (including `foreign_owner`, `not_desktop_managed`, `state_mismatch`, `unknown_method`, `unsupported`, `Timeout`, or `Unreachable`): fall through to existing `LocalAdminCommand::Inspect` CLI (preserving `200 OK { ownership: "foreign_owner", node_name }` and `state_conflict` reporting).
- **`handle_local_refresh_workers`**:
  - When `config_path.is_file()`, call `refresh_workers_local_bridge(&endpoint, &owner_id, Duration::from_secs(20))`:
    - `Ok(res)` containing `workers` array -> return `{ worker_runtimes, workers, delegated_to_daemon: true }` directly;
    - `Error { code, .. }` if `matches!(code.as_str(), "unknown_method" | "unsupported" | "invalid_params")` -> fall back to CLI;
    - `Error { status, code, message }` -> return error directly;
    - `Timeout` -> return `504 local_node_bridge_timeout` directly (do NOT stack another 18s bridge wait + 45s CLI budget);
    - `Unreachable` -> fall back to `LocalAdminCommand::RefreshWorkers` CLI.
- **`handle_local_probe_acp_worker` / `handle_local_upsert_acp_worker` / `handle_local_delete_acp_worker`**:
  - Validate input against `LocalAdminCommand::AcpWorker*.valid_input(&body)` first.
  - When `config_path.is_file()`, call corresponding `*_acp_worker_local_bridge` with 40s timeout (10s for delete):
    - `Ok(res)` (with `workers` present for upsert/delete) -> return `{ ..., delegated_to_daemon: true }` directly;
    - `Error { code, .. }` if `matches!(code.as_str(), "unknown_method" | "unsupported" | "invalid_params")` -> fall back to CLI;
    - `Error { status, code, message }` -> return error directly;
    - `Timeout` -> return `504 acp_worker_bridge_timeout` directly (matching `desktop-client.md` contract without falling back to disk!);
    - `Unreachable` -> fall back to existing `LocalAdminCommand::AcpWorker*` CLI (which checks live `.gateway-state.json` and returns `503 local_node_bridge_unavailable` if live, or executes offline disk mode if stopped).

---

## 五端对齐矩阵

| 平台名称 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 浏览器端 Web IM 不存在本地 Desktop Rust 宿主与本机守护进程桥接（本地节点设置路由 `/desktop/v1/local-node/*` 为 Desktop 独占）。 |
| `Desktop (macOS)` | `native-sync` | 与 Windows 共用 `apps/desktop/src/host_server/local_bridge.rs` 以上的全部快路径逻辑；底层走既有 `UnixStream` 传输，通过 Rust 跨平台单测与契约校验保障。 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共用同一套 Rust 快路径；底层走既有 `NamedPipe` 传输，通过本机 Windows `cargo test`、后端 Vitest 与真机实测端到端延迟验证。 |
| `iOS` | `platform-exempt` | 原生 SwiftUI 移动端不运行本机节点或 Desktop 宿主本地桥接，无协议与交互变化。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 的 `LocalNodeBridge` 新增 `local.inspect`、支持 `updateRuntimeSettings` 的 `environment` 变更判定并返回 `workers` 投影，跨三系统共用同一实现；Linux 无头节点保持向后兼容。 |

## 本次审查安排

| 阶段 | 能力 / 角色 | 范围与关注点 |
|---|---|---|
| 设计审查 | Independent Design Reviewer | 核查单点真相源边界、macOS/Windows 共享传输、锁安全（禁止跨 `.await` 持 `std::sync::Mutex`）、旧版守护进程回退、ACP/Config 504/503 契约与 `contract-inventory` 兼容性 |
| 实现审查 | Independent Code Reviewer | 核查 Rust 跨平台编译与 `cargo test`、Node Vitest、`pnpm inventory:contracts`、源码体量门禁与 Windows 真机端到端耗时实测 |
| 专项审查 | 无需 `frontend-experience-review`、无需 `product-journey-review`、无需 `agent-context-review` | 无前端页面、交互流程、产品旅程或随包 Skill/Prompt 改动 |
