# bugfix-1230: Preserve Retiring CLI Main Process Ownership on Failed Hibernation and Allow `CliProcess.close()` Retries

## Problem Summary

When an external CLI main process (`codex`, `claude`, `antigravity`, or `acp:*`) failed or timed out during idle hibernation or teardown, `CliMainRuntime` lost ownership of the live subprocess while falsely marking the session as `hibernated`. Subsequent lifecycle operations (`hibernateSession`, `agent.disable`, `unregisterAgent`, `shutdown`) reported false success (`{ confirmed: true }`), and incoming prompts could spawn a second concurrent external CLI main process alongside the orphaned first process.

### Verified Root Causes (baseline `b569c5311`)

1. **Premature ownership loss and optimistic `hibernated` transition in `CliMainRuntime` (`packages/cli-runtime/src/runtime/cli-main-runtime.ts`)**:
   - `detachDriver(slot)` unconditionally cleared `slot.process`, `slot.driver`, `slot.gateway`, and `slot.controller` before `driver.close()` / `process.close()` / `gateway.close()` settled, and `.finally()` unconditionally cleared `slot.closing` even on rejection.
   - `hibernateSession(slot)`, `setAcpWorkers(...)`, `finishTurnToIdleOrNext(slot)`, and `recoverAgent(...)` set `slot.state = 'hibernated'` before teardown succeeded (or after swallowing `detachDriver` failures with `.catch(() => {})`).
   - `ensureLiveDriver(slot)` only checked `if (slot.controller || slot.closing)`, so after a failed detach it admitted a brand-new CLI subprocess while the previous one remained alive.
2. **Permanently cached rejected `close()` Promise in `CliProcess` (`packages/cli-runtime/src/drivers/cli-process.ts`)**:
   - `CliProcess.close()` used `return this.closing ??= acknowledged(this.terminate(), 'CLI process to close', 5_500);`.
   - Once an initial `close()` attempt timed out or threw, `this.closing` cached the rejected Promise forever, preventing any subsequent retry from invoking `terminate()` again or resolving cleanly even after the subprocess exited.
   - Checked all driver wrappers (`codex`, `claude`, `runAcpV1Worker`, `HostMcpGateway`, `workerReportBridge`): none of them cached rejected `close()` Promises.

## Changes

- **`packages/cli-runtime/src/drivers/cli-process.ts`**:
  - Added `private closeRequested = false`, updated `get ended()` to `this.closeRequested || !!this.closing || !!this.failure`, and guarded `fail(error)` with `!this.closeRequested && !this.closing` so delayed exits after requested teardown do not fire unexpected `onExit` callbacks.
  - Updated `close()` to mark `this.closeRequested = true`, attach a background catch to `this.terminate()` to avoid unhandled rejections after deadline timeouts, and clear `this.closing = undefined` when an attempt rejects so subsequent calls genuinely retry `terminate()` (or resolve immediately once the child has exited).
  - Added optional `closeTimeoutMs` and `terminateTree` overrides to `CliProcessOptions` for deterministic teardown tests.
- **`packages/cli-runtime/src/runtime/cli-main-runtime.ts`**:
  - Added `RetiringSessionResources` (`retiring?: { driver; process; gateway; controller; error }`) on `LiveSessionSlot` and helpers `hasOwnedRuntime(slot)` / `markHibernatedIfDetached(slot)`.
  - Rewrote `detachDriver(slot)` to immediately revoke active callback generations (`controller.abort()`), move active handles into `slot.retiring`, close runtime (`driver` or pre-driver `process`) and `gateway` independently with per-resource cleanup, and clear `slot.retiring` only after every owned resource is confirmed closed; failed resources stay in `slot.retiring` for real retries.
  - Updated `hibernateSession`, `interruptMain`, `setAcpWorkers`, `finishTurnToIdleOrNext`, and `recoverAgent` so `slot.state` only transitions to `'hibernated'` after teardown is confirmed and no active or retiring runtime remains, logging warnings on background hibernation/detach failures instead of silently swallowing them.
  - Hardened `ensureLiveDriver(slot)` admission guard to `if (this.hasOwnedRuntime(slot)) await this.detachDriver(slot);` so a still-retiring process fails closed and never admits a duplicate CLI main process.
  - Hardened `agent.disable` and `shutdown` to close every matching slot while retaining ownership of any slot whose teardown fails and rethrowing the error instead of falsely confirming `{ confirmed: true }` or silently discarding live slots.
- **Regression tests**:
  - Added `packages/cli-runtime/tests/cli-process-close-retry.test.ts` (120 lines) covering `CliProcess.close()` timeout retry, termination error retry, permanent `ended=true` write fence, and clean resolution when the child exits before retry.
  - Added `packages/cli-runtime/tests/cli-hibernate-ownership.test.ts` (346 lines) covering failed `hibernateSession()` ownership retention and per-resource retry, fail-closed `ensureLiveDriver` admission guard, `agent.disable` / `unregisterAgent` / `shutdown` fail-closed retry, idle-timer warning retention, and `onSpawn`-only process teardown retry.
  - Updated `packages/cli-runtime/tests/custom-acp-main-runtime.test.ts` (2 assertions) to await confirmed teardown via `expect.poll(() => rt.getSessionState(...)).toBe('hibernated')` rather than asserting premature synchronous state flips.

## Platform Parity

Platform-Parity-Exempt: Changes are confined to `@nano/cli-runtime` Node subprocess lifecycle and teardown ownership (`packages/cli-runtime/`); no shared contract, IM Server, Web, Desktop, or iOS UI surface is modified.

## Verification

- `pnpm --filter "@nano/cli-runtime..." build`: PASS (`tsc` 0 errors)
- `pnpm exec vitest run packages/cli-runtime/tests/cli-process-close-retry.test.ts packages/cli-runtime/tests/cli-hibernate-ownership.test.ts packages/cli-runtime/tests/custom-acp-main-runtime.test.ts packages/cli-runtime/tests/degraded-reap-and-workers.test.ts`: PASS (4 files, 15 tests passed)
- `pnpm exec vitest run --maxWorkers=2 packages/cli-runtime/tests/main-engine-recovery.test.ts`: PASS
- `pnpm exec vitest run --testTimeout=60000 packages/cli-runtime/tests/cli-dreaming-and-rehydration.test.ts packages/cli-runtime/tests/cli-process-close-retry.test.ts packages/cli-runtime/tests/cli-hibernate-ownership.test.ts`: PASS (3 files, 10 tests passed)
- `python scripts/check_source_size.py`: PASS (0 blocking)
- `python scripts/docs_check.py`: 0 issues in added/modified files (27 pre-existing Windows path/symlink & pytest-collection issues outside this unit)
- `python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1230-cli-main-hibernate-ownership`: PASS
- `python scripts/check_platform_parity.py --base-ref origin/develop`: PASS
