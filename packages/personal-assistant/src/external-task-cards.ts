import { randomUUID } from 'node:crypto';
import type { WebRelayConnection } from '@nano/channels';
import { TASK_STATUS_BADGE_LABELS, type TaskCardRef, type TaskStatus } from '@nano/product-contracts';

type Card = TaskCardRef & { title: string; status: string };

/** Render live card titles for an external delivery, falling back to the supplied references. */
export async function externalTaskCardText(
  { nodeId, relay }: { nodeId: string; relay: Pick<WebRelayConnection, 'request'> },
  agentId: string,
  baseText: string,
  taskCards: TaskCardRef[],
): Promise<string> {
  const refs = taskCards.map(card => `${card.graph_id}:${card.node_id}`).join(',');
  let lines: string[];
  try {
    const res = await relay.request('task_graph.command', {
      node_id: nodeId, agent_id: agentId, request_id: randomUUID(), action: 'nodes', source_message_id: null, args: { refs },
    });
    const items = res.payload.ok ? ((res.payload.result as { items?: Card[] })?.items ?? []) : [];
    const byKey = new Map(items.map(item => [`${item.graph_id}:${item.node_id}`, item]));
    lines = taskCards.map(card => {
      const hit = byKey.get(`${card.graph_id}:${card.node_id}`);
      if (!hit) return `- ${card.graph_id}/${card.node_id}`;
      const label = TASK_STATUS_BADGE_LABELS[hit.status as TaskStatus] ?? hit.status;
      return `- [${label}] ${hit.title}`;
    });
  } catch {
    lines = taskCards.map(card => `- ${card.graph_id}/${card.node_id}`);
  }
  const summary = `关联事项：\n${lines.join('\n')}`;
  return baseText.trim() ? `${baseText.trimEnd()}\n\n${summary}` : summary;
}
