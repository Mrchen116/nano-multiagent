import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

/** Check the successful serialized response, including empty replies that skip Fastify preSerialization. */
export function jsonRouteOptions<M extends string, P extends string>(operation: {route: {method: M; url: P}; response: z.ZodType}) {
  return {
    ...operation.route,
    onSend: async (request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      if (request.method === 'HEAD' || reply.statusCode < 200 || reply.statusCode >= 300) return payload;
      if (payload == null || reply.statusCode === 204) {
        operation.response.parse(undefined);
      } else {
        const media = String(reply.getHeader('content-type') ?? '').split(';',1)[0]?.toLowerCase();
        if (media !== 'application/json' || typeof payload !== 'string' && !Buffer.isBuffer(payload)) {
          throw new TypeError(`${operation.route.method} ${operation.route.url} returned an invalid JSON response`);
        }
        operation.response.parse(JSON.parse(payload.toString()));
      }
      return payload;
    },
  };
}
