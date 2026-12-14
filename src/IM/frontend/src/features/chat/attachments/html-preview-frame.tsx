import { ExternalLink, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  HTML_PREVIEW_EXTERNAL_LINK_COOLDOWN_MS,
  type ValidatedExternalLink,
  openHtmlPreviewExternalLink,
  useHtmlPreviewBridge,
  validateHtmlPreviewExternalLink,
} from "./html-preview-bridge";

export interface HtmlPreviewFrameProps {
  previewUrl: string;
  fileName: string;
  active: boolean;
  zh: boolean;
}

/** Sandboxed HTML preview iframe with parent-owned external-link hotspots and popup fallback. */
export function HtmlPreviewFrame({
  previewUrl,
  fileName,
  active,
  zh,
}: HtmlPreviewFrameProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [pendingExternalLink, setPendingExternalLink] = useState<ValidatedExternalLink | null>(null);
  const pendingRef = useRef<ValidatedExternalLink | null>(null);
  const lastAttemptAtRef = useRef(Number.NEGATIVE_INFINITY);

  const updatePendingLink = useCallback((next: ValidatedExternalLink | null) => {
    pendingRef.current = next;
    setPendingExternalLink(next);
  }, []);

  const {
    iframeRef,
    externalLinks,
    ready,
    activateDocument,
    buildFramedSrc,
  } = useHtmlPreviewBridge({ active, viewportRef: stageRef });

  const framedSrc = useMemo(() => buildFramedSrc(previewUrl), [buildFramedSrc, previewUrl]);

  const handleLoad = useCallback(() => {
    activateDocument();
    updatePendingLink(null);
    lastAttemptAtRef.current = Number.NEGATIVE_INFINITY;
  }, [activateDocument, updatePendingLink]);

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
    (link: ValidatedExternalLink) => {
      if (pendingRef.current) return;
      const now = performance.now();
      if (now - lastAttemptAtRef.current < HTML_PREVIEW_EXTERNAL_LINK_COOLDOWN_MS) return;
      lastAttemptAtRef.current = now;
      openHtmlPreviewExternalLink(link, blocked => updatePendingLink(blocked));
    },
    [updatePendingLink],
  );

  const handleFallbackOpen = useCallback(() => {
    const link = pendingRef.current;
    if (!link) return;
    if (openHtmlPreviewExternalLink(link, blocked => updatePendingLink(blocked))) {
      updatePendingLink(null);
    }
  }, [updatePendingLink]);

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
            <button
              key={key}
              type="button"
              className="chat-file-preview-html-hotspot"
              style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
              title={link.href}
              data-external-href={link.href}
              aria-label={
                zh
                  ? `打开外部链接 ${text || link.hostname}`
                  : `Open external link ${text || link.hostname}`
              }
              onClick={() => handleHotspotClick(link)}
            />
          ))}
        </div>
      )}

      {active && pendingExternalLink && (
        <div
          className="chat-file-preview-html-fallback"
          role="status"
          aria-live="polite"
          data-testid="html-preview-external-link-fallback"
        >
          <div className="chat-file-preview-html-fallback-meta">
            <div className="chat-file-preview-html-fallback-title">
              {zh ? "未能自动打开外部链接" : "Could not open external link automatically"}
            </div>
            <div className="chat-file-preview-html-fallback-host" title={pendingExternalLink.hostname}>
              {pendingExternalLink.hostname}
            </div>
            <div className="chat-file-preview-html-fallback-url" title={pendingExternalLink.href}>
              {pendingExternalLink.href}
            </div>
          </div>
          <div className="chat-file-preview-html-fallback-actions">
            <button
              type="button"
              className="chat-file-preview-btn chat-file-preview-btn--primary"
              onClick={handleFallbackOpen}
            >
              <ExternalLink size={14} strokeWidth={1.85} />
              <span>{zh ? "打开链接" : "Open link"}</span>
            </button>
            <button
              type="button"
              className="chat-file-preview-close"
              aria-label={zh ? "关闭链接提示" : "Dismiss link prompt"}
              onClick={() => updatePendingLink(null)}
            >
              <X size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
