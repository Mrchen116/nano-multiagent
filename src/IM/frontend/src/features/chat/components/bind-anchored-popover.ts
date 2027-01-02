import type { RefObject } from "react";
import { isImeComposing } from "../ime-guard";

type DismissEvent = PointerEvent | KeyboardEvent;

export type AnchoredPopoverPlacement =
  | "side"
  | "below"
  | "below-start"
  | "above-start"
  | "above-end";

export interface AnchoredPositionOptions {
  /** Preferred placement relative to the anchor element. Defaults to `"side"`. */
  placement?: AnchoredPopoverPlacement;
  /** Gap in CSS px between the anchor edge and the floating surface. Defaults to 8. */
  gap?: number;
  /** Minimum margin in CSS px from every viewport edge. Defaults to 8. */
  viewportPadding?: number;
  /** Custom anchor rect reader; defaults to `anchor.getBoundingClientRect()`. */
  measure?: () => DOMRect | undefined;
  /** Custom ResizeObserver factory (injectable for tests). */
  observeSize?: (reposition: () => void) => ResizeObserver | null;
  /** Invoked when a previously visible anchor collapses to 0x0 or detaches. */
  onAnchorHidden?: () => void;
}

const LAYOUT_CONTAINER_SELECTOR =
  ".chat-pane, .chat-sidebar, .chat-thread-column, .chat-workspace, .tasks-main, .tasks-drawer-sheet, .tasks-detail-docked, .tasks-edit-dialog, .group-settings-drawer";

/**
 * Keep a `position: fixed` portaled surface aligned to its trigger anchor and
 * clamped inside the viewport across resizes, splitter drags, and ancestor scrolls.
 *
 * Args:
 *   card: Ref to the floating popover/menu/tooltip element.
 *   anchor: Trigger element that the floating surface is anchored to.
 *   options: Placement, spacing, measurement, and hidden-anchor configuration.
 *
 * Returns:
 *   Cleanup function that disconnects observers and removes global listeners.
 */
export function bindAnchoredPosition(
  card: RefObject<HTMLElement | null>,
  anchor: HTMLElement,
  options: AnchoredPositionOptions = {},
): () => void {
  const {
    placement = "side",
    gap = 8,
    viewportPadding = 8,
    measure = (): DOMRect | undefined => anchor.getBoundingClientRect(),
    observeSize = (reposition: () => void): ResizeObserver | null =>
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition),
    onAnchorHidden,
  } = options;

  let wasVisible = false;

  function position() {
    const panel = card.current;
    if (!panel) return;
    if (!anchor.isConnected) {
      onAnchorHidden?.();
      return;
    }
    const rect = measure();
    if (!rect) return;
    const hasBox = rect.width > 0 || rect.height > 0;
    if (hasBox) {
      wasVisible = true;
    } else if (wasVisible) {
      onAnchorHidden?.();
      return;
    }

    const panelRect = panel.getBoundingClientRect();
    const panelW = panel.offsetWidth || panelRect.width;
    const panelH = panel.offsetHeight || panelRect.height;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.left;
    let top = rect.bottom + gap;

    if (placement === "above-start" || placement === "above-end") {
      left = placement === "above-end" ? rect.right - panelW : rect.left;
      const above = rect.top - gap - panelH;
      const below = rect.bottom + gap;
      const spaceAbove = rect.top - viewportPadding;
      const spaceBelow = vh - rect.bottom - viewportPadding;
      const preferBelow =
        above < viewportPadding &&
        (below + panelH <= vh - viewportPadding || spaceBelow > spaceAbove);
      top = preferBelow ? below : above;
    } else if (placement === "below" || placement === "below-start") {
      left = placement === "below" ? rect.right - panelW : rect.left;
      const above = rect.top - gap - panelH;
      const spaceAbove = rect.top - viewportPadding;
      const spaceBelow = vh - rect.bottom - viewportPadding;
      const preferAbove =
        top + panelH > vh - viewportPadding &&
        (above >= viewportPadding || spaceAbove > spaceBelow);
      if (preferAbove) {
        top = above;
      }
    } else {
      const rightSide = rect.right + gap + panelW <= vw - viewportPadding;
      const leftSide = rect.left - panelW - gap >= viewportPadding;
      if (rightSide || leftSide) {
        left = rightSide ? rect.right + gap : rect.left - panelW - gap;
        top = rect.top;
      }
    }

    const maxLeft = Math.max(viewportPadding, vw - panelW - viewportPadding);
    const maxTop = Math.max(viewportPadding, vh - panelH - viewportPadding);
    panel.style.left = `${Math.max(viewportPadding, Math.min(left, maxLeft))}px`;
    panel.style.top = `${Math.max(viewportPadding, Math.min(top, maxTop))}px`;
  }

  const resize = observeSize(position);
  if (resize) {
    if (card.current) resize.observe(card.current);
    resize.observe(anchor);
    const layoutContainer = anchor.closest(LAYOUT_CONTAINER_SELECTOR);
    if (layoutContainer instanceof HTMLElement && layoutContainer !== anchor) {
      resize.observe(layoutContainer);
    }
    const offsetParent = anchor.offsetParent;
    if (
      offsetParent instanceof HTMLElement &&
      offsetParent !== document.body &&
      offsetParent !== document.documentElement &&
      offsetParent !== anchor &&
      offsetParent !== layoutContainer
    ) {
      resize.observe(offsetParent);
    }
  }
  position();

  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  return () => {
    resize?.disconnect();
    window.removeEventListener("resize", position);
    window.removeEventListener("scroll", position, true);
  };
}

/**
 * Position a portaled card next to its trigger and bind focus, outside-click,
 * and IME-safe Escape dismissal for its mounted lifetime.
 *
 * Args:
 *   card: Ref to the floating popover element.
 *   anchor: Trigger element that opened the popover.
 *   dismiss: Callback invoked on outside pointerdown or Escape.
 *   measure: Optional anchor rect reader.
 *   observeSize: Optional ResizeObserver factory.
 *   placement: Preferred placement relative to `anchor`.
 *
 * Returns:
 *   Cleanup function releasing positioning observers and dismissal listeners.
 */
export function bindAnchoredPopover(
  card: RefObject<HTMLElement | null>,
  anchor: HTMLElement,
  dismiss: (event: DismissEvent) => void,
  measure = (): DOMRect | undefined => anchor.getBoundingClientRect(),
  observeSize = (reposition: () => void): ResizeObserver | null =>
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition),
  placement: AnchoredPopoverPlacement = "side",
): () => void {
  const unbindPosition = bindAnchoredPosition(card, anchor, {
    placement,
    measure,
    observeSize,
  });
  card.current?.focus({ preventScroll: true });

  function dismissOutside(event: PointerEvent) {
    const target = event.target;
    if (target instanceof Node && !card.current?.contains(target) && !anchor.contains(target)) {
      dismiss(event);
    }
  }

  function dismissKeyboard(event: KeyboardEvent) {
    if (isImeComposing(event)) return;
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    dismiss(event);
  }

  document.addEventListener("pointerdown", dismissOutside);
  document.addEventListener("keydown", dismissKeyboard, true);
  return () => {
    unbindPosition();
    document.removeEventListener("pointerdown", dismissOutside);
    document.removeEventListener("keydown", dismissKeyboard, true);
  };
}
