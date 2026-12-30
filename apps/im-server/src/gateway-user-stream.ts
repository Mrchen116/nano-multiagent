import {
  chatRelayHttp,
  userControl,
  userPong,
  userStreamReady,
  USER_STREAM_CLOSE_CODES,
  type UserStreamCloseCode,
  USER_STREAM_CLOSE_REPLACED,
  USER_STREAM_CLOSE_REPLACED_REASON,
} from '@nano/product-contracts/im-chat-http';
import nodeProcess from 'node:process';
import type WebSocket from 'ws';
import { limitAdmissionBySource, limitRecovery, query, type ImContext } from './context.js';
import type { BrowserConnections } from './browser-connections.js';
import type { FastifyRequest, FastifyReply } from 'fastify';

export type Browser = {
  socket: WebSocket;
  userId: string;
  sessionId: string;
  ready: boolean;
  cursor: number;
  connectedAt: number;
  lastSeen: number;
};
/** Send a declared close frame without changing the socket's admission or ownership. */
export function closeUserStream(socket: WebSocket, ...frame: [code: UserStreamCloseCode, reason?: string]) {
  socket.close(...frame);
}

const MAX_CONNECTIONS = 5;
const BUSY_RETRY_AFTER_SECONDS = 30;

/** Evict the least-recently-active open user sockets so a newly admitted window/device never hits a 503 wall.
 *
 * Args:
 *   userId: Authenticated human user ID whose live sockets are bounded.
 *   maxRemaining: Maximum number of existing OPEN sockets allowed to remain after eviction.
 * Returns:
 *   Number of existing sockets evicted with Close(4009, "replaced").
 */
function evictOldestUserBrowsers(browsers: BrowserConnections, userId: string, maxRemaining: number): number {
  const active: Browser[] = [];
  for (const browser of browsers.connected.get(userId) ?? []) {
    if (browser.socket.readyState === 3) {
      browsers.delete(browser);
      continue;
    }
    if (browser.socket.readyState === 1) {
      active.push(browser);
    }
  }
  const excess = active.length - Math.max(0, maxRemaining);
  if (excess <= 0) return 0;
  active.sort((a, b) => a.lastSeen - b.lastSeen || a.connectedAt - b.connectedAt);
  for (let i = 0; i < excess; i++) {
    const victim = active[i]!;
    browsers.delete(victim);
    closeUserStream(victim.socket, USER_STREAM_CLOSE_REPLACED, USER_STREAM_CLOSE_REPLACED_REASON);
  }
  return excess;
}

/** Pair the upgrade check and socket admission so a reconnect consumes one source permit. */
export function userStreamAdmission(
  ctx: ImContext,
  isTrustedBrowserOrigin: typeof import('./server.js').isTrustedBrowserOrigin,
) {
  const g = ctx.gateway;
  const rateLimitedUserRequests = new WeakSet<object>();
  function admit(req: FastifyRequest) {
    const user = ctx.identity.ticketUser(query(req, chatRelayHttp.userSocket.route).ticket ?? '');
    if (user) ctx.identity.transaction(() => limitRecovery(ctx, req, 'ws', user));
    else limitAdmissionBySource(ctx, req, 'ws');
  }
  // Enforce source IP rate limits BEFORE HTTP 101 upgrade so abusive/storm reconnects
  // receive HTTP 429 + Retry-After instead of a misleading `onopen` + immediate close.
  async function preHandler(req: FastifyRequest, reply: FastifyReply) {
    if (!(req as { ws?: boolean }).ws) return;
    if (!isTrustedBrowserOrigin(ctx, req.headers.origin, req)) {
      return reply.code(403).send({ detail: 'browser origin not allowed' });
    }
    try {
      admit(req);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode !== 429) throw err;
      const retryAfter = Math.max(1, Number((err as { retry_after?: number }).retry_after ?? BUSY_RETRY_AFTER_SECONDS));
      return reply
        .code(429)
        .header('Retry-After', String(retryAfter))
        .send({ detail: 'temporarily rate limited', retry_after: retryAfter });
    }
    rateLimitedUserRequests.add(req.raw);
  }

  function connect(socket: WebSocket, req: FastifyRequest) {
    const checkedInPreHandler = rateLimitedUserRequests.has(req.raw);
    rateLimitedUserRequests.delete(req.raw);
    const origin = req.headers.origin;
    if (!isTrustedBrowserOrigin(ctx, origin, req)) {
      closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
      return;
    }
    if (!checkedInPreHandler) {
      try {
        admit(req);
      } catch {
        closeUserStream(socket, USER_STREAM_CLOSE_CODES.tryAgainLater);
        return;
      }
    }
    const session = ctx.identity.consumeTicket(query(req, chatRelayHttp.userSocket.route).ticket ?? '');
    if (!session) {
      closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
      return;
    }
    const userId = String(session.user_id);
    evictOldestUserBrowsers(g.browsers, userId, MAX_CONNECTIONS - 1);
    const connectedAt = Date.now();
    let windowAt = connectedAt,
      framesInWindow = 0;
    const b: Browser = {
      socket,
      userId,
      sessionId: session.session_id,
      ready: false,
      cursor: 0,
      connectedAt,
      lastSeen: connectedAt,
    };
    g.browsers.add(b);
    g.write(socket, userStreamReady);
    const timer = setTimeout(() => {
      if (g.browserValid(b)) g.replay(b, 0);
      else closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
    }, 30000);

    function message(raw: WebSocket.RawData) {
      if (Date.now() - windowAt >= 60000) {
        windowAt = Date.now();
        framesInWindow = 0;
      }
      if (++framesInWindow > 120) {
        closeUserStream(socket, USER_STREAM_CLOSE_CODES.tryAgainLater);
        return;
      }
      if ((Array.isArray(raw) ? raw.reduce((n, b) => n + b.byteLength, 0) : raw.byteLength) > 65536) {
        closeUserStream(socket, USER_STREAM_CLOSE_CODES.messageTooBig);
        return;
      }
      if (!g.browserValid(b)) {
        closeUserStream(socket, USER_STREAM_CLOSE_CODES.policyViolation);
        return;
      }
      b.lastSeen = Date.now();
      try {
        const p = userControl(JSON.parse(raw.toString()));
        if (p?.op === 'resume') {
          clearTimeout(timer);
          g.replay(b, p.after_event_id, p.contacts_revision);
        } else if (p?.op === 'ping') g.write(socket, userPong);
      } catch (err) {
        nodeProcess.stderr.write(
          `[im-gateway] user=${b.userId} control frame rejected: ${(err as Error)?.message ?? String(err)}\n`,
        );
        closeUserStream(socket, USER_STREAM_CLOSE_CODES.unsupportedData);
      }
    }

    return {
      message,
      pong() {
        b.lastSeen = Date.now();
      },
      close() {
        clearTimeout(timer);
        g.browsers.delete(b);
      },
    };
  }
  return { preHandler, connect };
}
