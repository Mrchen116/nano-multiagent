# Design Review: `perf-1219-desktop-direct-local-bridge-fast-path`

- **Change Unit**: `perf-1219-desktop-direct-local-bridge-fast-path`
- **Reviewer**: Independent Design Reviewer (`b0ba5e46-8a09-4fc2-84d0-60dfd9275ec9`)

## Round 1

### Verdict: Changes Requested

1. **[High]** `local.inspect` would return stale `autostart` / Windows `scheduled_at_login` after out-of-band `autostart-on`/`autostart-off` CLI updates, and returning synthetic `false` on cold cache miss could hide a standalone Scheduled Task.
2. **[High]** Calling `inspectDailyBrowserStatus(...)` synchronously inside `local.inspect` spawns `powershell.exe` on Windows (500–1,500 ms) or `ps`/`pgrep` on macOS on every poll and config save, defeating the `<50 ms` / zero-spawn goal and risking 2s timeout fallback.
3. **[High]** `handle_local_config` fast-path bypassed `LocalAdminCommand::Config.valid_input(&body)` and could drop legacy `worker_runtime`-only payloads.
4. **[High]** Promoting `refreshWorkers` to `desktopBridgeRequests` breaks `apps/im-server/tests/desktop-local-inventory.test.ts:34-35`, and narrowing `LocalNodeBridgeOptions.refreshWorkers` return type breaks existing fixtures (`local-wire-fixture.mjs`, `worker-models-bridge.test.ts`).
5. **[Medium]** `local.inspect` skipped `.gateway-state.json` PID / canonical `config_path` ownership checks (`state_conflict` / `gateway_config_mismatch`) and differed on `ready` semantics.
6. **[Medium]** Missing `504` `Timeout` handling on `handle_local_refresh_workers`, unspecified `map_local_bridge_error_status` table, `foreign_owner` CLI fallback and `context_epoch` 409 nuance on `handle_local_inspect`, avoiding double `apply_desktop_autostart_flag` on CLI fallback, and documenting `valid_local_bridge_reply` streaming-only scope.
7. **[Low]** Document `bugfix-1218` dependency for full `<100 ms` SLA under cold probes/slow partitions, and note Tokio `multi_thread` / async `.await` requirement for Rust unit tests driving `Handle::current().block_on`.

## Round 2

### Verdict: Approved

All 7 Round 1 findings are cleanly and accurately resolved in `docs/changes/perf-1219-desktop-direct-local-bridge-fast-path/design.md`. No blocking design issues remain.

### Implementation Note (Non-Blocking)
- Refresh `lastConfigMtimeMs` after daemon-initiated `config.yaml` writes (`applyNodeRuntimeSettings`, `applyNodeAcpWorkerUpsert`, `applyNodeAcpWorkerDelete`) so the immediate follow-up `local.inspect` after `update_runtime_settings` does not self-invalidate the Windows `scheduled_at_login` cache and spawn `GatewayHost.exe autostart-status`.
