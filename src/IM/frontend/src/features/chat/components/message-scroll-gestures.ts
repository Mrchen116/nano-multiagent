import { CHAT_NAVIGATE_MESSAGE_EVENT } from "./message-navigation";

const TOUCH_UPWARD_SLOP_PX = 2;
const OVERLAY_SCROLLBAR_HIT_PX = 12;

/** Subscribe to actual browsing gestures. Layout changes alone cannot interrupt a jump. */
export function listenForMessageBrowsing(el: HTMLElement, interrupt: (intent?: "navigation") => void) {
  let activeTouchId: number | null = null;
  let minTouchY: number | null = null;

  const resetTouch = () => {
    activeTouchId = null;
    minTouchY = null;
  };
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) interrupt();
  };
  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      resetTouch();
      return;
    }
    const touch = event.touches[0]!;
    activeTouchId = touch.identifier;
    minTouchY = touch.clientY;
  };
  const onTouchMove = (event: TouchEvent) => {
    if (activeTouchId === null || event.touches.length !== 1) {
      resetTouch();
      return;
    }
    const touch = event.touches[0]!;
    if (touch.identifier !== activeTouchId) {
      resetTouch();
      return;
    }
    // Track the running minimum Y so slow 120Hz drags accumulating > slop still interrupt.
    minTouchY = Math.min(minTouchY ?? touch.clientY, touch.clientY);
    if (touch.clientY > minTouchY + TOUCH_UPWARD_SLOP_PX) {
      interrupt();
    }
  };
  const onTouchEnd = (event: TouchEvent) => {
    if (
      event.touches.length === 0
      || (activeTouchId !== null && !Array.from(event.touches).some((t) => t.identifier === activeTouchId))
    ) {
      resetTouch();
    }
  };
  const onPointerDown = (event: PointerEvent) => {
    if (el.scrollHeight <= el.clientHeight) return;
    if (event.button === 1) {
      interrupt();
      return;
    }
    if (event.pointerType === "touch" || event.button !== 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || event.clientX > rect.right) return;
    const hasClassicScrollbar = el.offsetWidth > el.clientWidth + el.clientLeft;
    const hitClassicScrollbar = hasClassicScrollbar && event.clientX >= rect.left + el.clientLeft + el.clientWidth;
    const hitOverlayScrollbar = !hasClassicScrollbar && event.target === el && event.clientX >= rect.right - OVERLAY_SCROLLBAR_HIT_PX;
    if (hitClassicScrollbar || hitOverlayScrollbar) {
      interrupt();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target
      && (target.tagName === "INPUT"
        || target.tagName === "TEXTAREA"
        || target.tagName === "SELECT"
        || target.isContentEditable
        || target.closest('[role="menu"], [role="listbox"], [role="combobox"], [role="textbox"], [role="tablist"], [role="tree"]'))
    ) {
      return;
    }
    if (
      event.key === "ArrowUp"
      || event.key === "PageUp"
      || event.key === "Home"
      || (event.key === " " && event.shiftKey)
    ) {
      interrupt();
    }
  };

  const onNavigateMessage = () => interrupt("navigation");

  el.addEventListener("wheel", onWheel, { passive: true });
  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchmove", onTouchMove, { passive: true });
  el.addEventListener("touchend", onTouchEnd, { passive: true });
  el.addEventListener("touchcancel", resetTouch, { passive: true });
  el.addEventListener("pointerdown", onPointerDown, { passive: true });
  el.addEventListener("keydown", onKeyDown);
  el.addEventListener(CHAT_NAVIGATE_MESSAGE_EVENT, onNavigateMessage);
  return () => {
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchmove", onTouchMove);
    el.removeEventListener("touchend", onTouchEnd);
    el.removeEventListener("touchcancel", resetTouch);
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("keydown", onKeyDown);
    el.removeEventListener(CHAT_NAVIGATE_MESSAGE_EVENT, onNavigateMessage);
  };
}
