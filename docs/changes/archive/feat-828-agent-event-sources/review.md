# Gate 4 Review Record — `feat-828-agent-event-sources`

- **Change Unit**: `feat-828-agent-event-sources`（外部主动事件源与 Agent 事件触发机制 — M1 Core + M2 Gmail 统一交付）
- **Branch**: `unit/feat-828-agent-event-sources` (based on `origin/develop`)
- **Final Reviewed Commit**: `301315a6a`
- **Final Gate 4 Verdict**: **Approved** (`0 CRITICAL / 0 WARNING`)

---

## 1. Independent Review Groups & Rounds

### Group 1 — Code & Agent-Context Review
- **Round 1 (`df7cf2657`)**: `Changes Requested` — 4 CRITICAL, 5 WARNING, 4 NOTE:
  - **C1**: Crash-looping `local_plugin` emitted `running` immediately on spawn, clearing `last_alert_key` and spamming owner DM every backoff cycle.
  - **C2**: Disabling & re-enabling an Agent did not clear `gmail-cursor.json`, allowing replay of disabled-period mail.
  - **C3**: `propose_event_source` tool parameter schema declared `draft.webhook`/`draft.gmail` as opaque objects while IM enforced `.strict()` Zod schemas.
  - **C4**: `TaskExecutionDriver` `externalWake` did not exclude `'external_event'`, allowing untrusted external events to clear human `/stop`.
  - **W5–W9 & Notes**: `propose_event_source` execute throw & `request_key` test coverage; `UNIQUE(agent_id, request_key)` scoping; Fastify `bodyLimit: 65536` + IP rate limiting + disabled-source `rejected_count`; `observed_revision` monotonicity guard + `redirect_origin` validation + `NodeUpdater` pause/resume hooks; Gmail 429/5xx non-advancing `historyId`; PA-represented message exclusion; `formatUnreadEventsHint` reuse; `design.md` route table alignment.
- **Round 2 (`301315a6a`)**: **Approved** (`0 CRITICAL / 0 WARNING`, 2 non-blocking NOTEs: narrow async race between `resetCursor()` and an in-flight Gmail HTTP poll during `pauseAgent()`; live LLM request log boundary noted below). All 12 Round 1 items verified closed.

### Group 2 — Frontend Experience & Product Journey Review
- **Round 1 (`df7cf2657`)**: `Changes Requested` — 2 CRITICAL, 4 WARNING, 2 NOTE:
  - **C1 (P0)**: Nested `<form>` inside `AgentDetailPageContent`'s outer `<form data-testid="agent-detail">` caused Create/Edit submission to trigger native browser reload instead of `saveMutation`.
  - **C2**: Single-click `Delete` deleted sources immediately without a confirmation dialog.
  - **W3–W6 & Notes**: Hardcoded Simplified Chinese bypassing `useTranslation()`; missing `22px` top padding and 390px card wrapping; Gmail unconfigured-OAuth modal UX (duplicate leakage on retry) & missing inline `Authorize` CTA when `!secret_configured`; `EventSourceProposalCard` security boundary note, selective `font-mono`, intent-specific confirm CTA, optimistic fallback; empty-state secondary chat CTA; inline `Copy URL`; iOS copy alignment.
- **Round 2 (`301315a6a`)**: **Approved** (`0 CRITICAL / 0 WARNING`, 1 non-blocking NOTE on full-width colon punctuation in `event-source-proposal-card.tsx:117`). Independently re-verified on live isolated stack (`http://127.0.0.1:52825`, Desktop `1280x800` & Mobile `390x844`, `en` & `zh` locales): Create/Edit without reload, Delete confirmation with cancel/confirm, 0 CJK in EN, 22px top padding, 0px horizontal overflow at 390px, and graceful Gmail unconfigured-OAuth flow.

---

## 2. Verification & Test Evidence

- **Workspace Build, Typecheck & Contracts**:
  - `pnpm build` (all 8 workspace packages + `build-node-release.mjs`): **PASSED**
  - `pnpm typecheck` (all 8 workspace packages + `evals`): **PASSED**
  - `pnpm check:client-contracts`: **PASSED**
  - `pytest tests/contract/test_runtime_dependency_contract.py`: **14/14 PASSED**
  - `python3 scripts/check_platform_parity.py --base origin/develop`: **PASSED**
- **Backend Unit & Integration Tests**:
  - `packages/personal-assistant/tests/event-sources.test.ts`: **5/5 PASSED** (EventInboxStore, unread hint, zero-chat PA nightly review, Gmail bootstrap/incremental/404/429/`invalid_grant`/`resetCursor`)
  - `apps/node/tests/event-plugin-host.test.ts`: **1/1 PASSED** (`shell: false`, NDJSON parse, stability-gated `'starting'` -> `'running'`, crash restart, clean process-group stop)
  - `apps/im-server/tests/event-sources.test.ts`: **2/2 PASSED** (multi-instance CRUD, `single_thread` 409 rejection, Webhook auth/rotate/rate-limit/disabled rejection/offline drain/disable clear, alert dedupe across `'starting'`, Gmail OAuth 503 degradation & mock OAuth X25519 seal, proposals provenance/confirm/cancel)
  - `packages/dsh-integration/tests/external-event-security.test.ts`: **2/2 PASSED** (`humanInputs` exclusion, untrusted origin tagging, `global`-only tool registration, DSH hard-reject of `propose_event_source` in `external_event` turns, fail-closed approval even under `unattendedFallback: 'allow'`)
  - Regression suites (`task-execution.test.ts`, `proactive-coordinator.test.ts`, `heartbeat.test.ts`, `approval-sources.test.ts`, `builtin-skills.test.ts`, `node/capabilities.test.ts`): **PASSED**
- **Frontend & iOS**:
  - `src/IM/frontend`: `npm run build` & `vitest run` (`agent-event-sources-panel.test.tsx`, `chat-stream-reducer.test.ts`, `i18n.test.ts`): **43/43 PASSED**
  - `src/IM/ios`: `xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build`: **`** BUILD SUCCEEDED **`**
- **Isolated Live E2E Stack**:
  - Verified live offline-queued Webhook drain, live online Webhook push, live `local_plugin` subprocess spawn & NDJSON ingest into Node `event-inbox.sqlite3`, Gmail 503 degradation, and Playwright Desktop (`1280px`) + Mobile (`390px`) journeys in `en` and `zh`.

---

## 3. Honest Coverage Boundaries

1. **iOS Simulator Runtime UI Verification**: `xcrun simctl` is not installed on this development host, so iOS verification covers full Swift/Xcode simulator compilation (`BUILD SUCCEEDED`), platform parity (`check_platform_parity.py`), and static code/copy audit of `AgentEventSourcesView.swift`, `PersonalAgentManagementView.swift`, `AgentsView.swift`, `AgentConfigView.swift`, and `ChatMessageView.swift`. Interactive iOS Simulator gesture testing should be run on a host with CoreSimulator runtimes installed.
2. **Live `EventSourceProposalCard` in Chat Pane & Real-LLM Wire Logs**: `EventSourceProposalCard` and `WebhookTokenModal` were verified via unit tests and static inspection; live E2E browser runs tested Settings CRUD, Webhook delivery, and `local_plugin` execution without invoking a live external LLM provider to organically generate a proposal card mid-chat.
3. **Real Google OAuth Production Credentials**: Live E2E verified graceful 503 degradation without server Google OAuth credentials; full OAuth callback, state anti-replay, X25519 sealing, and incremental Gmail sync were verified against local mock OAuth/Gmail endpoints in integration tests (`apps/im-server/tests/event-sources.test.ts` and `packages/personal-assistant/tests/event-sources.test.ts`).

---

## 4. Post-Review Orthogonal Decoupling (User-Directed)

Following live end-to-end review with the user, `silent_inbox` consumption was decoupled to be strictly orthogonal from `schedule`, `heartbeat`, `proactive_review`, and `proactive_nightly`:
- Removed automatic 1-line unread event hint injection from `ProactiveCoordinator`, `Heartbeat`, and DSH `schedule-observation-sync`, as well as `ProactiveSyncObservationsResult.unread_events`, `formatUnreadEventsHint`, and `event_nightly` zero-chat wake coupling.
- `silent_inbox` events persist in `EventInboxStore` and are consumed strictly on demand via `events` (on user follow-up or inside dedicated `schedule` jobs created by the Agent itself), or batched source-side into `immediate_wake`.
- Updated `docs/specs/gateway/event-sources.md`, `nano-event-source-development/SKILL.md`, and regression tests in `packages/personal-assistant/tests/event-sources.test.ts`.
