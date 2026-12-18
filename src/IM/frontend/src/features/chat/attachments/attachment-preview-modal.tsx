import { DownloadActions, readDownloadedPreview, useDesktopDownload } from "./desktop-download";
import * as Dialog from "@radix-ui/react-dialog";
import { mediaHttp } from "@nano/product-contracts/im-media-http";
import { AlertCircle, Check, Copy, Download, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

import { useTranslation } from "../../../i18n";
import { openDesktopExternal } from "../../../desktop/desktop-api";
import { getDesktopImOrigin, isDesktopClient } from "../../../desktop/desktop-context";
import { authFetch } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { isCurrentImOrigin, remarkStripBareUrlTrailingPunctuation } from "../../navigation/in-app-im-link";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import { classifyChatLink } from "../components/message-content-policy";
import { protectedResourceUrl } from "../components/message-image";
import { DesktopMailLink } from "../components/desktop-mail-link";
import { FileTypeBadge, fileAttachmentMeta } from "./attachment-chip";
import {
  type AttachmentPreviewKind,
  PDF_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  formatByteSize,
  isTsvFile,
  parseDelimitedTable,
  parseProtectedAttachmentParams,
  readBoundedTextPreview,
} from "./attachment-preview";
import { HtmlPreviewFrame } from "./html-preview-frame";

export interface AttachmentPreviewModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  href: string;
  fileName: string;
  contentType?: string | null;
  kind: AttachmentPreviewKind | "details";
}

type PreviewState =
  | { status: "idle" | "loading" }
  | {
      status: "text";
      text: string;
      truncated: boolean;
      byteLength: number;
      totalBytes: number | null;
    }
  | {
      status: "pdf";
      blobUrl: string;
      byteLength: number;
    }
  | {
      status: "html";
      previewUrl?: string;
      localBytes?: ArrayBuffer;
      byteLength: number;
    }
  | {
      status: "binary";
      byteLength: number;
    }
  | {
      status: "too_large";
      totalBytes: number | null;
    }
  | {
      status: "error";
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
  | { status: "binary"; byteLength: number }
  | { status: "error" };

function createMarkdownComponents(onClose: () => void): Components {
  return {
    a({ href, children, node: _node, ...props }) {
      const disposition = classifyChatLink(href ?? "", window.location.href, getDesktopImOrigin());
      if (disposition === "unsupported") {
        return <span className="im-md-link-unsupported">{children}</span>;
      }
      if (disposition === "system") {
        if (href && isDesktopClient()) {
          return <DesktopMailLink key={href} {...props} href={href} className="im-md-link-system">{children}</DesktopMailLink>;
        }
        return <a href={href} className="im-md-link-system" {...props}>{children}</a>;
      }
      const isExternal = disposition === "external";
      return (
        <TaskGraphLink
          href={href}
          target={isExternal ? "_blank" : undefined}
          rel={isExternal ? "noreferrer noopener" : undefined}
          onInAppNavigate={onClose}
          {...props}
        >
          {children}
        </TaskGraphLink>
      );
    },
    table({ children, ...props }) {
      return (
        <div className="chat-file-preview-md-table-wrap">
          <table className="im-md-table" {...props}>
            {children}
          </table>
        </div>
      );
    },
  };
}

function resolveSameOriginProxyUrl(href: string): string | null {
  try {
    const url = new URL(href, window.location.href);
    if (!isCurrentImOrigin(url, window.location.href, getDesktopImOrigin())) return null;
    if (url.username || url.password) return null;
    return new URL(`${url.pathname}${url.search}`, window.location.origin).href;
  } catch {
    return null;
  }
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/** In-page preview modal for Markdown, CSV/TSV, plain text/code, PDF, and sandboxed HTML attachments. */
export function AttachmentPreviewModal({
  open,
  onOpenChange,
  href,
  fileName,
  contentType,
  kind,
}: AttachmentPreviewModalProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const self = useAuthStore(s => (s.accessToken ? s.user?.id : undefined));
  const privateUrl = protectedResourceUrl(href);
  const attachmentParams = useMemo(() => parseProtectedAttachmentParams(href), [href]);
  const sameOriginProxyUrl = privateUrl ? null : resolveSameOriginProxyUrl(href);
  const markdownComponents = useMemo(
    () => createMarkdownComponents(() => onOpenChange(false)),
    [onOpenChange],
  );
  const { ext } = fileAttachmentMeta(fileName, contentType);

  const [state, setState] = useState<PreviewState>({ status: "idle" });
  const [htmlSourceState, setHtmlSourceState] = useState<HtmlSourceState>({ status: "idle" });
  const [viewMode, setViewMode] = useState<"rich" | "raw">("rich");
  const [copied, setCopied] = useState(false);
  const [webDownloading, setDownloading] = useState(false);
  const desktop = useDesktopDownload(open ? privateUrl : null, fileName, self);
  const downloading = webDownloading || desktop.busy;
  const [downloadFailed, setDownloadFailed] = useState(false);

  const cachedBlobRef = useRef<Blob | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const hadSelfRef = useRef(Boolean(self));
  const htmlSourceAbortRef = useRef<AbortController | null>(null);
  const htmlSourceLoadedRef = useRef(false);

  useEffect(() => {
    setViewMode("rich");
    setCopied(false);
    setDownloadFailed(false);
    htmlSourceAbortRef.current?.abort();
    htmlSourceAbortRef.current = null;
    htmlSourceLoadedRef.current = false;
    setHtmlSourceState({ status: "idle" });
  }, [open, href, kind]);

  useEffect(() => {
    if (open && hadSelfRef.current && !self) {
      onOpenChange(false);
    }
    hadSelfRef.current = Boolean(self);
  }, [open, self, onOpenChange]);

  useEffect(() => {
    const cancel = () => onOpenChange(false);
    window.addEventListener("im:conversation-invalidated", cancel);
    return () => window.removeEventListener("im:conversation-invalidated", cancel);
  }, [onOpenChange]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) {
      cachedBlobRef.current = null;
      setState({ status: "idle" });
      return;
    }

    if (kind === "details") return;
    const controller = new AbortController();
    let pdfObjectUrl: string | null = null;
    cachedBlobRef.current = null;
    setState({ status: "loading" });

    async function load() {
      try {
        const local = privateUrl && self && isDesktopClient()
          ? await readDownloadedPreview(privateUrl, kind === "pdf" || kind === "html" ? kind : "text", controller.signal)
              .catch(() => null)
          : null;
        if (controller.signal.aborted) return;
        if (local?.status === 413) {
          setState({ status: "too_large", totalBytes: null });
          return;
        }
        if (kind === "html") {
          if (local) {
            const bytes = await local.arrayBuffer();
            if (controller.signal.aborted) return;
            setState({ status: "html", localBytes: bytes, byteLength: bytes.byteLength });
            return;
          }
          if (!self || !attachmentParams) {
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
            setState({ status: "too_large", totalBytes: null });
            return;
          }
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = op.decode(await response.json());
          if (controller.signal.aborted) return;
          setState({
            status: "html",
            previewUrl: data.url,
            byteLength: data.byte_size,
          });
          return;
        }

        let response: Response;
        if (local) {
          response = local;
        } else if (privateUrl) {
          if (!self) {
            setState({ status: "error" });
            return;
          }
          response = await authFetch(privateUrl, {
            signal: controller.signal,
            cache: "no-store",
            redirect: "error",
          });
        } else if (sameOriginProxyUrl) {
          response = await fetch(sameOriginProxyUrl, {
            signal: controller.signal,
            cache: "no-store",
          });
        } else {
          setState({ status: "error" });
          return;
        }

        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (controller.signal.aborted) return;

        if (kind === "pdf") {
          const lenHeader = response.headers?.get("content-length");
          const parsedLen = lenHeader ? Number.parseInt(lenHeader, 10) : Number.NaN;
          if (Number.isFinite(parsedLen) && parsedLen > PDF_PREVIEW_MAX_BYTES) {
            setState({ status: "too_large", totalBytes: parsedLen });
            return;
          }
          const rawBlob = await response.blob();
          if (controller.signal.aborted) return;
          if (rawBlob.size > PDF_PREVIEW_MAX_BYTES) {
            setState({ status: "too_large", totalBytes: rawBlob.size });
            return;
          }
          const pdfBlob =
            rawBlob.type === "application/pdf"
              ? rawBlob
              : new Blob([rawBlob], { type: "application/pdf" });
          cachedBlobRef.current = pdfBlob;
          pdfObjectUrl = URL.createObjectURL(pdfBlob);
          setState({ status: "pdf", blobUrl: pdfObjectUrl, byteLength: pdfBlob.size });
          return;
        }

        const result = await readBoundedTextPreview(response, TEXT_PREVIEW_MAX_BYTES);
        if (controller.signal.aborted) return;
        if (result.status === "binary") {
          setState({ status: "binary", byteLength: result.byteLength });
          return;
        }
        if (!result.truncated) {
          cachedBlobRef.current = new Blob([new Uint8Array(result.bytes)], {
            type: contentType || "text/plain;charset=utf-8",
          });
        }
        setState({
          status: "text",
          text: result.text,
          truncated: result.truncated,
          byteLength: result.byteLength,
          totalBytes: Number(local?.headers.get("x-crewden-file-size")) || result.totalBytes,
        });
      } catch {
        if (!controller.signal.aborted) setState({ status: "error" });
      }
    }

    void load();

    return () => {
      controller.abort();
      if (pdfObjectUrl) URL.revokeObjectURL(pdfObjectUrl);
    };
  }, [open, href, privateUrl, attachmentParams, sameOriginProxyUrl, self, kind, contentType]);

  const localBytes = state.status === "html" ? state.localBytes : undefined;
  // Lazy-load raw HTML source independently so source errors/non-UTF-8 never reset the sandbox iframe.
  useEffect(() => {
    if (!open || kind !== "html" || viewMode !== "raw" || htmlSourceLoadedRef.current) return;
    if (!self || !privateUrl) {
      setHtmlSourceState({ status: "error" });
      return;
    }
    htmlSourceLoadedRef.current = true;
    const controller = new AbortController();
    htmlSourceAbortRef.current = controller;
    setHtmlSourceState({ status: "loading" });

    async function loadHtmlSource() {
      try {
        const response = localBytes
          ? new Response(localBytes, { headers: { "Content-Length": String(localBytes.byteLength) } })
          : await authFetch(privateUrl!, {
              signal: controller.signal,
              cache: "no-store",
              redirect: "error",
            });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await readBoundedTextPreview(response, TEXT_PREVIEW_MAX_BYTES);
        if (controller.signal.aborted) return;
        if (result.status === "binary") {
          setHtmlSourceState({ status: "binary", byteLength: result.byteLength });
          return;
        }
        if (!result.truncated) {
          cachedBlobRef.current = new Blob([new Uint8Array(result.bytes)], {
            type: contentType || "text/html;charset=utf-8",
          });
        }
        setHtmlSourceState({
          status: "text",
          text: result.text,
          truncated: result.truncated,
          byteLength: result.byteLength,
          totalBytes: result.totalBytes,
        });
      } catch {
        htmlSourceLoadedRef.current = false;
        if (!controller.signal.aborted) setHtmlSourceState({ status: "error" });
      }
    }

    void loadHtmlSource();
  }, [open, kind, viewMode, self, privateUrl, contentType, localBytes]);

  useEffect(() => {
    return () => {
      htmlSourceAbortRef.current?.abort();
      htmlSourceAbortRef.current = null;
    };
  }, []);

  const parsedCsv = useMemo(() => {
    if (kind !== "csv" || state.status !== "text") return null;
    const delimiter = isTsvFile(fileName, contentType) ? "\t" : ",";
    return parseDelimitedTable(state.text, delimiter);
  }, [kind, state, fileName, contentType]);

  const activeText = useMemo(() => {
    if (state.status === "text") return state;
    if (kind === "html" && viewMode === "raw" && htmlSourceState.status === "text") return htmlSourceState;
    return null;
  }, [state, kind, viewMode, htmlSourceState]);

  const lines = useMemo(() => {
    if (!activeText) return [];
    return activeText.text.split(/\r\n|\n|\r/);
  }, [activeText]);

  const subtitle = useMemo(() => {
    const parts: string[] = [ext];
    if (state.status === "text") {
      if (kind === "csv" && parsedCsv) {
        parts.push(zh ? `${parsedCsv.totalRows} 行` : `${parsedCsv.totalRows} rows`);
        parts.push(zh ? `${parsedCsv.headers.length} 列` : `${parsedCsv.headers.length} cols`);
      } else {
        parts.push(zh ? `${lines.length} 行` : `${lines.length} lines`);
      }
      const sizeBytes = state.totalBytes ?? state.byteLength;
      parts.push(formatByteSize(sizeBytes));
    } else if (state.status === "html") {
      if (viewMode === "raw" && htmlSourceState.status === "text") {
        parts.push(zh ? `${lines.length} 行` : `${lines.length} lines`);
      }
      parts.push(formatByteSize(state.byteLength));
    } else if (state.status === "pdf") {
      parts.push(formatByteSize(state.byteLength));
    }
    return parts.join(" · ");
  }, [ext, state, kind, viewMode, htmlSourceState, parsedCsv, lines.length, zh]);

  async function handleCopy() {
    if (!activeText) return;
    try {
      await navigator.clipboard.writeText(activeText.text);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  async function handleDownload() {
    if (downloading) return;
    if (desktop.start) return desktop.start();
    setDownloadFailed(false);
    if (cachedBlobRef.current) {
      triggerBlobDownload(cachedBlobRef.current, fileName);
      return;
    }
    if (!privateUrl && !sameOriginProxyUrl) {
      if (isDesktopClient()) {
        void openDesktopExternal(href).catch(() => setDownloadFailed(true));
      } else {
        window.open(href, "_blank", "noreferrer");
      }
      return;
    }
    setDownloading(true);
    try {
      const response = privateUrl
        ? await authFetch(privateUrl, { cache: "no-store", redirect: "error" })
        : await fetch(sameOriginProxyUrl!, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      triggerBlobDownload(blob, fileName);
    } catch {
      setDownloadFailed(true);
    } finally {
      setDownloading(false);
    }
  }

  const showModeToggle =
    ((kind === "markdown" || kind === "csv") && state.status === "text") ||
    (kind === "html" && state.status === "html");
  const wideDialog = kind === "pdf" || kind === "csv" || kind === "html";
  const fullHeightDialog = kind === "pdf" || kind === "html";
  const showTruncatedBanner = Boolean(activeText?.truncated);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="chat-file-preview-overlay" />
        <Dialog.Content
          className={`chat-file-preview-dialog${wideDialog ? " chat-file-preview-dialog--wide" : ""}${fullHeightDialog ? " chat-file-preview-dialog--pdf" : ""}${kind === "html" ? " chat-file-preview-dialog--html" : ""}`}
          aria-describedby={undefined}
        >
          <header className="chat-file-preview-header">
            <div className="chat-file-preview-heading">
              <FileTypeBadge fileName={fileName} contentType={contentType} />
              <div className="chat-file-preview-title-block">
                <Dialog.Title className="chat-file-preview-title" title={fileName}>
                  {fileName}
                </Dialog.Title>
                <span className="chat-file-preview-subtitle">{subtitle}</span>
              </div>
            </div>
            <div className="chat-file-preview-actions">
              {showModeToggle && (
                <div className="chat-file-preview-tabs" role="tablist" aria-label={zh ? "预览模式" : "Preview mode"}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "rich"}
                    className={`chat-file-preview-tab${viewMode === "rich" ? " is-active" : ""}`}
                    onClick={() => setViewMode("rich")}
                  >
                    {kind === "csv" ? (zh ? "表格" : "Table") : (zh ? "预览" : "Preview")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === "raw"}
                    className={`chat-file-preview-tab${viewMode === "raw" ? " is-active" : ""}`}
                    onClick={() => setViewMode("raw")}
                  >
                    {kind === "csv" ? (zh ? "原文" : "Raw") : (zh ? "源码" : "Source")}
                  </button>
                </div>
              )}
              {activeText && (
                <button
                  type="button"
                  className="chat-file-preview-btn"
                  onClick={() => void handleCopy()}
                  aria-label={zh ? "复制内容" : "Copy content"}
                >
                  {copied ? <Check size={15} strokeWidth={2} /> : <Copy size={15} strokeWidth={1.85} />}
                  <span>{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}</span>
                </button>
              )}
              {desktop.file || desktop.failed ? <DownloadActions download={desktop} /> : (
              <button
                type="button"
                className="chat-file-preview-btn chat-file-preview-btn--primary"
                onClick={desktop.cancel ?? handleDownload}
                disabled={webDownloading || desktop.cancelling}
                aria-label={desktop.busy ? desktop.label : webDownloading ? (zh ? "下载中…" : "Downloading…") : (zh ? `下载 ${fileName}` : `Download ${fileName}`)}
                title={desktop.busy ? desktop.label : webDownloading ? (zh ? "下载中…" : "Downloading…") : (zh ? `下载 ${fileName}` : `Download ${fileName}`)}
              >
                {desktop.busy ? <span className="desktop-download-spinner" aria-hidden><X size={10} /></span> : <Download size={15} strokeWidth={1.85} />}
                <span>{desktop.busy
                  ? desktop.cancelling ? desktop.label : desktop.progressText || (zh ? "取消下载" : "Cancel download")
                  : webDownloading ? (zh ? "下载中…" : "Downloading…") : (zh ? "下载" : "Download")}</span>
              </button>
              )}
              <Dialog.Close
                className="chat-file-preview-close"
                aria-label={zh ? "关闭预览" : "Close preview"}
              >
                <X size={17} strokeWidth={2} />
              </Dialog.Close>
            </div>
          </header>

          {showTruncatedBanner && (
            <div className="chat-file-preview-banner" role="status">
              <AlertCircle size={15} strokeWidth={1.9} />
              <span>
                {zh
                  ? `文件较大，当前仅预览前 ${formatByteSize(TEXT_PREVIEW_MAX_BYTES)}，请下载查看完整内容。`
                  : `Showing first ${formatByteSize(TEXT_PREVIEW_MAX_BYTES)}. Download to view the complete file.`}
              </span>
            </div>
          )}

          {downloadFailed && (
            <div className="chat-file-preview-banner chat-file-preview-banner--error" role="alert">
              <AlertCircle size={15} strokeWidth={1.9} />
              <span>{zh ? "下载失败，请稍后重试。" : "Download failed. Please try again."}</span>
            </div>
          )}

          <div className={`chat-file-preview-body chat-file-preview-body--${kind}`}>
            {kind === "details" ? (
              <div className="chat-file-preview-state">
                <FileTypeBadge fileName={fileName} contentType={contentType} />
                <p>{zh ? "暂不支持预览此格式。" : "Preview is unavailable for this file type."}</p>
                <span>{desktop.file?.path}</span>
              </div>
            ) : state.status === "loading" || state.status === "idle" ? (
              <div className="chat-file-preview-state" role="status">
                <span className="chat-composer-attachment-spinner" aria-hidden="true" />
                <span>{zh ? "正在加载预览…" : "Loading preview…"}</span>
              </div>
            ) : state.status === "error" || state.status === "binary" || state.status === "too_large" ? (
              <div className="chat-file-preview-state">
                <AlertCircle size={26} strokeWidth={1.7} className="chat-file-preview-state-icon" />
                <p className="chat-file-preview-state-title">
                  {state.status === "binary"
                    ? (zh ? "该文件为二进制或非 UTF-8 编码，暂不支持在线预览" : "This file is binary or not UTF-8 encoded and cannot be previewed inline.")
                    : state.status === "too_large"
                      ? (zh ? "文件超过在线预览上限，请直接下载查看" : "This file exceeds the inline preview size limit.")
                      : (zh ? "暂时无法加载文件预览" : "Unable to load file preview.")}
                </p>
                <button
                  type="button"
                  className="chat-file-preview-btn chat-file-preview-btn--primary"
                  onClick={() => void handleDownload()}
                  disabled={downloading}
                >
                  <Download size={15} strokeWidth={1.85} />
                  <span>{zh ? "下载完整文件" : "Download file"}</span>
                </button>
              </div>
            ) : state.status === "html" ? (
              <>
                <HtmlPreviewFrame
                  previewUrl={state.previewUrl}
                  localBytes={state.localBytes}
                  fileName={fileName}
                  active={viewMode === "rich"}
                  zh={zh}
                />
                {viewMode === "raw" && (
                  htmlSourceState.status === "loading" || htmlSourceState.status === "idle" ? (
                    <div className="chat-file-preview-state" role="status">
                      <span className="chat-composer-attachment-spinner" aria-hidden="true" />
                      <span>{zh ? "正在加载源码…" : "Loading source…"}</span>
                    </div>
                  ) : htmlSourceState.status === "binary" || htmlSourceState.status === "error" ? (
                    <div className="chat-file-preview-state">
                      <AlertCircle size={26} strokeWidth={1.7} className="chat-file-preview-state-icon" />
                      <p className="chat-file-preview-state-title">
                        {htmlSourceState.status === "binary"
                          ? (zh ? "该 HTML 文件不是 UTF-8 编码，暂不支持源码预览" : "This HTML file is not UTF-8 encoded and cannot be shown as source.")
                          : (zh ? "暂时无法加载 HTML 源码" : "Unable to load HTML source.")}
                      </p>
                      <button
                        type="button"
                        className="chat-file-preview-btn chat-file-preview-btn--primary"
                        onClick={() => void handleDownload()}
                        disabled={downloading}
                      >
                        <Download size={15} strokeWidth={1.85} />
                        <span>{zh ? "下载完整文件" : "Download file"}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="chat-file-preview-code-wrap">
                      <table className="chat-file-preview-code-table" aria-label={fileName}>
                        <tbody>
                          {lines.map((line, idx) => (
                            <tr key={idx}>
                              <td className="chat-file-preview-code-ln" aria-hidden="true">{idx + 1}</td>
                              <td className="chat-file-preview-code-line"><code>{line || " "}</code></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                )}
              </>
            ) : state.status === "pdf" ? (
              <iframe
                src={state.blobUrl}
                title={fileName}
                className="chat-file-preview-pdf"
              />
            ) : state.status === "text" && kind === "markdown" && viewMode === "rich" ? (
              <div className="chat-file-preview-prose-scroll">
                <article className="im-md chat-file-preview-prose">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm, remarkStripBareUrlTrailingPunctuation]}
                    urlTransform={defaultUrlTransform}
                    components={markdownComponents}
                  >
                    {state.text}
                  </ReactMarkdown>
                </article>
              </div>
            ) : kind === "csv" && viewMode === "rich" && parsedCsv && parsedCsv.headers.length > 0 ? (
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
                    {parsedCsv.rows.map((row, rowIdx) => (
                      <tr key={rowIdx}>
                        <td className="chat-file-preview-table-rownum">{rowIdx + 1}</td>
                        {row.map((cell, colIdx) => (
                          <td key={colIdx}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {parsedCsv.rowsTruncated && (
                  <div className="chat-file-preview-table-foot">
                    {zh
                      ? `仅展示前 ${parsedCsv.rows.length} 行（共 ${parsedCsv.totalRows} 行），下载查看完整表格。`
                      : `Showing first ${parsedCsv.rows.length} of ${parsedCsv.totalRows} rows. Download for the full sheet.`}
                  </div>
                )}
              </div>
            ) : (
              <div className="chat-file-preview-code-wrap">
                <table className="chat-file-preview-code-table" aria-label={fileName}>
                  <tbody>
                    {lines.map((line, idx) => (
                      <tr key={idx}>
                        <td className="chat-file-preview-code-ln" aria-hidden="true">{idx + 1}</td>
                        <td className="chat-file-preview-code-line"><code>{line || " "}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
