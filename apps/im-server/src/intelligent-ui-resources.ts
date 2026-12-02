import { resourceFailure, resourceHttp } from '@nano/product-contracts/im-service-http';
import type { FastifyInstance } from 'fastify';
import type { ImContext } from './context.js';
import { GET as wiki } from './open-intelligent-resources/wiki.js';
import { GET as imageSearch } from './open-intelligent-resources/image-search.js';
import { GET as streetRoute } from './open-intelligent-resources/street-route.js';

type ResourceContext = Pick<ImContext, 'publicUrl'> & {
  messaging: Pick<ImContext['messaging'], 'principal'>;
  identity: Pick<ImContext['identity'], 'rateLimit'>;
};

/** Mount upstream public-resource lookups behind the existing Nano identity. */
export function registerIntelligentUIResources(app: FastifyInstance, ctx: ResourceContext): void {
  for (const [operation, handler] of [[resourceHttp.wiki,wiki], [resourceHttp.images,imageSearch], [resourceHttp.street,streetRoute]] as const) {
    app.get(operation.route.url, async (req, reply) => {
      const principal = ctx.messaging.principal(req);
      ctx.identity.rateLimit(`intelligent-ui:${principal.id}`, 60, 60);
      const result = await handler(new Request(new URL(req.url, ctx.publicUrl)));
      reply.code(result.status);
      const data: unknown = await result.json();
      return reply.type('application/json').send((result.ok ? operation.response : resourceFailure).parse(data));
    });
  }
}
