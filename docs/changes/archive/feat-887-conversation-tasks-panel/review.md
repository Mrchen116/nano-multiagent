# Independent Code Review Record — `feat-887-conversation-tasks-panel`

- **Change Unit**: `feat-887-conversation-tasks-panel`
- **Branch**: `unit/feat-887-conversation-tasks-panel` (base: `origin/develop`)
- **Reviewer**: Independent read-only Code Reviewer subagent (`change-code-review`)
- **Final Verdict**: **Approved** (`0 CRITICAL / 0 WARNING`, delta-specs aligned with current specs)

---

## Round 1 — Initial Full Implementation Review (`origin/develop..afba66cd8`)
- **Verdict**: `Issues Found` (`0 CRITICAL / 6 WARNING / 2 Nit`)
- **Findings**:
  1. `[WARNING]` Web `TaskDetailDrawer` expand-to-goal action (`tasks.focus.expandGoal`) omitted `{ conversationId: actionConversationId }`.
  2. `[WARNING]` Web `ConversationTasksPanel` revocation `useEffect` depended on unstable inline `onClose` / `onRevoked` callbacks.
  3. `[WARNING]` iOS `ConversationTasksView` attached `.navigationDestination(item: $panoramaTarget)` on an ancestor already hosting a pushed `NavigationLink` to `TaskDetailLoader`.
  4. `[WARNING]` iOS `TaskNodeView.related` omitted forwarding `showsDismissButton` and `actionConversationID`.
  5. `[WARNING]` iOS `ConversationTasksView` on 403/404 when pushed from `ChatInfoView` / `GroupTasksView` did not reset `canWrite`/`loaded` or fall back to `@Environment(\.dismiss)`.
  6. `[WARNING]` Missing regression tests for iOS `TaskActivity` legacy/enriched decoding & 9-status constants, Web eligibility/visibility state machine & `stale-while-error`, and server `root.wait` isolation / human DM / `proposed` fallback / inactive status `is_for_me` branches.
  7. `[Nit]` Web `canCreate` explicit `!dissolved_at` check; iOS `canWrite` positive `chat.can_write == true` check.

## Round 2 — Delta Re-Review (`afba66cd8..efb7e9104`)
- **Verdict**: **Approved** (`0 CRITICAL / 0 WARNING / 0 Nit`, delta-specs `aligned`)
- **Closure**: All 6 WARNINGs and 2 Nits verified fixed with independent test reruns (`task-conversation-activity.test.ts` 4/4, `conversation-tasks-panel.test.tsx` 7/7, iOS `NanoIMTests/TaskContractsTests` 11/11).

## Round 3 — Post-Visual-Feedback Delta Review (`efb7e9104..ed9239b4d`)
- **Verdict**: **Approved** (`0 CRITICAL / 0 WARNING`, 1 non-blocking Nit)
- **Scope**:
  - Switched in-chat task detail from modal overlay to non-modal `docked` presentation inside the right rail (`aria-modal="false"`, `hideCloseButton`, no backdrop dimming over left chat).
  - Extracted shared `SystemNoticeBody` for `ThreadColumn` rich system-notice rendering and added `plainPreviewText` to unwrap task markdown links & truncated tags in sidebar/thread previews.
- **Nit Closure**: Added `event.defaultPrevented || event.isComposing` guard on the panel `Escape` key handler in `6dd2c19ef` prior to archival.
