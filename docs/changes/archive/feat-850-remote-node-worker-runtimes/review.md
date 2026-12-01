# Stage 4 Review Verdict — `feat-850-remote-node-worker-runtimes`

- **Final Verdict**: **Approved** (`0 CRITICAL` / `0 WARNING`)
- **Review Plan**: Executed per `design.md` (G1: `change-code-review`, G2: `frontend-experience-review` + `product-journey-review` against live isolated stack `http://127.0.0.1:53089`).

## Round 1 Summary

- **G1 (`change-code-review`)**: `Changes Requested` (`0 CRITICAL` / `4 WARNING` / `4 NOTE`)
  - `W1`: Preserve `workerPolicy.default_runtime` during hot-apply in `apps/node/src/main.ts` and `packages/dsh-integration/src/agent-config.ts`.
  - `W2`: Invalidate `["settings", "nodes", nodeId, "create-state"]` in Web `NodeRuntimeSettingsSection` and `["settings", "agents"]` in Desktop `DesktopLocalComputerCard`.
  - `W3`: Include `invalid_node_runtime_settings` in `local-admin.ts` HTTP 422 mapping and ensure bridge 422 unit test exercises `bridgeUpdate` on a disk-valid model.
  - `W4`: Wrap `applyNodeRuntimeSettings` in `admissions++ / admissions--` to fence `LocalNodeBridge` hot-apply against `NodeUpdater.prepare`.
- **G2 (`frontend-experience-review` + `product-journey-review`)**: `Changes Requested` (`0 CRITICAL` / `3 WARNING` / `6 NOTE`)
  - Product journey on live `http://127.0.0.1:53089` passed (zero-restart Gateway PID stability verified, live sync to Agent Create page, negative 422 checks, clean restoration).
  - `W1`: Synchronous `saveMutation.onSuccess` (do not `await` cold `node-capabilities` refetch so `"保存中…"` and checkbox disabled state clear immediately when `"已免重启热更新生效。"` renders).
  - `W2`: Move `.node-runtime-sub` outside `.node-runtime-head` so `"刷新模型"` aligns top-right with the title on both `1280px` and `390px`.
  - `W3`: Localize save/refresh errors via `localizeNodeRuntimeError()` (no raw HTTP method/path leakage).

## Round 2 Closure

- **G1 Closure**: **Approved** (`0 CRITICAL` / `0 WARNING`) — all `W1–W4`, `NOTE 2/3`, and runtime dependency import boundary (`@nano/product-contracts` in `apps/im-server/src/control-routes.ts`) verified closed.
- **G2 Closure**: **Approved** (`0 CRITICAL` / `0 WARNING` / `0 open NOTE`) — all `W1–W3` and `NOTE 1–6` verified closed via source inspection and live headless-Chromium visual + interactive re-verification (`1280×840` & `390×844`) on `http://127.0.0.1:53089` with Gateway PID `57824` unchanged across live edits and clean restoration.

## Verification Evidence

- `pnpm build` & `pnpm typecheck`: passed
- `src/IM/frontend`: `npm run build` & Vitest (`node-runtime-settings-section.test.tsx`, `desktop-workspace.test.tsx`): 9/9 passed
- Backend/Runtime Vitest (`apps/node/tests/node-runtime-settings.test.ts`, `apps/im-server/tests/node-runtime-settings.test.ts`, `packages/dsh-integration/tests/runtime-settings-hot-apply.test.ts`): 5/5 passed
- Desktop Rust `cargo test --quiet`: 35/35 passed
- iOS `xcodebuild -only-testing:NanoIMTests/AgentContractsTests test`: 15/15 passed
- `NANO_TEST_BASE_REF=origin/develop pytest -m "not e2e" -q`: 168/168 passed
- `pnpm check:client-contracts`, `pnpm check:ios-runtime`, `ruff check .`, `ruff format --check .`, `python3 scripts/check_platform_parity.py`, `./scripts/docs-check`: passed
