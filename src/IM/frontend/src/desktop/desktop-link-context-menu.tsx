import { Copy, ExternalLink, PanelRight } from "lucide-react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../i18n";
import { openDesktopExternal } from "./desktop-api";
import { openDesktopWebLink } from "./desktop-link-router";

export interface DesktopExternalLinkMenuState {
  url: string;
  x: number;
  y: number;
}

/** Desktop-only right-click context menu for external http(s) links inside main-ui. */
export function DesktopLinkContextMenu({
  menu,
  onClose,
}: {
  menu: DesktopExternalLinkMenuState | null;
  onClose(): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".desktop-link-ctx-menu")) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const left = Math.max(8, Math.min(menu.x, window.innerWidth - 220));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - 136));

  return createPortal(
    <div
      className="artifact-tab-menu desktop-link-ctx-menu"
      role="menu"
      data-testid="desktop-link-context-menu"
      data-sidebar-occluder="true"
      style={{ position: "fixed", left, top, zIndex: 1300 }}
    >
      <button
        type="button"
        role="menuitem"
        className="artifact-tab-menu-item"
        onClick={() => {
          onClose();
          void openDesktopWebLink(menu.url, { forceSidebar: true }).catch(() => {});
        }}
      >
        <span className="artifact-tab-menu-label">
          <PanelRight size={13} />
          <span>{zh ? "在侧边栏打开" : "Open in sidebar"}</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="artifact-tab-menu-item"
        onClick={() => {
          onClose();
          void openDesktopExternal(menu.url).catch(() => {});
        }}
      >
        <span className="artifact-tab-menu-label">
          <ExternalLink size={13} />
          <span>{zh ? "在系统浏览器打开" : "Open in system browser"}</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="artifact-tab-menu-item"
        onClick={() => {
          onClose();
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(menu.url).catch(() => {});
          }
        }}
      >
        <span className="artifact-tab-menu-label">
          <Copy size={13} />
          <span>{zh ? "复制链接地址" : "Copy link address"}</span>
        </span>
      </button>
    </div>,
    document.body,
  );
}
