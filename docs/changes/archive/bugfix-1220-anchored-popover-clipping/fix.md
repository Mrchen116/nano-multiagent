# bugfix-1220: Converge Anchored Popovers to Viewport-Clamped Portals & Fix Narrow-Column Clipping

## Problem Summary

In multi-pane desktop layouts (4-pane workspace with Group Settings / Thread / Tasks / Side Workspace open, or resized narrow panes), several transient popovers and dropdown menus were rendered in-flow with `position: absolute` inside `overflow: hidden` or `overflow-y: auto` ancestors while sizing against `100vw` or fixed minimums:

1. **Emoji & Sticker Picker (`EmojiPicker`) clipped in narrow chat & thread columns**:
   - `src/IM/frontend/src/styles/global.css` positioned `.chat-emoji-picker` as `position: absolute; left: 0; bottom: calc(100% + 10px); width: min(404px, calc(100vw - 24px))` inside `.chat-pane-composer-row`, while ancestor `.chat-pane` has `overflow: hidden`.
   - When Group Settings ("群聊信息"), Tasks rail, Thread, or Artifact Side Workspace narrowed the main chat column (min 340px) or Thread column (min 360px) below ~440px, the right half of the 404px emoji picker overflowed `.chat-pane` and was visually clipped ("穿模").
   - Simply shrinking the picker to `100%` of the column would squash the 8-column emoji grid and 4-column 64px sticker grid (~352px min content width).
2. **Conversation menus (`.chat-conversation-menu-items`) clipped inside narrow sidebar / chat pane**:
   - `NewConversationMenu` (`+`) and `DirectConversationMenu` (`···`) rendered `position: absolute; right: 0; width: max-content` inside `.chat-sidebar` (min 216px, `overflow: hidden`) and `.chat-pane` (`overflow: hidden`).
3. **Tasks dropdown popovers & field help tooltip clipped by panel/dialog containers**:
   - `.tasks-popover-menu` in `TaskFocusDesk` (scope/assignee/conversation filters and quick-capture target picker) and `TaskDetailDrawer` (`···` more menu) used `position: absolute; min-width: 220px` inside `overflow: hidden` ancestors (`.tasks-main`, `.tasks-detail-docked`, `.tasks-drawer-sheet`, `.tasks-drawer-inner`).
   - `.tasks-field-help-tip` in `TaskEditor` used `position: absolute; right: 0; max-width: min(240px, 72vw)` inside `.tasks-edit-dialog` (`overflow-y: auto`).
4. **Mention & Slash pickers unnecessarily lost 48px width in narrow columns**:
   - `.chat-mention-picker` and `.chat-slash-picker` used `left: 0; right: 48px`, squeezing narrow 340px columns down to ~252px despite floating above the composer row.

## Root Cause & Fix Plan

Converge transient anchored popovers onto one shared viewport-clamped positioning engine built on the existing `bindAnchoredPopover` module:

1. **Shared positioning engine (`src/IM/frontend/src/features/chat/components/bind-anchored-popover.ts`)**:
   - Extract and export `bindAnchoredPosition` (pure fixed-position geometry, placement flipping, viewport clamping, `ResizeObserver` on panel + anchor + layout container, scroll/resize tracking, and visible-to-hidden anchor detection), and support `"above-start"` / `"above-end"` alongside `"side" | "below" | "below-start"`.
   - Keep `bindAnchoredPopover` backwards-compatible on top of `bindAnchoredPosition` while adding IME composition guard (`isImeComposing`) to Escape dismissal.
   - Add a small reusable `<AnchoredPortal>` / positioning hook so menus and tooltips can portal to `document.body` cleanly without duplicating geometry code.
2. **Desktop `EmojiPicker` (Main Chat + Thread)**:
   - Portal desktop (`!isMobile`) `EmojiPicker` into `document.body` with `position: fixed`, anchored `"above-start"` to `triggerRef` (`gap: 10`, `viewportPadding: 12`), automatically clamped inside the viewport and tracked across pane/splitter resizes.
   - Preserve mobile docked layout (protecting iOS virtual keyboard alignment) and add defensive narrow-viewport grid responsiveness (`@media (max-width: 440px)`).
   - Portaling to `document.body` also automatically integrates with Desktop `overlay-occlusion.tsx` so native Electron BrowserViews occlude cleanly behind the picker.
3. **`NewConversationMenu` & `DirectConversationMenu`**:
   - Portal `.chat-conversation-menu-items` into `document.body` (`position: fixed`, anchored `"below"` to `trigger` with viewport clamping), updating `useConversationMenu` containment checks (`root` OR `menu`) so WebKit mousedown, Tab/blur, Escape, and outside pointerdown semantics remain intact.
4. **Tasks popovers & field help tooltip**:
   - Portal `.tasks-popover-menu` (all 4 menus in `TaskFocusDesk` + the `···` menu in `TaskDetailDrawer`) and `.tasks-field-help-tip` in `TaskEditor` into `document.body` with `position: fixed` and viewport clamping.
   - Guard `.tasks-more-dropdown` inside `TaskDetailDrawer`'s Radix `Dialog.Content` `onPointerDownOutside` / `onInteractOutside` so clicking portaled menu items never dismisses the drawer prematurely.
5. **Mention & Slash pickers**:
   - Keep `.chat-mention-picker` and `.chat-slash-picker` as direct children of `.chat-pane-composer-row` (preserving existing DOM contract) and change `right: 48px` to `right: 0` so narrow columns use the full composer width.

## Scope & Platform Parity

Platform-Parity-Exempt: This fix updates only Web/Desktop shared WebView floating popover positioning and CSS under `src/IM/frontend/src/`; Desktop (macOS) and Desktop (Windows) inherit the WebView UI with no native host changes, iOS uses native SwiftUI sheets/menus/pickers unaffected by CSS `overflow: hidden` clipping, and Node has no UI surface.

## Verification

- Targeted Vitest suite (21 files, 238/238 passed): `anchored-popover-clipping.test.tsx`, `default-emoji.test.tsx`, `use-conversation-menu.test.tsx`, `slash-and-menu-fixes.test.tsx`, `ime-guard-modals.test.tsx`, `agent-activity-popover.test.tsx`, `agent-health-ui.test.tsx`, `thread-chat-parity.test.tsx`, `thread-column.test.tsx`, `four-pane-workspace.test.tsx`, `chat-workspace.integration.test.tsx`, `agent-lifecycle.test.tsx`, plus all `src/features/tasks/*.test.tsx` (9 files including `task-wait.test.tsx`).
- `npm --prefix src/IM/frontend run build` (`tsc -b && vite build`): PASS
- `python scripts/check_source_size.py`: PASS (0 blocking)
