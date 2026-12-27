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
    runtime:{onNotification:()=>()=>{},request:async(method:string)=>method==='session.work.child'
      ? {durable:true,events:[],modelRuns:[],modelVersion:'0:0',throughSeq:-1,more:false}
      : {facts:[],reviews:[{...review,title,stage,workMetrics}]}},relay:{request:async()=>{throw new Error('Dreaming must remain quiet');}}});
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

it('projects DSH Dreaming tool calls, reasoning, and 3-attempt dreaming-git-status feedback idempotently while filtering raw prompts and receipts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-dreaming-work-'));
  const store = new NodeStore(join(home, 'node.db'), 'owner');
  const inbox = new InboxStore(join(home, 'inbox.db'));
  store.bind({ sessionId: 'main-dsh', agentId: 'pa-dsh', conversationId: 'global:pa-dsh', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = {
    agentId: 'pa-dsh',
    workspace: home,
    revision: '1',
    mode: 'global',
    provider: 'openai',
    model: 'gpt-5',
  };
  let signals = 0;
  const childCalls: unknown[] = [];
  const review = {
    id: 'dream-dsh-1',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'failed',
    agentId: 'pa-dsh',
    rootSessionId: 'main-dsh',
    childSessionId: 'dreaming-dream-dsh-1',
    at: 1000,
    endedAt: 5000,
    summary: 'Dreaming failed: Dreaming 在 3 次修复反馈后仍有仓库问题',
    workMetrics: { tool_count: 1, model_request_state: 'requested' as const, model: 'gpt-5', usage: { total_tokens: 320 } },
  };
  const childEvents = [
    { seq: 0, time: 1000, type: 'subagent/descriptor', data: { version: 1, mode: 'one-shot', provider: 'native', label: 'Dreaming · 整合长期记忆' } },
    { seq: 1, time: 1010, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, time: 1020, type: 'user/message', data: { id: 'raw-prompt', source: { kind: 'nano-system', actorId: 'pa-dsh', channel: 'dreaming', messageId: 'dream-dsh-1' }, content: [{ type: 'text', text: 'LARGE_RAW_BATCH_INPUT' }] } },
    { seq: 3, time: 1100, type: 'assistant/message', data: { turn: 1, message: { id: 'm-1', content: [{ type: 'reasoning', text: 'Checking MEMORY.md size' }, { type: 'text', text: 'Reading memory entry.' }] } } },
    { seq: 4, time: 1150, type: 'tool/call', data: { turn: 1, callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'MEMORY.md' }) } },
    { seq: 5, time: 1200, type: 'tool/result', data: { turn: 1, message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '# Memory' }] } } },
    { seq: 6, time: 1300, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 7, time: 1400, type: 'turn/start', data: { turn: 2 } },
    { seq: 8, time: 1410, type: 'user/message', data: { id: 'raw-git-1', source: { kind: 'nano-system', actorId: 'pa-dsh', channel: 'dreaming-git-status', messageId: 'dream-dsh-1:git:1' }, content: [{ type: 'text', text: 'Repair attempt 1 of 3: uncommitted MEMORY.md' }] } },
    { seq: 9, time: 1500, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    { seq: 10, time: 1600, type: 'turn/start', data: { turn: 3 } },
    { seq: 11, time: 1610, type: 'user/message', data: { id: 'raw-git-2', source: { kind: 'nano-system', actorId: 'pa-dsh', channel: 'dreaming-git-status', messageId: 'dream-dsh-1:git:2' }, content: [{ type: 'text', text: 'Repair attempt 2 of 3: MEMORY.md exceeds limit' }] } },
    { seq: 12, time: 1700, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
    { seq: 13, time: 1800, type: 'turn/start', data: { turn: 4 } },
    { seq: 14, time: 1810, type: 'user/message', data: { id: 'raw-git-3', source: { kind: 'nano-system', actorId: 'pa-dsh', channel: 'dreaming-git-status', messageId: 'dream-dsh-1:git:3' }, content: [{ type: 'text', text: 'Repair attempt 3 of 3: scratch/new.txt untracked' }] } },
    { seq: 15, time: 1900, type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } },
    { seq: 16, time: 4990, type: 'user/message', data: { id: 'dup-receipt', source: { kind: 'nano-system', actorId: 'pa-dsh', channel: 'dreaming-receipt', messageId: 'dream-dsh-1:receipt' }, content: [{ type: 'text', text: 'Host memory/Git receipt (authoritative outcome): duplicate' }] } },
  ];
  const runtime: RuntimePort = {
    onNotification: (() => () => {}) as RuntimePort['onNotification'],
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'knowledge.facts') return { facts: [], reviews: [review] };
      if (method === 'session.work.child') {
        childCalls.push(params);
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        const slice = childEvents.filter(e => e.seq > afterSeq);
        return { durable: true, events: slice, modelRuns: [], modelVersion: '1:5000', throughSeq: slice.length ? slice.at(-1)!.seq : afterSeq, more: false };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }) as RuntimePort['request'],
  };
  const updates = new KnowledgeUpdates({
    nodeId: 'node-dsh',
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
    await updates.recover();
    const journal = inbox.journal(0);
    const turnEvents = journal.filter(e => e.session_id === review.childSessionId && e.turn_id === review.id);
    expect(turnEvents.map(e => e.type)).toEqual([
      'turn_started',
      'message', // assistant/message with reasoning + text
      'tool_start',
      'tool_end',
      'message', // dreaming-git-status #1
      'message', // dreaming-git-status #2
      'message', // dreaming-git-status #3
      'message', // host_receipt
      'turn_end',
    ]);
    expect(turnEvents[1]!.payload).toMatchObject({ role: 'assistant', reasoning_content: 'Checking MEMORY.md size', text: 'Reading memory entry.' });
    expect(turnEvents[4]!.payload).toMatchObject({ role: 'system', source_kind: 'dreaming-git-status', message_id: 'dream-dsh-1:git:1', text: 'Repair attempt 1 of 3: uncommitted MEMORY.md' });
    expect(turnEvents[5]!.payload).toMatchObject({ role: 'system', source_kind: 'dreaming-git-status', message_id: 'dream-dsh-1:git:2', text: 'Repair attempt 2 of 3: MEMORY.md exceeds limit' });
    expect(turnEvents[6]!.payload).toMatchObject({ role: 'system', source_kind: 'dreaming-git-status', message_id: 'dream-dsh-1:git:3', text: 'Repair attempt 3 of 3: scratch/new.txt untracked' });
    expect(turnEvents[7]!.payload).toMatchObject({ role: 'assistant', source_kind: 'host_receipt', text: review.summary });
    expect(turnEvents[8]!.payload).toMatchObject({ status: 'failed', completed: false, tool_count: 1, model_request_state: 'requested', model: 'gpt-5' });
    expect(JSON.stringify(turnEvents)).not.toContain('LARGE_RAW_BATCH_INPUT');
    expect(signals).toBe(1);

    await updates.recover();
    expect(inbox.journal(0)).toHaveLength(journal.length);
    expect(signals).toBe(1);
    expect(childCalls).toHaveLength(2);
    expect(childCalls[1]).toMatchObject({ afterSeq: 16 });
  } finally {
    await updates.stop();
    inbox.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('defers DSH Dreaming host_receipt and turn_end when page 2 fails transiently and resumes idempotently', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-dreaming-multipage-'));
  const store = new NodeStore(join(home, 'node.db'), 'owner');
  const inbox = new InboxStore(join(home, 'inbox.db'));
  store.bind({ sessionId: 'main-dsh', agentId: 'pa-dsh', conversationId: 'global:pa-dsh', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = {
    agentId: 'pa-dsh',
    workspace: home,
    revision: '1',
    mode: 'global',
    provider: 'openai',
    model: 'gpt-5',
  };
  let failPage2 = true;
  const errors: unknown[] = [];
  const review = {
    id: 'dream-dsh-page-1',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'failed',
    agentId: 'pa-dsh',
    rootSessionId: 'main-dsh',
    childSessionId: 'dreaming-dream-dsh-page-1',
    at: 1000,
    endedAt: 3000,
    summary: 'Dreaming failed after page 2',
    workMetrics: { tool_count: 1, model_request_state: 'requested' as const, model: 'gpt-5' },
  };
  const page1Events = [
    { seq: 0, time: 1000, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, time: 1100, type: 'tool/call', data: { turn: 1, callId: 'c1', name: 'write', arguments: JSON.stringify({ file_path: 'MEMORY.md' }) } },
  ];
  const page2Events = [
    { seq: 2, time: 1200, type: 'tool/result', data: { turn: 1, message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
    { seq: 3, time: 1300, type: 'user/message', data: { id: 'git-1', source: { kind: 'nano-system', actorId: 'pa-dsh', channel: 'dreaming-git-status', messageId: 'dream-dsh-page-1:git:1' }, content: [{ type: 'text', text: 'Repair attempt 1 of 3' }] } },
    { seq: 4, time: 2000, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', message: 'page 2 error' } } },
  ];
  const afterSeqs: number[] = [];
  const runtime: RuntimePort = {
    onNotification: (() => () => {}) as RuntimePort['onNotification'],
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'knowledge.facts') return { facts: [], reviews: [review] };
      if (method === 'session.work.child') {
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        afterSeqs.push(afterSeq);
        if (afterSeq < 1) return { durable: true, events: page1Events, modelRuns: [], modelVersion: '1:3000', throughSeq: 1, more: true };
        if (failPage2) throw new Error('page 2 transient failure');
        const slice = page2Events.filter(e => e.seq > afterSeq);
        return { durable: true, events: slice, modelRuns: [], modelVersion: '1:3000', throughSeq: slice.length ? slice.at(-1)!.seq : afterSeq, more: false };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }) as RuntimePort['request'],
  };
  const updates = new KnowledgeUpdates({
    nodeId: 'node-dsh',
    agents: [agent],
    store,
    inbox,
    runtime,
    onError: error => { errors.push(error); },
    relay: { request: async () => { throw new Error('Failed dreaming must remain quiet'); } },
    im: async () => ({}),
  });
  try {
    await updates.recover();
    expect(errors).toHaveLength(1);
    const partial = inbox.journal(0).filter(e => e.session_id === review.childSessionId && e.turn_id === review.id);
    expect(partial.map(e => e.type)).toEqual(['turn_started', 'tool_start']);

    failPage2 = false;
    await updates.recover();
    expect(afterSeqs).toEqual([-1, 1, 1]);
    const complete = inbox.journal(0).filter(e => e.session_id === review.childSessionId && e.turn_id === review.id);
    expect(complete.map(e => e.type)).toEqual(['turn_started', 'tool_start', 'tool_end', 'message', 'message', 'turn_end']);
    expect(complete[3]!.payload).toMatchObject({ role: 'system', source_kind: 'dreaming-git-status', text: 'Repair attempt 1 of 3' });
    expect(complete[4]!.payload).toMatchObject({ role: 'assistant', source_kind: 'host_receipt', text: review.summary });
  } finally {
    await updates.stop();
    inbox.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('retains earlier completed turns modelRuns failures when omitted from later pages and defers receipt on non-durable or stalled pages', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-dreaming-modelruns-'));
  const store = new NodeStore(join(home, 'node.db'), 'owner');
  const inbox = new InboxStore(join(home, 'inbox.db'));
  store.bind({ sessionId: 'main-dsh', agentId: 'pa-dsh', conversationId: 'global:pa-dsh', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = { agentId: 'pa-dsh', workspace: home, revision: '1', mode: 'global', provider: 'openai', model: 'gpt-5' };
  const review = {
    id: 'dream-dsh-turns',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'failed',
    agentId: 'pa-dsh',
    rootSessionId: 'main-dsh',
    childSessionId: 'dreaming-dream-dsh-turns',
    at: 1000,
    endedAt: 4000,
    summary: 'Dreaming failed across 2 turns',
    workMetrics: { tool_count: 0, model_request_state: 'requested' as const, model: 'gpt-5' },
  };
  let mode: 'non-durable' | 'stalled' | 'ok' = 'non-durable';
  const page1Events = [
    { seq: 0, time: 1000, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, time: 1100, type: 'assistant/message', data: { turn: 1, message: { id: 'm1', content: [{ type: 'text', text: 'turn 1 output' }] } } },
    { seq: 2, time: 1200, type: 'turn/end', data: { turn: 1, reason: { kind: 'error', message: 'turn 1 boom' } } },
  ];
  const page2Events = [
    { seq: 3, time: 2000, type: 'turn/start', data: { turn: 2 } },
    { seq: 4, time: 2100, type: 'assistant/message', data: { turn: 2, message: { id: 'm2', content: [{ type: 'text', text: 'turn 2 output' }] } } },
    { seq: 5, time: 2200, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
  ];
  const turn1ModelRuns = [{
    id: 'run-t1', sessionId: review.childSessionId, turn: 1, state: 'completed' as const, terminal: { kind: 'error' },
    attempts: [{ turn: 1, route: { provider: 'openai', model: 'gpt-5' }, error: { message: 'turn 1 boom', code: 'failed' } }],
  }];
  const runtime: RuntimePort = {
    onNotification: (() => () => {}) as RuntimePort['onNotification'],
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'knowledge.facts') return { facts: [], reviews: [review] };
      if (method === 'session.work.child') {
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        if (mode === 'non-durable') return { durable: false, events: [], modelRuns: [], modelVersion: '0:0', throughSeq: afterSeq, more: false };
        if (mode === 'stalled') return { durable: true, events: [], modelRuns: [], modelVersion: '0:0', throughSeq: afterSeq, more: true };
        if (afterSeq < 2) return { durable: true, events: page1Events, modelRuns: turn1ModelRuns, modelVersion: '1:4000', throughSeq: 2, more: true };
        const slice = page2Events.filter(e => e.seq > afterSeq);
        // Mirror real workPage: page 2 omits turn 1's completed modelRuns.
        return { durable: true, events: slice, modelRuns: [], modelVersion: '1:4000', throughSeq: slice.length ? slice.at(-1)!.seq : afterSeq, more: false };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }) as RuntimePort['request'],
  };
  const updates = new KnowledgeUpdates({
    nodeId: 'node-dsh', agents: [agent], store, inbox, runtime,
    onError: error => { throw error; },
    relay: { request: async () => { throw new Error('Failed dreaming must remain quiet'); } },
    im: async () => ({}),
  });
  try {
    await updates.recover();
    expect(inbox.journal(0).filter(e => e.session_id === review.childSessionId).map(e => e.type)).toEqual(['turn_started']);
    mode = 'stalled';
    await updates.recover();
    expect(inbox.journal(0).filter(e => e.session_id === review.childSessionId).map(e => e.type)).toEqual(['turn_started']);
    mode = 'ok';
    await updates.recover();
    const events = inbox.journal(0).filter(e => e.session_id === review.childSessionId && e.turn_id === review.id);
    expect(events.map(e => e.type)).toEqual(['turn_started', 'message', 'message', 'message', 'message', 'turn_end']);
    expect(events[1]!.payload).toMatchObject({ text: 'turn 1 output' });
    expect(events[2]!.payload).toMatchObject({ role: 'system', text: expect.stringContaining('turn 1 boom'), native_turn: 1 });
    expect(events[3]!.payload).toMatchObject({ text: 'turn 2 output' });
    expect(events[4]!.payload).toMatchObject({ source_kind: 'host_receipt', text: review.summary });
  } finally {
    await updates.stop();
    inbox.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('does not backfill or revive already-ended Dreaming runs whose turns were previously recorded and pruned', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dreaming-pruned-backfill-'));
  let nowMs = Date.parse('2026-12-20T00:00:00Z');
  const store = new NodeStore(join(home, 'node.db'), 'owner');
  const inbox = new InboxStore(join(home, 'inbox.db'), () => nowMs);
  store.bind({ sessionId: 'main-dsh', agentId: 'pa-dsh', conversationId: 'global:pa-dsh', ownerId: 'owner', cwd: home, revision: '1' });
  const agent: AgentConfiguration = {
    agentId: 'pa-dsh',
    workspace: home,
    revision: '1',
    mode: 'global',
    provider: 'openai',
    model: 'gpt-5',
  };

  inbox.append({
    event_id: 'main-dsh:registered',
    root_agent_id: 'pa-dsh',
    session_id: 'main-dsh',
    type: 'session_registered',
    observed_at: new Date(nowMs).toISOString(),
    payload: { scope: 'global_main', runtime: 'dsh' },
  });
  const legacyReview = {
    id: 'dream-legacy-1',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'completed',
    agentId: 'pa-dsh',
    rootSessionId: 'main-dsh',
    childSessionId: 'dreaming-dream-legacy-1',
    at: nowMs + 1000,
    endedAt: nowMs + 5000,
    summary: 'Legacy dreaming summary',
  };
  inbox.append({
    event_id: `knowledge-run:${legacyReview.id}:maintenance-v1`,
    root_agent_id: 'pa-dsh',
    session_id: 'main-dsh',
    type: 'session_linked',
    observed_at: new Date(legacyReview.at).toISOString(),
    payload: {
      parent_session_id: 'main-dsh',
      child_session_id: legacyReview.childSessionId,
      maintenance_kind: 'dreaming',
      maintenance_stage: 'consolidate',
      title: legacyReview.title,
    },
  });
  inbox.append({
    event_id: `dreaming:${legacyReview.id}:start`,
    root_agent_id: 'pa-dsh',
    session_id: legacyReview.childSessionId,
    turn_id: legacyReview.id,
    type: 'turn_started',
    observed_at: new Date(legacyReview.at).toISOString(),
    payload: { origin: 'dreaming', started_at: new Date(legacyReview.at).toISOString() },
  });
  inbox.append({
    event_id: `dreaming:${legacyReview.id}:${legacyReview.endedAt}:end`,
    root_agent_id: 'pa-dsh',
    session_id: legacyReview.childSessionId,
    turn_id: legacyReview.id,
    type: 'turn_end',
    observed_at: new Date(legacyReview.endedAt).toISOString(),
    payload: { status: 'completed', completed: true, finished_at: new Date(legacyReview.endedAt).toISOString() },
  });

  for (let i = 1; i <= 5; i++) {
    inbox.append({
      event_id: `main-t${i}:s`,
      root_agent_id: 'pa-dsh',
      session_id: 'main-dsh',
      turn_id: `t${i}`,
      type: 'turn_started',
      observed_at: new Date(nowMs + 10_000 + i * 1000).toISOString(),
      payload: { origin: 'inbox', started_at: new Date(nowMs + 10_000 + i * 1000).toISOString() },
    });
    inbox.append({
      event_id: `main-t${i}:e`,
      root_agent_id: 'pa-dsh',
      session_id: 'main-dsh',
      turn_id: `t${i}`,
      type: 'turn_end',
      observed_at: new Date(nowMs + 10_000 + i * 1000 + 200).toISOString(),
      payload: { status: 'completed', finished_at: new Date(nowMs + 10_000 + i * 1000 + 200).toISOString() },
    });
  }
  inbox.acknowledge(inbox.journalSeq);
  nowMs += 4 * 86_400_000;
  inbox.pruneWorkStorage({ nowMs, maxTurnsPerAgent: 5 });
  expect(inbox.workStore.hasTurn(legacyReview.childSessionId, legacyReview.id)).toBe(false);
  expect(inbox.hasWorkEvent(`dreaming:${legacyReview.id}:start`)).toBe(true);

  // Also simulate a pre-upgrade revived Dreaming zombie (status='unknown', origin=NULL) under the linked dreaming session,
  // then reopen InboxStore to verify startup self-heal removes it so reconcile() skips backfill even with new workMetrics.
  inbox.append({
    event_id: `dreaming:${legacyReview.id}:runtime:99`,
    root_agent_id: 'pa-dsh',
    session_id: legacyReview.childSessionId,
    turn_id: legacyReview.id,
    type: 'tool_end',
    observed_at: new Date(legacyReview.at + 500).toISOString(),
    payload: { call_id: 'legacy-z', tool_name: 'read', presentation: { summary: 'revived zombie' } },
  });
  expect(inbox.workStore.hasTurn(legacyReview.childSessionId, legacyReview.id)).toBe(true);
  inbox.close();
  const reopenedInbox = new InboxStore(join(home, 'inbox.db'), () => nowMs);
  expect(reopenedInbox.workStore.hasTurn(legacyReview.childSessionId, legacyReview.id)).toBe(false);
  const legacyReviewWithMetrics = {
    ...legacyReview,
    workMetrics: { tool_count: 1, model_request_state: 'requested' as const, model: 'gpt-5' },
  };

  const freshReview = {
    id: 'dream-fresh-1',
    kind: 'dreaming' as const,
    stage: 'consolidate' as const,
    title: 'Dreaming · 整合长期记忆',
    status: 'completed',
    agentId: 'pa-dsh',
    rootSessionId: 'main-dsh',
    childSessionId: 'dreaming-dream-fresh-1',
    at: nowMs,
    endedAt: nowMs + 2000,
    summary: 'Fresh dreaming summary',
  };
  const requestedChildren: string[] = [];
  const runtime: RuntimePort = {
    onNotification: (() => () => {}) as RuntimePort['onNotification'],
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'knowledge.facts') return { facts: [], reviews: [legacyReviewWithMetrics, freshReview] };
      if (method === 'session.work.child') {
        const childId = String(params.childId);
        requestedChildren.push(childId);
        return {
          durable: true,
          events: [
            { seq: 0, time: nowMs + 500, type: 'tool/call', data: { turn: 1, callId: 'c1', name: 'read', arguments: JSON.stringify({ path: 'MEMORY.md' }) } },
            { seq: 1, time: nowMs + 900, type: 'tool/result', data: { turn: 1, message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
          ],
          modelRuns: [],
          modelVersion: '1:1',
          throughSeq: 1,
          more: false,
        };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }) as RuntimePort['request'],
  };
  const updates = new KnowledgeUpdates({
    nodeId: 'node-dsh',
    agents: [agent],
    store,
    inbox: reopenedInbox,
    runtime,
    onError: error => { throw error; },
    relay: { request: async () => { throw new Error('Dreaming must remain quiet'); } },
    im: async () => ({}),
  });
  try {
    await updates.recover();
    expect(requestedChildren).toEqual([freshReview.childSessionId]);
    expect(reopenedInbox.workStore.hasTurn(legacyReview.childSessionId, legacyReview.id)).toBe(false);
    expect(reopenedInbox.workStore.hasTurn(freshReview.childSessionId, freshReview.id)).toBe(true);
    const journal = reopenedInbox.journal(0);
    expect(journal.filter(e => e.session_id === legacyReview.childSessionId).map(e => e.event_id)).toEqual([
      `dreaming:${legacyReview.id}:runtime:99`,
    ]);
    expect(journal.filter(e => e.session_id === freshReview.childSessionId).map(e => e.type)).toEqual([
      'turn_started',
      'tool_start',
      'tool_end',
      'message',
      'turn_end',
    ]);
  } finally {
    await updates.stop();
    reopenedInbox.close();
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});
