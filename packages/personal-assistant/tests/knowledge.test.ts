import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import { NodeStore } from '../src/store.js';
import { InboxStore } from '../src/inbox.js';
import { KnowledgeUpdates } from '../src/knowledge.js';

it('retains maintenance links without writes or history traversal and recovers them idempotently', async () => {
  const home=await mkdtemp(join(tmpdir(),'nano-maintenance-links-'));
  const store=new NodeStore(join(home,'node.db'),'owner'),inbox=new InboxStore(join(home,'inbox.db'));
  store.bind({sessionId:'main',agentId:'a',conversationId:'global:a',ownerId:'owner',cwd:home,revision:'1'});
  const agent:AgentConfiguration={agentId:'a',workspace:home,revision:'1',mode:'global',provider:'test',model:'test'};
  const reviews=['running','completed','error','cancelled'].map((status,index)=>({id:`review-${index}`,status,agentId:'a',rootSessionId:'main',childSessionId:`maintenance-${index}`,kind:'combined',at:1000+index}));
  const calls:string[]=[];let signals=0;
  const options={nodeId:'node',agents:[agent],store,inbox,onError:(error:unknown)=>{throw error;},onWork:()=>{signals++;},
    runtime:{onNotification:()=>()=>{},request:async(method:string)=>{calls.push(method);if(method!=='knowledge.facts')throw new Error('History and execution must remain demand-loaded');return{facts:[],reviews:[...reviews,{...reviews[0],id:'foreign',rootSessionId:'unbound'}]};}},
    relay:{request:async()=>{throw new Error('No public notice without a knowledge change');}},im:async()=>({})};
  let updates=new KnowledgeUpdates(options);
  try{
    await updates.recover();
    const links=inbox.journal(0).filter(event=>event.type==='session_linked');
    expect(links.map(event=>({root:event.root_agent_id,session:event.session_id,payload:event.payload}))).toEqual(reviews.map(review=>({root:'a',session:'main',payload:expect.objectContaining({parent_session_id:'main',child_session_id:review.childSessionId,title:'记忆与技能复盘'})})));
    expect(signals).toBe(1);
    await updates.stop();updates=new KnowledgeUpdates(options);await updates.recover();
    expect(inbox.journal(0).filter(event=>event.type==='session_linked')).toHaveLength(4);
    expect(signals).toBe(1);expect(calls).toEqual(['knowledge.facts','knowledge.facts']);
  }finally{await updates.stop();inbox.close();store.close();await rm(home,{recursive:true,force:true});}
});

it('recovers committed changes without re-enabling disabled skills and retries unacknowledged notices', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-knowledge-product-'));
  const store = new NodeStore(join(home, 'node.db'), 'owner'); const inbox = new InboxStore(join(home, 'inbox.db'));
  store.bind({ sessionId: 'original', agentId: 'a', conversationId: 'original-chat', ownerId: 'owner', cwd: home, revision: '1' });
  store.bind({ sessionId: 'later', agentId: 'a', conversationId: 'later-chat', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = { agentId: 'a', workspace: home, revision: '1', mode: 'single_thread', provider: 'test', model: 'test', skillSelection: { mode: 'explicit_denylist', names: ['new-skill'] } };
  const facts = [{ id: 'write', agentId: 'a', rootSessionId: 'original', sessionId: 'child', reviewId: 'review', turn: 1, kind: 'skills', action: 'create', name: 'new-skill', scope: 'agent', skill_root: join(home, '.nanoassistant/skills') }];
  let status = 'running'; let fail = true; const notices: Record<string, unknown>[] = []; const enables: unknown[] = [];
  const runtime: RuntimePort = { onNotification: () => () => {}, request: async method => {
    if (method === 'knowledge.facts') return { facts: [...facts], reviews: [{ id: 'review', status }] };
    if (method === 'knowledge.acknowledge') facts.splice(0); return {};
  } };
  const options = { nodeId: 'node', agents: [agent], runtime, store, inbox, onError: () => {}, im: async (path: string, init?: RequestInit) => {
    if (path.endsWith('source=mirror')) return { skills: [], profile_version: 7 };
    enables.push(JSON.parse(String(init?.body))); agent.skillSelection!.names.push('new-skill'); return {};
  }, relay: { request: async (_type: string, payload: Record<string, unknown>) => {
    notices.push(payload); if (fail) throw new Error('Disconnected before receipt'); return { type: 'ack', payload: { message_id: 'notice-1' } };
  } } };
  let updates = new KnowledgeUpdates(options);
  try {
    await updates.recover(); expect(notices).toHaveLength(0); expect(enables).toHaveLength(0);
    status = 'completed'; await updates.recover(); expect(facts).toHaveLength(1);
    expect(enables).toEqual([]);
    expect(agent.skillSelection?.names).toEqual(['new-skill']);
    await updates.stop(); updates = new KnowledgeUpdates(options); fail = false;
    await updates.recover(); expect(facts).toHaveLength(0); expect(enables).toHaveLength(0);
    expect(notices).toHaveLength(2); expect(notices[0]).toEqual(notices[1]);
    expect(notices[0]).toMatchObject({ node_id: 'node', conversation_id: 'original-chat', system_notice: { updated_targets: ['skills'] } });
  } finally { await updates.stop(); inbox.close(); store.close(); await rm(home, { recursive: true, force: true }); }
});

it('updates Dreaming Work titles and metrics without duplicating its host receipt', async () => {
  const home=await mkdtemp(join(tmpdir(),'nano-dreaming-work-'));
  const store=new NodeStore(join(home,'node.db'),'owner'), inbox=new InboxStore(join(home,'inbox.db'));
  store.bind({sessionId:'main',agentId:'a',conversationId:'global:a',ownerId:'owner',cwd:home,revision:'1'});
  const agent:AgentConfiguration={agentId:'a',workspace:home,revision:'1',mode:'global',provider:'test',model:'test'};
  const review={id:'dream',kind:'dreaming',status:'partial',agentId:'a',rootSessionId:'main',childSessionId:'child',at:1000,endedAt:2000,summary:'保存 1/2 页；入口待同步；未推进处理游标'};
  let title: string | undefined;
  let stage: 'consolidate' | undefined;
  let workMetrics: {tool_count: number; model_request_state: 'none'} | undefined;
  const updates=new KnowledgeUpdates({nodeId:'n',agents:[agent],store,inbox,onError:error=>{throw error;},im:async()=>({}),
    runtime:{onNotification:()=>()=>{},request:async()=>({facts:[],reviews:[{...review,title,stage,workMetrics}]})},relay:{request:async()=>{throw new Error('Dreaming must remain quiet');}}});
  try {
    await updates.recover();
    title = 'Dreaming · 整合长期记忆';
    await updates.recover();
    stage = 'consolidate';
    workMetrics = {tool_count: 0, model_request_state: 'none'};
    await updates.recover();
    await updates.recover();
    const events=inbox.journal(0);
    expect(events.filter(event=>event.type==='session_linked').map(event=>event.payload)).toEqual([
      { parent_session_id: 'main', child_session_id: 'child', title: 'Dreaming · 自动整理记忆' },
      { parent_session_id: 'main', child_session_id: 'child', title: 'Dreaming · 整合长期记忆' },
      { parent_session_id: 'main', child_session_id: 'child', title: 'Dreaming · 整合长期记忆',
        maintenance_kind: 'dreaming', maintenance_stage: 'consolidate' },
    ]);
    const receipts=events.filter(event=>event.type==='message');
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({session_id:'child',payload:{text:review.summary,source_kind:'host_receipt'}});
    expect(events.filter(event=>event.type==='turn_end')).toMatchObject([
      {session_id:'child',turn_id:'dream',payload:{status:'partial',completed:false}},
      {session_id:'child',turn_id:'dream',event_id:'dreaming:dream:2000:end:metrics-v1',
        payload:{status:'partial',completed:false,tool_count:0,model_request_state:'none'}},
    ]);
    expect(events).toHaveLength(7);
  } finally {await updates.stop();inbox.close();store.close();await rm(home,{recursive:true,force:true});}
});

it('projects external CLI Dreaming child tool/message/error events into the Dreaming turn idempotently on knowledge.changed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-cli-dreaming-work-'));
  const store = new NodeStore(join(home, 'node.db'), 'owner');
  const inbox = new InboxStore(join(home, 'inbox.db'));
  store.bind({ sessionId: 'main-cli', agentId: 'pa-cli', conversationId: 'global:pa-cli', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = {
    agentId: 'pa-cli',
    workspace: home,
    revision: '1',
    mode: 'global',
    mainRuntime: 'codex',
    provider: 'codex',
    model: 'gpt-5',
  };
  let listener: ((method: string, params: Record<string, unknown>) => void) | undefined;
  let signals = 0;
  const childCalls: unknown[] = [];
  const review = {
    id: 'dream-fail-1',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'failed',
    agentId: 'pa-cli',
    rootSessionId: 'main-cli',
    childSessionId: 'dreaming-dream-fail-1',
    at: 1000,
    endedAt: 2500,
    summary: 'Dreaming failed: extract_failed: upstream error',
    workMetrics: { tool_count: 1, model_request_state: 'requested' as const, model: 'gpt-5-codex', usage: { total_tokens: 150 } },
  };
  const childEvents = [
    { seq: 0, time: 1000, type: 'request/context', data: { turn: 1, model: 'gpt-5-codex' } },
    { seq: 1, time: 1000, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, time: 1100, type: 'tool/call', data: { turn: 1, callId: 'c1', name: 'commandExecution', arguments: JSON.stringify({ command: 'ls memory' }) } },
    { seq: 3, time: 1200, type: 'tool/result', data: { turn: 1, message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'MEMORY.md' }] } } },
    { seq: 4, time: 1300, type: 'system/notice', data: { turn: 1, kind: 'dreaming_notice', message: 'Codex declined escalated command.' } },
    { seq: 5, time: 1400, type: 'assistant/message', data: { turn: 1, message: { id: 'm-1', content: [{ type: 'text', text: 'Partial analysis before error' }] } } },
    { seq: 6, time: 2000, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', message: 'upstream error' } } },
  ];
  const modelRuns = [{
    id: 'dream-fail-1:turn:1',
    sessionId: 'dreaming-dream-fail-1',
    turn: 1,
    state: 'completed' as const,
    terminal: { kind: 'error' },
    attempts: [{ turn: 1, route: { provider: 'codex', model: 'gpt-5-codex' }, error: { message: 'upstream error', code: 'failed' } }],
  }];
  const runtime: RuntimePort = {
    onNotification: (cb => {
      listener = cb as typeof listener;
      return () => { listener = undefined; };
    }) as RuntimePort['onNotification'],
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'knowledge.facts') return { facts: [], reviews: [review] };
      if (method === 'session.work.child') {
        childCalls.push(params);
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        const slice = childEvents.filter(e => e.seq > afterSeq);
        return {
          durable: true,
          events: slice,
          modelRuns,
          modelVersion: '1:2000',
          throughSeq: slice.length ? slice.at(-1)!.seq : afterSeq,
          more: false,
        };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }) as RuntimePort['request'],
  };
  const updates = new KnowledgeUpdates({
    nodeId: 'node-cli',
    agents: [agent],
    store,
    inbox,
    runtime,
    onError: error => { throw error; },
    onWork: () => { signals++; },
    relay: { request: async () => { throw new Error('Failed dreaming must remain quiet'); } },
    im: async () => ({}),
  });
  try {
    listener?.('knowledge.changed', {});
    await expect.poll(() => signals).toBe(1);
    await expect.poll(() => updates.busy).toBe(false);
    const journal = inbox.journal(0);
    const dreamTurnEvents = journal.filter(e => e.session_id === 'dreaming-dream-fail-1' && e.turn_id === 'dream-fail-1');
    expect(dreamTurnEvents.map(e => e.type)).toEqual([
      'turn_started',
      'tool_start',
      'tool_end',
      'message', // dreaming_notice
      'message', // assistant/message
      'message', // model-failure
      'message', // host_receipt
      'turn_end',
    ]);
    expect(dreamTurnEvents[1]!.payload).toMatchObject({ call_id: 'c1', tool_name: 'commandExecution' });
    expect(dreamTurnEvents[2]!.payload).toMatchObject({ call_id: 'c1', tool_name: 'commandExecution', is_error: false });
    expect(dreamTurnEvents[3]!.payload).toMatchObject({ role: 'system', text: 'Codex declined escalated command.' });
    expect(dreamTurnEvents[4]!.payload).toMatchObject({ role: 'assistant', text: 'Partial analysis before error' });
    expect(dreamTurnEvents[5]!.payload).toMatchObject({ role: 'system', text: expect.stringContaining('upstream error') });
    expect(dreamTurnEvents[6]!.payload).toMatchObject({ role: 'assistant', source_kind: 'host_receipt', text: review.summary });
    expect(dreamTurnEvents[7]!.payload).toMatchObject({ status: 'failed', completed: false, tool_count: 1, model_request_state: 'requested', model: 'gpt-5-codex' });
    expect(signals).toBe(1);

    // Second recover must be idempotent: no duplicate events, no spurious onWork signal!
    await updates.recover();
    expect(inbox.journal(0)).toHaveLength(journal.length);
    expect(signals).toBe(1);
    expect(childCalls).toHaveLength(2);
    expect(childCalls[1]).toMatchObject({ afterSeq: 6 });
  } finally {
    await updates.stop();
    inbox.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('defers Dreaming host_receipt and turn_end when session.work.child fails transiently and appends them after recovery', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-cli-dreaming-transient-'));
  const store = new NodeStore(join(home, 'node.db'), 'owner');
  const inbox = new InboxStore(join(home, 'inbox.db'));
  store.bind({ sessionId: 'main-cli', agentId: 'pa-cli', conversationId: 'global:pa-cli', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = {
    agentId: 'pa-cli',
    workspace: home,
    revision: '1',
    mode: 'global',
    mainRuntime: 'codex',
    provider: 'codex',
    model: 'gpt-5',
  };
  let failChild = true;
  const errors: unknown[] = [];
  const review = {
    id: 'dream-transient-1',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'completed',
    agentId: 'pa-cli',
    rootSessionId: 'main-cli',
    childSessionId: 'dreaming-dream-transient-1',
    at: 1000,
    endedAt: 2000,
    summary: 'Dreaming updated 1 memory page(s): MEMORY.md',
    workMetrics: { tool_count: 1, model_request_state: 'requested' as const, model: 'gpt-5-codex' },
  };
  const childEvents = [
    { seq: 0, time: 1100, type: 'tool/call', data: { turn: 1, callId: 't1:c1', name: 'fileChange', arguments: JSON.stringify({ changes: [{ path: 'MEMORY.md' }] }) } },
    { seq: 1, time: 1200, type: 'tool/result', data: { turn: 1, message: { toolCallId: 't1:c1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
  ];
  const runtime: RuntimePort = {
    onNotification: (() => () => {}) as RuntimePort['onNotification'],
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'knowledge.facts') return { facts: [], reviews: [review] };
      if (method === 'session.work.child') {
        if (failChild) throw new Error('transient ledger busy');
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        const slice = childEvents.filter(e => e.seq > afterSeq);
        return {
          durable: true,
          events: slice,
          modelRuns: [],
          modelVersion: '0:0',
          throughSeq: slice.length ? slice.at(-1)!.seq : afterSeq,
          more: false,
        };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }) as RuntimePort['request'],
  };
  const updates = new KnowledgeUpdates({
    nodeId: 'node-cli',
    agents: [agent],
    store,
    inbox,
    runtime,
    onError: error => { errors.push(error); },
    relay: { request: async () => ({ type: 'ack', payload: { message_id: 'm' } }) },
    im: async () => ({}),
  });
  try {
    await updates.recover();
    expect(errors).toHaveLength(1);
    const afterFailure = inbox.journal(0).filter(e => e.session_id === review.childSessionId && e.turn_id === review.id);
    expect(afterFailure.map(e => e.type)).toEqual(['turn_started']);

    failChild = false;
    await updates.recover();
    const afterRecovery = inbox.journal(0).filter(e => e.session_id === review.childSessionId && e.turn_id === review.id);
    expect(afterRecovery.map(e => e.type)).toEqual([
      'turn_started',
      'tool_start',
      'tool_end',
      'message',
      'turn_end',
    ]);
    expect(afterRecovery[3]!.payload).toMatchObject({ source_kind: 'host_receipt', text: review.summary });
    expect(afterRecovery[4]!.payload).toMatchObject({ status: 'completed', completed: true, tool_count: 1 });
  } finally {
    await updates.stop();
    inbox.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('defers modelRuns failure notices until the final page during multi-page CLI Dreaming pagination', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-cli-dreaming-multipage-'));
  const store = new NodeStore(join(home, 'node.db'), 'owner');
  const inbox = new InboxStore(join(home, 'inbox.db'));
  store.bind({ sessionId: 'main-cli', agentId: 'pa-cli', conversationId: 'global:pa-cli', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = {
    agentId: 'pa-cli',
    workspace: home,
    revision: '1',
    mode: 'global',
    mainRuntime: 'codex',
    provider: 'codex',
    model: 'gpt-5',
  };
  const review = {
    id: 'dream-page-1',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'failed',
    agentId: 'pa-cli',
    rootSessionId: 'main-cli',
    childSessionId: 'dreaming-dream-page-1',
    at: 1000,
    endedAt: 3000,
    summary: 'Dreaming failed after 2 pages',
    workMetrics: { tool_count: 1, model_request_state: 'requested' as const, model: 'gpt-5-codex' },
  };
  const page1Events = [
    { seq: 0, time: 1000, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, time: 1100, type: 'tool/call', data: { turn: 1, callId: 't1:c1', name: 'commandExecution', arguments: JSON.stringify({ command: 'ls' }) } },
  ];
  const page2Events = [
    { seq: 2, time: 1200, type: 'tool/result', data: { turn: 1, message: { toolCallId: 't1:c1', isError: false, content: [{ type: 'text', text: 'MEMORY.md' }] } } },
    { seq: 3, time: 1300, type: 'assistant/message', data: { turn: 1, message: { id: 't1:m1', content: [{ type: 'text', text: 'page 2 assistant output' }] } } },
    { seq: 4, time: 2000, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', message: 'late page failure' } } },
  ];
  const modelRuns = [{
    id: 'dream-page-1:turn:1',
    sessionId: 'dreaming-dream-page-1',
    turn: 1,
    state: 'completed' as const,
    terminal: { kind: 'error' },
    attempts: [{ turn: 1, route: { provider: 'codex', model: 'gpt-5-codex' }, error: { message: 'late page failure', code: 'failed' } }],
  }];
  const requestedAfterSeqs: number[] = [];
  const runtime: RuntimePort = {
    onNotification: (() => () => {}) as RuntimePort['onNotification'],
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'knowledge.facts') return { facts: [], reviews: [review] };
      if (method === 'session.work.child') {
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        requestedAfterSeqs.push(afterSeq);
        if (afterSeq < 1) {
          return { durable: true, events: page1Events, modelRuns, modelVersion: '1:2000', throughSeq: 1, more: true };
        }
        if (afterSeq < 4) {
          return { durable: true, events: page2Events, modelRuns, modelVersion: '1:2000', throughSeq: 4, more: false };
        }
        return { durable: true, events: [], modelRuns, modelVersion: '1:2000', throughSeq: afterSeq, more: false };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }) as RuntimePort['request'],
  };
  const updates = new KnowledgeUpdates({
    nodeId: 'node-cli',
    agents: [agent],
    store,
    inbox,
    runtime,
    onError: error => { throw error; },
    relay: { request: async () => { throw new Error('Failed dreaming must remain quiet'); } },
    im: async () => ({}),
  });
  try {
    await updates.recover();
    expect(requestedAfterSeqs).toEqual([-1, 1]);
    const events = inbox.journal(0).filter(e => e.session_id === review.childSessionId && e.turn_id === review.id);
    expect(events.map(e => e.type)).toEqual([
      'turn_started',
      'tool_start',
      'tool_end',
      'message', // page 2 assistant output (MUST precede model-failure!)
      'message', // model-failure (MUST only appear after final page!)
      'message', // host_receipt
      'turn_end',
    ]);
    expect(events[3]!.payload).toMatchObject({ role: 'assistant', text: 'page 2 assistant output' });
    expect(events[4]!.payload).toMatchObject({ role: 'system', text: expect.stringContaining('late page failure') });
    expect(events[5]!.payload).toMatchObject({ source_kind: 'host_receipt', text: review.summary });
  } finally {
    await updates.stop();
    inbox.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});
