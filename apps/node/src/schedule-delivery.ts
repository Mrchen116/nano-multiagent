import type { ScheduleTriggerPayload } from '@nano/cli-runtime';
import type { GlobalAgent, NodeStore, SingleThread } from '@nano/personal-assistant';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';

interface DeliveryContext {
  agent: AgentConfiguration;
  store: NodeStore;
  single: Pick<SingleThread, 'scheduleBinding'>;
  global: Pick<GlobalAgent, 'heartbeatBinding'>;
  runtime: RuntimePort;
  available: () => boolean;
}

/** Submit a scheduled occurrence and report admission to the host scheduler. */
export async function deliverScheduledReminder(
  payload: ScheduleTriggerPayload,
  { agent, store, single, global, runtime, available }: DeliveryContext,
) {
  const binding = agent.mode === 'global'
    ? await global.heartbeatBinding(agent)
    : await single.scheduleBinding(agent.agentId, payload.sessionId);
  // A switch can retire the binding while it is being resolved. Leave the reminder due.
  if (!binding || !available()) return { accepted: false };
  const current = agent.mode === 'global'
    ? store.bindingFor(agent.agentId, binding.conversationId)
    : store.bindingForSession(binding.sessionId);
  if (current?.sessionId !== binding.sessionId || current.agentId !== agent.agentId ||
      current.conversationId !== binding.conversationId) return { accepted: false };
  const receipt = await runtime.request('session.submit', {
    sessionId: binding.sessionId,
    inputId: payload.messageId,
    mode: 'followup',
    content: [{ type: 'text', text: `[Scheduled reminder: ${payload.title} (${payload.scheduledAtLocal})]\n${payload.prompt}` }],
    source: {
      kind: 'system', actorId: agent.agentId, channel: 'schedule', messageId: payload.messageId,
      lifecycle_revision: store.lifecycle.snapshot(agent.agentId)?.revision ?? 1,
      schedule: { id: payload.scheduleId, scheduledAt: payload.scheduledAt, trigger: payload.trigger },
    },
  });
  if (!receipt.accepted) return { accepted: false };
  return { accepted: true, targetSessionId: binding.sessionId };
}
