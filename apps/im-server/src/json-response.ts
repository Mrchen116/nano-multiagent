import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { imHttpError, imResourceError } from '@nano/product-contracts/im-http-error';
import { mediaHttp } from '@nano/product-contracts/im-media-http';

function jsonBody(reply: FastifyReply, payload: unknown, operation: string) {
  const media = String(reply.getHeader('content-type') ?? '').split(';',1)[0]?.toLowerCase();
  if (media !== 'application/json' || typeof payload !== 'string' && !Buffer.isBuffer(payload)) {
    throw new TypeError(`${operation} returned an invalid JSON response`);
  }
  return JSON.parse(payload.toString()) as unknown;
}

/** Verify failures after serialization, including errors produced before a route handler runs. */
export function checkErrorResponse(req: FastifyRequest, reply: FastifyReply, payload: unknown) {
  if (reply.statusCode < 400 || req.method === 'HEAD') return;
  const route = req.routeOptions.url;
  if (!route) return;
  if (route === '/oauth/gmail/callback' && reply.statusCode === 400 &&
      String(reply.getHeader('content-type')).startsWith('text/html')) return;
  if (payload == null && (route.startsWith('/install/') || route.startsWith('/downloads/') || route.startsWith('/media/'))) return;
  if (payload == null && reply.statusCode === 416 && route === mediaHttp.videoStream.url) return;
  // @fastify/websocket replies with an empty 404 for non-upgrade HTTP requests to WebSocket routes.
  if ((payload == null || payload === '') && reply.statusCode === 404 && route.startsWith('/im/ws/')) return;
  const body = jsonBody(reply,payload,`${req.method} ${route} (${reply.statusCode})`);
  if (route.startsWith('/im/v1/intelligent-ui/api/') && imResourceError.safeParse(body).success) return;
  imHttpError.parse(body);
}

/** Check the serialized success body against the route. The app-wide hook checks every error response. */
export function jsonRouteOptions<M extends string, P extends string>(operation: {route: {method: M; url: P}; response: z.ZodType}) {
  return {
    ...operation.route,
    onSend: async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      if (request.method !== 'HEAD' && reply.statusCode >= 200 && reply.statusCode < 300) {
        const value = payload == null || reply.statusCode === 204 ? undefined : jsonBody(reply,payload,operation.route.method + ' ' + operation.route.url);
        operation.response.parse(value);
      }
      return payload;
    },
  };
}
