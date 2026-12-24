import { buildHtmlPreviewCsp, htmlPreviewBridgeScript } from "@nano/product-contracts/window-bridge";
import { Check, Copy, X } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openDesktopWebLink } from "../../../desktop/desktop-link-router";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { copyText } from "../../../clipboard";
import {
  HTML_PREVIEW_EXTERNAL_LINK_COOLDOWN_MS,
  type HtmlPreviewAnchorResult,
  type HtmlPreviewAnnotateMark,
  type HtmlPreviewAnnotateMode,
  type HtmlPreviewAnnotateSelection,
  type HtmlPreviewFocusPayload,
  type HtmlPreviewRect,
  type HtmlPreviewTrackedPayload,
  type ValidatedExternalLink,
  useHtmlPreviewBridge,
  validateHtmlPreviewExternalLink,
} from "./html-preview-bridge";

export interface HtmlScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface HtmlPreviewAnnotationController {
  focus(payload: HtmlPreviewFocusPayload): void;
  clearSelection(): void;
}

export interface HtmlPreviewFrameProps {
  previewUrl?: string;
  srcDocHtml?: string;
  localBytes?: ArrayBuffer;
  fileName: string;
  active: boolean;
  zh: boolean;
  annotateMode?: HtmlPreviewAnnotateMode;
  annotationMarks?: readonly HtmlPreviewAnnotateMark[];
  activeAnnotationId?: string | null;
  trackAnnotationId?: string | null;
  controllerRef?: React.MutableRefObject<HtmlPreviewAnnotationController | null>;
  onAnnotationSelected?(selection: HtmlPreviewAnnotateSelection, screenRect: HtmlScreenRect): void;
  onAnnotationUnselected?(): void;
  onAnnotationCancelled?(): void;
  onAnnotationsAnchored?(results: HtmlPreviewAnchorResult[]): void;
  onAnnotationActivated?(id: string, screenRect: HtmlScreenRect): void;
  onAnnotationTracked?(payload: HtmlPreviewTrackedPayload, screenRect: HtmlScreenRect | null): void;
}

function toHostScreenRect(iframe: HTMLIFrameElement | null, rect: HtmlPreviewRect): HtmlScreenRect {
  const frameRect = iframe?.getBoundingClientRect();
  const offsetX = frameRect ? frameRect.left : 0;
  const offsetY = frameRect ? frameRect.top : 0;
  const left = offsetX + rect.x;
  const top = offsetY + rect.y;
  return {
    left,
    top,
    right: left + rect.w,
    bottom: top + rect.h,
    width: rect.w,
    height: rect.h,
  };
}

/** Sandboxed HTML preview iframe with parent-owned external-link hotspots & DOM annotation bridge. */
export function HtmlPreviewFrame({
  previewUrl,
  srcDocHtml,
  localBytes,
  fileName,
  active,
  zh,
  annotateMode,
  annotationMarks,
  activeAnnotationId = null,
  trackAnnotationId = null,
  controllerRef,
  onAnnotationSelected,
  onAnnotationUnselected,
  onAnnotationCancelled,
  onAnnotationsAnchored,
  onAnnotationActivated,
  onAnnotationTracked,
}: HtmlPreviewFrameProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [failedExternalLink, setFailedExternalLink] = useState<ValidatedExternalLink | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const lastAttemptAtRef = useRef(Number.NEGATIVE_INFINITY);

  const dismissFailedLink = useCallback(() => {
    setFailedExternalLink(null);
    setCopiedLink(false);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const isLocalSandboxMode = !previewUrl && localBytes === undefined && typeof srcDocHtml === "string";
  const iframeRefHolder = useRef<HTMLIFrameElement | null>(null);

  const annotateCallbacks = useMemo(
    () => ({
      onSelected: (sel: HtmlPreviewAnnotateSelection) => {
        onAnnotationSelected?.(sel, toHostScreenRect(iframeRefHolder.current, sel.rect));
      },
      onUnselected: () => onAnnotationUnselected?.(),
      onCancelled: () => onAnnotationCancelled?.(),
      onAnchored: (results: HtmlPreviewAnchorResult[]) => onAnnotationsAnchored?.(results),
      onActivated: (id: string, rect: HtmlPreviewRect) => {
        onAnnotationActivated?.(id, toHostScreenRect(iframeRefHolder.current, rect));
      },
      onTracked: (payload: HtmlPreviewTrackedPayload) => {
        const screenRect = payload.rect ? toHostScreenRect(iframeRefHolder.current, payload.rect) : null;
        onAnnotationTracked?.(payload, screenRect);
      },
    }),
    [
      onAnnotationSelected,
      onAnnotationUnselected,
      onAnnotationCancelled,
      onAnnotationsAnchored,
      onAnnotationActivated,
      onAnnotationTracked,
    ],
  );

  const {
    nonce,
    iframeRef,
    externalLinks,
    ready,
    activateDocument,
    buildFramedSrc,
    setAnnotateMode,
    showAnnotations,
    focusAnnotation,
    trackAnnotation,
    clearHtmlSelection,
  } = useHtmlPreviewBridge({
    active,
    viewportRef: stageRef,
    sandboxHtml: isLocalSandboxMode ? srcDocHtml : undefined,
    annotateCallbacks,
  });

  const setMergedIframeRef = useCallback(
    (node: HTMLIFrameElement | null) => {
      iframeRef.current = node;
      iframeRefHolder.current = node;
    },
    [iframeRef],
  );

  useEffect(() => {
    if (!controllerRef) return;
    const ctrl: HtmlPreviewAnnotationController = {
      focus: focusAnnotation,
      clearSelection: clearHtmlSelection,
    };
    controllerRef.current = ctrl;
    return () => {
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
    };
  }, [controllerRef, focusAnnotation, clearHtmlSelection]);

  const annotateEnabled = annotateMode !== undefined;
  const annotateElements = annotateMode?.elements ?? false;
  const annotateText = annotateMode?.text ?? false;

  useEffect(() => {
    if (!annotateEnabled) return;
    setAnnotateMode({ elements: annotateElements, text: annotateText });
  }, [annotateEnabled, annotateElements, annotateText, setAnnotateMode]);

  useEffect(() => {
    if (!annotationMarks) return;
    showAnnotations(annotationMarks, activeAnnotationId);
  }, [annotationMarks, activeAnnotationId, showAnnotations]);

  useEffect(() => {
    if (!annotateEnabled && trackAnnotationId === null) return;
    trackAnnotation(trackAnnotationId);
  }, [annotateEnabled, trackAnnotationId, trackAnnotation]);

  const framedSrc = useMemo(() => {
    if (previewUrl) return buildFramedSrc(previewUrl);
    if (isLocalSandboxMode) return buildFramedSrc("/artifact-sandbox.html");
    return undefined;
  }, [buildFramedSrc, isLocalSandboxMode, previewUrl]);
  const srcDoc = useMemo(() => {
    if (localBytes === undefined) return undefined;
    // srcDoc has no response headers or query string. Install our restrictions and
    // geometry/annotation reporter before any attachment markup, inside the same opaque sandbox.
    const policy = `<meta http-equiv="Content-Security-Policy" content="${buildHtmlPreviewCsp(true)}">`;
    const bridge = htmlPreviewBridgeScript({ nonce, parentOrigin: window.location.origin });
    return "<!doctype html>" + policy + bridge + new TextDecoder().decode(localBytes);
  }, [localBytes, nonce]);

  const handleLoad = useCallback(() => {
    if (!isLocalSandboxMode) {
      activateDocument();
    }
    dismissFailedLink();
    lastAttemptAtRef.current = Number.NEGATIVE_INFINITY;
  }, [activateDocument, dismissFailedLink, isLocalSandboxMode]);

  const suppressHotspots = Boolean(annotateMode?.elements);

  const hotspots = useMemo(() => {
    if (!active || !ready || suppressHotspots) return [];
    return externalLinks.flatMap((candidate, linkIdx) => {
      const validated = validateHtmlPreviewExternalLink(candidate.href);
      if (!validated.ok) return [];
      return candidate.rects.map((rect, rectIdx) => ({
        key: `${linkIdx}:${rectIdx}:${validated.link.href}`,
        link: validated.link,
        text: candidate.text,
        rect,
      }));
    });
  }, [active, ready, suppressHotspots, externalLinks]);

  const handleHotspotClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, link: ValidatedExternalLink) => {
      if (!isDesktopClient()) return;
      event.preventDefault();
      const now = performance.now();
      if (now - lastAttemptAtRef.current < HTML_PREVIEW_EXTERNAL_LINK_COOLDOWN_MS) return;
      lastAttemptAtRef.current = now;
      setCopiedLink(false);
      void openDesktopWebLink(link.href, { forceExternal: event.metaKey || event.ctrlKey }).catch(() =>
        setFailedExternalLink(link),
      );
    },
    [],
  );

  const handleCopyFailedLink = useCallback(async () => {
    if (!failedExternalLink) return;
    if (await copyText(failedExternalLink.href)) {
      setCopiedLink(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedLink(false), 1800);
    }
  }, [failedExternalLink]);

  return (
    <div
      ref={stageRef}
      className="chat-file-preview-html-stage"
      hidden={!active}
    >
      {/* Threat model: any human or agent can upload untrusted HTML. Allow scripts for
          interactive charts/reports, but omit allow-same-origin/top-navigation/forms/popups
          so the document executes in an opaque origin isolated from IM auth & DOM. */}
      <iframe
        ref={setMergedIframeRef}
        src={framedSrc}
        srcDoc={srcDoc}
        title={zh ? `HTML 预览：${fileName}` : `HTML preview: ${fileName}`}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className={`chat-file-preview-html-frame${!ready ? " is-preparing" : ""}`}
        onLoad={handleLoad}
      />

      {active && !ready && (
        <div className="chat-file-preview-html-loading" role="status">
          <span className="chat-composer-attachment-spinner" aria-hidden="true" />
          <span>{zh ? "正在准备预览…" : "Preparing preview…"}</span>
        </div>
      )}

      {active && ready && hotspots.length > 0 && (
        <div
          className="chat-file-preview-html-hotspots"
          data-testid="html-preview-external-link-hotspots"
        >
          {hotspots.map(({ key, link, text, rect }) => (
            <a
              key={key}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="chat-file-preview-html-hotspot"
              style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              title={link.href}
              data-external-href={link.href}
              aria-label={
                zh
                  ? `打开外部链接 ${text || link.hostname}`
                  : `Open external link ${text || link.hostname}`
              }
              onClick={event => handleHotspotClick(event, link)}
            />
          ))}
        </div>
      )}

      {active && failedExternalLink && (
        <div
          className="chat-file-preview-html-fallback"
          role="status"
          aria-live="polite"
          data-testid="html-preview-external-link-fallback"
        >
          <div className="chat-file-preview-html-fallback-meta">
            <div className="chat-file-preview-html-fallback-title">
              {zh ? "未能自动打开外部链接，可复制地址前往" : "Could not open external link automatically. Copy the URL to open it."}
            </div>
            <div className="chat-file-preview-html-fallback-host" title={failedExternalLink.hostname}>
              {failedExternalLink.hostname}
            </div>
            <div className="chat-file-preview-html-fallback-url" title={failedExternalLink.href}>
              {failedExternalLink.href}
            </div>
          </div>
          <div className="chat-file-preview-html-fallback-actions">
            <button
              type="button"
              className="chat-file-preview-btn chat-file-preview-btn--primary"
              onClick={() => void handleCopyFailedLink()}
            >
              {copiedLink ? <Check size={14} strokeWidth={2} /> : <Copy size={14} strokeWidth={1.85} />}
              <span>{copiedLink ? (zh ? "已复制" : "Copied") : (zh ? "复制链接" : "Copy link")}</span>
            </button>
            <button
              type="button"
              className="chat-file-preview-close"
              aria-label={zh ? "关闭链接提示" : "Dismiss link prompt"}
              onClick={dismissFailedLink}
            >
              <X size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
