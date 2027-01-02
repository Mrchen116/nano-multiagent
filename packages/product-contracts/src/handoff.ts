import type { RuntimeEvent } from './index.js';

export const HANDOFF_TOOL_DESCRIPTION =
  'Retrieve missing historical evidence only. Use one ref, target (chat or thread), or cursor (next_cursor), or no arguments for the index. Stop when resolved. Stay within scope. Empty or unavailable results establish nothing.';

export interface HandoffPageRequest {
  resultFor?: string;
  beforeSeq?: number;
  limit: number;
  detailSeq?: number;
  offset?: number;
}
export interface HandoffPage {
  events: RuntimeEvent[];
  beforeSeq?: number;
  nextOffset?: number;
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Bound a chronological slice of own events for the internal retired-root reader. */
export function handoffEventPage(events: readonly RuntimeEvent[], input: HandoffPageRequest): HandoffPage {
  const detail = input.detailSeq !== undefined;
  const limit = detail ? 1 : Math.min(64, input.limit);
  const page: HandoffPage = { events: [] };
  let left = 65_000;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (input.resultFor && (event.type !== 'tool/result' ||
      (event.data.message as {toolCallId?:string})?.toolCallId !== input.resultFor)) continue;
    if (detail ? event.seq !== input.detailSeq : event.seq >= (input.beforeSeq ?? Infinity)) continue;
    if (page.events.length >= limit) {
      page.beforeSeq = page.events[0]!.seq;
      break;
    }
    let item = event;
    if (detail || bytes(event) > 12_000) {
      const { type, seq, time, data } = event;
      const msg = data.message as { toolCallId?: string; isError?: boolean; content?: unknown } | undefined;
      if (type === 'tool/result' && Array.isArray(msg?.content)) {
        const body = msg.content
          .filter((p) => p?.type === 'text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n');
        const start = input.offset ?? 0;
        let end = Math.min(body.length, start + (detail ? 10000 : 1500));
        if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1]!)) end--;
        if (detail && end < body.length) page.nextOffset = end;
        item = {
          seq,
          time,
          type,
          data: {
            turn: data.turn,
            handoffPartial: end < body.length,
            handoff_terminal: data.handoff_terminal,
            exit_code: data.exit_code,
            reason_code: data.reason_code,
            message: {
              toolCallId: msg.toolCallId,
              isError: msg.isError,
              content: [{ type: 'text', text: body.slice(start, end) }],
            },
          },
        };
      } else if (bytes(event) > 12_000) {
        item = {
          seq,
          time,
          type,
          data: { turn: data.turn, callId: data.callId, name: data.name, handoffPartial: true },
        };
      }
    }
    if (bytes(item) > 65_000)
      item = { type: event.type, seq: event.seq, time: event.time, data: { handoffPartial: true } };
    const cost = bytes(item) + 1;
    if (cost > left && page.events.length) {
      page.beforeSeq = page.events[0]!.seq;
      break;
    }
    page.events.unshift(item);
    left -= cost;
    if (detail) break;
  }
  return page;
}
