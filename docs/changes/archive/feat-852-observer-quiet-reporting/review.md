# Review: feat-852-observer-quiet-reporting

## Combined Code Review (`change-code-review`) & Agent Context Review (`agent-context-review`)

- **Reviewer**: independent subagent (`aa0bd3f3-642d-43a5-9a5c-3a09d50265f5`)
- **Worktree**: `.worktrees/feat-852-observer-quiet-reporting` (branch `unit/feat-852-observer-quiet-reporting`)
- **Verdict**: **Approved** — `0 CRITICAL / 0 WARNING / 1 NIT (non-blocking)`
- **Canonical Spec Merge (`corrected-delta`)**: **`aligned`** (zero dropped existing Scenarios)
- **Agent Context Review**: **Approved (deterministic assembly & static prompt)** — `0 CRITICAL / 0 WARNING / 0 NIT`

### Verification Summary

| Scope | Command | Result |
|---|---|---|
| Workspace build | `pnpm -r build` | Passed |
| Product contracts | `pnpm exec vitest run packages/product-contracts/tests/` | Passed (incl. `observer-excluded-from-global-badge`) |
| IM server | `pnpm exec vitest run apps/im-server/tests/notification-parity.test.ts apps/im-server/tests/conversation-search.test.ts apps/im-server/tests/personal-agent.test.ts` | Passed |
| Personal Assistant | `pnpm exec vitest run packages/personal-assistant/tests/inbox.test.ts packages/personal-assistant/tests/personal-assistant.test.ts packages/personal-assistant/tests/global-agent.test.ts` | Passed |
| DSH integration | `pnpm exec vitest run packages/dsh-integration/tests/personal-security.test.ts` | Passed (13/13) |
| Web frontend | `cd src/IM/frontend && npx tsc -b && npx vitest run src/features/chat/components/conversation-sidebar.test.tsx src/features/chat/hooks/use-global-message-toast.test.tsx src/features/notifications/client-parity-conformance.test.tsx` | Passed (55/55) |
| Desktop (Rust) | `cd apps/desktop && cargo test notifications` | Passed (4/4) |
| iOS (Swift / Simulator) | `NANO_IOS_SIMULATOR_ID=1CE31893-672F-495A-B2B5-3ACF39A7A257 ./src/IM/ios/scripts/build.sh unit-test` | Passed (`** TEST SUCCEEDED **`, incl. `ConventionsParityTests`) |
| Runtime dependency contract | `python3 -m pytest tests/contract/test_runtime_dependency_contract.py` | Passed (15/15) |
| Documentation integrity | `./scripts/docs-check` | Passed (`246 maintained Markdown sources, 75 required routes`) |
| Five-platform parity gate | `python3 scripts/check_platform_parity.py --head-ref unit/feat-852-observer-quiet-reporting` | Passed (32 changed files) |

### Key Review Highlights

1. **Unified observer suppression**: `apps/im-server/src/notification-projector.ts` requires `participant` for both `permission.request` and `message.*`, forcing `eligible: false, conversation_unread: 0` across Web, Desktop (macOS/Windows), and iOS while keeping realtime `/im/ws/user` frames flowing for active observer views.
2. **Web cold-cache & fallback parity**: `use-global-message-toast.ts` silently invalidates `["chat", "conversations"]` for cold-cache newly created observer chats, silently patches warm observer previews from `payload` with `(false, 0)`, and guards `!cachedConversation?.is_observer` on both `setAgentCompletionCandidate` and `surfaceCandidate` in the legacy no-`hint` fallback path.
3. **List classification & search parity**: Web (`chat-types.ts`, `conversation-sidebar.tsx`), iOS (`ChatModels.swift`, `ChatListView.swift`, `ChatStore.swift`), and IM server (`message-search.ts`, `messaging.ts`) consistently map all `is_observer` directs to `agent-network`/`network`, exclude them from non-search `all`, preserve search hits and `/chat/<cid>` deep links, and exclude `is_observer` from cross-platform unread badge totals (`client-parity.ts`, `notifications.rs`, `ChatModels.swift`).
4. **PA context assembly & restraint**: `PersonalAgents.sourceFacts()` remains untouched; `ownerReadLink()` serves `admitSource()` (fallback) and `conversations(action="info")` (live revocation override via `global-agent.ts:1149-1161` -> `inbox.ts:873-895`), omitting both fields on owner's own PA DM. `personal-security.ts` adds ~36 static words in `nano-personal-agent` (order 805), root-PA-only and cache-prefix safe.
5. **Non-blocking note (`NIT-1`)**: Desktop Rust legacy no-`notification_hint` fallback (`apps/desktop/src/notifications.rs:1582-1595`) is unreachable against current IM servers because `notification-projector.ts` always emits `notification_hint` for all 4 candidate event types; kept untouched to preserve minimal diff.

### Explicitly Unverified Boundaries

- Real-LLM multi-turn trajectory testing of PA's link-restraint compliance ("share once on initial report / new substantive outcome, do not repeat across follow-up turns") was not run; deterministic context assembly, revocation override, and root-PA-only static prompt injection are fully verified.
- Full-stack live GUI walkthrough across Web/Desktop/iOS was not required by `design.md` Runbook because no layout/visual structure changed; cross-platform contracts and simulator/Vitest/Cargo unit suites cover all affected behaviors.
