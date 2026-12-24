import type { AttachmentAnnotationAnchor } from "@nano/product-contracts";
import { mediaHttp } from "@nano/product-contracts/im-media-http";
import {
  AlertCircle,
  Check,
  Clock,
  Crosshair,
  Download,
  ExternalLink,
  FolderOpen,
  Grid,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareQuote,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Search,
  WrapText,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  DesktopApiError,
  getDesktopWorkspaceFileMeta,
  openDesktopExternal,
  openDesktopWorkspacePath,
  readDesktopWorkspaceFile,
  type DesktopWorkspaceFileMetaResponse,
} from "../../../desktop/desktop-api";
import { getDesktopBootContext, isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { authFetch } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { FileTypeBadge, fileAttachmentMeta } from "../attachments/attachment-chip";
import {
  HTML_PREVIEW_MAX_BYTES,
  PDF_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  formatByteSize,
  isTsvFile,
  parseDelimitedTable,
  parseProtectedAttachmentParams,
  readBoundedTextPreview,
} from "../attachments/attachment-preview";
import {
  CancelIcon,
  DownloadActions,
  readDownloadedPreview,
  useDesktopDownload,
} from "../attachments/desktop-download";
import {
  HtmlPreviewFrame,
  type HtmlPreviewAnnotationController,
  type HtmlScreenRect,
} from "../attachments/html-preview-frame";
import type {
  HtmlPreviewAnchorResult,
  HtmlPreviewAnnotateMark,
  HtmlPreviewAnnotateSelection,
  HtmlPreviewTrackedPayload,
} from "../attachments/html-preview-bridge";
import { protectedResourceUrl } from "../components/message-image";
import { useOptionalArtifactWorkspace, type ArtifactQuotePayload } from "./artifact-context";
import {
  AUDIO_PREVIEW_MAX_BYTES,
  EXCEL_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  SVG_PREVIEW_MAX_BYTES,
  classifyArtifactKind,
  inferHighlightLanguage,
  type ArtifactKind,
  type ArtifactTab,
} from "./artifact-types";
import {
  anchorsOverlapSpot,
  applyPersistentTextHighlights,
  areQueuedDraftListsEqual,
  captureCodeLineAnchor,
  captureCsvRowAnchor,
  captureMarkdownSectionAnchor,
  capturePdfPageAnchor,
  flashAnchorElements,
  formatMediaTimestamp,
  isAnnotatableArtifactKind,
  isAnnotationDraftStorageEvent,
  loadQueuedDrafts,
  removeSentQueuedDrafts,
  saveQueuedDrafts,
  syncAnnotationDraftsFromExternalStorage,
  useHasAnnotationStorageQuotaWarning,
  useQueuedDraftsVersion,
  type PersistentQuoteTarget,
  type SaveQueuedDraftsResult,
} from "./attachment-annotations";
import {
  AttachmentAnnotationsPanel,
  type AnchorScreenRect,
  type AnnotationEntry,
  type InspectAnchorTarget,
  type LiveAnchorPosition,
  type QueuedDraftAnnotation,
} from "./attachment-annotations-panel";
import { classifyDiffLine, highlightCodeLine } from "./code-highlight";
import { ImageArtifactView, type ImagePin } from "./image-artifact-view";
import type { PdfPageAnnotationStats } from "./pdf-artifact-view";
import { JsonTreeView } from "./json-tree-view";
import { MarkdownArtifactView } from "./markdown-artifact-view";

const PdfArtifactView = lazy(() => import("./pdf-artifact-view"));
const ExcelArtifactView = lazy(() => import("./excel-artifact-view"));

const FRESHNESS_THROTTLE_MS = 1500;
const EMPTY_HTML_MARKS: readonly HtmlPreviewAnnotateMark[] = [];

type LoadedContent =
  | { status: "loading" }
  | {
      status: "text";
      text: string;
      truncated: boolean;
      byteLength: number;
      totalBytes: number | null;
    }
  | {
      status: "html_url";
      previewUrl: string;
      byteLength: number;
    }
  | {
      status: "html_srcdoc";
      html: string;
      byteLength: number;
    }
  | {
      status: "html_local";
      localBytes: ArrayBuffer;
      byteLength: number;
      source:
        | {
            status: "text";
            text: string;
            truncated: boolean;
            byteLength: number;
            totalBytes: number;
          }
        | { status: "binary" };
    }
  | {
      status: "svg";
      blobUrl: string;
      xml: string;
      truncated: boolean;
      byteLength: number;
      totalBytes: number | null;
    }
  | {
      status: "image";
      blobUrl: string;
      byteLength: number;
    }
  | {
      status: "pdf";
      data: Uint8Array;
      byteLength: number;
    }
  | {
      status: "excel";
      data: Uint8Array;
      byteLength: number;
    }
  | {
      status: "audio";
      blobUrl: string;
      byteLength: number;
    }
  | {
      status: "video";
      srcUrl: string;
      byteLength: number;
      expiresAtMs?: number;
    }
  | {
      status: "directory";
      relativePath: string;
    }
  | {
      status: "binary";
      byteLength: number;
    }
  | {
      status: "unsupported";
      byteLength: number | null;
    }
  | {
      status: "too_large";
      totalBytes: number | null;
      limitBytes: number;
    }
  | {
      status: "error";
      message?: string;
    };

type HtmlSourceState =
  | { status: "idle" | "loading" }
  | {
      status: "text";
      text: string;
      truncated: boolean;
      byteLength: number;
      totalBytes: number | null;
    }
  | { status: "binary" }
  | { status: "error" };

function triggerBlobDownload(blob: Blob, fileName: string) {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsArrayBuffer(blob);
  });
}

function decodeBoundedUtf8(
  buf: ArrayBuffer,
  maxBytes = TEXT_PREVIEW_MAX_BYTES,
):
  | { status: "text"; text: string; truncated: boolean; byteLength: number; totalBytes: number }
  | { status: "binary" } {
  const truncated = buf.byteLength > maxBytes;
  const view = new Uint8Array(buf, 0, Math.min(buf.byteLength, maxBytes));
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] === 0) return { status: "binary" };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(view);
    return { status: "text", text, truncated, byteLength: view.byteLength, totalBytes: buf.byteLength };
  } catch {
    return { status: "binary" };
  }
}

function readFileAsBoundedText(
  file: File,
  maxBytes = TEXT_PREVIEW_MAX_BYTES,
): Promise<{ status: "ok"; text: string; truncated: boolean; byteLength: number; totalBytes: number } | { status: "binary"; byteLength: number }> {
  const truncated = file.size > maxBytes;
  const slice = truncated ? file.slice(0, maxBytes) : file;
  return blobToArrayBuffer(slice).then(buf => {
    const view = new Uint8Array(buf);
    for (let i = 0; i < view.length; i += 1) {
      if (view[i] === 0) return { status: "binary", byteLength: view.byteLength };
    }
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(view);
      return { status: "ok", text, truncated, byteLength: view.byteLength, totalBytes: file.size };
    } catch {
      return { status: "binary", byteLength: view.byteLength };
    }
  });
}

function localizeDesktopReadError(err: unknown, zh: boolean): string {
  const code = err instanceof DesktopApiError ? err.code : undefined;
  const msg = err instanceof Error ? err.message : "";
  if (code === "outside_workspace" || msg.includes("outside the Agent workspace")) {
    return zh ? "该路径超出当前助手工作区范围，已拒绝读取。" : "Target path is outside this assistant's workspace.";
  }
  if (code === "path_not_found" || msg.includes("no longer exists") || (err instanceof DesktopApiError && err.status === 404)) {
    return zh ? "本机未找到该文件，可能已被移动或删除。" : "File no longer exists on this computer.";
  }
  if (code === "foreign_owner" || (err instanceof DesktopApiError && err.status === 403)) {
    return zh ? "当前账号无权读取该本机工作区文件。" : "Your account is not authorized to read this local workspace file.";
  }
  return msg || (zh ? "暂时无法加载本机文件" : "Unable to load local file.");
}

export interface ArtifactContentViewProps {
  tab: ArtifactTab;
  isDrawer: boolean;
  isMobile?: boolean;
  canWrite: boolean;
  composerTarget?: "chat" | "thread";
  onQuoteToChat(text: string, quote?: ArtifactQuotePayload): boolean;
  onAttachFileToChat(file: File): boolean;
  onInAppNavigate?(): void;
}

/** Unified multi-source, multi-format viewer for the right-side Artifact Panel. */
export function ArtifactContentView({
  tab,
  isDrawer,
  isMobile = false,
  canWrite,
  composerTarget = "chat",
  onQuoteToChat,
  onAttachFileToChat,
  onInAppNavigate,
}: ArtifactContentViewProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const self = useAuthStore(s => (s.accessToken ? s.user?.id : undefined));
  const boot = getDesktopBootContext();
  const revealLabel =
    boot?.platform === "win32-x64"
      ? zh
        ? "在资源管理器中显示"
        : "Show in Explorer"
      : zh
        ? "在 Finder 中显示"
        : "Show in Finder";

  const [reloadSeq, setReloadSeq] = useState(0);
  const [state, setState] = useState<LoadedContent>({ status: "loading" });
  const [desktopMeta, setDesktopMeta] = useState<DesktopWorkspaceFileMetaResponse | null>(null);
  const [staleOnDisk, setStaleOnDisk] = useState(false);
  const [htmlSourceState, setHtmlSourceState] = useState<HtmlSourceState>({ status: "idle" });
  const [viewMode, setViewMode] = useState<"rich" | "raw">("rich");
  const [wordWrap, setWordWrap] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [csvFilter, setCsvFilter] = useState("");
  const [imageZoom, setImageZoom] = useState<number | "fit">("fit");
  const [imageNaturalSize, setImageNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [checkerboard, setCheckerboard] = useState(false);
  const [quoted, setQuoted] = useState(false);
  const [attachedNotice, setAttachedNotice] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const imAttachmentUrl = tab.source.kind === "im_attachment" ? protectedResourceUrl(tab.source.href) : null;
  const desktopDownload = useDesktopDownload(
    imAttachmentUrl,
    tab.source.kind === "im_attachment" ? tab.source.fileName : tab.title,
    self,
  );
  const effectiveDownloading = downloading || desktopDownload.busy;
  const [actionError, setActionError] = useState<string | null>(null);
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const [annotationsOpen, setAnnotationsOpen] = useState(false);
  const [annotationCount, setAnnotationCount] = useState(0);
  const [postedAnchors, setPostedAnchors] = useState<AttachmentAnnotationAnchor[]>([]);
  const [postedEntries, setPostedEntries] = useState<AnnotationEntry[]>([]);
  const queuedDraftsVersion = useQueuedDraftsVersion();
  const [draftAnchor, setDraftAnchor] = useState<AttachmentAnnotationAnchor | null>(null);
  const [draftAnchorRect, setDraftAnchorRect] = useState<AnchorScreenRect | null>(null);
  const [inspectTarget, setInspectTarget] = useState<InspectAnchorTarget | null>(null);
  const [selectionPill, setSelectionPill] = useState<{
    anchor: AttachmentAnnotationAnchor;
    rect: AnchorScreenRect;
  } | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [htmlSelectingElement, setHtmlSelectingElement] = useState(false);
  const [orphanedHtmlIds, setOrphanedHtmlIds] = useState<Set<string>>(() => new Set());
  const [activeInspectHtmlMarkId, setActiveInspectHtmlMarkId] = useState<string | null>(null);
  const [trackingRevision, setTrackingRevision] = useState(0);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const [imageSelectingRegion, setImageSelectingRegion] = useState(false);
  const [highlightedImageRegion, setHighlightedImageRegion] = useState<
    Extract<AttachmentAnnotationAnchor, { kind: "image-region" }> | null
  >(null);
  const [imageScrollTarget, setImageScrollTarget] = useState<{
    anchor: Extract<AttachmentAnnotationAnchor, { kind: "image-region" }>;
    nonce: number;
  } | null>(null);
  const [pdfJumpTarget, setPdfJumpTarget] = useState<{
    anchor: Extract<AttachmentAnnotationAnchor, { kind: "pdf-page" }>;
    nonce: number;
  } | null>(null);
  const [mediaCurrentSec, setMediaCurrentSec] = useState(0);
  const [pendingLocalJump, setPendingLocalJump] = useState<{
    anchor: AttachmentAnnotationAnchor;
    nonce: number;
  } | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const htmlControllerRef = useRef<HtmlPreviewAnnotationController | null>(null);
  const htmlTrackedRef = useRef<{
    id?: string;
    state: "attached" | "orphaned";
    rect: AnchorScreenRect | null;
    inView: boolean;
  } | null>(null);
  const jumpNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingMediaSeekRef = useRef<number | null>(null);
  const pendingVideoResumePlayRef = useRef(false);
  const videoRenewInFlightRef = useRef(false);
  const videoAutoErrorAttemptsRef = useRef(0);
  const videoErrorRetriedSrcsRef = useRef<Set<string>>(new Set());
  const videoRenewAbortRef = useRef<AbortController | null>(null);
  const imageHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localJumpNonceRef = useRef(0);
  const cachedBlobRef = useRef<Blob | null>(null);
  const htmlSourceLoadedRef = useRef(false);
  const htmlSourceAbortRef = useRef<AbortController | null>(null);
  const lastFreshnessCheckRef = useRef(0);
  const loadedMtimeRef = useRef<{ mtimeMs: number; byteSize: number } | null>(null);

  const sourceRef = useRef(tab.source);
  sourceRef.current = tab.source;
  const sourceKind = tab.source.kind;
  const imHref = tab.source.kind === "im_attachment" ? tab.source.href : null;
  const imFileName = tab.source.kind === "im_attachment" ? tab.source.fileName : null;
  const imContentType = tab.source.kind === "im_attachment" ? (tab.source.contentType ?? null) : null;
  const localFileObj = tab.source.kind === "local_file" ? tab.source.file : null;
  const localFileName = tab.source.kind === "local_file" ? tab.source.fileName : null;
  const localContentType = tab.source.kind === "local_file" ? (tab.source.contentType ?? null) : null;
  const snippetContent = tab.source.kind === "inline_snippet" ? tab.source.content : null;
  const snippetLanguage = tab.source.kind === "inline_snippet" ? (tab.source.language ?? null) : null;
  const workspaceAgentId = tab.source.kind === "desktop_workspace" ? tab.source.agentId : null;
  const workspacePath = tab.source.kind === "desktop_workspace" ? tab.source.path : null;

  const effectiveFileName = desktopMeta?.file_name ?? tab.title;
  const effectiveContentType =
    tab.source.kind === "im_attachment"
      ? tab.source.contentType
      : tab.source.kind === "local_file"
        ? tab.source.contentType || tab.source.file.type
        : desktopMeta?.mime_type ?? null;
  const effectiveKind: ArtifactKind = useMemo(() => {
    if (tab.source.kind === "inline_snippet") {
      return classifyArtifactKind(effectiveFileName, null, tab.source.language);
    }
    return classifyArtifactKind(effectiveFileName, effectiveContentType);
  }, [effectiveFileName, effectiveContentType, tab.source]);

  const { ext } = fileAttachmentMeta(effectiveFileName, effectiveContentType);

  const zhRef = useRef(zh);
  zhRef.current = zh;

  // Reset per-tab view controls only when switching tabs (not when Desktop meta refines effectiveKind).
  useEffect(() => {
    setViewMode("rich");
    setWordWrap(false);
    setShowFind(false);
    setFindQuery("");
    setCsvFilter("");
    setImageZoom("fit");
    setImageNaturalSize(null);
    setCheckerboard(tab.artifactKind === "svg");
    setQuoted(false);
    setAttachedNotice(false);
    setActionError(null);
    setStaleOnDisk(false);
    setDesktopMeta(null);
    loadedMtimeRef.current = null;
    htmlSourceAbortRef.current?.abort();
    htmlSourceAbortRef.current = null;
    htmlSourceLoadedRef.current = false;
    setHtmlSourceState({ status: "idle" });
    setAnnotationsOpen(false);
    setDraftAnchor(null);
    setDraftAnchorRect(null);
    setInspectTarget(null);
    setPostedEntries([]);
    setPostedAnchors([]);
    setHtmlSelectingElement(false);
    setOrphanedHtmlIds(new Set());
    setActiveInspectHtmlMarkId(null);
    setJumpNotice(null);
    setImageSelectingRegion(false);
    setHighlightedImageRegion(null);
    setImageScrollTarget(null);
    setPdfJumpTarget(null);
    setMediaCurrentSec(0);
    setPendingLocalJump(null);
    pendingMediaSeekRef.current = null;
    pendingVideoResumePlayRef.current = false;
    videoRenewAbortRef.current?.abort();
    videoRenewAbortRef.current = null;
    videoRenewInFlightRef.current = false;
    videoAutoErrorAttemptsRef.current = 0;
    videoErrorRetriedSrcsRef.current.clear();
    if (jumpNoticeTimerRef.current) {
      clearTimeout(jumpNoticeTimerRef.current);
      jumpNoticeTimerRef.current = null;
    }
    if (imageHighlightTimerRef.current) {
      clearTimeout(imageHighlightTimerRef.current);
      imageHighlightTimerRef.current = null;
    }
  }, [tab.key, tab.artifactKind]);

  // Default to checkerboard backdrop when an extensionless local file resolves to SVG.
  useEffect(() => {
    if (effectiveKind === "svg") {
      setCheckerboard(true);
    }
  }, [effectiveKind]);

  // Main loader for all 4 ArtifactSource kinds.
  useEffect(() => {
    const controller = new AbortController();
    const createdBlobUrls: string[] = [];
    cachedBlobRef.current = null;
    setState({ status: "loading" });
    setActionError(null);
    setStaleOnDisk(false);
    htmlSourceAbortRef.current?.abort();
    htmlSourceAbortRef.current = null;
    htmlSourceLoadedRef.current = false;
    setHtmlSourceState({ status: "idle" });
    videoRenewAbortRef.current?.abort();
    videoRenewAbortRef.current = null;
    videoRenewInFlightRef.current = false;
    videoAutoErrorAttemptsRef.current = 0;
    videoErrorRetriedSrcsRef.current.clear();
    pendingVideoResumePlayRef.current = false;

    const trackBlob = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      createdBlobUrls.push(url);
      return url;
    };

    async function load() {
      try {
        const src = sourceRef.current;

        // 1. Inline code/artifact snippet from chat
        if (src.kind === "inline_snippet") {
          const byteLength = new TextEncoder().encode(src.content).byteLength;
          const kind = classifyArtifactKind(tab.title, null, src.language);
          if (kind === "html") {
            setState({ status: "html_srcdoc", html: src.content, byteLength });
            return;
          }
          if (kind === "svg") {
            const svgBlob = new Blob([src.content], { type: "image/svg+xml;charset=utf-8" });
            cachedBlobRef.current = svgBlob;
            setState({
              status: "svg",
              blobUrl: trackBlob(svgBlob),
              xml: src.content,
              truncated: false,
              byteLength,
              totalBytes: byteLength,
            });
            return;
          }
          cachedBlobRef.current = new Blob([src.content], { type: "text/plain;charset=utf-8" });
          setState({
            status: "text",
            text: src.content,
            truncated: false,
            byteLength,
            totalBytes: byteLength,
          });
          return;
        }

        // 2. User-picked local file via File API (works on both Desktop & Web)
        if (src.kind === "local_file") {
          const file = src.file;
          const kind = classifyArtifactKind(src.fileName, src.contentType || file.type);
          cachedBlobRef.current = file;
          if (kind === "unsupported") {
            setState({ status: "unsupported", byteLength: file.size });
            return;
          }
          if (kind === "html") {
            if (file.size > HTML_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: file.size, limitBytes: HTML_PREVIEW_MAX_BYTES });
              return;
            }
            const buf = await blobToArrayBuffer(file);
            if (controller.signal.aborted) return;
            const bytes = new Uint8Array(buf);
            let html: string;
            if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
              html = new TextDecoder("utf-16le").decode(bytes.subarray(2));
            } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
              html = new TextDecoder("utf-16be").decode(bytes.subarray(2));
            } else {
              html = new TextDecoder("utf-8").decode(bytes);
            }
            setState({ status: "html_srcdoc", html, byteLength: file.size });
            return;
          }
          if (kind === "svg") {
            if (file.size > SVG_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: file.size, limitBytes: SVG_PREVIEW_MAX_BYTES });
              return;
            }
            const res = await readFileAsBoundedText(file, TEXT_PREVIEW_MAX_BYTES);
            if (controller.signal.aborted) return;
            if (res.status === "binary") {
              setState({ status: "binary", byteLength: res.byteLength });
              return;
            }
            const svgBlob = new Blob([file], { type: "image/svg+xml" });
            setState({
              status: "svg",
              blobUrl: trackBlob(svgBlob),
              xml: res.text,
              truncated: res.truncated,
              byteLength: res.byteLength,
              totalBytes: file.size,
            });
            return;
          }
          if (kind === "image") {
            if (file.size > IMAGE_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: file.size, limitBytes: IMAGE_PREVIEW_MAX_BYTES });
              return;
            }
            setState({ status: "image", blobUrl: trackBlob(file), byteLength: file.size });
            return;
          }
          if (kind === "pdf") {
            if (file.size > PDF_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: file.size, limitBytes: PDF_PREVIEW_MAX_BYTES });
              return;
            }
            const buf = await blobToArrayBuffer(file);
            if (controller.signal.aborted) return;
            setState({ status: "pdf", data: new Uint8Array(buf), byteLength: file.size });
            return;
          }
          if (kind === "excel") {
            if (file.size > EXCEL_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: file.size, limitBytes: EXCEL_PREVIEW_MAX_BYTES });
              return;
            }
            const buf = await blobToArrayBuffer(file);
            if (controller.signal.aborted) return;
            setState({ status: "excel", data: new Uint8Array(buf), byteLength: file.size });
            return;
          }
          if (kind === "audio") {
            if (file.size > AUDIO_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: file.size, limitBytes: AUDIO_PREVIEW_MAX_BYTES });
              return;
            }
            setState({ status: "audio", blobUrl: trackBlob(file), byteLength: file.size });
            return;
          }
          if (kind === "video") {
            setState({ status: "video", srcUrl: trackBlob(file), byteLength: file.size });
            return;
          }
          const res = await readFileAsBoundedText(file, TEXT_PREVIEW_MAX_BYTES);
          if (controller.signal.aborted) return;
          if (res.status === "binary") {
            setState({ status: "binary", byteLength: res.byteLength });
            return;
          }
          setState({
            status: "text",
            text: res.text,
            truncated: res.truncated,
            byteLength: res.byteLength,
            totalBytes: res.totalBytes,
          });
          return;
        }

        // 3. Desktop authorized local workspace file
        if (src.kind === "desktop_workspace") {
          if (!self) {
            setState({ status: "error", message: zh ? "请先登录后查看本机文件。" : "Sign in to view local workspace files." });
            return;
          }
          const meta = await getDesktopWorkspaceFileMeta({ agent_id: src.agentId, path: src.path });
          if (controller.signal.aborted) return;
          setDesktopMeta(meta);
          loadedMtimeRef.current = { mtimeMs: meta.mtime_ms, byteSize: meta.byte_size };

          if (meta.is_directory) {
            setState({ status: "directory", relativePath: meta.relative_path });
            return;
          }

          const kind = classifyArtifactKind(meta.file_name, meta.mime_type);
          if (kind === "unsupported") {
            setState({ status: "unsupported", byteLength: meta.byte_size });
            return;
          }
          if (kind === "html") {
            if (meta.byte_size > HTML_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: meta.byte_size, limitBytes: HTML_PREVIEW_MAX_BYTES });
              return;
            }
            if (meta.html_preview_url) {
              setState({ status: "html_url", previewUrl: meta.html_preview_url, byteLength: meta.byte_size });
              return;
            }
            setState({ status: "error", message: zh ? "无法生成本机 HTML 安全预览地址。" : "Unable to create local HTML sandbox preview." });
            return;
          }
          if (kind === "pdf" || kind === "excel" || kind === "image" || kind === "audio" || kind === "video") {
            const limit =
              kind === "pdf"
                ? PDF_PREVIEW_MAX_BYTES
                : kind === "excel"
                  ? EXCEL_PREVIEW_MAX_BYTES
                  : kind === "audio"
                    ? AUDIO_PREVIEW_MAX_BYTES
                    : IMAGE_PREVIEW_MAX_BYTES;
            if (meta.byte_size > limit) {
              setState({ status: "too_large", totalBytes: meta.byte_size, limitBytes: limit });
              return;
            }
            const res = await readDesktopWorkspaceFile(
              { agent_id: src.agentId, path: src.path, max_bytes: limit },
              controller.signal,
            );
            const rawBlob = await res.blob();
            if (controller.signal.aborted) return;
            const typedBlob = meta.mime_type ? new Blob([rawBlob], { type: meta.mime_type }) : rawBlob;
            cachedBlobRef.current = typedBlob;
            if (kind === "pdf" || kind === "excel") {
              const buf = await blobToArrayBuffer(typedBlob);
              if (controller.signal.aborted) return;
              setState({ status: kind, data: new Uint8Array(buf), byteLength: typedBlob.size });
              return;
            }
            const blobUrl = trackBlob(typedBlob);
            if (kind === "image") setState({ status: "image", blobUrl, byteLength: typedBlob.size });
            else if (kind === "audio") setState({ status: "audio", blobUrl, byteLength: typedBlob.size });
            else setState({ status: "video", srcUrl: blobUrl, byteLength: typedBlob.size });
            return;
          }
          if (kind === "svg") {
            if (meta.byte_size > SVG_PREVIEW_MAX_BYTES) {
              setState({ status: "too_large", totalBytes: meta.byte_size, limitBytes: SVG_PREVIEW_MAX_BYTES });
              return;
            }
            const res = await readDesktopWorkspaceFile(
              { agent_id: src.agentId, path: src.path, max_bytes: SVG_PREVIEW_MAX_BYTES },
              controller.signal,
            );
            const readRes = await readBoundedTextPreview(res, SVG_PREVIEW_MAX_BYTES);
            if (controller.signal.aborted) return;
            if (readRes.status === "binary") {
              setState({ status: "binary", byteLength: readRes.byteLength });
              return;
            }
            if (readRes.truncated) {
              setState({ status: "too_large", totalBytes: meta.byte_size || readRes.totalBytes, limitBytes: SVG_PREVIEW_MAX_BYTES });
              return;
            }
            const svgBlob = new Blob([new Uint8Array(readRes.bytes)], { type: "image/svg+xml" });
            cachedBlobRef.current = svgBlob;
            setState({
              status: "svg",
              blobUrl: trackBlob(svgBlob),
              xml: readRes.text,
              truncated: readRes.truncated,
              byteLength: readRes.byteLength,
              totalBytes: meta.byte_size,
            });
            return;
          }

          // Text / Markdown / CSV / JSON / Diff / Code
          const res = await readDesktopWorkspaceFile(
            { agent_id: src.agentId, path: src.path, max_bytes: TEXT_PREVIEW_MAX_BYTES },
            controller.signal,
          );
          const readRes = await readBoundedTextPreview(res, TEXT_PREVIEW_MAX_BYTES);
          if (controller.signal.aborted) return;
          if (readRes.status === "binary") {
            setState({ status: "binary", byteLength: readRes.byteLength });
            return;
          }
          const serverTruncated = res.headers.get("x-crewden-truncated") === "true";
          const totalHeader = Number.parseInt(res.headers.get("x-crewden-total-bytes") ?? "", 10);
          const totalBytes = Number.isFinite(totalHeader) ? totalHeader : meta.byte_size;
          if (!readRes.truncated && !serverTruncated) {
            cachedBlobRef.current = new Blob([new Uint8Array(readRes.bytes)], {
              type: meta.mime_type || "text/plain;charset=utf-8",
            });
          }
          setState({
            status: "text",
            text: readRes.text,
            truncated: readRes.truncated || serverTruncated,
            byteLength: readRes.byteLength,
            totalBytes,
          });
          return;
        }

        // 4. IM protected attachment / media
        if (src.kind !== "im_attachment") return;
        const privateUrl = protectedResourceUrl(src.href);
        const attachmentParams = parseProtectedAttachmentParams(src.href);
        const kind = classifyArtifactKind(src.fileName, src.contentType);

        if (kind === "unsupported") {
          setState({ status: "unsupported", byteLength: null });
          return;
        }
        if (!self || !privateUrl) {
          setState({ status: "error" });
          return;
        }

        if (kind === "html") {
          if (isDesktopClient()) {
            const local = await readDownloadedPreview(privateUrl, "html", controller.signal).catch(() => null);
            if (controller.signal.aborted) return;
            if (local?.status === 413) {
              setState({ status: "too_large", totalBytes: null, limitBytes: HTML_PREVIEW_MAX_BYTES });
              return;
            }
            if (local?.ok) {
              const localBytes = await local.arrayBuffer();
              if (controller.signal.aborted) return;
              cachedBlobRef.current = new Blob([localBytes], { type: "text/html;charset=utf-8" });
              setState({
                status: "html_local",
                localBytes,
                byteLength: localBytes.byteLength,
                source: decodeBoundedUtf8(localBytes),
              });
              return;
            }
          }
          if (!attachmentParams) {
            setState({ status: "error" });
            return;
          }
          const op = mediaHttp.htmlPreviewUrl.request({ params: attachmentParams });
          const response = await authFetch(op.path, {
            signal: controller.signal,
            cache: "no-store",
            redirect: "error",
          });
          if (controller.signal.aborted) return;
          if (response.status === 413) {
            setState({ status: "too_large", totalBytes: null, limitBytes: HTML_PREVIEW_MAX_BYTES });
            return;
          }
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = op.decode(await response.json());
          if (controller.signal.aborted) return;
          setState({ status: "html_url", previewUrl: data.url, byteLength: data.byte_size });
          return;
        }

        if (kind === "video") {
          if (!attachmentParams) {
            setState({ status: "error" });
            return;
          }
          const op = mediaHttp.videoStreamUrl.request({ params: attachmentParams });
          const response = await authFetch(op.path, {
            signal: controller.signal,
            cache: "no-store",
            redirect: "error",
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = op.decode(await response.json());
          if (controller.signal.aborted) return;
          const parsedExpires = Date.parse(data.expires_at);
          setState({
            status: "video",
            srcUrl: new URL(data.url, window.location.origin).href,
            byteLength: data.byte_size,
            expiresAtMs: Number.isFinite(parsedExpires) ? parsedExpires : undefined,
          });
          return;
        }

        // Desktop local-first preview: reuse verified local downloaded copy when present,
        // transparently falling back to protected online fetch when absent or unavailable.
        let localResponse: Response | null = null;
        if (
          isDesktopClient() &&
          (kind === "pdf" || kind === "excel" || kind === "markdown" || kind === "csv" || kind === "json" || kind === "diff" || kind === "code")
        ) {
          const candidate = await readDownloadedPreview(
            privateUrl,
            kind === "pdf" || kind === "excel" ? kind : "text",
            controller.signal,
          ).catch(() => null);
          if (controller.signal.aborted) return;
          if (candidate?.status === 413) {
            const limitBytes = kind === "pdf" ? PDF_PREVIEW_MAX_BYTES
              : kind === "excel" ? EXCEL_PREVIEW_MAX_BYTES : TEXT_PREVIEW_MAX_BYTES;
            setState({ status: "too_large", totalBytes: null, limitBytes });
            return;
          }
          if (candidate?.ok) localResponse = candidate;
        }

        const response =
          localResponse ??
          (await authFetch(privateUrl, {
            signal: controller.signal,
            cache: "no-store",
            redirect: "error",
          }));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (controller.signal.aborted) return;

        const lenHeader = response.headers?.get("content-length");
        const parsedLen = lenHeader ? Number.parseInt(lenHeader, 10) : Number.NaN;

        if (kind === "pdf" || kind === "excel" || kind === "image" || kind === "audio") {
          const limit =
            kind === "pdf"
              ? PDF_PREVIEW_MAX_BYTES
              : kind === "excel"
                ? EXCEL_PREVIEW_MAX_BYTES
                : kind === "audio"
                  ? AUDIO_PREVIEW_MAX_BYTES
                  : IMAGE_PREVIEW_MAX_BYTES;
          if (Number.isFinite(parsedLen) && parsedLen > limit) {
            setState({ status: "too_large", totalBytes: parsedLen, limitBytes: limit });
            return;
          }
          const rawBlob = await response.blob();
          if (controller.signal.aborted) return;
          if (rawBlob.size > limit) {
            setState({ status: "too_large", totalBytes: rawBlob.size, limitBytes: limit });
            return;
          }
          const typedBlob =
            kind === "pdf" && rawBlob.type !== "application/pdf"
              ? new Blob([rawBlob], { type: "application/pdf" })
              : rawBlob;
          cachedBlobRef.current = typedBlob;
          if (kind === "pdf" || kind === "excel") {
            const buf = await blobToArrayBuffer(typedBlob);
            if (controller.signal.aborted) return;
            setState({ status: kind, data: new Uint8Array(buf), byteLength: typedBlob.size });
            return;
          }
          const blobUrl = trackBlob(typedBlob);
          if (kind === "image") setState({ status: "image", blobUrl, byteLength: typedBlob.size });
          else setState({ status: "audio", blobUrl, byteLength: typedBlob.size });
          return;
        }

        if (kind === "svg") {
          if (Number.isFinite(parsedLen) && parsedLen > SVG_PREVIEW_MAX_BYTES) {
            setState({ status: "too_large", totalBytes: parsedLen, limitBytes: SVG_PREVIEW_MAX_BYTES });
            return;
          }
          const readRes = await readBoundedTextPreview(response, SVG_PREVIEW_MAX_BYTES);
          if (controller.signal.aborted) return;
          if (readRes.status === "binary") {
            setState({ status: "binary", byteLength: readRes.byteLength });
            return;
          }
          if (readRes.truncated) {
            setState({ status: "too_large", totalBytes: readRes.totalBytes, limitBytes: SVG_PREVIEW_MAX_BYTES });
            return;
          }
          const svgBlob = new Blob([new Uint8Array(readRes.bytes)], { type: "image/svg+xml" });
          cachedBlobRef.current = svgBlob;
          setState({
            status: "svg",
            blobUrl: trackBlob(svgBlob),
            xml: readRes.text,
            truncated: readRes.truncated,
            byteLength: readRes.byteLength,
            totalBytes: readRes.totalBytes,
          });
          return;
        }

        const readRes = await readBoundedTextPreview(response, TEXT_PREVIEW_MAX_BYTES);
        if (controller.signal.aborted) return;
        if (readRes.status === "binary") {
          setState({ status: "binary", byteLength: readRes.byteLength });
          return;
        }
        const localSizeHeader = localResponse?.headers?.get("x-crewden-file-size");
        const localTotalBytes = localSizeHeader ? Number.parseInt(localSizeHeader, 10) : Number.NaN;
        const totalBytes = Number.isFinite(localTotalBytes) ? localTotalBytes : readRes.totalBytes;
        if (!readRes.truncated) {
          cachedBlobRef.current = new Blob([new Uint8Array(readRes.bytes)], {
            type: src.contentType || "text/plain;charset=utf-8",
          });
        }
        setState({
          status: "text",
          text: readRes.text,
          truncated: readRes.truncated,
          byteLength: readRes.byteLength,
          totalBytes,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        if (sourceRef.current.kind === "desktop_workspace") {
          setState({ status: "error", message: localizeDesktopReadError(err, zhRef.current) });
        } else {
          setState({ status: "error" });
        }
      }
    }

    void load();

    return () => {
      controller.abort();
      videoRenewAbortRef.current?.abort();
      videoRenewAbortRef.current = null;
      videoRenewInFlightRef.current = false;
      for (const url of createdBlobUrls) URL.revokeObjectURL(url);
    };
  }, [
    tab.key,
    tab.title,
    sourceKind,
    imHref,
    imFileName,
    imContentType,
    localFileObj,
    localFileName,
    localContentType,
    snippetContent,
    snippetLanguage,
    workspaceAgentId,
    workspacePath,
    self,
    reloadSeq,
  ]);

  const renewProtectedVideoStream = useCallback(
    async (
      videoEl: HTMLVideoElement | null,
      trigger: "play" | "seeking" | "error",
      currentSrcUrl: string,
    ) => {
      if (sourceKind !== "im_attachment" || !imHref || !self) return;
      const attachmentParams = parseProtectedAttachmentParams(imHref);
      if (!attachmentParams) return;

      if (videoEl) {
        const resumeSec = Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 0
          ? videoEl.currentTime
          : pendingMediaSeekRef.current;
        if (resumeSec !== null && resumeSec >= 0) {
          pendingMediaSeekRef.current = resumeSec;
        }
        if (trigger === "play" || !videoEl.paused) {
          pendingVideoResumePlayRef.current = true;
        }
      } else if (trigger === "play") {
        pendingVideoResumePlayRef.current = true;
      }

      if (videoRenewInFlightRef.current) return;

      if (trigger === "error") {
        if (
          videoAutoErrorAttemptsRef.current >= 1 ||
          (currentSrcUrl && videoErrorRetriedSrcsRef.current.has(currentSrcUrl))
        ) {
          setActionError(
            zhRef.current
              ? "视频加载失败，请重试或下载原文件。"
              : "Video stream failed to load. Retry or download the original file.",
          );
          return;
        }
        videoAutoErrorAttemptsRef.current += 1;
        if (currentSrcUrl) videoErrorRetriedSrcsRef.current.add(currentSrcUrl);
      }

      videoRenewInFlightRef.current = true;
      videoRenewAbortRef.current?.abort();
      const controller = new AbortController();
      videoRenewAbortRef.current = controller;

      try {
        const op = mediaHttp.videoStreamUrl.request({ params: attachmentParams });
        const response = await authFetch(op.path, {
          signal: controller.signal,
          cache: "no-store",
          redirect: "error",
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = op.decode(await response.json());
        if (controller.signal.aborted) return;
        const parsedExpires = Date.parse(data.expires_at);
        const nextSrcUrl = new URL(data.url, window.location.origin).href;
        setActionError(null);
        setState(prev =>
          prev.status === "video"
            ? {
                status: "video",
                srcUrl: nextSrcUrl,
                byteLength: data.byte_size,
                expiresAtMs: Number.isFinite(parsedExpires) ? parsedExpires : undefined,
              }
            : prev,
        );
      } catch {
        if (!controller.signal.aborted) {
          setActionError(
            zhRef.current
              ? "视频流续期失败，请重试或下载原文件。"
              : "Unable to renew video stream. Retry or download the original file.",
          );
        }
      } finally {
        if (videoRenewAbortRef.current === controller) {
          videoRenewAbortRef.current = null;
          videoRenewInFlightRef.current = false;
        }
      }
    },
    [imHref, self, sourceKind],
  );

  // Lazy-load raw HTML source when switching an `html_url` tab to Source view.
  useEffect(() => {
    if (state.status !== "html_url" || viewMode !== "raw" || htmlSourceLoadedRef.current) return;
    htmlSourceLoadedRef.current = true;
    let completed = false;
    const controller = new AbortController();
    htmlSourceAbortRef.current = controller;
    setHtmlSourceState({ status: "loading" });

    async function loadSource() {
      try {
        let response: Response;
        if (sourceKind === "desktop_workspace" && workspaceAgentId && workspacePath) {
          response = await readDesktopWorkspaceFile(
            { agent_id: workspaceAgentId, path: workspacePath, max_bytes: TEXT_PREVIEW_MAX_BYTES },
            controller.signal,
          );
        } else if (sourceKind === "im_attachment" && imHref) {
          const privateUrl = protectedResourceUrl(imHref);
          if (!privateUrl) throw new Error("Invalid attachment URL");
          response = await authFetch(privateUrl, {
            signal: controller.signal,
            cache: "no-store",
            redirect: "error",
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
        } else {
          throw new Error("Unsupported HTML source");
        }
        const res = await readBoundedTextPreview(response, TEXT_PREVIEW_MAX_BYTES);
        if (controller.signal.aborted) return;
        if (res.status === "binary") {
          completed = true;
          setHtmlSourceState({ status: "binary" });
          return;
        }
        if (!res.truncated) {
          cachedBlobRef.current = new Blob([new Uint8Array(res.bytes)], { type: "text/html;charset=utf-8" });
        }
        completed = true;
        setHtmlSourceState({
          status: "text",
          text: res.text,
          truncated: res.truncated,
          byteLength: res.byteLength,
          totalBytes: res.totalBytes,
        });
      } catch {
        htmlSourceLoadedRef.current = false;
        if (!controller.signal.aborted) setHtmlSourceState({ status: "error" });
      }
    }

    void loadSource();
    return () => {
      controller.abort();
      if (htmlSourceAbortRef.current === controller) {
        htmlSourceAbortRef.current = null;
      }
      if (!completed) {
        htmlSourceLoadedRef.current = false;
      }
    };
  }, [state.status, viewMode, sourceKind, workspaceAgentId, workspacePath, imHref]);

  // Throttled (>= 1500ms) freshness check on window focus / visibilitychange for Desktop local files.
  useEffect(() => {
    if (sourceKind !== "desktop_workspace" || !workspaceAgentId || !workspacePath || !self) return;
    const agentId = workspaceAgentId;
    const path = workspacePath;
    const checkFreshness = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFreshnessCheckRef.current < FRESHNESS_THROTTLE_MS) return;
      if (!loadedMtimeRef.current) return;
      lastFreshnessCheckRef.current = now;
      void getDesktopWorkspaceFileMeta({ agent_id: agentId, path })
        .then(meta => {
          const prev = loadedMtimeRef.current;
          if (prev && (meta.mtime_ms !== prev.mtimeMs || meta.byte_size !== prev.byteSize)) {
            setStaleOnDisk(true);
          }
        })
        .catch(() => {
          // Ignore transient focus probe errors; user can still click Reload explicitly.
        });
    };
    window.addEventListener("focus", checkFreshness);
    document.addEventListener("visibilitychange", checkFreshness);
    return () => {
      window.removeEventListener("focus", checkFreshness);
      document.removeEventListener("visibilitychange", checkFreshness);
    };
  }, [sourceKind, workspaceAgentId, workspacePath, self]);

  const activeText = useMemo(() => {
    if (state.status === "text") return state;
    if (state.status === "svg") {
      return {
        text: state.xml,
        truncated: state.truncated,
        byteLength: state.byteLength,
        totalBytes: state.totalBytes,
      };
    }
    if (state.status === "html_srcdoc") {
      return {
        text: state.html,
        truncated: false,
        byteLength: state.byteLength,
        totalBytes: state.byteLength,
      };
    }
    if (state.status === "html_local") {
      return state.source.status === "text" ? state.source : null;
    }
    if (state.status === "html_url" && viewMode === "raw" && htmlSourceState.status === "text") {
      return htmlSourceState;
    }
    return null;
  }, [state, viewMode, htmlSourceState]);

  const lines = useMemo(() => (activeText ? activeText.text.split(/\r\n|\n|\r/) : []), [activeText]);

  const parsedCsv = useMemo(() => {
    if (effectiveKind !== "csv" || state.status !== "text") return null;
    const delimiter = isTsvFile(effectiveFileName, effectiveContentType) ? "\t" : ",";
    return parseDelimitedTable(state.text, delimiter);
  }, [effectiveKind, state, effectiveFileName, effectiveContentType]);

  const filteredCsvRows = useMemo(() => {
    if (!parsedCsv) return [];
    const q = csvFilter.trim().toLowerCase();
    if (!q) return parsedCsv.rows.map((cells, idx) => ({ rowNum: idx + 1, cells }));
    return parsedCsv.rows
      .map((cells, idx) => ({ rowNum: idx + 1, cells }))
      .filter(row => row.cells.some(c => c.toLowerCase().includes(q)));
  }, [parsedCsv, csvFilter]);

  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q || !activeText) return new Set<number>();
    const hits = new Set<number>();
    lines.forEach((line, idx) => {
      if (line.toLowerCase().includes(q)) hits.add(idx);
    });
    return hits;
  }, [findQuery, activeText, lines]);

  const highlightLang = useMemo(() => {
    const hint = tab.source.kind === "inline_snippet" ? tab.source.language : null;
    return inferHighlightLanguage(effectiveFileName, hint);
  }, [effectiveFileName, tab.source]);

  const subtitle = useMemo(() => {
    const parts: string[] = [];
    if (tab.source.kind === "desktop_workspace") {
      parts.push(desktopMeta?.relative_path ?? tab.source.path);
    } else if (tab.source.kind === "local_file") {
      parts.push(zh ? "本地打开" : "Local file");
    } else if (tab.source.kind === "inline_snippet") {
      parts.push(zh ? "消息片段" : "Snippet");
    } else {
      parts.push(ext);
    }
    if (state.status === "text") {
      if (effectiveKind === "csv" && parsedCsv) {
        parts.push(zh ? `${parsedCsv.totalRows} 行 · ${parsedCsv.headers.length} 列` : `${parsedCsv.totalRows} rows · ${parsedCsv.headers.length} cols`);
      } else {
        parts.push(zh ? `${lines.length} 行` : `${lines.length} lines`);
      }
      parts.push(formatByteSize(state.totalBytes ?? state.byteLength));
    } else if (state.status === "image") {
      if (imageNaturalSize) parts.push(`${imageNaturalSize.w}×${imageNaturalSize.h}`);
      parts.push(formatByteSize(state.byteLength));
    } else if (state.status === "svg") {
      parts.push(formatByteSize(state.totalBytes ?? state.byteLength));
    } else if (
      state.status === "html_url" ||
      state.status === "html_srcdoc" ||
      state.status === "html_local" ||
      state.status === "pdf" ||
      state.status === "excel" ||
      state.status === "audio" ||
      state.status === "video"
    ) {
      if (state.byteLength > 0) parts.push(formatByteSize(state.byteLength));
    }
    return parts.join(" · ");
  }, [tab.source, desktopMeta, ext, state, effectiveKind, parsedCsv, lines.length, imageNaturalSize, zh]);

  const showModeToggle =
    (state.status === "text" && (effectiveKind === "markdown" || effectiveKind === "csv" || effectiveKind === "json" || effectiveKind === "diff")) ||
    state.status === "html_url" ||
    state.status === "html_srcdoc" ||
    state.status === "html_local" ||
    state.status === "svg";

  const isCodeViewActive =
    (state.status === "text" && (effectiveKind === "code" || viewMode === "raw")) ||
    (state.status === "svg" && viewMode === "raw") ||
    ((state.status === "html_url" || state.status === "html_srcdoc" || state.status === "html_local") && viewMode === "raw");

  const handleDownload = useCallback(async () => {
    if (effectiveDownloading) return;
    setActionError(null);
    if (tab.source.kind === "im_attachment" && desktopDownload.start) {
      await desktopDownload.start();
      return;
    }
    if (cachedBlobRef.current) {
      triggerBlobDownload(cachedBlobRef.current, effectiveFileName);
      return;
    }
    if (tab.source.kind === "im_attachment") {
      const privateUrl = protectedResourceUrl(tab.source.href);
      if (!privateUrl) {
        if (!/^https?:\/\//i.test(tab.source.href)) {
          setActionError(zh ? "不支持的链接协议" : "Unsupported link protocol");
          return;
        }
        if (isDesktopClient()) {
          void openDesktopExternal(tab.source.href).catch(() => setActionError(zh ? "打开失败" : "Failed to open"));
        } else {
          window.open(tab.source.href, "_blank", "noreferrer");
        }
        return;
      }
      setDownloading(true);
      try {
        const res = await authFetch(privateUrl, { cache: "no-store", redirect: "error" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        triggerBlobDownload(await res.blob(), effectiveFileName);
      } catch {
        setActionError(zh ? "下载失败，请稍后重试。" : "Download failed. Please try again.");
      } finally {
        setDownloading(false);
      }
      return;
    }
    if (tab.source.kind === "desktop_workspace") {
      setDownloading(true);
      try {
        const res = await readDesktopWorkspaceFile({
          agent_id: tab.source.agentId,
          path: tab.source.path,
          max_bytes: IMAGE_PREVIEW_MAX_BYTES,
        });
        triggerBlobDownload(await res.blob(), effectiveFileName);
      } catch {
        setActionError(zh ? "读取本机文件失败" : "Failed to read local file");
      } finally {
        setDownloading(false);
      }
    }
  }, [effectiveDownloading, desktopDownload, effectiveFileName, tab.source, zh]);

  const handleDesktopAction = useCallback(
    async (action: "open" | "reveal") => {
      if (tab.source.kind !== "desktop_workspace") return;
      setActionError(null);
      try {
        await openDesktopWorkspacePath({
          agent_id: tab.source.agentId,
          path: tab.source.path,
          action,
        });
      } catch (err) {
        setActionError(localizeDesktopReadError(err, zh));
      }
    },
    [tab.source, zh],
  );

  const handleQuote = useCallback(() => {
    const label =
      tab.source.kind === "desktop_workspace" && desktopMeta?.relative_path
        ? desktopMeta.relative_path
        : effectiveFileName;
    let selected = "";
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && bodyRef.current && sel.anchorNode && bodyRef.current.contains(sel.anchorNode)) {
      selected = sel.toString().trim();
    }
    const clipped = selected ? (selected.length > 600 ? `${selected.slice(0, 600)}…` : selected) : undefined;
    let snippet: string;
    if (clipped) {
      const quotedLines = clipped
        .split(/\r?\n/)
        .map(l => `> ${l}`)
        .join("\n");
      snippet = zh
        ? `关于 \`${label}\`：\n${quotedLines}\n`
        : `Regarding \`${label}\`:\n${quotedLines}\n`;
    } else {
      snippet = zh ? `关于 \`${label}\`：` : `Regarding \`${label}\`: `;
    }
    const payload: ArtifactQuotePayload = {
      label,
      ...(clipped ? { excerpt: clipped } : {}),
      ...(tab.source.kind === "im_attachment" && tab.source.messageId
        ? {
            messageId: tab.source.messageId,
            sourceConversationId: tab.source.conversationId,
            attachmentUrl: tab.source.href,
          }
        : {}),
    };
    if (onQuoteToChat(snippet, payload)) {
      if (isMobile && onInAppNavigate) {
        onInAppNavigate();
        return;
      }
      setQuoted(true);
      window.setTimeout(() => setQuoted(false), 1600);
    }
  }, [tab.source, desktopMeta, effectiveFileName, onQuoteToChat, isMobile, onInAppNavigate, zh]);

  const handleAttachToChat = useCallback(() => {
    if (tab.source.kind !== "local_file") return;
    if (onAttachFileToChat(tab.source.file)) {
      setAttachedNotice(true);
      window.setTimeout(() => setAttachedNotice(false), 1800);
    }
  }, [tab.source, onAttachFileToChat]);

  const annotationTarget = useMemo(() => {
    if (!artifactWorkspace?.conversationSupportsAnnotations) return null;
    if (tab.source.kind !== "im_attachment" || !tab.source.messageId) return null;
    if (!isAnnotatableArtifactKind(effectiveKind, viewMode)) return null;
    return {
      conversationId: tab.source.conversationId,
      messageId: tab.source.messageId,
      threadRootMessageId: tab.source.threadRootMessageId,
      attachmentUrl: tab.source.href,
    };
  }, [artifactWorkspace?.conversationSupportsAnnotations, tab.source, effectiveKind, viewMode]);

  const annotationStorageKey = annotationTarget
    ? `${annotationTarget.conversationId}:${annotationTarget.messageId}:${annotationTarget.attachmentUrl}`
    : null;

  const storageQuotaWarning = useHasAnnotationStorageQuotaWarning(annotationStorageKey ? self : null);
  const [externalSyncReviewGate, setExternalSyncReviewGate] = useState(false);
  const [externalSyncNotice, setExternalSyncNotice] = useState<string | null>(null);

  const queuedDrafts = useMemo<QueuedDraftAnnotation[]>(() => {
    void queuedDraftsVersion;
    return loadQueuedDrafts(annotationStorageKey, self);
  }, [annotationStorageKey, queuedDraftsVersion, self]);

  const annotationsOpenRef = useRef(annotationsOpen);
  annotationsOpenRef.current = annotationsOpen;
  const queuedDraftsRef = useRef(queuedDrafts);
  queuedDraftsRef.current = queuedDrafts;
  const annotationStorageKeyRef = useRef(annotationStorageKey);
  annotationStorageKeyRef.current = annotationStorageKey;

  useEffect(() => {
    setExternalSyncReviewGate(false);
    setExternalSyncNotice(null);
  }, [annotationStorageKey]);

  // Listen for cross-tab localStorage updates so review drafts stay live and stale blind submits are prevented.
  useEffect(() => {
    if (!self) return;
    const onStorage = (event: StorageEvent) => {
      if (!isAnnotationDraftStorageEvent(event, self)) return;
      const key = annotationStorageKeyRef.current;
      const prevDrafts = queuedDraftsRef.current;
      syncAnnotationDraftsFromExternalStorage(self);
      if (!key) return;
      const latestDrafts = loadQueuedDrafts(key, self);
      if (!areQueuedDraftListsEqual(prevDrafts, latestDrafts) && annotationsOpenRef.current) {
        setExternalSyncReviewGate(true);
        setExternalSyncNotice(
          zhRef.current
            ? "其他标签页已更新待发批注，请核对后再发送"
            : "Pending annotations were updated in another tab. Please review before submitting.",
        );
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [self]);

  const handleQueueDraft = useCallback(
    (anchor: AttachmentAnnotationAnchor, content: string): SaveQueuedDraftsResult => {
      if (!annotationStorageKey || !self) return { ok: false, reason: "noop" };
      const existing = loadQueuedDrafts(annotationStorageKey, self);
      const next: QueuedDraftAnnotation = {
        id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        anchor,
        content,
      };
      const res = saveQueuedDrafts(annotationStorageKey, [...existing, next], self);
      if (res.ok) {
        setExternalSyncReviewGate(false);
        setExternalSyncNotice(null);
      }
      return res;
    },
    [annotationStorageKey, self],
  );

  const handleUpdateQueuedDraft = useCallback(
    (draftId: string, content: string): SaveQueuedDraftsResult => {
      if (!annotationStorageKey || !self) return { ok: false, reason: "noop" };
      const existing = loadQueuedDrafts(annotationStorageKey, self);
      const next = existing.map((d) => (d.id === draftId ? { ...d, content } : d));
      const res = saveQueuedDrafts(annotationStorageKey, next, self);
      if (res.ok) {
        setExternalSyncReviewGate(false);
        setExternalSyncNotice(null);
      }
      return res;
    },
    [annotationStorageKey, self],
  );

  const handleRemoveQueuedDraft = useCallback(
    (draftId: string) => {
      if (!annotationStorageKey || !self) return;
      const existing = loadQueuedDrafts(annotationStorageKey, self);
      const next = existing.filter((d) => d.id !== draftId);
      saveQueuedDrafts(annotationStorageKey, next, self);
      setExternalSyncReviewGate(false);
      setExternalSyncNotice(null);
    },
    [annotationStorageKey, self],
  );

  const handleRemoveSentQueuedDrafts = useCallback(
    (sentItems: readonly QueuedDraftAnnotation[]) => {
      if (!annotationStorageKey || !self) return;
      removeSentQueuedDrafts(annotationStorageKey, sentItems, self);
    },
    [annotationStorageKey, self],
  );

  const handleBeforeSubmitQueued = useCallback(
    (items: readonly QueuedDraftAnnotation[]): { ok: true } | { ok: false; message: string } => {
      const msg = zhRef.current
        ? "其他标签页已更新待发批注，请核对后再发送"
        : "Pending annotations were updated in another tab. Please review before submitting.";
      if (externalSyncReviewGate) {
        setExternalSyncReviewGate(false);
        setExternalSyncNotice(msg);
        return { ok: false, message: msg };
      }
      if (annotationStorageKey && self) {
        const latestStored = loadQueuedDrafts(annotationStorageKey, self);
        const submittingAll = items.length === queuedDraftsRef.current.length;
        const inSync = submittingAll
          ? areQueuedDraftListsEqual(items, latestStored)
          : items.every(item => {
              const found = latestStored.find(s => s.id === item.id);
              return Boolean(
                found &&
                  found.content === item.content &&
                  JSON.stringify(found.anchor) === JSON.stringify(item.anchor),
              );
            });
        if (!inSync) {
          syncAnnotationDraftsFromExternalStorage(self);
          setExternalSyncNotice(msg);
          return { ok: false, message: msg };
        }
      }
      setExternalSyncNotice(null);
      return { ok: true };
    },
    [annotationStorageKey, externalSyncReviewGate, self],
  );

  const handleClearQueuedDrafts = useCallback(() => {
    if (!annotationStorageKey || !self) return;
    saveQueuedDrafts(annotationStorageKey, [], self);
    setExternalSyncReviewGate(false);
    setExternalSyncNotice(null);
  }, [annotationStorageKey, self]);

  const {
    annotatedLines,
    draftLines,
    annotatedRows,
    draftRows,
    htmlMarks,
    htmlAnchorById,
    imagePins,
    pdfPageStats,
    pdfQuoteTargetsByPage,
    markdownQuoteTargets,
    mediaTimestampChips,
  } = useMemo(() => {
    const aLines = new Set<number>();
    const dLines = new Set<number>();
    const aRows = new Set<number>();
    const dRows = new Set<number>();
    const hMarks: HtmlPreviewAnnotateMark[] = [];
    const hById = new Map<string, Extract<AttachmentAnnotationAnchor, { kind: "html-dom" }>>();
    const iPins: ImagePin[] = [];
    const pStats = new Map<number, PdfPageAnnotationStats>();
    const pQuotes = new Map<number, PersistentQuoteTarget[]>();
    const mdQuotes: PersistentQuoteTarget[] = [];
    const mediaChips: Array<{ id: string; anchor: Extract<AttachmentAnnotationAnchor, { kind: "media-timestamp" }>; variant: "posted" | "draft"; label: string }> = [];

    let htmlIdx = 1;
    let imgIdx = 1;

    const bumpPdfStat = (page: number, variant: "posted" | "draft") => {
      const cur = pStats.get(page) ?? { posted: 0, draft: 0 };
      if (variant === "posted") cur.posted += 1;
      else cur.draft += 1;
      pStats.set(page, cur);
    };

    const pushHtmlDomMark = (
      id: string,
      variant: "posted" | "draft" | "active-draft",
      anchor: Extract<AttachmentAnnotationAnchor, { kind: "html-dom" }>,
    ) => {
      hMarks.push({
        id,
        index: variant === "active-draft" ? 1 : htmlIdx++,
        variant,
        target_kind: anchor.target_kind,
        ...(anchor.css_selector ? { css_selector: anchor.css_selector } : {}),
        ...(anchor.quote ? { quote: anchor.quote } : {}),
        ...(anchor.prefix ? { prefix: anchor.prefix } : {}),
        ...(anchor.suffix ? { suffix: anchor.suffix } : {}),
        ...(anchor.text_start !== undefined ? { text_start: anchor.text_start } : {}),
        ...(anchor.text_end !== undefined ? { text_end: anchor.text_end } : {}),
        ...(anchor.label ? { label: anchor.label } : {}),
      });
      hById.set(id, anchor);
    };

    for (const entry of postedEntries) {
      const anchor = entry.anchor;
      if (anchor.kind === "lines") {
        for (let n = anchor.start; n <= Math.min(anchor.end, anchor.start + 200); n += 1) aLines.add(n);
      } else if (anchor.kind === "csv-rows") {
        for (let n = anchor.start; n <= Math.min(anchor.end, anchor.start + 200); n += 1) aRows.add(n);
      } else if (anchor.kind === "html-dom") {
        pushHtmlDomMark(`posted-${entry.id}`, "posted", anchor);
      } else if (anchor.kind === "image-region") {
        iPins.push({ id: `posted-${entry.id}`, anchor, variant: "posted", index: imgIdx++, title: entry.content });
      } else if (anchor.kind === "pdf-page") {
        bumpPdfStat(anchor.page, "posted");
        if (anchor.quote?.trim()) {
          const list = pQuotes.get(anchor.page) ?? [];
          list.push({
            id: `posted-${entry.id}`,
            anchor,
            quote: anchor.quote.trim(),
            prefix: anchor.prefix,
            suffix: anchor.suffix,
            text_start: anchor.text_start,
            text_end: anchor.text_end,
            variant: "posted",
          });
          pQuotes.set(anchor.page, list);
        }
      } else if (anchor.kind === "md-section") {
        if (anchor.quote?.trim()) {
          mdQuotes.push({
            id: `posted-${entry.id}`,
            anchor,
            quote: anchor.quote.trim(),
            prefix: anchor.prefix,
            suffix: anchor.suffix,
            text_start: anchor.text_start,
            text_end: anchor.text_end,
            variant: "posted",
          });
        }
      } else if (anchor.kind === "media-timestamp") {
        mediaChips.push({
          id: `posted-${entry.id}`,
          anchor,
          variant: "posted",
          label: formatMediaTimestamp(anchor.time_sec),
        });
      }
    }

    for (const item of queuedDrafts) {
      const anchor = item.anchor;
      if (anchor.kind === "lines") {
        for (let n = anchor.start; n <= Math.min(anchor.end, anchor.start + 200); n += 1) dLines.add(n);
      } else if (anchor.kind === "csv-rows") {
        for (let n = anchor.start; n <= Math.min(anchor.end, anchor.start + 200); n += 1) dRows.add(n);
      } else if (anchor.kind === "html-dom") {
        pushHtmlDomMark(`draft-${item.id}`, "draft", anchor);
      } else if (anchor.kind === "image-region") {
        iPins.push({ id: `draft-${item.id}`, anchor, variant: "draft", index: imgIdx++, title: item.content });
      } else if (anchor.kind === "pdf-page") {
        bumpPdfStat(anchor.page, "draft");
        if (anchor.quote?.trim()) {
          const list = pQuotes.get(anchor.page) ?? [];
          list.push({
            id: `draft-${item.id}`,
            anchor,
            quote: anchor.quote.trim(),
            prefix: anchor.prefix,
            suffix: anchor.suffix,
            text_start: anchor.text_start,
            text_end: anchor.text_end,
            variant: "draft",
          });
          pQuotes.set(anchor.page, list);
        }
      } else if (anchor.kind === "md-section") {
        if (anchor.quote?.trim()) {
          mdQuotes.push({
            id: `draft-${item.id}`,
            anchor,
            quote: anchor.quote.trim(),
            prefix: anchor.prefix,
            suffix: anchor.suffix,
            text_start: anchor.text_start,
            text_end: anchor.text_end,
            variant: "draft",
          });
        }
      } else if (anchor.kind === "media-timestamp") {
        mediaChips.push({
          id: `draft-${item.id}`,
          anchor,
          variant: "draft",
          label: formatMediaTimestamp(anchor.time_sec),
        });
      }
    }

    // Transient active-draft highlight keeps a live trackable DOM/bridge anchor after textarea focus clears selection.
    if (draftAnchor) {
      if (draftAnchor.kind === "html-dom") {
        pushHtmlDomMark("__active-draft__", "active-draft", draftAnchor);
      } else if (draftAnchor.kind === "md-section" && draftAnchor.quote?.trim()) {
        mdQuotes.push({
          id: "__active-draft__",
          anchor: draftAnchor,
          quote: draftAnchor.quote.trim(),
          prefix: draftAnchor.prefix,
          suffix: draftAnchor.suffix,
          text_start: draftAnchor.text_start,
          text_end: draftAnchor.text_end,
          variant: "active-draft",
        });
      } else if (draftAnchor.kind === "pdf-page" && draftAnchor.quote?.trim()) {
        const list = pQuotes.get(draftAnchor.page) ?? [];
        list.push({
          id: "__active-draft__",
          anchor: draftAnchor,
          quote: draftAnchor.quote.trim(),
          prefix: draftAnchor.prefix,
          suffix: draftAnchor.suffix,
          text_start: draftAnchor.text_start,
          text_end: draftAnchor.text_end,
          variant: "active-draft",
        });
        pQuotes.set(draftAnchor.page, list);
      }
    }

    // Fallback: if postedAnchors arrived before postedEntries synced, preserve line/row dots.
    if (postedEntries.length === 0 && postedAnchors.length > 0) {
      for (const anchor of postedAnchors) {
        if (anchor.kind === "lines") {
          for (let n = anchor.start; n <= Math.min(anchor.end, anchor.start + 200); n += 1) aLines.add(n);
        } else if (anchor.kind === "csv-rows") {
          for (let n = anchor.start; n <= Math.min(anchor.end, anchor.start + 200); n += 1) aRows.add(n);
        }
      }
    }

    return {
      annotatedLines: aLines,
      draftLines: dLines,
      annotatedRows: aRows,
      draftRows: dRows,
      htmlMarks: hMarks,
      htmlAnchorById: hById,
      imagePins: iPins,
      pdfPageStats: pStats,
      pdfQuoteTargetsByPage: pQuotes,
      markdownQuoteTargets: mdQuotes,
      mediaTimestampChips: mediaChips,
    };
  }, [postedEntries, postedAnchors, queuedDrafts, draftAnchor]);

  const showTemporaryJumpNotice = useCallback((message: string) => {
    setJumpNotice(message);
    if (jumpNoticeTimerRef.current) clearTimeout(jumpNoticeTimerRef.current);
    jumpNoticeTimerRef.current = setTimeout(() => {
      setJumpNotice(null);
      jumpNoticeTimerRef.current = null;
    }, 3200);
  }, []);

  const openDraftAnchor = useCallback(
    (anchor: AttachmentAnnotationAnchor, rect: AnchorScreenRect | null = null) => {
      htmlTrackedRef.current = null;
      setSelectionPill(null);
      setInspectTarget(null);
      setActiveInspectHtmlMarkId(null);
      setDraftAnchor(anchor);
      setDraftAnchorRect(rect);
      setHtmlSelectingElement(false);
      setImageSelectingRegion(false);
      setActionError(null);
    },
    [],
  );

  const openInspectSpot = useCallback(
    (anchor: AttachmentAnnotationAnchor, rect: AnchorScreenRect, htmlMarkId?: string) => {
      htmlTrackedRef.current = null;
      setSelectionPill(null);
      setDraftAnchor(null);
      setDraftAnchorRect(null);
      setActiveInspectHtmlMarkId(htmlMarkId ?? null);
      setInspectTarget({ anchor, rect });
    },
    [],
  );

  useEffect(() => {
    if (!draftAnchor && !inspectTarget) {
      htmlTrackedRef.current = null;
    }
  }, [draftAnchor, inspectTarget]);

  // Persistent clickable highlights on quoted Markdown passages (useLayoutEffect ensures lossless unwrap before React reconciles).
  useLayoutEffect(() => {
    if (effectiveKind !== "markdown" || viewMode !== "rich" || state.status !== "text") return;
    if (markdownQuoteTargets.length === 0) return;
    const mdRoot = bodyRef.current?.querySelector<HTMLElement>('[data-anchor-md-root="true"]') ?? null;
    if (!mdRoot) return;
    return applyPersistentTextHighlights(mdRoot, markdownQuoteTargets, (anchor, r) => {
      openInspectSpot(anchor, {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      });
    });
  }, [effectiveKind, viewMode, state, markdownQuoteTargets, openInspectSpot]);

  const handleHtmlAnnotationSelected = useCallback(
    (selection: HtmlPreviewAnnotateSelection, screenRect: HtmlScreenRect) => {
      const anchor: Extract<AttachmentAnnotationAnchor, { kind: "html-dom" }> = {
        kind: "html-dom",
        target_kind: selection.target_kind,
        ...(selection.css_selector ? { css_selector: selection.css_selector } : {}),
        ...(selection.quote ? { quote: selection.quote } : {}),
        ...(selection.prefix ? { prefix: selection.prefix } : {}),
        ...(selection.suffix ? { suffix: selection.suffix } : {}),
        ...(selection.text_start !== undefined ? { text_start: selection.text_start } : {}),
        ...(selection.text_end !== undefined ? { text_end: selection.text_end } : {}),
        ...(selection.label ? { label: selection.label } : {}),
        ...(selection.headings?.length ? { headings: selection.headings } : {}),
        ...(selection.region ? { region: selection.region } : {}),
      };
      if (selection.target_kind === "element") {
        openDraftAnchor(anchor, screenRect);
      } else {
        setSelectionPill({ anchor, rect: screenRect });
      }
    },
    [openDraftAnchor],
  );

  const handleHtmlAnnotationUnselected = useCallback(() => {
    setSelectionPill(prev => (prev?.anchor.kind === "html-dom" ? null : prev));
  }, []);

  const handleHtmlAnnotationsAnchored = useCallback((results: HtmlPreviewAnchorResult[]) => {
    setOrphanedHtmlIds(prev => {
      const next = new Set<string>();
      for (const r of results) {
        if (r.state === "orphaned") next.add(r.id);
      }
      if (next.size === prev.size && Array.from(next).every(id => prev.has(id))) {
        return prev;
      }
      return next;
    });
  }, []);

  const handleHtmlAnnotationActivated = useCallback(
    (id: string, screenRect: HtmlScreenRect) => {
      const anchor = htmlAnchorById.get(id);
      if (!anchor) return;
      openInspectSpot(anchor, screenRect, id);
    },
    [htmlAnchorById, openInspectSpot],
  );

  const handleHtmlAnnotationTracked = useCallback(
    (payload: HtmlPreviewTrackedPayload, screenRect: HtmlScreenRect | null) => {
      if (payload.id === "__focus_miss__" && payload.state === "orphaned") {
        showTemporaryJumpNotice(
          zh
            ? "未在当前视图中找到该批注的原文或元素（可能位于其他标签页）"
            : "Could not locate this annotation in the current view (it may be in another tab).",
        );
        return;
      }
      htmlTrackedRef.current = {
        id: payload.id,
        state: payload.state,
        rect: screenRect,
        inView: payload.inView,
      };
      setTrackingRevision(n => n + 1);
    },
    [showTemporaryJumpNotice, zh],
  );

  const htmlAnnotateMode = useMemo(
    () =>
      annotationTarget
        ? {
            elements: htmlSelectingElement,
            text: Boolean(canWrite && !isMobile),
          }
        : { elements: false, text: false },
    [annotationTarget, htmlSelectingElement, canWrite, isMobile],
  );

  const resolveLiveAnchorPosition = useCallback(
    (anchor: AttachmentAnnotationAnchor, mode: "draft" | "inspect"): LiveAnchorPosition | null => {
      const body = bodyRef.current;
      const bodyRect = body?.getBoundingClientRect();
      const checkRectVisibility = (r: DOMRect | AnchorScreenRect): LiveAnchorPosition => {
        const rect: AnchorScreenRect = {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        };
        if (!bodyRect || bodyRect.width <= 0 || bodyRect.height <= 0) {
          return { rect, inView: true };
        }
        const inView =
          rect.bottom > bodyRect.top + 4 &&
          rect.top < bodyRect.bottom - 4 &&
          rect.right > bodyRect.left + 4 &&
          rect.left < bodyRect.right - 4;
        const edge: "top" | "bottom" = rect.bottom <= bodyRect.top + 4 ? "top" : "bottom";
        return { rect, inView, edge };
      };

      if (anchor.kind === "html-dom") {
        const expectedId = mode === "draft" ? "__active-draft__" : activeInspectHtmlMarkId;
        const tracked = htmlTrackedRef.current;
        if (!tracked || (expectedId && tracked.id && tracked.id !== expectedId)) {
          return null;
        }
        if (tracked.state === "orphaned" || !tracked.inView) {
          const edge: "top" | "bottom" =
            tracked.rect && bodyRect && tracked.rect.top + tracked.rect.height / 2 < bodyRect.top + bodyRect.height / 2
              ? "top"
              : "bottom";
          return { rect: tracked.rect, inView: false, edge };
        }
        return tracked.rect ? { rect: tracked.rect, inView: true } : null;
      }

      if (!body) return null;

      if (mode === "draft") {
        const activeDraftEl = body.querySelector<HTMLElement>('[data-artifact-highlight-id="__active-draft__"]');
        if (activeDraftEl) {
          const r = activeDraftEl.getBoundingClientRect();
          if (r.width > 0 || r.height > 0) return checkRectVisibility(r);
        }
      }

      if (anchor.kind === "lines") {
        const row = body.querySelector<HTMLElement>(`tr[data-anchor-line="${anchor.start}"]`);
        if (row) return checkRectVisibility(row.getBoundingClientRect());
      } else if (anchor.kind === "csv-rows") {
        const row = body.querySelector<HTMLElement>(`tr[data-anchor-row="${anchor.start}"]`);
        if (row) return checkRectVisibility(row.getBoundingClientRect());
      } else if (anchor.kind === "md-section") {
        if (anchor.quote?.trim()) {
          const matchedTarget = markdownQuoteTargets.find(t => anchorsOverlapSpot(t.anchor, anchor));
          if (matchedTarget) {
            const exactMark = Array.from(body.querySelectorAll<HTMLElement>("[data-artifact-highlight-id]")).find(
              m => m.dataset.artifactHighlightId === matchedTarget.id,
            );
            if (exactMark) return checkRectVisibility(exactMark.getBoundingClientRect());
          }
        }
        const headings = Array.from(body.querySelectorAll<HTMLElement>("[data-anchor-heading-id]"));
        const heading = headings.find(h => h.dataset.anchorHeadingId === anchor.heading_id);
        if (heading) return checkRectVisibility(heading.getBoundingClientRect());
      } else if (anchor.kind === "pdf-page") {
        const pageEl = body.querySelector<HTMLElement>(`[data-pdf-page="${anchor.page}"]`);
        if (pageEl) {
          if (anchor.quote?.trim()) {
            const pageTargets = pdfQuoteTargetsByPage.get(anchor.page) ?? [];
            const matchedTarget = pageTargets.find(t => anchorsOverlapSpot(t.anchor, anchor));
            if (matchedTarget) {
              const exactMark = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-artifact-highlight-id]")).find(
                m => m.dataset.artifactHighlightId === matchedTarget.id,
              );
              if (exactMark) return checkRectVisibility(exactMark.getBoundingClientRect());
            }
          }
          return checkRectVisibility(pageEl.getBoundingClientRect());
        }
      } else if (anchor.kind === "image-region") {
        const overlay = body.querySelector<HTMLElement>('[data-testid="artifact-image-region-overlay"]');
        if (overlay) {
          const or = overlay.getBoundingClientRect();
          if (or.width > 0 && or.height > 0) {
            const left = or.left + anchor.x * or.width;
            const top = or.top + anchor.y * or.height;
            const width = Math.max(12, anchor.w * or.width);
            const height = Math.max(12, anchor.h * or.height);
            return checkRectVisibility({
              left,
              top,
              right: left + width,
              bottom: top + height,
              width,
              height,
            });
          }
        }
      }
      return null;
    },
    [activeInspectHtmlMarkId, markdownQuoteTargets, pdfQuoteTargetsByPage],
  );

  const rectFromSelection = useCallback((sel: Selection | null): AnchorScreenRect | null => {
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    if (typeof range.getBoundingClientRect !== "function") return null;
    const r = range.getBoundingClientRect();
    if (!r || (r.width === 0 && r.height === 0)) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, []);

  const captureCurrentSelectionAnchor = useCallback((): {
    anchor: AttachmentAnnotationAnchor;
    rect: AnchorScreenRect | null;
  } | null => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return null;
    let captured: AttachmentAnnotationAnchor | null = null;
    if (effectiveKind === "pdf") {
      captured = capturePdfPageAnchor(bodyRef.current, sel);
    } else if (effectiveKind === "csv" && viewMode === "rich") {
      captured = captureCsvRowAnchor(bodyRef.current, sel);
    } else if (effectiveKind === "markdown" && viewMode === "rich") {
      captured = captureMarkdownSectionAnchor(bodyRef.current, sel, effectiveFileName);
    } else {
      captured = captureCodeLineAnchor(bodyRef.current, sel);
    }
    if (!captured) return null;
    return { anchor: captured, rect: rectFromSelection(sel) };
  }, [effectiveKind, viewMode, effectiveFileName, rectFromSelection]);

  // Floating inline "Annotate" pill beside selected Markdown / Code / CSV / PDF text (Raft-style).
  useEffect(() => {
    if (
      !canWrite ||
      !annotationTarget ||
      isMobile ||
      effectiveKind === "html" ||
      effectiveKind === "image" ||
      (effectiveKind === "svg" && viewMode === "rich") ||
      effectiveKind === "audio" ||
      effectiveKind === "video"
    ) {
      setSelectionPill(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const evaluate = () => {
      const res = captureCurrentSelectionAnchor();
      if (res && res.rect) {
        setSelectionPill({ anchor: res.anchor, rect: res.rect });
      } else {
        setSelectionPill(null);
      }
    };
    const isInsideSelectionPill = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('[data-testid="artifact-selection-annotate-pill"]'));
    const onMouseUp = (event: MouseEvent) => {
      if (isInsideSelectionPill(event.target)) return;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      evaluate();
    };
    const onSelectionChange = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        evaluate();
      }, 80);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (isInsideSelectionPill(event.target)) return;
      setSelectionPill(null);
    };
    const onScroll = () => setSelectionPill(null);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [canWrite, annotationTarget, isMobile, effectiveKind, captureCurrentSelectionAnchor]);

  const handleAnnotateMediaTimestamp = useCallback(
    (event?: React.MouseEvent<HTMLButtonElement>) => {
      if (!canWrite || !annotationTarget) return;
      const mediaEl = state.status === "video" ? videoRef.current : audioRef.current;
      mediaEl?.pause();
      const sec = Math.max(0, Math.round((mediaEl?.currentTime ?? mediaCurrentSec) * 10) / 10);
      setMediaCurrentSec(sec);
      const r = event?.currentTarget.getBoundingClientRect();
      const rect: AnchorScreenRect | null = r
        ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        : null;
      openDraftAnchor({ kind: "media-timestamp", time_sec: sec }, rect);
    },
    [canWrite, annotationTarget, state.status, mediaCurrentSec, openDraftAnchor],
  );

  const executeAnchorJump = useCallback(
    (anchor: AttachmentAnnotationAnchor) => {
      if (anchor.kind === "lines") {
        if ((effectiveKind === "html" || effectiveKind === "svg" || effectiveKind === "markdown" || effectiveKind === "csv" || effectiveKind === "json") && viewMode !== "raw") {
          setViewMode("raw");
          localJumpNonceRef.current += 1;
          setPendingLocalJump({ anchor, nonce: localJumpNonceRef.current });
          return;
        }
        const root = bodyRef.current;
        if (!root) return;
        const rows = Array.from(root.querySelectorAll<HTMLElement>("tr[data-anchor-line]")).filter(row => {
          const n = Number.parseInt(row.dataset.anchorLine ?? "", 10);
          return Number.isFinite(n) && n >= anchor.start && n <= anchor.end;
        });
        flashAnchorElements(rows);
        return;
      }
      if (anchor.kind === "csv-rows") {
        if (viewMode !== "rich" || csvFilter.trim()) {
          if (viewMode !== "rich") setViewMode("rich");
          if (csvFilter.trim()) setCsvFilter("");
          localJumpNonceRef.current += 1;
          setPendingLocalJump({ anchor, nonce: localJumpNonceRef.current });
          return;
        }
        const root = bodyRef.current;
        if (!root) return;
        const rows = Array.from(root.querySelectorAll<HTMLElement>("tr[data-anchor-row]")).filter(row => {
          const n = Number.parseInt(row.dataset.anchorRow ?? "", 10);
          return Number.isFinite(n) && n >= anchor.start && n <= anchor.end;
        });
        flashAnchorElements(rows);
        return;
      }
      if (anchor.kind === "md-section") {
        if (viewMode !== "rich") {
          setViewMode("rich");
          localJumpNonceRef.current += 1;
          setPendingLocalJump({ anchor, nonce: localJumpNonceRef.current });
          return;
        }
        const root = bodyRef.current;
        if (!root) return;
        // Prefer scrolling directly to the exact highlighted `<mark>` before falling back to the section heading.
        if (anchor.quote?.trim()) {
          const matchingTarget = markdownQuoteTargets.find(
            t =>
              t.anchor.kind === "md-section" &&
              t.anchor.heading_id === anchor.heading_id &&
              t.anchor.quote?.trim() === anchor.quote?.trim() &&
              (anchor.text_start === undefined || t.anchor.text_start === anchor.text_start),
          );
          if (matchingTarget) {
            const exactMarks = Array.from(
              root.querySelectorAll<HTMLElement>(`[data-artifact-highlight-id="${matchingTarget.id}"]`),
            );
            if (exactMarks.length > 0) {
              flashAnchorElements(exactMarks);
              return;
            }
          }
          const allMarks = Array.from(root.querySelectorAll<HTMLElement>("[data-artifact-doc-highlight]"));
          const needle = anchor.quote.trim().toLowerCase().slice(0, 24);
          const fallbackMark = allMarks.find(m => (m.textContent ?? "").toLowerCase().includes(needle));
          if (fallbackMark) {
            flashAnchorElements([fallbackMark]);
            return;
          }
        }
        const headings = Array.from(root.querySelectorAll<HTMLElement>("[data-anchor-heading-id]"));
        const target =
          headings.find(h => h.dataset.anchorHeadingId === anchor.heading_id) ??
          headings.find(h => h.dataset.anchorHeadingTitle === anchor.heading_title) ??
          root.querySelector<HTMLElement>('[data-anchor-md-root="true"]');
        if (target) flashAnchorElements([target]);
        return;
      }
      if (anchor.kind === "html-dom") {
        if (viewMode !== "rich") {
          setViewMode("rich");
          localJumpNonceRef.current += 1;
          setPendingLocalJump({ anchor, nonce: localJumpNonceRef.current });
          return;
        }
        setHtmlSelectingElement(false);
        const matchingMark = htmlMarks.find(
          m =>
            m.target_kind === anchor.target_kind &&
            (m.css_selector ?? "") === (anchor.css_selector ?? "") &&
            (m.quote ?? "") === (anchor.quote ?? "") &&
            m.text_start === anchor.text_start,
        );
        if (matchingMark && orphanedHtmlIds.has(matchingMark.id)) {
          showTemporaryJumpNotice(
            zh
              ? "该批注所在元素或文字当前未显示（可能位于其他标签页或已折叠）"
              : "This annotation's target is not visible in the current view (it may be in another tab).",
          );
        }
        htmlControllerRef.current?.focus({
          ...(matchingMark ? { id: matchingMark.id } : {}),
          target_kind: anchor.target_kind,
          ...(anchor.css_selector ? { css_selector: anchor.css_selector } : {}),
          ...(anchor.quote ? { quote: anchor.quote } : {}),
          ...(anchor.prefix ? { prefix: anchor.prefix } : {}),
          ...(anchor.suffix ? { suffix: anchor.suffix } : {}),
          ...(anchor.text_start !== undefined ? { text_start: anchor.text_start } : {}),
          ...(anchor.text_end !== undefined ? { text_end: anchor.text_end } : {}),
        });
        return;
      }
      if (anchor.kind === "html-region") {
        if (viewMode !== "rich") {
          setViewMode("rich");
          localJumpNonceRef.current += 1;
          setPendingLocalJump({ anchor, nonce: localJumpNonceRef.current });
          return;
        }
        setHtmlSelectingElement(false);
        if (anchor.quote?.trim()) {
          htmlControllerRef.current?.focus({
            target_kind: "text",
            quote: anchor.quote.trim(),
          });
        } else {
          showTemporaryJumpNotice(
            zh
              ? "这是一条历史坐标框选批注，原位置已不再常驻叠加显示"
              : "Legacy coordinate-box annotation — fixed viewport overlays are no longer shown.",
          );
        }
        return;
      }
      if (anchor.kind === "image-region") {
        if (effectiveKind === "svg" && viewMode !== "rich") {
          setViewMode("rich");
          localJumpNonceRef.current += 1;
          setPendingLocalJump({ anchor, nonce: localJumpNonceRef.current });
          return;
        }
        setImageSelectingRegion(false);
        setHighlightedImageRegion(anchor);
        localJumpNonceRef.current += 1;
        setImageScrollTarget({ anchor, nonce: localJumpNonceRef.current });
        if (imageHighlightTimerRef.current) clearTimeout(imageHighlightTimerRef.current);
        imageHighlightTimerRef.current = setTimeout(() => {
          setHighlightedImageRegion(null);
          imageHighlightTimerRef.current = null;
        }, 3500);
        return;
      }
      if (anchor.kind === "pdf-page") {
        localJumpNonceRef.current += 1;
        setPdfJumpTarget({ anchor, nonce: localJumpNonceRef.current });
        const root = bodyRef.current;
        if (!root) return;
        const pageEl = root.querySelector<HTMLElement>(`[data-pdf-page="${anchor.page}"]`);
        if (pageEl && !anchor.quote?.trim()) flashAnchorElements([pageEl]);
        return;
      }
      if (anchor.kind === "media-timestamp") {
        const mediaEl = state.status === "video" ? videoRef.current : audioRef.current;
        pendingMediaSeekRef.current = anchor.time_sec;
        if (mediaEl) {
          try {
            if (mediaEl.readyState >= 1) {
              mediaEl.currentTime = anchor.time_sec;
              pendingMediaSeekRef.current = null;
            }
          } catch {
            // Will apply on loadedmetadata.
          }
          flashAnchorElements([mediaEl]);
        }
        setMediaCurrentSec(anchor.time_sec);
      }
    },
    [effectiveKind, viewMode, csvFilter, state.status, markdownQuoteTargets, htmlMarks, orphanedHtmlIds, showTemporaryJumpNotice, zh],
  );

  // Execute deferred local jump after viewMode/filter switch settles.
  useEffect(() => {
    if (!pendingLocalJump || state.status === "loading") return;
    const { anchor } = pendingLocalJump;
    if (anchor.kind === "lines" && state.status === "html_url" && (htmlSourceState.status === "idle" || htmlSourceState.status === "loading")) {
      return;
    }
    setPendingLocalJump(null);
    requestAnimationFrame(() => executeAnchorJump(anchor));
  }, [pendingLocalJump, state.status, htmlSourceState.status, executeAnchorJump]);

  // Execute cross-pane jump triggered from Thread `re:` annotation badge.
  useEffect(() => {
    const jump = artifactWorkspace?.pendingJump;
    if (!jump || jump.tabKey !== tab.key || state.status === "loading") return;
    setAnnotationsOpen(true);

    if (jump.anchor.kind === "pdf-page") {
      if (
        state.status === "error" ||
        state.status === "too_large" ||
        state.status === "unsupported" ||
        state.status === "binary"
      ) {
        artifactWorkspace.clearPendingJump();
        return;
      }
      const root = bodyRef.current;
      if (!root) return;
      const targetPage = jump.anchor.page;
      const pdfAnchor = jump.anchor;
      const tryCompletePdfJump = (): boolean => {
        const pageEl = root.querySelector<HTMLElement>(`[data-pdf-page="${targetPage}"]`);
        if (!pageEl) return false;
        localJumpNonceRef.current += 1;
        setPdfJumpTarget({ anchor: pdfAnchor, nonce: localJumpNonceRef.current });
        if (!pdfAnchor.quote?.trim()) {
          flashAnchorElements([pageEl]);
        }
        artifactWorkspace.clearPendingJump();
        return true;
      };
      if (tryCompletePdfJump()) return;
      if (typeof MutationObserver === "undefined") return;
      const observer = new MutationObserver(() => {
        if (tryCompletePdfJump()) {
          observer.disconnect();
        }
      });
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-pdf-page"],
      });
      return () => observer.disconnect();
    }

    artifactWorkspace.clearPendingJump();
    requestAnimationFrame(() => executeAnchorJump(jump.anchor));
  }, [artifactWorkspace, tab.key, state.status, executeAnchorJump]);

  const markdownHeadingOrder = useMemo(() => {
    if (effectiveKind !== "markdown" || state.status !== "text") return undefined;
    const map = new Map<string, number>();
    const counts = new Map<string, number>();
    let idx = 0;
    for (const line of state.text.split(/\r?\n/)) {
      const m = /^#{1,4}\s+(.+?)\s*#*$/.exec(line.trim());
      if (!m) continue;
      const base = m[1]!
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]+/gu, "")
        .replace(/\s+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "") || "section";
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      map.set(seen === 0 ? base : `${base}-${seen + 1}`, idx++);
    }
    return map;
  }, [effectiveKind, state]);

  const showHtmlRegionAnnotateBtn = Boolean(
    canWrite &&
      annotationTarget &&
      effectiveKind === "html" &&
      viewMode === "rich" &&
      (state.status === "html_url" || state.status === "html_srcdoc" || state.status === "html_local"),
  );
  const showImageRegionAnnotateBtn = Boolean(
    canWrite &&
      annotationTarget &&
      (state.status === "image" || (state.status === "svg" && viewMode === "rich")),
  );
  const showMediaAnnotateBtn = Boolean(
    canWrite && annotationTarget && (state.status === "audio" || state.status === "video"),
  );

  const richModeLabel =
    effectiveKind === "csv"
      ? zh
        ? "表格"
        : "Table"
      : effectiveKind === "json"
        ? zh
          ? "结构"
          : "Tree"
        : effectiveKind === "diff"
          ? "Diff"
          : zh
            ? "预览"
            : "Preview";
  const rawModeLabel =
    effectiveKind === "csv" || effectiveKind === "json" || effectiveKind === "diff"
      ? zh
        ? "原文"
        : "Raw"
      : zh
        ? "源码"
        : "Source";

  return (
    <div ref={shellRef} className="artifact-content-shell" data-testid="artifact-content-view" data-artifact-kind={effectiveKind}>
      <div className={`artifact-toolbar${isMobile ? " artifact-toolbar--mobile" : ""}`}>
        {!isMobile && (
          <div className="artifact-toolbar-heading">
            <FileTypeBadge fileName={effectiveFileName} contentType={effectiveContentType} />
            <div className="artifact-toolbar-title-block">
              <div className="artifact-toolbar-title-row">
                <span className="artifact-toolbar-title" title={effectiveFileName}>
                  {effectiveFileName}
                </span>
                {tab.source.kind === "desktop_workspace" && (
                  <span className="artifact-source-pill artifact-source-pill--local">
                    {zh ? "本机" : "Local"}
                  </span>
                )}
                {tab.source.kind === "local_file" && (
                  <span className="artifact-source-pill artifact-source-pill--picked">
                    {zh ? "本地" : "Picked"}
                  </span>
                )}
              </div>
              <span className="artifact-toolbar-subtitle" title={subtitle}>
                {subtitle}
              </span>
            </div>
          </div>
        )}

        <div className="artifact-toolbar-actions">
          {showModeToggle && (
            <div className="chat-file-preview-tabs" role="tablist" aria-label={zh ? "预览模式" : "Preview mode"}>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "rich"}
                className={`chat-file-preview-tab${viewMode === "rich" ? " is-active" : ""}`}
                onClick={() => setViewMode("rich")}
              >
                {richModeLabel}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "raw"}
                className={`chat-file-preview-tab${viewMode === "raw" ? " is-active" : ""}`}
                onClick={() => setViewMode("raw")}
              >
                {rawModeLabel}
              </button>
            </div>
          )}

          {isCodeViewActive && activeText && (
            <>
              <button
                type="button"
                className={`artifact-icon-btn${showFind ? " is-active" : ""}`}
                onClick={() => {
                  setShowFind(prev => !prev);
                  if (showFind) setFindQuery("");
                }}
                data-tooltip={zh ? "页内查找" : "Find in file"}
                aria-label={zh ? "页内查找" : "Find in file"}
              >
                <Search size={14} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className={`artifact-icon-btn${wordWrap ? " is-active" : ""}`}
                onClick={() => setWordWrap(prev => !prev)}
                data-tooltip={zh ? "自动换行" : "Toggle word wrap"}
                aria-label={zh ? "自动换行" : "Toggle word wrap"}
                aria-pressed={wordWrap}
              >
                <WrapText size={14} strokeWidth={1.9} />
              </button>
            </>
          )}

          {(state.status === "image" || (state.status === "svg" && viewMode === "rich")) && (
            <div className="artifact-zoom-group" role="group" aria-label={zh ? "缩放控制" : "Zoom controls"}>
              <button
                type="button"
                className="artifact-icon-btn"
                onClick={() => setImageZoom(z => Math.max(25, (z === "fit" ? 100 : z) - 25))}
                data-tooltip={zh ? "缩小" : "Zoom out"}
                aria-label={zh ? "缩小" : "Zoom out"}
              >
                <ZoomOut size={14} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className="artifact-zoom-readout"
                onClick={() => setImageZoom(z => (z === "fit" ? 100 : "fit"))}
                data-tooltip={zh ? "切换适应窗口 / 100%" : "Toggle fit / 100%"}
              >
                {imageZoom === "fit" ? (zh ? "适应" : "Fit") : `${Math.round(imageZoom)}%`}
              </button>
              <button
                type="button"
                className="artifact-icon-btn"
                onClick={() => setImageZoom(z => Math.min(400, (z === "fit" ? 100 : z) + 25))}
                data-tooltip={zh ? "放大" : "Zoom in"}
                aria-label={zh ? "放大" : "Zoom in"}
              >
                <ZoomIn size={14} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className={`artifact-icon-btn${checkerboard ? " is-active" : ""}`}
                onClick={() => setCheckerboard(prev => !prev)}
                data-tooltip={zh ? "透明网格背景" : "Checkerboard background"}
                data-tooltip-hint={zh ? "切换透明 PNG / SVG 的背景网格" : "Toggle transparency grid behind image"}
                aria-label={zh ? "透明网格背景" : "Toggle checkerboard background"}
                aria-pressed={checkerboard}
              >
                <Grid size={14} strokeWidth={1.85} />
              </button>
            </div>
          )}

          {showHtmlRegionAnnotateBtn && (
            <button
              type="button"
              className={`artifact-icon-btn${htmlSelectingElement ? " is-active" : ""}`}
              data-testid="artifact-html-annotate-btn"
              onClick={() => setHtmlSelectingElement(prev => !prev)}
              aria-pressed={htmlSelectingElement}
              aria-label={htmlSelectingElement ? (zh ? "取消点选元素" : "Cancel element pick") : (zh ? "点选元素批注" : "Annotate HTML element")}
              data-tooltip={htmlSelectingElement ? (zh ? "退出元素点选 (Esc)" : "Exit element pick (Esc)") : (zh ? "点选页面元素批注" : "Annotate HTML element")}
              data-tooltip-hint={htmlSelectingElement ? undefined : (zh ? "悬停并点击卡片、图表等页面元素；浏览时也可直接划选文字批注" : "Click a card, chart, or block element; or select text directly while browsing")}
            >
              <Crosshair size={14} strokeWidth={1.9} />
            </button>
          )}

          {showImageRegionAnnotateBtn && (
            <button
              type="button"
              className={`artifact-icon-btn${imageSelectingRegion ? " is-active" : ""}`}
              data-testid="artifact-image-annotate-btn"
              onClick={() => setImageSelectingRegion(prev => !prev)}
              aria-pressed={imageSelectingRegion}
              aria-label={imageSelectingRegion ? (zh ? "取消图片标注" : "Cancel image annotate") : (zh ? "图片打点或框选批注" : "Pin or box image region")}
              data-tooltip={imageSelectingRegion ? (zh ? "退出图片标注 (Esc)" : "Exit image annotate (Esc)") : (zh ? "图片标点 / 框选批注" : "Pin or box image region")}
              data-tooltip-hint={imageSelectingRegion ? undefined : (zh ? "点击打点或拖拽框选图片区域写评论" : "Click to pin or drag a region to comment")}
            >
              <Crosshair size={14} strokeWidth={1.9} />
            </button>
          )}

          {annotationTarget && (
            <button
              type="button"
              className={`artifact-icon-btn artifact-toolbar-icon-badge-btn${annotationsOpen ? " is-active" : ""}`}
              data-testid="artifact-annotations-toggle"
              aria-expanded={annotationsOpen}
              aria-label={
                annotationCount > 0
                  ? zh
                    ? `批注 (${annotationCount})`
                    : `Annotations (${annotationCount})`
                  : zh
                    ? "批注"
                    : "Annotations"
              }
              onClick={() => setAnnotationsOpen(prev => !prev)}
              data-tooltip={
                annotationCount > 0
                  ? zh
                    ? `批注列表（${annotationCount} 条）`
                    : `Annotations (${annotationCount})`
                  : zh
                    ? "批注列表"
                    : "Annotations list"
              }
              data-tooltip-hint={
                annotationsOpen
                  ? zh
                    ? "点击收起底部批注抽屉"
                    : "Hide annotations drawer"
                  : zh
                    ? "查看当前文件的已发批注与待发草稿"
                    : "View posted annotations and drafts"
              }
            >
              <MessageSquare size={14} strokeWidth={1.9} aria-hidden="true" />
              {annotationCount > 0 && (
                <span className="artifact-toolbar-count-badge" data-testid="artifact-annotations-count">
                  {annotationCount}
                </span>
              )}
            </button>
          )}

          {canWrite && annotationTarget && queuedDrafts.length > 0 && (
            <button
              type="button"
              className="artifact-toolbar-batch-btn"
              data-testid="artifact-batch-review-btn"
              onClick={() => setAnnotationsOpen(true)}
              data-tooltip={zh ? `待发批注（${queuedDrafts.length} 条）` : `Pending review (${queuedDrafts.length})`}
              data-tooltip-hint={zh ? "查看待发草稿并合并为一条消息发送" : "Review drafts and submit together in one message"}
            >
              <span>{zh ? `待发 (${queuedDrafts.length})` : `Review (${queuedDrafts.length})`}</span>
            </button>
          )}

          {canWrite && (
            <button
              type="button"
              className={`artifact-icon-btn${quoted ? " is-active" : ""}`}
              data-testid="artifact-quote-btn"
              onClick={handleQuote}
              data-tooltip={
                composerTarget === "thread"
                  ? zh
                    ? "引用到话题输入框"
                    : "Quote into thread"
                  : zh
                    ? "引用到聊天输入框"
                    : "Quote into chat"
              }
              data-tooltip-hint={
                zh
                  ? "把当前文件名或选中片段带入输入框"
                  : "Insert file reference or selected text into composer"
              }
              aria-label={
                composerTarget === "thread"
                  ? zh
                    ? "引用到话题"
                    : "Quote to thread"
                  : zh
                    ? "引用到对话"
                    : "Quote to chat"
              }
            >
              {quoted ? <Check size={14} strokeWidth={2} aria-hidden="true" /> : <MessageSquareQuote size={14} strokeWidth={1.9} aria-hidden="true" />}
              <span className="sr-only">
                {quoted
                  ? zh
                    ? "已带入"
                    : "Quoted"
                  : composerTarget === "thread"
                    ? zh
                      ? "引用到话题"
                      : "Quote to thread"
                    : zh
                      ? "引用"
                      : "Quote"}
              </span>
            </button>
          )}

          {canWrite && tab.source.kind === "local_file" && (
            <button
              type="button"
              className="artifact-action-btn artifact-action-btn--accent"
              data-testid="artifact-attach-chat-btn"
              onClick={handleAttachToChat}
              title={
                composerTarget === "thread"
                  ? zh
                    ? "作为附件添加到当前话题输入框"
                    : "Attach this local file to active thread"
                  : zh
                    ? "作为附件添加到当前聊天输入框"
                    : "Attach this local file to chat"
              }
            >
              {attachedNotice ? <Check size={14} strokeWidth={2} /> : <Paperclip size={14} strokeWidth={1.85} />}
              <span>
                {attachedNotice
                  ? zh
                    ? "已添加"
                    : "Added"
                  : composerTarget === "thread"
                    ? zh
                      ? "发到话题"
                      : "Attach to thread"
                    : zh
                      ? "发送到聊天"
                      : "Attach"}
              </span>
            </button>
          )}

          {tab.source.kind === "desktop_workspace" && (
            <>
              <button
                type="button"
                className="artifact-icon-btn"
                data-testid="artifact-local-refresh"
                onClick={() => setReloadSeq(n => n + 1)}
                data-tooltip={zh ? "重新读取本机文件" : "Reload local file"}
                aria-label={zh ? "刷新" : "Reload"}
              >
                <RefreshCw size={14} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className="artifact-icon-btn"
                data-testid="artifact-local-reveal"
                onClick={() => void handleDesktopAction("reveal")}
                data-tooltip={revealLabel}
                aria-label={revealLabel}
              >
                <FolderOpen size={14} strokeWidth={1.85} />
              </button>
              {desktopMeta && !desktopMeta.is_directory && !desktopMeta.blocked_external_open && (
                <button
                  type="button"
                  className="artifact-icon-btn"
                  data-testid="artifact-local-open-external"
                  onClick={() => void handleDesktopAction("open")}
                  data-tooltip={zh ? "用系统默认应用打开" : "Open with default app"}
                  aria-label={zh ? "用默认应用打开" : "Open with default app"}
                >
                  <ExternalLink size={14} strokeWidth={1.85} />
                </button>
              )}
            </>
          )}

          {tab.source.kind === "im_attachment" && (
            desktopDownload.file ? (
              <>
                <span
                  className="desktop-download-done"
                  role="status"
                  title={desktopDownload.file.path}
                >
                  <Check size={12} strokeWidth={2.1} />
                  {zh ? "已下载" : "Downloaded"}
                </span>
                <button
                  type="button"
                  className="artifact-icon-btn"
                  data-testid="artifact-downloaded-reveal"
                  onClick={() => void desktopDownload.act("reveal")}
                  disabled={desktopDownload.opening}
                  data-tooltip={desktopDownload.reveal}
                  data-tooltip-hint={desktopDownload.file.path}
                  aria-label={desktopDownload.reveal}
                >
                  <FolderOpen size={14} strokeWidth={1.85} />
                </button>
                {desktopDownload.file.can_open && (
                  <button
                    type="button"
                    className="artifact-icon-btn"
                    data-testid="artifact-downloaded-open"
                    onClick={() => void desktopDownload.act("open")}
                    disabled={desktopDownload.opening}
                    data-tooltip={zh ? "用默认应用打开" : "Open with default app"}
                    aria-label={zh ? "用默认应用打开" : "Open with default app"}
                  >
                    <ExternalLink size={14} strokeWidth={1.85} />
                  </button>
                )}
              </>
            ) : desktopDownload.busy && desktopDownload.cancel ? (
              <button
                type="button"
                className="artifact-action-btn"
                data-testid="artifact-download-cancel"
                onClick={() => void desktopDownload.cancel?.()}
                disabled={desktopDownload.cancelling}
                data-tooltip={desktopDownload.label}
                aria-label={desktopDownload.label}
              >
                <CancelIcon />
                <span>
                  {desktopDownload.cancelling
                    ? desktopDownload.label
                    : desktopDownload.progressText || (zh ? "取消下载" : "Cancel download")}
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="artifact-icon-btn"
                onClick={() => void handleDownload()}
                disabled={effectiveDownloading}
                data-tooltip={zh ? "下载文件" : "Download file"}
                data-tooltip-hint={effectiveFileName}
                aria-label={zh ? `下载 ${effectiveFileName}` : `Download ${effectiveFileName}`}
              >
                <Download size={14} strokeWidth={1.9} />
              </button>
            )
          )}
        </div>
      </div>

      {staleOnDisk && tab.source.kind === "desktop_workspace" && (
        <div className="artifact-banner artifact-banner--info" role="status" data-testid="artifact-stale-banner">
          <RefreshCw size={14} strokeWidth={1.9} />
          <span>{zh ? "磁盘上的文件已更新。" : "This file has changed on disk."}</span>
          <button
            type="button"
            className="artifact-banner-btn"
            onClick={() => setReloadSeq(n => n + 1)}
          >
            {zh ? "刷新内容" : "Reload"}
          </button>
        </div>
      )}

      {activeText?.truncated && (
        <div className="chat-file-preview-banner" role="status">
          <AlertCircle size={15} strokeWidth={1.9} />
          <span>
            {zh
              ? `文件较大，当前仅预览前 ${formatByteSize(TEXT_PREVIEW_MAX_BYTES)}。`
              : `Showing first ${formatByteSize(TEXT_PREVIEW_MAX_BYTES)} of this file.`}
          </span>
        </div>
      )}

      {(actionError ||
        (desktopDownload.problem &&
          state.status !== "error" &&
          state.status !== "binary" &&
          state.status !== "unsupported" &&
          state.status !== "too_large")) && (
        <div className="chat-file-preview-banner chat-file-preview-banner--error" role="alert">
          <AlertCircle size={15} strokeWidth={1.9} />
          <span>{actionError ?? desktopDownload.problem}</span>
        </div>
      )}

      {jumpNotice && (
        <div className="chat-file-preview-banner" role="status" data-testid="artifact-jump-notice">
          <AlertCircle size={15} strokeWidth={1.9} />
          <span>{jumpNotice}</span>
        </div>
      )}

      {showFind && isCodeViewActive && activeText && (
        <div className="artifact-subbar" data-testid="artifact-find-bar">
          <Search size={13} className="artifact-subbar-icon" aria-hidden="true" />
          <input
            type="search"
            className="artifact-subbar-input"
            value={findQuery}
            onChange={e => setFindQuery(e.target.value)}
            placeholder={zh ? "在文件中查找…" : "Find in file…"}
            aria-label={zh ? "在文件中查找" : "Find in file"}
            autoFocus
          />
          {findQuery.trim() && (
            <span className="artifact-subbar-count">
              {zh ? `${findMatches.size} 行命中` : `${findMatches.size} lines`}
            </span>
          )}
        </div>
      )}

      {effectiveKind === "csv" && viewMode === "rich" && state.status === "text" && parsedCsv && parsedCsv.headers.length > 0 && (
        <div className="artifact-subbar">
          <Search size={13} className="artifact-subbar-icon" aria-hidden="true" />
          <input
            type="search"
            className="artifact-subbar-input"
            value={csvFilter}
            onChange={e => setCsvFilter(e.target.value)}
            placeholder={zh ? "筛选表格行…" : "Filter rows…"}
            aria-label={zh ? "筛选表格行" : "Filter rows"}
          />
          {csvFilter.trim() && (
            <span className="artifact-subbar-count">
              {filteredCsvRows.length} / {parsedCsv.rows.length}
            </span>
          )}
        </div>
      )}

      <div
        ref={bodyRef}
        className={`artifact-body artifact-body--${effectiveKind}${state.status === "pdf" ? " chat-file-preview-body--pdf" : ""}`}
      >
        {state.status === "loading" ? (
          <div className="chat-file-preview-state" role="status">
            <span className="chat-composer-attachment-spinner" aria-hidden="true" />
            <span>{zh ? "正在加载预览…" : "Loading preview…"}</span>
          </div>
        ) : state.status === "directory" ? (
          <div className="chat-file-preview-state">
            <FolderOpen size={28} strokeWidth={1.6} className="chat-file-preview-state-icon" />
            <p className="chat-file-preview-state-title">
              {zh ? `这是一个文件夹（${state.relativePath}）` : `This path is a folder (${state.relativePath}).`}
            </p>
            <button
              type="button"
              className="chat-file-preview-btn chat-file-preview-btn--primary"
              onClick={() => void handleDesktopAction("reveal")}
            >
              <FolderOpen size={15} strokeWidth={1.85} />
              <span>{revealLabel}</span>
            </button>
          </div>
        ) : state.status === "error" || state.status === "binary" || state.status === "unsupported" || state.status === "too_large" ? (
          <div className="chat-file-preview-state">
            <AlertCircle size={26} strokeWidth={1.7} className="chat-file-preview-state-icon" />
            <p className="chat-file-preview-state-title">
              {state.status === "binary"
                ? zh
                  ? "该文件为二进制或非 UTF-8 编码，暂不支持在线预览"
                  : "This file is binary or not UTF-8 encoded and cannot be previewed inline."
                : state.status === "unsupported"
                  ? zh
                    ? "该文件格式暂不支持端内预览"
                    : "Inline preview is not available for this file format."
                  : state.status === "too_large"
                    ? zh
                      ? `文件超过端内预览上限（${formatByteSize(state.limitBytes)}）`
                      : `This file exceeds the ${formatByteSize(state.limitBytes)} inline preview limit.`
                    : state.message || (zh ? "暂时无法加载文件预览" : "Unable to load file preview.")}
            </p>
            <div className="artifact-state-actions">
              {state.status === "error" && (
                <button
                  type="button"
                  className="chat-file-preview-btn"
                  onClick={() => setReloadSeq(n => n + 1)}
                >
                  <RotateCcw size={14} strokeWidth={1.9} />
                  <span>{zh ? "重试" : "Retry"}</span>
                </button>
              )}
              {tab.source.kind === "im_attachment" && (
                isDesktopClient() && imAttachmentUrl && (desktopDownload.file || desktopDownload.failed) ? (
                  <DownloadActions download={desktopDownload} />
                ) : isDesktopClient() && desktopDownload.busy && desktopDownload.cancel ? (
                  <button
                    type="button"
                    className="chat-file-preview-btn chat-file-preview-btn--primary"
                    onClick={() => void desktopDownload.cancel?.()}
                    disabled={desktopDownload.cancelling}
                    aria-label={desktopDownload.label}
                    title={desktopDownload.label}
                  >
                    <CancelIcon />
                    <span>
                      {desktopDownload.cancelling
                        ? desktopDownload.label
                        : desktopDownload.progressText || (zh ? "取消下载" : "Cancel download")}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="chat-file-preview-btn chat-file-preview-btn--primary"
                    onClick={() => void handleDownload()}
                    disabled={effectiveDownloading}
                  >
                    <Download size={15} strokeWidth={1.85} />
                    <span>{zh ? "下载原文件" : "Download file"}</span>
                  </button>
                )
              )}
              {tab.source.kind === "desktop_workspace" && (
                <button
                  type="button"
                  className="chat-file-preview-btn chat-file-preview-btn--primary"
                  onClick={() => void handleDesktopAction("reveal")}
                >
                  <FolderOpen size={15} strokeWidth={1.85} />
                  <span>{revealLabel}</span>
                </button>
              )}
            </div>
          </div>
        ) : state.status === "html_url" || state.status === "html_srcdoc" || state.status === "html_local" ? (
          <>
            <div className={`artifact-html-stage${viewMode === "rich" ? "" : " artifact-html-stage--hidden"}`}>
              <HtmlPreviewFrame
                previewUrl={state.status === "html_url" ? state.previewUrl : undefined}
                srcDocHtml={state.status === "html_srcdoc" ? state.html : undefined}
                localBytes={state.status === "html_local" ? state.localBytes : undefined}
                fileName={effectiveFileName}
                active={viewMode === "rich"}
                zh={zh}
                annotateMode={htmlAnnotateMode}
                annotationMarks={annotationTarget ? htmlMarks : EMPTY_HTML_MARKS}
                activeAnnotationId={
                  draftAnchor?.kind === "html-dom"
                    ? "__active-draft__"
                    : activeInspectHtmlMarkId
                }
                trackAnnotationId={
                  draftAnchor?.kind === "html-dom"
                    ? "__active-draft__"
                    : inspectTarget?.anchor.kind === "html-dom"
                      ? activeInspectHtmlMarkId
                      : null
                }
                controllerRef={htmlControllerRef}
                onAnnotationSelected={handleHtmlAnnotationSelected}
                onAnnotationUnselected={handleHtmlAnnotationUnselected}
                onAnnotationCancelled={() => setHtmlSelectingElement(false)}
                onAnnotationsAnchored={handleHtmlAnnotationsAnchored}
                onAnnotationActivated={handleHtmlAnnotationActivated}
                onAnnotationTracked={handleHtmlAnnotationTracked}
              />
            </div>
            {viewMode === "raw" && (
              state.status === "html_url" && (htmlSourceState.status === "loading" || htmlSourceState.status === "idle") ? (
                <div className="chat-file-preview-state" role="status">
                  <span className="chat-composer-attachment-spinner" aria-hidden="true" />
                  <span>{zh ? "正在加载源码…" : "Loading source…"}</span>
                </div>
              ) : (state.status === "html_url" && (htmlSourceState.status === "binary" || htmlSourceState.status === "error")) ||
                  (state.status === "html_local" && state.source.status === "binary") ? (
                <div className="chat-file-preview-state">
                  <AlertCircle size={26} strokeWidth={1.7} className="chat-file-preview-state-icon" />
                  <p className="chat-file-preview-state-title">
                    {(state.status === "html_local" && state.source.status === "binary") ||
                    (state.status === "html_url" && htmlSourceState.status === "binary")
                      ? zh
                        ? "该 HTML 文件不是 UTF-8 编码，暂不支持源码预览"
                        : "This HTML file is not UTF-8 encoded and cannot be shown as source."
                      : zh
                        ? "暂时无法加载 HTML 源码"
                        : "Unable to load HTML source."}
                  </p>
                </div>
              ) : (
                <CodeLinesTable
                  lines={lines}
                  lang="html"
                  fileName={effectiveFileName}
                  wordWrap={wordWrap}
                  matchedLines={findMatches}
                  annotatedLines={annotatedLines}
                  draftLines={draftLines}
                  onSelectLine={
                    annotationTarget
                      ? (lineNum, lineText, rect) => {
                          if (rect && (annotatedLines.has(lineNum) || draftLines.has(lineNum))) {
                            openInspectSpot({ kind: "lines", start: lineNum, end: lineNum }, rect);
                            return;
                          }
                          if (!canWrite) return;
                          openDraftAnchor(
                            {
                              kind: "lines",
                              start: lineNum,
                              end: lineNum,
                              ...(lineText.trim() ? { quote: lineText.trim().slice(0, 200) } : {}),
                            },
                            rect,
                          );
                        }
                      : undefined
                  }
                />
              )
            )}
          </>
        ) : state.status === "svg" ? (
          viewMode === "rich" ? (
            <ImageArtifactView
              src={state.blobUrl}
              alt={effectiveFileName}
              zoom={imageZoom}
              checkerboard={checkerboard}
              zh={zh}
              selectingRegion={Boolean(annotationTarget && imageSelectingRegion)}
              highlightedRegion={highlightedImageRegion}
              activeDraftRegion={draftAnchor?.kind === "image-region" ? draftAnchor : null}
              scrollToRegion={imageScrollTarget}
              pins={annotationTarget ? imagePins : []}
              onZoomChange={setImageZoom}
              onNaturalSize={setImageNaturalSize}
              onCancelSelect={() => setImageSelectingRegion(false)}
              onRegionSelected={(anchor, rect) => openDraftAnchor(anchor, rect)}
              onPinClick={(anchor, rect) => openInspectSpot(anchor, rect)}
            />
          ) : (
            <CodeLinesTable
              lines={lines}
              lang="html"
              fileName={effectiveFileName}
              wordWrap={wordWrap}
              matchedLines={findMatches}
              annotatedLines={annotatedLines}
              draftLines={draftLines}
              onSelectLine={
                canWrite && annotationTarget
                  ? (lineNum, lineText, rect) => {
                      if (rect && (annotatedLines.has(lineNum) || draftLines.has(lineNum))) {
                        openInspectSpot({ kind: "lines", start: lineNum, end: lineNum }, rect);
                        return;
                      }
                      openDraftAnchor(
                        {
                          kind: "lines",
                          start: lineNum,
                          end: lineNum,
                          ...(lineText.trim() ? { quote: lineText.trim().slice(0, 200) } : {}),
                        },
                        rect,
                      );
                    }
                  : undefined
              }
            />
          )
        ) : state.status === "image" ? (
          <ImageArtifactView
            src={state.blobUrl}
            alt={effectiveFileName}
            zoom={imageZoom}
            checkerboard={checkerboard}
            zh={zh}
            selectingRegion={Boolean(annotationTarget && imageSelectingRegion)}
            highlightedRegion={highlightedImageRegion}
            activeDraftRegion={draftAnchor?.kind === "image-region" ? draftAnchor : null}
            scrollToRegion={imageScrollTarget}
            pins={annotationTarget ? imagePins : []}
            onZoomChange={setImageZoom}
            onNaturalSize={setImageNaturalSize}
            onCancelSelect={() => setImageSelectingRegion(false)}
            onRegionSelected={(anchor, rect) => openDraftAnchor(anchor, rect)}
            onPinClick={(anchor, rect) => openInspectSpot(anchor, rect)}
          />
        ) : state.status === "pdf" ? (
          <Suspense
            fallback={
              <div className="chat-file-preview-state" role="status">
                <span className="chat-composer-attachment-spinner" aria-hidden="true" />
                <span>{zh ? "正在加载 PDF 查看器…" : "Loading PDF viewer…"}</span>
              </div>
            }
          >
            <PdfArtifactView
              data={state.data}
              fileName={effectiveFileName}
              zh={zh}
              canAnnotate={Boolean(canWrite && annotationTarget)}
              pageStats={annotationTarget ? pdfPageStats : undefined}
              quoteTargetsByPage={annotationTarget ? pdfQuoteTargetsByPage : undefined}
              jumpTarget={pdfJumpTarget}
              onAnnotatePage={(page, rect) => openDraftAnchor({ kind: "pdf-page", page }, rect)}
              onInspectPage={(page, rect) => openInspectSpot({ kind: "pdf-page", page }, rect)}
              onInspectQuote={(anchor, rect) => openInspectSpot(anchor, rect)}
            />
          </Suspense>
        ) : state.status === "excel" ? (
          <Suspense
            fallback={
              <div className="chat-file-preview-state" role="status">
                <span className="chat-composer-attachment-spinner" aria-hidden="true" />
                <span>{zh ? "正在解析工作簿…" : "Loading workbook…"}</span>
              </div>
            }
          >
            <ExcelArtifactView data={state.data} fileName={effectiveFileName} zh={zh} />
          </Suspense>
        ) : state.status === "audio" ? (
          <div className="artifact-media-stage">
            <div className="artifact-audio-card">
              <FileTypeBadge fileName={effectiveFileName} contentType={effectiveContentType} />
              <div className="artifact-audio-name">{effectiveFileName}</div>
              <audio
                ref={audioRef}
                controls
                src={state.blobUrl}
                className="artifact-audio-player"
                aria-label={effectiveFileName}
                onLoadedMetadata={e => {
                  if (pendingMediaSeekRef.current !== null) {
                    e.currentTarget.currentTime = pendingMediaSeekRef.current;
                    pendingMediaSeekRef.current = null;
                  }
                }}
                onTimeUpdate={e => setMediaCurrentSec(e.currentTarget.currentTime)}
                onSeeked={e => setMediaCurrentSec(e.currentTarget.currentTime)}
              />
              {(showMediaAnnotateBtn || mediaTimestampChips.length > 0) && (
                <div className="artifact-media-annotate-bar">
                  {showMediaAnnotateBtn && (
                    <button
                      type="button"
                      className="artifact-media-annotate-pill"
                      data-testid="artifact-media-annotate-btn"
                      onClick={handleAnnotateMediaTimestamp}
                      title={zh ? "在当前播放时间点添加批注" : "Annotate current playback timestamp"}
                    >
                      <Clock size={13} strokeWidth={1.9} aria-hidden="true" />
                      <span>
                        {zh ? `批注 ${formatMediaTimestamp(mediaCurrentSec)}` : `Comment @ ${formatMediaTimestamp(mediaCurrentSec)}`}
                      </span>
                    </button>
                  )}
                  {mediaTimestampChips.map(chip => (
                    <button
                      key={chip.id}
                      type="button"
                      className={`artifact-media-pin-chip artifact-media-pin-chip--${chip.variant}`}
                      data-testid={`artifact-media-pin-${chip.variant}`}
                      onClick={e => {
                        executeAnchorJump(chip.anchor);
                        const r = e.currentTarget.getBoundingClientRect();
                        openInspectSpot(chip.anchor, {
                          left: r.left,
                          top: r.top,
                          right: r.right,
                          bottom: r.bottom,
                          width: r.width,
                          height: r.height,
                        });
                      }}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : state.status === "video" ? (
          <div className="artifact-media-stage artifact-media-stage--video">
            <video
              ref={videoRef}
              controls
              playsInline
              src={state.srcUrl}
              className="artifact-video-player"
              aria-label={effectiveFileName}
              onPlay={e => {
                if (
                  state.expiresAtMs !== undefined &&
                  Number.isFinite(state.expiresAtMs) &&
                  Date.now() >= state.expiresAtMs - 5_000
                ) {
                  void renewProtectedVideoStream(e.currentTarget, "play", state.srcUrl);
                }
              }}
              onSeeking={e => {
                if (
                  state.expiresAtMs !== undefined &&
                  Number.isFinite(state.expiresAtMs) &&
                  Date.now() >= state.expiresAtMs - 5_000
                ) {
                  void renewProtectedVideoStream(e.currentTarget, "seeking", state.srcUrl);
                }
              }}
              onError={e => {
                void renewProtectedVideoStream(e.currentTarget, "error", state.srcUrl);
              }}
              onLoadedMetadata={e => {
                videoAutoErrorAttemptsRef.current = 0;
                if (pendingMediaSeekRef.current !== null) {
                  try {
                    e.currentTarget.currentTime = pendingMediaSeekRef.current;
                  } catch {
                    // Ignore non-seekable metadata mocks.
                  }
                  pendingMediaSeekRef.current = null;
                }
                if (pendingVideoResumePlayRef.current) {
                  pendingVideoResumePlayRef.current = false;
                  try {
                    const playPromise = e.currentTarget.play?.();
                    if (playPromise && typeof playPromise.catch === "function") {
                      playPromise.catch(() => {});
                    }
                  } catch {
                    // Ignore unimplemented HTMLMediaElement.play in synthetic DOMs.
                  }
                }
              }}
              onTimeUpdate={e => setMediaCurrentSec(e.currentTarget.currentTime)}
              onSeeked={e => setMediaCurrentSec(e.currentTarget.currentTime)}
            />
            {(showMediaAnnotateBtn || mediaTimestampChips.length > 0) && (
              <div className="artifact-media-annotate-bar">
                {showMediaAnnotateBtn && (
                  <button
                    type="button"
                    className="artifact-media-annotate-pill"
                    data-testid="artifact-media-annotate-btn"
                    onClick={handleAnnotateMediaTimestamp}
                    title={zh ? "在当前播放时间点添加批注" : "Annotate current playback timestamp"}
                  >
                    <Clock size={13} strokeWidth={1.9} aria-hidden="true" />
                    <span>
                      {zh ? `批注 ${formatMediaTimestamp(mediaCurrentSec)}` : `Comment @ ${formatMediaTimestamp(mediaCurrentSec)}`}
                    </span>
                  </button>
                )}
                {mediaTimestampChips.map(chip => (
                  <button
                    key={chip.id}
                    type="button"
                    className={`artifact-media-pin-chip artifact-media-pin-chip--${chip.variant}`}
                    data-testid={`artifact-media-pin-${chip.variant}`}
                    onClick={e => {
                      executeAnchorJump(chip.anchor);
                      const r = e.currentTarget.getBoundingClientRect();
                      openInspectSpot(chip.anchor, {
                        left: r.left,
                        top: r.top,
                        right: r.right,
                        bottom: r.bottom,
                        width: r.width,
                        height: r.height,
                      });
                    }}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : state.status === "text" && effectiveKind === "markdown" && viewMode === "rich" ? (
          <MarkdownArtifactView text={state.text} onInAppNavigate={isDrawer ? onInAppNavigate : undefined} />
        ) : state.status === "text" && effectiveKind === "json" && viewMode === "rich" ? (
          <JsonTreeView text={state.text} zh={zh} />
        ) : state.status === "text" && effectiveKind === "diff" && viewMode === "rich" ? (
          <DiffLinesTable
            lines={lines}
            fileName={effectiveFileName}
            wordWrap={wordWrap}
            annotatedLines={annotatedLines}
            draftLines={draftLines}
            onSelectLine={
              annotationTarget
                ? (lineNum, lineText, rect) => {
                    if (rect && (annotatedLines.has(lineNum) || draftLines.has(lineNum))) {
                      openInspectSpot({ kind: "lines", start: lineNum, end: lineNum }, rect);
                      return;
                    }
                    if (!canWrite) return;
                    openDraftAnchor(
                      {
                        kind: "lines",
                        start: lineNum,
                        end: lineNum,
                        ...(lineText.trim() ? { quote: lineText.trim().slice(0, 200) } : {}),
                      },
                      rect,
                    );
                  }
                : undefined
            }
          />
        ) : state.status === "text" && effectiveKind === "csv" && viewMode === "rich" && parsedCsv && parsedCsv.headers.length > 0 ? (
          <div className="chat-file-preview-table-wrap">
            <table className="chat-file-preview-table">
              <thead>
                <tr>
                  <th className="chat-file-preview-table-rownum" scope="col">#</th>
                  {parsedCsv.headers.map((header, idx) => (
                    <th key={idx} scope="col">{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredCsvRows.map(row => (
                  <tr key={row.rowNum} data-anchor-row={row.rowNum}>
                    <td
                      className={[
                        "chat-file-preview-table-rownum",
                        canWrite && annotationTarget ? "artifact-anchor-gutter-clickable" : "",
                        draftRows.has(row.rowNum)
                          ? "artifact-anchor-gutter--draft"
                          : annotatedRows.has(row.rowNum)
                            ? "artifact-anchor-gutter--annotated"
                            : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={
                        annotationTarget
                          ? (e) => {
                              const r = (e.currentTarget.closest("tr") ?? e.currentTarget).getBoundingClientRect();
                              const rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
                              if (annotatedRows.has(row.rowNum) || draftRows.has(row.rowNum)) {
                                openInspectSpot({ kind: "csv-rows", start: row.rowNum, end: row.rowNum }, rect);
                                return;
                              }
                              if (!canWrite) return;
                              openDraftAnchor(
                                {
                                  kind: "csv-rows",
                                  start: row.rowNum,
                                  end: row.rowNum,
                                  ...(row.cells.join(" | ").trim()
                                    ? { quote: row.cells.join(" | ").trim().slice(0, 200) }
                                    : {}),
                                },
                                rect,
                              );
                            }
                          : undefined
                      }
                      title={canWrite && annotationTarget ? (zh ? `点击批注第 ${row.rowNum} 行` : `Annotate row ${row.rowNum}`) : undefined}
                    >
                      {row.rowNum}
                    </td>
                    {row.cells.map((cell, colIdx) => (
                      <td key={colIdx}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {parsedCsv.rowsTruncated && (
              <div className="chat-file-preview-table-foot">
                {zh
                  ? `仅展示前 ${parsedCsv.rows.length} 行（共 ${parsedCsv.totalRows} 行）。`
                  : `Showing first ${parsedCsv.rows.length} of ${parsedCsv.totalRows} rows.`}
              </div>
            )}
          </div>
        ) : (
          <CodeLinesTable
            lines={lines}
            lang={highlightLang}
            fileName={effectiveFileName}
            wordWrap={wordWrap}
            matchedLines={findMatches}
            annotatedLines={annotatedLines}
            draftLines={draftLines}
            onSelectLine={
              annotationTarget
                ? (lineNum, lineText, rect) => {
                    if (rect && (annotatedLines.has(lineNum) || draftLines.has(lineNum))) {
                      openInspectSpot({ kind: "lines", start: lineNum, end: lineNum }, rect);
                      return;
                    }
                    if (!canWrite) return;
                    openDraftAnchor(
                      {
                        kind: "lines",
                        start: lineNum,
                        end: lineNum,
                        ...(lineText.trim() ? { quote: lineText.trim().slice(0, 200) } : {}),
                      },
                      rect,
                    );
                  }
                : undefined
            }
          />
        )}
      </div>
      {selectionPill &&
        !draftAnchor &&
        typeof document !== "undefined" &&
        createPortal(
          <button
            type="button"
            className="artifact-selection-annotate-pill"
            data-testid="artifact-selection-annotate-pill"
            style={{
              left: `${Math.max(12, Math.min(window.innerWidth - 110, selectionPill.rect.left + selectionPill.rect.width / 2 - 44))}px`,
              top: `${Math.max(12, selectionPill.rect.top >= 48 ? selectionPill.rect.top - 38 : selectionPill.rect.bottom + 8)}px`,
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const target = selectionPill;
              window.getSelection()?.removeAllRanges();
              if (target.anchor.kind === "html-dom") {
                htmlControllerRef.current?.clearSelection();
              }
              openDraftAnchor(target.anchor, target.rect);
            }}
          >
            <MessageSquarePlus size={13} strokeWidth={2} aria-hidden="true" />
            <span>{zh ? "批注" : "Annotate"}</span>
          </button>,
          document.body,
        )}
      {annotationTarget && (
          <AttachmentAnnotationsPanel
          key={`${annotationTarget.messageId}:${annotationTarget.attachmentUrl}`}
          conversationId={annotationTarget.conversationId}
          messageId={annotationTarget.messageId}
          threadRootMessageId={annotationTarget.threadRootMessageId}
          attachmentUrl={annotationTarget.attachmentUrl}
          canWrite={canWrite}
          zh={zh}
          expanded={annotationsOpen}
          draftAnchor={draftAnchor}
          draftAnchorRect={draftAnchorRect}
          inspectTarget={inspectTarget}
          boundaryRef={shellRef}
          resolveLiveAnchorPosition={resolveLiveAnchorPosition}
          trackingRevision={trackingRevision}
          orphanedAnnotationIds={orphanedHtmlIds}
          headingOrder={markdownHeadingOrder}
          queuedDrafts={queuedDrafts}
          externalSyncNotice={externalSyncNotice}
          storageQuotaWarning={storageQuotaWarning}
          onQueueDraft={handleQueueDraft}
          onUpdateQueuedDraft={handleUpdateQueuedDraft}
          onRemoveQueuedDraft={handleRemoveQueuedDraft}
          onRemoveSentQueuedDrafts={handleRemoveSentQueuedDrafts}
          onBeforeSubmitQueued={handleBeforeSubmitQueued}
          onClearQueuedDrafts={handleClearQueuedDrafts}
          onCountChange={setAnnotationCount}
          onPostedAnchorsChange={setPostedAnchors}
          onPostedEntriesChange={setPostedEntries}
          onClearDraftAnchor={() => {
            setDraftAnchor(null);
            setDraftAnchorRect(null);
          }}
          onCloseInspect={() => {
            setInspectTarget(null);
            setActiveInspectHtmlMarkId(null);
          }}
          onAddNoteAtAnchor={(anchor, rect) => openDraftAnchor(anchor, rect)}
          onJumpToAnchor={executeAnchorJump}
          onOpenHostThread={artifactWorkspace ? artifactWorkspace.openHostThread : undefined}
        />
      )}
    </div>
  );
}

function CodeLinesTable({
  lines,
  lang,
  fileName,
  wordWrap,
  matchedLines,
  annotatedLines,
  draftLines,
  onSelectLine,
}: {
  lines: string[];
  lang: string;
  fileName: string;
  wordWrap: boolean;
  matchedLines: ReadonlySet<number>;
  annotatedLines?: ReadonlySet<number>;
  draftLines?: ReadonlySet<number>;
  onSelectLine?(lineNum: number, lineText: string, rect: AnchorScreenRect | null): void;
}) {
  return (
    <div className="chat-file-preview-code-wrap">
      <table
        className={`chat-file-preview-code-table artifact-code-table${wordWrap ? " artifact-code-table--wrap" : ""}`}
        aria-label={fileName}
      >
        <tbody>
          {lines.map((line, idx) => {
            const lineNum = idx + 1;
            const isMatch = matchedLines.has(idx);
            const tokens = highlightCodeLine(line, lang);
            return (
              <tr key={idx} data-anchor-line={lineNum} className={isMatch ? "artifact-code-row--match" : undefined}>
                <td
                  className={[
                    "chat-file-preview-code-ln",
                    onSelectLine ? "artifact-anchor-gutter-clickable" : "",
                    draftLines?.has(lineNum)
                      ? "artifact-anchor-gutter--draft"
                      : annotatedLines?.has(lineNum)
                        ? "artifact-anchor-gutter--annotated"
                        : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-hidden={!onSelectLine}
                  onClick={
                    onSelectLine
                      ? (e) => {
                          const r = (e.currentTarget.closest("tr") ?? e.currentTarget).getBoundingClientRect();
                          onSelectLine(lineNum, line, {
                            left: r.left,
                            top: r.top,
                            right: r.right,
                            bottom: r.bottom,
                            width: r.width,
                            height: r.height,
                          });
                        }
                      : undefined
                  }
                  title={onSelectLine ? `L${lineNum}` : undefined}
                >
                  {lineNum}
                </td>
                <td className="chat-file-preview-code-line">
                  <code>
                    {tokens.map((tok, tIdx) =>
                      tok.type === "plain" ? (
                        <span key={tIdx}>{tok.text}</span>
                      ) : (
                        <span key={tIdx} className={`artifact-tok-${tok.type}`}>
                          {tok.text}
                        </span>
                      ),
                    )}
                  </code>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DiffLinesTable({
  lines,
  fileName,
  wordWrap,
  annotatedLines,
  draftLines,
  onSelectLine,
}: {
  lines: string[];
  fileName: string;
  wordWrap: boolean;
  annotatedLines?: ReadonlySet<number>;
  draftLines?: ReadonlySet<number>;
  onSelectLine?(lineNum: number, lineText: string, rect: AnchorScreenRect | null): void;
}) {
  return (
    <div className="chat-file-preview-code-wrap">
      <table
        className={`chat-file-preview-code-table artifact-code-table artifact-diff-table${wordWrap ? " artifact-code-table--wrap" : ""}`}
        aria-label={fileName}
      >
        <tbody>
          {lines.map((line, idx) => {
            const lineNum = idx + 1;
            const kind = classifyDiffLine(line);
            const hasDraft = Boolean(draftLines?.has(lineNum));
            const hasPosted = Boolean(annotatedLines?.has(lineNum));
            return (
              <tr
                key={idx}
                data-anchor-line={lineNum}
                className={[
                  "artifact-diff-row",
                  `artifact-diff-row--${kind}`,
                  hasDraft ? "artifact-code-row--draft" : hasPosted ? "artifact-code-row--annotated" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <td
                  className={[
                    "chat-file-preview-code-ln",
                    onSelectLine ? "artifact-anchor-gutter-clickable" : "",
                    hasDraft ? "artifact-anchor-gutter--draft" : hasPosted ? "artifact-anchor-gutter--annotated" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-hidden={!onSelectLine}
                  onClick={
                    onSelectLine
                      ? (e) => {
                          const r = (e.currentTarget.closest("tr") ?? e.currentTarget).getBoundingClientRect();
                          onSelectLine(lineNum, line, {
                            left: r.left,
                            top: r.top,
                            right: r.right,
                            bottom: r.bottom,
                            width: r.width,
                            height: r.height,
                          });
                        }
                      : undefined
                  }
                  title={onSelectLine ? `L${lineNum}` : undefined}
                >
                  {lineNum}
                </td>
                <td className="chat-file-preview-code-line">
                  <code>{line || " "}</code>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
