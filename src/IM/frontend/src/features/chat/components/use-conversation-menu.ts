import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { isImeComposing } from "../ime-guard";
import { bindAnchoredPosition } from "./bind-anchored-popover";

/**
 * Manage portaled positioning, WebKit focus retention, and dismissal for
 * accessible conversation menus.
 */
export function useConversationMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  function isInsideMenuOrRoot(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false;
    return Boolean(root.current?.contains(target) || menu.current?.contains(target));
  }

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    return bindAnchoredPosition(menu, trigger.current, {
      placement: "below",
      gap: 6,
      viewportPadding: 8,
      onAnchorHidden: () => setOpen(false),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!isInsideMenuOrRoot(event.target)) setOpen(false);
    };
    const preventFocusDrop = (event: MouseEvent) => {
      // Prevent macOS/iOS WebKit from dropping menu focus (relatedTarget=null)
      // on primary mousedown inside root or the portaled menu surface.
      if (event.button === 0 && isInsideMenuOrRoot(event.target)) {
        event.preventDefault();
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("mousedown", preventFocusDrop, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("mousedown", preventFocusDrop, true);
    };
  }, [open]);

  function menuKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      if (isImeComposing(event.nativeEvent)) return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  }

  function onBlur(event: FocusEvent) {
    if (!isInsideMenuOrRoot(event.relatedTarget)) setOpen(false);
  }

  return { open, setOpen, root, trigger, menuProps: { ref: menu, onKeyDown: menuKeyDown, onBlur } };
}
