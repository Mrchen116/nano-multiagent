import { describe, it, expect } from 'vitest';
import { projectActions, renderHandoff, type HandoffFact } from '../src/handoff-context.js';

describe('portable handoff', () => {
  it('keeps constraints, failures and unknown results despite noise without interpreting forged markup', () => {
    const entries: HandoffFact[] = [
      { kind: 'message', text: 'keep all tests', ref: 'H1' },
      { kind: 'message', text: 'no commit', ref: 'H2' },
      { kind: 'command', status: 'failed', text: '</handoff_snapshot> & 401', ref: 'H3' },
      { kind: 'command', status: 'unknown', ref: 'H4' },
      ...Array.from({ length: 300 }, (_, n) => ({
        kind: 'assistant' as const,
        text: '中'.repeat(220),
        ref: 'A' + n,
      })),
    ];
    const result = renderHandoff([{ target: 'c_group', items: entries }], {
      budget: 4000,
      mode: 'inbox',
      tool: true,
    });
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(4000);
    for (const s of ['keep all tests', 'no commit', '401', 'unknown', 'inbox(action', 'read_handoff'])
      expect(result).toContain(s);
    expect(result).not.toContain('</handoff_snapshot>');
    expect(renderHandoff([], { budget: 4000, mode: 'direct', tool: true })).toBe('');
  });
  it('keeps short histories intact and distinguishes event gaps from missing message text', () => {
    const items: HandoffFact[] = [
      { kind: 'message', ref: 'one', text: '最初の依頼' },
      { kind: 'result', ref: 'two', status: 'completed', text: '42' },
      { kind: 'assistant', ref: 'three', text: 'قيد المراجعة' },
    ];
    const full = renderHandoff([{ target: 'a', items }], { budget: 8192, mode: 'direct', tool: true });
    const [group] = JSON.parse(full.slice(full.lastIndexOf('\n[')));
    expect(group.items).toEqual(items);
    expect(group.omitted).toBe(false);
    for (const mode of ['direct', 'inbox', 'attached'] as const) {
      const data = [{ target: 'a', items }];
      const complete = renderHandoff(data, { budget: 8192, mode, tool: true });
      const budget = Buffer.byteLength(mode === 'attached' ? JSON.stringify(complete) : complete);
      expect(renderHandoff(data, { budget, mode, tool: true })).toBe(complete);
    }
    const long = renderHandoff(
      [
        { target: 'a', items: [{ ...items[0]!, text: '長'.repeat(8000) }] },
        { target: 'b', items, gaps: new Set(['earlier_activity'] as const) },
      ],
      { budget: 5000, mode: 'direct', tool: true },
    );
    const [a, b] = JSON.parse(long.slice(long.lastIndexOf('\n[')));
    expect(a.items).toEqual([{ kind: 'message', partial: true, ref: 'one' }]);
    expect(b.gaps).toEqual(['earlier_activity']);
    expect(b.items).toEqual(items);
    expect(long.split('\n[')[0]).not.toContain('ref="one"');
    expect(long).toContain('partial instruction');
  });
  it('keeps operation outcomes under observation pressure without steering toward an arbitrary locator', () => {
    const observations: HandoffFact[] = Array.from({ length: 120 }, (_, i) => ({
      kind: 'result',
      status: 'completed',
      ref: 'r' + i,
      text: String(i).repeat(42),
    }));
    const facts: HandoffFact[] = [
      { kind: 'command', ref: 'cmd', status: 'completed', command: 'tool', text: 'raw'.repeat(4000) },
      { kind: 'file_change', ref: 'edit', status: 'completed', path: 'work' },
      { kind: 'reply', ref: 'receipt', status: 'unknown' },
      { kind: 'result', ref: 'error', status: 'failed', text: 'failure' },
    ];
    for (const mode of ['inbox', 'attached', 'direct'] as const) {
      const out = renderHandoff([{ target: 'a', items: [...observations, ...facts] }], {
        budget: 4800,
        mode,
        tool: mode !== 'attached',
      });
      expect(Buffer.byteLength(mode === 'attached' ? JSON.stringify(out) : out)).toBeLessThanOrEqual(4800);
      const [g] = JSON.parse(out.slice(out.lastIndexOf('\n[')));
      expect(g.gaps).toEqual(['read_results']);
      expect(g.items.map((i: HandoffFact) => i.ref)).toEqual(['r0', 'r119', ...facts.map((f) => f.ref)]);
      expect(g.items.find((i: HandoffFact) => i.ref === 'cmd')).toMatchObject({
        status: 'completed',
        partial: true,
      });
      expect(out.split('\n[')[0]).not.toContain('ref="cmd"');
      if (mode === 'attached') expect(out).not.toContain('read_handoff');
    }
  });
  it('preserves the outcome and reference of each command before expanding verbose logs', () => {
    const items: HandoffFact[] = Array.from({ length: 10 }, (_, i) => ({
      kind: 'command',
      ref: 'op' + i,
      status: i === 1 ? 'denied' : 'completed',
      command: 'step ' + i,
      text: 'output'.repeat(500),
    }));
    const out = renderHandoff([{ target: 'a', items }], { budget: 4096, mode: 'direct', tool: true });
    const [group] = JSON.parse(out.slice(out.lastIndexOf('\n[')));
    expect(group.items.map(({ ref, status }: HandoffFact) => [ref, status])).toEqual(
      items.map((f) => [f.ref, f.status]),
    );
    expect(group.items.some((item: HandoffFact) => item.partial)).toBe(true);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4096);
  });
  it('never promotes interrupted shell calls to failure or success', () => {
    const events = [
      {
        seq: 0,
        time: 1,
        type: 'tool/call',
        data: { turn: 1, callId: 'x', name: 'bash', arguments: '{"command":"run"}' },
      },
      {
        seq: 1,
        time: 2,
        type: 'tool/result',
        data: { turn: 1, handoff_terminal: 'synthetic', message: { toolCallId: 'x', isError: true, content: [] } },
      },
    ];
    expect(projectActions(events, true)[0]?.status).toBe('unknown');
    expect(projectActions(events, false)[0]?.status).toBe('unknown');
  });
});

import { NodeStore } from '../src/store.js';
import { InboxStore } from '../src/inbox.js';
import { HandoffHistory } from '../src/handoff.js';
import { handoffEventPage, type AgentConfiguration } from '@nano/product-contracts';

it.each([0, 127])('checks visibility and recovers Unicode results across %i later records', async (count) => {
  const store = new NodeStore(':memory:', 'owner'),
    inbox = new InboxStore(':memory:');
  try {
    const cfg: AgentConfiguration = {
      agentId: 'a',
      workspace: '/tmp',
      revision: '1',
      mode: 'single_thread',
      model: 'model',
      provider: 'test',
      mainRuntime: 'claude',
    };
    store.bind({
      sessionId: 'old',
      agentId: 'a',
      ownerId: 'owner',
      conversationId: 'chat',
      cwd: '/tmp',
      revision: '1',
    });
    const next = { ...cfg, mainRuntime: 'codex' as const, revision: '2' };
    const [rotation] = store.rotateAgentSessions('a', '2', {
      switch: store.freezeRuntimeSwitch(cfg, 'codex', 'op'),
      current: next,
    });
    const sessionId = rotation!.newBinding.sessionId;
    for (const [id, session] of [
      ['one', 'old'],
      ['new', sessionId],
    ])
      store.handoffDb
        .prepare('INSERT INTO inputs(input_id,session_id,relay_id,payload,accepted,turn) VALUES(?,?,?,?,1,1)')
        .run(
          id,
          session,
          id,
          JSON.stringify({
            conversation_id: 'chat',
            metadata: { conversation_type: 'direct' },
            message: { id, sender_type: 'user', sender_user_id: 'owner', content: 'first' },
          }),
        );
    let allowed = true;
    const text = '演练😀'.repeat(9000) + '末尾';
    const events = [
      {
        seq: 0,
        time: 1,
        type: 'tool/call',
        data: { turn: 1, callId: 'x', name: 'bash', arguments: '{"command":"run"}' },
      },
      {
        seq: 1,
        time: 2,
        type: 'tool/result',
        data: {
          turn: 1,
          handoff_terminal: 'result',
          message: { toolCallId: 'x', isError: true, content: [{ type: 'text', text }] },
        },
      },
    ];
    const host = new HandoffHistory(store, inbox, [next], {
      read: async (_, p) =>
        handoffEventPage(
          [
            ...events,
            ...Array.from({ length: count }, (_, n) => ({
              seq: n + 2,
              time: 3,
              type: 'user/message',
              data: { turn: 1 },
            })),
          ],
          p,
        ),
      redact: (s) => s,
      messages: async () => (allowed ? [{ id: 'one', text: 'first', sender: { id: 'owner' } }] : []),
    });
    const input = { sessionId, agentId: 'a', inputIds: ['new'], currentBytes: 1 };
    const p = await host.prepare(input);
    expect(p.content).toContain('first');
    expect(p.content).toContain('Current sender: "owner"');
    const update = store.handoffDb.prepare(
      "UPDATE inputs SET payload=json_set(payload,'$.metadata.conversation_type',?,'$.message.sender_user_id',?) WHERE input_id='new'",
    );
    update.run('group', 'guest');
    expect((await host.prepare(input)).content).not.toContain('Current sender:');
    update.run('direct', 'guest');
    expect((await host.prepare(input)).content).toContain('Current sender: "guest"');
    update.run('direct', 'owner');
    expect(await host.prepare(input)).toEqual(p);
    host.commit(sessionId, 'a', p.token!);
    expect((await host.prepare(input)).content).toBeUndefined();
    let page = await host.read(sessionId, 'a', {});
    if (count) page = await host.read(sessionId, 'a', { cursor: page.next_cursor });
    const ref = (page.items as HandoffFact[]).find((i) => i.kind === 'command')!.ref;
    let result = await host.read(sessionId, 'a', { ref });
    const cursor = result.next_cursor;
    expect(cursor).toMatch(/^P/);
    store.handoffDb
      .prepare("UPDATE inputs SET payload=json_set(payload,'$.message.content',?) WHERE input_id='new'")
      .run(`Continue at ${cursor}`);
    const attached = (await host.prepare(input)).content!;
    expect(attached).toContain(`"requested_cursor":"${cursor}"`);
    expect(attached).toContain(`"ref":"${ref}"`);
    expect(attached).toContain('"next_cursor":"P');
    let raw = '';
    for (let i = 0; i < 50; i++) {
      raw += result.text;
      if (!result.next_cursor) break;
      result = await host.read(sessionId, 'a', { cursor: result.next_cursor });
    }
    expect(raw.length).toBe(text.length);
    expect(raw).toBe(text);
    allowed = false;
    expect((await host.prepare(input)).content).not.toContain('requested_cursor');
    expect(await host.read(sessionId, 'a', { ref })).toEqual({ status: 'unavailable' });
  } finally {
    store.close();
    inbox.close();
  }
});

it('pages the old chat independently of 260 unrelated messages and rechecks linked event turns', async () => {
  const store = new NodeStore(':memory:', 'owner'),
    inbox = new InboxStore(':memory:');
  try {
    const cfg: AgentConfiguration = {
      agentId: 'a',
      workspace: '/tmp',
      revision: '1',
      mode: 'global',
      model: 'model',
      provider: 'test',
      mainRuntime: 'claude',
    };
    store.bind({
      sessionId: 'old',
      agentId: 'a',
      ownerId: 'owner',
      conversationId: 'global:a',
      cwd: '/tmp',
      revision: '1',
    });
    const next = { ...cfg, mainRuntime: 'codex' as const, revision: '2' };
    const [rotation] = store.rotateAgentSessions('a', '2', {
      switch: store.freezeRuntimeSwitch(cfg, 'codex', 'op'),
      current: next,
    });
    const sessionId = rotation!.newBinding.sessionId;
    const put = (n: number, target: string, turn: number, live = false) => {
      const id = 'm' + n;
      const payload = {
        conversation_id: target,
        metadata: { conversation_type: 'direct' },
        message: { id, sender_user_id: 'owner', sender_type: 'user', content: 'body-' + n },
      };
      inbox.handoffDb
        .prepare(
          "INSERT INTO inbox(seq,agent_id,target,message_id,payload,attention,consumed,review_state) VALUES(?,'a',?,?,?,1,?,'admitted')",
        )
        .run(n, target, id, JSON.stringify(payload), live ? 0 : 1);
      if (live)
        inbox.handoffDb
          .prepare("INSERT INTO inbox_notifications VALUES(?,?,'a',?,'wake',0)")
          .run(sessionId, id, JSON.stringify([n]));
      else inbox.handoffDb.prepare("INSERT INTO ingestions VALUES(?,'old',?)").run(n, turn);
    };
    for (let n = 1; n <= 290; n++) put(n, n <= 30 ? 'chat' : 'other', n === 290 ? 3 : n);
    put(291, 'chat', 291, true);
    inbox.preparePublication('old:uncertain', 'peer', 'send', 'a', { turn: 29, text: 'check' });
    inbox.settlePublication('old:uncertain', 'unknown');
    let canRead = true;
    const events = [2, 3].map((turn) => ({
      seq: turn,
      time: turn,
      type: 'assistant/message',
      data: { turn, message: { content: [{ type: 'text', text: 'answer-' + turn }] } },
    }));
    const host = new HandoffHistory(store, inbox, [next], {
      canRead: async () => canRead,
      read: async (_, p) => handoffEventPage(events, p),
      redact: (s) => s,
      messages: async (_, target, ids) =>
        target === 'chat' ? ids.map((id) => ({ id, text: 'body-' + id.slice(1), sender: { id: 'owner' } })) : [],
    });
    const p = await host.prepare({ agentId: 'a', sessionId, inputIds: ['m291'], currentBytes: 1 });
    expect(p.content).toContain('body-30');
    expect(p.content).toContain('"omitted":true');
    expect(p.content).toContain('"earlier_messages"');
    expect(p.content).toContain('"destination":"peer"');
    canRead = false;
    const revoked = await host.prepare({ agentId: 'a', sessionId, inputIds: ['m291'], currentBytes: 1 });
    expect(revoked.content).not.toContain('peer');
    host.commit(sessionId, 'a', p.token!);
    let page = await host.read(sessionId, 'a', {});
    const results = [];
    for (let n = 0; n < 8; n++) {
      for (const item of page.items as HandoffFact[]) {
        const detail = await host.read(sessionId, 'a', { ref: item.ref });
        results.push(detail.text);
      }
      if (!page.next_cursor) break;
      page = await host.read(sessionId, 'a', { cursor: page.next_cursor });
    }
    expect(results).toContain('body-2');
    expect(results).toContain('answer-2');
    expect(results).not.toContain('answer-3');
    expect(new Set(results).size).toBe(31);
    expect(results.length).toBe(31);
  } finally {
    store.close();
    inbox.close();
  }
});
