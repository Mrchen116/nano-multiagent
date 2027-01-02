import {afterEach, expect, it, vi} from 'vitest';
import {inspectionTimeouts} from '@nano/product-contracts';
import {nodeCommands, type NodeCommand, type NodeInput} from '@nano/product-contracts/node-rpc';
import {NodeRpc} from '../src/node-rpc.js';

afterEach(() => vi.useRealTimers());

type SetupAction = NodeInput<'node.setup.request'>['action'];
const actions = nodeCommands['node.setup.request'].input.options.flatMap(({shape: {action}}) =>
  'options' in action ? action.options : [action.value]);
const cases = (Object.keys(nodeCommands) as NodeCommand[]).flatMap(
  (command): {command: NodeCommand; action?: SetupAction}[] => command === 'node.setup.request'
    ? actions.map(action => ({command, action}))
    : [{command}],
);

// Expected wire behavior before the refactor, independent of the IM policy table.
function budget(command: NodeCommand, windows: boolean, action?: SetupAction) {
  const timed = (ms: number) => ({ms, deadline: true});
  const short = {ms: 10_000, deadline: false};
  if (nodeCommands[command].inspection) return timed(inspectionTimeouts(windows, command === 'node.capabilities.resolve').rpcMs);
  switch (command) {
    case 'node.setup.sealed': return timed(windows ? 60_000 : 30_000);
    case 'node.setup.request':
      if (windows || action === 'refresh_cli') return timed(60_000);
      if (action === 'status' || action === 'cancel' || action === 'remove') return short;
      return timed(30_000);
    case 'agent.config.get':
    case 'agent.config.operation.status':
    case 'node.agent.role.request': return windows ? timed(60_000) : short;
    case 'agent.create':
    case 'agent.config.apply':
    case 'agent.runtime.restart':
    case 'agent.runtime.reconnect': return timed(windows ? 60_000 : 45_000);
    case 'node.acp_workers.probe.sealed':
    case 'node.acp_workers.upsert.sealed':
    case 'node.workers.refresh':
    case 'node.acp_workers.probe':
    case 'node.acp_workers.upsert':
    case 'node.agent.signature.request':
    case 'node.thread.title.request': return timed(60_000);
    case 'node.acp_workers.delete':
    case 'node.runtime_settings.update':
    case 'node.desktop_control.ensure': return timed(15_000);
    case 'node.event_source.gmail.finish': return timed(30_000);
    case 'node.work.query': return timed(5_000);
    case 'node.runtime.verify': return timed(40_000);
    default: return short;
  }
}

it.each(cases)('checks deadlines, timeout and late replies for $command $action', async ({command, action}) => {
  vi.useFakeTimers();
  const {responseType, inspection} = nodeCommands[command];
  const connection = {};
  const elapsed: number[] = [];
  for (const windows of [false, true]) {
    const send = vi.fn(() => true);
    const onLateReply = vi.fn();
    const onUncorrelatedReply = vi.fn();
    const rpc = new NodeRpc({current: () => connection, send, windows: () => windows, updating: () => false, onLateReply, onUncorrelatedReply});
    const start = Date.now();
    const id = {request_id: 'req'};
    const {ms, deadline} = budget(command, windows, action);
    // Only correlation and setup action affect scheduling. The release test exercises full wire bodies.
    const payload = action ? {...id, action} : id;
    const result = rpc.request('node', command, payload as NodeInput<NodeCommand>).catch(error => error);
    expect(send).toHaveBeenCalledWith('node', {type: command, payload: deadline ? {...payload, deadline_at: start + ms, timeout_ms: ms} : payload});
    expect(rpc.accept({}, responseType, id)).toBe(false);
    expect(rpc.accept(connection, 'unknown.frame', id)).toBe(false);
    await vi.advanceTimersToNextTimerAsync();
    elapsed.push(Date.now() - start);
    expect(elapsed.at(-1)).toBe(ms);
    expect(await result).toMatchObject({statusCode: 504});
    if (inspection) expect(send).toHaveBeenLastCalledWith('node', {type: 'node.request.cancel', payload: {target_request_id: 'req'}});
    else expect(send).toHaveBeenCalledTimes(1);
    expect(rpc.accept(connection, 'unknown.frame', id)).toBe(false);
    const config = command === 'agent.create' || command.startsWith('agent.config.');
    if (config) {
      expect(rpc.accept({}, responseType, id)).toBe(false);
      expect(rpc.accept(connection, 'node.agent.role', id)).toBe(false);
      expect(rpc.accept(connection, 'agent.capabilities', id)).toBe(false);
      expect(rpc.accept(connection, responseType, {request_id: 'other'})).toBe(false);
      expect(onLateReply).not.toHaveBeenCalled();
    }
    expect(rpc.accept(connection, responseType, id)).toBe(true);
    expect(onLateReply).toHaveBeenCalledTimes(config ? 1 : 0);
    expect(onUncorrelatedReply).toHaveBeenCalledTimes(config ? 0 : 1);
    rpc.close();
    expect(vi.getTimerCount()).toBe(0);
  }
  expect(elapsed[1]).toBeGreaterThanOrEqual(elapsed[0]);
});
