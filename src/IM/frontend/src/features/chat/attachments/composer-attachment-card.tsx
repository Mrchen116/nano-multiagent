import { isVideoAttachment } from "@nano/product-contracts/im-media-http";
import * as Dialog from "@radix-ui/react-dialog";
import { Film, Play, X } from "lucide-react";
import { useEffect, useState } from "react";

import { useTranslation } from "../../../i18n";
import type { ComposerUpload } from "../components/composer-draft-store";
import { FileTypeBadge, fileAttachmentMeta, isRasterImageMime } from "./attachment-chip";
import { AttachmentLink } from "./attachment-link";
import { formatVideoDuration, VIDEO_PLAY_EVENT } from "./message-video";

/** Re-enable a retained upload when its server cooldown expires. */
export function useUploadRetryClock(uploads: ComposerUpload[]) {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const now = Date.now();
    setClock(now);
    if (!uploads.some(item => item.status === "failed" && (item.retryAt ?? 0) > now)) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [uploads]);
  return clock;
}

/** Keep a local attachment visible through upload, retry and completion.
 *
 * Args:
 *   item: Local file and its upload state, owned by the conversation draft.
 *   busy: Whether a message submission prevents changes to this draft.
 *   retryClock: Current time used to enable retries after server cooldown.
 *   onRemove: Remove this file from the draft.
 *   onRetry: Retry the retained file in place.
 * Returns:
 *   A stable preview card with local upload feedback and actions.
 */
export function ComposerAttachmentCard({ item, busy, retryClock, onRemove, onRetry }: {
  item: ComposerUpload;
  busy: boolean;
  retryClock: number;
  onRemove(): void;
  onRetry(): void;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const image = isRasterImageMime(item.file.type);
  const video = !image && isVideoAttachment(item.file.name, item.attachment?.content_type ?? item.file.type);
  const [preview, setPreview] = useState<string>();
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [videoPoster, setVideoPoster] = useState<string | null>(null);
  useEffect(() => {
    if (!image && !video) return;
    const url = URL.createObjectURL(item.file);
    setPreview(url);
    setVideoDuration(null);
    setVideoPoster(null);
    return () => URL.revokeObjectURL(url);
  }, [item.file, image, video]);

  useEffect(() => {
    if (!video || !preview) return;
    let cancelled = false;
    const probe = document.createElement("video");
    probe.muted = true;
    probe.playsInline = true;
    probe.preload = "metadata";
    const captureFrame = () => {
      if (cancelled) return;
      if (Number.isFinite(probe.duration) && probe.duration > 0) {
        setVideoDuration(probe.duration);
      }
      if (probe.videoWidth > 0 && probe.videoHeight > 0) {
        try {
          const canvas = document.createElement("canvas");
          const scale = Math.min(1, 240 / Math.max(probe.videoWidth, probe.videoHeight));
          canvas.width = Math.max(1, Math.round(probe.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(probe.videoHeight * scale));
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
            setVideoPoster(canvas.toDataURL("image/jpeg", 0.72));
          }
        } catch {
          // Ignore canvas taint or unsupported headless decode.
        }
      }
    };
    probe.addEventListener("loadedmetadata", () => {
      if (!cancelled && Number.isFinite(probe.duration) && probe.duration > 0) {
        setVideoDuration(probe.duration);
      }
    });
    probe.addEventListener("loadeddata", captureFrame, { once: true });
    probe.src = `${preview}#t=0.001`;
    return () => {
      cancelled = true;
      probe.removeAttribute("src");
      probe.load();
    };
  }, [video, preview]);

  const loading = item.status === "queued" || item.status === "uploading";
  const failed = item.status === "failed";
  const retryable = item.code === "network" || item.code === "cooldown";
  const seconds = Math.max(0, Math.ceil(((item.retryAt ?? 0) - retryClock) / 1000));
  const reason = item.code === "capacity" ? t("chat.messagePane.attachmentCapacity")
    : item.code === "tooLarge" ? t("chat.messagePane.attachmentTooLarge")
    : item.code === "emptyFile" ? (zh ? "不能上传空文件（0 字节）。" : "Empty files (0 bytes) cannot be uploaded.")
    : item.code === "unsupportedType" ? t("chat.messagePane.attachmentUnsupportedType")
    : item.code === "invalidImage" ? (zh ? "图片内容与格式不匹配，请重新复制或选择图片" : "Image contents do not match its format. Copy or choose the image again.")
    : item.code === "cooldown" ? t("chat.messagePane.attachmentCooldown")
    : t("chat.messagePane.attachmentNetwork");
  const errorLabel = item.code === "capacity" ? (zh ? "暂时无法上传" : "Uploads unavailable")
    : item.code === "tooLarge" ? (zh ? "文件过大" : "File too large")
    : item.code === "emptyFile" ? (zh ? "空文件无法上传" : "Empty file")
    : item.code === "unsupportedType" ? (zh ? "格式不支持" : "Unsupported format")
    : item.code === "invalidImage" ? (zh ? "无法识别图片" : "Invalid image")
    : item.code === "cooldown" ? (zh ? "请稍后重试" : "Try again shortly")
    : (zh ? "上传失败" : "Upload failed");
  const loadingLabel = item.status === "queued" ? (zh ? "等待上传" : "Waiting to upload") : (zh ? "正在上传" : "Uploading");

  const durationLabel = formatVideoDuration(videoDuration);

  return <div className={`chat-composer-attachment${image ? " chat-composer-attachment--image" : ""}${video ? " chat-composer-attachment--video" : ""}${failed ? " chat-composer-attachment--failed" : ""}`}>
    <div className="chat-composer-attachment-preview">
      {image ? <Dialog.Root>
        <Dialog.Trigger asChild>
          <button type="button" className="chat-composer-attachment-enlarge" disabled={!preview}
            aria-label={t("chat.messagePane.imageEnlarge", { name: item.file.name })}>
            {preview && <img src={preview} alt={item.file.name} />}
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="chat-image-preview-overlay" />
          <Dialog.Content className="chat-image-preview" aria-describedby={undefined}>
            <Dialog.Title className="sr-only">{t("chat.messagePane.imagePreview")}</Dialog.Title>
            <Dialog.Close className="chat-image-preview-close" aria-label={t("chat.messagePane.imageClose")}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </Dialog.Close>
            <img src={preview} alt={item.file.name} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root> : video ? <Dialog.Root>
        <Dialog.Trigger asChild>
          <button type="button" className="chat-composer-attachment-video-trigger" disabled={!preview}
            title={item.file.name}
            aria-label={zh ? `预览待发视频 ${item.file.name}` : `Preview video ${item.file.name}`}>
            {videoPoster
              ? <img src={videoPoster} alt={item.file.name} className="chat-composer-attachment-video-poster" />
              : <span className="chat-composer-attachment-video-fallback" aria-hidden="true"><Film size={18} strokeWidth={1.75} /></span>}
            <span className="chat-composer-attachment-video-play" aria-hidden="true">
              <Play size={12} fill="currentColor" strokeWidth={2} />
            </span>
            {durationLabel && <span className="chat-composer-attachment-video-duration">{durationLabel}</span>}
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="chat-image-preview-overlay" />
          <Dialog.Content className="chat-video-modal" aria-describedby={undefined}>
            <div className="chat-video-modal-header">
              <div className="chat-video-modal-title-group">
                <Dialog.Title className="chat-video-modal-title">{item.file.name}</Dialog.Title>
                {durationLabel && <span className="chat-video-modal-meta">{durationLabel}</span>}
              </div>
              <Dialog.Close className="chat-video-modal-close" aria-label={zh ? "关闭视频预览" : "Close video preview"}>
                <X size={18} strokeWidth={2} aria-hidden="true" />
              </Dialog.Close>
            </div>
            <div className="chat-video-modal-body">
              {preview && (
                <video
                  className="chat-video-modal-player"
                  src={preview}
                  controls
                  autoPlay
                  playsInline
                  aria-label={item.file.name}
                  onPlay={() => window.dispatchEvent(new CustomEvent(VIDEO_PLAY_EVENT, { detail: `composer:${item.id}` }))}
                />
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root> : <div className="chat-composer-attachment-document" title={item.file.name}>
        <FileTypeBadge fileName={item.file.name} contentType={item.attachment?.content_type ?? item.file.type} />
        <span className="chat-attachment-file-meta">
          <span className="chat-composer-attachment-filename">
            {item.attachment ? <AttachmentLink href={item.attachment.url} fileName={item.attachment.file_name ?? item.file.name} title={item.file.name}>
              {item.file.name}
            </AttachmentLink> : item.file.name}
          </span>
          <span className="chat-attachment-file-ext">
            {fileAttachmentMeta(item.file.name, item.attachment?.content_type ?? item.file.type).ext}
          </span>
        </span>
      </div>}
      {loading && <div className="chat-composer-attachment-loading" role="status" aria-label={`${loadingLabel}: ${item.file.name}`}>
        <span className="chat-composer-attachment-spinner" aria-hidden="true" />
      </div>}
      <button type="button" className="chat-composer-attachment-remove" disabled={busy}
        aria-label={`Remove ${item.file.name}`} onClick={onRemove}>×</button>
    </div>
    {failed && <div className="chat-composer-attachment-error" role="status" aria-label={reason}>
      <span title={reason}>{errorLabel}</span>
      {retryable && <button type="button" disabled={busy || seconds > 0} onClick={onRetry}>
        {seconds > 0 ? (zh ? `${seconds} 秒后重试` : `Retry in ${seconds}s`) : (zh ? "重试" : "Retry")}
      </button>}
    </div>}
  </div>;
}
