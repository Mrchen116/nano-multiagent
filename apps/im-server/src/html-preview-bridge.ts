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
