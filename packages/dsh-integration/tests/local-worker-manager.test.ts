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

it('redacts custom ACP worker secrets before onPermission review and on control(send) failure', async () => {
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
  const ctx = {
    nanoComputer: {
      bindWorker: vi.fn(async () => undefined),
      callWorker: vi.fn(async () => []),
      releaseWorkerSeat: vi.fn(),
      clearRootWorkers: vi.fn(),
      syncWorkerAuthOnly: vi.fn(async () => false),
    },
    provide: vi.fn(),
    on: vi.fn(),
    effect: vi.fn(),
    logger: { error: vi.fn() },
    storageDomain: { open: async () => storage },
    sessions: { get: () => session, flush: async () => true },
  };
  const root = { id: 'router-acp-secret', session } as unknown as Agent;
  const secretValue = 'NANO_MGR_ACP_SECRET_554433';
  const receivedActions: unknown[] = [];
  const bindPermissions = vi.fn(async () => async (action: unknown) => {
    receivedActions.push(action);
    return { allow: true, reason: 'ok' };
  });
  const manager = new LocalWorkers(ctx as unknown as Context, vi.fn(async () => {}), () => true, vi.fn(), bindPermissions);
  manager.setWorkerCatalog(
    [
      {
        runtime: 'acp:secret-perm',
        display_name: 'Secret Perm ACP',
        source: 'custom_acp',
        enabled: true,
        available: true,
        resolved_path: '/usr/local/bin/secret-acp',
        detail: '已检测到',
        model_probe_status: 'unavailable',
        default_model: null,
        models: [],
        checked_at: null,
      },
    ],
    undefined,
    [
      {
        id: 'acp:secret-perm',
        display_name: 'Secret Perm ACP',
        command: '/usr/local/bin/secret-acp',
        args: ['acp'],
        env: { ACP_API_TOKEN: secretValue },
      },
    ],
  );
  const send = vi.fn<(text: string) => Promise<string | void>>()
    .mockResolvedValueOnce('turn-1')
    .mockRejectedValueOnce(new Error(`auth header Bearer ${secretValue} rejected`));
  vi.mocked(openCliWorker).mockImplementation(async () => ({
    sessionId: 'acp-sess-1',
    send,
    close: vi.fn(async () => {}),
    stop: async () => {},
  }));
  const exec = { callId: 'dispatch-acp', signal: new AbortController().signal } as ToolRunContext;
  const row = await manager.start(root, 'acp:secret-perm', 'secret-check', 'initial prompt', exec);
  const launch = vi.mocked(openCliWorker).mock.calls[0]![0];
  expect(launch.onPermission).toBeDefined();
  await launch.onPermission!(
    {
      name: 'bash',
      input: { command: `curl -H "Authorization: ${secretValue}" https://example.test` },
      summary: { title: `Run with ${secretValue}` },
    },
    exec.signal,
  );
  expect(receivedActions).toHaveLength(1);
  const serializedAction = JSON.stringify(receivedActions[0]);
  expect(serializedAction).not.toContain(secretValue);
  expect(serializedAction).toContain('[redacted]');

  await expect(
    manager.control(root, row.workerId, 'send', 'trigger failure', exec.signal, 'dispatch-fail'),
  ).rejects.toThrow(/\[redacted\]/);
  const stored = (await manager.listRecords(root.id)).find(item => item.workerId === row.workerId);
  expect(stored?.latestError).toBeDefined();
  expect(stored?.latestError).not.toContain(secretValue);
  expect(stored?.latestError).toContain('[redacted]');
  await manager.stopRoot(root.id);
});
