import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

/** Manage focus and dismissal for the accessible conversation menus. */
export function useConversationMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const preventFocusDrop = (event: MouseEvent) => {
      // Prevent macOS/iOS WebKit from dropping menu focus (relatedTarget=null)
      // on primary mousedown inside root (both menu items and open trigger).
      if (event.button === 0 && root.current?.contains(event.target as Node)) {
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
    if (!root.current?.contains(event.relatedTarget as Node)) setOpen(false);
  }

  return { open, setOpen, root, trigger, menuProps: { ref: menu, onKeyDown: menuKeyDown, onBlur } };
}
