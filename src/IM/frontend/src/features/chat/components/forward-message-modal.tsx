import { formatStickerPreview, localizeInlineEmojiPreview } from "@nano/product-contracts/default-emojis";
import { Check, Lock, Search, Send, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import { createMessage } from "../chat-api";
import { isImeComposing } from "../ime-guard";
import { anchorQuoteText, formatAnchorBadgeLabel } from "../artifacts/attachment-annotations";
import type { AttachmentAnnotationBatchItem, Conversation, Message } from "../chat-types";
import {
  buildCanonicalMessageUrl,
  buildForwardMessageContent,
  formatMessagePreviewText,
  isForwardTargetWritable,
  isNonPublicSourceConversation,
} from "../message-references";
import { ChatDestination } from "./chat-destination";
import { ConversationAvatar } from "./avatar";
import { mentionNameMap, plainPreviewText } from "./mention-parser";

/** Build a compact, readable single-line summary for an empty-body batched annotation message. */
export function summarizeBatchAnnotations(
  annotations: readonly AttachmentAnnotationBatchItem[] | null | undefined,
  maxChars = 140,
): string {
  if (!annotations || annotations.length === 0) return "";
  const files: string[] = [];
  const comments: string[] = [];
  for (const item of annotations) {
    if (!item) continue;
    const fileName = typeof item.file_name === "string" ? item.file_name.trim() : "";
    if (fileName && !files.includes(fileName)) files.push(fileName);
    const comment = typeof item.comment === "string" ? item.comment.replace(/\s+/g, " ").trim() : "";
    if (comment) comments.push(comment);
  }
  if (files.length === 0 && comments.length === 0) return "";
  const primaryFile = files[0] ?? "attachment";
  const extraFiles = files.length > 1 ? ` +${files.length - 1}` : "";
  const countBadge = annotations.length > 1 ? ` (${annotations.length})` : "";
  const prefix = `re: ${primaryFile}${extraFiles}${countBadge}`;
  const joinedComments = comments.join(" · ");
  const raw = joinedComments ? `${prefix}: ${joinedComments}` : prefix;
  const chars = Array.from(raw);
  if (chars.length <= maxChars) return raw;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("").trimEnd()}…`;
}

/** Format an empty-body batched annotation message as readable multi-line plain text for clipboard copy. */
export function formatBatchAnnotationsCopyText(
  annotations: readonly AttachmentAnnotationBatchItem[] | null | undefined,
  zh = true,
): string {
  if (!annotations || annotations.length === 0) return "";
  const blocks: string[] = [];
  for (const item of annotations) {
    if (!item) continue;
    const fileName = typeof item.file_name === "string" ? item.file_name.trim() : "";
    const anchorLabel = item.anchor ? formatAnchorBadgeLabel(item.anchor, zh) : "";
    const quote = item.anchor ? anchorQuoteText(item.anchor)?.trim() : "";
    const comment = typeof item.comment === "string" ? item.comment.trim() : "";
    const header = fileName
      ? anchorLabel
        ? `re: ${fileName} · ${anchorLabel}`
        : `re: ${fileName}`
      : anchorLabel
        ? `re: ${anchorLabel}`
        : "";
    const lines = [
      header,
      quote ? `> ${quote.replace(/\r?\n/g, "\n> ")}` : "",
      comment,
    ].filter(Boolean);
    if (lines.length > 0) blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

export interface ForwardMessageModalProps {
  open: boolean;
  sourceConversation: Conversation;
  sourceMessage: Message | null;
  conversations: readonly Conversation[];
  selfUserId: string;
  onClose(): void;
  onForwarded(result: { targetConversation: Conversation; messageId: string }): void;
}

/** Lightweight Slack-style single-message reference forward dialog (no cross-permission snapshots). */
export function ForwardMessageModal({
  open,
  sourceConversation,
  sourceMessage,
  conversations,
  selfUserId,
  onClose,
  onForwarded,
}: ForwardMessageModalProps) {
  const { t, i18n } = useTranslation();
  const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en";
  const [query, setQuery] = useState("");
  const [choosing, setChoosing] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedOption = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reuse Idempotency-Key across retries for identical (target, content); regenerate on edit/target change.
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  useEffect(() => {
    if (open) {
      setChoosing(false);
      setQuery("");
      setSelectedId(null);
      setNote("");
      setError(null);
      setSubmitting(false);
      attemptRef.current = null;
    }
  }, [open, sourceMessage?.id, selfUserId]);

  const writableTargets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations
      .filter(isForwardTargetWritable)
      .filter((conv) => {
        if (!q) return true;
        if (conv.title.toLowerCase().includes(q)) return true;
        return conv.participants.some(
          (p) =>
            p.id !== selfUserId &&
            (p.display_name ?? p.id).toLowerCase().includes(q),
        );
      });
  }, [conversations, query, selfUserId]);

  const selectedConversation = useMemo(
    () => (selectedId ? writableTargets.find((c) => c.id === selectedId) ?? null : null),
    [writableTargets, selectedId],
  );

  useEffect(() => {
    if (selectedId && !writableTargets.some((c) => c.id === selectedId)) {
      setSelectedId(null);
    }
  }, [selectedId, writableTargets]);

  useEffect(() => {
    if (selectedId && !choosing) selectedOption.current?.scrollIntoView?.({block:"nearest"});
  }, [selectedId, choosing]);

  const showPrivateNotice = isNonPublicSourceConversation(sourceConversation);

  const sourcePreviewText = useMemo(() => {
    if (!sourceMessage) return "";
    if (sourceMessage.sticker) {
      return formatStickerPreview(sourceMessage.sticker, lang);
    }
    const readable = localizeInlineEmojiPreview(
      plainPreviewText(
        sourceMessage.content ?? "",
        mentionNameMap(sourceConversation.participants),
      ),
      lang,
    );
    const formatted = formatMessagePreviewText(
      readable,
      t("chat.messageReference.linkPlaceholder"),
    );
    if (formatted) return formatted.length > 140 ? `${formatted.slice(0, 139)}…` : formatted;
    const batchSummary = summarizeBatchAnnotations(sourceMessage.attachment_annotations, 140);
    if (batchSummary) return batchSummary;
    if (sourceMessage.interactive) return t("chat.toast.card");
    if (sourceMessage.attachments?.length) {
      return t("chat.messageReference.attachmentCount", { count: sourceMessage.attachments.length });
    }
    return "";
  }, [lang, sourceConversation.participants, sourceMessage, t]);

  async function handleSubmit() {
    if (!sourceMessage || !selectedConversation || submitting) return;
    const canonicalUrl = buildCanonicalMessageUrl(
      sourceConversation.id,
      sourceMessage.id,
      sourceMessage.thread_root_message_id ?? null,
    );
    const content = buildForwardMessageContent(canonicalUrl, note);
    const signature = `${selectedConversation.id}\0${content}`;
    if (!attemptRef.current || attemptRef.current.signature !== signature) {
      attemptRef.current = { signature, key: randomUuid() };
    }
    setSubmitting(true);
    setError(null);
    try {
      const sent = await createMessage({
        conversationId: selectedConversation.id,
        content,
        idempotencyKey: attemptRef.current.key,
      });
      attemptRef.current = null;
      onForwarded({ targetConversation: selectedConversation, messageId: sent.id });
      onClose();
    } catch (err) {
      if (err instanceof Error && "status" in err && (err.status === 403 || err.status === 404)) {
        setSelectedId(null);
        setError(lang === "zh" ? "此会话已不可用，请重新选择。" : "This chat is unavailable. Choose another chat.");
        return;
      }
      setError(
        err instanceof Error && err.message
          ? err.message
          : t("chat.forward.sendFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const titleId = useId();
  const isOpen = open && Boolean(sourceMessage);

  useEffect(() => {
    if (!isOpen || choosing) return;
    function onKeyDown(e: KeyboardEvent) {
      if (isImeComposing(e)) return;
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, onClose, submitting, choosing]);

  if (!isOpen || typeof document === "undefined") return null;

  if (choosing) return <ChatDestination purpose="forward" conversations={conversations} initialQuery={query}
    onClose={() => {
      setChoosing(false);
      requestAnimationFrame(() => searchInput.current?.focus());
    }}
    onChoose={id => {
      setQuery("");
      setSelectedId(id);
      setError(null);
      setChoosing(false);
      requestAnimationFrame(() => noteInput.current?.focus());
    }}
  />;

  return createPortal(
    <>
      <div
        className="chat-forward-overlay"
        onClick={() => {
          if (!submitting) onClose();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="chat-forward-dialog"
        data-testid="forward-message-modal"
      >
        <div className="chat-forward-header">
          <h2 id={titleId} className="chat-forward-title">
            {t("chat.forward.title")}
          </h2>
            <button
              type="button"
              className="chat-forward-close"
              onClick={onClose}
              disabled={submitting}
              aria-label={t("chat.forward.close")}
            >
              <X size={16} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>

          {sourceMessage && (
            <div className="chat-forward-source">
              <div className="chat-forward-source-meta">
                <strong>{sourceMessage.sender.display_name ?? sourceMessage.sender.id}</strong>
                <span>·</span>
                <span>{sourceConversation.title}</span>
              </div>
              {sourcePreviewText && (
                <div className="chat-forward-source-excerpt">{sourcePreviewText}</div>
              )}
            </div>
          )}

          {showPrivateNotice && (
            <div className="chat-forward-notice" role="note" data-testid="forward-private-notice">
              <Lock size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>{t("chat.forward.privateVisibilityNotice")}</span>
            </div>
          )}

          <div className="chat-forward-search">
            <Search size={15} strokeWidth={1.8} aria-hidden="true" />
            <input
              ref={searchInput}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("chat.forward.searchPlaceholder")}
              aria-label={t("chat.forward.searchPlaceholder")}
              data-testid="forward-target-search"
            />
            {query && <button type="button" className="chat-forward-close" aria-label={t("chat.list.clearSearch")}
              onClick={() => { setQuery(""); searchInput.current?.focus(); }}><X size={14}/></button>}
            <button type="button" className="text-xs font-semibold text-[var(--im-action)]" disabled={submitting}
              onClick={() => setChoosing(true)}>{t("firstUse.newChat")}</button>
          </div>

          <div
            className="chat-forward-list"
            role="listbox"
            aria-label={t("chat.forward.targetListLabel")}
          >
            {writableTargets.length === 0 ? (
              <div className="chat-forward-empty">{t(query.trim() ? "agents.redesign.noResults" : "chat.forward.noTargets")}</div>
            ) : (
              writableTargets.map((conv) => {
                const isSelected = conv.id === selectedId;
                return (
                  <button
                    key={conv.id}
                    ref={isSelected ? selectedOption : undefined}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-testid={`forward-target-${conv.id}`}
                    className={`chat-forward-item${isSelected ? " chat-forward-item--selected" : ""}`}
                    onClick={() => {
                      setSelectedId(conv.id);
                      setError(null);
                    }}
                  >
                    <ConversationAvatar
                      chat={conv}
                      selfUserId={selfUserId}
                      size={28}
                      groupLabel={conv.title}
                    />
                    <span className="chat-forward-item-name">{conv.title}</span>
                    {isSelected && (
                      <Check size={16} strokeWidth={2} className="chat-forward-item-check" aria-hidden="true" />
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="chat-forward-footer">
            <textarea
              ref={noteInput}
              className="chat-forward-note"
              rows={2}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setError(null);
              }}
              placeholder={t("chat.forward.notePlaceholder")}
              aria-label={t("chat.forward.notePlaceholder")}
              data-testid="forward-note-input"
              disabled={submitting}
            />
            {error && (
              <div className="chat-forward-error" role="alert" data-testid="forward-error">
                {error}
              </div>
            )}
            <div className="chat-forward-actions">
              <button
                type="button"
                className="chat-forward-cancel"
                onClick={onClose}
                disabled={submitting}
              >
                {t("chat.forward.cancel")}
              </button>
              <button
                type="button"
                className="chat-forward-submit"
                data-testid="forward-submit-btn"
                disabled={!selectedConversation || submitting}
                onClick={() => void handleSubmit()}
              >
                <Send size={14} strokeWidth={1.8} aria-hidden="true" />
                <span>{submitting ? t("chat.forward.sending") : t("chat.forward.send")}</span>
              </button>
            </div>
          </div>
      </div>
    </>,
    document.body,
  );
}
