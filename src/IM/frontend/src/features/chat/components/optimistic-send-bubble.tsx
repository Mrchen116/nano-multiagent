import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type TouchEvent as ReactTouchEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import type { Actor, Message } from "../chat-types";
import {
  consumeOptimisticForReedit,
  useQuietWindowElapsed,
  type OptimisticSendItem,
} from "../optimistic-send-store";
import type { ComposerSnapshot } from "./composer-draft-store";
import { formatHM } from "../message-time";

/** Project a local optimistic item into a display Message reusing existing content/attachment renderers. */
export function optimisticItemToMessage(item: OptimisticSendItem, selfActor?: Actor): Message {
  const sender: Actor = selfActor ?? {
    type: "user",
    id: item.userId || "self",
    user_id: item.userId || "self",
    display_name: null,
  };
  return {
    id: item.key,
    conversation_id: item.conversationId,
    sender,
    sender_user_id: item.userId || sender.user_id || sender.id,
    sender_type: "user",
    content: item.text,
    ...(item.sticker ? { sticker: item.sticker } : {}),
    attachments: item.attachments,
    ...(item.replyTo ? { reply_to: item.replyTo } : {}),
    ...(item.threadRootMessageId ? { thread_root_message_id: item.threadRootMessageId } : {}),
    delivery_status: item.state === "failed_retryable" || item.state === "failed_non_retryable" ? "failed" : "pending",
    created_at: item.createdAt,
    client_idempotency_key: item.key,
    permission_requests: [],
  };
}

/** Crisp solid red circle with white exclamation mark (commercial IM failed-send glyph). */
function SolidExclamationIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="9" fill="currentColor" />
      <rect x="9.1" y="5.1" width="1.8" height="6.4" rx="0.9" fill="#ffffff" />
      <circle cx="10" cy="14.1" r="1.15" fill="#ffffff" />
    </svg>
  );
}

/** Fixed-width leading indicator next to an outgoing optimistic bubble: quiet spinner or 1-click red `!`. */
export function OptimisticStatusSlot({
  item,
  onRetry,
  onReedit,
}: {
  item: OptimisticSendItem;
  onRetry?: () => void;
  onReedit?: () => void;
}) {
  const { t } = useTranslation();
  const isInFlight = item.state === "queued" || item.state === "sending" || item.state === "recovering";
  const isRetryable = item.state === "failed_retryable";
  const isNonRetryable = item.state === "failed_non_retryable";
  const isFailed = isRetryable || isNonRetryable;
  const showSpinner = useQuietWindowElapsed(isInFlight, item.startedAtMs);

  const canReedit = !item.sticker && Boolean(onReedit);
  const action = isRetryable ? onRetry : (isNonRetryable && canReedit) ? onReedit : undefined;
  const label = isRetryable
    ? t("chat.messagePane.sendRetry")
    : canReedit
      ? t("chat.messagePane.sendReedit")
      : t("chat.messagePane.sendFailedBadge");
  const title = item.errorCode === "interaction_background_too_large" && item.errorMessage
    ? item.errorMessage
    : isRetryable
      ? t("chat.messagePane.sendRetryTitle")
      : canReedit
        ? t("chat.messagePane.sendReeditTitle")
        : (item.errorMessage || t("chat.messagePane.sendFailedBadge"));

  return (
    <span className="chat-optimistic-status-slot" aria-live="polite">
      {isFailed ? (
        <button
          type="button"
          className="chat-optimistic-status-failed"
          aria-label={label}
          title={title}
          data-testid={`optimistic-failed-${item.key}`}
          onClick={action}
        >
          <SolidExclamationIcon size={18} />
        </button>
      ) : isInFlight && showSpinner ? (
        <span
          className="chat-optimistic-status-sending"
          role="status"
          aria-label={t("chat.messagePane.sendSending")}
          title={t("chat.messagePane.sendSending")}
        >
          <Loader2 size={14} className="chat-optimistic-spinner" aria-hidden="true" />
        </span>
      ) : null}
    </span>
  );
}

/** Context menu shown on right-click / long-press of a failed optimistic bubble (Resend/Re-edit & Cancel send). */
export function OptimisticFailedContextMenu({
  item,
  anchor,
  onRetry,
  onReedit,
  onCancelSend,
  onClose,
}: {
  item: OptimisticSendItem;
  anchor: { x: number; y: number };
  onRetry?: () => void;
  onReedit?: () => void;
  onCancelSend: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isRetryable = item.state === "failed_retryable";

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const left = typeof window !== "undefined" ? Math.min(Math.max(8, anchor.x), Math.max(8, window.innerWidth - 170)) : anchor.x;
  const top = typeof window !== "undefined" ? Math.min(Math.max(8, anchor.y), Math.max(8, window.innerHeight - 104)) : anchor.y;

  return (
    <div
      ref={menuRef}
      role="menu"
      className="chat-message-menu"
      data-testid={`optimistic-menu-${item.key}`}
      style={{ left, top }}
    >
      {isRetryable && onRetry && (
        <button
          type="button"
          role="menuitem"
          className="chat-message-action"
          onClick={() => {
            onClose();
            onRetry();
          }}
        >
          {t("chat.messagePane.sendResend")}
        </button>
      )}
      {!isRetryable && !item.sticker && onReedit && (
        <button
          type="button"
          role="menuitem"
          className="chat-message-action"
          onClick={() => {
            onClose();
            onReedit();
          }}
        >
          {t("chat.messagePane.sendReedit")}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className="chat-message-action chat-message-action--danger"
        onClick={() => {
          onClose();
          onCancelSend();
        }}
      >
        {t("chat.messagePane.sendCancel")}
      </button>
    </div>
  );
}

/** Lightweight red exclamation indicator placed at the leading edge of a conversation/PA preview row. */
export function FailedSendRowIndicator() {
  const { t } = useTranslation();
  const label = t("chat.messagePane.sendFailedBadge");
  return (
    <span
      className="chat-sidebar-failed-badge"
      role="img"
      aria-label={label}
      title={label}
      data-testid="conversation-failed-send-badge"
    >
      <SolidExclamationIcon size={14} />
    </span>
  );
}

/** Lightweight in-app confirmation modal before Re-edit replaces an existing unsent composer draft. */
export function ReeditConflictDialog({
  open,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const descId = useId();
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onCancel]);

  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <>
      <div className="chat-modal-backdrop" onClick={onCancel} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="chat-modal chat-rename-dialog"
        data-testid="reedit-conflict-dialog"
      >
        <div className="chat-modal-header">
          <h2 id={titleId}>{t("chat.messagePane.sendReeditReplaceTitle")}</h2>
        </div>
        <div className="chat-modal-body">
          <p id={descId}>{t("chat.messagePane.sendReeditReplaceConfirm")}</p>
        </div>
        <div className="chat-modal-footer">
          <button type="button" className="chat-modal-btn-ghost" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button type="button" className="chat-modal-btn-primary" onClick={onConfirm}>
            {t("chat.messagePane.sendReeditReplaceAction")}
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}

/** Shared hook unifying failed-send re-edit conflict detection and pending-attachment restoration. */
export function useOptimisticReedit({
  optimisticOwner,
  readDraft,
  writeSnapshot,
  focusInput,
}: {
  optimisticOwner: string;
  readDraft: () => ComposerSnapshot;
  writeSnapshot: (snapshot: ComposerSnapshot) => void;
  focusInput: () => void;
}) {
  const [pendingReeditKey, setPendingReeditKey] = useState<string | null>(null);

  const applyReedit = useCallback(
    (itemKey: string) => {
      const payload = consumeOptimisticForReedit(optimisticOwner, itemKey);
      if (!payload) return;
      writeSnapshot({
        draft: payload.displayDraft,
        draftMentions: payload.draftMentions,
        draftTaskLinks: payload.draftTaskLinks,
        draftEmojis: payload.draftEmojis,
        pending: payload.attachments,
        uploads: [],
        replyTo: payload.replyTo,
        artifactQuote: payload.artifactQuote,
        slashDismissed: false,
        revision: randomUuid(),
      });
      requestAnimationFrame(focusInput);
    },
    [focusInput, optimisticOwner, writeSnapshot],
  );

  const handleReedit = useCallback(
    (itemKey: string) => {
      const current = readDraft();
      const hasConflict = Boolean(
        current.draft.trim() ||
          (current.draftEmojis?.length ?? 0) > 0 ||
          current.pending.length > 0 ||
          (current.uploads?.length ?? 0) > 0 ||
          current.replyTo ||
          current.artifactQuote,
      );
      if (hasConflict) {
        setPendingReeditKey(itemKey);
        return;
      }
      applyReedit(itemKey);
    },
    [applyReedit, readDraft],
  );

  const confirmReedit = useCallback(() => {
    const key = pendingReeditKey;
    setPendingReeditKey(null);
    if (key) applyReedit(key);
  }, [applyReedit, pendingReeditKey]);

  const cancelReedit = useCallback(() => {
    setPendingReeditKey(null);
  }, []);

  return { handleReedit, pendingReeditKey, confirmReedit, cancelReedit };
}

/** Shared optimistic message row supporting both main timeline bubbles and thread replies. */
export function OptimisticMessageRow({
  variant,
  item,
  projected,
  avatar,
  quote,
  body,
  onRetry,
  onReedit,
  onOpenFailedMenu,
}: {
  variant: "timeline" | "thread";
  item: OptimisticSendItem;
  projected: Message;
  avatar: ReactNode;
  quote?: ReactNode;
  body: ReactNode;
  onRetry: () => void;
  onReedit: () => void;
  onOpenFailedMenu: (anchor: { x: number; y: number }) => void;
}) {
  const isFailed = item.state === "failed_retryable" || item.state === "failed_non_retryable";
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  useEffect(() => cancelLongPress, [cancelLongPress]);

  function handleTouchStart(event: ReactTouchEvent<HTMLDivElement>) {
    if (!isFailed || event.touches.length !== 1) return;
    cancelLongPress();
    const touch = event.touches[0];
    if (!touch) return;
    const anchor = { x: touch.clientX, y: touch.clientY };
    longPressOriginRef.current = anchor;
    longPressTimerRef.current = setTimeout(() => {
      cancelLongPress();
      onOpenFailedMenu(anchor);
    }, 450);
  }

  function handleTouchMove(event: ReactTouchEvent<HTMLDivElement>) {
    const origin = longPressOriginRef.current;
    const touch = event.touches[0];
    if (origin && (!touch || Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 10)) {
      cancelLongPress();
    }
  }

  const effectiveReedit = item.sticker ? undefined : onReedit;
  const card = (
    <div
      className={projected.sticker ? "chat-bubble-card chat-bubble-card--sticker" : "chat-bubble-card"}
      data-testid={variant === "timeline" ? `message-bubble-${item.key}` : undefined}
      onContextMenu={
        isFailed
          ? (event) => {
              event.preventDefault();
              onOpenFailedMenu({ x: event.clientX, y: event.clientY });
            }
          : undefined
      }
      onTouchStart={isFailed ? handleTouchStart : undefined}
      onTouchMove={isFailed ? handleTouchMove : undefined}
      onTouchEnd={cancelLongPress}
      onTouchCancel={cancelLongPress}
    >
      {quote}
      {body}
    </div>
  );

  if (variant === "thread") {
    const name = projected.sender.display_name || projected.sender.id;
    return (
      <div
        id={`thread-message-${item.key}`}
        data-message-id={item.key}
        data-optimistic-state={item.state}
        className="chat-thread-message chat-thread-message--optimistic"
      >
        {avatar}
        <div className="chat-thread-message-body">
          <div className="chat-thread-byline">
            <strong>{name}</strong>
            <time dateTime={projected.created_at}>{formatHM(projected.created_at)}</time>
            <OptimisticStatusSlot item={item} onRetry={onRetry} onReedit={effectiveReedit} />
          </div>
          {card}
        </div>
      </div>
    );
  }

  return (
    <div
      id={`chat-message-${item.key}`}
      data-message-id={item.key}
      data-optimistic-state={item.state}
      className="chat-bubble chat-bubble--user chat-bubble--optimistic flex flex-row-reverse gap-2 items-end"
    >
      {avatar}
      <div className="chat-bubble-column flex flex-col min-w-0">
        <div className="chat-optimistic-bubble-row">
          <OptimisticStatusSlot item={item} onRetry={onRetry} onReedit={effectiveReedit} />
          {card}
        </div>
      </div>
    </div>
  );
}
