import { formatStickerPreview, localizeInlineEmojiPreview } from "@nano/product-contracts/default-emojis";
import { isVideoAttachment } from "@nano/product-contracts/im-media-http";
import { ChevronRight, Film, Lock, MessageSquareOff, Paperclip } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { authFetch } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import type { MessagePreviewItem } from "../chat-api";
import { useMessageReferencePreviews } from "../message-preview-cache";
import {
  formatMessagePreviewText,
  type ExtractedMessageReference,
} from "../message-references";
import { protectedResourceUrl } from "./message-image";

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function PreviewAttachmentThumb({ url, alt }: { url: string; alt: string }) {
  const userId = useAuthStore((state) => (state.accessToken ? state.user?.id : undefined));
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const safeUrl = protectedResourceUrl(url);

  useEffect(() => {
    if (!safeUrl || !userId) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setBlobUrl(null);
    void authFetch(`${safeUrl}?view=thumbnail`, {
      signal: controller.signal,
      cache: "no-store",
      redirect: "error",
      priority: "low",
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [safeUrl, userId]);

  if (!blobUrl) return null;
  return <img className="chat-ref-card-thumb" src={blobUrl} alt={alt} />;
}

function AvailableReferenceCard({
  item,
  canonicalUrl,
}: {
  item: Extract<MessagePreviewItem, { status: "available" }>;
  canonicalUrl: string;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const threadParam = item.thread_root_message_id
    ? `thread=${encodeURIComponent(item.thread_root_message_id)}&`
    : "";
  const inAppPath = `/chat/${encodeURIComponent(item.conversation_id)}?${threadParam}message_id=${encodeURIComponent(item.message_id)}`;
  const timeText = formatShortTime(item.created_at);
  const lang: "zh" | "en" = zh ? "zh" : "en";
  const excerpt = item.sticker
    ? formatStickerPreview(item.sticker, lang)
    : localizeInlineEmojiPreview(
        formatMessagePreviewText(
          item.content_excerpt,
          t("chat.messageReference.linkPlaceholder"),
        ),
        lang,
      );
  const imageAttachments = item.attachments.filter((att) => att.is_image).slice(0, 2);
  const videoAttachments = item.attachments.filter(
    (att) => !att.is_image && isVideoAttachment(att.file_name ?? att.url, att.content_type),
  );
  const otherCount = item.attachments.length - imageAttachments.length - videoAttachments.length;

  return (
    <Link
      to={inAppPath}
      data-im-bare-url={canonicalUrl}
      data-testid={`message-ref-card-${item.conversation_id}-${item.message_id}`}
      className="chat-ref-card chat-ref-card--available"
      aria-label={t("chat.messageReference.openOriginalAria", {
        sender: item.sender.display_name,
        conversation: item.conversation_title,
      })}
    >
      <div className="chat-ref-card-meta">
        <strong className="chat-ref-card-sender">{item.sender.display_name}</strong>
        {item.conversation_title && (
          <>
            <span aria-hidden="true">·</span>
            <span className="chat-ref-card-source">
              {item.conversation_title}
              {item.thread_root_message_id ? ` · ${t("chat.messagePane.threadTitle")}` : ""}
            </span>
          </>
        )}
        {timeText && (
          <>
            <span aria-hidden="true">·</span>
            <time className="chat-ref-card-time" dateTime={item.created_at}>
              {timeText}
            </time>
          </>
        )}
      </div>

      {excerpt ? (
        <div className="chat-ref-card-excerpt">{excerpt}</div>
      ) : item.is_interactive ? (
        <div className="chat-ref-card-excerpt">{t("chat.toast.card")}</div>
      ) : null}

      {item.attachments.length > 0 && (
        <div className="chat-ref-card-attachments">
          {imageAttachments.map((att) => (
            <PreviewAttachmentThumb
              key={att.url}
              url={att.url}
              alt={att.file_name || t("chat.messageReference.imageAttachment")}
            />
          ))}
          {videoAttachments.length > 0 && (
            <span className="chat-ref-card-attachment-pill">
              <Film size={12} strokeWidth={1.8} aria-hidden="true" />
              {videoAttachments.length === 1
                ? (videoAttachments[0]?.file_name || (zh ? "[视频]" : "[Video]"))
                : (zh ? `${videoAttachments.length} 个视频` : `${videoAttachments.length} videos`)}
            </span>
          )}
          {otherCount > 0 && (
            <span className="chat-ref-card-attachment-pill">
              <Paperclip size={12} strokeWidth={1.8} aria-hidden="true" />
              {t("chat.messageReference.attachmentCount", { count: otherCount })}
            </span>
          )}
        </div>
      )}

      <div className="chat-ref-card-footer">
        <span>{t("chat.messagePane.viewOriginal")}</span>
        <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
      </div>
    </Link>
  );
}

/** Render permission-scoped reference preview cards below a message body (excluded from clipboard copy). */
export function MessageReferenceCards({
  references,
}: {
  references: readonly ExtractedMessageReference[];
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const slots = useMessageReferencePreviews(references);
  if (!references.length) return null;

  return (
    <div
      className="chat-ref-cards"
      data-clipboard-exclude="true"
      data-testid="message-reference-cards"
    >
      {slots.map(({ ref, isLoading, isError, data }) => {
        const key = `${ref.conversation_id}:${ref.message_id}`;
        if (isLoading && !data) {
          return (
            <div key={key} className="chat-ref-card chat-ref-card--loading" aria-busy="true">
              <span className="chat-ref-card-skeleton" />
            </div>
          );
        }
        if (data?.status === "available") {
          return (
            <AvailableReferenceCard
              key={key}
              item={data}
              canonicalUrl={ref.canonical_url}
            />
          );
        }
        if (data?.status === "restricted") {
          return (
            <div
              key={key}
              className="chat-ref-card chat-ref-card--restricted"
              data-testid={`message-ref-restricted-${ref.conversation_id}-${ref.message_id}`}
            >
              <Lock size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>{t("chat.messageReference.restricted")}</span>
            </div>
          );
        }
        return (
          <div
            key={key}
            className="chat-ref-card chat-ref-card--unavailable"
            data-testid={`message-ref-unavailable-${ref.conversation_id}-${ref.message_id}`}
          >
            <MessageSquareOff size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>
              {isError
                ? t("chat.messageReference.loadFailed")
                : t("chat.messageReference.unavailable")}
            </span>
          </div>
        );
      })}
    </div>
  );
}
