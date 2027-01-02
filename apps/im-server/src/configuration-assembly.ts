import {captureContactChanges} from './contact-changes.js';
import {captureDynamicGroupTitles} from './conversation-name.js';
import {AgentLifecycles, lifecycle} from './agent-lifecycle.js';
import {publishCollaborationScopeTransitionEffects} from './collaboration.js';
import {catalogReads} from './catalog-reads.js';
import {chatId, now, one, type ImContext} from './context.js';
import {ConfigOperations, type ConfigurationDependencies, type PermissionModeNoticeEvent} from './control.js';
import {conversationAccess} from './conversation-access.js';
import {ownerAccount} from './identity.js';
import {gatewayRequest} from './node-rpc-request.js';

function runtimeDisplayLabel(runtime: string, explicitDisplayName?: string): string {
  if (explicitDisplayName?.trim()) return explicitDisplayName.trim();
  switch (runtime) {
    case 'dsh': return 'Crewden 内置';
    case 'codex': return 'Codex';
    case 'claude': return 'Claude Code';
    case 'antigravity': return 'Antigravity';
    default: return runtime.startsWith('acp:') ? runtime.slice(4) : runtime;
  }
}

function findExistingOwnerDirectChat(ctx: ImContext, ownerUserId: string, agentId: string): string | undefined {
  const agentUser = one(ctx.db, "SELECT id FROM users WHERE username='agent:'||?", agentId);
  if (!agentUser?.id) return undefined;
  const pairKey = [ownerUserId, String(agentUser.id)].sort().join('|');
  const space = 'company:default';
  const existing = one(
    ctx.db,
    "SELECT id FROM conversations WHERE type='direct' AND dissolved_at IS NULL AND space_id=? AND (direct_key=? OR direct_key=?) ORDER BY COALESCE(last_message_at,created_at) DESC LIMIT 1",
    space,
    `${space}|${pairKey}`,
    pairKey,
  );
  if (existing?.id && conversationAccess(ctx.db, String(existing.id), ownerUserId)) {
    return String(existing.id);
  }
  return undefined;
}

function publishOwnerPermissionModeNotice(ctx: ImContext, event: PermissionModeNoticeEvent): void {
  const owner = ownerAccount(ctx.db, event.ownerId);
  if (!owner?.id) return;
  const directChatId = findExistingOwnerDirectChat(ctx, owner.id, event.agentId);
  if (!directChatId) return;
  let system = one(ctx.db, "SELECT id FROM users WHERE username='system'");
  if (!system?.id) {
    const systemId = chatId('u_');
    ctx.db
      .prepare("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?,?)")
      .run(systemId, 'system', 'System', systemId, now());
    system = { id: systemId };
  }
  const rtName = runtimeDisplayLabel(event.runtime, event.runtimeDisplayName);
  const modeLabel = event.runtimeModeLabel || event.runtimeMode || '引擎默认';
  const timingSuffix = event.modeApplyTiming === 'next_turn' ? '（当前轮次结束后生效）' : '';
  const content = `权限模式已切换为「${rtName} · ${modeLabel}」${timingSuffix}`;
  ctx.messaging?.records.insert(directChatId, String(system.id), 'system', content, [], null, 'completed', {
    skipPreviewUpdate: true,
    skipUnread: true,
    skipThreadDelivery: true,
    system_notice: {
      kind: 'agent_permission_mode_changed',
      agent_id: event.agentId,
      agent_display_name: event.agentDisplayName,
      runtime: event.runtime,
      runtime_display_name: rtName,
      previous_runtime_mode: event.previousRuntimeMode,
      previous_runtime_mode_label: event.previousRuntimeModeLabel,
      runtime_mode: event.runtimeMode,
      runtime_mode_label: modeLabel,
      runtime_mode_risk: event.runtimeModeRisk,
      mode_apply_timing: event.modeApplyTiming ?? 'immediate',
      owner_user_id: owner.id,
    },
  });
}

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
    publishPermissionModeNotice: event => publishOwnerPermissionModeNotice(ctx, event),
    resolveRuntimeCatalogItem: (nodeId, runtime) => {
      if (!nodeId) return undefined;
      const conn = ctx.gateway.nodes.get(nodeId);
      if (!conn) return undefined;
      const models = catalogReads(ctx).peekModels(nodeId, conn);
      const list = models?.main_runtimes ?? models?.worker_runtimes;
      return list?.find(item => item.runtime === runtime);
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
