import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm';
import { isHumanSource, scopedChatEvents } from '../input-source.js';
import { tokenCost } from './codex-context.js';

type Row = Record<string, unknown>;
export interface RetainedInstructions { units: Row[]; incomplete: boolean }
const body = (content: readonly ContentBlock[]) => content.filter(block => block.type === 'text').map(block => block.text).join('\n');
const record = (value: unknown): Row | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;

/** Recover original human units from durable events, never from generated summaries.
 *
 * Args:
 *   agent: Parent whose original events remain available after compaction.
 *   inherited: Host-projected original delegation evidence.
 *   fromSeq: Optional first event of the delegation turn.
 *   ownerId: PA owner; limits retained human sources to that owner when present.
 * Returns:
 *   Original messages with their immediate interpretation context and provenance.
 */
export function retainInstructions(agent: Agent, inherited: Row[] = [], ownerId?: string, fromSeq = -1): RetainedInstructions {
  const units: Row[] = [];
  let incomplete=false;
  const events = scopedChatEvents(agent.session.snapshotEvents());
  let previous: Row | undefined;
  const calls = new Map<string, string>();
  const sendCalls = new Map<string, { target: string; text: string }>();
  const lastSentByTarget = new Map<string, { assistant: string; message_id?: string; target: string }>();
  const messages = new Map<string, Row>();
  const fragments = new Map<string, { unit: Row; parts: Map<number, unknown[]>; total: number }>();
  const pending = new Set<Row>();
  const normTarget = (value: unknown) => (typeof value === 'string' ? value.replace(/^conversation:/, '').trim() : '');
  const recordSentCall = (callId: string, args: unknown) => {
    const parsed = typeof args === 'string' ? (() => { try { return record(JSON.parse(args)); } catch { return undefined; } })() : record(args);
    const target = normTarget(parsed?.target);
    const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
    if (target && text) sendCalls.set(callId, { target, text });
  };
  const recordSentResult = (callId: string, rawText: string) => {
    const sent = sendCalls.get(callId);
    if (!sent) return;
    try {
      const res = record(JSON.parse(rawText));
      if (res?.status !== 'sent') return;
      const entry = {
        assistant: sent.text,
        ...(typeof res.message_id === 'string' ? { message_id: res.message_id } : {}),
        target: normTarget(res.conversation_id) || normTarget(res.target) || sent.target,
      };
      for (const key of new Set([sent.target, normTarget(res.target), normTarget(res.conversation_id)].filter(Boolean))) {
        lastSentByTarget.set(key, entry);
      }
    } catch { /* Non-structured results cannot attest delivery. */ }
  };
  const eligible = (sender: Row | undefined) => !ownerId || sender?.is_owner === true || sender?.id === ownerId || sender?.user_id === ownerId;
  const addPage = (page: Row, observation: string) => {
    if (!Array.isArray(page.messages)) return;
    let preceding: Row | undefined;
    for (const value of page.messages) {
      const message = record(value); if (!message) continue;
      const sender = record(message.sender);
      const source = record(message.source);
      const conversation = source?.conversation_id ?? page.conversation_id ?? page.target;
      const id = String(message.message_id ?? message.id ?? '');
      const key = `${conversation ?? ''}:${id}`;
      // Intentionally truncated search_messages previews are not complete instructions
      // and must neither pollute the complete-message cache nor trigger incomplete warnings.
      if (message.snippet_truncated === true) {
        preceding = undefined;
        continue;
      }
      const partial = message.partial || message.complete_message === false;
      if (id && !partial) messages.set(key, message);
      // A search page can contain non-adjacent hits from different conversations.
      const immediate = source ? undefined : preceding;
      preceding = partial ? undefined : message;
      if ((sender?.type ?? sender?.kind) !== 'user' || !eligible(sender)) continue;
      const quote=record(message.reply_to);
      const replyId = quote?.message_id ?? (typeof message.reply_to === 'string' ? message.reply_to : message.reply_to_message_id);
      const reply = replyId ? messages.get(`${conversation ?? ''}:${replyId}`) : undefined;
      const convKey = normTarget(conversation);
      const sentBefore = !replyId && !immediate && convKey ? lastSentByTarget.get(convKey) : undefined;
      if (sentBefore && convKey) lastSentByTarget.delete(convKey);
      const unit = {id: key, original_message: message,
        context: {conversation_id: conversation, conversation_type: source?.conversation_type ?? page.conversation_type, delivery: source?.delivery ?? page.delivery, observation},
        ...(replyId ? {reply_target: reply ?? quote ?? {id: replyId, unavailable: true}} : immediate ? {preceding_message:immediate} : sentBefore ? {preceding_sent_message:sentBefore} : {})};
      if (!partial) { units.push(unit); continue; }
      // Inbox pages number individual parts; conversations can coalesce a range per page.
      const range = record(message.partial);
      const first = Number(range ? range.first_part : message.part), last = Number(range ? range.last_part : message.part);
      const total = Number(range ? range.total_parts : message.parts);
      if (!id || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || !Number.isSafeInteger(total)
        || first < 1 || last < first || last > total || !Array.isArray(message.content) || range && message.content.length !== last-first+1) {
        incomplete = true; continue;
      }
      let assembly = fragments.get(key);
      if (!assembly) {
        assembly = {unit, parts: new Map(), total};
        fragments.set(key, assembly);
        // Reserve the original order while later tool pages supply the remaining parts.
        units.push(unit); pending.add(unit);
      }
      if (assembly.total !== total) { incomplete = true; continue; }
      if (range) message.content.forEach((block, index) => assembly.parts.set(first + index, [block]));
      else assembly.parts.set(first, message.content);
      if (assembly.parts.size === total) {
        const {partial: _partial, part: _part, parts: _parts, ...original} = assembly.unit.original_message as Row;
        assembly.unit.original_message = {...original, content: Array.from({length: total}, (_, index) => assembly.parts.get(index + 1)!).flat()};
        messages.set(key, assembly.unit.original_message as Row);
        pending.delete(assembly.unit);
      }
    }
  };
  for (const row of inherited) {
    if(record(row.retained_instruction)){units.push(row.retained_instruction as Row);continue;}
    const origin = record(row.origin);
    if(origin?.kind==='compact-checkpoint'&&!units.length)incomplete=true;
    if (origin?.kind === 'human' && (!ownerId || origin.actorId === ownerId || eligible(record(origin.sender)))) units.push({id: origin.messageId ?? row.id, original_message: row, inherited: true});
    for (const name of ['inbox_result','conversations_result','read_messages_result','search_messages_result']) { const page = record(row[name]); if (page) addPage(page, 'restored'); }
  }
  for (const event of events) {
    if (event.seq < fromSeq) continue;
    if(event.type==='compaction/start'&&!units.length)incomplete=true;
    if (event.type === 'assistant/message') {
      const message = event.data.message;
      if (body(message.content)) previous = {assistant: body(message.content), id: message.id, visibility: ownerId ? 'private' : 'context'};
      for (const block of message.content) if (block.type === 'tool-call') {
        calls.set(block.id, block.name);
        if (block.name === 'send_message') recordSentCall(block.id, block.arguments);
      }
    } else if (event.type === 'user/message') {
      const message = event.data;
      if(message.source.kind==='compact-checkpoint'&&!units.length)incomplete=true;
      if (message.source.kind === 'nano-system' && message.source.humanTaskControl) {
        units.push({id:message.source.messageId, session_id:agent.id, human_task_control:message.source.humanTaskControl});
      }
      if (!isHumanSource(message.source) || ownerId && message.source.actorId !== ownerId) { previous=undefined;continue; }
      units.push({id: message.source.messageId, session_id: agent.id, original_message: {id: message.id, user: message.source.directHumanText ?? body(message.content), source: message.source}, ...(previous ? {preceding_assistant: previous} : {})});
      previous = undefined;
    } else if (event.type === 'tool/result' && !event.data.message.isError) {
      const message = event.data.message;
      const toolName = calls.get(message.toolCallId) ?? '';
      if (toolName === 'send_message') { recordSentResult(message.toolCallId, body(message.content)); continue; }
      if (!['inbox','conversations','read_messages','search_messages'].includes(toolName)) continue;
      try { const page = record(JSON.parse(body(message.content))); if (page) addPage(page, 'restored'); } catch { /* Non-structured results cannot attest human origin. */ }
    } else if (event.type === 'tool/ptc-dispatch-start' && event.data.name === 'send_message') {
      recordSentCall(event.data.subCallId, event.data.arguments);
    } else if (event.type === 'tool/ptc-dispatch' && !event.data.isError) {
      if (event.data.name === 'send_message') { recordSentResult(event.data.subCallId, body(event.data.content)); continue; }
      if (!['inbox','conversations','read_messages','search_messages'].includes(event.data.name)) continue;
      try { const page = record(JSON.parse(body(event.data.content))); if (page) addPage(page, 'restored'); } catch { /* Same provenance rule for PTC. */ }
    }
  }
  const unique = [...new Map(units.filter(unit => !pending.has(unit)).map(unit => [JSON.stringify(unit), unit])).values()];
  return {units: unique, incomplete: incomplete || pending.size > 0};
}

function unitTextsPresentIn(unit: Row, surface: string): boolean {
  if (!surface || surface.includes('<guardian_truncated')) return false;
  const orig = record(unit.original_message);
  if (!orig) return false;
  let text = '';
  if (typeof orig.user === 'string') text = orig.user;
  else if (Array.isArray(orig.content)) {
    text = orig.content
      .map(part => {
        const b = record(part);
        return b?.type === 'text' && typeof b.text === 'string' ? b.text : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (!text || !surface.includes(text)) return false;
  const origId = typeof orig.id === 'string' ? orig.id : typeof orig.message_id === 'string' ? orig.message_id : '';
  if (origId && !surface.includes(`msg=${origId}`) && !surface.includes(`"id":"${origId}"`) && !surface.includes(`"messageId":"${origId}"`)) {
    return false;
  }
  const sent = record(unit.preceding_sent_message);
  if (sent && typeof sent.assistant === 'string' && !surface.includes(sent.assistant)) return false;
  return true;
}

/** Select complete recent units and resend those absent from the actual reviewer surface. */
export function retainedEnvelope(retained: RetainedInstructions, history: readonly Message[], budget: number, currentTranscript = ''): string {
  const selected: { unit: Row; serialized: string }[] = [];
  const warning='<instructions_incomplete>Original instruction evidence is incomplete. Remaining permissions are not the complete authorization; omitted restrictions or withdrawals may exist.</instructions_incomplete>';
  const render=(units:string[],incomplete:boolean)=>`<original_instructions>\n${units.join('\n')}\n${incomplete?warning:''}\n</original_instructions>\n`;
  let omitted = retained.incomplete;
  const seen = new Set<string>();
  // The newest projection wins when a live root unit also exists in the spawn snapshot.
  for (const unit of [...retained.units].reverse()) {
    const serialized = JSON.stringify(unit);
    if (seen.has(serialized)) continue;
    seen.add(serialized);
    if (tokenCost(render([serialized, ...selected.map(s => s.serialized)], true)) > budget) { omitted = true; break; }
    selected.unshift({ unit, serialized });
  }
  const visible = history.flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text));
  const combinedSurface = [...visible, ...(currentTranscript ? [currentTranscript] : [])].join('\n');
  const missing = selected
    .filter(({ unit, serialized }) => !visible.some(text => text.includes(serialized)) && !unitTextsPresentIn(unit, combinedSurface))
    .map(({ serialized }) => serialized);
  if (!missing.length && !omitted) return '';
  return render(missing,omitted);
}
