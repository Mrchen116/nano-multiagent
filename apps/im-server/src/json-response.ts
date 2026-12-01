import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

/** Check successful JSON projections before serialization while preserving domain errors and extension fields. */
export function jsonRouteOptions<M extends string, P extends string>(operation: {route: {method: M; url: P}; response: z.ZodType}) {
  return {
    ...operation.route,
    preSerialization: async (_request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      if (reply.statusCode >= 200 && reply.statusCode < 300) operation.response.parse(payload);
      return payload;
    },
  };
}
