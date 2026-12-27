# Review: `bugfix-1192-windows-node-updater-and-host-stop`

- **Verdict**: `Approved`
- **Reviewer**: Independent Code Reviewer (`research` subagent `87c4d039-8e0f-4ca9-9646-9eb63f078567`)
- **Base Ref**: `origin/develop` (`66c80c9f565ebaa7b1aef7ac21b531fa60d7e0bb`)
- **Reviewed HEAD**: `669cc4ac95f754b5d9e715cb2d68d90499164f00`
- **Validated At**: `669cc4ac95f754b5d9e715cb2d68d90499164f00`

## Review Results

| Gate / Check | Verdict | Summary |
|---|---|---|
| Independent Code Review (`77e4d9006`) | Approved | Round 1 (`ac7cf0a5d`) raised F1–F5; Round 2 (`77e4d9006`) verified all 5 findings closed, 0 remaining |
| Automated Node & Packaging Verification | Pass | 44 Vitest + 2 Node host checks + 40 pytest + contracts/size/docs gates pass |

## Closed Findings

1. **F1 (`apps/node/tests/node-updater.test.ts`) — Closed**: Updated pre-seeded desktop version fixture to write `${target.sha256}\n` to `.ready` and populate `apps/node/lib/cli.js`; all 6 tests in `node-updater.test.ts` pass.
2. **F2 (`DesktopGatewayHost.cs`, `GatewayHost.cs`) — Closed**: Wrapped `Serve()` control loop in `try { ... } catch (ObjectDisposedException) { }`, called `try { pipe.Disconnect(); } catch { }` unconditionally so `PipeState.Broken` (`IsConnected == false`) resets cleanly instead of spinning, and added `try { ... } finally { graceful.Set(); control.Join(5000); }` so early exits wake and join the control thread before resource disposal.
3. **F3 (`apps/node/src/update-worker.ts`, `update-worker-windows-integrity.test.ts`) — Closed**: Retired dangling symlinks/junctions at `finalVersionRoot` under the publish lock before `finishVersion()`, and caught `loadNodeRelease` errors on unready slots so truncated/corrupt manifests self-heal while valid conflicting manifests still fail closed. Added Cases 4 & 5.
4. **F4 (`.github/workflows/ci.yml`, `packaging/windows/smoke.ps1`, `test_windows_packaging_pipeline.py`) — Closed**: Added `/win32manifest:packaging\windows-host\long-path.manifest` and `.exe.config` copies to CI and `smoke.ps1` with regression test coverage.
5. **F5 (`packaging/windows/Package.cs`) — Closed**: `IsCacheComplete` now validates `dependencies.json` edges via `ExtendedPath` in addition to `.complete` digest and core binaries.

## Verification Evidence

- `pnpm --filter @nano/node run build` -> PASS
- `pnpm exec vitest run apps/node/tests/node-updater.test.ts apps/node/tests/update-worker-windows-integrity.test.ts apps/node/tests/desktop-update-publication.test.ts apps/node/tests/update-worker-pipeline.test.ts apps/node/tests/headless-updater.test.ts apps/node/tests/update-process.test.ts apps/node/tests/lifecycle.test.ts apps/node/tests/node-windows-and-ready-fixes.test.ts` -> 8/8 files, 44 passed | 1 skipped (win32-only)
- `node --test apps/node/tests/desktop-windows-host.test.mjs apps/node/tests/windows-host-wire.test.mjs apps/node/tests/windows-host.test.mjs` -> 2 passed, 7 skipped (win32-only)
- `NANO_TEST_BASE_REF=origin/develop pytest tests/unit/test_desktop_packaging.py tests/unit/test_windows_packaging_pipeline.py tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py -q` -> 40 passed
- `python3 scripts/check_source_size.py --base origin/develop` -> 0 blocking
- `pnpm exec tsx scripts/generate-client-contracts.ts --check` -> PASS
- `./scripts/docs-check` -> passed
- Platform note: macOS host cannot run `csc.exe` / `ISCC.exe` or native Win32 runtime tests; those execute on Windows CI.
