# bugfix-1232: Local Bridge Receipt-Lost Safety & Readback Convergence (R3-01)

## Problem Summary

When saving local node runtime settings (`worker_runtimes` / `tool_approval_model`) or mutating custom ACP workers over the live `LocalNodeBridge` IPC socket/named pipe, the daemon may receive and apply the write to disk before the reply frame is lost (EOF, pipe reset/drop, malformed JSON, mismatched RPC ID, or schema mismatch).

Previously, both Desktop Rust (`apps/desktop/src/host_server/local_bridge.rs`, `node_lifecycle.rs`, `node_admin.rs`) and Node TypeScript (`apps/node/src/local-admin.ts`, `solo-bridge.ts`) collapsed post-write disconnect/parse failures into the same `Unreachable` / `unreachable` / `null` outcome as a genuine pre-connect failure:
- In `handle_local_config` (Desktop Rust) and `updateLocalNodeConfig` (Node TS), `Unreachable` fell through to CLI config write / restart gate, producing either a false `409 active_tasks_running` (even though disk & daemon had already applied the hot update) or an unnecessary Gateway restart when idle.
- In `handle_local_upsert_acp_worker`, `handle_local_delete_acp_worker`, `deleteLocalNodeAcpWorker`, and `solo-bridge.ts`, post-write `Unreachable` fell through to CLI/disk replay, risking duplicate or conflicting mutations.

## Changes

- **Desktop Rust (`apps/desktop/src/host_server/local_bridge.rs`, `node_lifecycle.rs`, `node_admin.rs`)**:
  - Added `LocalBridgeCallOutcome::ReceiptLost` distinct from `LocalBridgeCallOutcome::Unreachable` (reserved strictly for pre-connect failures and local pre-write validation failures) and `LocalBridgeCallOutcome::Timeout`.
  - Unified RPC transport in `call_local_bridge_rpc` and updated `read_local_bridge_rpc_reply` so post-connect write I/O failures, EOF, read errors, malformed JSON, ID mismatches, and schema mismatches return `ReceiptLost`.
  - Added `runtime_settings_converged(&requested_body, &inspect_body)` comparing normalized `worker_runtimes`, `tool_approval_model`, and `environment`.
  - Updated `handle_local_config` on `ReceiptLost` to perform a read-only `inspect_local_bridge` readback: returns `200 OK` with `restarted: false` if converged, or fails closed with `503 runtime_settings_bridge_receipt_lost` without invoking CLI config write or restarting. Genuine `Unreachable` still falls through to CLI config.
  - Updated `handle_local_upsert_acp_worker` and `handle_local_delete_acp_worker` on `ReceiptLost` to fail closed with `503 acp_worker_bridge_receipt_lost` without replaying mutations through CLI, while preserving CLI fallback on genuine `Unreachable`.
- **Node TS (`apps/node/src/local-admin-bridge.ts`, `apps/node/src/local-admin.ts`, `apps/node/src/solo-bridge.ts`)**:
  - Extracted local bridge RPC client helpers into `apps/node/src/local-admin-bridge.ts` (shrinking `local-admin.ts` from 1814 to 1327 lines and `solo-bridge.ts` from 1768 to 1746 lines; re-exporting public symbols from `local-admin.ts` for compatibility).
  - Tracked `writeStarted` in `sendBridgeRpcFrame`: only pre-connect socket errors/closes return `{ kind: 'unreachable' }`; post-write errors, premature close/EOF, malformed JSON, ID mismatches, and schema mismatches return `{ kind: 'receipt_lost', error }` (keeping `timeout` distinct).
  - Added `requestBridgeInspect`, `confirmRuntimeSettingsConverged`, and `applyTeamWorkerRuntimesViaBridge`: on `receipt_lost` in `updateLocalNodeConfig` and `solo-bridge.ts`, performs read-only readback convergence (`local.inspect`, with read-only `NodeConfiguration.read` fallback when `local.inspect` is unsupported/unavailable); returns `{ ok: true, restarted: false, running: true }` when converged, or throws `503 runtime_settings_bridge_receipt_lost` without triggering `409 active_tasks_running`, duplicate disk writes, or Gateway restarts.
  - Upgraded `requestBridgeDeleteAcpWorker` and `requestBridgeUpsertAcpWorker` to return `receipt_lost` distinctly; `deleteLocalNodeAcpWorker` attempts read-only snapshot + config readback convergence on `receipt_lost` or fails closed with `503 acp_worker_bridge_receipt_lost` (never falling through to disk delete); `upsertLocalNodeAcpWorker` fails closed with `503 acp_worker_bridge_receipt_lost`.
- **Regression Tests**:
  - `apps/desktop/src/host_server/tests/local_bridge_receipt_safety.rs` (392 lines): verifies `Unreachable` vs `ReceiptLost` classification, `runtime_settings_converged`, `PUT /desktop/v1/local-node/config` readback convergence (`200 OK`, `restarted: false`, 0 CLI fallback) and fail-closed `503`, ACP upsert/delete fail-closed `503`, and genuine `Unreachable` CLI fallback.
  - `apps/node/tests/local-bridge-receipt-safety.test.ts` (392 lines) and `apps/node/tests/node-runtime-settings.test.ts`: verifies pre-connect `unreachable` vs post-write `receipt_lost`, exact R3-01 reproduction (`active_tasks = 2` converges without `409`; idle converges with `restarted: false` and 0 restarts; unapplied drop fails closed with `503`), `solo-bridge` runtime sync protection, ACP worker upsert/delete receipt safety, and genuine `unreachable` fallback.

## Verification

- `cargo test --manifest-path apps/desktop/Cargo.toml --lib host_server::tests::local_bridge`: PASS (7/7)
- `pnpm --filter @nano/node... build`: PASS
- `pnpm --filter @nano/node typecheck`: PASS
- `pnpm exec vitest run apps/node/tests/local-bridge-receipt-safety.test.ts apps/node/tests/node-runtime-settings.test.ts apps/node/tests/custom-acp-workers.test.ts apps/node/tests/worker-models-bridge.test.ts`: PASS (4/4 files, 26 passed, 1 skipped)
- `pnpm exec vitest run apps/node/tests/local-bridge-inspect.test.ts`: PASS (3/3)
- `python scripts/check_source_size.py`: PASS (0 blocking; `local-admin.ts` 1814 -> 1327, `solo-bridge.ts` 1768 -> 1746)
- `python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1232-local-bridge-receipt-safety`: PASS
- `python scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1232-local-bridge-receipt-safety`: PASS
