import { useEffect, useRef } from "react";

/**
 * feat-484-M2: pane-level mouse context menu with focus management.
 *
 * - Positions itself from the right-click anchor and clamps to viewport.
 * - Closes on outside mousedown or window resize.
 * - Auto-focuses the first enabled menuitem and supports ArrowUp/ArrowDown/Home/End roving.
 */
export function ContextMenu({
  anchor,
  onClose,
  children,
}: {
  anchor: { x: number; y: number };
  onClose: () => void;
  children: React.ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    function handleMouseDown(e: globalThis.MouseEvent) {
      if (!menu!.contains(e.target as Node)) {
        // Prevent the default action of the outside click (e.g. text selection)
        // from interfering with the dismiss intent.
        e.preventDefault();
        onClose();
      }
    }

    function handleResize() {
      onClose();
    }

    function handleKeyDown(e: globalThis.KeyboardEvent) {
      const items = Array.from(
        menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')
      );
      if (items.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const idx = active ? items.indexOf(active) : -1;
      let nextIdx = idx;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        nextIdx = (idx + 1) % items.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        nextIdx = idx <= 0 ? items.length - 1 : idx - 1;
      } else if (e.key === "Home") {
        e.preventDefault();
        nextIdx = 0;
      } else if (e.key === "End") {
        e.preventDefault();
        nextIdx = items.length - 1;
      }
      if (nextIdx !== idx && items[nextIdx]) {
        items[nextIdx].focus();
      }
    }

    const items = Array.from(
      menu.querySelectorAll<HTMLElement>('[role="menuitem"]')
    );
    items[0]?.focus();

    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("resize", handleResize);
    menu.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("resize", handleResize);
      menu.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={(el) => {
        menuRef.current = el;
        if (el) {
          const { x, y } = anchor;
          const menuWidth = el.offsetWidth || 160;
          const menuHeight = el.offsetHeight || 80;
          el.style.left = `${Math.min(Math.max(8, x), Math.max(8, window.innerWidth - menuWidth))}px`;
          el.style.top = `${Math.min(Math.max(8, y), Math.max(8, window.innerHeight - menuHeight))}px`;
        }
      }}
      role="menu"
      tabIndex={-1}
      className="chat-message-menu"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {children}
    </div>
  );
}
