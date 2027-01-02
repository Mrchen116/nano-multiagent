# bugfix-1217: Fix Node RPC Clock-Skew Timeouts, Control-Plane Recovery Blocking, Retired Agent Recovery Loop, and Model Status UX

## Problem Summary

Windows intranet users upgrading `0.4.9 -> 0.5.1` (and during normal operation afterward) hit intermittent 60s `504: node response timeout` on `POST /im/v1/nodes/:node_id/setup`, 210s `504: Catalog response timeout` on `GET /im/v1/nodes/:node_id/capabilities`, 116x repeated `Error: agent_deletion_requested` in `gateway.log`, and contradictory UI ("Online" header alongside red "Node unavailable / Open Crewden on this node"):

1. **Cross-host wall-clock `deadline_at` skew + silent `request_id` rewrite**:
   - `apps/im-server/src/node-rpc.ts` sent IM's absolute wall-clock `deadline_at = Date.now() + timeoutMs` (Windows `node.setup.request` 60s, `capabilities` 210s), and `apps/im-server/src/control.ts` sent IM's absolute `authorization_deadline = Date.now() + 45_000`.
   - `packages/channels/src/index.ts` computed `serverRequests` TTL via `frame.payload.deadline_at - Date.now()` against the Node's local clock. When a Windows intranet host's clock was ahead of the IM server by >= ~60s, `ttl <= 0` armed `setTimeout(..., 0)` which raced against `onFrame`. Whenever the timer fired first (~1/3 of `status` calls and nearly all `save` calls), `WebRelayConnection.request` saw `!preserve` and silently replaced the RPC reply's `request_id` with `randomUUID()`. IM's `NodeRpc.accept` then silently consumed that unmatched frame via `uncorrelatedReplies` and ACKed it with zero logs on either side, leaving the real HTTP caller hanging 60.0s until `504`.
   - `apps/node/src/capability-requests.ts`, `packages/dsh-integration/src/configuration-inspector.ts`, `apps/node/src/agent-configuration-service.ts`, and `packages/personal-assistant/src/configuration.ts` likewise compared IM's absolute `deadline_at` / `authorization_deadline` directly against local `Date.now()`.
2. **Control-plane node RPCs blocked behind `connection.lifecycleSync` & startup catalog contention**:
   - `apps/node/src/relay-inbound.ts` routed `node.setup.request` and other node-level control commands through `await connection.lifecycleSync`, blocking pure config/status reads while all agents' DSH runtimes booted/recovered (and silently dropping replies if `lifecycleSync` rejected during backoff).
   - `apps/node/src/worker-catalog-service.ts` fell back to spawning a competing cold `ConfigurationInspector` DSH process while `ordinary` was still `starting`, and `apps/node/src/capability-requests.ts` waited for full worker cleanup and un-raced `workerCatalogPromise` before sending `catalog_timeout`, causing the node to miss IM's 5s margin (`nodeMs = 205s` vs `rpcMs = 210s`).
3. **Retired / deleted agent recovery infinite retry loop**:
   - `apps/node/src/runtime-partitions.ts` threw `Error('agent_deletion_requested')` in `route()` whenever `retired(owner)` was true, but `availableFor(agentId)` did not exclude retired agents.
   - `apps/node/src/runtime-recovery.ts` (`schedulePartitionRecovery`) and `apps/node/src/runtime-hosts.ts` (`RuntimeSupervisor.initialize` -> `task.execution.frozen_schedules`, `launching`/`ready`) still iterated over retired agents, causing infinite 30s `RecoveryRetry` loops (`runtime-recovery.js:122 -> TaskExecution.changed`) and risking `403 agent_not_accessible` during DSH initialization.
4. **Misleading Model Services UI**:
   - `src/IM/frontend/src/features/settings/models/model-services-panel.tsx` collapsed `node.status !== 'online' || status.isError` into a single `offline` state showing "Open Crewden on this node" even when the node was online, and `src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift` showed "Start Nano on this node" even when `settingsNode?.status == "online"`.

## Changes

- **Clock-skew-immune RPC deadlines, reply correlation & diagnostics**:
  - `packages/product-contracts/src/node-rpc.ts`, `configuration-rpc.ts`, `im-chat-frames.ts`: added optional relative `timeout_ms` to `NodeInput`, optional `authorization_timeout_ms` to configuration intents, optional `server_time_ms` to `nodeRegistrationAck`, and exported `rpcReplyTypes`.
  - `apps/im-server/src/node-rpc.ts`, `gateway.ts`, `gateway-registration.ts`, `control.ts`: emit relative `timeout_ms` alongside `deadline_at`, emit relative `authorization_timeout_ms` alongside `authorization_deadline`, include `server_time_ms` in registration ack, and log `uncorrelated_reply` when `uncorrelatedReplies` consumes an unmatched reply.
  - `packages/channels/src/index.ts`: record `observedClockSkewMs` synchronously in `receive()` on `node.register` ACK (preventing microtask races on back-to-back server frames), derive `serverRequests` TTL from relative `timeout_ms` (or `clockSkewMs`-adjusted `deadline_at` for legacy IM), expose `clockSkewMs` with a `>= 30s` `clock_skew_ms` diagnostic on registration, and never rewrite `request_id` to `randomUUID()` on `rpcReplyTypes` frames.
  - `apps/node/src/node-rpc.ts`, `node-command-handlers.ts`, `packages/personal-assistant/src/configuration.ts`: compute local deadlines from relative `timeout_ms` / `authorization_timeout_ms` (with `clockSkewMs` fallback for legacy IM) and log `rpc_slow` (`>= 3s`) / `rpc_failed` diagnostics using schema-validated `action`.
- **Control-plane decoupling & bounded catalog inspection**:
  - `apps/node/src/relay-inbound.ts`: dispatch node-level control commands (`node.setup.request`, `node.models.catalog`, `node.workers.refresh`, `node.runtime_settings.update`, `node.acp_workers.*`, `node.browser.request`, `node.desktop_control.ensure`, `node.approval.resolve`, `agent.config.get`) without waiting on `connection.lifecycleSync`, and scope per-agent commands to `agentLifecycle.waitFor(agentId)` when synchronized.
  - `apps/node/src/runtime-partitions.ts`, `worker-catalog-service.ts`, `capability-requests.ts`: add `waitForPartitionStart` + `waitForResidentPartition` (separated from the `residentMs` wedged-worker timer and raced with the outer request `signal`) so startup catalog reads reuse an already-starting resident partition without tripping premature `catalog_timeout` or firing orphaned RPCs after abort; race `workerCatalogPromise` / `desktopPermissionsPromise` with `signal`; and reply `catalog_timeout` promptly on deadline abort without waiting for background cleanup.
- **Retired agent exclusion**:
  - `apps/node/src/runtime-partitions.ts`: add `isRetired(agentId)` and exclude retired agents from `availableFor(agentId)`.
  - `apps/node/src/runtime-recovery.ts`: skip retired agents in `schedulePartitionRecovery` and stop rescheduling retries on `agent_deletion_requested`.
  - `apps/node/src/runtime-hosts.ts`: exclude retired agents from `RuntimeSupervisor.initialize` `task.execution.frozen_schedules`, `launching`, `ready`, and `cli-main` startup lifecycle reports while keeping lifecycle snapshot lookup null-safe, marking retired agents disabled, and preserving `recoverStop` for incomplete (`!runtimePurged`) crash-resumed deletions.
- **Web & iOS model status / save timeout UX parity**:
  - `src/IM/frontend/src/features/settings/models/model-services-panel.tsx`: separate `nodeOffline` from `statusFailed` (`node.status === 'online' && status.isError`), show online-but-timeout/retry copy instead of "Open Crewden", and show explicit save-timeout copy on 504 errors.
  - `src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift`: distinguish online `settingsNode` read errors from offline node errors with matching retry copy.

## Verification

Platform-Parity-Exempt: Desktop (macOS) and Desktop (Windows) share the WebView `ModelServicesPanel` UI from `src/IM/frontend/src/` with no native Desktop host changes; Web, iOS (`ModelServicesView.swift`), and Node (`apps/node/`) are all updated directly in this unit.

- `pnpm build`: PASS
- `pnpm typecheck`: PASS
- `pnpm check:client-contracts` (after regenerating `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`): PASS
- `pnpm inventory:contracts`: PASS (6,593 observations, 0 errors)
- `npm --prefix src/IM/frontend run build`: PASS
- `python scripts/check_source_size.py`: PASS (0 blocking)
- Backend Vitest (18 files: `node-rpc`, `node-rpc-policy-contract`, `node-rpc-windows-and-disconnect`, `catalog-reads`, `agent-lifecycle`, `configuration-edits`, `web-relay`, `configuration`, `apps/node/tests/node-rpc`, `relay-session`, `resident-catalog-and-swr`, `retired-agent-recovery`, `model-setup-cold-status`, `model-setup`, plus live E2E `node-rpc-clock-skew.test.ts`, `relay-recovery.test.ts`, `work-registration-recovery.test.ts`, `agent-deletion-native.test.ts`, `agent-deletion-windows-handles.test.ts`): ALL PASS
- Frontend Vitest (`models-page.test.tsx`, `guardrail-models-nodes.test.tsx`): 2 files, 36 passed (36)
