import {
  GatewayReplyError,
  checkNodeChatOperation,
  nodeToImFrame,
  nodeRegistrationAck,
} from '@nano/product-contracts/im-chat-http';
import { randomBytes } from 'node:crypto';
import nodeProcess from 'node:process';
import type WebSocket from 'ws';
import { fail, type Row, type ImContext } from './context.js';
import type { Connection } from './gateway.js';
import { resumeAfterRegistration } from './gateway-registration.js';

/** Scope authentication, inbound accounting and the registration barrier to one socket. */
export function connectNodeStream(ctx: ImContext, socket: WebSocket, authorization: string | undefined) {
  const g = ctx.gateway;
  if (g.shuttingDown) {
    socket.close(1001, 'server_shutdown');
    return;
  }
  const token = (authorization ?? '').replace(/^Bearer\s+/i, '');
  const identity = ctx.identity.authenticateRuntime(token);
  if (!identity) {
    socket.close(1008);
    return;
  }
  const c: Connection = {
    ...identity,
    socket,
    token: randomBytes(32).toString('base64url'),
    connectedAt: Date.now(),
    lastSeen: Date.now(),
  };
  let registration = Promise.resolve();
  let inFlight = 0;
  let queued = 0,
    windowAt = Date.now(),
    framesInWindow = 0;

  function message(raw: WebSocket.RawData) {
    if (Date.now() - windowAt >= 60000) {
      windowAt = Date.now();
      framesInWindow = 0;
    }
    if (++framesInWindow > 3000) {
      socket.close(1013);
      return;
    }
    const bytes = Array.isArray(raw) ? raw.reduce((n, b) => n + b.byteLength, 0) : raw.byteLength;
    if (bytes > 2 * 1024 * 1024 || queued + bytes > 4 * 1024 * 1024) {
      socket.close(1009);
      return;
    }
    queued += bytes;
    if (++inFlight > 16) {
      socket.close(1013);
      return;
    }
    const process = async () => {
      let frame: Row = {};
      try {
        const decoded: unknown = JSON.parse(raw.toString());
        frame = nodeToImFrame(decoded);
        if (frame.type !== 'node.register') await registration;
        if (g.shuttingDown) return;
        try {
          checkNodeChatOperation(frame.type, frame.payload);
        } catch (error) {
          fail(
            400,
            error instanceof Error && error.message.startsWith('unsupported_message_type')
              ? 'unsupported_message_type'
              : 'invalid_message',
          );
        }
        const result = await g.handle(c, frame.type, frame.payload, bytes);
        if (g.shuttingDown) return;
        if (frame.type === 'node.register' && result.type === 'ack') nodeRegistrationAck.provided.parse(result.payload);
        g.write(socket, { ...result, payload: { ...result.payload, request_id: frame.payload?.request_id } });
        if (frame.type === 'node.register' && result.type === 'ack') {
          resumeAfterRegistration(ctx, c);
        }
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        const code = (e as Error)?.message ?? String(e);
        if (
          e instanceof GatewayReplyError ||
          status === undefined ||
          status >= 500 ||
          code === 'invalid_message' ||
          code === 'unsupported_message_type'
        ) {
          nodeProcess.stderr.write(
            `[im-gateway] node=${c.node_id} frame=${String(frame.type ?? 'unknown')} rejected (${status ?? 'unhandled'}): ${(e as Error)?.stack ?? code}\n`,
          );
        }
        // A rejected write can resume after onClose. Even the 403 check below needs a live DB.
        if (g.shuttingDown) return;
        // A command may already have committed. A disconnect lets the Node reconcile an unknown delivery.
        if (e instanceof GatewayReplyError) {
          socket.close(1011, 'invalid IM receipt');
          return;
        }
        g.write(socket, {
          type: 'error',
          payload: {
            code: (e as Error).message,
            ...((e as { statusCode?: number; detail?: unknown }).statusCode === 422 &&
            typeof (e as any).detail === 'object'
              ? { detail: (e as any).detail }
              : {}),
            message_type: frame.type,
            request_id: frame.payload?.request_id,
            journal_id: frame.payload?.journal_id,
          },
        });
        if ((e as any).statusCode === 403 && !g.valid(c)) socket.close(1008);
      } finally {
        queued -= bytes;
        inFlight--;
      }
    };
    const task = process();
    if (!g.nodes.has(c.node_id)) registration = task;
    void task;
  }
  return { message, close: () => g.disconnect(c) };
}
