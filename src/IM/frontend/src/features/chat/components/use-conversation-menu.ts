import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";

/** Manage focus and dismissal for the accessible conversation menus. */
export function useConversationMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pointerInsideRoot = useRef(false);

  useEffect(() => {
    if (!open) {
      pointerInsideRoot.current = false;
      return;
    }
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (root.current?.contains(event.target as Node)) {
        // Track in-root presses so macOS WebKit's button blur (relatedTarget=null)
        // during trigger or menuitem mousedown does not close the menu before click.
        pointerInsideRoot.current = true;
      } else {
        pointerInsideRoot.current = false;
        setOpen(false);
      }
    };
    const clearPointer = () => {
      pointerInsideRoot.current = false;
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", clearPointer, true);
    window.addEventListener("pointercancel", clearPointer, true);
    return () => {
      pointerInsideRoot.current = false;
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", clearPointer, true);
      window.removeEventListener("pointercancel", clearPointer, true);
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

  function onMouseDown(event: MouseEvent) {
    // Prevent macOS WebKit from dropping focus off the menu before click runs
    // and keep keyboard focus inside the menu for checkbox items like Pin/Mute.
    event.preventDefault();
  }

  function onBlur(event: FocusEvent) {
    if (pointerInsideRoot.current) return;
    if (!root.current?.contains(event.relatedTarget as Node)) setOpen(false);
  }

  return { open, setOpen, root, trigger, menuProps: { ref: menu, onKeyDown: menuKeyDown, onMouseDown, onBlur } };
}
