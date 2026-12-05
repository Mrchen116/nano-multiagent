import * as Dialog from "@radix-ui/react-dialog";
import { AlertCircle, Loader2 } from "lucide-react";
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

/** Fixed-width status indicator positioned immediately to the left of an outgoing optimistic bubble. */
export function OptimisticStatusSlot({ item }: { item: OptimisticSendItem }) {
  const { t } = useTranslation();
  const isInFlight = item.state === "queued" || item.state === "sending" || item.state === "recovering";
  const isFailed = item.state === "failed_retryable" || item.state === "failed_non_retryable";
  const showSpinner = useQuietWindowElapsed(isInFlight, item.startedAtMs);

  return (
    <span className="chat-optimistic-status-slot" aria-live="polite">
      {isFailed ? (
        <span
          className="chat-optimistic-status-failed"
          role="img"
          aria-label={t("chat.messagePane.sendErrorTitle")}
          title={item.errorMessage ?? t("chat.messagePane.sendErrorTitle")}
        >
          <AlertCircle size={16} strokeWidth={2} aria-hidden="true" />
        </span>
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

/** Compact secondary row below a failed outgoing bubble with localized reason and recovery actions. */
export function OptimisticFailureFooter({
  item,
  onRetry,
  onReedit,
  onDelete,
}: {
  item: OptimisticSendItem;
  onRetry?: () => void;
  onReedit?: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const isRetryable = item.state === "failed_retryable";
  const isNonRetryable = item.state === "failed_non_retryable";
  if (!isRetryable && !isNonRetryable) return null;

  return (
    <div className="chat-optimistic-failure-footer" role="alert" data-testid={`optimistic-failure-${item.key}`}>
      {item.errorMessage && <span className="chat-optimistic-failure-reason">{item.errorMessage}</span>}
      <span className="chat-optimistic-failure-actions">
        {isRetryable && onRetry && (
          <button
            type="button"
            className="chat-optimistic-action-btn chat-optimistic-action-btn--primary"
            onClick={onRetry}
          >
            {t("chat.messagePane.sendRetry")}
          </button>
        )}
        {isNonRetryable && onReedit && (
          <button
            type="button"
            className="chat-optimistic-action-btn chat-optimistic-action-btn--primary"
            onClick={onReedit}
          >
            {t("chat.messagePane.sendReedit")}
          </button>
        )}
        <button
          type="button"
          className="chat-optimistic-action-btn"
          onClick={onDelete}
        >
          {t("chat.messagePane.sendDelete")}
        </button>
      </span>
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
      <AlertCircle size={13} strokeWidth={2.2} aria-hidden="true" />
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
