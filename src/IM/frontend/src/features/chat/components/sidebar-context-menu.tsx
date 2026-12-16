import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import type { Conversation } from "../chat-types";

export interface SidebarContextActionAvailability {
  allowPin?: boolean;
  hasPin?: boolean;
  hasMute?: boolean;
  hasMarkRead?: boolean;
  hasDistill?: boolean;
}

/** Check whether a conversation row can open the sidebar quick-action context menu. */
export function hasSidebarContextActions(
  conversation: Conversation,
  {
    allowPin = true,
    hasPin = false,
    hasMute = false,
    hasMarkRead = false,
    hasDistill = false,
  }: SidebarContextActionAvailability,
): boolean {
  const blockedWrite = Boolean(conversation.is_observer) || conversation.is_member === false;
  const canPin = !blockedWrite && allowPin && hasPin;
  const canMute = !blockedWrite && hasMute;
  const hasUnread =
    conversation.unread_count > 0 ||
    (conversation.main_unread_count ?? 0) > 0 ||
    (conversation.unread_thread_count ?? 0) > 0;
  const canMarkRead = !blockedWrite && hasMarkRead && hasUnread;
  return canPin || canMute || canMarkRead || hasDistill;
}

export interface SidebarRowContextMenuProps {
  conversation: Conversation;
  anchor: { x: number; y: number };
  allowPin?: boolean;
  onTogglePin?(conversation: Conversation): void;
  onToggleMute?(conversation: Conversation): void;
  onMarkRead?(conversation: Conversation): void;
  onEnterDistillMode?(conversationId: string): void;
  onClose(): void;
}

const VIEWPORT_PADDING_PX = 8;

/**
 * Viewport-clamped sidebar right-click menu supporting Pin/Unpin, Mute/Unmute,
 * authoritative Mark as Read, and (only when explicitly enabled) Distill to Skill.
 */
export function SidebarRowContextMenu({
  conversation,
  anchor,
  allowPin = true,
  onTogglePin,
  onToggleMute,
  onMarkRead,
  onEnterDistillMode,
  onClose,
}: SidebarRowContextMenuProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: anchor.x,
    top: anchor.y,
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_PADDING_PX, window.innerWidth - rect.width - VIEWPORT_PADDING_PX);
    const maxTop = Math.max(VIEWPORT_PADDING_PX, window.innerHeight - rect.height - VIEWPORT_PADDING_PX);
    setPos({
      left: Math.min(Math.max(VIEWPORT_PADDING_PX, anchor.x), maxLeft),
      top: Math.min(Math.max(VIEWPORT_PADDING_PX, anchor.y), maxTop),
    });
  }, [anchor.x, anchor.y]);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent | PointerEvent) {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onClose();
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    function handleScroll() {
      onClose();
    }
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [onClose]);

  const blockedWrite = Boolean(conversation.is_observer) || conversation.is_member === false;
  const canPin = !blockedWrite && allowPin && Boolean(onTogglePin);
  const canMute = !blockedWrite && Boolean(onToggleMute);
  const hasUnread =
    conversation.unread_count > 0 ||
    (conversation.main_unread_count ?? 0) > 0 ||
    (conversation.unread_thread_count ?? 0) > 0;
  const canMarkRead = !blockedWrite && Boolean(onMarkRead) && hasUnread;
  const canDistill = Boolean(onEnterDistillMode);

  if (!canPin && !canMute && !canMarkRead && !canDistill) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Conversation actions"
      className="chat-sidebar-context-menu"
      style={{ left: pos.left, top: pos.top }}
      onClick={(event) => event.stopPropagation()}
    >
      {canPin && (
        <button
          type="button"
          role="menuitem"
          className="chat-sidebar-context-menu-item"
          onClick={() => {
            onClose();
            onTogglePin?.(conversation);
          }}
        >
          {conversation.is_pinned ? (zh ? "取消置顶" : "Unpin") : zh ? "置顶" : "Pin"}
        </button>
      )}
      {canMute && (
        <button
          type="button"
          role="menuitem"
          className="chat-sidebar-context-menu-item"
          onClick={() => {
            onClose();
            onToggleMute?.(conversation);
          }}
        >
          {conversation.is_muted ? (zh ? "取消静音" : "Unmute") : zh ? "静音" : "Mute"}
        </button>
      )}
      {canMarkRead && (
        <button
          type="button"
          role="menuitem"
          className="chat-sidebar-context-menu-item"
          onClick={() => {
            onClose();
            onMarkRead?.(conversation);
          }}
        >
          {zh ? "标为已读" : "Mark as read"}
        </button>
      )}
      {canDistill && (
        <button
          type="button"
          role="menuitem"
          className="chat-sidebar-context-menu-item"
          onClick={() => {
            onClose();
            onEnterDistillMode?.(conversation.id);
          }}
        >
          {t("chat.list.distillToSkill")}
        </button>
      )}
    </div>
  );
}
