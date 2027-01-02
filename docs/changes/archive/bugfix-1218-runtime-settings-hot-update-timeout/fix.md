# bugfix-1218: Runtime Settings Hot-Update Timeout, Blocking Partition Fan-Out, and Fallback Feedback

## Problem Summary

On Windows intranet environments, modifying the safety review model (`llm.tool_approval_model`) or enabled worker runtimes (`worker_runtimes`) in Desktop Local Node settings—designed to hot-apply immediately without restarting—frequently timed out after 10s on the local bridge IPC and silently fell back to restarting the entire local Gateway service (~1 minute wall time with a silent spinner before displaying "已保存并重启本机服务生效").

### Independently Verified Root Causes (baseline `f99394e57`)

1. **Unbounded blocking inside `applyNodeRuntimeSettings` (`apps/node/src/worker-catalog-service.ts`)**:
   - After persisting `config.yaml` and updating in-memory `projectedAgents()`, `applyNodeRuntimeSettings` sequentially awaited:
     - `workerModelCatalog.snapshot()` — blocking on cold executable discovery (`probeDesktopWorkers`) and CLI auth probes (`probeCliAuthStatus`, up to 5s each) when probes/auth cache were cold or an auth probe was in flight;
     - `fanOutWorkerCatalog(...)` — invoked even when `workerRuntimesChanged === false` (e.g., only `tool_approval_model` changed), calling `runtime.workers.catalog.updated` with no per-RPC timeout;
     - `Promise.all(partition.runtime.request('runtime.approval.reviewer.updated', ...))` — with no per-RPC timeout or bounded wait;
     - `syncGuardrailRuntimeState()` — awaiting `cliPartition.runtime.request('runtime.guardrail.updated', ...)` with no timeout and synchronously awaiting `reclaimDormantOrdinary()` (which can stop/suspend a DSH child process on Windows).
2. **Bridge timeout conflated with bridge unreachable (`apps/node/src/local-admin.ts` & `apps/node/src/solo-bridge.ts`)**:
   - `requestBridgeUpdateRuntimeSettings` used a 10s default timeout and returned `null` for both timeout and unreachable/error sockets (and did not settle early on premature `close`).
   - `updateLocalNodeConfig` treated `null` as "bridge unavailable" and fell through to `config.persistNodeSettings` + `manageGateway(..., 'restart')`, restarting the entire local daemon (killing running tasks and adding ~25–30s stop/cold-start overhead).
   - `solo-bridge.ts` similarly treated timeout as unreachable and re-wrote `config.yaml` from disk.
3. **Unnecessary `ConfigurationInspector` invalidation (`apps/node/src/worker-catalog-service.ts`)**:
   - `applyNodeRuntimeSettings` called `publishCatalogChange()`, which invoked `inspector.invalidate()` in addition to `notifyImCapabilitiesChanged()`. Because `tool_approval_model`, `guardrail`, and `worker_runtimes` are projected outside `ConfigurationInspector` (in `projectModelCatalog`), invalidating the inspector unnecessarily killed the warm resident inspection worker and aborted in-flight tool/skill inspections, forcing a ~19s cold DSH `catalog_refresh` on Windows immediately after saving.
4. **Silent spinner and missing timeout guidance (`src/IM/frontend/src/desktop/`)**:
   - `DesktopLocalSaveBar` displayed only `"正在保存…"` while pending, without distinguishing restart progress (~30–60s) or slow hot-apply/fallback progress (~1 min), and could flicker during mid-restart `inspectQuery` polls or keep red `.error` styling on retry.
   - `localizeConfigSaveError` had no dedicated localized message for `runtime_settings_bridge_timeout`.

## Changes

- **`apps/node/src/worker-models.ts`**:
  - Added `WorkerModelCatalogManager.hasCachedProbes()` and `immediateSnapshot()` (uses non-blocking SWR `ensureAuthProbed` when warm, and when cold triggers `startColdWarmup()` while filtering `authCache` entries strictly by matching `resolved_path`).
  - Updated `startColdWarmup()` to notify `onAuthChangedCallback` when cold executable probes become available even if `auth_status === 'unknown'`.
- **`apps/node/src/worker-catalog-service.ts`**:
  - Switched `applyNodeRuntimeSettings` to `workerModelCatalog.immediateSnapshot()`, skipped `fanOutWorkerCatalog` when `!workerRuntimesChanged` (and skipped pushing synthetic `available: false` catalogs during cold boot, delegating to background `refreshWorkerCatalogAndBroadcast('always', ...)` instead).
  - Added per-partition RPC timeouts (`DEFAULT_PARTITION_SETTINGS_RPC_TIMEOUT_MS = 5_000`, with late-rejection protection), bounded synchronous propagation wait (`DEFAULT_HOT_APPLY_PROPAGATION_WAIT_MS = 1_500`), 1-time background retry with `approvalRevision` fencing for `runtime.approval.reviewer.updated`, and cleanup of approval retry timers in `markPartitionWorkerCatalogStale`.
  - Made `reclaimDormantOrdinary()` asynchronous in `syncGuardrailRuntimeState()`.
  - Replaced `publishCatalogChange()` with `notifyImCapabilitiesChanged()` in `applyNodeRuntimeSettings` so warm `ConfigurationInspector` tool/skill inspections are preserved.
- **`apps/node/src/local-admin.ts` & `apps/node/src/solo-bridge.ts`**:
  - Changed `requestBridgeUpdateRuntimeSettings` to return `{ kind: 'ok' | 'error' | 'timeout' | 'unreachable' }`, raised default timeout to `20_000`ms, called `finish({ kind: 'timeout' })` before `socket.destroy()`, settled premature `close` immediately as `unreachable`, and switched socket reading to `socket.setEncoding('utf8')` for safe multi-byte UTF-8 chunk decoding.
  - Updated `updateLocalNodeConfig` and `solo-bridge.ts` to throw `LocalAdminHttpError(504, 'runtime_settings_bridge_timeout', ...)` on bridge timeout without restarting the daemon or overwriting `config.yaml`, reserving the restart/disk fallback strictly for `kind === 'unreachable'`.
- **`src/IM/frontend/src/desktop/use-desktop-local-node.ts` & `src/IM/frontend/src/desktop/desktop-local-save-bar.tsx`**:
  - Added Chinese/English localization for `runtime_settings_bridge_timeout` in `localizeConfigSaveError`, and cleared stale `saveError`/`saveNotice` in `configMutation.onMutate`.
  - Updated `DesktopLocalSaveBar` to latch pending mode on mutation start (preventing mid-restart `inspectQuery` poll flicker), suppress stale `.error`/`role="alert"` during retries, prevent 1-frame `.warn` flash on settlement, show explicit restart copy (`约 30–60 秒`), and escalate slow hot-apply saves after 4s (`约 1 分钟`).

## Platform Parity

Platform-Parity-Exempt: Changes under `src/IM/frontend/src/desktop/` are exclusive to Desktop Local Node settings (`use-desktop-local-node.ts` and `desktop-local-save-bar.tsx`); Web IM and native iOS do not manage the local Desktop daemon bridge or local-node restart save bar.

## Verification

- `pnpm --filter @nano/node build`, `pnpm build`, `npm --prefix src/IM/frontend run build`: PASS
- `pnpm typecheck`: PASS
- `pnpm inventory:contracts`: PASS (6,590 source observations, 0 errors)
- `python scripts/check_source_size.py`: PASS (0 blocking)
- Backend Vitest (6 files, 44 passed | 1 skipped): PASS (`node-runtime-settings.test.ts`, `desktop-local-admin.test.ts`, `worker-models-bridge.test.ts`, `custom-acp-workers.test.ts`, `guardrail-service.test.ts`, `worker-models.test.ts`)
- Frontend Vitest (3 files, 20 passed): PASS (`desktop-local-save-bar.test.tsx`, `desktop-local-computer-card.test.tsx`, `desktop-workspace.test.tsx`)
