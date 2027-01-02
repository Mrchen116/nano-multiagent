import { afterEach, expect, it, vi } from 'vitest';
import { handoffEventPage } from '@nano/product-contracts';
import { agentStores, createGlobalAgent, testAgent } from './global-agent-fixture.js';
import { HandoffHistory } from '../src/handoff.js';

const events = [
  {
    seq: 1,
    time: 1,
    type: 'tool/call',
    data: { turn: 1, name: 'bash', callId: 'x', arguments: '{"command":"verify"}' },
  },
  {
    seq: 2,
    time: 2,
    type: 'tool/result',
    data: {
      turn: 1,
      handoff_terminal: 'result',
      exit_code: 7,
      message: { toolCallId: 'x', isError: true, content: [{ type: 'text', text: 'ERROR-17' }] },
    },
  },
];

function setup(role: 'global' | 'pa' | 'single_thread') {
  const { store, inbox } = agentStores();
  const single = role === 'single_thread';
  const cfg = {
    ...testAgent(single ? 'single_thread' : 'global'),
    mainRuntime: 'claude' as const,
    ...(role === 'pa'
      ? { personal: { bindingId: 'p', epoch: 1, conversationId: 'chat', ownerId: 'owner' } }
      : {}),
  };
  store.bind({
    agentId: 'a',
    ownerId: 'owner',
    sessionId: 'old',
    conversationId: single ? 'chat' : 'global:a',
    cwd: '/tmp',
    revision: '1',
  });
  const next = { ...cfg, mainRuntime: 'codex' as const, revision: '2' };
  const sessionId = store.rotateAgentSessions('a', '2', {
    switch: store.freezeRuntimeSwitch(cfg, 'codex', 'op'),
    current: next,
  })[0]!.newBinding.sessionId;
  const add = (seq: number, chat = 'chat', thread?: string) => {
    const id = 'm' + seq,
      old = seq === 1;
    const payload = JSON.stringify({
      agent_id: 'a',
      conversation_id: chat,
      metadata: { conversation_type: 'direct', thread_root_message_id: thread },
      message: {
        id,
        attachments: [],
        sender_type: 'user',
        sender_user_id: 'owner',
        content: old ? 'verify' : 'continue',
      },
    });
    if (single) {
      store.handoffDb
        .prepare('INSERT INTO inputs(input_id,session_id,relay_id,payload,accepted,turn) VALUES(?,?,?,?,1,1)')
        .run(id, old ? 'old' : sessionId, id, payload);
    } else {
      inbox.handoffDb
        .prepare(
          "INSERT INTO inbox(seq,agent_id,target,message_id,payload,attention,consumed,review_state) VALUES(?,'a',?,?,?,1,?,'admitted')",
        )
        .run(seq, thread ? chat + ':' + thread : chat, id, payload, old ? 1 : 0);
      if (old) inbox.handoffDb.prepare("INSERT INTO ingestions VALUES(1,'old',1)").run();
      else
        inbox.handoffDb
          .prepare("INSERT INTO inbox_notifications VALUES(?,?,'a',?,'wake',0)")
          .run(sessionId, id, JSON.stringify([seq]));
    }
  };
  add(1);
  add(2);
  const access = {
    read: vi.fn(async (_source, page) => handoffEventPage(events, page)),
    redact: (s: string) => s,
    canRead: vi.fn(async (_binding, _target) => true),
    messages: vi.fn(async (_binding, _target, ids: string[]) =>
      ids.map((id) => ({ id, text: 'verify', sender: { id: 'owner' } })),
    ),
  };
  const product = createGlobalAgent({
    agents: [next],
    store,
    inbox,
    runtime: { request: async () => ({}) },
    relay: { request: async () => ({}) },
  });
  const host = new HandoffHistory(store, inbox, [next], access);
  product.installHandoff(host);
  const read = (args: Record<string, string> = {}) =>
    product.call({
      method: 'read_handoff',
      args,
      sessionId,
      rootSessionId: sessionId,
      ownerId: 'owner',
      agentId: 'a',
      operationId: 'r',
      callId: 'r',
    }) as Promise<{ items?: { kind: string; ref: string }[] }>;
  const input = { sessionId, agentId: 'a', inputIds: ['m2'], currentBytes: 1 };
  return {
    store,
    inbox,
    input,
    add,
    access,
    host,
    read,
    close: () => {
      store.close();
      inbox.close();
    },
  };
}
const exhausted = { windowTokens: 8192, usedTokens: 8100 };
afterEach(() => {
  vi.useRealTimers();
});

for (const role of ['global', 'pa', 'single_thread'] as const) {
  it.each(['timeout', 'budget', 'normal', 'scopeOnly'])(
    '%s preserves ' + role + ' manual history without consuming the trigger',
    async (fault) => {
      const { store, inbox, input, host, read, access, close } = setup(role);
      try {
        vi.useFakeTimers();
        if (fault === 'timeout') access.read.mockImplementationOnce(() => new Promise(() => {}));
        const preparing = host.prepare({ ...input, ...(fault === 'budget' ? exhausted : {}), scopeOnly: fault === 'scopeOnly' });
        if (fault === 'timeout') await vi.advanceTimersByTimeAsync(2001);
        const projection = await preparing;
        expect(!!projection.token).toBe(fault === 'normal');
        if (fault !== 'normal')
          expect(store.handoffDb.prepare('SELECT 1 FROM handoff_delivery').get()).toBeUndefined();
        for (const args of [{}, { target: 'chat' }]) {
          const page = await read(args);
          const command = page.items?.find((item) => item.kind === 'command');
          expect(command).toBeDefined();
          expect(await read({ ref: command!.ref })).toMatchObject({ text: 'ERROR-17', exit_code: 7 });
        }
        expect(await read({ target: 'chat:other' })).toEqual({ status: 'unavailable' });
        if (role !== 'single_thread') {
          expect(inbox.handoffDb.prepare('SELECT consumed FROM inbox WHERE seq=2').get()).toMatchObject({
            consumed: 0,
          });
          const page = inbox.read('a', input.sessionId, 'consume', { target: 'chat' });
          expect(
            inbox.commitRead(
              input.sessionId,
              'consume',
              [{ type: 'text', text: JSON.stringify(page) }],
              false,
              1,
            ),
          ).toBe(true);
          expect((await read()).items).toHaveLength(2);
        }
        const retry = await host.prepare(input);
        expect(retry.content).toContain('ERROR-17');
        host.commit(input.sessionId, 'a', retry.token!);
        expect((await host.prepare(input)).content).toBeUndefined();
        access.messages.mockResolvedValue([]);
        expect(JSON.stringify(await read())).not.toContain('ERROR-17');
      } finally {
        close();
      }
    },
  );
}

it('Global uses only current admitted targets, including topic roots, and never guesses between two', async () => {
  const { input, add, host, read, access, inbox, close } = setup('global');
  try {
    const first = await host.prepare(input);
    host.commit(input.sessionId, 'a', first.token!);
    add(3, 'other');
    add(4, 'chat', 'thread');
    await host.prepare({ ...input, inputIds: ['m3', 'm4'], ...exhausted });
    expect(await read()).toMatchObject({
      items: [],
      targets: expect.arrayContaining(['other', 'chat:thread']),
    });
    expect(await read({ target: 'chat' })).toEqual({ status: 'unavailable' });
    access.canRead.mockImplementation(async (_, target) => target !== 'other');
    expect(JSON.stringify(await read())).not.toContain('other');
    await host.prepare({ ...input, inputIds: ['m4'], ...exhausted });
    expect(await read()).toMatchObject({ target: 'chat:thread' });
    expect(await read({ target: 'chat:unrelated' })).toEqual({ status: 'unavailable' });
    inbox.handoffDb.prepare("INSERT INTO scope_cancelled VALUES('a','m4')").run();
    expect(await read({ target: 'chat:thread' })).toEqual({ status: 'unavailable' });
  } finally {
    close();
  }
});

it('does not grant SingleThread history from a different topic or a blocked trigger', async () => {
  const { input, add, host, read, store, close } = setup('single_thread');
  try {
    await host.prepare({ ...input, ...exhausted });
    const ref = (await read()).items!.find((i) => i.kind === 'command')!.ref;
    add(3, 'chat', 'thread');
    await host.prepare({ ...input, inputIds: ['m3'], ...exhausted });
    expect(await read({ ref })).toEqual({ status: 'unavailable' });
    expect(await read({ target: 'chat' })).toEqual({ status: 'unavailable' });
    store.handoffDb.prepare("UPDATE inputs SET scope_blocked=1 WHERE input_id='m3'").run();
    expect(await read({ target: 'chat:thread' })).toEqual({ status: 'unavailable' });
  } finally {
    close();
  }
});

it('keeps explicitly consumed Global targets after a new wake but rechecks cancellation on every lookup', async () => {
  const { input, add, host, read, inbox, close } = setup('global');
  try {
    await host.prepare({ ...input, ...exhausted });
    const page = inbox.read('a', input.sessionId, 'consume', { target: 'chat' });
    expect(inbox.commitRead(input.sessionId, 'consume', [{ type: 'text', text: JSON.stringify(page) }], false, 1)).toBe(true);
    const ref = (await read()).items!.find(i => i.kind === 'command')!.ref;
    add(3, 'other');
    await host.prepare({ ...input, inputIds: ['m3'], scopeOnly: true });
    expect(await read()).toMatchObject({ target: 'other' });
    expect((await read({ target: 'chat' })).items).toHaveLength(2);
    expect(await read({ ref })).toMatchObject({ text: 'ERROR-17' });
    inbox.handoffDb.prepare("INSERT INTO scope_cancelled VALUES('a','m2')").run();
    expect(await read({ ref })).toEqual({ status: 'unavailable' });
    expect(await read({ target: 'chat' })).toEqual({ status: 'unavailable' });
  } finally { close(); }
});
