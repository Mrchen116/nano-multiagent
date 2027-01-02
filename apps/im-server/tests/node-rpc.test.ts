import {afterEach, expect, it, vi} from 'vitest';
import {inspectionTimeouts} from '@nano/product-contracts';
import {MAX_TIMED_OUT_CONFIG_REPLIES, NodeRpc, TIMED_OUT_CONFIG_REPLY_TTL_MS, type LateReplyEvent} from '../src/node-rpc.js';

afterEach(() => vi.useRealTimers());
function fixture() {
  const connection = {};
  const sent: {type:string; payload:object}[] = [];
  const lateReplies: LateReplyEvent[] = [];
  const transport = {
    windows: () => false,
    current: () => connection,
    updating: () => false,
    send: (_node:string, frame:{type:string;payload:object}) => {sent.push(frame); return true;},
    onLateReply: (event: LateReplyEvent) => { lateReplies.push(event); },
  };
  const rpc = new NodeRpc(transport);
  return {connection, sent, lateReplies, transport, rpc};
}

it('correlates by command and connection and preserves receipt metadata', async () => {
  const {rpc, connection, sent} = fixture();
  const result = rpc.request('node', 'agent.config.apply', {request_id:'request',operation_id:'operation',candidate_fingerprint:'fingerprint',expected_previous_fingerprint:'previous',agent:{agent_id:'agent'}});
  expect(sent[0]).toMatchObject({type:'agent.config.apply',payload:{request_id:'request',operation_id:'operation'}});
  const receipt = {request_id:'request',operation_id:'operation',candidate_fingerprint:'fingerprint',status:'applied',agent:{agent_id:'agent',display_name:'职责'},extension:{future:true}};
  expect(rpc.accept({}, 'agent.config.apply.result', receipt)).toBe(false);
  expect(rpc.accept(connection, 'agent.created', receipt)).toBe(false);
  expect(rpc.accept(connection, 'agent.config.apply.result', receipt)).toBe(true);
  expect(await result).toBe(receipt);
  expect(rpc.accept(connection, 'agent.config.apply.result', receipt)).toBe(false);
  rpc.close();
});

it('rejects malformed consumed fields but accepts old partial configuration snapshots', async () => {
  const {rpc, connection} = fixture();
  const invalid = rpc.request('node','agent.config.apply',{request_id:'bad',operation_id:'operation',candidate_fingerprint:'f',expected_previous_fingerprint:null,agent:{agent_id:'agent'}});
  const failed = expect(invalid).rejects.toMatchObject({statusCode:502});
  expect(rpc.accept(connection,'agent.config.apply.result',{request_id:'bad',status:'applied',agent:{skills:42}})).toBe(true);
  await failed;
  const unmigrated = rpc.request('node','agent.config.get',{request_id:'unmigrated',agent_id:'agent'});
  const unmigratedFailed = expect(unmigrated).rejects.toMatchObject({statusCode:502});
  expect(rpc.accept(connection,'agent.config',{request_id:'unmigrated',agent:{skills:['old-skill']}})).toBe(true);
  await unmigratedFailed;
  const old = rpc.request('node','agent.config.get',{request_id:'old',agent_id:'agent'});
  rpc.accept(connection,'agent.config',{request_id:'old',agent:{skills:['old-skill'],skills_selection_mode:'explicit_denylist'}});
  expect(await old).toMatchObject({agent:{skills:['old-skill'],skills_selection_mode:'explicit_denylist'}});
  rpc.close();
});

it('preserves offline, update, timeout and shutdown outcomes and absorbs timed-out config replies', async () => {
  vi.useFakeTimers();
  const {rpc, transport, connection} = fixture();
  transport.updating = () => true;
  await expect(rpc.request('node','agent.config.get',{agent_id:'agent'})).rejects.toMatchObject({statusCode:409});
  transport.updating = () => false;
  transport.send = () => false;
  await expect(rpc.request('node','agent.config.get',{agent_id:'agent'})).rejects.toMatchObject({statusCode:503});
  transport.send = () => true;
  const timed = expect(rpc.request('node','agent.config.get',{request_id:'timed',agent_id:'agent'})).rejects.toMatchObject({statusCode:504});
  await vi.advanceTimersByTimeAsync(10000);
  await timed;
  expect(rpc.accept(connection,'agent.config',{request_id:'timed',agent:{}})).toBe(true);
  const stopped = expect(rpc.request('node','agent.config.get',{agent_id:'agent'})).rejects.toThrow('server stopped');
  rpc.close();
  await stopped;
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds and cancels only inspections, and consumes only inspection late replies',async()=>{
  vi.useFakeTimers(); const {rpc,connection,sent}=fixture();
  const rpcMs = inspectionTimeouts(false, false).rpcMs;
  const failed=expect(rpc.request('node','agent.capabilities.resolve',{request_id:'catalog',agent_id:'agent'})).rejects.toMatchObject({statusCode:504});
  expect(sent[0]).toMatchObject({payload:{deadline_at:Date.now()+rpcMs}});
  await vi.advanceTimersByTimeAsync(rpcMs); await failed;
  expect(sent[1]).toEqual({type:'node.request.cancel',payload:{target_request_id:'catalog'}});
  expect(rpc.accept(connection,'agent.capabilities',{request_id:'catalog',capabilities:{}})).toBe(true);
  expect(rpc.accept(connection,'agent.config.apply.result',{request_id:'old'})).toBe(false);
  const controller=new AbortController();
  const aborted=expect(rpc.request('node','node.capabilities.resolve',{request_id:'aborted'},controller.signal)).rejects.toMatchObject({statusCode:503});
  controller.abort(); await aborted;
  expect(sent.at(-1)).toEqual({type:'node.request.cancel',payload:{target_request_id:'aborted'}});
  rpc.close(); expect(vi.getTimerCount()).toBe(0);
});

it('never sends cancellation to a replacement connection or cancels durable mutation',async()=>{
  const {rpc,transport,sent}=fixture(),controller=new AbortController();
  const canceled=expect(rpc.request('node','node.capabilities.resolve',{},controller.signal)).rejects.toThrow();
  transport.current=()=>({});controller.abort();await canceled;expect(sent).toHaveLength(1);
  const durable=rpc.request('node','agent.config.get',{agent_id:'agent'},controller.signal);
  const stopped=expect(durable).rejects.toThrow('server stopped');rpc.close();await stopped;
  expect(sent.every(frame=>frame.type!=='node.request.cancel')).toBe(true);
});

it('maps inspection error codes and cancels active inspections on disconnect and shutdown',async()=>{
  const {rpc,connection,sent}=fixture();
  const failed=expect(rpc.request('node','node.capabilities.resolve',{request_id:'failed'})).rejects.toMatchObject({statusCode:504});
  rpc.accept(connection,'node.capabilities',{request_id:'failed',error_code:'catalog_timeout'});await failed;
  const disconnected=expect(rpc.request('node','node.capabilities.resolve',{request_id:'gone'})).rejects.toMatchObject({statusCode:503});
  rpc.disconnect(connection);await disconnected;
  expect(sent.at(-1)).toEqual({type:'node.request.cancel',payload:{target_request_id:'gone'}});
  const stopped=expect(rpc.request('node','node.capabilities.resolve',{request_id:'closed'})).rejects.toThrow('server stopped');
  rpc.close();await stopped;
  expect(sent.at(-1)).toEqual({type:'node.request.cancel',payload:{target_request_id:'closed'}});
});

it('reserves cold startup only for the node creation catalog on POSIX',async()=>{
  vi.useFakeTimers();
  const {rpc,connection,sent}=fixture();
  const budget=inspectionTimeouts(false,true);
  expect(budget.startupMs).toBeGreaterThan(budget.workerMs);
  expect(budget.workerMs).toBe(12_000);
  expect(budget.nodeMs).toBeGreaterThan(budget.startupMs+budget.workerMs);
  expect(budget.rpcMs).toBeGreaterThan(budget.nodeMs);
  const result=rpc.request('node','node.capabilities.resolve',{request_id:'cold'});
  expect(sent[0]).toMatchObject({payload:{deadline_at:Date.now()+budget.rpcMs}});
  await vi.advanceTimersByTimeAsync(budget.nodeMs);
  expect(sent).toHaveLength(1);
  rpc.accept(connection,'node.capabilities',{request_id:'cold',capabilities:{tools:[]}});
  expect(await result).toMatchObject({capabilities:{tools:[]}});
});

it('waits for a cold Windows catalog and attaches 60s deadline_at to Windows mutations',async()=>{
  vi.useFakeTimers();
  const {rpc,transport,connection,sent}=fixture();
  transport.windows=()=>true;
  const result=rpc.request('node','node.capabilities.resolve',{request_id:'windows-catalog'});
  expect(sent[0]).toMatchObject({payload:{deadline_at:Date.now()+inspectionTimeouts(true).rpcMs}});
  await vi.advanceTimersByTimeAsync(135_000);
  expect(sent).toHaveLength(1);
  expect(rpc.accept(connection,'node.capabilities',{request_id:'windows-catalog',capabilities:{tools:[]}})).toBe(true);
  expect(await result).toMatchObject({capabilities:{tools:[]}});

  const create=rpc.request('node','agent.create',{
    request_id:'win-create',
    operation_id:'op-win',
    candidate_fingerprint:'fp-win',
    expected_previous_fingerprint:null,
    agent:{agent_id:'pa_1'},
  });
  expect(sent[1]).toMatchObject({type:'agent.create',payload:{request_id:'win-create',deadline_at:Date.now()+60_000}});
  await vi.advanceTimersByTimeAsync(25_000);
  expect(rpc.accept(connection,'agent.created',{request_id:'win-create',operation_id:'op-win',status:'applied'})).toBe(true);
  expect(await create).toMatchObject({status:'applied'});
  rpc.close();
});

it.each([false, true])('lets ACP setup and refresh complete after thirty seconds (Windows=%s)', async (windows) => {
  vi.useFakeTimers();
  const {rpc,transport,connection,sent} = fixture();
  transport.windows = () => windows;
  const requests = [
    rpc.request('node', 'node.setup.request', {request_id: 'setup-slow', action: 'refresh_cli'}),
    rpc.request('node', 'node.workers.refresh', {request_id: 'refresh-slow'}),
    rpc.request('node', 'node.acp_workers.upsert', {request_id: 'upsert-slow', runtime_id: 'acp:slow', display_name:'Slow', command:'slow', args:[]}),
  ];
  const pending = requests.map(request => request.catch(error => error));
  expect(sent).toHaveLength(3);
  for (const frame of sent) expect(frame.payload).toMatchObject({deadline_at:Date.now()+60_000});
  await vi.advanceTimersByTimeAsync(35_000);
  for (const [type, request_id] of [['node.setup', 'setup-slow'], ['node.workers.refresh.result', 'refresh-slow'], ['node.acp_workers.upsert.result', 'upsert-slow']]) {
    expect(rpc.accept(connection, type, {request_id, revision:'r1', worker_runtimes:[], models:[], services:[], catalog:[]})).toBe(true);
  }
  const results = await Promise.all(pending);
  expect(results.every(result => !(result instanceof Error))).toBe(true);
  rpc.close();
});

it('keeps the relay correlation alive for slow signature completions',async()=>{
  vi.useFakeTimers();
  const {rpc,sent,connection}=fixture();
  const reply=rpc.request('node','node.agent.signature.request',{
    request_id:'signature',agent_id:'a',display_name:'A',role_hash:'a'.repeat(64),
  });
  expect(sent[0]).toMatchObject({payload:{deadline_at:Date.now()+60_000}});
  await vi.advanceTimersByTimeAsync(30_000);
  expect(rpc.accept(connection,'node.agent.signature',{request_id:'signature',signature:'规划日程'})).toBe(true);
  expect(await reply).toMatchObject({signature:'规划日程'});
  rpc.close();
});

it('consumes late node.agent.role and other non-configuration replies without rejecting them as unsupported', async () => {
  vi.useFakeTimers();
  const {rpc, connection} = fixture();
  const timedRole = expect(rpc.request('node', 'node.agent.role.request', {request_id: 'late-role', agent_id: 'a'})).rejects.toMatchObject({statusCode: 504});
  await vi.advanceTimersByTimeAsync(10_000);
  await timedRole;
  expect(rpc.accept(connection, 'node.agent.role', {request_id: 'late-role', role: {content: '# Role', version: 'v1'}})).toBe(true);
  expect(rpc.accept(connection, 'node.agent.signature', {request_id: 'late-sig', signature: '助手'})).toBe(true);
  expect(rpc.accept(connection, 'node.plugins', {request_id: 'late-plugins', plugins: {entries: []}})).toBe(true);
  expect(rpc.accept(connection, 'node.cron.jobs', {request_id: 'late-cron', jobs: []})).toBe(true);
  // Configuration replies and unknown frame types must still be rejected when unmatched.
  expect(rpc.accept(connection, 'agent.config', {request_id: 'unmatched-cfg', agent: {}})).toBe(false);
  expect(rpc.accept(connection, 'agent.created', {request_id: 'unmatched-create'})).toBe(false);
  expect(rpc.accept(connection, 'agent.config.apply.result', {request_id: 'unmatched-apply'})).toBe(false);
  expect(rpc.accept(connection, 'unknown.frame', {request_id: 'unmatched-unknown'})).toBe(false);
  rpc.close();
});

it('gives Windows agent.config.get and node.agent.role.request 60s deadlines', async () => {
  vi.useFakeTimers();
  const {rpc, transport, connection, sent} = fixture();
  transport.windows = () => true;
  const configRead = rpc.request('node', 'agent.config.get', {request_id: 'win-cfg', agent_id: 'pa_1'});
  const roleRead = rpc.request('node', 'node.agent.role.request', {request_id: 'win-role', agent_id: 'pa_1'});
  expect(sent[0]).toMatchObject({type: 'agent.config.get', payload: {request_id: 'win-cfg', deadline_at: Date.now() + 60_000}});
  expect(sent[1]).toMatchObject({type: 'node.agent.role.request', payload: {request_id: 'win-role', deadline_at: Date.now() + 60_000}});
  await vi.advanceTimersByTimeAsync(45_000);
  expect(rpc.accept(connection, 'agent.config', {request_id: 'win-cfg', agent_id: 'pa_1', agent: null})).toBe(true);
  expect(rpc.accept(connection, 'node.agent.role', {request_id: 'win-role', role: {content: '# Role', version: 'v1'}})).toBe(true);
  await expect(configRead).resolves.toMatchObject({agent_id: 'pa_1', agent: null});
  await expect(roleRead).resolves.toMatchObject({role: {content: '# Role', version: 'v1'}});
  rpc.close();
});

it('idempotently absorbs timed-out configuration replies with diagnostics without weakening matching rules', async () => {
  vi.useFakeTimers();
  const {rpc, transport, connection, lateReplies} = fixture();
  transport.windows = () => true;
  const createReq = expect(rpc.request('node', 'agent.create', {
    request_id: 'late-create',
    operation_id: 'op-late',
    candidate_fingerprint: 'fp-late',
    expected_previous_fingerprint: null,
    agent: {agent_id: 'pa_late'},
  })).rejects.toMatchObject({statusCode: 504});
  const applyReq = expect(rpc.request('node', 'agent.config.apply', {
    request_id: 'late-apply',
    operation_id: 'op-apply',
    candidate_fingerprint: 'fp-apply',
    expected_previous_fingerprint: 'fp-prev',
    agent: {agent_id: 'pa_late'},
  })).rejects.toMatchObject({statusCode: 504});
  const statusReq = expect(rpc.request('node', 'agent.config.operation.status', {
    request_id: 'late-status',
    operation_id: 'op-late',
  })).rejects.toMatchObject({statusCode: 504});
  const getReq = expect(rpc.request('node', 'agent.config.get', {
    request_id: 'late-get',
    agent_id: 'pa_late',
  })).rejects.toMatchObject({statusCode: 504});
  await vi.advanceTimersByTimeAsync(60_000);
  await Promise.all([createReq, applyReq, statusReq, getReq]);

  await vi.advanceTimersByTimeAsync(5_000);
  // Wrong connection or mismatched response type must still be rejected.
  expect(rpc.accept({}, 'agent.created', {request_id: 'late-create', operation_id: 'op-late', status: 'applied'})).toBe(false);
  expect(rpc.accept(connection, 'agent.config', {request_id: 'late-create', agent: null})).toBe(false);
  expect(lateReplies).toHaveLength(0);

  // Matching late configuration replies are absorbed idempotently and emit diagnostics.
  expect(rpc.accept(connection, 'agent.created', {request_id: 'late-create', operation_id: 'op-late', status: 'applied'})).toBe(true);
  expect(rpc.accept(connection, 'agent.created', {request_id: 'late-create', operation_id: 'op-late', status: 'applied'})).toBe(true);
  expect(rpc.accept(connection, 'agent.config.apply.result', {request_id: 'late-apply', status: 'applied'})).toBe(true);
  expect(rpc.accept(connection, 'agent.config.operation.status.result', {request_id: 'late-status', status: 'applied'})).toBe(true);
  expect(rpc.accept(connection, 'agent.config', {request_id: 'late-get', agent_id: 'pa_late', agent: null})).toBe(true);
  expect(lateReplies).toEqual([
    expect.objectContaining({nodeId: 'node', command: 'agent.create', responseType: 'agent.created', requestId: 'late-create', reason: 'timeout', timeoutMs: 60_000, ageMs: 5_000}),
    expect.objectContaining({nodeId: 'node', command: 'agent.create', responseType: 'agent.created', requestId: 'late-create', reason: 'timeout', timeoutMs: 60_000, ageMs: 5_000}),
    expect.objectContaining({nodeId: 'node', command: 'agent.config.apply', responseType: 'agent.config.apply.result', requestId: 'late-apply', reason: 'timeout', timeoutMs: 60_000, ageMs: 5_000}),
    expect.objectContaining({nodeId: 'node', command: 'agent.config.operation.status', responseType: 'agent.config.operation.status.result', requestId: 'late-status', reason: 'timeout', timeoutMs: 60_000, ageMs: 5_000}),
    expect.objectContaining({nodeId: 'node', command: 'agent.config.get', responseType: 'agent.config', requestId: 'late-get', reason: 'timeout', timeoutMs: 60_000, ageMs: 5_000}),
  ]);

  // Entries expire after TTL and are cleared on disconnect.
  await vi.advanceTimersByTimeAsync(TIMED_OUT_CONFIG_REPLY_TTL_MS);
  expect(rpc.accept(connection, 'agent.created', {request_id: 'late-create', status: 'applied'})).toBe(false);

  const disconnectedReq = expect(rpc.request('node', 'agent.config.get', {request_id: 'dc-get', agent_id: 'pa_late'})).rejects.toMatchObject({statusCode: 504});
  await vi.advanceTimersByTimeAsync(60_000);
  await disconnectedReq;
  rpc.disconnect(connection);
  expect(rpc.accept(connection, 'agent.config', {request_id: 'dc-get', agent_id: 'pa_late', agent: null})).toBe(false);

  // If disconnect occurs before a durable configuration request times out, the closed connection must not be retained.
  const staleConn = {};
  transport.current = () => staleConn;
  const durableAfterDc = expect(rpc.request('node', 'agent.create', {
    request_id: 'dc-before-timeout',
    operation_id: 'op-dc',
    candidate_fingerprint: 'fp-dc',
    expected_previous_fingerprint: null,
    agent: {agent_id: 'pa_dc'},
  })).rejects.toMatchObject({statusCode: 504});
  transport.current = () => connection;
  rpc.disconnect(staleConn);
  await vi.advanceTimersByTimeAsync(60_000);
  await durableAfterDc;
  expect(rpc.accept(staleConn, 'agent.created', {request_id: 'dc-before-timeout', operation_id: 'op-dc', status: 'applied'})).toBe(false);
  rpc.close();
});

it('caps tracked timed-out configuration replies in FIFO order', async () => {
  vi.useFakeTimers();
  const {rpc, connection} = fixture();
  const pending = Array.from({length: MAX_TIMED_OUT_CONFIG_REPLIES + 1}, (_, i) =>
    expect(rpc.request('node', 'agent.config.get', {request_id: `cap-${i}`, agent_id: 'pa'})).rejects.toMatchObject({statusCode: 504}),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  await Promise.all(pending);
  expect(rpc.accept(connection, 'agent.config', {request_id: 'cap-0', agent: null})).toBe(false);
  expect(rpc.accept(connection, 'agent.config', {request_id: `cap-${MAX_TIMED_OUT_CONFIG_REPLIES}`, agent: null})).toBe(true);
  rpc.close();
});
