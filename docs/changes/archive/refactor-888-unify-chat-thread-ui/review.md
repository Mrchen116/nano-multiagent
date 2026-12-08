# Code & Experience Review — `refactor-888-unify-chat-thread-ui`

## 1. Independent Code Review (`change-code-review`)

- **Reviewer**: Independent read-only Code Reviewer subagent (`b732a919-8ff1-434f-8497-9c2e61d372e0`)
- **Round 1 (`4f42b4486`)**: `Issues Found` (2 `CRITICAL`, 1 `WARNING`, 2 `NOTE`)
  1. `[CRITICAL]` `MentionPicker` outside-click listener erased trailing `@...` text from draft via `MENTION_RE` even when `filtered.length === 0` or clicking Send / another composer.
  2. `[CRITICAL]` Dissolved groups, read-only public groups, and restricted-agent chats showed no read-only notice inside `ThreadColumn` (`readOnlyBanner` only covered `lifecycleNotice` and `is_observer`).
  3. `[WARNING]` Thread ContextMenu exposed Reply on `running` / `failed` messages (`onMenuRequest` lacked `canReplyMessage` check).
  4. `[NOTE]` `source === "thread"` ContextMenu cleanup only watched `openThreadId`, not message removal or `denied` transitions.
  5. `[NOTE]` Unused legacy `.chat-thread-reply-action` CSS rules remained in `global.css`.
- **Fixes (`1c814fde3`)**:
  - Replaced destructive `MentionPicker` dismissal with non-destructive `dismissedMentionDraft` (`mentionDismissed = dismissedMentionDraft === draft`) and `mentionVisible` gating; added `isVisible` guards inside `MentionPicker`.
  - Extracted `writeBlockedNotice` in `MessagePane` and composed `threadReadOnlyNotice` for `ThreadColumn` without duplicating it in `MessagePane`.
  - Gated Thread ContextMenu `onReply` with `canReplyMessage(message)` in both `ThreadColumn` and `MessagePane`.
  - Wired `activeMenuMessageId` + `onDismissMenu` into `ThreadColumn` so an open Thread ContextMenu dismisses when the message disappears or the thread becomes `denied`.
  - Removed unused `.chat-thread-reply-action` rules and redundant `.chat-thread-message:hover .chat-message-toolbar` override in `global.css`.
  - Added regression tests in `src/IM/frontend/src/features/chat/components/thread-chat-parity.test.tsx` (371 lines <= 400 cap).
- **Round 2 (`4f42b4486..1c814fde3`)**: **`Approved`** (`0 CRITICAL / 0 WARNING / 0 surviving findings`; both delta-specs `aligned`).

## 2. Frontend Experience Review (`frontend-experience-review`)

- **Environment**: Isolated worktree E2E stack (`./scripts/e2e-up.sh --profile default`), headless Chromium Playwright verification across desktop (`1440×900`) and mobile (`390×844`), torn down cleanly with `./scripts/e2e-down.sh`.
- **Verified Journeys**:
  - Desktop (`1440×900`): Opened Thread alongside main timeline; verified hover toolbar & right-click pane-level `ContextMenu` (`Reply`, `Copy`; no Fork or OpenThread), Thread `SlashPicker` (`/`), `Escape` layering (first `Escape` closes `SlashPicker` without closing `ThreadColumn`), and Thread `@mention` highlight mirror + `MentionPicker`.
  - Mobile (`390×844`): Opened full-screen Thread view, verified header, message list, time divider, and bottom `ChatComposer` layout with zero overflow or console page errors.
  - Visual polish caught from screenshot inspection: removed redundant `.chat-thread-message:hover .chat-message-toolbar` override so Thread inherits `.chat-bubble-card` hover/focus and `.im-code-block:hover` suppression identically to main chat.

## 3. Verification Summary

- `cd src/IM/frontend && npm run build` (`tsc -b && vite build`) — passed.
- `cd src/IM/frontend && npx vitest run --maxWorkers=3 src/features/chat/` — **69/69 files, 857/857 tests passed**.
- `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination "platform=iOS Simulator,name=iPhone 17 Pro" -only-testing:NanoIMTests/ChatTextTests test` — **7/7 tests passed**.
- `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q` — **17/17 passed**.
- `python3 scripts/docs_check.py`, `python3 scripts/check_platform_parity.py --base-ref origin/develop`, and `python3 scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/refactor-888-unify-chat-thread-ui` — verified clean.
