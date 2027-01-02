import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RuntimeEvent } from '@nano/product-contracts';
import { InboxStore } from '../src/inbox.js';
import { tokenUsage } from '../src/presentation.js';
import { projectWorkEvent } from '../src/work-projection.js';

describe('tokenUsage fallback to turn/end', () => {
  it('reads usage from turn/end when intermediate assistant/message events omit usage', () => {
    const events: RuntimeEvent[] = [
      { seq: 1, time: 100, type: 'request/context', data: { contextWindow: 128000 } },
      { seq: 2, time: 110, type: 'turn/start', data: { turn: 1 } },
      {
        seq: 3,
        time: 120,
        type: 'assistant/message',
        data: { turn: 1, message: { id: 'm1', content: [{ type: 'text', text: 'Working...' }] } },
      },
      {
        seq: 4,
        time: 150,
        type: 'turn/end',
        data: {
          turn: 1,
          reason: { kind: 'completed' },
          usage: { inputTokens: 1200, outputTokens: 350, totalTokens: 1550, cacheReadTokens: 400 },
        },
      },
    ];
    expect(tokenUsage(events, 1)).toEqual({
      context_used: 1600,
      output: 350,
      total: 1550,
      cache_read_tokens: 400,
      cache_total_input_tokens: 1600,
      context_window: 128000,
    });
  });

  it('prefers assistant/message usage when present', () => {
    const events: RuntimeEvent[] = [
      { seq: 1, time: 100, type: 'turn/start', data: { turn: 2 } },
      {
        seq: 2,
        time: 120,
        type: 'assistant/message',
        data: {
          turn: 2,
          usage: { inputTokens: 500, outputTokens: 100, totalTokens: 600 },
          message: { id: 'm2', content: [{ type: 'text', text: 'Done' }] },
        },
      },
      {
        seq: 3,
        time: 130,
        type: 'turn/end',
        data: { turn: 2, reason: { kind: 'completed' }, usage: { inputTokens: 999, outputTokens: 999 } },
      },
    ];
    expect(tokenUsage(events, 2)).toEqual({
      context_used: 500,
      output: 100,
      total: 600,
    });
  });

  it('prefers explicit contextUsed over cumulative input+cacheRead and propagates contextWindow when request/context omits it (OPT-09)', () => {
    const events: RuntimeEvent[] = [
      { seq: 1, time: 100, type: 'request/context', data: { turn: 3, model: 'gemini-3-pro' } },
      { seq: 2, time: 110, type: 'turn/start', data: { turn: 3 } },
      {
        seq: 3,
        time: 120,
        type: 'assistant/message',
        data: {
          turn: 3,
          usage: {
            inputTokens: 20_000,
            outputTokens: 1_500,
            totalTokens: 201_500,
            cacheReadTokens: 180_000,
            contextUsed: 42_000,
            contextWindow: 200_000,
          },
          message: { id: 'm3', content: [{ type: 'text', text: 'Done' }] },
        },
      },
      {
        seq: 4,
        time: 150,
        type: 'turn/end',
        data: {
          turn: 3,
          reason: { kind: 'completed' },
          usage: {
            inputTokens: 20_000,
            outputTokens: 1_500,
            totalTokens: 201_500,
            cacheReadTokens: 180_000,
            contextUsed: 42_000,
            contextWindow: 200_000,
          },
        },
      },
    ];
    expect(tokenUsage(events, 3)).toEqual({
      context_used: 42_000,
      output: 1_500,
      total: 201_500,
      cache_read_tokens: 180_000,
      cache_total_input_tokens: 200_000,
      context_window: 200_000,
    });

    const projected = projectWorkEvent('sess-cli', events[3]!, events);
    expect(projected?.type).toBe('turn_end');
    expect(projected?.payload.usage).toEqual({
      prompt_tokens: 42_000,
      completion_tokens: 1_500,
      total_tokens: 201_500,
      context_used: 42_000,
      output: 1_500,
      context_window: 200_000,
      cache_read_tokens: 180_000,
      cache_total_input_tokens: 200_000,
    });
  });

  it('prefers request/context contextWindow over usage.contextWindow when both are present', () => {
    const events: RuntimeEvent[] = [
      { seq: 1, time: 100, type: 'request/context', data: { turn: 4, contextWindow: 128_000 } },
      { seq: 2, time: 110, type: 'turn/start', data: { turn: 4 } },
      {
        seq: 3,
        time: 120,
        type: 'assistant/message',
        data: {
          turn: 4,
          usage: { inputTokens: 1_000, outputTokens: 200, totalTokens: 1_200, contextUsed: 1_000, contextWindow: 200_000 },
          message: { id: 'm4', content: [{ type: 'text', text: 'Ok' }] },
        },
      },
    ];
    expect(tokenUsage(events, 4)).toMatchObject({
      context_used: 1_000,
      context_window: 128_000,
    });
  });
});

describe('InboxStore local work helpers', () => {
  it('queries agentJournal by root_agent_id, emits onJournalAppended, and exposes isDeletedAgent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-inbox-local-'));
    const inbox = new InboxStore(join(dir, 'inbox.sqlite3'));
    try {
      const observed: string[] = [];
      const unsub = inbox.onJournalAppended(ev => observed.push(ev.event_id));
      inbox.append({
        event_id: 'e1',
        root_agent_id: 'agent-a',
        session_id: 'sess-a',
        turn_id: 't1',
        type: 'turn_started',
        payload: { origin: 'system' },
      });
      inbox.append({
        event_id: 'e2',
        root_agent_id: 'agent-b',
        session_id: 'sess-b',
        turn_id: 't1',
        type: 'turn_started',
        payload: { origin: 'system' },
      });
      inbox.append({
        event_id: 'e3',
        root_agent_id: 'agent-a',
        session_id: 'sess-a',
        turn_id: 't1',
        type: 'message',
        payload: { message_id: 'm1', role: 'assistant', text: 'hello' },
      });
      await new Promise(resolve => queueMicrotask(() => resolve(undefined)));
      expect(observed).toEqual(['e1', 'e2', 'e3']);
      unsub();

      const agentAEvents = inbox.agentJournal('agent-a', { tail: true, limit: 10 });
      expect(agentAEvents.map(e => e.event_id)).toEqual(['e1', 'e3']);
      expect(inbox.isDeletedAgent('agent-a')).toBe(false);

      inbox.deletionWork('agent-a');
      expect(inbox.isDeletedAgent('agent-a')).toBe(true);
      expect(inbox.agentJournal('agent-a', { tail: true, limit: 10 })).toEqual([]);
    } finally {
      inbox.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
