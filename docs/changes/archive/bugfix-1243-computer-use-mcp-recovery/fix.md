# bugfix-1243: Recover DesktopBackend and BrowserBackend After MCP Transport Death (R3-17)

## Problem Summary

When the stdio MCP subprocess backing `computer_use` (`cua-driver` for Desktop or `@playwright/mcp` for Browser) exited or crashed mid-task, neither `openMcp()` nor the host backends invalidated their cached transport handle. Because `HostComputerService` (`packages/cli-runtime/src/computer/host-computer-executor.ts`) is a node-wide singleton shared across Zero-DSH / external CLI main agents, a single dead MCP child permanently bricked Desktop and/or Browser computer use across all subsequent tasks until Node restarted.

### Verified Root Causes (baseline `4b4e800b0`)

1. **No transport close tracking in `openMcp` (`packages/cli-runtime/src/computer/mcp.ts`)**:
   - `openMcp()` connected `Client` + `StdioClientTransport` without attaching `client.onclose` / `transport.onclose` or exposing `isClosed()` / `onClose`, so unexpected child exit left callers holding a dead handle whose `call*()` methods threw `NotConnected` / `ConnectionClosed` indefinitely.
2. **Stale cached connection promise in `DesktopBackend` (`packages/cli-runtime/src/computer/desktop.ts`)**:
   - `this.connection` cached the resolved `openMcp(...)` Promise forever (`.catch()` only cleared initial connect failure). When `cua-driver` exited mid-session, `this.connection`, `this.bound`, and `this.navigation` stayed pinned to the dead transport.
3. **Trapped browser seat and permanent close on pairing change in `BrowserBackend` (`packages/cli-runtime/src/computer/browser.ts`)**:
   - `this.client` was never cleared when `@playwright/mcp` died after `open`: `status` falsely reported `seat: this.mode` / `daily: 'connected'`, `close_tab` failed in `prepare()` before reaching `release()`, and `open` rejected with `'This task already has a browser seat.'`.
   - Adjacent bug (`browser.ts:278-281`): when Daily Chrome pairing ID rotated inside `current()`, `BrowserBackend` called `await this.close()` (permanently setting `this.closed = true`) instead of `await this.release()`, permanently bricking the singleton `BrowserBackend`.

## Changes

- **`packages/cli-runtime/src/computer/mcp-lifecycle.ts`**:
  - Added `isMcpTransportClosedError()` (classifies MCP SDK terminal transport-closed errors such as `NOT_CONNECTED`, `CONNECTION_CLOSED`, `SEND_FAILED`, broken-pipe/destroyed-stream errors while excluding per-call tool refusals or aborts) and `isMcpClientClosed()` (safely checks optional `isClosed()` on live clients and partial test mocks).
- **`packages/cli-runtime/src/computer/mcp.ts`**:
  - Exported `McpClient` (with `isClosed(): boolean`) and `OpenMcpOptions` (`{ onClose?: () => void }`), keeping `openMcp()` backward-compatible with all existing callers.
  - Chained `transport.onclose` and `client.onclose` so unexpected transport death flips `closed = true` and invokes `onClose` at most once (idempotently), without firing prematurely on startup errors.
  - Inside `request()`, detected terminal transport-closed errors via `isMcpTransportClosedError()`, marked the client closed and notified `onClose` once before rethrowing.
  - Made `close()` idempotent and guaranteed it flips `closed = true`.
- **`packages/cli-runtime/src/computer/desktop.ts`**:
  - Tracked connection identity via `connectionEpoch` and `activeClient`, passing `{ onClose }` to `openMcp()` and polling `isMcpClientClosed()` on reuse and at the start of `prepare()`.
  - Wrapped active MCP calls so any terminal transport-closed error invalidates the matching epoch (`this.connection`, `this.activeClient`, `this.bound`, `this.navigation`) and closes the dead handle best-effort without replaying non-idempotent mutating actions (`click`, `type`, `key`, `run_steps`); subsequent `list_apps`/`list_windows`/`bind` transparently spawns a fresh MCP connection.
  - Guarded `invalidateConnection(epoch)` by epoch identity so stale close callbacks from an older connection never clear a newer connection.
- **`packages/cli-runtime/src/computer/browser.ts`**:
  - Tracked seat identity (`seatEpoch`), transport liveness (`onClose`, `isMcpClientClosed`, and terminal transport-closed errors on MCP calls), and serialized async cleanup via `releasePromise`.
  - On unexpected transport death, immediately detached `client`, `mode`, `dir`, `connection`, `seen`, `clipboard`, `tabs`, and `pendingTabs` and scheduled best-effort dead-client close + temporary seat directory removal; `open` awaits `releasePromise` before spawning a fresh seat.
  - Ensured `status` reflects live transport state (`seat: 'unopened'`, `daily` no longer `'connected'` after transport death) and `close_tab` on a dead seat awaits cleanup and cleanly releases the seat instead of trapping it.
  - Fixed Daily Chrome pairing rotation in `current()` to call `await this.release()` instead of `await this.close()`, keeping the singleton `BrowserBackend` reusable.
- **Tests**:
  - Added `packages/cli-runtime/tests/computer-mcp-recovery.test.ts` (376 lines) covering real `openMcp` stdio child crash lifecycle (`isClosed()` + idempotent `onClose`), `DesktopBackend` + singleton `HostComputerService` crash invalidation (no stale click replay, stale `onClose` ignored, automatic reconnect), `BrowserBackend` crash `status`/`open`/`close_tab` recovery with temp seat directory cleanup, and `BrowserBackend` Daily Chrome pairing rotation via `release()`.
  - Updated 1 `openMcp` argument assertion in `packages/cli-runtime/tests/computer-desktop-protocol-087.test.ts` to match the new optional `{ onClose }` options argument.

## Platform Parity

Platform-Parity-Exempt: Changes are confined to `@nano/cli-runtime` Node-side computer-use MCP transport lifecycle and backend recovery (`packages/cli-runtime/`); no shared contract, IM Server, Web, Desktop, or iOS UI surface is modified.

## Verification

- `pnpm --filter "@nano/cli-runtime..." build`: PASS (`tsc` 0 errors)
- `pnpm --filter "@nano/cli-runtime" typecheck`: PASS (`tsc --noEmit` 0 errors)
- `pnpm --filter "@nano/dsh-integration" typecheck`: PASS (`tsc --noEmit` 0 errors)
- `pnpm exec vitest run packages/cli-runtime/tests/computer-mcp-recovery.test.ts packages/cli-runtime/tests/computer-desktop-protocol-087.test.ts packages/cli-runtime/tests/computer-desktop-windows-uwp.test.ts packages/cli-runtime/tests/computer-desktop-upgrade-and-windows.test.ts packages/cli-runtime/tests/computer-gate-and-guardrail.test.ts packages/dsh-integration/tests/computer-surface-concurrency.test.ts packages/dsh-integration/tests/computer-use-skill-gating.test.ts`: PASS (7 files, 28 tests passed)
- Note on `packages/cli-runtime/tests/computer-desktop.test.ts`: on Windows (`win32`), 4 pre-existing macOS-bundle assertions fail because that legacy test instantiates `new DesktopBackend()` without `{ platform: 'darwin' }`; the other 4 tests in that file pass and none of the failures stem from this change.
- `python scripts/check_source_size.py --base-ref origin/develop`: PASS
- `python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1243-computer-use-mcp-recovery`: PASS
- `python scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1243-computer-use-mcp-recovery`: PASS
