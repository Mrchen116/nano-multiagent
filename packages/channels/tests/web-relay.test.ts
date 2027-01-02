import { createServer } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { WebRelayConnection, RelayDeliveryError, type ProtocolFrame, type RelayDiagnostic } from '../src/index.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function server(handle: (socket: WebSocket, frame: ProtocolFrame) => void) {
  const headers: string[] = [];
  const connections: WebSocket[] = [];
  const frames: ProtocolFrame[] = [];
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>(resolve => wss.once('listening', resolve));
  wss.on('connection', (socket, req) => {
    headers.push(req.headers.authorization ?? ''); connections.push(socket);
    socket.on('message', data => { const frame = JSON.parse(data.toString()); frames.push(frame); handle(socket, frame); });
  });
  cleanups.push(async () => { for (const socket of wss.clients) socket.terminate(); await new Promise<void>(resolve => wss.close(() => resolve())); });
  const address = wss.address();
  if (typeof address === 'string' || !address) throw new Error('No port');
  return { url: `http://127.0.0.1:${address.port}`, headers, connections, frames };
}
function ack(socket: WebSocket, frame: ProtocolFrame, extra = {}) {
  const receipt = frame.type==='agent.message' ? {message_id:'message',conversation_id:'room',target_id:'room',target_kind:'conversation_id',source_agent_id:'agent'}
    : frame.type==='node.heartbeat' ? {node_id:frame.payload.node_id} : frame.type==='node.delivery_receipt' ? {relay_task_id:frame.payload.relay_task_id} : {};
  socket.send(JSON.stringify({ type: 'ack', payload: { message_type: frame.type, ...receipt, ...extra } }));
}
function connection(url: string, extras: Partial<ConstructorParameters<typeof WebRelayConnection>[0]> = {}) {
  const relay = new WebRelayConnection({ url, credentials: async () => ({ accessToken: 'secret', registration: { node_id: 'node', agents: [] } }), heartbeatIntervalMs: 10000, ackTimeoutMs: 100, reconnectInitialMs: 10, reconnectMaxMs: 20, onFrame() {}, ...extras });
  cleanups.push(() => relay.stop());
  return relay;
}

test('registration gates business sends and blocked inbound handlers do not block ACKs or control input', async () => {
  let register!: ProtocolFrame;
  const received: string[] = [];
  const s = await server((socket, frame) => {
    if (frame.type === 'node.register') { register = frame; return; }
    socket.send(JSON.stringify({ type: 'relay.message', payload: {} }));
    socket.send(JSON.stringify({ type: 'agent.work.cancel', payload: {} }));
    socket.send(JSON.stringify({ type: 'agent.work.permission', payload: {} }));
    ack(socket, frame);
  });
  const relay = connection(s.url, { ackTimeoutMs: 2000, onFrame: async frame => { received.push(frame.type); await new Promise(() => {}); } });
  const started = relay.start();
  await expect(relay.request('node.delivery_receipt',{relay_task_id:'task',delivery_status:'completed'})).rejects.toMatchObject({ delivery: 'not-sent' });
  await expect.poll(() => s.frames.map(f => f.type), { timeout: 1000 }).toEqual(['node.register']);
  ack(s.connections[0]!, register, { gateway_access_token: 'gateway', node_epoch: 4 });
  expect(await started).toMatchObject({ gateway_access_token: 'gateway', node_epoch: 4 });
  expect(s.headers).toEqual(['Bearer secret']);
  await expect(relay.request('node.delivery_receipt',{node_id:'node',relay_task_id:'task',delivery_status:'completed'})).resolves.toMatchObject({ type: 'ack' });
  expect(received).toEqual(['relay.message', 'agent.work.cancel', 'agent.work.permission']);
});

test.each(['conversation.query','pa.runtime.status','pa.action.commit','task.context.sync','task.execution.snapshot','task.execution.pause'])('typed %s responses require matching correlation and generic rejection advances FIFO', async type => {
  const expected = type==='task.context.sync' ? {through:0,next:0,items:[],revoked_message_ids:[]}
    : type==='task.execution.snapshot' ? {items:[]}
    : type==='task.execution.pause' ? {paused:0} : type==='pa.action.commit' ? {state:'confirmed',conversation_id:'room',message_id:'m'}
    : type==='pa.runtime.status' ? {recorded:true} : {conversations:[]};
  const s = await server((socket, frame) => {
    if (frame.type === type) {
      socket.send(JSON.stringify({ type: `${type}.result`, payload: { request_id: 'wrong',ok:true,result:expected } }));
      setTimeout(() => socket.send(JSON.stringify({ type: `${type}.result`, payload: { request_id: frame.payload.request_id,ok:true,result:expected } })), 10);
    } else if (frame.type === 'node.delivery_receipt') socket.send(JSON.stringify({ type: 'error', payload: { code: 'rejected', message_type: frame.type } }));
    else ack(socket, frame);
  });
  const relay = connection(s.url); await relay.start();
  expect((await relay.request(type, { request_id: 'right',agent_id:'agent',...(type==='conversation.query'?{action:'describe'}:type==='pa.runtime.status'?{available:true}:type==='pa.action.commit'?{proposal_ref:'proposal',verdict_ref:'verdict'}:type==='task.execution.pause'?{request_key:'key',control_message_id:'stop'}:{}) })).payload.request_id).toBe('right');
  const rejected = relay.request('node.delivery_receipt',{relay_task_id:'task',delivery_status:'completed'});
  const next = relay.request('agent.message', {from_session_id:'agent',to:'conversation:room',text:'message'});
  await expect(rejected).rejects.toMatchObject({ delivery: 'rejected', code: 'rejected' });
  await expect(next).resolves.toMatchObject({ payload: { message_type: 'agent.message' } });
});

test('reconnect refreshes auth and registration without replaying uncertain or queued business frames', async () => {
  let tokens = 0;
  const diagnostics: RelayDiagnostic[] = [];
  const s = await server((socket, frame) => { if (frame.type === 'node.delivery_receipt') socket.close(1012); else ack(socket, frame); });
  const relay = connection(s.url, { credentials: async () => ({ accessToken: `token-${++tokens}`, registration: { node_id: 'node', agents: [] } }), onDiagnostic: event => diagnostics.push(event) });
  await relay.start();
  const sent = relay.request('node.delivery_receipt',{relay_task_id:'task',delivery_status:'completed'});
  const queued = relay.request('agent.message', {from_session_id:'agent',to:'conversation:room',text:'message'});
  await expect(sent).rejects.toMatchObject({ delivery: 'unknown' });
  await expect(queued).rejects.toMatchObject({ delivery: 'not-sent' });
  await expect.poll(() => relay.ready && s.headers.length === 2, { timeout: 1000 }).toBe(true);
  expect(s.headers).toEqual(['Bearer token-1', 'Bearer token-2']);
  expect(s.frames.map(f => f.type)).toEqual(['node.register', 'node.delivery_receipt', 'node.register']);
  expect(relay.ready).toBe(true);
  expect(diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ event: 'disconnected', close_code: 1012 }), expect.objectContaining({ event: 'retry_scheduled', attempt: 1, delay_ms: expect.any(Number) }), expect.objectContaining({ event: 'ready', outage_ms: expect.any(Number) })]));
  expect(JSON.stringify(diagnostics)).not.toContain('token-');
});

test('heartbeat timeout reconnects; revoked identity stops automatic reconnect', async () => {
  const s = await server((socket, frame) => { if (frame.type === 'node.register') { ack(socket, frame); if (s.connections.length === 2) socket.close(4003, 'revoked'); } });
  const diagnostics: RelayDiagnostic[] = [];
  const relay = connection(s.url, { heartbeatIntervalMs: 15, ackTimeoutMs: 30, onDiagnostic: event => diagnostics.push(event) });
  await relay.start();
  await expect.poll(() => relay.state, { timeout: 1000 }).toBe('revoked');
  expect(s.connections.length).toBe(2);
  expect(diagnostics).toContainEqual(expect.objectContaining({ event: 'transport_error', phase: 'heartbeat', error_type: 'TimeoutError' }));
  const count = s.connections.length;
  await pause(60); expect(s.connections).toHaveLength(count);
  await expect(relay.request('node.delivery_receipt',{relay_task_id:'task',delivery_status:'completed'})).rejects.toBeInstanceOf(RelayDeliveryError);
});

test('preserves a definite IM validation failure for tool recovery', async () => {
  const detail={code:'invalid_interactive_source',message:'Correct the errors and retry.',errors:[{source:'parser',code:'type-mismatch',component:'Title',statementId:'heading',path:'/size',message:'Invalid size',hint:'Use sm or md'}]};
  const s = await server((socket, frame) => {
    if (frame.type === 'node.register') ack(socket, frame);
    else socket.send(JSON.stringify({type:'error',payload:{message_type:frame.type,code:'invalid_reply_draft: use the declared state key',detail}}));
  });
  const relay = connection(s.url); await relay.start();
  await expect(relay.request('agent.message', {from_session_id:'agent',to:'conversation:room',text:'message'})).rejects.toMatchObject({
    delivery:'rejected',code:'invalid_reply_draft: use the declared state key',
    message:'IM rejected the request: invalid_reply_draft: use the declared state key',
    detail,
  });
});

test('stop rejects waiters and cancels reconnect and heartbeat', async () => {
  const s = await server((socket, frame) => { if (frame.type === 'node.register') ack(socket, frame); });
  const relay = connection(s.url); await relay.start();
  const pending = relay.request('node.delivery_receipt',{relay_task_id:'task',delivery_status:'completed'});
  const rejected = expect(pending).rejects.toMatchObject({ delivery: 'unknown' });
  await pause(10);
  await relay.stop(); await rejected;
  const count = s.frames.length; await pause(130);
  expect(s.frames).toHaveLength(count); expect(relay.state).toBe('stopped');
});

test('registration timeout never releases business traffic and stop ends pending startup', async () => {
  const s = await server(() => {});
  const relay = connection(s.url, { ackTimeoutMs: 20 });
  const started = relay.start();
  const stopped = started.catch(error => error as RelayDeliveryError);
  await expect.poll(() => s.frames.length, { interval: 5, timeout: 1000 }).toBeGreaterThanOrEqual(2);
  expect(s.frames.every(frame => frame.type === 'node.register')).toBe(true);
  await relay.stop(); expect(await stopped).toMatchObject({ delivery: 'not-sent' });
});

test('replacement authority error is terminal and errors never expose credentials', async () => {
  const errors: string[] = [];
  const s = await server((socket, frame) => {
    if (frame.type === 'node.register') ack(socket, frame);
    else socket.send(JSON.stringify({ type: 'error', payload: { code: 'gateway_owner_mismatch', message: 'secret' } }));
  });
  const relay = connection(s.url, { onError: error => errors.push(error.message) });
  await relay.start();
  await expect(relay.request('node.delivery_receipt',{relay_task_id:'task',delivery_status:'completed'})).rejects.toMatchObject({ delivery: 'unknown' });
  await pause(50);
  expect(relay.state).toBe('revoked'); expect(s.connections).toHaveLength(1);
  expect(errors.join(' ')).not.toContain('secret');
});


test('diagnostics redact unknown remote reasons and credential errors, and a throwing sink cannot block recovery', async () => {
  const diagnostics: RelayDiagnostic[] = [];
  let attempts = 0;
  const s = await server((socket, frame) => ack(socket, frame));
  const relay = connection(s.url + '?token=hidden-url', {
    credentials: async () => {
      if (++attempts === 1) throw new TypeError('Authorization: Bearer hidden-credential');
      return { accessToken: 'hidden-token', registration: { node_id: 'node', agents: [] } };
    },
    onDiagnostic: event => { diagnostics.push(event); if (event.event === 'retry_scheduled') throw Error('sink failed'); },
  });
  await relay.start();
  s.connections[0]!.close(1012, 'Authorization: Bearer hidden-remote');
  await expect.poll(() => relay.ready && s.connections.length === 2).toBe(true);
  expect(diagnostics).toContainEqual(expect.objectContaining({ event: 'disconnected', phase: 'connect', error_type: 'TypeError' }));
  expect(diagnostics).toContainEqual(expect.objectContaining({ event: 'disconnected', close_code: 1012, close_reason: '[redacted]' }));
  expect(diagnostics.filter(event => event.event === 'ready').every(event => typeof event.outage_ms === 'number')).toBe(true);
  expect(JSON.stringify(diagnostics)).not.toContain('hidden-');
  await relay.stop();
  expect(diagnostics.at(-1)).toMatchObject({ event: 'stopped', phase: 'stop', node_id: 'node' });
});


test('connection refusal records a safe transport category and retry without exposing the URL', async () => {
  const listener = createServer();
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No port');
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const diagnostics: RelayDiagnostic[] = [];
  const relay = connection(`http://127.0.0.1:${address.port}/?token=private`, { onDiagnostic: event => diagnostics.push(event) });
  const started = relay.start().catch(error => error);
  await expect.poll(() => diagnostics.some(event => event.event === 'retry_scheduled')).toBe(true);
  expect(diagnostics).toContainEqual(expect.objectContaining({ event: 'transport_error', phase: 'connect', error_type: 'WebSocketError', reason: 'ECONNREFUSED' }));
  expect(JSON.stringify(diagnostics)).not.toMatch(/private|127\.0\.0\.1/);
  await relay.stop();
  expect(await started).toMatchObject({ delivery: 'not-sent' });
});

test.each([
  ['agent.capabilities.resolve','agent.capabilities','expired'],
  ['node.capabilities.resolve','node.capabilities','expired'],
  ['agent.prompt.preview.request','agent.prompt.preview','expired'],
  ['node.prompt.preview.request','node.prompt.preview','expired'],
  ['agent.capabilities.resolve','agent.capabilities','failed'],
])('does not send %s as a fresh upstream request after %s has %s', async (command,result,outcome) => {
  let received = false;
  const s = await server((socket, frame) => {
    ack(socket,frame);
    if (frame.type === 'node.register') socket.send(JSON.stringify({type:command,payload:{request_id:'inspection',deadline_at:Date.now()+20}}));
  });
  const relay = connection(s.url,{onFrame:async frame=>{
    if (frame.type !== command) return;
    received=true;
    if (outcome==='failed') throw new Error('inspection failed');
    await new Promise(()=>{});
  }});
  await relay.start();
  await expect.poll(()=>received).toBe(true);
  await pause(35);
  await expect(relay.request(result,{request_id:'inspection',capabilities:{}})).rejects.toMatchObject({delivery:'not-sent'});
  expect(s.frames.some(frame=>frame.type===result)).toBe(false);
});

test('delivers a slow inspection response under its original request ID until the IM deadline', async () => {
  let finished!: (value: ProtocolFrame) => void, failed!: (reason: unknown) => void;
  const response = new Promise<ProtocolFrame>((resolve,reject) => {finished=resolve; failed=reject;});
  const s = await server((socket,frame) => {
    ack(socket,frame);
    if (frame.type === 'node.register') socket.send(JSON.stringify({type:'node.capabilities.resolve',payload:{request_id:'cold-catalog',deadline_at:Date.now()+35_000}}));
  });
  const relay = connection(s.url,{onFrame:async frame=>{
    if(frame.type!=='node.capabilities.resolve') return;
    await pause(10_300);
    await relay.request('node.capabilities',{request_id:'cold-catalog',capabilities:{tools:[]}}).then(finished,failed);
  }});
  await relay.start();
  await response;
  expect(s.frames.find(frame=>frame.type==='node.capabilities')?.payload.request_id).toBe('cold-catalog');
},20_000);

test('preserves server request_id on slow Windows agent.create beyond 10s when deadline_at is supplied', async () => {
  let finished!: (value: ProtocolFrame) => void, failed!: (reason: unknown) => void;
  const response = new Promise<ProtocolFrame>((resolve, reject) => { finished = resolve; failed = reject; });
  const s = await server((socket, frame) => {
    ack(socket, frame);
    if (frame.type === 'node.register') {
      socket.send(JSON.stringify({
        type: 'agent.create',
        payload: { request_id: 'win-agent-create', deadline_at: Date.now() + 60_000 },
      }));
    }
  });
  const relay = connection(s.url, {
    onFrame: async frame => {
      if (frame.type !== 'agent.create') return;
      await pause(10_300);
      await relay.request('agent.created', {
        request_id: 'win-agent-create',
        operation_id: 'op-1',
        status: 'applied',
      }).then(finished, failed);
    },
  });
  await relay.start();
  await response;
  expect(s.frames.find(frame => frame.type === 'agent.created')?.payload.request_id).toBe('win-agent-create');
}, 20_000);

test('a malformed correlated publication receipt leaves delivery unknown and the connection usable',async()=>{
  const s=await server((socket,frame)=>{
    if(frame.type==='agent.message')socket.send(JSON.stringify({type:'ack',payload:{message_type:frame.type,message_id:'missing-fields'}}));
    else ack(socket,frame);
  });
  const relay=connection(s.url);
  await relay.start();
  await expect(relay.request('agent.message',{from_session_id:'agent',to:'conversation:room',text:'hello'})).rejects.toMatchObject({delivery:'unknown'});
  expect(relay.ready).toBe(true);
  await expect(relay.request('node.delivery_receipt',{relay_task_id:'task',delivery_status:'read'})).resolves.toMatchObject({payload:{relay_task_id:'task'}});
});

test('supports per-request timeoutMs override without affecting default ackTimeoutMs on subsequent requests', async () => {
  const s = await server((socket, frame) => {
    if (frame.type === 'node.register') { ack(socket, frame); return; }
    if (frame.type === 'pa.node.management') {
      setTimeout(() => {
        socket.send(JSON.stringify({
          type: 'pa.node.management.result',
          payload: { request_id: frame.payload.request_id, ok: true, result: { nodes: [], urls: { settings: 'https://example.test/settings/nodes' } } },
        }));
      }, 250);
    }
  });
  const relay = connection(s.url, { ackTimeoutMs: 80 });
  await relay.start();
  // Custom timeoutMs exceeds default 80ms ackTimeoutMs and succeeds
  const slow = await relay.request(
    'pa.node.management',
    { agent_id: 'pa', action: 'list' },
    { timeoutMs: 800 },
  );
  expect(slow.payload.ok).toBe(true);
  // Subsequent request without timeoutMs still enforces the default 80ms deadline
  await expect(relay.request('pa.node.management', { agent_id: 'pa', action: 'list' })).rejects.toMatchObject({ delivery: 'unknown' });
});

test('preserves RPC reply request_id under heavy positive clock skew and emits clock_skew_ms diagnostic', async () => {
  const diagnostics: Array<Record<string, unknown>> = [];
  let finished!: (value: ProtocolFrame) => void, failed!: (reason: unknown) => void;
  const response = new Promise<ProtocolFrame>((resolve, reject) => { finished = resolve; failed = reject; });
  const s = await server((socket, frame) => {
    if (frame.type === 'node.register') {
      socket.send(JSON.stringify({
        type: 'ack',
        payload: {
          message_type: 'node.register',
          request_id: frame.payload.request_id,
          node_id: 'node',
          gateway_access_token: 'tok',
          node_epoch: 1,
          relay_request_ids: 1,
          work_sync_http: 1,
          agent_lifecycle_v1: 1,
          work_edge_relay: 1,
          agent_lifecycles: [],
          server_time_ms: Date.now() - 120_000,
        },
      }));
      // Send a modern frame with timeout_ms, a legacy frame without timeout_ms, and a legacy inspection frame adjusted via observedClockSkewMs.
      socket.send(JSON.stringify({
        type: 'node.setup.request',
        payload: { request_id: 'skew-setup-1', action: 'status', deadline_at: Date.now() - 60_000, timeout_ms: 60_000 },
      }));
      socket.send(JSON.stringify({
        type: 'node.setup.request',
        payload: { request_id: 'skew-setup-legacy', action: 'status', deadline_at: Date.now() - 120_000 },
      }));
      socket.send(JSON.stringify({
        type: 'node.capabilities.resolve',
        payload: { request_id: 'skew-inspect-legacy', deadline_at: Date.now() - 60_000 },
      }));
      return;
    }
    ack(socket, frame, { request_id: frame.payload.request_id });
  });
  let completed = 0;
  const relay = connection(s.url, {
    onDiagnostic: (event) => diagnostics.push(event as unknown as Record<string, unknown>),
    onFrame: async frame => {
      if (frame.type !== 'node.setup.request' && frame.type !== 'node.capabilities.resolve') return;
      // Yield past timer ticks so an expired serverRequests entry would have been evicted.
      await pause(30);
      const reply = frame.type === 'node.setup.request'
        ? await relay.request('node.setup', { request_id: String(frame.payload.request_id), revision: 'r1' })
        : await relay.request('node.capabilities', { request_id: String(frame.payload.request_id), capabilities: { tools: [] } });
      if (++completed === 3) finished(reply);
    },
  });
  await relay.start();
  await response.catch(failed);
  expect(relay.clockSkewMs).toBeGreaterThanOrEqual(115_000);
  expect(diagnostics.some(event => event.event === 'ready' && typeof event.clock_skew_ms === 'number' && event.clock_skew_ms >= 115_000)).toBe(true);
  const replyIds = s.frames.filter(frame => frame.type === 'node.setup').map(frame => frame.payload.request_id);
  expect(replyIds).toEqual(expect.arrayContaining(['skew-setup-1', 'skew-setup-legacy']));
  expect(s.frames.find(frame => frame.type === 'node.capabilities')?.payload.request_id).toBe('skew-inspect-legacy');
});

test('waitUntilReady waits through transient reconnects and rejects immediately on terminal states, abort, or timeout', async () => {
  let rejectNext = false;
  const s = await server((socket, frame) => {
    if (frame.type === 'node.register') {
      if (rejectNext) {
        socket.close(1008, 'authority_revoked');
        return;
      }
      setTimeout(() => ack(socket, frame, { gateway_access_token: 'gw', node_epoch: 1 }), 40);
      return;
    }
    ack(socket, frame, { request_id: frame.payload.request_id });
  });
  const relay = connection(s.url, { ackTimeoutMs: 2000, reconnectInitialMs: 30, reconnectMaxMs: 50 });

  // Stopped (terminal) rejects immediately without waiting.
  await expect(relay.waitUntilReady(500)).rejects.toMatchObject({ name: 'RelayDeliveryError', delivery: 'not-sent' });

  // Transient connecting/registering resolves once ready.
  const started = relay.start();
  await expect(relay.waitUntilReady(1000)).resolves.toBeUndefined();
  await started;
  // Already ready resolves immediately.
  await expect(relay.waitUntilReady(10)).resolves.toBeUndefined();

  // Brief disconnect -> reconnecting -> ready succeeds within grace window.
  s.connections[0]!.close(1012, 'restart');
  await expect.poll(() => relay.ready, { timeout: 1000 }).toBe(false);
  await expect(relay.waitUntilReady(1500)).resolves.toBeUndefined();
  expect(relay.ready).toBe(true);

  // Abort while waiting rejects deterministically with not-sent.
  s.connections.at(-1)!.close(1012, 'restart');
  await expect.poll(() => relay.ready, { timeout: 1000 }).toBe(false);
  const controller = new AbortController();
  const waitAbort = relay.waitUntilReady(1500, controller.signal);
  controller.abort();
  await expect(waitAbort).rejects.toMatchObject({ name: 'RelayDeliveryError', delivery: 'not-sent' });
  await expect(relay.waitUntilReady(1500)).resolves.toBeUndefined();

  // Transition to terminal revoked rejects waiting callers immediately.
  rejectNext = true;
  s.connections.at(-1)!.close(1012, 'revoke-next');
  await expect.poll(() => relay.ready, { timeout: 1000 }).toBe(false);
  await expect(relay.waitUntilReady(2000)).rejects.toMatchObject({ name: 'RelayDeliveryError', delivery: 'not-sent' });
  expect(relay.state).toBe('revoked');
});
