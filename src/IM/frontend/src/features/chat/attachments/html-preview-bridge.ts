import { htmlPreviewBridgeMarker } from "@nano/product-contracts/window-bridge";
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
    readyTimerRef.current = window.setTimeout(() => {
      readyTimerRef.current = null;
      setLinkState(prev => (prev.ready ? prev : { ...prev, ready: true }));
    }, HTML_PREVIEW_READY_FALLBACK_MS);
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

  const buildFramedSrcDoc = useCallback(
    (rawHtml: string) => buildSandboxedHtmlSrcDoc(rawHtml, nonce, window.location.origin),
    [nonce],
  );

  return {
    iframeRef,
    externalLinks: linkState.links,
    ready: linkState.ready,
    activateDocument,
    buildFramedSrc,
    buildFramedSrcDoc,
  };
}

const SRCDOC_META_CSP =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'">`;

function buildInlineSrcDocBridgeScript(nonce: string, parentOrigin: string): string {
  const safeNonce = JSON.stringify(nonce);
  const safeOrigin = JSON.stringify(parentOrigin);
  const safeMarker = JSON.stringify(htmlPreviewBridgeMarker);
  return `<script>(function(){
"use strict";
try{
if(window.parent===window)return;
var nonce=${safeNonce};
var parentOrigin=${safeOrigin};
if(!nonce||!parentOrigin)return;
var MARKER=${safeMarker};
var MAX_LINKS=64;
var MAX_RECTS=8;
var documentEpoch=null;
var scheduled=0;
function normText(s){return (typeof s==="string"?s:"").replace(/\\s+/g," ").trim().slice(0,200);}
function collectLinks(){
var vw=window.innerWidth||0;
var vh=window.innerHeight||0;
if(vw<=0||vh<=0)return[];
var out=[];
var anchors=document.querySelectorAll("a[href]");
for(var i=0;i<anchors.length&&out.length<MAX_LINKS;i++){
var a=anchors[i];
var raw=a.getAttribute("href");
if(!raw)continue;
var href=raw.trim();
if(!href||href.charAt(0)==="#"||href.length>4097||/[\\x00-\\x1f\\x7f]/.test(href))continue;
if(!/^https?:\\/\\//i.test(href))continue;
var style=window.getComputedStyle?window.getComputedStyle(a):null;
if(style&&(style.display==="none"||style.visibility==="hidden"||parseFloat(style.opacity||"1")===0))continue;
var rawRects=a.getClientRects?a.getClientRects():[];
var rects=[];
for(var j=0;j<rawRects.length&&rects.length<MAX_RECTS;j++){
var r=rawRects[j];
var x1=Math.max(0,r.left);
var y1=Math.max(0,r.top);
var x2=Math.min(vw,r.right);
var y2=Math.min(vh,r.bottom);
var w=x2-x1;
var h=y2-y1;
if(w>=1&&h>=1)rects.push({x:Math.round(x1*10)/10,y:Math.round(y1*10)/10,w:Math.round(w*10)/10,h:Math.round(h*10)/10});
}
if(!rects.length)continue;
out.push({href:href,text:normText(a.textContent||a.getAttribute("aria-label")||""),rects:rects});
}
return out;
}
function sendLinks(){
scheduled=0;
if(!documentEpoch)return;
var msg={nonce:nonce,documentEpoch:documentEpoch,type:"links",links:collectLinks()};
msg[MARKER]=1;
window.parent.postMessage(msg,parentOrigin);
}
function scheduleSend(){
if(!documentEpoch||scheduled)return;
scheduled=window.requestAnimationFrame?window.requestAnimationFrame(sendLinks):window.setTimeout(sendLinks,16);
}
window.addEventListener("message",function(ev){
if(ev.source!==window.parent)return;
var d=ev.data;
if(!d||typeof d!=="object"||d[MARKER]!==1||d.nonce!==nonce)return;
if(d.type==="activate"&&typeof d.documentEpoch==="string"&&d.documentEpoch){
documentEpoch=d.documentEpoch;
sendLinks();
}
});
window.addEventListener("scroll",scheduleSend,true);
window.addEventListener("resize",scheduleSend);
window.addEventListener("load",scheduleSend);
if(typeof MutationObserver==="function"){
var obs=new MutationObserver(scheduleSend);
var observeRoot=function(){if(document.documentElement)obs.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:["href","style","class","hidden"]});};
if(document.documentElement)observeRoot();else window.addEventListener("DOMContentLoaded",observeRoot);
}
}catch(_){}
})();<` + `/script>`;
}

/** Build a hardened `srcDoc` HTML document with defense-in-depth CSP and external-link reporting.
 *
 * Used strictly for local-file or inline-snippet HTML inside `<iframe sandbox="allow-scripts">`
 * where there is no server URL or `location.search`.
 */
export function buildSandboxedHtmlSrcDoc(rawHtml: string, nonce: string, parentOrigin: string): string {
  const bridge = buildInlineSrcDocBridgeScript(nonce, parentOrigin);
  const trimmed = rawHtml.trim();
  const hasDocShell = /<html[\s>]/i.test(trimmed) || /<!doctype\s+html/i.test(trimmed);
  if (!hasDocShell) {
    return `<!doctype html><html><head><meta charset="utf-8">${SRCDOC_META_CSP}${bridge}</head><body>${rawHtml}</body></html>`;
  }
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(rawHtml);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${rawHtml.slice(0, insertAt)}${SRCDOC_META_CSP}${bridge}${rawHtml.slice(insertAt)}`;
  }
  const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(rawHtml);
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${rawHtml.slice(0, insertAt)}<head>${SRCDOC_META_CSP}${bridge}</head>${rawHtml.slice(insertAt)}`;
  }
  return `${SRCDOC_META_CSP}${bridge}${rawHtml}`;
}
