import { createHmac, timingSafeEqual } from "node:crypto";
import { Transform, type TransformCallback } from "node:stream";
import { htmlPreviewBridgeScript } from "@nano/product-contracts/window-bridge";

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

export { buildHtmlPreviewCsp } from "@nano/product-contracts/window-bridge";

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

export const HTML_PREVIEW_BRIDGE_SCRIPT = htmlPreviewBridgeScript();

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

function scanTagEnd(lower: string, startAfterTagName: number): number {
  let quote: string | null = null;
  let j = startAfterTagName;
  while (j < lower.length) {
    const ch = lower[j]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return j;
    }
    j += 1;
  }
  return -1;
}

/** Find the earliest safe byte offset to inject the HTML preview bridge before document scripts and meta CSP.
 *
 * Precedes the first `<meta http-equiv="content-security-policy">` and the first `<script>`
 * (whichever comes first), or falls back to `</head>`, `<body`, or the end of `<head>`/`<html>`/`<!doctype>`.
 * Returns `-1` when scanning is still open for more head bytes; `atEof=true` resolves a final offset.
 */
export function findEarlyBridgeInsertIndex(html: string, atEof = false): number {
  const lower = html.toLowerCase();
  const len = lower.length;
  // Preserve leading UTF-8 BOM bytes (0xEF 0xBB 0xBF decoded via latin1).
  const bomOffset = lower.startsWith("\xef\xbb\xbf") ? 3 : 0;
  let i = bomOffset;
  let fallbackAfterHeadTag = -1;
  while (i < len) {
    const lt = lower.indexOf("<", i);
    if (lt === -1) break;
    if (lower.startsWith("<!--", lt)) {
      const end = lower.indexOf("-->", lt + 4);
      if (end === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      i = end + 3;
      continue;
    }
    if (lower.startsWith("<!doctype", lt)) {
      const gt = scanTagEnd(lower, lt + 9);
      if (gt === -1) return atEof ? bomOffset : -1;
      if (fallbackAfterHeadTag === -1) fallbackAfterHeadTag = gt + 1;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<html", lt) && /[\s/>]/.test(lower[lt + 5] ?? "")) {
      const gt = scanTagEnd(lower, lt + 5);
      if (gt === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      fallbackAfterHeadTag = gt + 1;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<head", lt) && /[\s/>]/.test(lower[lt + 5] ?? "")) {
      const gt = scanTagEnd(lower, lt + 5);
      if (gt === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      fallbackAfterHeadTag = gt + 1;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<script", lt) && /[\s/>]/.test(lower[lt + 7] ?? "")) {
      return lt;
    }
    if (lower.startsWith("<style", lt) && /[\s/>]/.test(lower[lt + 6] ?? "")) {
      const end = lower.indexOf("</style", lt + 6);
      if (end === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      const gt = lower.indexOf(">", end + 7);
      if (gt === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<title", lt) && /[\s/>]/.test(lower[lt + 6] ?? "")) {
      const end = lower.indexOf("</title", lt + 6);
      if (end === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      const gt = lower.indexOf(">", end + 7);
      if (gt === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("<meta", lt) && /[\s/>]/.test(lower[lt + 5] ?? "")) {
      const gt = scanTagEnd(lower, lt + 5);
      if (gt === -1) return atEof ? (fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset) : -1;
      const tag = lower.slice(lt, gt + 1);
      if (/http-equiv\s*=\s*(?:"content-security-policy"|'content-security-policy'|content-security-policy(?=[\s/>]))/.test(tag)) {
        return lt;
      }
      i = gt + 1;
      continue;
    }
    if (lower.startsWith("</head", lt) && /[\s>]/.test(lower[lt + 6] ?? "")) {
      return lt;
    }
    if (lower.startsWith("<body", lt) && /[\s/>]/.test(lower[lt + 5] ?? "")) {
      return lt;
    }
    i = lt + 1;
  }
  if (!atEof) return -1;
  return fallbackAfterHeadTag !== -1 ? fallbackAfterHeadTag : bomOffset;
}

/** Stream transform that injects the sandbox bridge into HTML preview streams.
 *
 * Skips injection on UTF-16 BOM streams to avoid corrupting encoding. Injects at the earliest
 * safe head position before any `<meta http-equiv="Content-Security-Policy">` or `<script>` tag
 * so the bridge caches native DOM prototypes before untrusted page scripts execute.
 */
export function createHtmlPreviewBridgeTransform(): Transform {
  let state: "scanning" | "injected" | "skip_utf16" = "scanning";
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
      const insertIdx = findEarlyBridgeInsertIndex(text, false);
      if (insertIdx !== -1) {
        state = "injected";
        if (insertIdx > 0) this.push(buffered.subarray(0, insertIdx));
        this.push(BRIDGE_BYTES);
        this.push(buffered.subarray(insertIdx));
        buffered = Buffer.alloc(0);
        callback();
        return;
      }
      if (buffered.length >= HEAD_SCAN_LIMIT_BYTES) {
        const fallbackIdx = findEarlyBridgeInsertIndex(text, true);
        state = "injected";
        if (fallbackIdx > 0) this.push(buffered.subarray(0, fallbackIdx));
        this.push(BRIDGE_BYTES);
        this.push(buffered.subarray(fallbackIdx));
        buffered = Buffer.alloc(0);
      }
      callback();
    },
    flush(callback: TransformCallback) {
      if (state === "scanning") {
        if (buffered.length > 0) {
          const text = buffered.toString("latin1");
          const insertIdx = findEarlyBridgeInsertIndex(text, true);
          if (insertIdx > 0) this.push(buffered.subarray(0, insertIdx));
          this.push(BRIDGE_BYTES);
          this.push(buffered.subarray(insertIdx));
          buffered = Buffer.alloc(0);
        } else {
          this.push(BRIDGE_BYTES);
        }
        state = "injected";
      }
      callback();
    },
  });
}
