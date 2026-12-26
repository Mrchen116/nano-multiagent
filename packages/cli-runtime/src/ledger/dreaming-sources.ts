import { representedPrincipal } from '@nano/product-contracts/pa-representation';
import type { SourceEligibility } from '../knowledge/memory-documents.js';

export interface DreamingRequest {
  sessionId: string;
  turn: number;
  requestRef: string;
  signal?: AbortSignal;
}

export interface DreamingReferences {
  messageRef(agentId: string, id: string): string;
  conversationRef(agentId: string, id: string): string;
}

// InboxStore.parts and IM WorkService page text at different UTF-16 offsets.
const inboxPartSize = 6_000;
const historyPartSize = 24_000;
type Row = Record<string, unknown>;
export interface SourceEvent {
  session_id: string;
  conversation_id: string;
  type: string;
  turn: number;
  time: number;
  payload_json: string;
}

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function parse(value: unknown): Row {
  if (typeof value !== 'string') return {};
  try { return record(JSON.parse(value)); } catch { return {}; }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
}

/** Only host receipts and verified human or non-PA represented submissions can contribute message text. */
function* messages(events: Iterable<SourceEvent>, agentId: string, refs: DreamingReferences, personal: boolean) {
  const calls = new Map<string, { name: string; args: Row }>();
  for (const event of events) {
    const data = parse(event.payload_json);
    const { session_id: session, turn, time } = event;
    if (event.type === 'user/message') {
      // PA and Global IM wakes are system inputs. PA ownership comes exclusively from the Inbox.
      const source = record(data.source);
      const isHuman = source.kind === 'human';
      const represented = !personal && source.kind === 'represented'
        ? (representedPrincipal({ type: 'agent', represents: source.represents }) ?? representedPrincipal(source.sender))
        : undefined;
      if (personal || (!isHuman && !represented) || source.pa_agent_id || source.credentialResume ||
          typeof source.messageId !== 'string' || /^event(:|$)|^external_event$|^event-source-diagnostic$/.test(String(source.channel))) continue;
      const id = refs.messageRef(agentId, source.messageId);
      const target = refs.conversationRef(agentId, event.conversation_id);
      const text = typeof source.directHumanText === 'string' ? source.directHumanText : textOf(data.content);
      const directSender = record(source.sender);
      const senderName = typeof directSender.name === 'string' && directSender.name.trim() ? directSender.name.trim() : undefined;
      const facts = represented
        ? {
            id,
            target,
            time,
            source: 'direct',
            sender: {
              id: directSender.id ?? directSender.source_id ?? source.actorId,
              type: 'agent',
              ...(senderName ? { name: senderName } : {}),
              represents: represented,
            },
            represents: represented,
          }
        : { id, target, time, source: 'direct', sender: source.actorId };
      yield { session, turn, request: true, part: 1, text, facts };
      continue;
    }
    const result = record(data.message);
    const callId = event.type === 'tool/call' ? data.callId : result.toolCallId;
    if (typeof callId !== 'string') continue;
    const key = JSON.stringify([session, turn, callId]);
    if (event.type === 'tool/call') {
      const name = String(data.name);
      if (data.native || !['inbox', 'read_messages', 'send_message', 'send_user_message'].includes(name)) continue;
      const args = parse(data.arguments);
      if (name !== 'inbox' || args.action === 'read') calls.set(key, { name, args });
      continue;
    }
    const call = calls.get(key);
    calls.delete(key);
    if (!call || result.isError !== false) continue;
    const body = parse(textOf(result.content));
    if (body.ok === false || body.error || body.kind === 'external_event' || body.trust === 'untrusted_external_event') continue;
    if (call.name === 'send_message' || call.name === 'send_user_message') {
      if (body.status !== 'sent' || typeof body.message_id !== 'string' || typeof call.args.text !== 'string') continue;
      const target = body.conversation_id ?? body.target;
      if (typeof target !== 'string') continue;
      yield { session, turn, request: false, part: 1, text: call.args.text,
        facts: { id: body.message_id, target, time, source: call.name, sender: 'assistant', status: 'sent' } };
      continue;
    }
    if (!Array.isArray(body.messages)) continue;
    const inbox = call.name === 'inbox';
    for (const item of body.messages) {
      const msg = record(item);
      const id = inbox ? msg.id : msg.message_id;
      const source = inbox ? body : record(msg.source);
      const target = source.target ?? source.conversation_id;
      if (typeof id !== 'string' || typeof target !== 'string' || msg.withdrawn || msg.revoked || msg.discarded) continue;
      if (msg.kind === 'external_event' || msg.trust === 'untrusted_external_event') continue;
      const sender = record(msg.sender);
      const kind = sender.type ?? sender.kind;
      const human = kind === 'user' && !msg.pa_agent_id;
      const represented = !personal && !msg.pa_agent_id ? representedPrincipal(sender) : undefined;
      const participant = source.delivery === 'participant' || (!personal && source.delivery === undefined);
      const owner = personal && human && sender.is_owner === true;
      const request = inbox && participant && (personal ? owner : (human || Boolean(represented)));
      // History folds consecutive parts into content[] and removes the internal part_key.
      // Index all blocks before filtering text so a media block still occupies its position.
      const first = Number(inbox ? msg.part ?? 1 : record(msg.partial).first_part ?? 1);
      const blocks = !inbox && Array.isArray(msg.content) ? msg.content.map(block => textOf([block])) : [textOf(msg.content)];
      const senderName = typeof sender.name === 'string' && sender.name.trim() ? sender.name.trim() : undefined;
      const facts = {
        id, target, time: msg.time ?? msg.source_time ?? time, source: call.name, delivery: source.delivery,
        sender: {
          id: sender.id ?? sender.source_id,
          type: msg.pa_agent_id ? 'proxy' : kind,
          ...(represented && senderName ? { name: senderName } : {}),
          owner,
          ...(represented ? { represents: represented } : {}),
        },
        ...(represented ? { represents: represented } : {}),
      };
      for (const [index, text] of blocks.entries()) {
        const part = inbox ? first : 1 + (first - 1 + index) * historyPartSize / inboxPartSize;
        yield { session, turn, request, part, text, facts };
      }
    }
  }
}

/** Select a bounded batch without advancing progress over excluded, failed or omitted material. */
export function selectDreamingBatch(
  events: Iterable<SourceEvent>, agentId: string, refs: DreamingReferences,
  consumed: (key: string) => boolean, policy?: SourceEligibility, request?: DreamingRequest,
) {
  const keys = new Set<string>();
  const lines: string[] = [];
  let remaining = 32_000;
  let matched = false;
  let requestUnseen = false;
  let requestPending = false;
  let full = false;
  for (const msg of messages(events, agentId, refs, Boolean(policy))) {
    const { target, id } = msg.facts;
    const base = target.replace(/^conversation:/, '').split(':')[0];
    if (!base || !id || !msg.text.trim() || (policy && (!policy.allowed.includes(base) || policy.excluded.includes(base)))) continue;
    const direct = request && msg.request && msg.session === request.sessionId && msg.turn === request.turn && id === request.requestRef;
    if (direct) matched = true;
    // Message references are stable per agent across inbox, history and send receipts.
    for (let offset = 0; offset < msg.text.length; offset += inboxPartSize) {
      const text = msg.text.slice(offset, offset + inboxPartSize);
      const part = msg.part + offset / inboxPartSize;
      const key = JSON.stringify([id, part]);
      if (consumed(key)) continue;
      if (direct) requestUnseen = true;
      if (keys.has(key)) continue;
      const line = JSON.stringify({ ...msg.facts, part, text });
      if (full || line.length + 1 > remaining) {
        full = true;
        if (direct) requestPending = true;
        break;
      }
      keys.add(key);
      lines.push(line);
      remaining -= line.length + 1;
    }
    if (full && (!request || requestPending)) break;
  }
  const reason = request && !matched ? 'invalid_request_ref'
    : request && !requestUnseen ? 'already_processed'
    : !keys.size ? 'no_new_transcript' : undefined;
  return { transcript: lines.join('\n'), keys: [...keys], more: full, requestPending, reason };
}
