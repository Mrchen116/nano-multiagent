import { buildHtmlPreviewCsp, htmlPreviewBridgeScript } from "@nano/product-contracts/window-bridge";
import { Check, Copy, X } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openDesktopWebLink } from "../../../desktop/desktop-link-router";
import { isDesktopClient } from "../../../desktop/desktop-context";
import {
  HTML_PREVIEW_EXTERNAL_LINK_COOLDOWN_MS,
  type ValidatedExternalLink,
  useHtmlPreviewBridge,
  validateHtmlPreviewExternalLink,
} from "./html-preview-bridge";

export interface HtmlPreviewFrameProps {
  previewUrl?: string;
  srcDocHtml?: string;
  localBytes?: ArrayBuffer;
  fileName: string;
  active: boolean;
  zh: boolean;
  describeRegionRef?: React.MutableRefObject<
    ((x: number, y: number, w: number, h: number) => Promise<string | undefined>) | null
  >;
}

/** Sandboxed HTML preview iframe with parent-owned native external-link hotspots. */
export function HtmlPreviewFrame({
  previewUrl,
  srcDocHtml,
  localBytes,
  fileName,
  active,
  zh,
  describeRegionRef,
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
  const {
    nonce,
    iframeRef,
    externalLinks,
    ready,
    activateDocument,
    buildFramedSrc,
    describeRegion,
  } = useHtmlPreviewBridge({
    active,
    viewportRef: stageRef,
    sandboxHtml: isLocalSandboxMode ? srcDocHtml : undefined,
  });

  useEffect(() => {
    if (!describeRegionRef) return;
    describeRegionRef.current = describeRegion;
    return () => {
      if (describeRegionRef.current === describeRegion) {
        describeRegionRef.current = null;
      }
    };
  }, [describeRegion, describeRegionRef]);

  const framedSrc = useMemo(() => {
    if (previewUrl) return buildFramedSrc(previewUrl);
    if (isLocalSandboxMode) return buildFramedSrc("/artifact-sandbox.html");
    return undefined;
  }, [buildFramedSrc, isLocalSandboxMode, previewUrl]);
  const srcDoc = useMemo(() => {
    if (localBytes === undefined) return undefined;
    // srcDoc has no response headers or query string. Install our restrictions and
    // geometry reporter before any attachment markup, inside the same opaque sandbox.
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

  const hotspots = useMemo(() => {
    if (!active || !ready) return [];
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
  }, [active, ready, externalLinks]);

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
    try {
      await navigator.clipboard.writeText(failedExternalLink.href);
      setCopiedLink(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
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
        ref={iframeRef}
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
