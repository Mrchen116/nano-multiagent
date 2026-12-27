import {
  htmlPreviewBridgeMarker,
  htmlPreviewBridgeScript,
} from "@nano/product-contracts/window-bridge";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { getDesktopImOrigin } from "../../../desktop/desktop-context";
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

export interface HtmlPreviewAnnotateMode {
  elements: boolean;
  text: boolean;
}

export interface HtmlPreviewAnnotateMark {
  id: string;
  index: number;
  variant: "posted" | "draft" | "active-draft";
  target_kind: "element" | "text";
  css_selector?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  text_start?: number;
  text_end?: number;
  label?: string;
}

export interface HtmlPreviewAnnotateSelection {
  target_kind: "element" | "text";
  css_selector?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  text_start?: number;
  text_end?: number;
  label?: string;
  headings?: string[];
  region?: string;
  rect: HtmlPreviewRect;
  inView: boolean;
}

export interface HtmlPreviewAnchorResult {
  id: string;
  state: "attached" | "orphaned";
  rect?: HtmlPreviewRect;
  inView?: boolean;
}

export interface HtmlPreviewTrackedPayload {
  id?: string;
  selection?: boolean;
  state: "attached" | "orphaned";
  rect?: HtmlPreviewRect;
  inView: boolean;
}

export interface HtmlPreviewFocusPayload {
  id?: string;
  target_kind?: "element" | "text";
  css_selector?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  text_start?: number;
  text_end?: number;
}

export interface HtmlPreviewAnnotateCallbacks {
  onSelected?(selection: HtmlPreviewAnnotateSelection): void;
  onUnselected?(): void;
  onCancelled?(): void;
  onAnchored?(results: HtmlPreviewAnchorResult[]): void;
  onActivated?(id: string, rect: HtmlPreviewRect): void;
  onTracked?(payload: HtmlPreviewTrackedPayload): void;
}

export const HTML_PREVIEW_MAX_EXTERNAL_LINKS = 64;
export const HTML_PREVIEW_MAX_EXTERNAL_LINK_RECTS = 8;
export const HTML_PREVIEW_EXTERNAL_LINK_MAX_LENGTH = 4097;
export const HTML_PREVIEW_EXTERNAL_LINK_COOLDOWN_MS = 250;
export const HTML_PREVIEW_READY_FALLBACK_MS = 1200;

const MAX_HTML_MARKS = 200;
const MAX_HTML_SELECTOR = 600;
const MAX_HTML_QUOTE = 400;
const MAX_HTML_CTX = 64;
const MAX_HTML_LABEL = 120;
const MAX_HTML_HEADING = 80;
const MAX_HTML_HEADINGS = 3;
const MAX_HTML_REGION = 80;
const MAX_HTML_OFFSET = 50_000_000;

function createNonce(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `nonce-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function stripInvisible(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "");
}

function sanitizeLabel(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return stripInvisible(value.slice(0, maxLength * 2))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function sanitizeContext(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = stripInvisible(value);
  if (!cleaned) return undefined;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

function sanitizeSelector(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = stripInvisible(value).trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_HTML_SELECTOR ? cleaned.slice(0, MAX_HTML_SELECTOR) : cleaned;
}

function parseClampedRect(
  raw: unknown,
  maxW: number,
  maxH: number,
  allowOutside = false,
): HtmlPreviewRect | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.x !== "number" ||
    typeof r.y !== "number" ||
    typeof r.w !== "number" ||
    typeof r.h !== "number" ||
    !Number.isFinite(r.x) ||
    !Number.isFinite(r.y) ||
    !Number.isFinite(r.w) ||
    !Number.isFinite(r.h) ||
    r.w <= 0 ||
    r.h <= 0
  ) {
    return null;
  }
  if (allowOutside) {
    const x = Math.max(-maxW * 2, Math.min(maxW * 3, r.x));
    const y = Math.max(-maxH * 2, Math.min(maxH * 3, r.y));
    const w = Math.max(1, Math.min(maxW, r.w));
    const h = Math.max(1, Math.min(maxH, r.h));
    return { x, y, w, h };
  }
  const x1 = Math.max(0, Math.min(r.x, maxW));
  const y1 = Math.max(0, Math.min(r.y, maxH));
  const x2 = Math.max(0, Math.min(r.x + r.w, maxW));
  const y2 = Math.max(0, Math.min(r.y + r.h, maxH));
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < 1 || h < 1) return null;
  return { x: x1, y: y1, w, h };
}

function parseTextOffsets(
  rawStart: unknown,
  rawEnd: unknown,
): { text_start?: number; text_end?: number } {
  if (
    typeof rawStart === "number" &&
    typeof rawEnd === "number" &&
    Number.isInteger(rawStart) &&
    Number.isInteger(rawEnd) &&
    rawStart >= 0 &&
    rawEnd >= rawStart &&
    rawEnd <= MAX_HTML_OFFSET
  ) {
    return { text_start: rawStart, text_end: rawEnd };
  }
  return {};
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
      const clamped = parseClampedRect(rawRect, maxW, maxH, false);
      if (clamped) rects.push(clamped);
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

/** Parent-side hook for external-link hotspots & sandboxed DOM annotation messaging. */
export function useHtmlPreviewBridge({
  active,
  viewportRef,
  sandboxHtml,
  annotateCallbacks,
}: {
  active: boolean;
  viewportRef: RefObject<HTMLDivElement | null>;
  sandboxHtml?: string;
  annotateCallbacks?: HtmlPreviewAnnotateCallbacks;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [nonce] = useState(createNonce);
  const activeEpochRef = useRef<string | null>(null);
  const readyTimerRef = useRef<number | null>(null);
  const loadedOnceRef = useRef(false);
  const prevActiveRef = useRef(active);
  const callbacksRef = useRef<HtmlPreviewAnnotateCallbacks | undefined>(annotateCallbacks);
  callbacksRef.current = annotateCallbacks;

  // Replay buffers: re-applied immediately whenever activateDocument() mints a new epoch.
  const lastModeRef = useRef<HtmlPreviewAnnotateMode | null>(null);
  const lastShowRef = useRef<{ marks: readonly HtmlPreviewAnnotateMark[]; activeId?: string | null } | null>(null);
  const lastTrackRef = useRef<{ id: string | null; selection?: boolean } | null>(null);

  const sandboxHtmlRef = useRef<string | undefined>(undefined);
  sandboxHtmlRef.current =
    typeof sandboxHtml === "string"
      ? buildSandboxedHtmlSrcDoc(sandboxHtml, nonce, window.location.origin)
      : undefined;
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

  const postAnnotateMode = useCallback(
    (mode: HtmlPreviewAnnotateMode, epochOverride?: string | null) => {
      lastModeRef.current = mode;
      const frameWindow = iframeRef.current?.contentWindow;
      const epoch = epochOverride ?? activeEpochRef.current;
      if (!frameWindow || !epoch) return;
      frameWindow.postMessage(
        {
          [htmlPreviewBridgeMarker]: 1,
          nonce,
          documentEpoch: epoch,
          type: "annotate-mode",
          elements: mode.elements,
          text: mode.text,
        },
        "*",
      );
    },
    [nonce],
  );

  const postAnnotateShow = useCallback(
    (
      marks: readonly HtmlPreviewAnnotateMark[],
      activeId?: string | null,
      epochOverride?: string | null,
    ) => {
      const capped = marks.slice(0, MAX_HTML_MARKS);
      lastShowRef.current = { marks: capped, activeId: activeId ?? null };
      const frameWindow = iframeRef.current?.contentWindow;
      const epoch = epochOverride ?? activeEpochRef.current;
      if (!frameWindow || !epoch) return;
      frameWindow.postMessage(
        {
          [htmlPreviewBridgeMarker]: 1,
          nonce,
          documentEpoch: epoch,
          type: "annotate-show",
          marks: capped,
          activeId: activeId ?? null,
        },
        "*",
      );
    },
    [nonce],
  );

  const postAnnotateFocus = useCallback(
    (payload: HtmlPreviewFocusPayload) => {
      const frameWindow = iframeRef.current?.contentWindow;
      const epoch = activeEpochRef.current;
      if (!frameWindow || !epoch) return;
      frameWindow.postMessage(
        {
          [htmlPreviewBridgeMarker]: 1,
          nonce,
          documentEpoch: epoch,
          type: "annotate-focus",
          ...(payload.id ? { id: payload.id } : {}),
          ...(payload.target_kind ? { target_kind: payload.target_kind } : {}),
          ...(payload.css_selector ? { css_selector: payload.css_selector } : {}),
          ...(payload.quote ? { quote: payload.quote } : {}),
          ...(payload.prefix ? { prefix: payload.prefix } : {}),
          ...(payload.suffix ? { suffix: payload.suffix } : {}),
          ...(payload.text_start !== undefined ? { text_start: payload.text_start } : {}),
          ...(payload.text_end !== undefined ? { text_end: payload.text_end } : {}),
        },
        "*",
      );
    },
    [nonce],
  );

  const postAnnotateTrack = useCallback(
    (id: string | null, selection?: boolean, epochOverride?: string | null) => {
      lastTrackRef.current = { id, selection };
      const frameWindow = iframeRef.current?.contentWindow;
      const epoch = epochOverride ?? activeEpochRef.current;
      if (!frameWindow || !epoch) return;
      frameWindow.postMessage(
        {
          [htmlPreviewBridgeMarker]: 1,
          nonce,
          documentEpoch: epoch,
          type: "annotate-track",
          id,
          ...(selection !== undefined ? { selection } : {}),
        },
        "*",
      );
    },
    [nonce],
  );

  const postAnnotateClearSelection = useCallback(() => {
    const frameWindow = iframeRef.current?.contentWindow;
    const epoch = activeEpochRef.current;
    if (!frameWindow || !epoch) return;
    frameWindow.postMessage(
      {
        [htmlPreviewBridgeMarker]: 1,
        nonce,
        documentEpoch: epoch,
        type: "annotate-clear-selection",
      },
      "*",
    );
  }, [nonce]);

  const activateDocument = useCallback(
    (keepReady = false) => {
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
      if (lastModeRef.current) {
        postAnnotateMode(lastModeRef.current, epoch);
      }
      if (lastShowRef.current) {
        postAnnotateShow(lastShowRef.current.marks, lastShowRef.current.activeId, epoch);
      }
      if (lastTrackRef.current) {
        postAnnotateTrack(lastTrackRef.current.id, lastTrackRef.current.selection, epoch);
      }
      readyTimerRef.current = window.setTimeout(() => {
        readyTimerRef.current = null;
        setLinkState(prev => (prev.ready ? prev : { ...prev, ready: true }));
      }, HTML_PREVIEW_READY_FALLBACK_MS);
    },
    [clearReadyTimer, nonce, postAnnotateMode, postAnnotateShow, postAnnotateTrack],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      const payload = data as Record<string, unknown>;
      if (payload.nonce === nonce && payload.type === "crewden:sandbox-ready") {
        const prepared = sandboxHtmlRef.current;
        if (typeof prepared === "string") {
          frameWindow.postMessage(
            { type: "crewden:sandbox-render", nonce, html: prepared },
            "*",
          );
        }
        return;
      }
      if (payload.nonce === nonce && payload.type === "crewden:sandbox-written") {
        activateDocument();
        return;
      }
      if (
        payload[htmlPreviewBridgeMarker] !== 1 ||
        payload.nonce !== nonce ||
        !activeEpochRef.current ||
        payload.documentEpoch !== activeEpochRef.current
      ) {
        return;
      }

      const rect = viewportRef.current?.getBoundingClientRect();
      const vw = rect && rect.width > 0 ? rect.width : window.innerWidth;
      const vh = rect && rect.height > 0 ? rect.height : window.innerHeight;

      if (payload.type === "links") {
        const parsed = parseHtmlPreviewExternalLinks(payload.links, vw, vh);
        if (!parsed) return;
        clearReadyTimer();
        setLinkState({ links: parsed, ready: true });
        return;
      }
      if (payload.type === "annotate-selected") {
        const targetKind = payload.target_kind === "element" || payload.target_kind === "text" ? payload.target_kind : null;
        const clampedRect = parseClampedRect(payload.rect, vw, vh, true);
        if (!targetKind || !clampedRect) return;
        const css_selector = sanitizeSelector(payload.css_selector);
        const quote = sanitizeLabel(payload.quote, MAX_HTML_QUOTE) || undefined;
        if (!css_selector && !quote) return;
        const prefix = sanitizeContext(payload.prefix, MAX_HTML_CTX);
        const suffix = sanitizeContext(payload.suffix, MAX_HTML_CTX);
        const label = sanitizeLabel(payload.label, MAX_HTML_LABEL) || undefined;
        const rawHeadings = Array.isArray(payload.headings)
          ? payload.headings
              .slice(0, MAX_HTML_HEADINGS * 4)
              .map(h => sanitizeLabel(h, MAX_HTML_HEADING))
              .filter(Boolean)
              .slice(0, MAX_HTML_HEADINGS)
          : [];
        const headings = rawHeadings.length > 0 ? rawHeadings : undefined;
        const region = sanitizeLabel(payload.region, MAX_HTML_REGION) || undefined;
        const offsets = parseTextOffsets(payload.text_start, payload.text_end);
        callbacksRef.current?.onSelected?.({
          target_kind: targetKind,
          ...(css_selector ? { css_selector } : {}),
          ...(quote ? { quote } : {}),
          ...(prefix ? { prefix } : {}),
          ...(suffix ? { suffix } : {}),
          ...offsets,
          ...(label ? { label } : {}),
          ...(headings ? { headings } : {}),
          ...(region ? { region } : {}),
          rect: clampedRect,
          inView: payload.inView !== false,
        });
        return;
      }
      if (payload.type === "annotate-unselected") {
        callbacksRef.current?.onUnselected?.();
        return;
      }
      if (payload.type === "annotate-cancelled") {
        callbacksRef.current?.onCancelled?.();
        return;
      }
      if (payload.type === "annotate-anchored") {
        if (!Array.isArray(payload.results)) return;
        const parsed: HtmlPreviewAnchorResult[] = [];
        for (const raw of payload.results.slice(0, MAX_HTML_MARKS)) {
          if (!raw || typeof raw !== "object") continue;
          const item = raw as Record<string, unknown>;
          if (typeof item.id !== "string" || !item.id) continue;
          const state = item.state === "attached" || item.state === "orphaned" ? item.state : null;
          if (!state) continue;
          const r = parseClampedRect(item.rect, vw, vh, true) ?? undefined;
          parsed.push({
            id: item.id,
            state,
            ...(r ? { rect: r } : {}),
            ...(typeof item.inView === "boolean" ? { inView: item.inView } : {}),
          });
        }
        callbacksRef.current?.onAnchored?.(parsed);
        return;
      }
      if (payload.type === "annotate-activated") {
        if (typeof payload.id !== "string" || !payload.id) return;
        const clampedRect = parseClampedRect(payload.rect, vw, vh, true);
        if (!clampedRect) return;
        callbacksRef.current?.onActivated?.(payload.id, clampedRect);
        return;
      }
      if (payload.type === "annotate-tracked") {
        const state = payload.state === "attached" || payload.state === "orphaned" ? payload.state : null;
        if (!state) return;
        const r = parseClampedRect(payload.rect, vw, vh, true) ?? undefined;
        callbacksRef.current?.onTracked?.({
          ...(typeof payload.id === "string" ? { id: payload.id } : {}),
          ...(typeof payload.selection === "boolean" ? { selection: payload.selection } : {}),
          state,
          ...(r ? { rect: r } : {}),
          inView: payload.inView === true,
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearReadyTimer();
    };
  }, [activateDocument, clearReadyTimer, nonce, viewportRef]);

  useEffect(() => {
    const becameActive = !prevActiveRef.current && active;
    prevActiveRef.current = active;
    if (becameActive && loadedOnceRef.current) {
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

  const buildFramedSrcDoc = useCallback(
    (rawHtml: string) => buildSandboxedHtmlSrcDoc(rawHtml, nonce, window.location.origin),
    [nonce],
  );

  return {
    nonce,
    iframeRef,
    externalLinks: linkState.links,
    ready: linkState.ready,
    activateDocument,
    buildFramedSrc,
    buildFramedSrcDoc,
    setAnnotateMode: postAnnotateMode,
    showAnnotations: postAnnotateShow,
    focusAnnotation: postAnnotateFocus,
    trackAnnotation: postAnnotateTrack,
    clearHtmlSelection: postAnnotateClearSelection,
  };
}

const SRCDOC_META_CSP =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'">`;

function findTagEndOutsideComments(
  rawHtml: string,
  tagName: "head" | "html",
): number | null {
  const lower = rawHtml.toLowerCase();
  const len = lower.length;
  const openToken = `<${tagName}`;
  const openLen = openToken.length;
  let i = 0;

  while (i < len) {
    const lt = lower.indexOf("<", i);
    if (lt < 0) return null;
    if (lower.startsWith("<!--", lt)) {
      const end = lower.indexOf("-->", lt + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    if (lower.startsWith("<script", lt) && /[\s/>]/.test(lower[lt + 7] ?? "")) {
      const end = lower.indexOf("</script", lt + 7);
      if (end < 0) return null;
      const gt = lower.indexOf(">", end + 8);
      if (gt < 0) return null;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<style", lt) && /[\s/>]/.test(lower[lt + 6] ?? "")) {
      const end = lower.indexOf("</style", lt + 6);
      if (end < 0) return null;
      const gt = lower.indexOf(">", end + 7);
      if (gt < 0) return null;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith(openToken, lt) && /[\s/>]/.test(lower[lt + openLen] ?? "")) {
      let quote: string | null = null;
      let j = lt + openLen;
      while (j < len) {
        const ch = lower[j]!;
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          return j + 1;
        }
        j += 1;
      }
      return null;
    }
    i = lt + 1;
  }
  return null;
}

/** Build a hardened HTML document with defense-in-depth CSP and single-source bridge script.
 *
 * Used strictly for local-file or inline-snippet HTML rendered inside `/artifact-sandbox.html`
 * with `<iframe sandbox="allow-scripts">` (opaque origin + HTTP sandbox CSP).
 */
export function buildSandboxedHtmlSrcDoc(rawHtml: string, nonce: string, parentOrigin: string): string {
  const bridge = htmlPreviewBridgeScript({ nonce, parentOrigin });
  const headEnd = findTagEndOutsideComments(rawHtml, "head");
  if (headEnd !== null) {
    return `${rawHtml.slice(0, headEnd)}${SRCDOC_META_CSP}${bridge}${rawHtml.slice(headEnd)}`;
  }
  const htmlEnd = findTagEndOutsideComments(rawHtml, "html");
  if (htmlEnd !== null) {
    return `${rawHtml.slice(0, htmlEnd)}<head>${SRCDOC_META_CSP}${bridge}</head>${rawHtml.slice(htmlEnd)}`;
  }
  const trimmed = rawHtml.trim();
  if (/^<!doctype\s+html/i.test(trimmed)) {
    const gt = rawHtml.indexOf(">");
    if (gt >= 0) {
      return `${rawHtml.slice(0, gt + 1)}${SRCDOC_META_CSP}${bridge}${rawHtml.slice(gt + 1)}`;
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8">${SRCDOC_META_CSP}${bridge}</head><body>${rawHtml}</body></html>`;
}
