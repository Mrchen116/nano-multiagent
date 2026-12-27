import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm';
import { representedPrincipal } from '@nano/product-contracts/pa-representation';
import { isHumanSource, isPrincipalSource, isRepresentedSource, scopedChatEvents } from '../input-source.js';
import { tokenCost } from './codex-context.js';

type Row = Record<string, unknown>;

export const DEFAULT_PA_RETAINED_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
export const DEFAULT_PA_PER_CONVERSATION_BUDGET = 3072;
const PRECEDING_CONTEXT_LIMIT = 5;
const PA_SCOPE_HEADER =
  '<!-- Scope: owner-participant instructions & multi-message context from the last 3 days (earlier history is outside this section; observer chats excluded). -->';
const INCOMPLETE_WARNING =
  '<instructions_incomplete>Original instruction evidence is incomplete. Remaining permissions are not the complete authorization; omitted restrictions or withdrawals may exist.</instructions_incomplete>';
const OLDER_TRIMMED_WARNING =
  '<instructions_incomplete reason="older_history_trimmed">Earlier turns in this 3-day window were trimmed to fit the per-conversation/total budget; the newest messages in each active conversation remain intact above.</instructions_incomplete>';
const NON_PA_OLDER_TRIMMED_WARNING =
  '<instructions_incomplete reason="older_history_trimmed">Earlier turns were trimmed to fit the budget; the newest messages remain intact above.</instructions_incomplete>';

export interface RetainedInstructions {
  units: Row[];
  incomplete: boolean;
  isPersonal?: boolean;
}

export interface RetainInstructionsOptions {
  maxAgeMs?: number;
  now?: number;
}

export interface RetainedEnvelopeOptions {
  perConversationBudget?: number;
  isPersonal?: boolean;
}

interface SegmentMessage {
  key: string;
  id?: string;
  role: 'owner' | 'user' | 'assistant' | 'agent' | 'system';
  is_owner?: boolean;
  sender?: Row;
  text: string;
  created_at?: string;
  timestamp_ms?: number;
  reply_to?: string;
  reply_target?: Row;
  sent_by_pa?: boolean;
  order: number;
  original?: Row;
}

interface ConversationMeta {
  conversation_id: string;
  conversation_type?: unknown;
  delivery?: unknown;
  observation?: string;
}

const body = (content: readonly ContentBlock[]) =>
  content.filter(block => block.type === 'text').map(block => block.text).join('\n');
const record = (value: unknown): Row | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : undefined;
const normTarget = (value: unknown) => (typeof value === 'string' ? value.replace(/^conversation:/, '').trim() : '');

function messageContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  return content
    .map(part => {
      const b = record(part);
      if (!b) return String(part ?? '');
      if (b.type === 'text' && typeof b.text === 'string') return b.text;
      return JSON.stringify(b);
    })
    .filter(Boolean)
    .join('\n');
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function extractMaxTimestamp(events: readonly unknown[], inherited: readonly Row[]): number | undefined {
  let maxTs: number | undefined;
  const bump = (candidate: number | undefined) => {
    if (candidate !== undefined && (maxTs === undefined || candidate > maxTs)) maxTs = candidate;
  };
  const scanPage = (page: Row | undefined) => {
    if (!page || !Array.isArray(page.messages)) return;
    for (const raw of page.messages) {
      const msg = record(raw);
      if (!msg) continue;
      bump(parseTimestampMs(msg.created_at ?? msg.timestamp));
    }
  };
  for (const row of inherited) {
    bump(parseTimestampMs(row.timestamp_ms ?? row.created_at));
    const ret = record(row.retained_instruction);
    if (ret) {
      bump(parseTimestampMs(ret.timestamp_ms));
      if (Array.isArray(ret.segment_messages)) {
        for (const sm of ret.segment_messages) {
          const item = record(sm);
          if (item) bump(parseTimestampMs(item.timestamp_ms ?? item.created_at));
        }
      }
    }
    for (const name of ['inbox_result', 'conversations_result', 'read_messages_result', 'search_messages_result']) {
      scanPage(record(row[name]));
    }
  }
  for (const ev of events) {
    const rec = record(ev);
    if (!rec) continue;
    bump(parseTimestampMs(rec.ts ?? rec.timestamp));
    const data = record(rec.data);
    if (rec.type === 'user/message' && data) {
      const src = record(data.source);
      bump(parseTimestampMs(src?.timestamp ?? data.created_at));
    } else if (rec.type === 'tool/result' && data) {
      const msg = record(data.message);
      if (msg && !msg.isError && Array.isArray(msg.content)) {
        try {
          const parsed = record(JSON.parse(body(msg.content as ContentBlock[])));
          scanPage(parsed);
        } catch { /* ignore */ }
      }
    } else if (rec.type === 'tool/ptc-dispatch' && data && !data.isError && Array.isArray(data.content)) {
      try {
        const parsed = record(JSON.parse(body(data.content as ContentBlock[])));
        scanPage(parsed);
      } catch { /* ignore */ }
    }
  }
  return maxTs;
}

/** Recover original human units from durable events, never from generated summaries.
 *
 * Args:
 *   agent: Parent whose original events remain available after compaction.
 *   inherited: Host-projected original delegation evidence.
 *   ownerId: PA owner; when present, enables PA mode (3-day window anchored to latest
 *     event timestamp, participant-only filtering, and multi-message merged timelines).
 *   fromSeq: Optional first event of the delegation turn.
 *   options: Optional window size or fixed anchor timestamp override.
 * Returns:
 *   Original messages with their conversation context and provenance.
 */
export function retainInstructions(
  agent: Agent,
  inherited: Row[] = [],
  ownerId?: string,
  fromSeq = -1,
  options: RetainInstructionsOptions = {},
): RetainedInstructions {
  const isPersonal = Boolean(ownerId);
  const events = scopedChatEvents(agent.session.snapshotEvents());
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_PA_RETAINED_MAX_AGE_MS;
  const anchorMs = isPersonal ? (options.now ?? extractMaxTimestamp(events, inherited)) : undefined;
  const cutoffMs = anchorMs !== undefined ? anchorMs - maxAgeMs : undefined;
  const inWindow = (ts: number | undefined): boolean =>
    cutoffMs === undefined || ts === undefined || ts >= cutoffMs;

  if (!isPersonal) {
    return retainNonPersonalInstructions(agent, events, inherited, fromSeq);
  }

  let incomplete = false;
  let seqCounter = 0;
  const nextOrder = () => ++seqCounter;

  const inheritedUnits: Row[] = [];
  const standaloneUnits: Row[] = [];
  const calls = new Map<string, string>();
  const sendCalls = new Map<string, { target: string; text: string }>();
  const messagesByKey = new Map<string, Row>();
  const fragments = new Map<string, {
    key: string;
    convKey: string;
    meta: ConversationMeta;
    message: Row;
    parts: Map<number, unknown[]>;
    total: number;
    ts?: number;
    order: number;
  }>();
  const pendingFragmentKeys = new Set<string>();

  // Per-conversation continuous timeline (including '__direct__' for direct session messages).
  const timelines = new Map<string, { meta: ConversationMeta; entries: SegmentMessage[]; indexByKey: Map<string, number>; ownerKeys: Set<string> }>();
  const ensureTimeline = (convKey: string, meta?: Partial<ConversationMeta>) => {
    let tl = timelines.get(convKey);
    if (!tl) {
      tl = {
        meta: {
          conversation_id: convKey,
          conversation_type: meta?.conversation_type,
          delivery: meta?.delivery ?? 'participant',
          observation: meta?.observation,
        },
        entries: [],
        indexByKey: new Map(),
        ownerKeys: new Set(),
      };
      timelines.set(convKey, tl);
    } else if (meta) {
      if (meta.conversation_type && !tl.meta.conversation_type) tl.meta.conversation_type = meta.conversation_type;
      if (meta.delivery && !tl.meta.delivery) tl.meta.delivery = meta.delivery;
      if (meta.observation) tl.meta.observation = meta.observation;
    }
    return tl;
  };
  const pushTimelineEntry = (convKey: string, entry: SegmentMessage, isOwnerMessage: boolean, meta?: Partial<ConversationMeta>) => {
    const tl = ensureTimeline(convKey, meta);
    const existingIdx = tl.indexByKey.get(entry.key);
    if (existingIdx !== undefined) {
      tl.entries[existingIdx] = { ...tl.entries[existingIdx]!, ...entry };
      if (isOwnerMessage) tl.ownerKeys.add(entry.key);
      return;
    }
    tl.indexByKey.set(entry.key, tl.entries.length);
    tl.entries.push(entry);
    if (isOwnerMessage) tl.ownerKeys.add(entry.key);
  };

  const hasAnyRetainedSoFar = () => {
    if (inheritedUnits.length > 0 || standaloneUnits.length > 0) return true;
    for (const tl of timelines.values()) {
      if (tl.ownerKeys.size > 0) return true;
    }
    return false;
  };

  const eligible = (sender: Row | undefined) =>
    sender?.is_owner === true || sender?.id === ownerId || sender?.user_id === ownerId;

  const recordSentCall = (callId: string, args: unknown) => {
    const parsed = typeof args === 'string'
      ? (() => { try { return record(JSON.parse(args)); } catch { return undefined; } })()
      : record(args);
    const target = normTarget(parsed?.target);
    const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
    if (target && text) sendCalls.set(callId, { target, text });
  };

  const recordSentResult = (callId: string, rawText: string, eventTs?: number) => {
    const sent = sendCalls.get(callId);
    if (!sent) return;
    try {
      const res = record(JSON.parse(rawText));
      if (res?.status !== 'sent') return;
      const convKey = normTarget(res.conversation_id) || normTarget(res.target) || sent.target;
      if (!convKey) return;
      const msgId = typeof res.message_id === 'string' ? res.message_id : `sent_${callId}`;
      const key = `${convKey}:${msgId}`;
      if (!inWindow(eventTs)) return;
      pushTimelineEntry(
        convKey,
        {
          key,
          id: msgId,
          role: 'assistant',
          text: sent.text,
          sent_by_pa: true,
          timestamp_ms: eventTs,
          order: nextOrder(),
        },
        false,
        { conversation_id: convKey, delivery: 'participant' },
      );
    } catch { /* Non-structured results cannot attest delivery. */ }
  };

  const addPage = (page: Row, observation: string, eventTs?: number) => {
    if (!Array.isArray(page.messages)) return;
    for (const value of page.messages) {
      const message = record(value);
      if (!message) continue;
      const sender = record(message.sender);
      const source = record(message.source);
      const delivery = source?.delivery ?? page.delivery;
      // PA mode excludes observer chats completely.
      if (delivery === 'observer') continue;

      const conversation = String(source?.conversation_id ?? page.conversation_id ?? page.target ?? '');
      const convKey = normTarget(conversation) || 'unknown';
      const id = String(message.message_id ?? message.id ?? '');
      const key = id ? `${convKey}:${id}` : `${convKey}:anon_${nextOrder()}`;
      const msgTs = parseTimestampMs(message.created_at ?? message.timestamp) ?? eventTs;

      // Intentionally truncated search_messages previews are not complete instructions.
      if (message.snippet_truncated === true) continue;

      const partial = message.partial || message.complete_message === false;
      const isUserOwner = (sender?.type ?? sender?.kind) === 'user' && eligible(sender);

      if (!inWindow(msgTs)) continue;

      if (partial) {
        if (!isUserOwner) continue;
        const range = record(message.partial);
        const first = Number(range ? range.first_part : message.part);
        const last = Number(range ? range.last_part : message.part);
        const total = Number(range ? range.total_parts : message.parts);
        if (
          !id ||
          !Number.isSafeInteger(first) ||
          !Number.isSafeInteger(last) ||
          !Number.isSafeInteger(total) ||
          first < 1 ||
          last < first ||
          last > total ||
          !Array.isArray(message.content) ||
          (range && message.content.length !== last - first + 1)
        ) {
          incomplete = true;
          continue;
        }
        let assembly = fragments.get(key);
        if (!assembly) {
          assembly = {
            key,
            convKey,
            meta: {
              conversation_id: convKey,
              conversation_type: source?.conversation_type ?? page.conversation_type,
              delivery: delivery ?? 'participant',
              observation,
            },
            message,
            parts: new Map(),
            total,
            ts: msgTs,
            order: nextOrder(),
          };
          fragments.set(key, assembly);
          pendingFragmentKeys.add(key);
        }
        if (assembly.total !== total) {
          incomplete = true;
          continue;
        }
        if (range) message.content.forEach((block, index) => assembly!.parts.set(first + index, [block]));
        else assembly.parts.set(first, message.content);

        if (assembly.parts.size === total) {
          const { partial: _p, part: _part, parts: _parts, ...original } = assembly.message;
          const reassembled: Row = {
            ...original,
            content: Array.from({ length: total }, (_, index) => assembly!.parts.get(index + 1)!).flat(),
          };
          messagesByKey.set(key, reassembled);
          pendingFragmentKeys.delete(key);
          const quote = record(reassembled.reply_to);
          const replyId = quote?.message_id ?? (typeof reassembled.reply_to === 'string' ? reassembled.reply_to : reassembled.reply_to_message_id);
          const reply = replyId ? messagesByKey.get(`${convKey}:${replyId}`) : undefined;
          const entry: SegmentMessage = {
            key,
            id,
            role: 'owner',
            is_owner: true,
            sender,
            text: messageContentText(reassembled.content),
            created_at: typeof reassembled.created_at === 'string' ? reassembled.created_at : undefined,
            timestamp_ms: assembly.ts,
            ...(replyId ? { reply_to: String(replyId), reply_target: reply ?? quote ?? { id: replyId, unavailable: true } } : {}),
            order: assembly.order,
            original: reassembled,
          };
          if (source) {
            // Search hits are non-adjacent across conversations: store as standalone unit.
            standaloneUnits.push({
              id: key,
              conversation_id: convKey,
              context: assembly.meta,
              original_message: reassembled,
              segment_messages: [entry],
              timestamp_ms: assembly.ts,
              order: assembly.order,
            });
          } else {
            pushTimelineEntry(convKey, entry, true, assembly.meta);
          }
        }
        continue;
      }

      if (id) messagesByKey.set(key, message);
      const quote = record(message.reply_to);
      const replyId = quote?.message_id ?? (typeof message.reply_to === 'string' ? message.reply_to : message.reply_to_message_id);
      const reply = replyId ? messagesByKey.get(`${convKey}:${replyId}`) : undefined;
      const role: SegmentMessage['role'] = isUserOwner
        ? 'owner'
        : (sender?.type ?? sender?.kind) === 'user'
          ? 'user'
          : (sender?.type ?? sender?.kind) === 'agent'
            ? 'agent'
            : 'system';

      const entry: SegmentMessage = {
        key,
        id: id || undefined,
        role,
        ...(typeof sender?.is_owner === 'boolean' ? { is_owner: sender.is_owner } : isUserOwner ? { is_owner: true } : {}),
        ...(sender ? { sender } : {}),
        text: messageContentText(message.content),
        created_at: typeof message.created_at === 'string' ? message.created_at : undefined,
        timestamp_ms: msgTs,
        ...(replyId ? { reply_to: String(replyId), reply_target: reply ?? quote ?? { id: replyId, unavailable: true } } : {}),
        order: nextOrder(),
        original: message,
      };

      // A search_messages page can carry non-adjacent hits from different conversations (`message.source` present).
      if (source) {
        if (isUserOwner) {
          standaloneUnits.push({
            id: key,
            conversation_id: convKey,
            context: {
              conversation_id: convKey,
              conversation_type: source.conversation_type ?? page.conversation_type,
              delivery: delivery ?? 'participant',
              observation,
            },
            original_message: message,
            segment_messages: [entry],
            timestamp_ms: msgTs,
            order: entry.order,
          });
        }
        continue;
      }

      pushTimelineEntry(convKey, entry, isUserOwner, {
        conversation_id: convKey,
        conversation_type: page.conversation_type,
        delivery: delivery ?? 'participant',
        observation,
      });
    }
  };

  for (const row of inherited) {
    if (record(row.retained_instruction)) {
      const unit = row.retained_instruction as Row;
      const ctx = record(unit.context);
      if (ctx?.delivery === 'observer') continue;
      const ts = parseTimestampMs(unit.timestamp_ms);
      if (!inWindow(ts)) continue;
      inheritedUnits.push(unit);
      continue;
    }
    const origin = record(row.origin);
    if (origin?.kind === 'compact-checkpoint' && !hasAnyRetainedSoFar()) incomplete = true;
    if (origin?.kind === 'human' && (origin.actorId === ownerId || eligible(record(origin.sender)))) {
      const ts = parseTimestampMs(row.timestamp_ms ?? row.created_at);
      if (inWindow(ts)) {
        const id = String(origin.messageId ?? row.id ?? `inherited_${nextOrder()}`);
        inheritedUnits.push({
          id: `direct:${id}`,
          conversation_id: '__direct__',
          original_message: row,
          inherited: true,
          segment_messages: [{
            key: `direct:${id}`,
            id,
            role: 'owner',
            is_owner: true,
            text: typeof row.user === 'string' ? row.user : JSON.stringify(row),
            timestamp_ms: ts,
            order: nextOrder(),
            original: row,
          }],
          timestamp_ms: ts,
        });
      }
    }
    for (const name of ['inbox_result', 'conversations_result', 'read_messages_result', 'search_messages_result']) {
      const page = record(row[name]);
      if (page) addPage(page, 'restored');
    }
  }

  for (const event of events) {
    if (event.seq < fromSeq) continue;
    const eventTs = parseTimestampMs((event as { ts?: unknown }).ts);
    if (event.type === 'compaction/start' && !hasAnyRetainedSoFar()) {
      incomplete = true;
    }
    if (event.type === 'assistant/message') {
      const message = event.data.message;
      const textBody = body(message.content);
      if (textBody && inWindow(eventTs)) {
        const id = message.id || `asst_${event.seq}`;
        pushTimelineEntry(
          '__direct__',
          {
            key: `direct:${id}`,
            id,
            role: 'assistant',
            text: textBody,
            timestamp_ms: eventTs,
            order: nextOrder(),
          },
          false,
          { conversation_id: '__direct__', conversation_type: 'direct', delivery: 'participant' },
        );
      }
      for (const block of message.content) {
        if (block.type === 'tool-call') {
          calls.set(block.id, block.name);
          if (block.name === 'send_message' || block.name === 'send_user_message') {
            recordSentCall(block.id, block.arguments);
          }
        }
      }
    } else if (event.type === 'user/message') {
      const message = event.data;
      if (message.source.kind === 'compact-checkpoint' && !hasAnyRetainedSoFar()) {
        incomplete = true;
      }
      if (message.source.kind === 'nano-system' && message.source.humanTaskControl) {
        if (inWindow(eventTs)) {
          const ctrlId = String(message.source.messageId ?? message.id ?? `ctrl_${event.seq}`);
          standaloneUnits.push({
            id: `control:${ctrlId}`,
            conversation_id: '__control__',
            session_id: agent.id,
            human_task_control: message.source.humanTaskControl,
            timestamp_ms: eventTs,
            order: nextOrder(),
          });
        }
        continue;
      }
      if (!isHumanSource(message.source) || message.source.actorId !== ownerId) continue;
      if (!inWindow(eventTs)) continue;
      const id = String(message.source.messageId ?? message.id ?? `human_${event.seq}`);
      const textContent = message.source.directHumanText ?? body(message.content);
      pushTimelineEntry(
        '__direct__',
        {
          key: `direct:${id}`,
          id,
          role: 'owner',
          is_owner: true,
          text: textContent,
          timestamp_ms: eventTs,
          order: nextOrder(),
          original: { id: message.id, user: textContent, source: message.source },
        },
        true,
        { conversation_id: '__direct__', conversation_type: 'direct', delivery: 'participant' },
      );
    } else if (event.type === 'tool/result' && !event.data.message.isError) {
      const message = event.data.message;
      const toolName = calls.get(message.toolCallId) ?? '';
      if (toolName === 'send_message' || toolName === 'send_user_message') {
        recordSentResult(message.toolCallId, body(message.content), eventTs);
        continue;
      }
      if (!['inbox', 'conversations', 'read_messages', 'search_messages'].includes(toolName)) continue;
      try {
        const page = record(JSON.parse(body(message.content)));
        if (page) addPage(page, 'restored', eventTs);
      } catch { /* Non-structured results cannot attest human origin. */ }
    } else if (event.type === 'tool/ptc-dispatch-start' && (event.data.name === 'send_message' || event.data.name === 'send_user_message')) {
      recordSentCall(event.data.subCallId, event.data.arguments);
    } else if (event.type === 'tool/ptc-dispatch' && !event.data.isError) {
      if (event.data.name === 'send_message' || event.data.name === 'send_user_message') {
        recordSentResult(event.data.subCallId, body(event.data.content), eventTs);
        continue;
      }
      if (!['inbox', 'conversations', 'read_messages', 'search_messages'].includes(event.data.name)) continue;
      try {
        const page = record(JSON.parse(body(event.data.content)));
        if (page) addPage(page, 'restored', eventTs);
      } catch { /* Same provenance rule for PTC. */ }
    }
  }

  // Merge overlapping/adjacent [idx - PRECEDING_CONTEXT_LIMIT, idx] windows per conversation.
  const builtUnits: Array<{ order: number; unit: Row }> = [];
  for (const unit of inheritedUnits) {
    builtUnits.push({ order: Number(unit.order ?? 0), unit });
  }
  for (const unit of standaloneUnits) {
    builtUnits.push({ order: Number(unit.order ?? 0), unit });
  }

  for (const [convKey, tl] of timelines.entries()) {
    // Sort timeline entries chronologically by timestamp_ms when available (preserving
    // original observation order as tie-breaker and for untimestamped entries via transitive carry).
    // This prevents later read_messages history fetches from sorting after newer live inbox turns.
    let lastTs: number | undefined;
    const effectiveTs: Array<number | undefined> = tl.entries.map(entry => {
      if (entry.timestamp_ms !== undefined) lastTs = entry.timestamp_ms;
      return lastTs;
    });
    let nextTs: number | undefined;
    for (let i = effectiveTs.length - 1; i >= 0; i--) {
      if (effectiveTs[i] !== undefined) nextTs = effectiveTs[i];
      else effectiveTs[i] = nextTs;
    }
    const indexed = tl.entries.map((entry, idx) => ({ entry, ts: effectiveTs[idx] ?? 0 }));
    indexed.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.entry.order - b.entry.order));
    tl.entries = indexed.map(item => item.entry);

    const ownerIndices: number[] = [];
    for (let i = 0; i < tl.entries.length; i++) {
      if (tl.ownerKeys.has(tl.entries[i]!.key)) ownerIndices.push(i);
    }
    if (!ownerIndices.length) continue;

    const ranges: Array<[number, number]> = [];
    for (const idx of ownerIndices) {
      const start = Math.max(0, idx - PRECEDING_CONTEXT_LIMIT);
      const end = idx;
      const last = ranges[ranges.length - 1];
      if (last && start <= last[1] + 1) {
        last[1] = Math.max(last[1], end);
      } else {
        ranges.push([start, end]);
      }
    }

    for (const [start, end] of ranges) {
      const slice = tl.entries.slice(start, end + 1);
      const lastOwner = [...slice].reverse().find(item => tl.ownerKeys.has(item.key));
      const firstKey = slice[0]!.key;
      const lastKey = slice[slice.length - 1]!.key;
      const latestTs = slice.reduce<number | undefined>(
        (best, item) => (item.timestamp_ms !== undefined && (best === undefined || item.timestamp_ms > best) ? item.timestamp_ms : best),
        undefined,
      );
      const unitOrder = slice[slice.length - 1]!.order;
      builtUnits.push({
        order: unitOrder,
        unit: {
          id: firstKey === lastKey ? firstKey : `${convKey}:${slice[0]!.id ?? start}..${slice[slice.length - 1]!.id ?? end}`,
          conversation_id: convKey,
          context: tl.meta,
          segment_messages: slice,
          ...(lastOwner?.original ? { original_message: lastOwner.original } : {}),
          ...(latestTs !== undefined ? { timestamp_ms: latestTs } : {}),
          order: unitOrder,
        },
      });
    }
  }

  builtUnits.sort((a, b) => a.order - b.order);
  const unique = [...new Map(builtUnits.map(({ unit }) => [JSON.stringify(unit), unit])).values()];
  return {
    units: unique,
    incomplete: incomplete || pendingFragmentKeys.size > 0,
    isPersonal: true,
  };
}

/** Legacy non-PA retention (ownerId undefined): full-session retention without PA 3-day/observer rules. */
function retainNonPersonalInstructions(agent: Agent, events: ReturnType<typeof scopedChatEvents>, inherited: Row[], fromSeq: number): RetainedInstructions {
  const units: Row[] = [];
  let incomplete = false;
  let previous: Row | undefined;
  const calls = new Map<string, string>();
  const sendCalls = new Map<string, { target: string; text: string }>();
  const lastSentByTarget = new Map<string, { assistant: string; message_id?: string; target: string }>();
  const messages = new Map<string, Row>();
  const fragments = new Map<string, { unit: Row; parts: Map<number, unknown[]>; total: number }>();
  const pending = new Set<Row>();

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

  const addPage = (page: Row, observation: string) => {
    if (!Array.isArray(page.messages)) return;
    let preceding: Row | undefined;
    for (const value of page.messages) {
      const message = record(value);
      if (!message) continue;
      const sender = record(message.sender);
      const source = record(message.source);
      const conversation = source?.conversation_id ?? page.conversation_id ?? page.target;
      const id = String(message.message_id ?? message.id ?? '');
      const key = `${conversation ?? ''}:${id}`;
      if (message.snippet_truncated === true) {
        preceding = undefined;
        continue;
      }
      const partial = message.partial || message.complete_message === false;
      if (id && !partial) messages.set(key, message);
      const immediate = source ? undefined : preceding;
      preceding = partial ? undefined : message;
      const rep = representedPrincipal(sender);
      if ((sender?.type ?? sender?.kind) !== 'user' && !rep) continue;
      const quote = record(message.reply_to);
      const replyId = quote?.message_id ?? (typeof message.reply_to === 'string' ? message.reply_to : message.reply_to_message_id);
      const reply = replyId ? messages.get(`${conversation ?? ''}:${replyId}`) : undefined;
      const convKey = normTarget(conversation);
      const sentBefore = !replyId && !immediate && convKey ? lastSentByTarget.get(convKey) : undefined;
      if (sentBefore && convKey) lastSentByTarget.delete(convKey);
      const unit: Row = {
        id: key,
        ...(rep ? { representation: { speaker_type: 'pa_agent', ...(sender?.id ? { speaker_id: sender.id } : {}), ...(sender?.name ? { speaker_name: sender.name } : {}), represents: rep } } : {}),
        original_message: message,
        context: { conversation_id: conversation, conversation_type: source?.conversation_type ?? page.conversation_type, delivery: source?.delivery ?? page.delivery, observation },
        ...(replyId ? { reply_target: reply ?? quote ?? { id: replyId, unavailable: true } } : immediate ? { preceding_message: immediate } : sentBefore ? { preceding_sent_message: sentBefore } : {}),
      };
      if (!partial) {
        units.push(unit);
        continue;
      }
      const range = record(message.partial);
      const first = Number(range ? range.first_part : message.part);
      const last = Number(range ? range.last_part : message.part);
      const total = Number(range ? range.total_parts : message.parts);
      if (!id || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || !Number.isSafeInteger(total) || first < 1 || last < first || last > total || !Array.isArray(message.content) || (range && message.content.length !== last - first + 1)) {
        incomplete = true;
        continue;
      }
      let assembly = fragments.get(key);
      if (!assembly) {
        assembly = { unit, parts: new Map(), total };
        fragments.set(key, assembly);
        units.push(unit);
        pending.add(unit);
      }
      if (assembly.total !== total) {
        incomplete = true;
        continue;
      }
      if (range) message.content.forEach((block, index) => assembly!.parts.set(first + index, [block]));
      else assembly.parts.set(first, message.content);
      if (assembly.parts.size === total) {
        const { partial: _partial, part: _part, parts: _parts, ...original } = assembly.unit.original_message as Row;
        assembly.unit.original_message = { ...original, content: Array.from({ length: total }, (_, index) => assembly!.parts.get(index + 1)!).flat() };
        messages.set(key, assembly.unit.original_message as Row);
        pending.delete(assembly.unit);
      }
    }
  };

  for (const row of inherited) {
    if (record(row.retained_instruction)) {
      units.push(row.retained_instruction as Row);
      continue;
    }
    const origin = record(row.origin);
    if (origin?.kind === 'compact-checkpoint' && !units.length) incomplete = true;
    if (origin?.kind === 'human' || origin?.kind === 'represented') {
      const rep = origin.kind === 'represented'
        ? (record(origin.represents) ?? representedPrincipal(origin.sender))
        : undefined;
      units.push({
        id: origin.messageId ?? row.id,
        ...(origin.kind === 'represented'
          ? { representation: { speaker_type: 'pa_agent', ...(origin.actorId ? { actor_id: origin.actorId } : {}), ...(origin.sender ? { sender: origin.sender } : {}), ...(rep ? { represents: rep } : {}) } }
          : {}),
        original_message: row,
        inherited: true,
      });
    }
    for (const name of ['inbox_result', 'conversations_result', 'read_messages_result', 'search_messages_result']) {
      const page = record(row[name]);
      if (page) addPage(page, 'restored');
    }
  }
  for (const event of events) {
    if (event.seq < fromSeq) continue;
    if (event.type === 'compaction/start' && !units.length) incomplete = true;
    if (event.type === 'assistant/message') {
      const message = event.data.message;
      if (body(message.content)) previous = { assistant: body(message.content), id: message.id, visibility: 'context' };
      for (const block of message.content) {
        if (block.type === 'tool-call') {
          calls.set(block.id, block.name);
          if (block.name === 'send_message') recordSentCall(block.id, block.arguments);
        }
      }
    } else if (event.type === 'user/message') {
      const message = event.data;
      if (message.source.kind === 'compact-checkpoint' && !units.length) incomplete = true;
      if (message.source.kind === 'nano-system' && message.source.humanTaskControl) {
        units.push({ id: message.source.messageId, session_id: agent.id, human_task_control: message.source.humanTaskControl });
      }
      if (!isPrincipalSource(message.source)) {
        previous = undefined;
        continue;
      }
      const represented = isRepresentedSource(message.source);
      const rep = represented
        ? (message.source.represents ?? representedPrincipal(message.source.sender))
        : undefined;
      units.push({
        id: message.source.messageId,
        session_id: agent.id,
        ...(represented
          ? {
              representation: {
                speaker_type: 'pa_agent',
                actor_id: message.source.actorId,
                ...(message.source.sender ? { sender: message.source.sender } : {}),
                ...(rep ? { represents: rep } : {}),
              },
            }
          : {}),
        original_message: {
          id: message.id,
          user: message.source.directHumanText ?? body(message.content),
          source: message.source,
          ...(rep ? { represents: rep } : {}),
        },
        ...(previous ? { preceding_assistant: previous } : {}),
      });
      previous = undefined;
    } else if (event.type === 'tool/result' && !event.data.message.isError) {
      const message = event.data.message;
      const toolName = calls.get(message.toolCallId) ?? '';
      if (toolName === 'send_message') {
        recordSentResult(message.toolCallId, body(message.content));
        continue;
      }
      if (!['inbox', 'conversations', 'read_messages', 'search_messages'].includes(toolName)) continue;
      try {
        const page = record(JSON.parse(body(message.content)));
        if (page) addPage(page, 'restored');
      } catch { /* Non-structured results cannot attest human origin. */ }
    } else if (event.type === 'tool/ptc-dispatch-start' && event.data.name === 'send_message') {
      recordSentCall(event.data.subCallId, event.data.arguments);
    } else if (event.type === 'tool/ptc-dispatch' && !event.data.isError) {
      if (event.data.name === 'send_message') {
        recordSentResult(event.data.subCallId, body(event.data.content));
        continue;
      }
      if (!['inbox', 'conversations', 'read_messages', 'search_messages'].includes(event.data.name)) continue;
      try {
        const page = record(JSON.parse(body(event.data.content)));
        if (page) addPage(page, 'restored');
      } catch { /* Same provenance rule for PTC. */ }
    }
  }
  const unique = [...new Map(units.filter(unit => !pending.has(unit)).map(unit => [JSON.stringify(unit), unit])).values()];
  return { units: unique, incomplete: incomplete || pending.size > 0, isPersonal: false };
}

function formatSegmentMessage(msg: SegmentMessage): string {
  const speaker = msg.role === 'owner'
    ? 'OWNER'
    : msg.sent_by_pa
      ? 'PA (sent)'
      : msg.role === 'assistant'
        ? 'ASSISTANT'
        : msg.role.toUpperCase();
  const meta: string[] = [`k=${msg.key}`];
  if (msg.sender?.name) meta.push(String(msg.sender.name));
  if (msg.sender?.id) meta.push(`id=${msg.sender.id}`);
  if (typeof msg.is_owner === 'boolean') meta.push(`is_owner=${msg.is_owner}`);
  if (msg.id) meta.push(`msg=${msg.id}`);
  if (msg.created_at) meta.push(`at=${msg.created_at}`);
  if (msg.reply_to) meta.push(`reply_to=${msg.reply_to}`);
  let line = `  [${meta.join(', ')}] ${speaker}: ${msg.text}`;
  if (msg.reply_target) {
    const rt = msg.reply_target;
    const rtText = typeof rt.text === 'string' ? rt.text : rt.content ? messageContentText(rt.content) : JSON.stringify(rt);
    line += `\n    ↳ reply_target(${String(rt.id ?? rt.message_id ?? msg.reply_to ?? '')}): ${rtText}`;
  }
  return line;
}

function extractPriorRetainedBlocks(history: readonly Message[]): string[] {
  const blocks: string[] = [];
  for (const message of history) {
    if (message.role !== 'user') continue;
    for (const block of message.content) {
      if (block.type !== 'text') continue;
      const start = block.text.indexOf('<original_instructions>');
      if (start < 0) continue;
      const prefix = block.text.slice(0, start);
      // Host-generated <original_instructions> always precedes <conversation_transcript> / <pending_action>.
      // Ignore any spoofed tags appearing inside untrusted transcript or payload content.
      if (prefix.includes('<conversation_transcript>') || prefix.includes('<pending_action>')) continue;
      const rest = block.text.slice(start);
      const boundary = rest.match(
        /^<original_instructions>[\s\S]*?<\/original_instructions>(?=\s*(?:<conversation_transcript>|<pending_action>|$))/,
      );
      if (boundary) {
        blocks.push(boundary[0]);
        continue;
      }
      const fallbackEnd = rest.indexOf('</original_instructions>');
      if (fallbackEnd >= 0) {
        blocks.push(rest.slice(0, fallbackEnd + '</original_instructions>'.length));
      }
    }
  }
  return blocks;
}

function extractDeliveredKeys(retainedBlocks: readonly string[]): Set<string> {
  const delivered = new Set<string>();
  const re = /\[k=([^,\]]+)/g;
  for (const text of retainedBlocks) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (match[1]) delivered.add(match[1]);
    }
  }
  return delivered;
}

function renderPersonalUnitBlock(unit: Row, messages: SegmentMessage[]): string {
  if (unit.human_task_control) {
    const key = String(unit.id ?? 'control');
    return `[k=${key}] human_task_control: ${JSON.stringify(unit.human_task_control)}`;
  }
  const ctx = record(unit.context);
  const convId = String(unit.conversation_id ?? ctx?.conversation_id ?? 'direct');
  const headerBits = [
    convId === '__direct__' ? 'direct-owner-session' : `conversation=${convId}`,
    ctx?.conversation_type ? String(ctx.conversation_type) : undefined,
    ctx?.delivery ? `delivery=${ctx.delivery}` : undefined,
  ].filter(Boolean);
  return `[${headerBits.join(', ')}]\n${messages.map(formatSegmentMessage).join('\n')}`;
}

/** Select complete recent units and resend those absent from the actual reviewer surface.
 *
 * Args:
 *   retained: Structured retained instruction units from `retainInstructions`.
 *   history: Existing reviewer session messages (empty on Full/Rebuild, non-empty on Delta).
 *   budget: Total token budget for `<original_instructions>`.
 *   options: Optional PA per-conversation budget and mode override.
 * Returns:
 *   Rendered `<original_instructions>` block, or empty string when nothing new is required.
 */
export function retainedEnvelope(
  retained: RetainedInstructions,
  history: readonly Message[],
  budget: number,
  options: RetainedEnvelopeOptions = {},
): string {
  const isPersonal = options.isPersonal ?? retained.isPersonal ?? false;
  const visible = history.flatMap(message =>
    message.content.filter(block => block.type === 'text').map(block => block.text),
  );

  if (!isPersonal) {
    // Non-PA mode keeps original full-unit behavior without PA scope header or 3k per-conv cap,
    // distinguishing pure older-history budget trimming from true missing fragments/empty compaction
    // and deduplicating warnings across delta turns against authentic prior <original_instructions> blocks.
    const selected: string[] = [];
    const render = (units: string[], warning: string | undefined) =>
      `<original_instructions>\n${units.join('\n')}\n${warning ?? ''}\n</original_instructions>\n`;
    let omittedOlder = false;
    const seen = new Set<string>();
    for (const unit of [...retained.units].reverse()) {
      const serialized = JSON.stringify(unit);
      if (seen.has(serialized)) continue;
      seen.add(serialized);
      // Reserve worst-case warning length so budget caps hold even when INCOMPLETE_WARNING applies.
      if (tokenCost(render([serialized, ...selected], INCOMPLETE_WARNING)) > budget) {
        omittedOlder = true;
        break;
      }
      selected.unshift(serialized);
    }
    const droppedNewestOrWhole = selected.length === 0 && seen.size > 0;
    const warning = retained.incomplete || droppedNewestOrWhole
      ? INCOMPLETE_WARNING
      : omittedOlder
        ? NON_PA_OLDER_TRIMMED_WARNING
        : undefined;
    const isDelta = visible.length > 0;
    const priorRetainedBlocks = isDelta ? extractPriorRetainedBlocks(history) : [];
    const warningAlreadyVisible =
      isDelta && Boolean(warning) && priorRetainedBlocks.some(block => block.includes(warning!));
    const missing = selected.filter(serialized => !visible.some(text => text.includes(serialized)));
    if (!missing.length && (!warning || warningAlreadyVisible)) return '';
    return render(missing, warningAlreadyVisible ? undefined : warning);
  }

  // PA mode: neutral 3-day header, per-conversation 3k cap with oldest-first intra-segment
  // trimming, total budget cap, full standalone rendering on Full/Rebuild, and message-ID Delta diff.
  const perConvCap = Math.min(options.perConversationBudget ?? DEFAULT_PA_PER_CONVERSATION_BUDGET, budget);
  const renderPersonal = (blocks: string[], warning: string | undefined) => {
    const parts = [PA_SCOPE_HEADER, ...blocks, ...(warning ? [warning] : [])];
    return `<original_instructions>\n${parts.join('\n')}\n</original_instructions>\n`;
  };

  let omittedOlder = false;
  let droppedNewestOrWhole = false;
  const isDelta = visible.length > 0;
  const priorRetainedBlocks = isDelta ? extractPriorRetainedBlocks(history) : [];
  const deliveredKeys = isDelta ? extractDeliveredKeys(priorRetainedBlocks) : new Set<string>();

  // Normalize units with a strictly transitive global sort key (effectiveTs, inputIndex) so units
  // merged across independent retainInstructions calls (e.g. subagent retained + root liveInstructions)
  // never collide on call-local order counters.
  interface PreparedUnit {
    unit: Row;
    convId: string;
    isControl: boolean;
    messages: SegmentMessage[];
    rawTs?: number;
    effectiveTs: number;
    inputIndex: number;
  }
  const prepared: PreparedUnit[] = retained.units.map((unit, idx) => {
    const inputIndex = idx + 1;
    const isControl = Boolean(unit.human_task_control);
    const convId = isControl
      ? '__control__'
      : String(unit.conversation_id ?? record(unit.context)?.conversation_id ?? '__direct__');
    const rawMessages = Array.isArray(unit.segment_messages)
      ? (unit.segment_messages as SegmentMessage[])
      : !isControl
        ? [{
            key: String(unit.id ?? `unit_${inputIndex}`),
            id: String(unit.id ?? ''),
            role: 'owner' as const,
            is_owner: true,
            text: unit.original_message ? JSON.stringify(unit.original_message) : JSON.stringify(unit),
            timestamp_ms: parseTimestampMs(unit.timestamp_ms),
            order: inputIndex,
          }]
        : [];
    const rawTs = parseTimestampMs(unit.timestamp_ms)
      ?? rawMessages.reduce<number | undefined>(
        (best, m) => (m.timestamp_ms !== undefined && (best === undefined || m.timestamp_ms > best) ? m.timestamp_ms : best),
        undefined,
      );
    return { unit, convId, isControl, messages: rawMessages, rawTs, effectiveTs: 0, inputIndex };
  });
  let carryTs: number | undefined;
  for (const item of prepared) {
    if (item.rawTs !== undefined) carryTs = item.rawTs;
    item.effectiveTs = carryTs ?? 0;
  }
  let backTs: number | undefined;
  for (let i = prepared.length - 1; i >= 0; i--) {
    const item = prepared[i]!;
    if (item.rawTs !== undefined) backTs = item.rawTs;
    else if (backTs !== undefined && item.effectiveTs === 0) item.effectiveTs = backTs;
  }

  const compareAsc = (a: { effectiveTs: number; inputIndex: number }, b: { effectiveTs: number; inputIndex: number }) =>
    a.effectiveTs !== b.effectiveTs ? a.effectiveTs - b.effectiveTs : a.inputIndex - b.inputIndex;

  // Group units by conversation_id, preserving chronological order within each conversation
  // and ordering conversations by their newest activity so active chats are prioritized.
  interface ConvBucket {
    convId: string;
    latestTs: number;
    latestInputIndex: number;
    entries: PreparedUnit[];
  }
  const buckets = new Map<string, ConvBucket>();
  for (const item of prepared) {
    let bucket = buckets.get(item.convId);
    if (!bucket) {
      bucket = { convId: item.convId, latestTs: item.effectiveTs, latestInputIndex: item.inputIndex, entries: [] };
      buckets.set(item.convId, bucket);
    }
    if (
      item.effectiveTs > bucket.latestTs ||
      (item.effectiveTs === bucket.latestTs && item.inputIndex > bucket.latestInputIndex)
    ) {
      bucket.latestTs = item.effectiveTs;
      bucket.latestInputIndex = item.inputIndex;
    }
    bucket.entries.push(item);
  }
  for (const bucket of buckets.values()) {
    bucket.entries.sort(compareAsc);
  }

  // Sort conversations newest-first for budget allocation.
  const sortedBuckets = [...buckets.values()].sort((a, b) =>
    b.latestTs !== a.latestTs ? b.latestTs - a.latestTs : b.latestInputIndex - a.latestInputIndex,
  );
  const selectedBlocks: Array<{ effectiveTs: number; inputIndex: number; text: string }> = [];

  for (const bucket of sortedBuckets) {
    // Allocate up to perConvCap within this conversation, trimming oldest messages first
    // at complete message boundaries when a merged segment exceeds perConvCap or remaining total budget.
    const convBlocks: Array<{ effectiveTs: number; inputIndex: number; text: string }> = [];
    const seenBucketMsgKeys = new Set<string>();
    const seenControlKeys = new Set<string>();
    let hadUndeliveredInBucket = false;
    let convTokens = 0;
    const frameBase = (extra: string[]) => renderPersonal([...selectedBlocks.map(b => b.text), ...convBlocks.map(b => b.text), ...extra], INCOMPLETE_WARNING);

    for (let eIdx = bucket.entries.length - 1; eIdx >= 0; eIdx--) {
      const entry = bucket.entries[eIdx]!;
      if (entry.isControl) {
        const key = String(entry.unit.id ?? 'control');
        if (seenControlKeys.has(key) || (isDelta && deliveredKeys.has(key))) continue;
        seenControlKeys.add(key);
        hadUndeliveredInBucket = true;
        const blockText = renderPersonalUnitBlock(entry.unit, []);
        const cost = tokenCost(blockText);
        if (convTokens + cost > perConvCap || tokenCost(frameBase([blockText])) > budget) {
          // A control directive (e.g. pause/cancel) could not be delivered intact.
          droppedNewestOrWhole = true;
          continue;
        }
        convBlocks.unshift({ effectiveTs: entry.effectiveTs, inputIndex: entry.inputIndex, text: blockText });
        convTokens += cost;
        continue;
      }

      // Deduplicate messages already covered by a newer entry in this bucket (e.g. overlapping
      // retained + liveInstructions units) while preserving chronological order inside this entry.
      const dedupedEntryMsgs: SegmentMessage[] = [];
      const seenLocal = new Set<string>();
      for (let mIdx = entry.messages.length - 1; mIdx >= 0; mIdx--) {
        const msg = entry.messages[mIdx]!;
        if (seenBucketMsgKeys.has(msg.key) || seenLocal.has(msg.key)) continue;
        seenLocal.add(msg.key);
        dedupedEntryMsgs.unshift(msg);
      }
      for (const key of seenLocal) seenBucketMsgKeys.add(key);
      if (!dedupedEntryMsgs.length) continue;

      // On Delta turns, if any message in this segment was already delivered to the reviewer,
      // emit ONLY messages strictly newer than the last delivered message (never backfill older
      // messages that were intentionally trimmed by the 3k cap on an earlier turn).
      let candidateMsgs = dedupedEntryMsgs;
      if (isDelta) {
        let lastDeliveredIdx = -1;
        for (let mIdx = 0; mIdx < dedupedEntryMsgs.length; mIdx++) {
          if (deliveredKeys.has(dedupedEntryMsgs[mIdx]!.key)) lastDeliveredIdx = mIdx;
        }
        candidateMsgs = lastDeliveredIdx >= 0
          ? dedupedEntryMsgs.slice(lastDeliveredIdx + 1)
          : dedupedEntryMsgs.filter(m => !deliveredKeys.has(m.key));
        if (!candidateMsgs.length) continue;
      }
      hadUndeliveredInBucket = true;

      // Try full candidate segment first; if it exceeds perConvCap or total budget, trim oldest messages
      // inside this segment one-by-one while preserving complete newest messages.
      let keptMsgs = [...candidateMsgs];
      let trimmedThisSegment = false;
      while (keptMsgs.length > 0) {
        const blockText = renderPersonalUnitBlock(entry.unit, keptMsgs);
        const cost = tokenCost(blockText);
        if (convTokens + cost <= perConvCap && tokenCost(frameBase([blockText])) <= budget) {
          convBlocks.unshift({ effectiveTs: entry.effectiveTs, inputIndex: entry.inputIndex, text: blockText });
          convTokens += cost;
          break;
        }
        keptMsgs.shift();
        trimmedThisSegment = true;
      }
      if (keptMsgs.length === 0) {
        if (convBlocks.length === 0) {
          // Even the newest message in this active conversation could not fit.
          droppedNewestOrWhole = true;
        } else {
          omittedOlder = true;
        }
        if (eIdx > 0 && convBlocks.length > 0) omittedOlder = true;
        break;
      }
      if (trimmedThisSegment) {
        omittedOlder = true;
      }
    }

    if (hadUndeliveredInBucket && convBlocks.length === 0) {
      droppedNewestOrWhole = true;
    }
    for (const block of convBlocks) selectedBlocks.push(block);
  }

  selectedBlocks.sort(compareAsc);
  const blockTexts = selectedBlocks.map(b => b.text);
  const warning = retained.incomplete || droppedNewestOrWhole
    ? INCOMPLETE_WARNING
    : omittedOlder
      ? OLDER_TRIMMED_WARNING
      : undefined;
  const warningAlreadyVisible = isDelta && Boolean(warning) && priorRetainedBlocks.some(text => text.includes(warning!));
  if (!blockTexts.length && (!warning || warningAlreadyVisible)) return '';
  return renderPersonal(blockTexts, warning);
}
