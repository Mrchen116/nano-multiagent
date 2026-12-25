import { isVideoAttachment } from "@nano/product-contracts/im-media-http";
import {
  Check,
  FolderOpen,
  RotateCcw,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileVideo,
} from "lucide-react";
import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { useAuthStore } from "../../auth/auth-store";
import { ContextMenu } from "../components/context-menu";
import { CancelIcon, useDesktopDownload } from "./desktop-download";
import { useTranslation } from "../../../i18n";
import { MessageImage, protectedResourceUrl } from "../components/message-image";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { classifyArtifactKind } from "../artifacts/artifact-types";
import { AttachmentLink } from "./attachment-link";
import { attachmentPreviewKind, formatByteSize, parseProtectedAttachmentParams } from "./attachment-preview";
import { AttachmentPreviewModal } from "./attachment-preview-modal";
import { MessageVideo } from "./message-video";
import type { Attachment } from "../chat-types";

export interface AttachmentChipProps {
  attachment: Attachment;
  /** Host IM message id, enabling attachment-anchored Thread annotations inside the Artifact Panel. */
  messageId?: string;
  /** Optional Thread root id when the attachment lives on a Thread reply. */
  threadRootMessageId?: string;
  /** When provided, renders a remove (×) button — used in the composer.
   *  Omitted in MessageBubble where the chip is read-only. */
  onRemove?(): void;
  removeDisabled?: boolean;
}

const RASTER_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Check whether an attachment MIME type is a safe inline raster image (excludes SVG/HTML). */
export function isRasterImageMime(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  return RASTER_IMAGE_MIME_TYPES.has(contentType.split(";")[0]?.trim().toLowerCase() ?? "");
}

export type FileAttachmentTone = "sheet" | "pdf" | "doc" | "archive" | "code" | "media" | "generic";

const EXT_TONE: Record<string, FileAttachmentTone> = {
  csv: "sheet", tsv: "sheet", xls: "sheet", xlsx: "sheet", numbers: "sheet",
  pdf: "pdf",
  doc: "doc", docx: "doc", rtf: "doc", txt: "doc", md: "doc", markdown: "doc", ppt: "doc", pptx: "doc", log: "doc",
  zip: "archive", tar: "archive", gz: "archive", tgz: "archive", bz2: "archive", "7z": "archive", rar: "archive",
  svg: "code", html: "code", htm: "code", xml: "code", json: "code", yaml: "code", yml: "code", toml: "code",
  js: "code", mjs: "code", ts: "code", tsx: "code", py: "code", sh: "code", sql: "code", diff: "code", patch: "code", css: "code",
  mp3: "media", wav: "media", ogg: "media", m4a: "media", flac: "media",
  mp4: "media", m4v: "media", webm: "media", mov: "media", ogv: "media", "3gp": "media", mkv: "media", avi: "media",
};

const MIME_LABEL: Record<string, { ext: string; tone: FileAttachmentTone }> = {
  "text/csv": { ext: "CSV", tone: "sheet" },
  "text/tab-separated-values": { ext: "TSV", tone: "sheet" },
  "application/pdf": { ext: "PDF", tone: "pdf" },
  "application/zip": { ext: "ZIP", tone: "archive" },
  "application/gzip": { ext: "GZ", tone: "archive" },
  "application/x-tar": { ext: "TAR", tone: "archive" },
  "image/svg+xml": { ext: "SVG", tone: "code" },
  "text/html": { ext: "HTML", tone: "code" },
  "application/json": { ext: "JSON", tone: "code" },
  "text/yaml": { ext: "YAML", tone: "code" },
  "application/yaml": { ext: "YAML", tone: "code" },
  "application/xml": { ext: "XML", tone: "code" },
  "text/xml": { ext: "XML", tone: "code" },
  "text/markdown": { ext: "MD", tone: "doc" },
  "text/plain": { ext: "TXT", tone: "doc" },
};

/** Derive a concise uppercase badge label and visual tone from a file name and MIME type. */
export function fileAttachmentMeta(fileName: string, contentType?: string | null): { ext: string; tone: FileAttachmentTone; isVideo: boolean; isAudio: boolean } {
  const mime = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const dot = fileName.lastIndexOf(".");
  const rawExt = dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, "") : "";
  const lowerExt = rawExt.toLowerCase();
  const mimeEntry = MIME_LABEL[mime];
  const ext = (rawExt && rawExt.length <= 5 ? rawExt.toUpperCase() : mimeEntry?.ext) ?? "FILE";
  let tone: FileAttachmentTone = EXT_TONE[lowerExt] ?? mimeEntry?.tone ?? "generic";
  const isVideo = mime.startsWith("video/") || ["mp4", "m4v", "webm", "mov", "ogv", "3gp", "mkv", "avi"].includes(lowerExt);
  const isAudio = mime.startsWith("audio/") || ["mp3", "wav", "ogg", "m4a", "flac"].includes(lowerExt);
  if (tone === "generic") {
    if (isVideo || isAudio) tone = "media";
    else if (mime.startsWith("text/")) tone = "doc";
  }
  return { ext, tone, isVideo, isAudio };
}

/** Crisp category-matched vector badge shared by sent file cards and composer drafts. */
export function FileTypeBadge({ fileName, contentType }: { fileName: string; contentType?: string | null }) {
  const { tone, isVideo, isAudio } = fileAttachmentMeta(fileName, contentType);
  const Icon = tone === "sheet" ? FileSpreadsheet
    : tone === "archive" ? FileArchive
    : tone === "code" ? FileCode2
    : tone === "media" ? (isVideo ? FileVideo : isAudio ? FileAudio : File)
    : tone === "pdf" || tone === "doc" ? FileText
    : File;
  return (
    <span className={`chat-attachment-file-badge chat-attachment-file-badge--${tone}`} aria-hidden="true">
      <Icon size={18} strokeWidth={1.75} />
    </span>
  );
}

export function AttachmentChip({ attachment, messageId, threadRootMessageId, onRemove, removeDisabled = false }: AttachmentChipProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const [previewOpen, setPreviewOpen] = useState(false);
  const name = attachment.file_name ?? attachment.url.split("/").pop() ?? "file";
  if (isRasterImageMime(attachment.content_type)) {
    return (
      <div className="chat-attachment-chip chat-attachment-chip--image">
        <MessageImage src={attachment.url} alt={name} messageId={messageId} disableStreamViewer={Boolean(onRemove)} />
        {onRemove && (
          <button
            type="button"
            className="chat-attachment-remove"
            onClick={onRemove}
            disabled={removeDisabled}
            aria-label={`Remove ${name}`}
          >
            ×
          </button>
        )}
      </div>
    );
  }
  if (!onRemove && isVideoAttachment(name, attachment.content_type)) {
    return (
      <div className="chat-attachment-chip chat-attachment-chip--video">
        <MessageVideo attachment={attachment} name={name} messageId={messageId} threadRootMessageId={threadRootMessageId} />
      </div>
    );
  }
  const { ext } = fileAttachmentMeta(name, attachment.content_type);
  const artifactKind = !onRemove ? classifyArtifactKind(name, attachment.content_type) : "unsupported";
  const previewKind = !onRemove ? attachmentPreviewKind(name, attachment.content_type) : null;
  const canOpenInWorkspace = Boolean(artifactWorkspace && artifactKind !== "unsupported");

  const desktopUrl = !onRemove && isDesktopClient() ? protectedResourceUrl(attachment.url) : null;
  if (desktopUrl) {
    return (
      <DesktopFileCard
        url={desktopUrl}
        name={name}
        attachment={attachment}
        messageId={messageId}
        threadRootMessageId={threadRootMessageId}
      />
    );
  }
  if (canOpenInWorkspace || previewKind) {
    return (
      <div className="chat-attachment-chip chat-attachment-chip--doc chat-attachment-chip--previewable">
        <button
          type="button"
          className="chat-attachment-card-action chat-attachment-card-action--preview"
          title={name}
          onClick={() => {
            if (canOpenInWorkspace && artifactWorkspace) {
              const params = parseProtectedAttachmentParams(attachment.url);
              artifactWorkspace.openArtifact({
                kind: "im_attachment",
                href: attachment.url,
                fileName: name,
                contentType: attachment.content_type ?? null,
                conversationId: params?.conversation_id ?? artifactWorkspace.conversationId ?? "",
                ...(messageId ? { messageId } : {}),
                ...(threadRootMessageId ? { threadRootMessageId } : {}),
              });
            } else {
              setPreviewOpen(true);
            }
          }}
        >
          <FileTypeBadge fileName={name} contentType={attachment.content_type} />
          <span className="chat-attachment-file-meta">
            <span className="chat-attachment-file-title">{name}</span>
            <span className="chat-attachment-file-sub">
              <span className="chat-attachment-file-ext">{ext}</span>
              <span className="chat-attachment-file-dot" aria-hidden="true">·</span>
              <span className="chat-attachment-file-preview-hint">{zh ? "预览" : "Preview"}</span>
            </span>
          </span>
        </button>
        <AttachmentLink
          href={attachment.url}
          fileName={name}
          forceDownload
          title={zh ? `下载 ${name}` : `Download ${name}`}
          ariaLabel={zh ? `下载 ${name}` : `Download ${name}`}
          className="chat-attachment-card-dl-btn"
          wrapperClassName="chat-attachment-card-dl-wrap"
        >
          <Download size={14} strokeWidth={1.85} aria-hidden="true" />
        </AttachmentLink>
        {!canOpenInWorkspace && previewKind && (
          <AttachmentPreviewModal
            open={previewOpen}
            onOpenChange={setPreviewOpen}
            href={attachment.url}
            fileName={name}
            contentType={attachment.content_type}
            kind={previewKind}
          />
        )}
      </div>
    );
  }

  return (
    <div className="chat-attachment-chip chat-attachment-chip--doc">
      <AttachmentLink
        href={attachment.url}
        fileName={name}
        title={name}
        className="chat-attachment-card-action"
        wrapperClassName="chat-attachment-card-wrap"
      >
        <FileTypeBadge fileName={name} contentType={attachment.content_type} />
        <span className="chat-attachment-file-meta">
          <span className="chat-attachment-file-title">{name}</span>
          <span className="chat-attachment-file-ext">{ext}</span>
        </span>
        <span className="chat-attachment-download-icon" aria-hidden="true">
          <Download size={15} strokeWidth={1.85} />
        </span>
      </AttachmentLink>
      {onRemove && (
        <button
          type="button"
          className="chat-attachment-remove"
          onClick={onRemove}
          disabled={removeDisabled}
          aria-label={`Remove ${name}`}
        >
          ×
        </button>
      )}
    </div>
  );
}

function DesktopFileCard({
  url,
  name,
  attachment,
  messageId,
  threadRootMessageId,
}: {
  url: string;
  name: string;
  attachment: Attachment;
  messageId?: string;
  threadRootMessageId?: string;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const owner = useAuthStore(s => s.accessToken ? s.user?.id : undefined);
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const d = useDesktopDownload(url, name, owner);
  const [preview, setPreview] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const kind = attachmentPreviewKind(name, attachment.content_type);
  const artifactKind = classifyArtifactKind(name, attachment.content_type);
  const canPreview = Boolean(kind || (artifactWorkspace && artifactKind !== "unsupported"));
  const ext = fileAttachmentMeta(name, attachment.content_type).ext;
  const downloaded = zh ? "已下载" : "Downloaded";
  const previewText = zh ? "预览" : "Preview";
  const openText = zh ? "打开文件" : "Open file";
  const retry = zh ? "重试" : "Retry";
  const download = zh ? `下载 ${name}` : `Download ${name}`;
  const primary = canPreview ? `${name} · ${previewText}` : d.file
    ? (zh ? `${name} · 文件信息` : `${name} · File details`) : download;
  const action = d.file ? d.reveal : d.busy ? d.label : d.failed ? retry : download;
  const { received = 0, total } = d.progress ?? {};
  const { percent } = d;
  const progress = total ? `${d.progressText} · ${formatByteSize(received)} / ${formatByteSize(total)}`
    : d.progressText || (zh ? "下载中…" : "Downloading…");

  function openInPreview() {
    if (artifactWorkspace) {
      const params = parseProtectedAttachmentParams(attachment.url);
      artifactWorkspace.openArtifact({
        kind: "im_attachment",
        href: attachment.url,
        fileName: name,
        contentType: attachment.content_type ?? null,
        conversationId: params?.conversation_id ?? artifactWorkspace.conversationId ?? "",
        ...(messageId ? { messageId } : {}),
        ...(threadRootMessageId ? { threadRootMessageId } : {}),
      });
    } else {
      setPreview(true);
    }
  }

  function select() {
    if (canPreview || d.file) openInPreview();
    else if (!d.busy) void d.start?.();
  }

  return (
    <div className="chat-attachment-chip chat-attachment-chip--doc desktop-file-card"
      onContextMenu={event => {
        if (!d.file) return;
        event.preventDefault();
        event.stopPropagation();
        setMenu({ x: event.clientX, y: event.clientY });
      }}>
      <button type="button" className="chat-attachment-card-action chat-attachment-card-action--preview"
        disabled={!owner || d.opening || (d.busy && !canPreview)} title={d.file?.path ?? name}
        aria-label={primary}
        onClick={select}>
        <FileTypeBadge fileName={name} contentType={attachment.content_type} />
        <span className="chat-attachment-file-meta">
          <span className="chat-attachment-file-title">{d.file?.file_name ?? name}</span>
          <span className="desktop-file-state" role="status">
            {d.file ? <span className="desktop-download-done"><Check size={13} />{downloaded}</span>
              : d.busy ? progress : d.failed ? (zh ? "下载失败" : "Download failed")
              : d.cancelled ? (zh ? "已取消下载" : "Download cancelled")
              : canPreview ? `${ext} · ${previewText}` : ext}
          </span>
        </span>
      </button>
      <button type="button" className="chat-attachment-card-dl-btn" disabled={!owner || d.cancelling || d.opening}
        aria-label={action} title={d.file ? `${d.reveal}\n${d.file.path}` : action}
        onClick={() => d.file ? void d.act("reveal") : d.cancel ? void d.cancel() : void d.start?.()}>
        {d.file ? <FolderOpen size={16} /> : d.busy ? <CancelIcon /> : d.failed ? <RotateCcw size={15} /> : <Download size={15} />}
      </button>
      {d.problem && <span role="alert">{d.problem}</span>}
      {percent !== null && <progress aria-label={download} max={100} value={percent} />}
      {menu && d.file && createPortal(
        <ContextMenu anchor={menu} onClose={closeMenu}>
          {d.file.can_open && <button type="button" className="chat-message-action" role="menuitem" onClick={() => { closeMenu(); void d.act("open"); }}>{openText}</button>}
          {canPreview && <button type="button" className="chat-message-action" role="menuitem" onClick={() => { closeMenu(); openInPreview(); }}>{previewText}</button>}
          <button type="button" className="chat-message-action" role="menuitem" onClick={() => { closeMenu(); void d.act("reveal"); }}>{d.reveal}</button>
          <button type="button" className="chat-message-action" role="menuitem" onClick={() => { closeMenu(); void d.start?.(); }}>{zh ? "重新下载" : "Download again"}</button>
        </ContextMenu>, document.body,
      )}
      {!artifactWorkspace && preview && <AttachmentPreviewModal open onOpenChange={setPreview} href={attachment.url}
        fileName={name} contentType={attachment.content_type} kind={kind ?? "details"} />}
    </div>
  );
}
