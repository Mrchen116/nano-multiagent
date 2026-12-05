import * as Dialog from "@radix-ui/react-dialog";
import { Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "../../../i18n";
import type { Actor, Message } from "../chat-types";
import { useQuietWindowElapsed, type OptimisticSendItem } from "../optimistic-send-store";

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

  const action = isRetryable ? onRetry : isNonRetryable ? onReedit : undefined;
  const label = isRetryable ? t("chat.messagePane.sendRetry") : t("chat.messagePane.sendReedit");
  const title = item.errorCode === "interaction_background_too_large" && item.errorMessage
    ? item.errorMessage
    : isRetryable
      ? t("chat.messagePane.sendRetryTitle")
      : t("chat.messagePane.sendReeditTitle");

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
      {!isRetryable && onReedit && (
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
  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="chat-modal-backdrop" />
        <Dialog.Content className="chat-modal chat-rename-dialog" data-testid="reedit-conflict-dialog">
          <div className="chat-modal-header">
            <Dialog.Title>{t("chat.messagePane.sendReeditReplaceTitle")}</Dialog.Title>
          </div>
          <div className="chat-modal-body">
            <Dialog.Description>{t("chat.messagePane.sendReeditReplaceConfirm")}</Dialog.Description>
          </div>
          <div className="chat-modal-footer">
            <button type="button" className="chat-modal-btn-ghost" onClick={onCancel}>
              {t("common.cancel")}
            </button>
            <button type="button" className="chat-modal-btn-primary" onClick={onConfirm}>
              {t("chat.messagePane.sendReeditReplaceAction")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
