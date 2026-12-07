import { cliWorkerRuntimes } from '@nano/product-contracts';
import { expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { LocalWorkers } from '../src/local-workers/manager.js';
import { openCliWorker } from '../src/local-workers/drivers.js';
import { openMcp } from '../src/computer/mcp.js';

vi.mock('../src/local-workers/drivers.js', () => ({ openCliWorker: vi.fn() }));

it.each(cliWorkerRuntimes)('%s binds follow-ups to the original session and replays a result once', async (runtime) => {
  vi.mocked(openCliWorker).mockClear();
  const domain = new Map<string, Map<string, unknown>>();
  const storage = {
    table: (name: string) => {
      let rows = domain.get(name);
      if (!rows) domain.set(name, (rows = new Map()));
      return {
        get: rows.get.bind(rows),
        put: rows.set.bind(rows),
        delete: rows.delete.bind(rows),
        entries: () => rows.entries(),
      };
    },
    close: vi.fn(),
  };
  const session = { header: { cwd: process.cwd() }, append: vi.fn() };
  const revoke = vi.fn();
  const bindWorker = vi.fn<(...args: unknown[]) => Promise<(() => void) | undefined>>()
    .mockResolvedValueOnce(revoke)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(revoke);
  const callWorker = vi.fn(async () => [{type:'text' as const,text:'fixture result'}]);
  const releaseWorkerSeat = vi.fn();
  const clearRootWorkers = vi.fn();
  const syncWorkerAuthOnly = vi.fn(async () => false);
  const ctx = {
    nanoComputer: {bindWorker, callWorker, releaseWorkerSeat, clearRootWorkers, syncWorkerAuthOnly},
    provide: vi.fn(),
    on: vi.fn(),
    effect: vi.fn(),
    logger: { error: vi.fn() },
    storageDomain: { open: async () => storage },
    sessions: { get: () => session, flush: async () => true },
  };
  const root = { id: 'router', session } as unknown as Agent;
  const other = { id: 'other', session } as unknown as Agent;
  const accepted: string[] = [];
  let online = false;
  const report = vi.fn(async (_root: string, _worker: string, id: string, _text: string) => {
    if (!online) throw new Error('runtime busy');
    accepted.push(id);
  });
  const manager = new LocalWorkers(ctx as unknown as Context, report, () => true, vi.fn());
  const send = vi.fn<(text:string) => Promise<string | void>>()
    .mockResolvedValueOnce('turn-1').mockResolvedValueOnce('turn-2'),
    close = vi.fn(async () => {});
  vi.mocked(openCliWorker).mockImplementation(async (options) => ({
    sessionId: options.sessionId ?? 'original-session',
    send,
    close,
    stop: async () => {},
  }));
  const exec = { callId: 'dispatch', signal: new AbortController().signal } as ToolRunContext;
  const row = await manager.start(root, runtime, 'review', 'inspect A', exec);
  expect(bindWorker).toHaveBeenCalledWith(root, row.workerId, exec.signal, { preserveExisting: false });
  expect(await manager.isWorker(row.workerId)).toBe(true);
  expect(await manager.start(root, 'dsh', 'review', 'inspect A', exec)).toMatchObject({
    workerId: row.workerId,
    runtime,
  });
  expect(send.mock.calls).toHaveLength(1);
  await expect(manager.control(other, row.workerId, 'send', 'replace the task', exec.signal, 'other-call')).rejects.toThrow(
    /belong/,
  );
  const launch = vi.mocked(openCliWorker).mock.calls[0]![0];
  const computer = launch.computer!;
  const client = await openMcp(computer.command, computer.args, computer.env);
  try {
    const args = {surface:'desktop',action:'status'};
    expect(await client.call('computer_use', args, exec.signal)).toEqual([{type:'text',text:'fixture result'}]);
    expect(callWorker).toHaveBeenCalledWith(root, row.workerId, args, expect.any(AbortSignal));
  } finally { await client.close(); }
  const end = {turnId:'turn-1', fact:{type:'turn_end' as const, payload:{status:'completed', usage:{total_tokens:18}}}};
  await launch.onDetail('end', end);
  await launch.onDetail('end', end);
  await expect(launch.onEnd('turn-1', 'completed', 'Which file should I inspect?')).rejects.toThrow('runtime busy');
  await expect.poll(() => close.mock.calls.length).toBe(1);
  expect(revoke).toHaveBeenCalledTimes(1);
  online = true;
  const bindPermissions = vi.fn(async () => undefined);
  const restored = new LocalWorkers(ctx as unknown as Context, report, () => true, vi.fn(), bindPermissions);
  const turns=(await restored.workPage(root.id)).page.filter(update=>update.detail);
  expect(turns.map(update=>update.detail)).toEqual([end]);
  await restored.confirmWork(root.id,turns);
  await restored.flushReports(root.id);
  await restored.flushReports(root.id);
  expect(accepted).toEqual(['end:turn-1']);
  expect(report.mock.calls.at(-1)).toEqual([root.id, row.workerId, 'end:turn-1',
    expect.stringContaining('This turn ended. The worker will do no further work unless you send it more.\nWhich file should I inspect?')]);
  await restored.control(root, row.workerId, 'send', 'inspect B', exec.signal, 'new-dispatch');
  expect(bindPermissions).toHaveBeenCalledWith(root, expect.objectContaining({workerId:row.workerId}), 'inspect B', 'new-dispatch');
  expect(vi.mocked(openCliWorker).mock.calls.at(-1)![0]).toMatchObject({
    runtime,
    sessionId: 'original-session',
  });
  expect(vi.mocked(openCliWorker).mock.calls.at(-1)![0].computer).toBeUndefined();
  expect(bindWorker).toHaveBeenCalledTimes(2);
  expect(bindWorker).toHaveBeenLastCalledWith(root, row.workerId, exec.signal, { preserveExisting: true });
  expect(send).toHaveBeenLastCalledWith('inspect B');
  expect((await restored.workPage(root.id)).page.flatMap(update => update.launch ?? [])).toEqual([
    {callId:'dispatch',turnId:'turn-1'}, {callId:'new-dispatch',turnId:'turn-2'},
  ]);
  await restored.stopRoot(root.id);
  expect(clearRootWorkers).toHaveBeenCalledWith(root.id);
  await restored.control(root, row.workerId, 'send', 'inspect C with computer', exec.signal, 'computer-followup');
  expect(bindWorker).toHaveBeenCalledTimes(3);
  expect(bindWorker).toHaveBeenLastCalledWith(root, row.workerId, exec.signal, { preserveExisting: true });
  expect(vi.mocked(openCliWorker).mock.calls.at(-1)![0].computer).toBeDefined();
  await restored.stopRoot(root.id);
});
