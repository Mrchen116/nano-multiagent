# Review: bugfix-992-web-mobile-chat-ux-fixes

- Change Unit: `bugfix-992-web-mobile-chat-ux-fixes`
- Branch: `unit/bugfix-992-web-mobile-chat-ux-fixes`
- Reviewed HEAD: `a03e68fdb4e3299b73cdd49ec85f37f27a99f150`
- Gate 2 Design Review: `Approved` (Round 3 closure, `0 CRITICAL / 0 WARNING`)

## Gate 4 Review Summary

| Group | Scope | Reviewer | Round | Verdict | Findings |
|---|---|---|---|---|---|
| Group 1 | Code & Delta-Spec (`change-code-review`) | Independent subagent (`5e976500`) | Round 2 (closure) | Approved | 0 CRITICAL / 0 WARNING (`delta-spec: aligned`) |
| Group 2 | Frontend Experience & Product Journey (`frontend-experience-review` + `product-journey-review`) | Independent subagent (`68d7feff`) | Round 1 | Approved | 0 CRITICAL / 0 WARNING / 2 NOTE (pre-existing) |

## Closure Record (Group 1 Round 1 -> Round 2)

- `G4-W1` (`closed`): `message-pane.tsx` uses render-updated `settleScrollToBottomRef` for both `onScrollEnd` and the `700ms` fallback timer so messages arriving mid-smooth-scroll report the latest read boundary on settle; `openForwardModal` uses `closeActionSurface("branch")`.
- `G4-W2` (`closed`): `conversation-sidebar.tsx` row `onContextMenu` passes `allowPin: c.id !== personalConversationId` and clears any previously open menu on early return.
- `G4-W3` (`closed`): Removed dead `Harness` render in `slash-and-menu-fixes.test.tsx`; added tests for Reply/Open Thread focus retention after `rAF`, `MentionDirectory` identical-contacts polling stability (`directoryKey`), own-PA `queryByRole("menu")` absence, and mid-smooth-scroll read boundary reporting on `scrollend`. Both new test files stay `< 400` lines (`388` and `388`).

## Verification Evidence

- Full Web Vitest on implementation commit `c41e9dd34`: `204/204` files, `2009/2009` tests passed.
- Targeted Vitest on final HEAD `a03e68fdb` (`slash-and-menu-fixes.test.tsx`, `draft-sidebar-scroll-fixes.test.tsx`, `conversation-sidebar.test.tsx`, `message-pane.test.tsx`): `4/4` files, `165/165` tests passed.
- Frontend build (`tsc -b && vite build`): passed.
- Contract tests (`tests/contract/test_ci_change_scope_contract.py`, `tests/contract/test_runtime_dependency_contract.py`): `118/118` passed.
- Live Chromium desktop (`1440×900`) & mobile (`390×844`, touch long-press) verification against isolated E2E stack (`http://127.0.0.1:55071`), recorded to `~/.cache/nano-evidence/journeys/bugfix-992-web-mobile-chat-ux-fixes/01-web-mobile-ux.mp4` + 5 screenshots (`0` uncaught `pageerror`, `0` post-login console errors).
- E2E stack stopped cleanly via `./scripts/e2e-down.sh` after Gate 4 Group 2 completion.
