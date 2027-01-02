import { useCallback, useEffect, useLayoutEffect, useRef, useState, type TouchEvent } from "react";
import { useTranslation } from "../../../i18n";
import type { Conversation } from "../chat-types";

export interface SidebarContextActionAvailability {
  allowPin?: boolean;
  hasPin?: boolean;
  hasMute?: boolean;
  hasMarkRead?: boolean;
  hasDistill?: boolean;
  allowHide?: boolean;
  hasHide?: boolean;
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
    allowHide = false,
    hasHide = false,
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
  const canHide = allowHide && hasHide && !conversation.is_hidden;
  return canPin || canMute || canMarkRead || hasDistill || canHide;
}

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

/** Single-finger touch long-press gesture opening the same sidebar context menu on mobile Web. */
export function useSidebarRowLongPress(
  onOpen: (conversation: Conversation, point: { x: number; y: number }) => boolean,
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const suppressedClickIdRef = useRef<string | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const onTouchStart = useCallback(
    (conversation: Conversation, event: TouchEvent) => {
      cancel();
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;
      const x = touch.clientX;
      const y = touch.clientY;
      startRef.current = { x, y };
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        startRef.current = null;
        if (onOpen(conversation, { x, y })) {
          suppressedClickIdRef.current = conversation.id;
        }
      }, LONG_PRESS_MS);
    },
    [cancel, onOpen],
  );

  const onTouchMove = useCallback(
    (event: TouchEvent) => {
      const origin = startRef.current;
      const touch = event.touches[0];
      if (!origin || !touch || event.touches.length !== 1) {
        cancel();
        return;
      }
      const dx = touch.clientX - origin.x;
      const dy = touch.clientY - origin.y;
      if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_TOLERANCE_PX) cancel();
    },
    [cancel],
  );

  const consumeSuppressedClick = useCallback((conversationId: string): boolean => {
    if (suppressedClickIdRef.current === conversationId) {
      suppressedClickIdRef.current = null;
      return true;
    }
    return false;
  }, []);

  return { onTouchStart, onTouchMove, onTouchEnd: cancel, onTouchCancel: cancel, consumeSuppressedClick };
}

export interface SidebarRowContextMenuProps {
  conversation: Conversation;
  anchor: { x: number; y: number };
  allowPin?: boolean;
  allowHide?: boolean;
  hideDisabled?: boolean;
  onTogglePin?(conversation: Conversation): void;
  onToggleMute?(conversation: Conversation): void;
  onMarkRead?(conversation: Conversation): void;
  onEnterDistillMode?(conversationId: string): void;
  onHide?(conversation: Conversation): void;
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
  allowHide = false,
  hideDisabled = false,
  onTogglePin,
  onToggleMute,
  onMarkRead,
  onEnterDistillMode,
  onHide,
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
  const canHide = allowHide && Boolean(onHide) && !conversation.is_hidden;
  const hasPrimaryActions = canPin || canMute || canMarkRead || canDistill;

  if (!hasPrimaryActions && !canHide) return null;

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
      {canHide && (
        <>
          {hasPrimaryActions && <div className="chat-sidebar-context-menu-divider" role="separator" />}
          <button
            type="button"
            role="menuitem"
            disabled={hideDisabled}
            className="chat-sidebar-context-menu-item chat-sidebar-context-menu-item--danger"
            onClick={() => {
              if (hideDisabled) return;
              onClose();
              onHide?.(conversation);
            }}
          >
            <span>{t("chat.conversationMenu.removeFromList")}</span>
            {hideDisabled && <span className="chat-menu-item-badge">{t("chat.conversationMenu.offlineBadge")}</span>}
          </button>
        </>
      )}
    </div>
  );
}
