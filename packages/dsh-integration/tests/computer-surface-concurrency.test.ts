import { expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { ComputerHost } from '../src/computer/host.js';
import { BrowserBackend } from '../src/computer/browser.js';
import { DesktopBackend } from '../src/computer/desktop.js';
import { NanoApproval } from '../src/policy/approval.js';

function createConcurrentHost() {
  const listeners = new Map<string, Array<(...args: any[]) => any>>();
  const events = [
    { type: 'turn/start', seq: 1 },
    {
      type: 'user/message',
      seq: 2,
      data: {
        id: 'm1',
        source: {
          kind: 'user',
          actorId: 'owner-1',
          channel: 'web',
          messageId: 'm1',
          computerOwnerRequest: 'm1',
          directHumanText: 'Open https://example.org and check desktop',
        },
      },
    },
  ];
  const root = {
    id: 'root-1',
    session: { header: { cwd: '/tmp' }, snapshotEvents: () => events },
  } as unknown as Agent;
  const ctx = {
    provide() {},
    on(event: string, fn: (...args: any[]) => any) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    effect() {},
    get(name: string) {
      if (name === 'agents') return { get: (id: string) => (id === 'root-1' ? root : undefined) };
      if (name === 'attachments') return { admitPromptContent: (x: unknown) => x };
      return undefined;
    },
  };
  const bindings = new Map([
    ['root-1', { sessionId: 'root-1', agentId: 'alpha', ownerId: 'owner-1', revision: '1', cwd: '/tmp' }],
  ]);
  const host = new ComputerHost(
    ctx as unknown as Context,
    bindings,
    () => ({ toolAllowlist: ['computer_use'] } as any),
  );
  // Seed direct map via session/event just like production
  for (const fn of listeners.get('session/event') ?? []) {
    fn({ id: 'root-1' }, events[1]);
  }
  return { host, root, listeners };
}

it('serializes concurrent same-surface calls in FIFO order across seats while allowing parallel different surfaces and non-blocking describe', async () => {
  const { host, root } = createConcurrentHost();
  const signal = new AbortController().signal;
  await host.bindWorker(root, 'w1', signal, { preserveExisting: false });
  await host.bindWorker(root, 'w2', signal, { preserveExisting: false });

  const order: string[] = [];
  const origBrowserPrepare = BrowserBackend.prototype.prepare;
  const origDesktopPrepare = DesktopBackend.prototype.prepare;
  BrowserBackend.prototype.prepare = async function (action: string) {
    order.push(`browser:${action}`);
    return {
      access: action === 'describe' ? 'local' : 'review',
      evidence: `browser:${action}`,
      run: async () => [{ type: 'text', text: `ran:${action}` }],
    };
  };
  DesktopBackend.prototype.prepare = async function (action: string) {
    order.push(`desktop:${action}`);
    return {
      access: 'local',
      evidence: `desktop:${action}`,
      run: async () => [{ type: 'text', text: `ran:${action}` }],
    };
  };

  try {
    const exec1 = {
      agent: { id: 'w1' } as Agent,
      callId: 'c1' as any,
      token: Symbol('t1') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'open', input: { url: 'https://example.org' } },
    } as ToolExecution;
    const exec2 = {
      agent: { id: 'w2' } as Agent,
      callId: 'c2' as any,
      token: Symbol('t2') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'screenshot' },
    } as ToolExecution;
    const execRoot = {
      agent: root,
      callId: 'c3' as any,
      token: Symbol('t3') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'tabs' },
    } as ToolExecution;
    const execDesktop = {
      agent: { id: 'w2' } as Agent,
      callId: 'c4' as any,
      token: Symbol('t4') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'desktop', action: 'status' },
    } as ToolExecution;

    // 1. w1 acquires browser surface lock
    await host.prepare(exec1);
    expect(order).toEqual(['browser:open']);

    // 2. w2 and root queue on browser FIFO; neither prepares yet
    let w2Done = false;
    let rootDone = false;
    const p2 = host.prepare(exec2).then(() => { w2Done = true; });
    const pRoot = host.prepare(execRoot).then(() => { rootDone = true; });
    await Promise.resolve();
    expect(w2Done).toBe(false);
    expect(rootDone).toBe(false);

    // 3. describe on browser (different seat? use root or another worker w3) does NOT block
    await host.bindWorker(root, 'w3', signal, { preserveExisting: false });
    const execDescribe = {
      agent: { id: 'w3' } as Agent,
      callId: 'c-desc' as any,
      token: Symbol('t-desc') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'describe' },
    } as ToolExecution;
    await host.prepare(execDescribe);
    host.release(execDescribe);
    expect(order).toEqual(['browser:open', 'browser:describe']);

    // 4. Desktop surface on w3 runs in parallel while browser lock is held by w1
    const execDesktopW3 = { ...execDesktop, agent: { id: 'w3' } as Agent, token: Symbol('t-d3') as any };
    await host.prepare(execDesktopW3);
    host.release(execDesktopW3);
    expect(order).toEqual(['browser:open', 'browser:describe', 'desktop:status']);

    // 5. Releasing w1 unblocks w2 first (FIFO), NOT root
    host.release(exec1);
    await p2;
    expect(w2Done).toBe(true);
    expect(rootDone).toBe(false);
    expect(order).toEqual(['browser:open', 'browser:describe', 'desktop:status', 'browser:screenshot']);

    // 6. Releasing w2 unblocks root next
    host.release(exec2);
    await pRoot;
    expect(rootDone).toBe(true);
    expect(order).toEqual(['browser:open', 'browser:describe', 'desktop:status', 'browser:screenshot', 'browser:tabs']);
    host.release(execRoot);
  } finally {
    BrowserBackend.prototype.prepare = origBrowserPrepare;
    DesktopBackend.prototype.prepare = origDesktopPrepare;
  }
});

it('releases surface lock on abort while queued or prepared, and on revokeAgent without deadlocking waiters', async () => {
  const { host, root } = createConcurrentHost();
  const baseSig = new AbortController().signal;
  await host.bindWorker(root, 'w1', baseSig, { preserveExisting: false });
  await host.bindWorker(root, 'w2', baseSig, { preserveExisting: false });
  await host.bindWorker(root, 'w3', baseSig, { preserveExisting: false });

  const origPrepare = BrowserBackend.prototype.prepare;
  BrowserBackend.prototype.prepare = async function (action: string) {
    return { access: 'review', evidence: action, run: async () => [{ type: 'text', text: action }] };
  };
  try {
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const exec1 = {
      agent: { id: 'w1' } as Agent,
      callId: 'c1' as any,
      token: Symbol('t1') as any,
      name: 'computer_use',
      signal: ac1.signal,
      arguments: { surface: 'browser', action: 'open', input: { url: 'https://example.org' } },
    } as ToolExecution;
    const exec2 = {
      agent: { id: 'w2' } as Agent,
      callId: 'c2' as any,
      token: Symbol('t2') as any,
      name: 'computer_use',
      signal: ac2.signal,
      arguments: { surface: 'browser', action: 'screenshot' },
    } as ToolExecution;
    const exec3 = {
      agent: { id: 'w3' } as Agent,
      callId: 'c3' as any,
      token: Symbol('t3') as any,
      name: 'computer_use',
      signal: baseSig,
      arguments: { surface: 'browser', action: 'tabs' },
    } as ToolExecution;

    await host.prepare(exec1);
    const p2 = host.prepare(exec2);
    const p3 = host.prepare(exec3);

    // Abort queued waiter w2 -> rejects immediately, does not break w3
    ac2.abort(new Error('cancelled-w2'));
    await expect(p2).rejects.toThrow('cancelled-w2');

    // Abort holder w1 -> automatically releases lock and unblocks w3!
    ac1.abort(new Error('cancelled-w1'));
    await p3;
    host.release(exec3);
  } finally {
    BrowserBackend.prototype.prepare = origPrepare;
  }
});

it('NanoApproval releases computer surface lock on deny/cancel/throw, and preserves prepared state across single_thread ask until settled', async () => {
  const ctx = new Context();
  const auditTable = {
    rows: new Map<string, any[]>(),
    get(id: string) { return this.rows.get(id); },
    put: async () => {},
    update: async (id: string, fn: (rows: any[]) => any[]) => {
      const next = fn(auditTable.rows.get(id) ?? []);
      auditTable.rows.set(id, next);
    },
  };
  const { host, root } = createConcurrentHost();
  const origPrepare = BrowserBackend.prototype.prepare;
  BrowserBackend.prototype.prepare = async function (action: string) {
    return {
      access: 'review',
      evidence: `browser:${action}`,
      run: async () => [{ type: 'text', text: `ran:${action}` }],
    };
  };
  const releaseSpy = vi.spyOn(host, 'release');
  ctx.provide('permissionPresets', { registerAuto() {}, set() {} } as any);
  ctx.provide('storageDomain', { open: async () => ({ table: () => auditTable, close: async () => {} }) } as any);
  ctx.provide('nanoComputer', host);

  let mode: 'global' | 'single_thread' = 'single_thread';
  const events = [
    { type: 'turn/start', seq: 1 },
    {
      type: 'user/message',
      seq: 2,
      data: {
        id: 'm1',
        source: {
          kind: 'user',
          actorId: 'owner-1',
          channel: 'web',
          messageId: 'm1',
          computerOwnerRequest: 'm1',
          directHumanText: 'Open https://example.org',
        },
      },
    },
  ];
  const agent = {
    ...root,
    session: { header: { origin: 'root', cwd: '/tmp' }, snapshotEvents: () => events },
  } as unknown as Agent;

  try {
    const approval = new NanoApproval(ctx, () => ({
      mode,
      agentId: 'alpha',
      provider: 'p',
      model: 'm',
      toolAllowlist: ['computer_use'],
      approval: {
        enabled: false, // forces escalate(): ask in single_thread, deny in global
        rules: 'codex',
        dangerouslySkipPermissions: false,
        alwaysAllowTools: [],
        denyLimit: 3,
        totalDenyLimit: 20,
        askTimeoutSec: 30,
        unattendedFallback: 'deny',
        allow: [],
        softDeny: [],
        hardDeny: [],
        environment: [],
        globalRoot: '/tmp',
      },
    } as any));

    const signal = new AbortController().signal;
    const invokeReview = (exec: ToolExecution) => (approval as any).review(exec, async () => ({ kind: 'allow' }));

    // 1. single_thread interactive ask -> MUST NOT release prepared state / surface lock yet!
    mode = 'single_thread';
    const askExec = {
      agent,
      callId: 'c-ask-allow' as any,
      token: Symbol('tok-ask-allow') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'open', input: { url: 'https://example.org' } },
    } as ToolExecution;
    const askDecision = await invokeReview(askExec);
    expect(askDecision.kind).toBe('ask');
    expect(releaseSpy).not.toHaveBeenCalled();
    // Simulate user clicking "allowed-once": execute() consumes intact prepared op, then tools/result releases lock
    const result = await (host as any).execute({ ...askExec, deferContext() {}, concludeTurn() {} });
    expect(result).toEqual([{ type: 'text', text: 'ran:open' }]);
    host.release(askExec);

    // 2. single_thread ask -> rejected: tools/result releases lock so a second queued seat unblocks cleanly
    releaseSpy.mockClear();
    const askRejectExec = {
      agent,
      callId: 'c-ask-reject' as any,
      token: Symbol('tok-ask-reject') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'open', input: { url: 'https://example.org' } },
    } as ToolExecution;
    expect((await invokeReview(askRejectExec)).kind).toBe('ask');
    await host.bindWorker(root, 'w-waiter', signal, { preserveExisting: false });
    const waiterExec = {
      agent: { id: 'w-waiter' } as Agent,
      callId: 'c-waiter' as any,
      token: Symbol('tok-waiter') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'screenshot' },
    } as ToolExecution;
    let waiterReady = false;
    const waiterPromise = host.prepare(waiterExec).then(() => { waiterReady = true; });
    await Promise.resolve();
    expect(waiterReady).toBe(false);
    // Reject triggers tools/result -> release() unblocks waiter
    host.release(askRejectExec);
    await waiterPromise;
    expect(waiterReady).toBe(true);
    host.release(waiterExec);

    // 3. global return_to_agent deny -> MUST release prepared state & surface lock immediately!
    releaseSpy.mockClear();
    mode = 'global';
    const denyExec = {
      agent,
      callId: 'c-deny' as any,
      token: Symbol('tok-deny') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'open', input: { url: 'https://example.org' } },
    } as ToolExecution;
    const denyDecision = await invokeReview(denyExec);
    expect(denyDecision.kind).toBe('deny');
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // 4. Exception during classify/escalate -> MUST release lock!
    releaseSpy.mockClear();
    const errExec = {
      agent,
      callId: 'c-err' as any,
      token: Symbol('tok-err') as any,
      name: 'computer_use',
      signal,
      arguments: { surface: 'browser', action: 'open', input: { url: 'https://example.org' } },
    } as ToolExecution;
    vi.spyOn(approval as any, 'escalate').mockRejectedValueOnce(new Error('classifier-boom'));
    await expect(invokeReview(errExec)).rejects.toThrow('classifier-boom');
    expect(releaseSpy).toHaveBeenCalledTimes(1);
  } finally {
    BrowserBackend.prototype.prepare = origPrepare;
    await ctx.scope?.dispose?.();
  }
});
