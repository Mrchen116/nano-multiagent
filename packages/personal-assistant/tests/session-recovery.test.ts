import { createSingleThread } from './agent-test-ports.js';
import {expect, it} from 'vitest';
import {RelayDeliveryError} from '@nano/channels';
import type {AgentConfiguration, RelayInput, SessionBinding} from '@nano/product-contracts';
import {NodeStore} from '../src/store.js';

const agent: AgentConfiguration = {agentId: 'a', mode: 'single_thread', provider: 'p', model: 'm', revision: '1', workspace: '/tmp'};
const binding = (sessionId: string, conversationId = sessionId): SessionBinding => ({
  sessionId, conversationId, agentId: 'a', ownerId: 'owner', revision: '1', cwd: '/tmp',
});
const input = (id: string): RelayInput => ({agent_id: 'a', conversation_id: 'delivery', relay_task_id: id, idempotency_key: id,
  metadata: {conversation_type: 'direct'}, message: {id, content: id, sender_type: 'user', sender_user_id: 'owner', attachments: []}});

it('selects a terminal delivery with an unconfirmed receipt while skipping verified cold history', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const calls: string[] = [], receipts: unknown[] = [];
  const product = createSingleThread({store, agents: [agent], recoveryGeneration: () => 'new-runtime', runtime: {async request(method) {
      calls.push(method);
      if (method === 'session.recovery.probe') return {live: false, unseen: true};
      return {durable: true, events: []};
    }},
    relay: {async request(type, payload) {
      expect(type).toBe('node.delivery_receipt');
      receipts.push(payload);
      return {type: 'ack', payload: {}};
    }},
  });
  try {
    for (const id of ['verified', 'delivery']) {
      store.bind(binding(id));
      store.confirmColdSession(id, undefined);
      const eventId = store.receive(id, input(id));
      store.inputEvidence(eventId, {accepted: true, turn: 1, terminal: {kind: 'completed'}}, true);
      store.updateDelivery(store.prepareDelivery(id, 1).operationId, 'confirmed', 'existing-bubble', 'saved');
      if (id === 'verified') store.confirmReceipt(eventId, 'completed');
    }
    expect(store.recoveryCandidates(['a']).map(candidate => candidate.binding.sessionId)).toEqual(['delivery']);
    await product.recover();
    expect(calls).toEqual(['session.recovery.probe', 'session.ensure', 'session.observe']);
    expect(receipts).toEqual([{node_id: 'node', relay_task_id: 'delivery', delivery_status: 'completed'}]);
    expect(store.delivery('delivery', 1)).toMatchObject({state: 'confirmed', messageId: 'existing-bubble'});
    expect(store.recoveryCandidates(['a'])).toEqual([]);
  } finally { await product.stop(); store.close(); }
});

it.each([
  new RelayDeliveryError('offline', 'not-sent'),
  new RelayDeliveryError('timeout', 'unknown'),
  new RelayDeliveryError('different rejection', 'rejected', 'conversation_id not found'),
])('keeps $delivery receipts retryable and settles only missing terminal targets', async retryable => {
  const store = new NodeStore(':memory:', 'owner');
  const attempts: unknown[] = [];
  let retry = false;
  const product = createSingleThread({store, agents: [agent], recoveryGeneration: () => 'boot', runtime: {async request(method) {
      if (method === 'session.recovery.probe') return {live: true, unseen: false};
      expect(method).toBe('session.observe');
      return {durable: true, events: []};
    }},
    relay: {async request(type, {relay_task_id, delivery_status}) {
      expect(type).toBe('node.delivery_receipt');
      attempts.push([relay_task_id, delivery_status]);
      if (relay_task_id === 'retry' && !retry) throw retryable;
      if (relay_task_id === 'orphan' || relay_task_id === 'failed') throw new RelayDeliveryError('missing', 'rejected', 'relay task not found');
      return {type: 'ack', payload: {}};
    }},
  });
  try {
    for (const id of ['orphan', 'failed', 'healthy1', 'healthy2', 'retry']) {
      store.bind(binding(id));
      store.confirmColdSession(id, undefined);
      const inputId = store.receive(id, {...input(id), conversation_id: id});
      store.inputEvidence(inputId, {accepted: true, turn: 1, terminal: {kind: 'completed'}}, true);
      store.updateDelivery(store.prepareDelivery(id, 1).operationId, id === 'failed' ? 'failed' : 'confirmed', null, '');
    }
    await expect(product.recover()).rejects.toBe(retryable);
    expect(store.recoveryCandidates(['a']).map(row => row.binding.sessionId)).toEqual(['retry']);
    expect(store.receipt('a:retry')).toBeUndefined();

    retry = true;
    await product.recover();
    await product.recover();
    expect(attempts.sort()).toEqual([
      ['failed', 'failed'], ['healthy1', 'completed'], ['healthy2', 'completed'],
      ['orphan', 'completed'], ['retry', 'completed'], ['retry', 'completed'],
    ]);
    expect(store.recoveryCandidates(['a'])).toEqual([]);
  } finally { await product.stop(); store.close(); }
});

it('propagates a missing relay task while acknowledging admission', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const missing = new RelayDeliveryError('missing', 'rejected', 'relay task not found');
  const product = createSingleThread({store, agents: [agent], runtime: {async request() { return {accepted: true}; }},
    relay: {async request(type, payload) {
      expect(type).toBe('node.delivery_receipt');
      expect(payload.delivery_status).toBe('sent');
      throw missing;
    }},
  });
  try {
    await expect(product.receive(input('admission'))).rejects.toBe(missing);
    expect(store.receipt('a:admission')).toBeUndefined();
  } finally { await product.stop(); store.close(); }
});

it('retains failed probes and cannot clear a new writable generation from an older cut', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const calls: string[] = [];
  let fails = true;
  const product = createSingleThread({store, agents: [agent], recoveryGeneration: () => 'new-runtime', runtime: {async request(method) {
      calls.push(method);
      if (fails) throw new Error('Native history unreadable');
      store.markSessionWritable('web', 'new-runtime');
      return {live: false, unseen: false};
    }},
    relay: {async request() { throw new Error('unexpected relay'); }},
  });
  try {
    store.bind(binding('web'));
    store.bind(binding('stopped', 'external:chat'));
    store.markSessionWritable('web', 'old-runtime');
    store.saveControl({id: 'stop', binding: binding('stopped', 'external:chat'), input: input('stop'), action: 'task-stop', argument: ''});
    await expect(product.recover(true)).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    await expect(product.recover()).rejects.toThrow('Native history unreadable');
    expect(store.recoveryCandidates(['a']).find(item => item.binding.sessionId === 'web')?.generation).toBe('old-runtime');
    fails = false;
    await product.recover();
    expect(calls).toEqual(['session.recovery.probe', 'session.recovery.probe']);
    expect(store.recoveryCandidates(['a']).find(item => item.binding.sessionId === 'web')?.generation).toBe('new-runtime');
  } finally { await product.stop(); store.close(); }
});


it.each([
  {waitAt: 'session.ensure', changed: 'channel'},
  {waitAt: 'session.lookup', changed: 'stop'},
])('rechecks $changed after $waitAt before restoring pending input', async ({waitAt,changed}) => {
  const store = new NodeStore(':memory:', 'owner');
  const session = store.bind(binding('delivery','external:delivery'));
  store.receive(session.sessionId,input('unsubmitted'));
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let connected = true;
  const calls: string[] = [];
  const product = createSingleThread({store, agents: [agent], recoveryGeneration: () => connected ? 'runtime' : undefined, runtime: {async request(method) {
      calls.push(method);
      if (method === waitAt) await waiting;
      return method === 'session.recovery.probe' ? {live:false,unseen:false} : {accepted:false};
    }},
    relay: {async request() { throw new Error('unexpected relay'); }},
  });
  try {
    const recovering = product.recover();
    await expect.poll(() => calls.includes(waitAt)).toBe(true);
    if (changed === 'channel') connected = false;
    else store.saveControl({id:'stop',binding:session,input:input('stop'),action:'task-stop',argument:''});
    release();
    await recovering;
    expect(calls).not.toContain('session.submit');
    expect(calls).not.toContain('session.observe');
    expect(store.pendingInputs(session.sessionId)).toHaveLength(1);
  } finally { release(); await product.stop(); store.close(); }
});

it('recovers only current roots after switching back and settles old receipts without reopening the old engine', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const calls: string[] = [], receipts: string[] = [];
  const product = createSingleThread({store, agents:[agent], recoveryGeneration:()=> 'new-boot',
    runtime:{async request(method, params) {
      expect(method).toBe('session.recovery.probe');
      const id = String(params.sessionId);
      calls.push(id);
      if (store.bindingForSession(id)?.conversationId.startsWith('history:')) throw Error('Session has no trusted product binding');
      return {live:false, unseen:false};
    }},
    relay:{async request(type,payload) {
      expect(type).toBe('node.delivery_receipt');
      receipts.push(String(payload.relay_task_id)+':'+payload.delivery_status);
      return {type:'ack',payload:{}};
    }},
  });
  try {
    for (const id of ['delivery','group']) {
      store.bind(binding(id));
      store.markSessionWritable(id,'first-boot');
    }
    const event = store.receive('delivery',input('pending-ack'));
    store.inputEvidence(event,{accepted:true,turn:1,terminal:{kind:'completed'}},true);
    store.updateDelivery(store.prepareDelivery('delivery',1).operationId,'confirmed','already-sent','text');
    store.rotateAgentSessions('a','2');
    const latest = store.rotateAgentSessions('a','3').map(r=>r.newBinding.sessionId);
    await product.recover();
    // A hot switch reserves new IDs before DSH sees session.ensure.
    expect(calls).toEqual([]);
    expect(receipts).toEqual(['pending-ack:completed']);
    await product.recover();
    expect(receipts).toHaveLength(1);
    expect(store.recoveryCandidates(['a'])).toEqual([]);
    // The first real writable registration must re-enable normal recovery.
    store.markSessionWritable(latest[0]!, 'active-boot');
    await product.recover();
    expect(calls).toEqual([latest[0]]);
  } finally { await product.stop();store.close(); }
});
