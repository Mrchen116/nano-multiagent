import { Copy, Forward, GitFork, Link2, ListTree, MessagesSquare, Reply } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type TouchEvent as ReactTouchEvent } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../../i18n";
import type { Message } from "../chat-types";
import { canShareMessage } from "../message-references";
import {
  isNativeInteractiveTarget,
  resolveContextMenuModality,
  shouldKeepNativeContextMenu,
  type ContextMenuContextFacts,
  type RecentPointerRecord,
} from "./message-content-policy";

export { canShareMessage };

/** Keep notice-only actions independent of the persisted sender. */
export function isSystemMessage(message: Message): boolean {
  return message.sender.type === "system" || message.sender_type === "system" || Boolean(message.system_notice);
}

/** Return whether a message supports being quoted/replied to. */
export function canReplyMessage(message: Message): boolean {
  return !isSystemMessage(message) && ["completed", "sent", "pending"].includes(message.delivery_status);
}

/** Shared action buttons rendered in both desktop hover toolbars and pane-level context menus. */
export function MessageActionList({
  message,
  copyAvailable = true,
  readOnly = false,
  isDirectChat = false,
  allowFork = true,
  agentOnline = false,
  forkPending = false,
  surface = "toolbar",
  testIdPrefix = "",
  workHref,
  onOpenWork,
  onReply,
  onOpenThread,
  onCopy,
  onCopyLink,
  onForward,
  onFork,
}: {
  message: Message;
  copyAvailable?: boolean;
  readOnly?: boolean;
  isDirectChat?: boolean;
  allowFork?: boolean;
  agentOnline?: boolean;
  forkPending?: boolean;
  surface?: "toolbar" | "context-menu";
  testIdPrefix?: string;
  workHref?: string;
  onOpenWork?: () => void;
  onReply?: () => void;
  onOpenThread?: () => void;
  onCopy: () => void;
  onCopyLink?: () => void;
  onForward?: () => void;
  onFork?: () => void;
}) {
  const { t } = useTranslation();
  const isAgent = message.sender.type === "agent";
  const forkEligible =
    allowFork &&
    !readOnly &&
    isAgent &&
    message.delivery_status === "completed" &&
    isDirectChat &&
    Boolean(message.kernel_message_id);

  const forkAvailable = forkEligible && agentOnline && !forkPending && Boolean(onFork);
  const forkReason = forkEligible
    ? forkPending
      ? t("chat.messagePane.branchPending")
      : agentOnline
        ? null
        : t("chat.messagePane.branchOffline")
    : null;

  function handleFork() {
    if (forkAvailable) {
      onFork?.();
    }
  }

  const layout = surface === "toolbar" ? "horizontal" : "vertical";
  const itemRole = surface === "context-menu" ? "menuitem" : undefined;
  const isCompact = surface !== "toolbar";
  const workLabel = t("chat.messagePane.viewReplyWork");

  return (
    <div
      className={`chat-message-actions chat-message-actions--${layout}`}
      role="group"
      aria-label={t("chat.messagePane.messageActions")}
      data-testid={`${testIdPrefix}message-actions-${message.id}`}
    >
      {onReply && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action"
          data-testid={`${testIdPrefix}message-reply-${message.id}`}
          onClick={onReply}
          aria-label={t("chat.messagePane.reply", "回复")}
          title={t("chat.messagePane.reply", "回复")}
        >
          {surface === "toolbar" ? <Reply size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.reply", "回复")}
        </button>
      )}
      {onOpenThread && !message.thread_root_message_id && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action"
          data-testid={`${testIdPrefix}message-thread-${message.id}`}
          onClick={onOpenThread}
          aria-label={t("chat.messagePane.thread")}
          title={t("chat.messagePane.thread")}
        >
          {surface === "toolbar" ? <MessagesSquare size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.thread")}
        </button>
      )}
      {copyAvailable && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action chat-message-action--copy"
          data-testid={`${testIdPrefix}message-copy-${message.id}`}
          onClick={onCopy}
          aria-label={t("chat.messagePane.copyMessage")}
          title={t("chat.messagePane.copyMessage")}
        >
          {surface === "toolbar" ? <Copy size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.copyMessage")}
        </button>
      )}
      {onCopyLink && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action chat-message-action--copy-link"
          data-testid={`${testIdPrefix}message-copy-link-${message.id}`}
          onClick={onCopyLink}
          aria-label={t("chat.messagePane.copyLink")}
          title={t("chat.messagePane.copyLink")}
        >
          {surface === "toolbar" ? <Link2 size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.copyLink")}
        </button>
      )}
      {onForward && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action chat-message-action--forward"
          data-testid={`${testIdPrefix}message-forward-${message.id}`}
          onClick={onForward}
          aria-label={t("chat.messagePane.forward")}
          title={t("chat.messagePane.forward")}
        >
          {surface === "toolbar" ? <Forward size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.forward")}
        </button>
      )}
      {forkEligible && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action chat-message-action--branch"
          data-testid={`${testIdPrefix}message-branch-${message.id}`}
          onClick={handleFork}
          aria-disabled={!forkAvailable}
          aria-label={t("chat.messagePane.branchFromHere")}
          title={forkReason ?? t("chat.messagePane.branchFromHere")}
        >
          {surface === "toolbar" ? <GitFork size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.branchFromHere")}
          {isCompact && forkReason && (
            <span className="chat-message-action-reason">{forkReason}</span>
          )}
        </button>
      )}
      {workHref && (
        <Link
          to={workHref}
          role={itemRole}
          className="chat-message-action"
          onClick={onOpenWork}
          aria-label={workLabel}
          title={isCompact ? undefined : workLabel}
        >
          {isCompact ? workLabel : <ListTree size={16} strokeWidth={1.8} aria-hidden="true" />}
        </Link>
      )}
    </div>
  );
}

export interface MessageMenuRequestPayload {
  messageId: string;
  bodyElement: HTMLElement | null;
  x: number;
  y: number;
  trigger: HTMLElement | null;
}

/** Shared right-click, 500ms touch hold (10px tolerance), and keyboard ContextMenu/Shift+F10 triggers. */
export function useMessageActionTriggers({
  messageId,
  bodyRef,
  hasMessageActions,
  onMenuRequest,
}: {
  messageId: string;
  bodyRef: RefObject<HTMLDivElement | null>;
  hasMessageActions: boolean;
  onMenuRequest?: (payload: MessageMenuRequestPayload) => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const stopTracking = useRef<(() => void) | null>(null);
  const recentPointerRef = useRef<RecentPointerRecord | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdOpenedMenu = useRef(false);
  const holdOrigin = useRef<{ x: number; y: number } | null>(null);

  function cancelHold() {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    holdOrigin.current = null;
  }

  useEffect(() => {
    const onSelectionChange = () => {
      if (holdTimer.current !== null && !window.getSelection()?.isCollapsed) {
        cancelHold();
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      stopTracking.current?.();
      cancelHold();
    };
  }, []);

  function openMessageMenu(
    modality: Parameters<typeof shouldKeepNativeContextMenu>[0],
    target: EventTarget | null,
    x: number,
    y: number,
  ): boolean {
    if (!onMenuRequest) return false;
    const body = bodyRef.current;
    const interactionRoot = hasMessageActions ? cardRef.current : null;
    if (!interactionRoot) return false;
    if (shouldKeepNativeContextMenu(modality, interactionRoot, target, x, y, window.getSelection(), document)) {
      recentPointerRef.current = null;
      return false;
    }
    onMenuRequest({ messageId, bodyElement: body, x, y, trigger: cardRef.current });
    return true;
  }

  function startHold(e: ReactTouchEvent<HTMLDivElement>) {
    cancelHold();
    holdOpenedMenu.current = false;
    if (!hasMessageActions || !onMenuRequest || e.touches.length !== 1 || recentPointerRef.current?.pointerType === "pen") return;
    if (isNativeInteractiveTarget(e.target)) return;
    // Let touch long-press directly on selectable message text trigger OS native word selection
    // (blue drag handles + bottom composer quote bar) without fighting a custom 500ms menu.
    const targetEl = e.target instanceof Element ? e.target : e.target instanceof Node ? e.target.parentElement : null;
    if (targetEl?.closest('[data-message-selectable="true"]')) return;
    const touch = e.touches[0];
    holdOrigin.current = { x: touch.clientX, y: touch.clientY };
    const target = e.target;
    holdTimer.current = setTimeout(() => {
      cancelHold();
      holdOpenedMenu.current = openMessageMenu("mouse", target, touch.clientX, touch.clientY);
    }, 500);
  }

  function moveHold(e: ReactTouchEvent<HTMLDivElement>) {
    const origin = holdOrigin.current;
    const touch = e.touches[0];
    if (origin && (!touch || Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 10)) cancelHold();
  }

  function recordPointer(e: ReactPointerEvent<HTMLElement>) {
    holdOpenedMenu.current = false;
    const native = e.nativeEvent;
    const secondaryKind =
      native.button === 2 ? "button-2" :
      native.button === 0 && native.ctrlKey ? "control-primary" :
      null;
    if (native.pointerType === "mouse" && secondaryKind === null) return;
    recentPointerRef.current = {
      messageId,
      pointerType: native.pointerType,
      button: native.button,
      ctrlKey: native.ctrlKey,
      clientX: native.clientX,
      clientY: native.clientY,
      timeStamp: native.timeStamp,
    };
  }

  function handleContextMenu(e: ReactMouseEvent<HTMLDivElement>) {
    if (!onMenuRequest) return;
    const native = e.nativeEvent as MouseEvent & { pointerType?: string };
    const contextFacts: ContextMenuContextFacts = {
      messageId,
      pointerType: native.pointerType,
      button: native.button,
      buttons: native.buttons,
      ctrlKey: native.ctrlKey,
      clientX: native.clientX,
      clientY: native.clientY,
      timeStamp: native.timeStamp,
    };
    const modality = resolveContextMenuModality(contextFacts, recentPointerRef.current);
    if (modality === "touch" || (!native.pointerType && (holdOrigin.current || holdOpenedMenu.current))) {
      if (holdOrigin.current) {
        cancelHold();
        holdOpenedMenu.current = openMessageMenu("mouse", native.target, native.clientX, native.clientY);
      }
      if (holdOpenedMenu.current) e.preventDefault();
      return;
    }
    if (openMessageMenu(modality, native.target, native.clientX, native.clientY)) e.preventDefault();
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (!hasMessageActions || !onMenuRequest || e.target !== e.currentTarget ||
      !(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    onMenuRequest({ messageId, bodyElement: bodyRef.current, x: rect.left, y: rect.bottom, trigger: e.currentTarget });
  }

  // Track only the active card. Waiting until a button gets focus can move it mid-click.
  function trackToolbar() {
    if (stopTracking.current) return;
    const card = cardRef.current;
    const toolbar = card?.querySelector<HTMLElement>(":scope > .chat-message-toolbar");
    const scroller = card?.closest(".chat-pane-messages");
    if (!card || !toolbar || !scroller) return;
    const place = () => {
      const spaceAbove = card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      card.toggleAttribute("data-toolbar-below", spaceAbove < toolbar.offsetHeight);
    };
    place();
    scroller.addEventListener("scroll", place);
    stopTracking.current = () => scroller.removeEventListener("scroll", place);
  }

  function releaseToolbar() {
    if (cardRef.current?.matches(":hover, :focus-within")) return;
    stopTracking.current?.();
    stopTracking.current = null;
  }

  const enabled = hasMessageActions && Boolean(onMenuRequest);

  return {
    cardRef,
    cardProps: {
      onMouseEnter: trackToolbar,
      onMouseLeave: releaseToolbar,
      onFocusCapture: trackToolbar,
      onBlurCapture: releaseToolbar,
      onTouchStart: startHold,
      onTouchMove: moveHold,
      onTouchEnd: (event: ReactTouchEvent<HTMLDivElement>) => {
        if (holdOpenedMenu.current) event.preventDefault();
        cancelHold();
      },
      onTouchCancel: cancelHold,
      onPointerDownCapture: recordPointer,
      onContextMenu: handleContextMenu,
      onKeyDown: handleKeyDown,
      tabIndex: enabled ? 0 : undefined,
      "aria-haspopup": enabled ? ("menu" as const) : undefined,
    },
  };
}
