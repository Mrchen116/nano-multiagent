# bugfix-1224: Fix Node Startup Fast-Fail Stall After `gateway.log` Rotation

## Problem Summary

When an existing `gateway.log` reaches or exceeds `10 MiB`, Windows hosts (`packaging/desktop/windows/DesktopGatewayHost.cs` and `packaging/windows-host/GatewayHost.cs`) rotate it to `gateway.log.prev` and create a fresh empty `gateway.log` before spawning the Gateway process.

Previously, `manageGateway` in `apps/node/src/lifecycle.ts` only captured `logStartSize = stat(log).size` before launch, and the detached/supervised startup wait loop (`!hasExited`, used on Windows and macOS LaunchAgent) gated fast-fail log inspection on `currentSize > logStartSize`. When the old log was rotated to a fresh file and the newly spawned Gateway crashed immediately with a short error message (tens or hundreds of bytes), `currentSize << logStartSize`, so the early-exit branch never ran and startup hung until the full timeout (`120s` on Windows, `60s` on macOS). Furthermore, if a rotated log coincidentally grew to `>= logStartSize`, `readRecentGatewayLogFailure` sliced from the stale byte offset of the previous file instead of byte `0`.

## Changes

- `apps/node/src/lifecycle.ts`:
  - Added `GatewayLogBaseline` and `captureGatewayLogBaseline(logPath)` using `stat(logPath, { bigint: true })` to record `size`, `dev`, `ino`, and `birthtimeNs` (or `null` when `gateway.log` does not exist prior to launch).
  - Added `GatewayLogProgress` and `inspectGatewayLogProgress(before, current)` to detect rotation/replacement (`before !== null && (current.size < before.size || current.ino !== before.ino || current.dev !== before.dev || current.birthtimeNs !== before.birthtimeNs)`), determine `hasNewOutput` (`rotated ? current.size > 0n : current.size > (before?.size ?? 0n)`), and compute `readOffset` (`rotated ? 0 : Number(before?.size ?? 0n)`).
  - Extracted `waitForGatewayStartup(...)` and replaced all `logStartSize` references in `manageGateway` so the `!hasExited` early-exit probe, `hasExited` crash path, and startup timeout path all detect log rotation, read from offset `0` after rotation, and avoid misreading historical errors when no new output was appended.
- `apps/node/tests/lifecycle-log-rotation.test.ts`:
  - Added unit and startup-loop regression tests covering:
    1. `inspectGatewayLogProgress` rotation detection (`size` shrink, `ino`, `dev`, `birthtimeNs`, empty rotated file, missing files, unrotated growth/no-op);
    2. `>10 MiB` log rotated to a short crash log failing fast instead of waiting for timeout;
    3. Rotated log coincidentally `>= before.size` still reading from byte `0` to surface the error head;
    4. Unrotated log containing historical errors starting healthily without false positives;
    5. Unrotated log with newly appended error failing fast with only the new error;
    6. Startup timeout path using offset `0` after rotation and not leaking stale unrotated errors;
    7. Supervised child exit (`hasExited`) path after rotation and Windows `manageGateway` start wiring.

## Verification

- `pnpm --filter @nano/node... build`: PASS
- `pnpm --filter @nano/node typecheck`: PASS
- `pnpm exec vitest run apps/node/tests/lifecycle-log-rotation.test.ts`: PASS (9/9)
- `pnpm exec vitest run apps/node/tests/node-windows-and-ready-fixes.test.ts -t "Bounded gateway.log tail and startup failure reads"`: PASS (2/2)
- `pnpm exec vitest run apps/node/tests/lifecycle.test.ts -t "fails fast"` (with compiled `apps/node/lib/GatewayHost.exe`): PASS (1/1)
- `python scripts/check_source_size.py`: PASS (0 blocking)
- `python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1224-node-lifecycle-log-rotation`: PASS
- `python scripts/check_platform_parity.py --base-ref origin/develop`: PASS (4 changed files verified)
- `python scripts/docs_check.py`: 0 issues in this change unit's files (27 pre-existing Windows-host symlink/path/e2e-collection issues unrelated to this change; Linux CI validates full `docs_check.py`)
