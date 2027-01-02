import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, RuntimeWorkCatalog, RuntimeWorkPage } from '@nano/product-contracts';
import { CliMainRuntime, HostEventLedger, LocalCliWorkers } from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';
import * as reportBridgeMod from '../src/drivers/report-bridge.js';
import * as cliSkillsMod from '../src/drivers/cli-skills.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function setupWorkerMocks() {
  vi.spyOn(cliSkillsMod, 'buildCliSkillContext').mockResolvedValue({ instructionsSuffix: '', addDirs: [] });
  vi.spyOn(reportBridgeMod, 'workerReportBridge').mockImplementation(async (onReport) => ({
    mcp: { command: process.execPath, args: ['--mcp'], env: {} },
    computer: undefined,
    tools: undefined,
    thread: undefined,
    close: vi.fn(async () => {}),
    // Expose report hook for assertions via test harness closure when needed.
    _onReport: onReport,
  } as unknown as Awaited<ReturnType<typeof reportBridgeMod.workerReportBridge>>));

  const drivers: Array<{
    options: driversMod.CliWorkerOptions;
    ended: boolean;
    sendCalls: string[];
    closeCalls: number;
  }> = [];
  vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
    const state = { options, ended: false, sendCalls: [] as string[], closeCalls: 0 };
    drivers.push(state);
    return {
      get ended() {
        return state.ended;
      },
      sessionId: options.sessionId ?? `cli-sess-${drivers.length}`,
      send: async (prompt: string) => {
        state.sendCalls.push(prompt);
        return `turn-${state.sendCalls.length}`;
      },
      stop: async () => {},
      close: async () => {
        state.closeCalls += 1;
        state.ended = true;
      },
    };
  });
  return { drivers };
}

it.each(['codex', 'acp:demo'] as const)('inspects %s activity without replay, including after SQLite reopen', async runtime => {
  const { drivers } = setupWorkerMocks();
  const home = makeTempDir('nano-worker-read-');
  const secret = 'opaque-acp-value-438';
  const redact = (s: string) => s.replaceAll(secret, '[redacted]');
  const cfg: AgentConfiguration = {
    agentId: 'parent', agentHome: home, workspace: home, mainRuntime: 'codex', provider: 'codex',
    model: 'original', revision: 'one', mode: 'global', workerRuntimes: [runtime],
  };
  let ledger = new HostEventLedger(home);
  const open = (rootSessionId = 'root') => new LocalCliWorkers({
    ledger, rootSessionId, agentId: cfg.agentId, getConfig: () => cfg,
    onWorkChanged: vi.fn(), onProductCall: async () => ({}), onWorkerCallback: vi.fn(),
    onThreadTerminated: vi.fn(), redact,
    resolveAcpLaunch: () => ({ id: 'acp:demo', display_name: 'Demo', command: 'demo', args: [], env: { KEY: secret } }),
  });
  let workers = open();
  try {
    expect(await workers.read({ action: 'list' })).toEqual({ workers: [] });
    const result = await workers.delegate(
      { action: 'start', runtime, label: 'audit', prompt: 'check invoice' }, 'start', new AbortController().signal,
    );
    const worker_id = String(result.worker_id);
    const options = drivers[0]!.options;
    const read = (args = {}) => workers.read({ action: 'read', worker_id, ...args });
    const summary = () => workers.read({ action: 'summary', worker_id });
    const detail = (fact: Parameters<typeof options.onDetail>[1]['fact']) =>
      options.onDetail('external', { turnId: 'one', fact });
    await detail({ type: 'turn_started', payload: {} });
    await detail({ type: 'message', payload: { role: 'user', text: 'injected header' } });
    await detail({ type: 'message', payload: { role: 'assistant', reasoning_content: 'private-thought' } });
    await detail({ type: 'tool_start', payload: { call_id: 'tool', tool_name: 'shell', arguments: { command: '"C:/long shell/pwsh.exe" -NoProfile -Command check' } } });
    expect(await summary()).toMatchObject({ recent_activity: [{ status: 'running', summary: 'check' }] });
    expect(await workers.read({ action: 'list', status: 'active' })).toMatchObject({ workers: [{ worker_id }] });
    const content = [{ type: 'text', text: secret + ' token=123456789 ' + 'x'.repeat(3000) + ' CODE-91' },
      { type: 'image', data: 'private-image' }];
    await detail({ type: 'tool_end', payload: {
      call_id: 'tool', tool_name: 'shell', is_error: true, presentation: { detail: { content } },
    } });
    await options.onReport('progress', 'looking');
    await options.onEnd('one', 'failed', 'check failed', 31);
    await workers.closeAll();
    ledger.close();
    cfg.model = 'changed';
    ledger = new HostEventLedger(home);
    workers = open();
    const status = await summary();
    expect(status).toMatchObject({
      runtime, state: 'failed', turn_count: 1, total_tokens: 31, latest_report: 'looking', latest_error: 'check failed',
      recent_activity: [{ status: 'error', tool_name: 'shell', summary: 'check' }, { status: 'error', tool_name: 'system' }],
      ...(runtime === 'acp:demo' ? { runtime_display_name: 'Demo' } : {}),
    });
    expect(status.model).toBe(result.model);
    expect(await workers.read({ action: 'list', status: 'active' })).toEqual({ workers: [] });
    expect(await read()).toMatchObject({ items: [
      { role: 'parent', text: 'check invoice' }, { role: 'worker', via: 'report' }, { kind: 'system' },
    ] });
    const activity = await read({ view: 'activity', limit: 3 });
    expect(activity).toMatchObject({ items: [{ status: 'error', redacted: true, truncated: true }, {}, {}] });
    const [tool] = activity.items as Array<{ item_id: string; next_text_offset: number }>;
    const tail = await read({ item_id: tool!.item_id, text_offset: tool!.next_text_offset });
    expect(tail.text).toContain('CODE-91');
    const older = await read({ view: 'activity', cursor: activity.next_cursor });
    expect(older).toMatchObject({ items: [{ role: 'parent' }] });
    expect(older).not.toHaveProperty('next_cursor');
    expect(JSON.stringify([status, activity, older, tail, ledger.cliWorkers.readHistory(worker_id)]))
      .not.toMatch(/private-|opaque-acp|123456789|injected header/);
    await expect(read({ cursor: activity.next_cursor })).rejects.toThrow(/cursor/);
    await expect(read({ item_id: tool!.item_id, limit: 1 })).rejects.toThrow(/item_id/);
    await expect(read({ view: 'unsupported' })).rejects.toThrow();
    await expect(workers.read({ view: 'activity', worker_id })).rejects.toThrow();
    const other = open('other');
    for (const action of ['summary', 'read', undefined]) {
      await expect(other.read(action ? { worker_id, action } : { worker_id })).rejects.toThrow(/not found/);
    }
    expect(await other.read({ action: 'list' })).toEqual({ workers: [] });
    expect(drivers).toHaveLength(1);
    expect(drivers[0]!.sendCalls).toEqual(['check invoice']);
    await workers.delegate({ action: 'send', worker_id, prompt: 'confirm' }, 'again', new AbortController().signal);
    const next = drivers.at(-1)!.options;
    await next.onDetail('again', { turnId: 'two', fact: { type: 'turn_started', payload: {} } });
    await next.onReport('reply', 'confirmed');
    await next.onEnd('two', 'completed', 'transport completed', null);
    expect(await summary()).toMatchObject({ latest_report: 'confirmed', turn_count: 2, tokens_partial: true });
    const latest = await read({ limit: 2 });
    expect(latest).toMatchObject({ items: [{ role: 'parent', text: 'confirm' }, { role: 'worker', text: 'confirmed' }] });
    ledger.cliWorkers.appendHistory(worker_id, {
      kind: 'message', role: 'worker', dedupeKey: 'large', time: Date.now(), text: 'a'.repeat(20_000),
    });
    const last = await read({ limit: 1 });
    expect(last).toMatchObject({ items: [{ truncated: true, storage_truncated: true, total_chars: 16_000 }] });
    const [{ item_id }] = last.items as Array<{ item_id: string }>;
    const end = await read({ item_id, text_offset: 15_950 });
    expect(end).toMatchObject({ storage_truncated: true, text: expect.stringContaining('storage limit') });
    expect(end).not.toHaveProperty('next_text_offset');
  } finally {
    await workers.closeAll();
    ledger.close();
  }
});

it('distinguishes thread participants and fallback notices from the parent assignment', async () => {
  setupWorkerMocks();
  const home = makeTempDir('nano-worker-sources-');
  const ledger = new HostEventLedger(home);
  const workers = new LocalCliWorkers({
    ledger, rootSessionId: 'root', agentId: 'agent',
    getConfig: () => ({ agentId: 'agent', agentHome: home, workspace: home, mainRuntime: 'codex',
      provider: 'codex', revision: 'one', model: 'original', mode: 'global', workerRuntimes: ['codex'] }),
    onWorkChanged: vi.fn(), onWorkerCallback: vi.fn(), onThreadTerminated: vi.fn(),
    onProductCall: async () => ({ ok: true, thread_target: 'chat:one', canonical_thread_target: 'canonical' }),
  });
  try {
    const { worker_id } = await workers.delegate(
      { action: 'start', thread_target: 'chat:one', prompt: 'handle' }, 'start', new AbortController().signal,
    );
    const target = { workerId: String(worker_id), threadTarget: 'canonical' };
    await workers.deliverThread({ ...target, text: 'follow-up' });
    await workers.deliverThread({ ...target, text: 'late', mode: 'fallback_notice' });
    const { items } = await workers.read({ action: 'read', worker_id });
    expect(items).toMatchObject([
      { role: 'parent', text: 'handle' }, { kind: 'message', text: '[Thread message]\nfollow-up' },
      { kind: 'system', text: 'late' },
    ]);
    expect((items as Array<{ role?: string }>).filter(item => item.role === 'parent')).toHaveLength(1);
    expect(await workers.read({ action: 'summary', worker_id })).toMatchObject({ delegated_thread: { target: 'chat:one' } });
  } finally {
    await workers.closeAll();
    ledger.close();
  }
});

describe('CLI worker SQLite persistence, hot-Map eviction, pagination, and cold-restart playback (R2-P13)', () => {
  it('persists 120 completed workers to SQLite, evicts hot Map on closeIdle, supports send resume, and paginates children/events with 0-based throughSeq', async () => {
    const { drivers } = setupWorkerMocks();
    const home = makeTempDir('nano-worker-persist-');
    const ledger = new HostEventLedger(home);
    const rootSessionId = 'root-persist-1';
    const agentId = 'agent-persist';
    let clockMs = 1_700_000_000_000;

    const cfg: AgentConfiguration = {
      agentId,
      agentHome: home,
      workspace: home,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      revision: 'r1',
      mode: 'global',
      workerRuntimes: ['codex'],
    };

    const workers = new LocalCliWorkers({
      agentId,
      rootSessionId,
      getConfig: () => cfg,
      ledger,
      onWorkChanged: vi.fn(),
      onProductCall: async () => ({ ok: true }),
      onWorkerCallback: vi.fn(),
      onThreadTerminated: vi.fn(),
      warmPoolPolicy: { maxWarmIdle: 4, backgroundIdleMs: 60_000 },
      nowMs: () => ++clockMs,
    });

    const workerIds: string[] = [];
    const totalWorkers = 120;
    const heavyEventCount = 450;

    try {
      for (let i = 0; i < totalWorkers; i += 1) {
        const started = await workers.delegate(
          { action: 'start', runtime: 'codex', label: `worker-${i}`, prompt: `task ${i}` },
          `call-${i}`,
          new AbortController().signal,
        );
        const wid = String(started.worker_id);
        workerIds.push(wid);
        const drv = drivers[drivers.length - 1]!;

        // Worker 0 emits 450 events + 3 reports; Worker 1 emits 0 events (tests throughSeq = -1); others emit 2 events + 1 report.
        await drv.options.onDetail(`d-start-${i}`, { turnId: `t-${i}-1`, fact: { type: 'turn_started', payload: {} } });
        // Duplicate turn_started must be deduplicated in cli_worker_turns.
        await drv.options.onDetail(`d-dup-${i}`, { turnId: `t-${i}-1`, fact: { type: 'turn_started', payload: {} } });

        if (i === 0) {
          for (let e = 0; e < heavyEventCount; e += 1) {
            await drv.options.onDetail(`d-${e}`, {
              turnId: `t-0-1`,
              fact: { type: 'message', payload: { role: 'assistant', text: `heavy-event-${e}` } },
            });
          }
          for (let r = 0; r < 3; r += 1) {
            await drv.options.onReport(`rep-0-${r}`, `milestone ${r}`);
          }
        } else if (i >= 2) {
          await drv.options.onDetail(`d-m1-${i}`, {
            turnId: `t-${i}-1`,
            fact: { type: 'message', payload: { role: 'assistant', text: `msg-a-${i}` } },
          });
          await drv.options.onDetail(`d-m2-${i}`, {
            turnId: `t-${i}-1`,
            fact: { type: 'message', payload: { role: 'assistant', text: `msg-b-${i}` } },
          });
          await drv.options.onReport(`rep-${i}`, `progress ${i}`);
        }

        // Verify hot handles do NOT retain events[] or reports[] in V8 RAM when SQLite-backed.
        const internalMap = (workers as unknown as {
          workers: Map<string, { events: unknown[]; reports: unknown[] }>;
        }).workers;
        const hot = internalMap.get(wid);
        expect(hot?.events).toHaveLength(0);
        expect(hot?.reports).toHaveLength(0);

        await drv.options.onEnd(`t-${i}-1`, 'completed', `summary-${i}`, 10);
      }

      // Close idle warm processes and verify ALL 120 completed workers are evicted from the hot Map.
      await workers.closeIdle();
      const hotMap = (workers as unknown as { workers: Map<string, unknown> }).workers;
      expect(hotMap.size).toBe(0);

      // Zero pollution of foreground sessions/events tables (Dreaming isolation).
      expect(ledger.headSeq(rootSessionId)).toBe(-1);
      expect(ledger.listSessionsForAgent(agentId)).toEqual([]);

      // read_worker works after eviction without re-populating hot Map.
      const listRes = (await workers.read({})) as { workers: Array<Record<string, unknown>> };
      expect(listRes.workers).toHaveLength(totalWorkers);
      const page = await workers.read({ action: 'list', status: 'terminal', limit: 2 });
      const next = await workers.read({ action: 'list', status: 'terminal', limit: 2, cursor: page.next_cursor });
      const ids = (value: Record<string, unknown>) => (value.workers as Array<{ worker_id: string }>).map(w => w.worker_id);
      expect(new Set([...ids(page), ...ids(next)]).size).toBe(4);
      expect(page.workers).toHaveLength(2);
      expect(next.workers).toHaveLength(2);
      expect(listRes.workers[0]).toMatchObject({
        worker_id: workerIds[0],
        label: 'worker-0',
        state: 'completed',
        summary: 'summary-0',
        reports_count: 3,
      });
      const detailRes = (await workers.read({ worker_id: workerIds[0] })) as {
        worker_id: string;
        summary: string;
        reports: Array<{ id: string; text: string }>;
      };
      expect(detailRes.summary).toBe('summary-0');
      expect(detailRes.reports.map(r => r.text)).toEqual(['milestone 0', 'milestone 1', 'milestone 2']);
      expect(hotMap.size).toBe(0);

      // session.work.children keyset pagination (default 100 per page -> 100 + 20) & exact 0-based throughSeq.
      const page1 = workers.listWorkChildren();
      expect(page1.children).toHaveLength(100);
      expect(page1.next).toBe(workerIds[99]);
      expect(page1.children[0]).toMatchObject({ id: workerIds[0], throughSeq: heavyEventCount - 1 });
      expect(page1.children[1]).toMatchObject({ id: workerIds[1], throughSeq: -1 });
      expect(page1.children[2]).toMatchObject({ id: workerIds[2], throughSeq: 1 });

      const page2 = workers.listWorkChildren(page1.next);
      expect(page2.children).toHaveLength(20);
      expect(page2.next).toBeUndefined();
      expect(page2.children.at(-1)?.id).toBe(workerIds[totalWorkers - 1]);

      // session.work.child pagination across 450 events (200 + 200 + 50).
      const collectedSeqs: number[] = [];
      let afterSeq = -1;
      let pages = 0;
      let more = true;
      while (more) {
        const p = workers.workChildPage(workerIds[0]!, afterSeq);
        pages += 1;
        collectedSeqs.push(...p.events.map(e => e.seq));
        if (p.events.length > 0) expect(p.throughSeq).toBe(p.events.at(-1)!.seq);
        afterSeq = p.throughSeq;
        more = p.more;
      }
      expect(pages).toBe(3);
      expect(collectedSeqs).toHaveLength(heavyEventCount);
      expect(collectedSeqs[0]).toBe(0);
      expect(collectedSeqs.at(-1)).toBe(heavyEventCount - 1);
      // Matches catalog throughSeq exactly so GlobalAgent short-circuits!
      expect(afterSeq).toBe(page1.children[0]!.throughSeq);

      // Hydrating an evicted worker on delegate(action='send') resumes its durable cliSessionId.
      const resumed = await workers.delegate(
        { action: 'send', worker_id: workerIds[0], prompt: 'follow up after eviction' },
        'call-resume',
        new AbortController().signal,
      );
      expect(resumed).toMatchObject({ worker_id: workerIds[0], state: 'running' });
      const resumedDriver = drivers.at(-1)!;
      expect(resumedDriver.options.sessionId).toBe('cli-sess-1');
      await resumedDriver.options.onDetail('d-t2', { turnId: 't-0-2', fact: { type: 'turn_started', payload: {} } });
      await resumedDriver.options.onDetail('d-t2-msg', {
        turnId: 't-0-2',
        fact: { type: 'message', payload: { role: 'assistant', text: 'resumed-msg' } },
      });
      await resumedDriver.options.onEnd('t-0-2', 'completed', 'summary-0-v2', 15);
      await workers.closeIdle();
      expect(hotMap.size).toBe(0);
      expect(ledger.cliWorkers.getWorker(workerIds[0]!)).toMatchObject({
        launchedTurnsCount: 2,
        headSeq: heavyEventCount,
        lastSummary: 'summary-0-v2',
        settledTokens: 25,
      });
    } finally {
      await workers.closeAll();
      ledger.close();
    }

    // Cold restart: new CliMainRuntime without calling session.ensure or constructing slot.workers
    // can still paginate session.work.children, resolve session.work.targets past page 1, and replay session.work.child.
    const runtime = new CliMainRuntime({ agents: [cfg] });
    try {
      const cat1 = (await runtime.request('session.work.children', {
        sessionId: rootSessionId,
      })) as RuntimeWorkCatalog;
      expect(cat1.children).toHaveLength(100);
      expect(cat1.next).toBe(workerIds[99]);
      expect(cat1.children[0]).toMatchObject({ id: workerIds[0], throughSeq: heavyEventCount });

      const cat2 = (await runtime.request('session.work.children', {
        sessionId: rootSessionId,
        afterId: cat1.next,
      })) as RuntimeWorkCatalog;
      expect(cat2.children).toHaveLength(20);
      expect(cat2.next).toBeUndefined();

      const targetLate = (await runtime.request('session.work.targets', {
        sessionId: rootSessionId,
        childId: workerIds[totalWorkers - 1],
      })) as RuntimeWorkCatalog;
      expect(targetLate.children).toHaveLength(1);
      expect(targetLate.children[0]?.id).toBe(workerIds[totalWorkers - 1]);

      const tailPage = (await runtime.request('session.work.child', {
        sessionId: rootSessionId,
        childId: workerIds[0],
        afterSeq: 399,
      })) as RuntimeWorkPage;
      expect(tailPage.more).toBe(false);
      expect(tailPage.events).toHaveLength(51);
      expect(tailPage.throughSeq).toBe(heavyEventCount);
      expect(JSON.stringify(tailPage.events.at(-1))).toContain('resumed-msg');
    } finally {
      await runtime.shutdown();
    }
  });
});
