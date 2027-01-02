# perf-1219: Desktop Host Direct `LocalNodeBridge` Fast-Path for Online Local Node Operations

## Motivation

Live Windows timing measurements from `bugfix-1218` revealed that even after fixing the 10s bridge timeout / ~60s restart storm and eliminating unnecessary `ConfigurationInspector` invalidation, **every online local-node settings save and every 10-second settings page poll in Crewden Desktop still incurs multi-second latency on Windows (and hundreds of milliseconds on macOS)**:

- **Measured Windows baseline (`bugfix-1218` clean run)**:
  - `PUT /desktop/v1/local-node/config` (hot-applying `tool_approval_model`): **`3,518 ms`** total (`1,224 ms` for `node.exe cli.js local-admin config` + `2,294 ms` for a second synchronous `node.exe cli.js local-admin inspect`), even though the live Node daemon completes `applyNodeRuntimeSettings` in **<20 ms**.
  - `GET /desktop/v1/local-node` (polled every 10 seconds while Desktop Settings → Nodes is open): **`~2,294 ms` every 10 seconds**, cold-spawning 1 `node.exe` process + 2 `GatewayHost.exe` processes (`birth` + `autostart-status` Task Scheduler query) on every poll.
  - `POST /desktop/v1/local-node/refresh-workers` and `POST /desktop/v1/local-node/acp-workers/{probe,upsert,delete}`: each cold-spawns `node.exe cli.js local-admin ...` + `GatewayHost.exe birth` just to open the exact same `LocalNodeBridge` IPC pipe that the Rust host already connects to directly for trajectory (`trajectory.rs`), work (`work.rs`), LAN moves (`lan.rs`), and pings (`local_bridge.rs`).

## Goals

1. **Cross-platform shared fast-path (macOS + Windows, zero business-logic duplication)**:
   - Reuse the existing cross-platform `connect_local_bridge_ipc` (`UnixStream` on macOS, `NamedPipe` on Windows) and `packages/product-contracts` single-source wire generation (`generated_desktop_local.rs`) so the Rust Desktop host talks directly to the running Node daemon's `LocalNodeBridge` for online hot-state reads and mutations.
   - Keep `apps/node` (`LocalNodeBridge` + `NodeConfiguration`) as the **sole source of truth** for owner checks, YAML/environment validation, proxy redaction, worker catalog projection, and hot-apply persistence—never duplicating Node business logic in Rust.
2. **Sub-100ms hot updates and zero-spawn online polling**:
   - Reduce online `PUT /desktop/v1/local-node/config` (non-env hot updates such as `tool_approval_model` / `worker_runtimes`) on Windows from **~3,500 ms** to **<100 ms** (0 `node.exe` spawns, 0 `GatewayHost.exe` spawns).
   - Reduce online `GET /desktop/v1/local-node` polling on Windows from **~2,300 ms** to **<50 ms** (0 child process spawns per 10s poll).
   - Eliminate the ~1.2s `node.exe` cold-spawn tax on online `refresh-workers` and `acp-workers/{probe,upsert,delete}`.
3. **100% safe fallback and backward compatibility**:
   - Preserve existing `local-admin` CLI paths for stopped/unbound/takeover/foreign-owner nodes, environment/proxy changes requiring restart, lifecycle operations (`start`/`stop`/`restart`/`autostart`/`connect`), and older Node daemons returning `unknown_method`/`unsupported`/`invalid_params`.
   - Preserve exact HTTP API routes, error envelopes, and Desktop Shell Protocol version (no `desktop-shell-protocol.json` bump required).

## Non-Goals

- Changing Web IM, native iOS, or IM Server APIs.
- Rewriting offline config persistence, `manageGateway` restart/rollback, or `GatewayHost.exe` lifecycle management in Rust.
- Migrating `ResolveWorkspace`, `Browser`, or Solo clone flows in this unit (can follow on the same `request_local_bridge` primitive if needed).
