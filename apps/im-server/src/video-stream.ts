import { createHmac, timingSafeEqual } from "node:crypto";

/** Short-lived TTL for single-attachment protected video stream tokens (15 minutes). */
export const VIDEO_STREAM_TOKEN_TTL_SECONDS = 900;

const TOKEN_DOMAIN = "video-stream-v1:";

export interface VideoStreamTokenClaims {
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

function signPayload(secret: string, payloadB64: string): string {
  return createHmac("sha256", secret).update(TOKEN_DOMAIN).update(payloadB64).digest("base64url");
}

function safeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Sign a short-lived, single-attachment video stream token bound to a live human session.
 *
 * Args:
 *   secret: Server HMAC signing secret.
 *   claims: Path-, user-, session-, and expiry-bound token payload.
 *
 * Returns:
 *   URL-safe `<payload>.<signature>` token string scoped solely to `video-stream`.
 */
export function signVideoStreamToken(secret: string, claims: VideoStreamTokenClaims): string {
  const payloadB64 = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = signPayload(secret, payloadB64);
  return `${payloadB64}.${signature}`;
}

/** Verify signature, expiry, and `(conversation_id, resource_id)` binding of a video stream token.
 *
 * Args:
 *   secret: Server HMAC signing secret.
 *   token: Raw `media_token` query value.
 *   expectedConversationId: Conversation ID from the request URL path.
 *   expectedResourceId: Attachment resource ID from the request URL path.
 *   nowSec: Current Unix timestamp in seconds.
 *
 * Returns:
 *   Verified claims object, or `null` when invalid, expired, or bound to a different resource.
 */
export function verifyVideoStreamToken(
  secret: string,
  token: string,
  expectedConversationId: string,
  expectedResourceId: string,
  nowSec = Math.floor(Date.now() / 1000),
): VideoStreamTokenClaims | null {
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
