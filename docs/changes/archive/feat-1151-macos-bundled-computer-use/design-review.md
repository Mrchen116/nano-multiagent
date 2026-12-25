# Gate 2 Design Review: `feat-1151-macos-bundled-computer-use`

- **Review Mode**: Independent `research` subagent cross-check against actual codebase (`design.md` + `spec.md` vs worktree files)

## Round 1

- **Verdict**: Changes Requested (5 Critical, 5 Important, 3 Minor)

### Findings & Resolutions

### Critical
1. **C1 — `DesktopBackend.client()` hardcoded `cuaDriver` for `openMcp`**: Updated §3.3 so `DesktopBackend.client()` resolves `binaryPath` dynamically from `resolveCuaDriverApp()` / `ensureDesktopDriverRunning()` and passes `openMcp(resolved.binaryPath, ['mcp'])`, updating error copy to reference `Cua Driver`.
2. **C2 — CI Gate Blockers (`check_platform_parity.py` & `check_source_size.py`)**:
   - Fixed heading to exact `## 五端对齐矩阵` and set `Web` to `native-sync`.
   - Placed IM ensure logic in `apps/im-server/src/node-control-helpers.ts` (keeping `control-routes.ts` ≤ 800 lines).
   - Placed Node boot recovery in new `apps/node/src/desktop-control-recovery.ts` and RPC handler in `apps/node/src/node-command-handlers.ts` (keeping `main.ts` ≤ 800 lines).
   - Placed Desktop `open_desktop_permissions` core in `apps/desktop/src/local_node/desktop_driver.rs` and thin handler in `apps/desktop/src/host_server/host_control.rs` (not 941-line `system_actions.rs`).
   - Placed new CuaDriver packaging tests in dedicated `tests/unit/test_macos_cua_driver_packaging.py`.
3. **C3 — Seed extraction lifecycle, cross-process lock, quarantine, & env forwarding**:
   - Made `ensure_bundled_cua_driver_extracted` best-effort (non-fatal to `SeedPreparationState::Ready`) on startup regardless of `needs_seed_unpack`.
   - Added cross-process lockfile `<helpers>/.cua-driver-extract.lock` shared by Desktop & Node, atomic swap, and `xattr -dr com.apple.quarantine` after SHA-256 verification.
   - Forwarded `seed_archives_dir` into `run_local_admin_sync` and stopped pinning `CREWDEN_CUA_DRIVER_APP` from Desktop host so system `/Applications/CuaDriver.app` is never shadowed.
4. **C4 — LaunchServices wedged daemon recovery & clean-Mac TCC visibility**:
   - Added bounded `<binaryPath> stop` before `/usr/bin/open -g -j -a ... --args serve --no-permissions-gate` on `repair: true`.
   - Added explicit clean-Mac TCC visibility verification requirement and user guidance on click of 「打开系统设置」.
5. **C5 — Reboot recovery checked nonexistent `lifecycle_disabled` on `config.agents`**:
   - Fixed §3.3 to check `store.lifecycle.snapshot(agent.agentId)?.desired !== 'disabled'` after `store` initialization.

### Important & Minor
- **I1**: Added explicit registrations for `apps/im-server/src/node-rpc-policy.ts`, `packages/product-contracts/src/im-control-http.ts`, `desktop-http.ts` `Bodies`, `scripts/generate-desktop-http.ts` `handlers`, `desktopHttpError` `{ code, detail }` error format for non-macOS, literal `download_url_to_file("...")` in `build-desktop-archives.py` + `scripts/contract-inventory/external.ts`, and `package-macos-desktop.py` flag forwarding.
- **I2**: Updated local-Mac detection to use cached `GET /desktop/v1/local-node/inspect` (`localNodeId === agent.node_id`) + `getDesktopPlatform() === 'darwin-arm64'`.
- **I3**: Added `agent-config-toast-host.tsx` and `NanoIMApp.swift` background toast copy updates so neither instructs users to manually open `CuaDriver`.
- **I4**: Raised probe timeout budget to 3500ms only when auto-starting on `agent.capabilities.resolve` for enabled `computer_use` agents; wrapped `agent-configuration-service.ts` ensure in `.catch(reportError)` so toggle saves never roll back.
- **I5**: Specified owner auth, `node_updating` 409, `node_offline` 503, `catalogReads.invalidateNode`, `verify_capability_guard`, `#[serde(deny_unknown_fields)]`, `CREWDEN_SUPPRESS_OS_OPEN=1`, and `open_actions_log_path()` audit log.
- **M1–M3**: Deduplicated `desktopPermissions` schema into `node-rpc.ts`, documented legacy `state` fallback, added 1.5s focus-recheck throttle + iOS `.onChange(of: scenePhase)` hook, and listed canonical `docs/specs/` + `SKILL.md` updates.

## Round 2

- **Verdict**: Approved
- All Round 1 Critical, Important, and Minor findings were resolved in `design.md` before M1 implementation.
