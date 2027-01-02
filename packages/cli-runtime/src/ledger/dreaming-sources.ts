import { representedPrincipal } from '@nano/product-contracts/pa-representation';
import type { SourceEligibility } from '../knowledge/memory-documents.js';
import { estimateDreamingInputTokens, isHumanTaskRecord } from '../knowledge/dreaming-schedule.js';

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

export interface DreamingTaskReadRef {
  sessionId: string;
  callId: string;
}

export interface DreamingReadTaskSignal {
  messageId: string;
  ref?: string;
  human: boolean;
}

// InboxStore.parts and IM WorkService page text at different UTF-16 offsets.
const inboxPartSize = 6_000;
const historyPartSize = 24_000;
const maxInteractiveSummaryChars = 2_400;
type Row = Record<string, unknown>;
export interface SourceEvent {
  session_id: string;
  conversation_id: string;
  type: string;
  turn: number;
  time: number;
  payload_json: string;
}

/** Indexed pending candidate row stored in `dreaming_pending_events`. */
export interface PendingDreamingEvent {
  event_rowid: number;
  session_id: string;
  conversation_id: string;
  turn: number;
  time: number;
  kind: 'user/message' | 'tool/result';
  source_id: string;
  payload_json: string;
  call_name: string | null;
  call_args_json: string | null;
  input_withdrawn?: number;
  source_withdrawn?: number;
}

interface ProjectedDreamingMessage {
  session: string;
  turn: number;
  request: boolean;
  part: number;
  text: string;
  taskContextMessageId?: string;
  taskContextHuman?: boolean;
  facts: {
    id: string;
    target: string;
    [key: string]: unknown;
  };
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

export function summarizeAttachments(args: Row): string {
  const candidates: unknown[] = [];
  for (const field of ['attachments', 'files', 'images'] as const) {
    const value = args[field];
    if (Array.isArray(value)) candidates.push(...value);
  }
  if (!candidates.length) return '';
  const labels = candidates.slice(0, 12).map((item, idx) => {
    if (typeof item === 'string') return item.split(/[/\\]/).pop() || `attachment-${idx + 1}`;
    const rec = record(item);
    const name = typeof rec.name === 'string' && rec.name.trim()
      ? rec.name.trim()
      : typeof rec.filename === 'string' && rec.filename.trim()
        ? rec.filename.trim()
        : typeof rec.path === 'string' && rec.path.trim()
          ? rec.path.trim().split(/[/\\]/).pop() || `attachment-${idx + 1}`
          : `attachment-${idx + 1}`;
    const mime = typeof rec.mime_type === 'string'
      ? rec.mime_type
      : typeof rec.media_type === 'string'
        ? rec.media_type
        : typeof rec.content_type === 'string'
          ? rec.content_type
          : typeof rec.type === 'string'
            ? rec.type
            : '';
    return mime ? `${name} (${mime})` : name;
  });
  return `[attachments: ${labels.join(', ')}]`;
}

function summarizeInteractiveCard(interactive: unknown): string {
  if (interactive === undefined || interactive === null) return '';
  let serialized = '';
  if (typeof interactive === 'string') {
    serialized = interactive.trim();
  } else {
    try {
      serialized = JSON.stringify(interactive);
    } catch {
      return '[interactive card]';
    }
  }
  if (!serialized) return '';
  const clipped = serialized.length > maxInteractiveSummaryChars
    ? `${serialized.slice(0, maxInteractiveSummaryChars)}…`
    : serialized;
  return `[interactive card] ${clipped}`;
}

function projectSentMessageText(args: Row): string {
  const parts: string[] = [];
  if (typeof args.text === 'string' && args.text.trim()) {
    parts.push(args.text.trim());
  } else if (typeof args.content === 'string' && args.content.trim()) {
    parts.push(args.content.trim());
  }
  const card = summarizeInteractiveCard(args.interactive);
  if (card) parts.push(card);
  const attachments = summarizeAttachments(args);
  if (attachments) parts.push(attachments);
  return parts.join('\n').trim();
}

/** True if a `user/message` payload can possibly yield dreaming material under any policy. */
export function isCandidateDreamingUserMessage(data: Row): boolean {
  const source = record(data.source);
  if (source.kind === 'nano-system' && source.channel === 'task-context' && typeof source.messageId === 'string') {
    return textOf(data.content).trim().length > 0;
  }
  const isHuman = source.kind === 'human';
  const isRepresented = source.kind === 'represented';
  if ((!isHuman && !isRepresented) || source.pa_agent_id || source.credentialResume || typeof source.messageId !== 'string') {
    return false;
  }
  return !/^event(:|$)|^external_event$|^event-source-diagnostic$/.test(String(source.channel));
}

/** Return normalized tool call metadata if the `tool/call` event is eligible for Dreaming pairing. */
export function isEligibleDreamingToolCall(
  data: Row,
): { callId: string; name: string; argsJson: string } | undefined {
  const callId = data.callId;
  if (typeof callId !== 'string' || !callId) return undefined;
  const name = String(data.name);
  if (data.native || !['inbox', 'read_messages', 'send_message', 'send_user_message'].includes(name)) {
    return undefined;
  }
  const argsJson = typeof data.arguments === 'string' ? data.arguments : '{}';
  if (name === 'inbox') {
    const args = parse(argsJson);
    if (args.action !== 'read') return undefined;
  }
  return { callId, name, argsJson };
}

/** Return true if a paired `tool/result` message can yield Dreaming material. */
export function isEligibleDreamingToolResult(callName: string, result: Row): boolean {
  if (result.isError !== false) return false;
  const rawResultText = textOf(result.content);
  const body = parse(rawResultText);
  if (body.ok === false || body.error || body.kind === 'external_event' || body.trust === 'untrusted_external_event') {
    return false;
  }
  if (callName === 'send_message' || callName === 'send_user_message') {
    if (body.status !== 'sent' || typeof body.message_id !== 'string') return false;
    const target = body.conversation_id ?? body.target;
    return typeof target === 'string';
  }
  return Array.isArray(body.messages);
}

function projectUserMessage(
  event: { session_id: string; conversation_id: string; turn: number; time: number },
  data: Row,
  agentId: string,
  refs: DreamingReferences,
  personal: boolean,
): ProjectedDreamingMessage | undefined {
  const { session_id: session, turn, time } = event;
  const source = record(data.source);
  // Persisted host task-context events carry authoritative task-panel human decisions.
  if (source.kind === 'nano-system' && source.channel === 'task-context' && typeof source.messageId === 'string') {
    const rawConv = typeof source.conversationId === 'string' && source.conversationId
      ? source.conversationId
      : event.conversation_id;
    const target = refs.conversationRef(agentId, rawConv);
    const refId = refs.messageRef(agentId, source.messageId);
    const text = textOf(data.content);
    if (!text.trim()) return undefined;
    return {
      session,
      turn,
      request: false,
      part: 1,
      text,
      taskContextMessageId: source.messageId,
      taskContextHuman: isHumanTaskRecord(text),
      facts: {
        id: refId,
        target,
        time,
        source: 'task-context',
        sender: { type: 'system', channel: 'task-context' },
        task_message_id: source.messageId,
      },
    };
  }
  // PA and Global IM wakes are system inputs. PA ownership comes exclusively from the Inbox.
  const isHuman = source.kind === 'human';
  const represented = !personal && source.kind === 'represented'
    ? (representedPrincipal({ type: 'agent', represents: source.represents }) ?? representedPrincipal(source.sender))
    : undefined;
  if (personal || (!isHuman && !represented) || source.pa_agent_id || source.credentialResume ||
      typeof source.messageId !== 'string' || /^event(:|$)|^external_event$|^event-source-diagnostic$/.test(String(source.channel))) {
    return undefined;
  }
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
  return { session, turn, request: true, part: 1, text, facts };
}

function projectToolResult(
  event: { session_id: string; turn: number; time: number },
  result: Row,
  call: { name: string; args: Row; callId: string },
  personal: boolean,
): { messages: ProjectedDreamingMessage[]; hasTaskGraph: boolean } {
  const { session_id: session, turn, time } = event;
  if (result.isError !== false) return { messages: [], hasTaskGraph: false };
  const rawResultText = textOf(result.content);
  const body = parse(rawResultText);
  if (body.ok === false || body.error || body.kind === 'external_event' || body.trust === 'untrusted_external_event') {
    return { messages: [], hasTaskGraph: false };
  }
  if (call.name === 'send_message' || call.name === 'send_user_message') {
    if (body.status !== 'sent' || typeof body.message_id !== 'string') return { messages: [], hasTaskGraph: false };
    const target = body.conversation_id ?? body.target;
    if (typeof target !== 'string') return { messages: [], hasTaskGraph: false };
    const projectedText = projectSentMessageText(call.args);
    if (!projectedText) return { messages: [], hasTaskGraph: false };
    return {
      hasTaskGraph: false,
      messages: [{
        session,
        turn,
        request: false,
        part: 1,
        text: projectedText,
        facts: {
          id: body.message_id,
          target,
          time,
          source: call.name,
          sender: 'assistant',
          status: 'sent',
          ...(call.args.interactive !== undefined ? { interactive: true } : {}),
        },
      }],
    };
  }
  if (!Array.isArray(body.messages)) return { messages: [], hasTaskGraph: false };
  const hasTaskGraph = rawResultText.includes('task_graph');
  const inbox = call.name === 'inbox';
  const out: ProjectedDreamingMessage[] = [];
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
      out.push({ session, turn, request, part, text, facts });
    }
  }
  return { messages: out, hasTaskGraph };
}

/** Only host receipts and verified human, non-PA represented, or durable host task-context records contribute text. */
function* messages(
  events: Iterable<SourceEvent>,
  agentId: string,
  refs: DreamingReferences,
  personal: boolean,
  collected: { taskReads: DreamingTaskReadRef[]; taskReadKeys: Set<string>; readTaskSignals: DreamingReadTaskSignal[] },
) {
  const calls = new Map<string, { name: string; args: Row; callId: string }>();
  for (const event of events) {
    const data = parse(event.payload_json);
    const { session_id: session, turn } = event;
    if (event.type === 'user/message') {
      const projected = projectUserMessage(event, data, agentId, refs, personal);
      if (projected) yield projected;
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
      if (name !== 'inbox' || args.action === 'read') calls.set(key, { name, args, callId });
      continue;
    }
    const call = calls.get(key);
    calls.delete(key);
    if (!call) continue;
    const { messages: projected, hasTaskGraph } = projectToolResult(event, result, call, personal);
    // Collect host-authoritative task-read references from both inbox(read) and read_messages (matches DSH dreaming.ts:525).
    if (hasTaskGraph) {
      const readKey = `${session}\0${call.callId}`;
      if (!collected.taskReadKeys.has(readKey)) {
        collected.taskReadKeys.add(readKey);
        collected.taskReads.push({ sessionId: session, callId: call.callId });
      }
    }
    for (const msg of projected) yield msg;
  }
}

/** Select a bounded batch from indexed `dreaming_pending_events` and compute safe pruning metadata. */
export function selectDreamingBatchFromPending(
  pending: Iterable<PendingDreamingEvent>,
  agentId: string,
  refs: DreamingReferences,
  consumed: (key: string) => boolean,
  policy?: SourceEligibility,
  request?: DreamingRequest,
  excludeTaskContextIds?: ReadonlySet<string>,
) {
  const personal = Boolean(policy);
  const keys = new Set<string>();
  const lines: string[] = [];
  const substantiveChunks: string[] = [];
  const collected = {
    taskReads: [] as DreamingTaskReadRef[],
    taskReadKeys: new Set<string>(),
    readTaskSignals: [] as DreamingReadTaskSignal[],
  };
  const seenTaskSignalIds = new Set<string>();
  const prunableNowRowIds: number[] = [];
  const prunableOnConfirm: Array<{ rowId: number; keys: string[] }> = [];
  let remaining = 32_000;
  let matched = false;
  let requestUnseen = false;
  let requestPending = false;
  let full = false;

  for (const row of pending) {
    if (row.source_withdrawn === 1) {
      prunableNowRowIds.push(row.event_rowid);
      continue;
    }
    // Inputs with status='withdrawn' are reversible; skip now without pruning.
    if (row.input_withdrawn === 1) {
      continue;
    }

    const data = parse(row.payload_json);
    let rowMessages: ProjectedDreamingMessage[];
    let taskReadCallId: string | undefined;
    if (row.kind === 'user/message') {
      const projected = projectUserMessage(row, data, agentId, refs, personal);
      rowMessages = projected ? [projected] : [];
    } else {
      const result = record(data.message);
      const callId = typeof result.toolCallId === 'string'
        ? result.toolCallId
        : (row.source_id.startsWith('call:') ? row.source_id.slice(5) : '');
      const callName = row.call_name ?? '';
      const callArgs = (callName === 'send_message' || callName === 'send_user_message')
        ? parse(row.call_args_json)
        : {};
      const projected = projectToolResult(row, result, { name: callName, args: callArgs, callId }, personal);
      rowMessages = projected.messages;
      if (projected.hasTaskGraph && callId) taskReadCallId = callId;
    }

    let rowRetained = false;
    let rowHasUnconsumed = false;
    const rowKeys: string[] = [];

    for (let msgIdx = 0; msgIdx < rowMessages.length; msgIdx += 1) {
      const msg = rowMessages[msgIdx]!;
      const { target, id } = msg.facts;
      const base = target.replace(/^conversation:/, '').split(':')[0];
      if (!base || !id || !msg.text.trim()) continue;
      if (policy && (!policy.allowed.includes(base) || policy.excluded.includes(base))) {
        rowRetained = true;
        continue;
      }
      const taskMessageId = msg.taskContextMessageId;
      if (taskMessageId && excludeTaskContextIds?.has(taskMessageId)) {
        rowRetained = true;
        continue;
      }
      const direct = request && msg.request && msg.session === request.sessionId && msg.turn === request.turn && id === request.requestRef;
      if (direct) matched = true;
      let includedAnyPart = false;
      for (let offset = 0; offset < msg.text.length; offset += inboxPartSize) {
        const text = msg.text.slice(offset, offset + inboxPartSize);
        const part = msg.part + offset / inboxPartSize;
        const key = JSON.stringify([id, part]);
        if (consumed(key)) continue;
        rowHasUnconsumed = true;
        if (direct) requestUnseen = true;
        if (keys.has(key)) {
          rowKeys.push(key);
          continue;
        }
        const line = JSON.stringify({ ...msg.facts, part, text });
        if (full || line.length + 1 > remaining) {
          full = true;
          rowRetained = true;
          if (direct) requestPending = true;
          break;
        }
        keys.add(key);
        lines.push(line);
        substantiveChunks.push(text);
        includedAnyPart = true;
        remaining -= line.length + 1;
        rowKeys.push(key);
      }
      if (includedAnyPart && taskMessageId && !seenTaskSignalIds.has(taskMessageId)) {
        seenTaskSignalIds.add(taskMessageId);
        collected.readTaskSignals.push({
          messageId: taskMessageId,
          ref: id,
          human: Boolean(msg.taskContextHuman),
        });
      }
      if (full && (!request || requestPending)) {
        if (msgIdx < rowMessages.length - 1) rowRetained = true;
        break;
      }
    }

    if (taskReadCallId && rowHasUnconsumed) {
      const readKey = `${row.session_id}\0${taskReadCallId}`;
      if (!collected.taskReadKeys.has(readKey)) {
        collected.taskReadKeys.add(readKey);
        collected.taskReads.push({ sessionId: row.session_id, callId: taskReadCallId });
      }
    }

    if (!rowRetained) {
      if (rowKeys.length === 0) {
        prunableNowRowIds.push(row.event_rowid);
      } else {
        prunableOnConfirm.push({ rowId: row.event_rowid, keys: rowKeys });
      }
    }

    if (full && (!request || requestPending)) break;
  }

  const reason = request && !matched ? 'invalid_request_ref'
    : request && !requestUnseen ? 'already_processed'
    : !keys.size ? 'no_new_transcript' : undefined;
  const substantiveTokens = substantiveChunks.length
    ? estimateDreamingInputTokens(substantiveChunks.join('\n'))
    : 0;
  return {
    transcript: lines.join('\n'),
    keys: [...keys],
    more: full,
    requestPending,
    reason,
    substantiveTokens,
    taskReads: collected.taskReads,
    readTaskSignals: collected.readTaskSignals,
    matched,
    requestUnseen,
    prunableNowRowIds,
    prunableOnConfirm,
  };
}

/** Select a bounded batch without advancing progress over excluded, failed or omitted material. */
export function selectDreamingBatch(
  events: Iterable<SourceEvent>,
  agentId: string,
  refs: DreamingReferences,
  consumed: (key: string) => boolean,
  policy?: SourceEligibility,
  request?: DreamingRequest,
  excludeTaskContextIds?: ReadonlySet<string>,
) {
  const keys = new Set<string>();
  const lines: string[] = [];
  const substantiveChunks: string[] = [];
  const collected = {
    taskReads: [] as DreamingTaskReadRef[],
    taskReadKeys: new Set<string>(),
    readTaskSignals: [] as DreamingReadTaskSignal[],
  };
  const seenTaskSignalIds = new Set<string>();
  let remaining = 32_000;
  let matched = false;
  let requestUnseen = false;
  let requestPending = false;
  let full = false;
  for (const msg of messages(events, agentId, refs, Boolean(policy), collected)) {
    const { target, id } = msg.facts;
    const base = target.replace(/^conversation:/, '').split(':')[0];
    if (!base || !id || !msg.text.trim() || (policy && (!policy.allowed.includes(base) || policy.excluded.includes(base)))) continue;
    const taskMessageId = 'taskContextMessageId' in msg ? msg.taskContextMessageId : undefined;
    if (taskMessageId && excludeTaskContextIds?.has(taskMessageId)) continue;
    const direct = request && msg.request && msg.session === request.sessionId && msg.turn === request.turn && id === request.requestRef;
    if (direct) matched = true;
    // Message references are stable per agent across inbox, history and send receipts.
    let includedAnyPart = false;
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
      substantiveChunks.push(text);
      includedAnyPart = true;
      remaining -= line.length + 1;
    }
    if (includedAnyPart && taskMessageId && !seenTaskSignalIds.has(taskMessageId)) {
      seenTaskSignalIds.add(taskMessageId);
      collected.readTaskSignals.push({
        messageId: taskMessageId,
        ref: id,
        human: Boolean('taskContextHuman' in msg && msg.taskContextHuman),
      });
    }
    if (full && (!request || requestPending)) break;
  }
  const reason = request && !matched ? 'invalid_request_ref'
    : request && !requestUnseen ? 'already_processed'
    : !keys.size ? 'no_new_transcript' : undefined;
  const substantiveTokens = substantiveChunks.length
    ? estimateDreamingInputTokens(substantiveChunks.join('\n'))
    : 0;
  return {
    transcript: lines.join('\n'),
    keys: [...keys],
    more: full,
    requestPending,
    reason,
    substantiveTokens,
    taskReads: collected.taskReads,
    readTaskSignals: collected.readTaskSignals,
  };
}
