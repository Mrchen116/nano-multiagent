import type { RefObject } from "react";

type DismissEvent = PointerEvent | KeyboardEvent;

/** Position the portaled card next to its trigger and subscribe for its mounted lifetime. */
export function bindAnchoredPopover(
  card: RefObject<HTMLElement | null>,
  anchor: HTMLElement,
  dismiss: (event: DismissEvent) => void,
  measure = (): DOMRect | undefined => anchor.getBoundingClientRect(),
  observeSize = (reposition: () => void): ResizeObserver | null =>
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition),
  placement: "side" | "below" | "below-start" = "side",
) {
  function position() {
    const rect = measure();
    const panel = card.current;
    if (!rect || !panel) return;
    const gap = 8;
    let left = rect.left;
    let top = rect.bottom + gap;
    if (placement === "below" || placement === "below-start") {
      left = placement === "below" ? rect.right - panel.offsetWidth : rect.left;
      const above = rect.top - gap - panel.offsetHeight;
      if (top + panel.offsetHeight > window.innerHeight - gap && above >= gap) top = above;
    } else {
      const rightSide = rect.right + gap + panel.offsetWidth <= window.innerWidth - gap;
      const leftSide = rect.left - panel.offsetWidth - gap >= gap;
      if (rightSide || leftSide) {
        left = rightSide ? rect.right + gap : rect.left - panel.offsetWidth - gap;
        top = rect.top;
      }
    }
    panel.style.left = `${Math.max(gap, Math.min(left, window.innerWidth - panel.offsetWidth - gap))}px`;
    panel.style.top = `${Math.max(gap, Math.min(top, window.innerHeight - panel.offsetHeight - gap))}px`;
  }

  const resize = observeSize(position);
  if (resize && card.current) resize.observe(card.current);
  position();
  card.current?.focus({ preventScroll: true });

  function dismissOutside(event: PointerEvent) {
    const target = event.target;
    if (target instanceof Node && !card.current?.contains(target) && !anchor.contains(target)) dismiss(event);
  }

  function dismissKeyboard(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    dismiss(event);
  }

  document.addEventListener("pointerdown", dismissOutside);
  document.addEventListener("keydown", dismissKeyboard, true);
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  return () => {
    resize?.disconnect();
    document.removeEventListener("pointerdown", dismissOutside);
    document.removeEventListener("keydown", dismissKeyboard, true);
    window.removeEventListener("resize", position);
    window.removeEventListener("scroll", position, true);
  };
}
