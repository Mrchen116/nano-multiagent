import {isHumanProposalDecision} from '@nano/product-contracts';
import type { RelayInput } from '@nano/product-contracts';

type Fields = Record<string, unknown>;

/** Use the server-attested actor even if storage attributes the row to another user. */
export function ownTaskNotice(input: RelayInput): boolean {
  const notice = input.message.system_notice;
  const actor = notice?.actor as { type?: string; id?: string } | undefined;
  return input.message.sender_type === 'system' && notice?.kind === 'task_graph'
    && actor?.type === 'agent' && actor.id === input.agent_id;
}

/** Render one immutable change, without turning the UI text into an instruction. */
export function taskNoticeFields(notice: Fields): Fields {
  const changes: Fields = {};
  for (const kind of Array.isArray(notice.change_kinds) ? notice.change_kinds : []) {
    if (typeof kind !== 'string') continue;
    if (kind === 'assignment') {
      changes.assignee = { from: notice.previous_assignee, to: notice.assignee };
    } else if (kind === 'proposed_for') {
      changes.proposed_for = { from: notice.previous_proposed_for, to: notice.proposed_for };
    } else if (kind === 'status' || kind === 'deleted') {
      changes.status = { from: notice.previous_status, to: notice.status };
      if (kind === 'deleted') changes.deleted = true;
    } else if (kind === 'relationship' || kind === 'dependencies' || kind === 'access_revoked') {
      const refs = notice.task_refs;
      changes[kind] = Array.isArray(refs) && refs.length <= 24 ? refs : true;
    } else changes[kind] = true;
  }
  const actor = notice.actor as Fields | undefined;
  return {
    type: 'system', event: 'task_graph',
    ...(actor ? {actor: {type: actor.type, id: actor.id, name: notice.actor_display_name}} : {}),
    graph_id: notice.graph_id, node_id: notice.node_id, revision: notice.revision,
    title: typeof notice.title === 'string' ? notice.title.slice(0, 512) : undefined, changes,
  };
}

/** Retain only attribution and the original key for the memory consolidation gate. */
export function taskSignal(input: RelayInput) {
  const notice = input.message.system_notice;
  if (input.message.sender_type !== 'system' || notice?.kind !== 'task_graph') return [];
  return [{ messageId:input.message.id, human:isHumanProposalDecision(notice) }];
}
