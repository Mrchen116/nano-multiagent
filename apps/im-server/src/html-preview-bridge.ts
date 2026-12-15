import { createHmac, timingSafeEqual } from "node:crypto";
import { Transform, type TransformCallback } from "node:stream";
import { htmlPreviewBridgeMarker } from "@nano/product-contracts/window-bridge";

/** Maximum byte size eligible for inline HTML sandbox preview (10 MiB). */
export const HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;

/** Short-lived TTL for single-attachment HTML preview tokens (seconds). */
export const HTML_PREVIEW_TOKEN_TTL_SECONDS = 120;

const TOKEN_DOMAIN = "html-preview-v1:";
const HEAD_SCAN_LIMIT_BYTES = 64 * 1024;

export interface HtmlPreviewTokenClaims {
  /** Conversation identifier. */
  c: string;
  /** Attachment resource identifier. */
  r: string;
  /** Human user identifier (`users.id`). */
  sub: string;
  /** Auth session identifier (`auth_sessions.session_id`). */
  sid: string;
  /** User auth epoch (`users.auth_epoch`). */
  epoch: number;
  /** Expiry timestamp in Unix seconds. */
  exp: number;
}

/** Build the strict sandboxing CSP header for single-file HTML attachment previews.
 *
 * Defense in depth: includes `sandbox allow-scripts` so even direct navigation to the
 * preview URL executes in an opaque origin without access to IM cookies or storage.
 */
export function buildHtmlPreviewCsp(): string {
  return [
    "default-src 'none'",
    "sandbox allow-scripts",
    "script-src 'unsafe-inline' https:",
    "style-src 'unsafe-inline' https:",
    "img-src data: blob: https:",
    "font-src data: https:",
    "media-src data: blob: https:",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "worker-src 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

function signPayload(secret: string, payloadB64: string): string {
  return createHmac("sha256", secret).update(TOKEN_DOMAIN).update(payloadB64).digest("base64url");
}

function safeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Sign a short-lived, single-attachment HTML preview token bound to a live human session. */
export function signHtmlPreviewToken(secret: string, claims: HtmlPreviewTokenClaims): string {
  const payloadB64 = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = signPayload(secret, payloadB64);
  return `${payloadB64}.${signature}`;
}

/** Verify signature, expiry, and path binding of an HTML preview token. */
export function verifyHtmlPreviewToken(
  secret: string,
  token: string,
  expectedConversationId: string,
  expectedResourceId: string,
  nowSec = Math.floor(Date.now() / 1000),
): HtmlPreviewTokenClaims | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, signature] = parts;
  if (!payloadB64 || !signature) return null;
  const expectedSig = signPayload(secret, payloadB64);
  if (!safeEqualText(signature, expectedSig)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.c !== "string" ||
    typeof obj.r !== "string" ||
    typeof obj.sub !== "string" ||
    typeof obj.sid !== "string" ||
    typeof obj.epoch !== "number" ||
    typeof obj.exp !== "number" ||
    !Number.isInteger(obj.epoch) ||
    !Number.isInteger(obj.exp) ||
    !obj.c ||
    !obj.r ||
    !obj.sub ||
    !obj.sid
  ) {
    return null;
  }
  if (obj.c !== expectedConversationId || obj.r !== expectedResourceId) return null;
  if (obj.exp <= nowSec) return null;
  return {
    c: obj.c,
    r: obj.r,
    sub: obj.sub,
    sid: obj.sid,
    epoch: obj.epoch,
    exp: obj.exp,
  };
}

/** Static untrusted external-link geometry reporter injected only into html-preview responses.
 *
 * The parent treats every message from this script as hostile input, independently validates
 * all URLs and coordinate bounds, and owns all clickable hotspot elements.
 */
export const HTML_PREVIEW_BRIDGE_SCRIPT = `<script>(function(){
"use strict";
try{
if(window.parent===window)return;
var qs=new URLSearchParams(window.location.search);
var nonce=qs.get("bridge_nonce");
var rawOrigin=qs.get("bridge_parent_origin");
if(!nonce||!rawOrigin)return;
var parentOrigin="";
try{
var u=new URL(rawOrigin);
if((u.protocol==="http:"||u.protocol==="https:")&&u.origin===rawOrigin)parentOrigin=u.origin;
}catch(_){return;}
if(!parentOrigin)return;
var MARKER=${JSON.stringify(htmlPreviewBridgeMarker)};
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
})();</script>`;

const BRIDGE_BYTES = Buffer.from(HTML_PREVIEW_BRIDGE_SCRIPT, "utf8");

/** Find the byte offset of the first `<meta http-equiv="content-security-policy">` outside comments/scripts/styles. */
export function findMetaCspTagIndex(html: string): number {
  const lower = html.toLowerCase();
  let i = 0;
  const len = lower.length;
  while (i < len) {
    const lt = lower.indexOf("<", i);
    if (lt === -1) return -1;
    if (lower.startsWith("<!--", lt)) {
      const end = lower.indexOf("-->", lt + 4);
      if (end === -1) return -1;
      i = end + 3;
      continue;
    }
    if (lower.startsWith("<script", lt) && /[\s/>]/.test(lower[lt + 7] ?? "")) {
      const end = lower.indexOf("</script", lt + 7);
      if (end === -1) return -1;
      const gt = lower.indexOf(">", end + 8);
      if (gt === -1) return -1;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<style", lt) && /[\s/>]/.test(lower[lt + 6] ?? "")) {
      const end = lower.indexOf("</style", lt + 6);
      if (end === -1) return -1;
      const gt = lower.indexOf(">", end + 7);
      if (gt === -1) return -1;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<meta", lt) && /[\s/>]/.test(lower[lt + 5] ?? "")) {
      let quote: string | null = null;
      let j = lt + 5;
      while (j < len) {
        const ch = lower[j]!;
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        j += 1;
      }
      if (j >= len) return -1;
      const tag = lower.slice(lt, j + 1);
      if (/http-equiv\s*=\s*(?:"content-security-policy"|'content-security-policy'|content-security-policy(?=[\s/>]))/.test(tag)) {
        return lt;
      }
      i = j + 1;
      continue;
    }
    i = lt + 1;
  }
  return -1;
}

/** Stream transform that injects the external-link bridge into HTML preview streams.
 *
 * Skips injection on UTF-16 BOM streams to avoid corrupting encoding. When a document
 * declares `<meta http-equiv="Content-Security-Policy">`, inserts before the first such tag
 * so the bridge loads while the document's own policy governs all subsequent bytes.
 */
export function createHtmlPreviewBridgeTransform(): Transform {
  let state: "scanning" | "passthrough" | "injected" | "skip_utf16" = "scanning";
  let buffered: Buffer = Buffer.alloc(0);

  return new Transform({
    transform(chunk: Buffer | string, _encoding: BufferEncoding, callback: TransformCallback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (state !== "scanning") {
        this.push(bytes);
        callback();
        return;
      }
      buffered = buffered.length === 0 ? bytes : Buffer.concat([buffered, bytes]);
      if (buffered.length >= 2) {
        const b0 = buffered[0]!;
        const b1 = buffered[1]!;
        if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff)) {
          state = "skip_utf16";
          this.push(buffered);
          buffered = Buffer.alloc(0);
          callback();
          return;
        }
      }
      const text = buffered.toString("latin1");
      const metaIdx = findMetaCspTagIndex(text);
      if (metaIdx !== -1) {
        state = "injected";
        if (metaIdx > 0) this.push(buffered.subarray(0, metaIdx));
        this.push(BRIDGE_BYTES);
        this.push(buffered.subarray(metaIdx));
        buffered = Buffer.alloc(0);
        callback();
        return;
      }
      if (buffered.length >= HEAD_SCAN_LIMIT_BYTES) {
        state = "passthrough";
        this.push(buffered);
        buffered = Buffer.alloc(0);
      }
      callback();
    },
    flush(callback: TransformCallback) {
      if (state === "scanning") {
        if (buffered.length > 0) {
          const text = buffered.toString("latin1");
          const metaIdx = findMetaCspTagIndex(text);
          if (metaIdx !== -1) {
            if (metaIdx > 0) this.push(buffered.subarray(0, metaIdx));
            this.push(BRIDGE_BYTES);
            this.push(buffered.subarray(metaIdx));
          } else {
            this.push(buffered);
            this.push(BRIDGE_BYTES);
          }
          buffered = Buffer.alloc(0);
        } else {
          this.push(BRIDGE_BYTES);
        }
      } else if (state === "passthrough") {
        this.push(BRIDGE_BYTES);
      }
      callback();
    },
  });
}
