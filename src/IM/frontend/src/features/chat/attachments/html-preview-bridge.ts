import { htmlPreviewBridgeMarker } from "@nano/product-contracts/window-bridge";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { openDesktopExternal } from "../../../desktop/desktop-api";
import { getDesktopImOrigin, isDesktopClient } from "../../../desktop/desktop-context";
import { isCurrentImOrigin } from "../../navigation/in-app-im-link";

export interface HtmlPreviewRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HtmlPreviewExternalLinkCandidate {
  href: string;
  text: string;
  rects: HtmlPreviewRect[];
}

export interface ValidatedExternalLink {
  href: string;
  hostname: string;
}

export type ExternalLinkValidationResult =
  | { ok: true; link: ValidatedExternalLink }
  | { ok: false; reason: string };

export const HTML_PREVIEW_MAX_EXTERNAL_LINKS = 64;
export const HTML_PREVIEW_MAX_EXTERNAL_LINK_RECTS = 8;
export const HTML_PREVIEW_EXTERNAL_LINK_MAX_LENGTH = 4097;
export const HTML_PREVIEW_EXTERNAL_LINK_COOLDOWN_MS = 250;
export const HTML_PREVIEW_READY_FALLBACK_MS = 1200;

function createNonce(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `nonce-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function sanitizeLabel(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return Array.from(value.slice(0, maxLength))
    .map(ch => {
      const code = ch.codePointAt(0) ?? 0;
      return code < 32 || code === 127 ? " " : ch;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

const ASCII_CONTROL_RE = /[\x00-\x1f\x7f]/;

/** Validate an external link reported by an untrusted HTML preview document.
 *
 * Uses `new URL(href)` without a base URL so relative links can never resolve onto the
 * tokenized preview endpoint. Allows only `https:` / `http:` external origins without
 * embedded credentials or control characters, rejecting current IM origins.
 */
export function validateHtmlPreviewExternalLink(
  rawHref: unknown,
  currentHref = window.location.href,
  desktopImOrigin = getDesktopImOrigin(),
): ExternalLinkValidationResult {
  if (typeof rawHref !== "string") return { ok: false, reason: "invalid_url" };
  const href = rawHref.trim();
  if (!href) return { ok: false, reason: "invalid_url" };
  if (ASCII_CONTROL_RE.test(href)) return { ok: false, reason: "control_chars" };
  if (href.length > HTML_PREVIEW_EXTERNAL_LINK_MAX_LENGTH) return { ok: false, reason: "url_too_long" };

  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "unsupported_protocol" };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "credentials" };
  }
  if (isCurrentImOrigin(url, currentHref, desktopImOrigin)) {
    return { ok: false, reason: "internal_origin" };
  }

  return {
    ok: true,
    link: {
      href: url.href,
      hostname: url.hostname.toLowerCase(),
    },
  };
}

/** Parse and clamp untrusted link rects from an HTML preview bridge message. */
export function parseHtmlPreviewExternalLinks(
  value: unknown,
  viewportWidth: number,
  viewportHeight: number,
): HtmlPreviewExternalLinkCandidate[] | null {
  if (!Array.isArray(value)) return null;
  const maxW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 4096;
  const maxH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 4096;
  const links: HtmlPreviewExternalLinkCandidate[] = [];

  for (const raw of value.slice(0, HTML_PREVIEW_MAX_EXTERNAL_LINKS)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.href !== "string") continue;
    const href = item.href.trim();
    if (!href || href.length > HTML_PREVIEW_EXTERNAL_LINK_MAX_LENGTH || ASCII_CONTROL_RE.test(href)) continue;
    if (!Array.isArray(item.rects)) continue;
    const rects: HtmlPreviewRect[] = [];
    for (const rawRect of item.rects.slice(0, HTML_PREVIEW_MAX_EXTERNAL_LINK_RECTS)) {
      if (!rawRect || typeof rawRect !== "object") continue;
      const candidate = rawRect as Record<string, unknown>;
      if (
        typeof candidate.x !== "number" ||
        typeof candidate.y !== "number" ||
        typeof candidate.w !== "number" ||
        typeof candidate.h !== "number" ||
        !Number.isFinite(candidate.x) ||
        !Number.isFinite(candidate.y) ||
        !Number.isFinite(candidate.w) ||
        !Number.isFinite(candidate.h)
      ) {
        continue;
      }
      if (candidate.w <= 0 || candidate.h <= 0) continue;
      const x1 = Math.max(0, Math.min(candidate.x, maxW));
      const y1 = Math.max(0, Math.min(candidate.y, maxH));
      const x2 = Math.max(0, Math.min(candidate.x + candidate.w, maxW));
      const y2 = Math.max(0, Math.min(candidate.y + candidate.h, maxH));
      const w = x2 - x1;
      const h = y2 - y1;
      if (w >= 1 && h >= 1) {
        rects.push({ x: x1, y: y1, w, h });
      }
    }
    if (rects.length > 0) {
      links.push({
        href,
        text: sanitizeLabel(item.text, 200),
        rects,
      });
    }
  }
  return links;
}

/** Open a validated external link on Desktop (system browser) or Web (noopener new tab). */
export function openHtmlPreviewExternalLink(
  link: ValidatedExternalLink,
  onFallback: (link: ValidatedExternalLink) => void,
  openWindow: (url: string, target: string, features: string) => Window | null = (u, t, f) =>
    window.open(u, t, f),
): boolean {
  if (isDesktopClient()) {
    void openDesktopExternal(link.href).catch(() => onFallback(link));
    return true;
  }
  const opened = openWindow(link.href, "_blank", "noopener,noreferrer");
  if (!opened) {
    onFallback(link);
    return false;
  }
  return true;
}

/** Parent-side hook for receiving untrusted external-link geometry from a sandboxed HTML iframe. */
export function useHtmlPreviewBridge({
  active,
  viewportRef,
}: {
  active: boolean;
  viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [nonce] = useState(createNonce);
  const activeEpochRef = useRef<string | null>(null);
  const readyTimerRef = useRef<number | null>(null);
  const loadedOnceRef = useRef(false);
  const prevActiveRef = useRef(active);
  const [linkState, setLinkState] = useState<{
    links: HtmlPreviewExternalLinkCandidate[];
    ready: boolean;
  }>({ links: [], ready: false });

  const clearReadyTimer = useCallback(() => {
    if (readyTimerRef.current !== null) {
      window.clearTimeout(readyTimerRef.current);
      readyTimerRef.current = null;
    }
  }, []);

  const activateDocument = useCallback((keepReady = false) => {
    loadedOnceRef.current = true;
    clearReadyTimer();
    const epoch = createNonce();
    activeEpochRef.current = epoch;
    setLinkState(prev => ({ links: [], ready: keepReady ? prev.ready : false }));
    iframeRef.current?.contentWindow?.postMessage(
      {
        [htmlPreviewBridgeMarker]: 1,
        nonce,
        type: "activate",
        documentEpoch: epoch,
      },
      "*",
    );
    if (!keepReady) {
      readyTimerRef.current = window.setTimeout(() => {
        readyTimerRef.current = null;
        setLinkState(prev => (prev.ready ? prev : { ...prev, ready: true }));
      }, HTML_PREVIEW_READY_FALLBACK_MS);
    }
  }, [clearReadyTimer, nonce]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      const payload = data as Record<string, unknown>;
      if (
        payload[htmlPreviewBridgeMarker] !== 1 ||
        payload.nonce !== nonce ||
        !activeEpochRef.current ||
        payload.documentEpoch !== activeEpochRef.current ||
        payload.type !== "links"
      ) {
        return;
      }
      const rect = viewportRef.current?.getBoundingClientRect();
      const vw = rect && rect.width > 0 ? rect.width : window.innerWidth;
      const vh = rect && rect.height > 0 ? rect.height : window.innerHeight;
      const parsed = parseHtmlPreviewExternalLinks(payload.links, vw, vh);
      if (!parsed) return;
      clearReadyTimer();
      setLinkState({ links: parsed, ready: true });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearReadyTimer();
    };
  }, [clearReadyTimer, nonce, viewportRef]);

  useEffect(() => {
    const becameActive = !prevActiveRef.current && active;
    prevActiveRef.current = active;
    if (becameActive && loadedOnceRef.current) {
      // Returning from hidden Source view restores container dimensions; resync link rects
      // without flickering the preparing veil on already-loaded / non-bridge documents.
      const frame = window.requestAnimationFrame(() => activateDocument(true));
      return () => window.cancelAnimationFrame(frame);
    }
  }, [active, activateDocument]);

  const buildFramedSrc = useCallback(
    (previewUrl: string) => {
      try {
        const url = new URL(previewUrl, window.location.origin);
        url.searchParams.set("bridge_nonce", nonce);
        url.searchParams.set("bridge_parent_origin", window.location.origin);
        return `${url.pathname}${url.search}`;
      } catch {
        return previewUrl;
      }
    },
    [nonce],
  );

  return {
    iframeRef,
    externalLinks: linkState.links,
    ready: linkState.ready,
    activateDocument,
    buildFramedSrc,
  };
}
