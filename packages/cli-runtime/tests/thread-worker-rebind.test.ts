import { beforeEach, expect, it, vi } from 'vitest';
import { openCliWorker, type CliWorkerOptions } from '../src/drivers/drivers.js';
import { workerReportBridge, type WorkerThreadBridge } from '../src/drivers/report-bridge.js';
import type { HostEventLedger } from '../src/ledger/event-ledger.js';
import { LocalCliWorkers } from '../src/runtime/cli-workers.js';

vi.mock('../src/drivers/drivers.js', () => ({ openCliWorker: vi.fn() }));
vi.mock('../src/drivers/report-bridge.js', () => ({ workerReportBridge: vi.fn() }));
vi.mock('../src/drivers/cli-skills.js', () => ({ buildCliSkillContext: async () => ({ instructionsSuffix: '' }) }));
beforeEach(() => vi.clearAllMocks());

const target = 'c_short:m_short';
const canonical = 'conversation-123:message-456';
const binding = { ok: true, thread_target: target, canonical_thread_target: canonical };

async function setup(initialSessionId = 'original') {
  let driverOptions!: CliWorkerOptions;
  let thread!: WorkerThreadBridge;
  const driver = { sessionId: initialSessionId, ended: false, send: vi.fn(async (_prompt: string) => 'turn'), stop: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  vi.mocked(openCliWorker).mockImplementation(async options => { driverOptions = options; return driver; });
  vi.mocked(workerReportBridge).mockImplementation(async (_report, _computer, _plugins, tools) => {
    thread = tools!;
    return { thread: {}, close: async () => {} } as Awaited<ReturnType<typeof workerReportBridge>>;
  });
  const product = vi.fn(async (method: string, args: Record<string, unknown>): Promise<unknown> => {
    if (method === 'thread_delegation.bind') return { ...binding, binding_created_at: args.rebind ? 2 : 1 };
    return { ...args, ok: true, released: true, thread_target: canonical, short_thread_target: target };
  });
  const callback = vi.fn();
  const terminated = vi.fn();
  const workers = new LocalCliWorkers({
    agentId: 'agent', rootSessionId: 'root', getConfig: () => ({ agentId: 'agent', revision: '1', mode: 'global', model: '', provider: 'codex', mainRuntime: 'codex', workerRuntimes: ['codex'] }),
    ledger: { recordWorkerChange: vi.fn() } as unknown as HostEventLedger, onWorkChanged: vi.fn(),
    onProductCall: product, onWorkerCallback: callback, onThreadTerminated: terminated,
  });
  const delegate = (args: Record<string, unknown>) => workers.delegate(args, 'call', new AbortController().signal);
  const { worker_id } = await delegate({ action: 'start', prompt: 'begin', thread_target: target });
  const end = (state: 'failed' | 'completed' = 'completed') => driverOptions.onEnd('turn', state, 'private result', 37);
  const tool = (name: Parameters<WorkerThreadBridge['callTool']>[0], args = {}) =>
    thread.callTool(name, args, 'tool', new AbortController().signal);
  const handback = () => tool('thread_handback', { summary: 'delivered', worth_remembering: 'none' });
  const send = (args = {}) => delegate({ action: 'send', worker_id, prompt: 'new material', ...args });
  const rebind = () => send({ thread_target: target });
  return { workers, worker_id, delegate, driver, end, tool, product, handback, send, rebind, callback, terminated };
}

it('reuses only the idle original driver and gates its thread bridge and callbacks across handback', async () => {
  const f = await setup();
  await f.end();
  expect(f.callback).not.toHaveBeenCalled();
  await expect(f.rebind()).rejects.toThrow(/already|active/i);
  await f.send();
  const response = await f.handback();
  expect(f.callback).not.toHaveBeenCalled();
  expect(JSON.stringify(response)).not.toContain(canonical);
  await expect(f.tool('thread_reply')).rejects.toThrow(/not_delegated/i);
  await expect(f.handback()).rejects.toThrow(/not_delegated/i);
  await expect(f.rebind()).rejects.toThrow(/busy|running/i);
  await f.end();
  expect(f.callback).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.callback.mock.calls)).toContain('delivered');
  expect(JSON.parse(f.callback.mock.calls[0][3]).usage).toMatchObject({total_tokens:74, tokens_partial:false});
  expect(JSON.stringify(f.callback.mock.calls)).not.toContain(canonical);
  await f.send();
  await expect(f.tool('thread_read')).rejects.toThrow(/not_delegated/i);
  await f.end();
  expect(f.callback).toHaveBeenCalledTimes(2);
  expect(f.product).toHaveBeenCalledTimes(2);
  const result = await f.rebind();
  expect(result).toMatchObject({ worker_id: f.worker_id, thread_target: target });
  expect(JSON.stringify(result)).not.toContain(canonical);
  expect(f.product.mock.calls.at(-1)?.[1]).toMatchObject({ worker_id: f.worker_id, thread_target: target, rebind: true });
  expect(vi.mocked(openCliWorker).mock.calls.slice(1).map(([opts]) => opts.sessionId)).toEqual(['original', 'original', 'original']);
  expect(f.driver.close).toHaveBeenCalledTimes(3);
  expect(f.driver.send.mock.calls.at(-1)?.[0]).toContain('new material');
  await f.end();
  expect(f.callback).toHaveBeenCalledTimes(2);
  expect(await f.workers.read({ worker_id: f.worker_id })).toMatchObject({ thread_target: target });
  expect(await f.workers.deliverThread({ workerId: String(f.worker_id), threadTarget: 'other:thread', text: 'wrong' })).toMatchObject({ delivered: false });
  expect(await f.workers.deliverThread({ workerId: String(f.worker_id), threadTarget: canonical, bindingCreatedAt: 1, text: 'late' })).toMatchObject({ delivered: false });
  expect(await f.workers.deliverThread({ workerId: String(f.worker_id), threadTarget: canonical, bindingCreatedAt: 2, text: 'follow-up' })).toMatchObject({ delivered: true });
  await f.tool('thread_reply', { text: 'answer' });
  await f.handback();
  await f.end();
  expect(f.callback).toHaveBeenCalledTimes(3);
  expect(await f.workers.read({ worker_id: f.worker_id })).not.toHaveProperty('thread_target');
});

it('refuses missing, empty, conflicting and inadmissible rebinds without launching or releasing another worker', async () => {
  const f = await setup();
  await f.handback();
  await f.end();
  f.product.mockClear();
  await expect(f.send({ worker_id: 'unknown', thread_target: target })).rejects.toThrow();
  await expect(f.send({ thread_target: ' ' })).rejects.toThrow();
  await expect(f.send({ thread_target: target, prompt: '' })).rejects.toThrow();
  expect(f.product).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<unknown>();
  f.product.mockReturnValueOnce(pending.promise);
  const first = f.rebind();
  await expect(f.rebind()).rejects.toThrow();
  pending.reject(new Error('approval unavailable'));
  await expect(first).rejects.toThrow('approval unavailable');
  f.product.mockResolvedValueOnce({ ok: false, message: 'unread' });
  await expect(f.rebind()).rejects.toThrow('unread');
  const unestablished = await setup('');
  await unestablished.handback();
  await unestablished.end();
  unestablished.product.mockClear();
  await expect(unestablished.rebind()).rejects.toThrow(/unavailable/i);
  expect(unestablished.product).not.toHaveBeenCalled();
  expect(f.product.mock.calls.map(([method]) => method)).toEqual(['thread_delegation.bind', 'thread_delegation.bind']);
  expect(f.driver.send).toHaveBeenCalledTimes(1);
  expect(openCliWorker).toHaveBeenCalledTimes(2);
});

it('compensates an unaccepted send and permits a retry without duplicate termination', async () => {
  const f = await setup();
  await f.handback();
  await f.end();
  f.driver.send.mockRejectedValueOnce(new Error('rejected'));
  await expect(f.rebind()).rejects.toThrow('rejected');
  expect(f.product.mock.calls.at(-1)?.slice(0, 2)).toEqual(['thread_delegation.undelegate', { worker_id: f.worker_id, reason: 'rebind_failed' }]);
  await f.end('failed');
  expect(f.terminated).not.toHaveBeenCalled();
  await expect(f.tool('thread_reply')).rejects.toThrow();
  await f.rebind();
  await f.end('failed');
  expect(f.terminated).toHaveBeenCalledTimes(1);
  expect(f.terminated).toHaveBeenCalledWith(expect.objectContaining({ workerId: f.worker_id, threadTarget: canonical, state: 'failed' }));
  expect(f.callback).toHaveBeenCalledTimes(1);
});

it.each(['stop', 'undelegate', 'pa-stop'])('revokes a rebound thread once via %s', async action => {
  const f = await setup();
  await f.handback();
  await f.end();
  await f.rebind();
  f.product.mockClear();
  if (action === 'pa-stop') await f.workers.stopThread(String(f.worker_id));
  else await f.delegate({ action, worker_id: f.worker_id });
  expect(f.product.mock.calls.map(([method]) => method)).toEqual(action === 'pa-stop' ? [] : ['thread_delegation.undelegate']);
  expect(f.driver.stop).toHaveBeenCalledTimes(action === 'undelegate' ? 0 : 1);
  await expect(f.tool('thread_reply')).rejects.toThrow();
  expect(await f.workers.deliverThread({ workerId: String(f.worker_id), threadTarget: canonical, text: 'late' })).toMatchObject({ delivered: false });
  expect(f.terminated).not.toHaveBeenCalled();
});
