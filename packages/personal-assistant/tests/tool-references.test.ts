import { agentSessionStores, createGlobalAgent } from './global-agent-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { RelayInput, RuntimeEvent } from '@nano/product-contracts';
import { GlobalAgent, type ProductCall } from '../src/global-agent.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';

const external = 'external:personal-agent:feishu:cli_a449d9dfb789cd8:dm:ou_2c73e759316310c16a2ddf99fdec10ff';
const runtime = { onNotification: () => () => {}, request: async (method: string) => method === 'session.work.children' ? {children:[]} : { events: [], durable: true, status: 'idle' } };
const base: ProductCall = { method: '', args: {}, agentId: 'alice', ownerId: 'owner', sessionId: 'main', rootSessionId: 'main', callId: '', operationId: '' };
const call = (product: GlobalAgent, method: string, args: Record<string, unknown>, id = method) => product.call({ ...base, method, args, callId: id, operationId: `main:${id}` }) as Promise<any>;
const message = (id: string): RelayInput => ({ agent_id: 'alice', conversation_id: external, relay_task_id: id, idempotency_key: id,
  metadata: { conversation_type: 'direct' }, message: { id, content: id, sender_type: 'user', sender_user_id: 'owner', attachments: [] },
});

it('presents complete conversation messages compactly and marks cross-page fragments', () => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    const refs = store.toolReferences;
    const source = { conversation_id: 'chat', target: 'chat', name: 'Team' };
    const part = (message_id: string, part_key: string, total_parts: number, content: unknown) => ({ message_id, source, sender: { name: 'Alice', kind: 'user' }, part_key, total_parts, complete_message: total_parts === 1, content: [content] });
    const result = refs.result('alice', 'conversations', { history_scope: 'im_history', messages: [
      part('complete', '0', 2, { type: 'text', text: 'hello' }), part('complete', '1', 2, { type: 'attachment', url: '/file' }),
      part('long', '0', 2, { type: 'text', text: 'first' }),
    ], has_more: true, next_cursor: 'cursor-1' }, 'search') as any;
    expect(result).not.toHaveProperty('has_more');
    expect(result.next_cursor).toMatch(/^p_/);
    expect(result.messages[0]).toMatchObject({ message_id: 'complete', content: [{ type: 'text', text: 'hello' }, { type: 'attachment', url: '/file' }] });
    expect(result.messages[0]).not.toHaveProperty('partial');
    expect(result.messages[0]).not.toHaveProperty('complete_message');
    expect(result.messages[1].partial).toEqual({ first_part: 1, last_part: 1, total_parts: 2 });
    const last = refs.result('alice', 'conversations', { messages: [part('long', '1', 2, { type: 'text', text: 'last' })], has_more: false, next_cursor: null }, 'read') as any;
    expect(last.messages[0].partial).toEqual({ first_part: 2, last_part: 2, total_parts: 2 });
    expect(last).not.toHaveProperty('next_cursor');

    const truncatedSearch = refs.result('alice', 'search_messages', {
      history_scope: 'im_history',
      messages: [
        { message_id: 'long-hit', source, sender: { name: 'Alice', kind: 'user' }, part_key: '0', total_parts: 1, complete_message: false, snippet_truncated: true, content: [{ type: 'text', text: '…matched snippet…' }] },
        { message_id: 'short1', source, sender: { name: 'Alice', kind: 'user' }, part_key: '0', total_parts: 1, complete_message: true, content: [{ type: 'text', text: 'short full message' }] },
      ],
      has_more: false,
      next_cursor: null,
    }, 'search') as any;
    expect(truncatedSearch.messages[0]).toMatchObject({ message_id: 'long-hit', snippet_truncated: true });
    expect(truncatedSearch.messages[0]).not.toHaveProperty('complete_message');
    expect(truncatedSearch.messages[0]).not.toHaveProperty('partial');
    expect(truncatedSearch.messages[1]).toMatchObject({ message_id: 'short1' });
    expect(truncatedSearch.messages[1]).not.toHaveProperty('complete_message');
    expect(truncatedSearch.messages[1]).not.toHaveProperty('snippet_truncated');
    expect(refs.arguments('alice', 'search_messages', { query: 'deploy', alternates: ['发布', 'rollout'] }))
      .toEqual({ query: 'deploy', alternates: ['发布', 'rollout'] });
  } finally { store.close(); }
});

it('keeps compact Feishu targets and frozen Inbox pages valid after restart, with canonical approval, images and delivery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nano-tool-references-'));
  let store: NodeStore, inbox: InboxStore, product: GlobalAgent;
  let sent = 0;
  let events: RuntimeEvent[] = [];
  const open = () => {
    store = new NodeStore(join(dir, 'node.sqlite3'), 'owner'); inbox = new InboxStore(join(dir, 'inbox.sqlite3'));
    for (const [agentId, sessionId] of [['alice', 'main'], ['bob', 'other']]) store.bind({ agentId, sessionId, ownerId: 'owner', conversationId: `global:${agentId}`, cwd: dir, revision: '1' });
    store.aliasConversation('alice', 'c_shadow', external);
    product = createGlobalAgent({ store, inbox, runtime: { ...runtime,
      request: async method => method === 'session.work.children' ? {children:[]} : { events, durable: true, status: 'idle' },
    },
      agents: [{ agentId: 'alice', workspace: dir, revision: '1', provider: 'test', model: 'test', mode: 'global' }],
      relay: { async request(type, payload) {
        if (type === 'agent.session.ensure')return {type:'ack',payload:{}};
        if (type === 'agent.work.append') return { type: 'ack', payload: { through_seq: (payload.events as any[]).at(-1).seq } };
        if (type === 'conversation.query') {
          const info = { target: external, id: external, type: 'direct', channel: 'feishu', owner_recipient: true, name: 'Owner' };
          if (payload.action === 'describe') return { type: 'result', payload: { ok: true, result: { conversations: [info] } } };
          expect(payload.target).toBe(external);
          return { type: 'result', payload: { ok: true, result: info } };
        }
        if (type === 'task_graph.command') {
          expect(payload.args).toMatchObject({ conversation_id: 'c_shadow' });
          return { type: 'result', payload: { ok: true, result: { graph_id: 'tg_12345678' } } };
        }
        expect(type).toBe('agent.message'); expect(payload.to).toBe(`conversation:${external}`); sent++;
        return { type: 'ack', payload: { message_id: 'sent-1', conversation_id: external } };
      } }, image: async () => 'image-bytes',
    });
  };
  const close = async () => { await product.stop(); inbox.close(); store.close(); };
  open();
  try {
    const photo = message('first'); photo.message.attachments.push({ url: 'private-photo', content_type: 'image/png' });
    inbox.receive(photo, true); inbox.receive(message('second'), true);
    const target = (await call(product, 'inbox', { action: 'check' })).sources[0].target;
    expect(target).toMatch(/^f_[a-f0-9]{6}$/);
    const first = await call(product, 'inbox', { action: 'read', target, limit: 1 }, 'first');
    expect(first).toMatchObject({ target, messages: [{ id: 'first' }] });
    expect(first.messages[0]).not.toHaveProperty('target');
    expect(first.next_cursor).toMatch(/^p_[a-f0-9]{6}$/);
    expect(inbox.commitRead('main', 'first', [{ type: 'text', text: 'truncated' }], false)).toBe(false);
    expect(inbox.commitRead('main', 'first', [{ type: 'text', text: JSON.stringify(first) }], false, 1)).toBe(true);
    const original = 'deadbeef000000000000000000000002';
    store.toolReferences.messageRef('alice', 'deadbeef000000000000000000000001');
    const ref = store.toolReferences.messageRef('alice', original);
    expect(ref).not.toBe('deadbeef');
    await close(); open();
    const lookup = { ...base, method: 'memory.resolve_request', args: { ref } };
    expect(await product.call(lookup)).toBe(original);
    expect(await product.call({ ...lookup, agentId: 'bob', sessionId: 'other', rootSessionId: 'other' })).toBe(ref);
    await expect(product.call({ ...lookup, sessionId: 'child' })).rejects.toThrow('bound root');
    expect((await call(product, 'inbox', { action: 'check' })).sources[0].target).toBe(target);
    expect(await call(product, 'inbox', { action: 'read', target, limit: 1 }, 'first')).toEqual(first);
    const page = await call(product, 'inbox', { action: 'read', target, cursor: first.next_cursor, limit: 1 }, 'photo');
    const image = await call(product, 'inbox.image', { url: 'private-photo', message_id: 'first' }, 'photo');
    expect(image.source).toEqual({ kind: 'chat', conversationId: external, messageId: 'first', url: 'private-photo' });
    const content = [{ type: 'text', text: JSON.stringify(page) }, { type: 'image', attachment: { attachmentId: 'image' } }];
    await call(product, 'inbox.prepare', { content }, 'photo');
    expect(inbox.commitRead('main', 'photo', content, false, 1)).toBe(true);
    events = [{ seq: 1, time: 1, type: 'tool/result', data: { turn: 1, message: { toolCallId: 'photo', content, isError: false } } }];
    inbox.receive(message('later'), true);
    const last = await call(product, 'inbox', { action: 'read', target, cursor: page.next_cursor }, 'last');
    expect(last.messages.map((item: any) => item.id)).toEqual(['second']);
    expect(inbox.commitRead('main', 'last', [{ type: 'text', text: JSON.stringify(last) }], false, 1)).toBe(true);
    expect(await call(product, 'send_message', { target, text: 'draft' }, 'draft')).toMatchObject({ status: 'held_for_revalidation', target, inbox_targets: [target] });
    expect(sent).toBe(0);
    expect(inbox.journal(0).find(event => event.type === 'inbox_read_committed')).toBeUndefined();
    const correction = await call(product, 'inbox', { action: 'read', target }, 'correction');
    expect(inbox.commitRead('main', 'correction', [{ type: 'text', text: JSON.stringify(correction) }], false, 1)).toBe(true);
    expect(await call(product, 'send_message.context', { target })).toMatchObject({ target: external, channel: 'feishu', recipient: { kind: 'owner' } });
    expect(await call(product, 'conversations', { action: 'info', target })).toMatchObject({ target, name: 'Owner' });
    expect(await call(product, 'task_graph', { action: 'create', target, title: 'Plan', mode: 'dag', request_key: 'plan' })).toMatchObject({ ok: true });
    // Task Graph has drained the root Work cut. The persisted image read keeps its canonical source.
    expect(inbox.journal(0).find(event => event.type === 'inbox_read_committed')).toMatchObject({
      payload: { source_refs: [{ conversation_id: external, message_id: 'first' }] },
    });
    const sentResult = await call(product, 'send_message', { target, text: 'done' }, 'send');
    expect(sentResult).toEqual({ status: 'sent', target, message_id: 'sent-1' });
    expect(await call(product, 'send_message', { target: external, text: 'done' }, 'send')).toEqual(sentResult);
    expect(sent).toBe(1);
    // Reusing a same-conversation image must not collapse two distinct message sources.
    for (const id of ['shared-1', 'shared-2']) {
      const shared = message(id); shared.message.attachments = photo.message.attachments;
      inbox.receive(shared, true);
    }
    await call(product, 'inbox', { action: 'read', target }, 'shared');
    for (const id of ['shared-1', 'shared-2']) {
      expect((await call(product, 'inbox.image', { url: 'private-photo', message_id: id }, 'shared')).source.messageId).toBe(id);
    }
    await expect(call(product, 'inbox.image', { url: 'private-photo', message_id: 'not-in-page' }, 'shared')).rejects.toThrow('current Inbox read');
    for (const args of [{ action: 'info', target }, { action: 'list', cursor: first.next_cursor }]) {
      await expect(product.call({ ...base, agentId: 'bob', sessionId: 'other', rootSessionId: 'other', method: 'conversations', args })).rejects.toThrow('scope');
    }
  } finally { await close(); rmSync(dir, { recursive: true }); }
});

it.each(['conversations', 'read_messages', 'search_messages', 'threads', 'task_graph'])('round-trips %s pagination without exposing its opaque state or changing native schedule IDs', async method => {
  const { store, inbox } = agentSessionStores({ agentId: 'alice', sessionId: 'main', ownerId: 'owner', conversationId: 'global:alice', cwd: '/tmp', revision: '1' });
  const legacy = Buffer.from(JSON.stringify({ snapshot: '00000000-0000-4000-8000-000000000000', offset: 20 })).toString('base64url');
  const observed: Record<string, unknown>[] = [];
  const product = createGlobalAgent({ agents: [], store, inbox, runtime,
    relay: { async request(type, payload) {
      const args = type === 'task_graph.command' ? payload.args as Record<string, unknown> : payload;
      observed.push(args);
      return { type: 'result', payload: { ok: true, result: { items: [{ id: 'kept', content: { target: external, next_cursor: legacy } }], next_cursor: legacy } } };
    } },
  });
  try {
    const baseArgs = method === 'read_messages' || method === 'search_messages' ? { query: 'hello' } : { action: 'list', query: 'hello' };
    const unwrap = (result: any) => method === 'task_graph' ? result.result : result;
    const first = unwrap(await call(product, method, baseArgs));
    expect(first.next_cursor).toMatch(/^p_[a-f0-9]{6}$/);
    expect(first.items[0].content).toEqual({ target: external, next_cursor: legacy });
    expect(unwrap(await call(product, method, { ...baseArgs, cursor: first.next_cursor })).next_cursor).toBe(first.next_cursor);
    expect(observed.at(-1)).toMatchObject({ cursor: legacy, query: 'hello' });
    await call(product, method, { ...baseArgs, cursor: legacy });
    expect(observed.at(-1)).toMatchObject({ cursor: legacy });
    const otherMethod = method === 'conversations' ? 'task_graph' : 'conversations';
    await expect(call(product, otherMethod, { action: 'list', cursor: first.next_cursor })).rejects.toThrow('scope');
    await expect(call(product, method, { ...baseArgs, cursor: 'p_unknown' })).rejects.toThrow('reference');
    const native = { id: 'schedule-00000000-0000-4000-8000-000000000000' };
    expect(store.toolReferences.arguments('alice', 'schedule.delete', native)).toEqual(native);
    expect(store.toolReferences.result('alice', 'schedule.delete', native)).toEqual(native);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('maps task_graph short user references bidirectionally and projects task-context actors and conversations without altering canonical dedup keys', () => {
  const store = new NodeStore(':memory:', 'owner');
  const inbox = new InboxStore(':memory:');
  try {
    const refs = store.toolReferences;
    const aliceUuid = '00000000-0000-4000-8000-000000000011';
    const bobUuid = '00000000-0000-4000-8000-000000000022';
    const convRaw = 'conv-release-group-000000000000001';
    const msgRaw = '00000000-0000-4000-8000-0000000000aa';

    const aliceShort = refs.userRef('q', aliceUuid);
    const bobShort = refs.userRef('q', bobUuid);
    const convShort = refs.conversationRef('q', convRaw);
    expect(aliceShort).toMatch(/^u_[a-f0-9]{6}$/);
    expect(bobShort).toMatch(/^u_[a-f0-9]{6}$/);
    expect(convShort).toMatch(/^c_[a-f0-9]{6}$/);

    // 1) Outbound task_graph arguments: top-level + operations[] (including optional user: prefix, preserving agent assignees)
    const mappedArgs = refs.arguments('q', 'task_graph', {
      action: 'create',
      target: convShort,
      conversation_id: convShort,
      proposed_for_user_id: aliceShort,
      assignee: { type: 'user', id: `user:${bobShort}` },
      wait: { asked_user_id: aliceShort, question: 'Approve?' },
      operations: [
        { op: 'add_task', container_id: 'n1', title: 'Subtask', proposed_for_user_id: `user:${bobShort}`, assignee: { type: 'agent', id: 'q' } },
        { op: 'update_task', node_id: 'n2', patch: { proposed_for_user_id: aliceShort, wait: { asked_user_id: bobShort } } },
        { op: 'approve_task', node_id: 'n2', assignee_type: 'user', assignee_id: bobShort },
        { op: 'set_assignee', node_id: 'n3', assignee: { type: 'user', id: aliceShort } },
      ],
    }) as any;

    expect(mappedArgs.conversation_id).toBe(convRaw);
    expect(mappedArgs.proposed_for_user_id).toBe(aliceUuid);
    expect(mappedArgs.assignee).toEqual({ type: 'user', id: bobUuid });
    expect(mappedArgs.wait.asked_user_id).toBe(aliceUuid);
    expect(mappedArgs.operations[0].proposed_for_user_id).toBe(bobUuid);
    expect(mappedArgs.operations[0].assignee).toEqual({ type: 'agent', id: 'q' });
    expect(mappedArgs.operations[1].patch.proposed_for_user_id).toBe(aliceUuid);
    expect(mappedArgs.operations[1].patch.wait.asked_user_id).toBe(bobUuid);
    expect(mappedArgs.operations[2].assignee_id).toBe(bobUuid);
    expect(mappedArgs.operations[3].assignee).toEqual({ type: 'user', id: aliceUuid });

    // 2) Inbound task_graph result: recursively projects user and conversation IDs across nodes and focus sections
    const projectedResult = refs.result('q', 'task_graph', {
      graph_id: 'tg_1',
      conversation_id: convRaw,
      nodes: [{
        node_id: 'n1',
        conversation_id: convRaw,
        proposed_for_user_id: aliceUuid,
        created_by: { type: 'user', id: aliceUuid },
        updated_by_actor: { type: 'agent', id: 'q' },
        assignee: { type: 'user', id: bobUuid },
        wait: { asked_user_id: aliceUuid },
        resume_request: { actor_id: bobUuid },
        doing_wake: { actor: { type: 'user', id: aliceUuid } },
      }],
      needs_you: [{ graph_id: 'tg_1', node_id: 'n1', conversation_id: convRaw, proposed_for_user_id: aliceUuid }],
    }) as any;

    expect(projectedResult.conversation_id).toBe(convShort);
    expect(projectedResult.nodes[0]).not.toHaveProperty('doing_wake');
    expect(projectedResult.nodes[0]).toMatchObject({
      conversation_id: convShort,
      proposed_for_user_id: aliceShort,
      created_by: { type: 'user', id: aliceShort },
      updated_by_actor: { type: 'agent', id: 'q' },
      assignee: { type: 'user', id: bobShort },
      wait: { asked_user_id: aliceShort },
      resume_request: { actor_id: bobShort },
    });
    expect(projectedResult.needs_you[0]).toMatchObject({ conversation_id: convShort, proposed_for_user_id: aliceShort });

    // 3) InboxStore systemContextEntry: projects model-visible JSON while preserving raw inputId/conversationId and legacy commit compatibility
    const noticeInput: RelayInput = {
      agent_id: 'q',
      conversation_id: convRaw,
      relay_task_id: 'sys-1',
      idempotency_key: 'sys-1',
      metadata: { conversation_type: 'group', task_context: true },
      message: {
        id: msgRaw,
        content: `Rejected by <mention type="user" target_id="${bobUuid}">@Bob</mention>`,
        sender_type: 'system',
        created_at: '2027-03-15T12:00:00Z',
        attachments: [],
        system_notice: {
          kind: 'task_graph',
          conversation_id: convRaw,
          previous_status: 'proposed',
          status: 'closed',
          actor: { type: 'user', id: bobUuid },
          human_control: { action: 'pause', actor: { type: 'user', id: aliceUuid }, scope: { agent_id: 'q', conversation_id: convRaw } },
        },
      },
    };
    inbox.receive(noticeInput, true);
    const unprojectedContent = inbox.prepareSystemContext('q', 'q-root')[0]!.content;

    inbox.attachToolReferences(refs);
    const projectedEntry = inbox.prepareSystemContext('q', 'q-root')[0]!;
    expect(projectedEntry.inputId).toBe(msgRaw);
    expect(projectedEntry.conversationId).toBe(convRaw);
    expect(projectedEntry.conversationRef).toBe(convShort);
    const text = projectedEntry.content[0]!.text;
    expect(text).toContain(convShort);
    expect(text).not.toContain(bobShort); // no redundant business actor on the control channel
    expect(text).toContain(aliceShort);
    expect(text).not.toContain(bobUuid);
    expect(text).not.toContain(aliceUuid);
    expect(text).not.toContain(convRaw);

    expect(inbox.commitSystemContext('q', 'q-root', msgRaw, unprojectedContent, 1)).toBe(true);
  } finally {
    inbox.close();
    store.close();
  }
});

it('strips visual avatar_version metadata across all projected tool methods without altering user text', () => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    const refs = store.toolReferences;
    const cases: Array<[string, Record<string, unknown>, string?]> = [
      ['inbox', {
        sources: [{ id: 'c_1', target: 'c_1', participants: [{ id: 'u_1', display_name: 'Alice', avatar_version: 'deadbeef1234' }] }],
        messages: [{ id: 'm_1', content: 'literal avatar_version in text stays', sender: { id: 'u_1', display_name: 'Alice', avatar_version: 'deadbeef1234' } }],
        security_incidents: [{ incident_ref: 'inc_1', actor_id: 'u_2', avatar_version: 'cafe12345678' }],
      }],
      ['conversations', {
        conversations: [{ id: 'c_1', target: 'c_1', members: [{ user_id: 'u_1', display_name: 'Alice', avatar_version: 'deadbeef1234' }] }],
        messages: [{ message_id: 'm_1', sender: { id: 'u_1', name: 'Alice', avatar_version: 'deadbeef1234' }, content: [{ type: 'text', text: 'hi' }] }],
      }, 'read'],
      ['read_messages', {
        messages: [{ message_id: 'm_1', sender: { id: 'u_1', name: 'Alice', avatar_version: 'deadbeef1234' }, reply_to: { message_id: 'm_0', sender: { id: 'u_2', avatar_version: '112233445566' } }, content: 'hi' }],
      }],
      ['search_messages', {
        messages: [{ message_id: 'm_1', sender: { id: 'u_1', name: 'Alice', avatar_version: 'deadbeef1234' }, content: [{ type: 'text', text: 'match' }] }],
      }],
      ['send_message.context', {
        target: 'c_1',
        recipient: { kind: 'user', id: 'u_1', display_name: 'Alice', avatar_version: 'deadbeef1234' },
      }],
      ['threads', {
        threads: [{ target: 'c_1:m_1', participants: [{ id: 'u_1', actor: { id: 'u_1', avatar_version: 'deadbeef1234' } }] }],
      }, 'list'],
      ['personal_sources', {
        items: [{ id: 'c_1', participants: [{ id: 'u_1', avatar_version: 'deadbeef1234' }] }],
      }],
      ['task_graph', {
        ok: true,
        result: {
          graph_id: 'tg_1',
          nodes: [{
            id: 'n1',
            title: 'Task mentioning avatar_version',
            created_by: { type: 'user', id: 'u_1', display_name: 'Alice', avatar_version: 'deadbeef1234' },
            assignee: { type: 'user', id: 'u_2', display_name: 'Bob', avatar_version: null },
            updated_by_actor: { type: 'user', id: 'u_1', display_name: 'Alice', avatar_version: 'deadbeef1234' },
          }],
        },
      }],
    ];
    for (const [method, payload, action] of cases) {
      const projected = JSON.stringify(refs.result('alice', method, payload, action));
      expect(projected, method).not.toContain('"avatar_version"');
    }
    const inboxOut = refs.result('alice', 'inbox', cases[0]![1]) as any;
    expect(inboxOut.messages[0].content).toBe('literal avatar_version in text stays');
  } finally {
    store.close();
  }

  const inbox = new InboxStore(':memory:');
  try {
    const obsInput: RelayInput = {
      agent_id: 'alice',
      conversation_id: 'c_obs',
      relay_task_id: 'obs_m_obs_1',
      idempotency_key: 'obs_m_obs_1',
      metadata: { conversation_type: 'direct', pa_observation: true },
      message: { id: 'm_obs_1', content: 'unchanged internal relay', sender_type: 'user', sender_user_id: 'u_peer', attachments: [] },
    };
    inbox.acceptRelay(obsInput, false, true);
    expect(() => inbox.acceptRelay({ ...obsInput }, false, true)).not.toThrow();
  } finally {
    inbox.close();
  }
});

it('addresses each same-name PA principal separately, even in a quoted message', () => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    const refs = store.toolReferences;
    const sender = (id: string) => ({name:'Personal Agent', type:'agent', id:'assistant-' + id,
      represents:{id, name:'Chen'}});
    const msg = {id:'reply', sender:sender('second-owner'), reply_to:{message_id:'first', sender:sender('first-owner')}};
    const {messages:[projected]} = refs.result('alice', 'inbox', {messages:[msg]}) as any;
    const target = (from: typeof msg.sender) => refs.resolveTarget('alice', 'user:' + from.represents.id);
    expect(target(projected.sender)).toBe('user:second-owner');
    expect(target(projected.reply_to.sender)).toBe('user:first-owner');
    expect(projected.sender.represents.id).not.toBe(msg.sender.represents.id);
    expect(projected.sender.represents.id).not.toBe(projected.sender.id);
  } finally { store.close(); }
});

it.each(['user:person', 'agent:helper'])('returns the delivered chat as a reusable target for %s', target => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    const refs = store.toolReferences;
    const receipt = refs.result('alice', 'send_message', {
      status: 'sent', target, conversation_id: 'c_actual_direct_conversation', message_id: 'sent-message',
    }) as {target: string};
    expect(receipt).toMatchObject({ conversation_id: receipt.target });
    expect(refs.resolveTarget('alice', receipt.target)).toBe('c_actual_direct_conversation');
  } finally { store.close(); }
});

it('projects both proposal decision makers consistently for Inbox and history',()=>{
  const store=new NodeStore(':memory:','owner');
  try {
    const refs=store.toolReferences;
    const before={type:'user',id:'human-alice-long',name:'Alice'};
    const after={type:'user',id:'human-bob-long',name:'Bob'};
    const expected={from:{...before,id:refs.userRef('a',before.id)},to:{...after,id:refs.userRef('a',after.id)}};
    for(const raw of [
      {sender_type:'system',system_notice:{kind:'task_graph',change_kinds:['proposed_for'],previous_proposed_for:before,proposed_for:after}},
      {type:'system',event:'task_graph',changes:{proposed_for:{from:before,to:after}}},
    ]) expect(refs.projectMessageRecord('a',raw)).toMatchObject({changes:{proposed_for:expected}});
  } finally { store.close(); }
});

it('reuses read_messages failure notices for Crewden retry and status through the bound PA', async () => {
  const {store, inbox} = agentSessionStores({agentId:'alice', sessionId:'main', ownerId:'owner', conversationId:'global:alice', cwd:'/tmp', revision:'1'});
  const chat = 'conversation-with-owner', notice = 'deab1234-4855-4056-93cc-cba6b918af58';
  const submissions: Record<string, unknown>[] = [];
  const product = createGlobalAgent({store, inbox, runtime,
    agents: [{agentId:'alice', workspace:'/tmp', revision:'1', provider:'test', model:'test', mode:'global',
      personal:{bindingId:'binding', ownerId:'owner', conversationId:chat, epoch:1}}],
    relay: {async request(type, payload) {
      if (type === 'agent.session.ensure') return {type:'ack', payload:{}};
      if (type === 'pa.sources') return {type, payload:{ok:true, result:{items:[], policy:{revision:1}}}};
      if (type === 'conversation.query') return {type, payload:{ok:true, result:{target:chat, messages:[
        {message_id:notice, type:'system', source:{conversation_id:chat}, content:[{type:'text', text:'未能完成处理'}]},
      ]}}};
      expect(type).toBe('pa.operation');
      submissions.push(payload);
      return {type, payload:{ok:true, result:{status:'pending'}}};
    }},
  });
  try {
    const {target, messages} = await call(product, 'read_messages', {target:chat});
    const args = {conversation_id:target, notice_message_id:messages[0].message_id};
    expect(args.notice_message_id).toHaveLength(8);
    await call(product, 'crewden', {action:'request', operation:'message.retry', args, source_message_id:'owner', request_key:'key'}, 'retry');
    await call(product, 'crewden', {action:'query', operation:'message.retry_status', args}, 'status');
    expect(submissions.map(s => s.operation)).toEqual(['message.retry', 'message.retry_status']);
    for (const request of submissions) expect(request).toMatchObject({
      agent_id:'alice', binding_id:'binding', args:{conversation_id:chat, notice_message_id:notice},
    });
    expect(store.toolReferences.resolveMessageId('other', args.notice_message_id)).not.toBe(notice);
  } finally {await product.stop(); inbox.close(); store.close();}
});

it('keeps Crewden user and message references consistent across members, tasks and threads', () => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    const refs = store.toolReferences;
    const user = 'user-with-long-id', thread = 'thread-with-long-id';
    const memberRef = refs.userRef('alice', user), messageRef = refs.messageRef('alice', thread);
    const raw = {
      members:[{id:user, membership_status:'pending'}, {type:'agent', id:'writer'}],
      active:[{proposed_for_user_id:user, wait:{asked_user_id:user, source_message_ids:[thread]},
        thread_root_id:thread, resume_request:{actor_id:user}}],
      unread_threads:[{root_message_id:thread}], notice_message_id:thread,
    };
    const short = refs.result('alice', 'crewden', raw) as typeof raw;
    expect(short).toEqual({
      members:[{id:memberRef, membership_status:'pending'}, {type:'agent', id:'writer'}],
      active:[{proposed_for_user_id:memberRef, wait:{asked_user_id:memberRef, source_message_ids:[messageRef]},
        thread_root_id:messageRef, resume_request:{actor_id:memberRef}}],
      unread_threads:[{root_message_id:messageRef}], notice_message_id:messageRef,
    });
    expect(refs.arguments('alice', 'crewden', {args:{user_id:short.members[0].id}}).args).toEqual({user_id:user});
    const account = refs.result('alice','crewden',{id:user, user_id:user, owner_id:'owner-with-long-id'});
    expect(account).toMatchObject({id:memberRef, user_id:memberRef, owner_id:expect.stringMatching(/^k_/)});
    expect(refs.arguments('alice','crewden',{args:account}).args).toEqual({id:user, user_id:user, owner_id:'owner-with-long-id'});
    expect(refs.arguments('alice', 'crewden', {args:short}).args).toEqual(raw);
  } finally { store.close(); }
});
