import {fail} from './context.js';
import { controlHttp } from '@nano/product-contracts/im-control-http';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { body, type ImContext } from './context.js';
import { controlRouteId } from './configuration-input.js';
import { jsonRouteOptions } from './json-response.js';
import {
  deleteNodeAcpWorker,
  probeNodeAcpWorker,
  updateNodeRuntimeSettings,
  upsertNodeAcpWorker,
} from './node-control-helpers.js';

/** Register node runtime settings and custom ACP worker control HTTP routes. */
export function registerNodeRuntimeControlRoutes(
  app: FastifyInstance,
  ctx: ImContext,
  user: (req: FastifyRequest) => { owner_id: string },
): void {
  app.route({
    ...jsonRouteOptions(controlHttp.updateRuntimeSettings),
    handler: async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const u = await user(req);
      const nodeId = controlRouteId(req, 'node_id');
      return updateNodeRuntimeSettings(ctx, u.owner_id, nodeId, body(req));
    },
  });
  app.route({
    ...jsonRouteOptions(controlHttp.sealedProbeAcpWorker),
    handler: async (req,reply) => {
      reply.header('Cache-Control','private, no-store');
      const u=await user(req);
      const parsed=controlHttp.sealedProbeAcpWorker.bodySchema.safeParse(body(req));
      if (!parsed.success) fail(422,'Invalid encrypted probe request');
      return probeNodeAcpWorker(ctx,u.owner_id,controlRouteId(req,'node_id'),parsed.data.input,parsed.data);
    },
  });
  app.route({
    ...jsonRouteOptions(controlHttp.sealedUpsertAcpWorker),
    handler: async (req,reply) => {
      reply.header('Cache-Control','private, no-store');
      const u=await user(req);
      const id=controlRouteId(req,'runtime_id');
      const parsed=controlHttp.sealedUpsertAcpWorker.bodySchema.safeParse(body(req));
      if (!parsed.success || parsed.data.input.runtime_id!==id) fail(422,'Invalid encrypted worker request');
      const {runtime_id,...input}=parsed.data.input;
      return upsertNodeAcpWorker(ctx,u.owner_id,controlRouteId(req,'node_id'),runtime_id,input,parsed.data);
    },
  });
  app.route({
    ...jsonRouteOptions(controlHttp.probeAcpWorker),
    handler: async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const u = await user(req);
      const nodeId = controlRouteId(req, 'node_id');
      return probeNodeAcpWorker(ctx, u.owner_id, nodeId, body(req));
    },
  });
  app.route({
    ...jsonRouteOptions(controlHttp.upsertAcpWorker),
    handler: async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const u = await user(req);
      const nodeId = controlRouteId(req, 'node_id');
      const runtimeId = controlRouteId(req, 'runtime_id');
      return upsertNodeAcpWorker(ctx, u.owner_id, nodeId, runtimeId, body(req));
    },
  });
  app.route({
    ...jsonRouteOptions(controlHttp.deleteAcpWorker),
    handler: async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const u = await user(req);
      const nodeId = controlRouteId(req, 'node_id');
      const runtimeId = controlRouteId(req, 'runtime_id');
      return deleteNodeAcpWorker(ctx, u.owner_id, nodeId, runtimeId);
    },
  });
}
