import {expect,it,vi} from 'vitest';
import {decodeNodeInput,decodeNodeResult,isCurrentSkillUsage,type NodeHandlers} from '@nano/product-contracts/node-rpc';
import {dispatchNodeCommand} from '../src/node-rpc.js';

// The spy records all attempted business operations, including dispatch under the wrong key.
function fixture() {
  const handle = vi.fn(), send = vi.fn(async()=>{});
  const handlers:NodeHandlers = new Proxy({} as NodeHandlers,{get:()=>handle});
  return {handle,send,handlers};
}

it('rejects malformed durable inputs without confirming or performing a mutation',async()=>{
  const {handle,send,handlers} = fixture();
  for (const [command,input] of [
    ['agent.config.apply',{operation_id:'op',candidate_fingerprint:'f',expected_previous_fingerprint:'previous',agent:{agent_id:'a',features:{x:1}}}],
    ['node.cron.delete.request',{agent_id:'a',job_id:'job',operation_id:'op'}],
    ['node.cron.jobs.request',{}],
  ] as const) {
    await expect(dispatchNodeCommand(command,{...input,request_id:'request'},handlers,'node',send)).rejects.toThrow(command);
  }
  expect(handle).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('uses only command-specific failures and requires the original request ID',async()=>{
  const {handle,send,handlers} = fixture();
  await dispatchNodeCommand('node.plugins.request',{request_id:'p',action:'set_bundle',agent_id:'a',target:'t'},handlers,'local',send);
  expect(send).toHaveBeenCalledWith('node.plugins',{request_id:'p',node_id:'local',error:'Invalid plugin command'});
  await dispatchNodeCommand('node.setup.request',{request_id:'s',action:'remove'},handlers,'local',send);
  expect(send).toHaveBeenCalledWith('node.setup',{request_id:'s',node_id:'local',error_code:'setup_invalid',message:'Model setup is unavailable'});
  await expect(dispatchNodeCommand('session.fork.request',{},handlers,'local',send)).rejects.toThrow('request_id');
  expect(send).toHaveBeenCalledTimes(2);
  expect(handle).not.toHaveBeenCalled();
});

it('overrides result-supplied correlation metadata and waits for the original relay ACK',async()=>{
  const {handle,send,handlers} = fixture();
  handle.mockReturnValue({deleted:true,request_id:'foreign',node_id:'foreign'});
  const ack = Promise.withResolvers<void>();
  send.mockReturnValue(ack.promise);
  const input = {agent_id:'a',job_id:'j',operation_id:'op',actor_user_id:'u'};
  let done = false;
  const response = dispatchNodeCommand('node.cron.delete.request',{...input,request_id:'r'},handlers,'local',send).then(()=>{done=true;});
  await vi.waitFor(()=>expect(send).toHaveBeenCalledWith('node.cron.delete',{deleted:true,request_id:'r',node_id:'local'}));
  expect(handle.mock.calls[0]?.[0]).toEqual(input);
  expect(done).toBe(false);
  ack.resolve(); await response;
  expect(done).toBe(true);
});

it('checks consumed setup fields without echoing credentials or bodies in schema errors',()=>{
  expect(()=>decodeNodeInput('node.setup.request',{action:'save',revision:'1',api_key:'secret sample',models:[{id:42}]}))
    .toThrow('Invalid node.setup.request field models.0.id');
  expect(()=>decodeNodeResult('node.setup.request',{revision:'1',services:[{provider:'p',models:'secret sample'}]}))
    .toThrow('Invalid node.setup.request field services.0.models');
  expect(()=>decodeNodeResult('node.setup.request',{revision:'1',operation:{id:'o',state:'secret sample'}}))
    .toThrow('Invalid node.setup.request field operation.state');
  const rejected = {revision:'1',error:{code:'in_use',message:'Dependency is in use',dependencies:[{agent_id:'a',display_name:'A'}]}};
  expect(decodeNodeResult('node.setup.request',rejected)).toBe(rejected);
});

it('rejects malformed plans and accepts the old state fallback and partial configuration unchanged',()=>{
  for (const value of [{},{jobs:'unavailable'},{jobs:[null]}]) expect(()=>decodeNodeResult('node.cron.jobs.request',value)).toThrow();
  expect(decodeNodeResult('task.execution.state',{})).toEqual({});
  expect(decodeNodeResult('task.execution.state',{state:'legacy'})).toEqual({state:'legacy'});
  const receipt = {agent:{display_name:null,provider_extension:{extra:1}},operation_id:'o',extension:'kept'};
  expect(decodeNodeResult('agent.config.apply',receipt)).toBe(receipt);
});

it('requires coverage dates for new skill samples and retains historical statistics on read',()=>{
  const legacy={usage:{skills:[{name:'example'}]}};
  expect(decodeNodeResult('node.skills.usage.request',legacy)).toBe(legacy);
  expect(isCurrentSkillUsage(legacy.usage)).toBe(false);
  const sample={statistics_since:null,period_start:'2026-10-01',period_end:'2026-10-30',skills:[{name:'example'}]};
  expect(isCurrentSkillUsage(sample)).toBe(false);
  expect(isCurrentSkillUsage({...sample,skills:[{name:'example',statistics_since:null}]})).toBe(true);
});

it('prefers relative timeout_ms over skewed deadline_at and emits slow/failed RPC diagnostics', async () => {
  const {handle, send, handlers} = fixture();
  const diagnostics: Record<string, unknown>[] = [];
  let observedDeadline: number | undefined;
  handle.mockImplementation(async (_input: unknown, context: { deadlineAt?: number }) => {
    observedDeadline = context.deadlineAt;
    await new Promise(resolve => setTimeout(resolve, 15));
    return { revision: 'r1' };
  });

  const before = Date.now();
  await dispatchNodeCommand(
    'node.setup.request',
    { request_id: 'skew-1', action: 'status', deadline_at: before - 120_000, timeout_ms: 60_000 },
    handlers,
    'node-1',
    send,
    { slowThresholdMs: 5, onDiagnostic: event => diagnostics.push(event) },
  );
  expect(observedDeadline).toBeGreaterThanOrEqual(before + 59_000);
  expect(diagnostics).toContainEqual(expect.objectContaining({
    event: 'rpc_slow',
    command: 'node.setup.request',
    action: 'status',
    request_id: 'skew-1',
    replied: true,
  }));

  // Legacy IM without timeout_ms uses observed clockSkewMs to adjust deadline_at.
  const legacyStart = Date.now();
  await dispatchNodeCommand(
    'node.setup.request',
    { request_id: 'skew-legacy', action: 'status', deadline_at: legacyStart - 60_000 },
    handlers,
    'node-1',
    send,
    { clockSkewMs: 120_000, slowThresholdMs: 10_000 },
  );
  expect(observedDeadline).toBeGreaterThanOrEqual(legacyStart + 59_000);

  // Failed handler emits rpc_failed diagnostic.
  handle.mockRejectedValueOnce(new Error('boom'));
  await expect(dispatchNodeCommand(
    'node.setup.request',
    { request_id: 'fail-1', action: 'status' },
    handlers,
    'node-1',
    send,
    { onDiagnostic: event => diagnostics.push(event) },
  )).rejects.toThrow('boom');
  expect(diagnostics).toContainEqual(expect.objectContaining({
    event: 'rpc_failed',
    command: 'node.setup.request',
    action: 'status',
    request_id: 'fail-1',
    error: 'boom',
  }));
});
