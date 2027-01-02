# Gate 4 Review Summary — `feat-1280-agent-permission-modes`

- **Change Unit**: `feat-1280-agent-permission-modes` (Full)
- **Branch**: `unit/feat-1280-agent-permission-modes`
- **Base (`executed_base`)**: `7ef65066d` (`origin/develop`)
- **Validated Commit (`validated_at`)**: `92c4f92eba766264db0e934da597108739f1e249`
- **Overall Gate 4 Status**: **`Blocked (Inconclusive)`** *(Unit kept active / Draft PR — all code, contract, canonical spec delta, Web/Desktop live experience & product journey gates passed with 0 fixable defects; blocked solely on real-model `agent-context-review` end-to-end verification because this Windows host has `dev_host.py check -> configured: false` with no LLM API credentials. Awaiting owner `User-Waived` or credentialed real-model PA Q&A run before archiving and marking Ready.)*

---

## Gate Matrix (Three-State Verdicts)

| Review Group | Dimension | Verdict | Reviewer | Summary |
|---|---|---|---|---|
| Group 1 | `change-code-review` (full + integration) | **`pass`** (`Approved`) | Independent Group 1 Reviewer (R1 → R2 → R3 on `92c4f92eb`) | All 9 Round 1 findings (`G1-C1`–`G1-C4`, `G1-H1`–`G1-H2`, `G1-W1`–`G1-W3`) closed and verified; Round 3 delta (`f0c014d6f..92c4f92eb`) clean with 0 surviving defects. |
| Group 1 | `corrected-delta` | **`aligned`** (`Approved`) | Independent Group 1 Reviewer (R2 → R3 on `92c4f92eb`) | All 8 canonical specs under `docs/specs/{gateway,im}/` updated cleanly without conflicting legacy clauses (`tool-approval.md`, `agent-capabilities.md`, `agents-nodes.md`, `web-chat-ux.md`, `ios-client.md`, `personal-agent.md`, and overview specs). |
| Group 1 | `agent-context-review` (implementation mode) | **Static: `pass`** / **Real-model: `Blocked (Inconclusive)`** | Independent Group 1 Reviewer (R1 → R2 → R3 on `92c4f92eb`) | Static/contract & controlled-wire checks passed (`agent-management-context.test.ts` 2/2, `sync-builtin-skills.test.ts` 4/4, `pa-tool-contract.test.ts`, `inventory:contracts` 55/55). Real-model outbound request/trajectory verification blocked by unconfigured host (`dev_host.py check -> configured: false`). |
| Group 2 | `frontend-experience-review` | **`Approved`** | Independent Group 2 Reviewer (R1 → R2 on live `http://127.0.0.1:18790`, `92c4f92eb`) | Desktop (`1280x800`) and Mobile (`390x844`) visual hierarchy, full-width `RuntimeModePicker`, cold-cache pill hydration, elevated confirm dialog copy/shared-agent amber warning, toast de-duplication, and live pending `PermissionCard` footer link all verified clean. |
| Group 2 | `product-journey-review` | **`Approved`** | Independent Group 2 Reviewer (R1 → R2 on live `http://127.0.0.1:18790`, `92c4f92eb`) | Verified DSH 3-mode switch + confirm/downgrade + cross-tab WS sync, ACP native modes (`Ask`/`Auto`/`Turbo`) + reload persistence, Node default propagation, non-owner privacy isolation (UI + API 404), and live `ACP Live` pending approval card footer switch → mid-turn `mode_apply_timing: "next_turn"` deferral → manual approval → same-session `fake-acp-sess-1` continuation under `mode=turbo`. |

---

## Multi-Platform Parity Matrix (`check_platform_parity.py`)

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| agents/Web | synced | src/IM/frontend/src/features/settings/shared/runtime-mode-picker.test.tsx | Web/Desktop 统一接入 `RuntimeModePicker`、高权限二次确认与跨引擎切换权限重置提示（含 `agent-create.test.tsx` / `agent-detail-page.test.tsx`）。 |
| agents/iOS | synced | src/IM/ios/Tests/RuntimePermissionModesTests.swift | iOS 同步接入 `RuntimeModePickerRow` / `RuntimeModeSelectionSheet`、`PendingModeEscalation` 与跨引擎切换重置，由 macOS CI `Mini iOS` 编译与执行 XCTest。 |
| nodes/Web | synced | src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.test.tsx | Web/Desktop 节点设置引擎行统一内联「默认：…」权限模式切换与免重启热生效。 |
| nodes/iOS | synced | src/IM/ios/Tests/RuntimePermissionModesTests.swift | iOS `NodeRuntimeSettingsView` 同步支持逐引擎默认权限模式、高权限确认弹窗与未修改引擎不强制落盘。 |
| chat/Web | synced | src/IM/frontend/src/features/chat/components/permission-card.test.tsx | Web/Desktop 1:1 私聊顶部（含 `<640px` 移动端）常驻主人专属权限模式胶囊、待确认审批卡底部次要入口与主人专属切换提示。 |
| chat/iOS | synced | src/IM/ios/Tests/RuntimePermissionModesTests.swift | iOS 1:1 私聊导航栏与待确认审批卡底部同步接入 `ChatPermissionModeButton`（含 `personal` 工具保留与 WS 实时刷新）。 |
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本次变更仅涉及电脑运行引擎默认权限模式、每助手权限模式及主人专属 1:1 私聊入口；联系人/团队成员目录（`people`）不展示也不修改权限模式（保持主人私密边界），无需同步改动。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本次变更仅涉及电脑运行引擎默认权限模式、每助手权限模式及主人专属 1:1 私聊入口；iOS 联系人/同事目录（`people`）不展示权限模式以严守主人私密边界，无需同步改动。 |

---

## Key Local Verification Executed on `92c4f92eb`

- `pnpm build` & `pnpm typecheck` (all 9 workspace packages + `evals` + `scripts/contract-inventory`) — **PASS**
- `pnpm run check:client-contracts` & `pnpm inventory:contracts` (55 tests, 0 contract errors) — **PASS**
- `python -m pytest tests/contract/test_runtime_dependency_contract.py -q` (17 passed) — **PASS**
- `pnpm vitest run` across `product-contracts`, `dsh-integration` (`runtime-permission-modes`, `agent-management-context`), `cli-runtime`, `apps/node`, `apps/im-server`, `personal-assistant` (`sync-builtin-skills`, `configuration`) — **PASS**
- `src/IM/frontend`: `npx tsc -b`, Vitest (`runtime-mode-picker`, `permission-card`, `node-runtime-settings-section`, `agent-detail-page`, `agent-create`, `use-membership-cache`, `system-notice-message`), and `npm run build` — **PASS**
- `python scripts/change_unit_ids.py check`, `python scripts/check_source_size.py --base origin/develop --head HEAD` (0 blocks), `python scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD` — **PASS**
- Isolated live stack (`http://127.0.0.1:18790` + bound Node `e2e-feat1280-node`) verified via Playwright Chromium across desktop & mobile viewports, then cleanly shut down and temp directory removed (`TEMP_EXISTS=False`).

## Explicit Remaining Items Before Archive / Ready

1. **Real-model `agent-context-review` (`Blocked (Inconclusive)`)**: Verify PA Q&A & delegated `agent_management` / `agent_creation` / `crewden` flows with a live configured LLM API (reading real outbound requests/trajectories), OR record explicit owner `User-Waived` approval.
2. **macOS Xcode / CI `Mini iOS` & Desktop Rust Checks**: Verified remotely via GitHub Actions on the Draft PR (Windows host lacks macOS Xcode).
3. **Optional Non-Blocking Follow-Up**: Normalize legacy 7-key `features.plugin_management` diff on YAML-seeded CLI agents in `packages/cli-runtime/src/runtime/cli-main-runtime.ts:511` (noted as non-blocking WARNING by Group 2).
