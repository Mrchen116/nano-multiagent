import {captureContactChanges} from './contact-changes.js';
import {captureDynamicGroupTitles} from './conversation-name.js';
import {AgentLifecycles, lifecycle} from './agent-lifecycle.js';
import {publishCollaborationScopeTransitionEffects} from './collaboration.js';
import type {ImContext} from './context.js';
import {ConfigOperations, type ConfigurationDependencies} from './control.js';
import {gatewayRequest} from './node-rpc-request.js';

/** Adapt the center's services to the configuration owner's dependencies. */
export function configurationDependencies(ctx: ImContext): ConfigurationDependencies {
  return {
    db: ctx.db,
    observeCommitted: (agent, created,at) => ctx.usageFacts?.snapshot(agent, created,Date.parse(at)),
    request: (node, command, payload) => ctx.gateway.request(node, command, payload),
    readLiveConfig: async (node, agent) => {
      const response = await gatewayRequest(ctx, node, 'agent.config.get', { agent_id: agent });
      const live = response?.agent ?? response;
      return live && (!live.agent_id || live.agent_id === agent) ? live : null;
    },
    deliverLifecycle: agent => new AgentLifecycles(ctx).deliver(lifecycle(ctx.db, agent)),
    captureContacts: agent => captureContactChanges(ctx, {agentIds:[agent]}),
    captureDynamicGroupTitles: agent => captureDynamicGroupTitles(ctx, {agentIds:[agent]}),
    queueTaskNotice: message => ctx.messaging.queueTaskNotice(message),
    publishScopeTransition: (agent, operationId, effects) =>
      publishCollaborationScopeTransitionEffects(ctx, agent, operationId, effects),
    publishConfigUpdated: event => {
      ctx.gateway.publishAgentConfigUpdated?.(event);
      ctx.personal?.settleAgentConfiguration(event.operationId);
    },
  };
}

const operations = new WeakMap<ImContext, ConfigOperations>();
/** Both settings routes must serialize edits and receipt recovery on the same agent queue. */
export function configurationOperations(ctx: ImContext): ConfigOperations {
  let ops = operations.get(ctx);
  if (!ops) {
    ops = new ConfigOperations(configurationDependencies(ctx));
    operations.set(ctx, ops);
  }
  return ops;
}
