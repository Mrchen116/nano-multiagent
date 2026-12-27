import { describe, expect, it } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { markAgentLoopRequest, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { ChatScope } from '../src/chat-scope.js';
import { LocalWorkers } from '../src/local-workers/manager.js';

function createMemoryDomain() {
  const tables = new Map<string, Map<string, unknown>>();
  return {
    table(name: string) {
      let map = tables.get(name);
      if (!map) {
        map = new Map();
        tables.set(name, map);
      }
      return {
        get: (k: string) => map!.get(k),
        put: async (k: string, v: unknown) => { map!.set(k, v); },
        delete: async (k: string) => { map!.delete(k); },
        entries: () => map!.entries(),
      };
    },
    close: async () => {},
  };
}

function createFakeCordisContext() {
  type StreamMiddleware = (options: any, next: () => AsyncGenerator<StreamChunk>) => AsyncGenerator<StreamChunk>;
  const streamHooks: StreamMiddleware[] = [];
  const provided = new Map<string, unknown>();

  const ctx = {
    storageDomain: {
      open: async () => createMemoryDomain(),
    },
    sessions: {
      get: () => undefined,
      flush: async () => true,
    },
    agents: {
      get: () => undefined,
    },
    nanoComputer: {
      releaseWorkerSeat: () => {},
      clearRootWorkers: () => {},
    },
    provide(name: string, value: unknown) {
      provided.set(name, value);
    },
    get(name: string) {
      return provided.get(name);
    },
    on(event: string, listener: (...args: any[]) => any, opts?: { prepend?: boolean }) {
      if (event === 'llm/stream') {
        if (opts?.prepend) streamHooks.unshift(listener as StreamMiddleware);
        else streamHooks.push(listener as StreamMiddleware);
      }
      return () => {};
    },
    effect() {
      return () => {};
    },
  } as unknown as Context;

  async function runStream(options: any, chunks: StreamChunk[]): Promise<StreamChunk[]> {
    const req = markAgentLoopRequest(options);
    const dispatch = (index: number): AsyncGenerator<StreamChunk> => {
      if (index >= streamHooks.length) {
        return (async function* () {
          for (const chunk of chunks) yield chunk;
        })();
      }
      return streamHooks[index]!(req, () => dispatch(index + 1));
    };
    const out: StreamChunk[] = [];
    for await (const c of dispatch(0)) out.push(c);
    return out;
  }

  return { ctx, runStream };
}

describe('Agent receipt semantics (dsh-integration)', () => {
  it('LocalWorkers llm/stream emits worker.thread.consumed only for thread:<id>:user_message after valid model output and deduplicates per binding', async () => {
    const { ctx, runStream } = createFakeCordisContext();
    const workers = new LocalWorkers(
      ctx,
      async () => {},
      () => true,
      () => {},
    );
    const consumed: Array<{ rootId: string; workerId: string; threadTarget: string; bindingCreatedAt?: number; messageIds: string[] }> = [];
    workers.onThreadConsumed = event => consumed.push(event);

    // Seed an active delegated DSH thread worker binding.
    (workers as unknown as { threadTargets: Map<string, unknown> }).threadTargets.set('child-w1', {
      rootId: 'root-1',
      target: 'conv-1:root-msg',
      bindingCreatedAt: 12345,
    });

    const userMsg = (rpcId: string) => ({
      id: `msg-${rpcId}`,
      role: 'user',
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'user', rpcId },
    });

    // 1. fallback_notice MUST NEVER emit worker.thread.consumed even with valid model output.
    await runStream(
      { sessionId: 'child-w1', messages: [userMsg('thread:m-fb:fallback_notice')] },
      [{ type: 'text-delta', text: 'ok' } as StreamChunk],
    );
    expect(consumed).toEqual([]);

    // 2. Empty / error-only stream without model output MUST NOT emit worker.thread.consumed.
    await runStream(
      { sessionId: 'child-w1', messages: [userMsg('thread:m-1:user_message')] },
      [{ type: 'finish', reason: { kind: 'error', failure: { code: 'err', message: 'fail' } } } as StreamChunk],
    );
    expect(consumed).toEqual([]);

    // 3. Aborted signal MUST NOT emit worker.thread.consumed.
    const aborted = new AbortController();
    aborted.abort();
    await runStream(
      { sessionId: 'child-w1', signal: aborted.signal, messages: [userMsg('thread:m-1:user_message')] },
      [{ type: 'text-delta', text: 'late' } as StreamChunk],
    );
    expect(consumed).toEqual([]);

    // 4. Valid model output emits worker.thread.consumed once for m-1.
    await runStream(
      { sessionId: 'child-w1', messages: [userMsg('thread:m-1:user_message')] },
      [
        { type: 'text-delta', text: 'Hel' } as StreamChunk,
        { type: 'text-delta', text: 'lo' } as StreamChunk,
      ],
    );
    expect(consumed).toEqual([
      {
        rootId: 'root-1',
        workerId: 'child-w1',
        threadTarget: 'conv-1:root-msg',
        bindingCreatedAt: 12345,
        messageIds: ['m-1'],
      },
    ]);

    // 5. Next stream with m-1 + new m-2 emits ONLY m-2 (deduplicated per binding).
    await runStream(
      {
        sessionId: 'child-w1',
        messages: [userMsg('thread:m-1:user_message'), userMsg('thread:m-2:user_message')],
      },
      [{ type: 'tool-call-delta', argumentsDelta: '{"text":"hi"}' } as StreamChunk],
    );
    expect(consumed).toHaveLength(2);
    expect(consumed[1]!.messageIds).toEqual(['m-2']);
  });

  it('ChatScope gates providerDelivered for trackReceipt=true owner-internal group messages until valid model output', async () => {
    const { ctx, runStream } = createFakeCordisContext();
    const chatScope = new ChatScope(ctx, sid => (sid === 'sess-grp' ? 'agent-1' : undefined));

    const ownerGroupMessage = {
      id: 'agent-1:m-owner-grp',
      role: 'user',
      content: [{ type: 'text', text: 'owner group hi' }],
      source: {
        kind: 'user',
        actorId: 'owner',
        channel: 'web',
        messageId: 'm-owner-grp',
        trackReceipt: true,
      },
    };

    // Before llm/stream runs -> delivered is false.
    expect(await chatScope.delivered('sess-grp', 'agent-1:m-owner-grp')).toBe(false);

    // Stream without model output (error) -> delivered stays false.
    await runStream(
      { sessionId: 'sess-grp', messages: [ownerGroupMessage] },
      [{ type: 'finish', reason: { kind: 'error', failure: { code: 'e', message: 'boom' } } } as StreamChunk],
    );
    expect(await chatScope.delivered('sess-grp', 'agent-1:m-owner-grp')).toBe(false);

    // Stream with valid model output -> delivered flips to true!
    await runStream(
      { sessionId: 'sess-grp', messages: [ownerGroupMessage] },
      [{ type: 'text-delta', text: 'Ack' } as StreamChunk],
    );
    expect(await chatScope.delivered('sess-grp', 'agent-1:m-owner-grp')).toBe(true);
  });
});
