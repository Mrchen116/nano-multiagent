import { execFileSync } from 'node:child_process';
import { access, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SleepInhibitor } from '@nano/cli-runtime';
import { makeDreamingWatchdogFixture, makeFakeAgentHandle } from './dreaming-timeout-watchdog-fixture.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function createSpySleepInhibitor() {
  let activeCount = 0;
  let acquireCalls = 0;
  let releaseCalls = 0;
  let disposeCalls = 0;
  const inhibitor: SleepInhibitor = {
    get activeCount() {
      return activeCount;
    },
    acquire() {
      let released = false;
      acquireCalls++;
      activeCount++;
      return () => {
        if (released) return;
        released = true;
        releaseCalls++;
        activeCount = Math.max(0, activeCount - 1);
      };
    },
    dispose() {
      disposeCalls++;
      activeCount = 0;
    },
  };
  return {
    inhibitor,
    stats: () => ({ activeCount, acquireCalls, releaseCalls, disposeCalls }),
  };
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

describe('Dreaming sleep inhibitor, publish ordering, rollback, and run directory hygiene', () => {
  it('acquires and releases the sleep inhibitor across success, error, and abort, and disposes handle before notify()', async () => {
    const sleep = createSpySleepInhibitor();
    const order: string[] = [];
    let attempt = 0;
    let sawActiveWhileRunning = false;
    let currentHandle: ReturnType<typeof makeFakeAgentHandle> | undefined;

    const f = await makeDreamingWatchdogFixture(cleanups, {
      sleepInhibitor: sleep.inhibitor,
      onNotify: () => {
        if (currentHandle && currentHandle.wasDisposed()) {
          order.push('notify-after-dispose');
        }
      },
      agentCreate: async sessionId => {
        attempt++;
        sawActiveWhileRunning = sleep.stats().activeCount === 1;
        if (attempt === 1) {
          currentHandle = makeFakeAgentHandle({ sessionId, cwd: f.workspace, completeImmediately: true });
          const origDispose = currentHandle.handle.dispose;
          currentHandle.handle.dispose = async () => {
            await origDispose();
            order.push('dispose');
          };
          return currentHandle.handle;
        }
        throw new Error('simulated model startup failure');
      },
    });
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });
    await writeFile(join(f.library.root, 'scratch.tmp'), 'dirty');

    // 1. Completed consolidate run: sleep inhibitor acquired during run and released after; handle disposed before notify().
    const ok = await f.dreaming.start(f.parent, false) as { state: string };
    expect(ok.state).toBe('completed');
    expect(sawActiveWhileRunning).toBe(true);
    expect(sleep.stats()).toMatchObject({ activeCount: 0, acquireCalls: 1, releaseCalls: 1 });
    expect(order).toEqual(['dispose', 'notify-after-dispose']);

    // 2. Failed run: sleep inhibitor still releases cleanly with zero leak.
    await writeFile(join(f.library.root, 'scratch2.tmp'), 'dirty');
    const failed = await f.dreaming.start(f.parent, false) as { state: string };
    expect(failed.state).toBe('failed');
    expect(sleep.stats()).toMatchObject({ activeCount: 0, acquireCalls: 2, releaseCalls: 2 });

    // 3. stop() disposes the sleep inhibitor.
    await f.dreaming.stop();
    expect(sleep.stats().disposeCalls).toBeGreaterThanOrEqual(1);
  });

  it('rolls back dirty and untracked memory files on abnormal turn abort, while preserving partial state on post-commit failure', async () => {
    let mode: 'abort' | 'post-commit-fail' = 'abort';
    let originalMemory = '';

    const f = await makeDreamingWatchdogFixture(cleanups, {
      sleepInhibitor: createSpySleepInhibitor().inhibitor,
      agentCreate: async sessionId => {
        const fake = makeFakeAgentHandle({
          sessionId,
          cwd: f.workspace,
          completeImmediately: mode === 'post-commit-fail',
        });
        const origFollowup = fake.handle.agent.followup;
        fake.handle.agent.followup = (msg: unknown) => {
          origFollowup(msg);
          if (mode === 'abort') {
            // Simulate mid-flight edits to tracked and untracked files before an abnormal turn termination.
            void (async () => {
              await writeFile(join(f.library.root, 'MEMORY.md'), '# Corrupted mid-flight edit\n');
              await writeFile(join(f.library.root, 'knowledge-dirty.md'), 'untracked mid-flight file');
            })();
            fake.session.append('turn/start' as never, { turn: 1 } as never);
            fake.session.append('turn/end' as never, { turn: 1, reason: { kind: 'error', message: 'stream dropped' } } as never);
          } else {
            void writeFile(join(f.library.root, 'knowledge-committed.md'), '# Valid page\n');
          }
        };
        if (mode === 'abort') {
          fake.handle.agent.whenIdle = async () => {
            await new Promise(resolve => setTimeout(resolve, 25));
          };
        }
        return fake.handle;
      },
    });
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: f.library.root, encoding: 'utf8' }).trim();
    originalMemory = await readFile(join(f.library.root, 'MEMORY.md'), 'utf8');
    // Seed a preexisting untracked file to trigger a consolidation run (not created by this batch).
    await writeFile(join(f.library.root, 'trigger.tmp'), 'seed');

    // Case 1: Abnormal turn abort rolls back mid-flight edits and removes newly created untracked files.
    const abortedResult = await f.dreaming.start(f.parent, false) as { state: string };
    expect(abortedResult.state).toBe('failed');
    expect(await readFile(join(f.library.root, 'MEMORY.md'), 'utf8')).toBe(originalMemory);
    expect(await exists(join(f.library.root, 'knowledge-dirty.md'))).toBe(false);
    // Clean trigger.tmp so repo is completely clean before testing post-commit failure.
    await rm(join(f.library.root, 'trigger.tmp'), { force: true });
    expect(git('status', '--porcelain')).toBe('');

    // Case 2: Post-completion commitPendingChanges failure preserves partial state instead of wiping saved edits.
    mode = 'post-commit-fail';
    await writeFile(join(f.library.root, 'MEMORY.md'), originalMemory + '\n');
    await writeFile(join(f.library.root, 'knowledge-pending.md'), '# Saved before commit failure\n');
    vi.spyOn(f.library, 'commitPendingChanges').mockRejectedValueOnce(new Error('git commit lock error'));
    const commitFailResult = await f.dreaming.start(f.parent, false) as { state: string };
    expect(commitFailResult.state).toBe('partial');
    expect(await exists(join(f.library.root, 'knowledge-pending.md'))).toBe(true);
  });

  it('skips creating extract manifests and prunes expired (>7d) and orphaned maintenance/dreaming directories', async () => {
    const now = Date.UTC(2027, 0, 20, 0, 0, 0);
    const eightDaysAgo = now - 8 * 86_400_000;
    const twoDaysAgo = now - 2 * 86_400_000;

    const f = await makeDreamingWatchdogFixture(cleanups, {
      nowMs: () => now,
      sleepInhibitor: createSpySleepInhibitor().inhibitor,
    });
    const dreamingRoot = join(f.library.agentHome, 'maintenance/dreaming');

    // 1. prepare() skips creating directory & manifest.json for extract runs, but writes manifest.json for consolidate runs.
    const extractDir = join(dreamingRoot, 'extract-run-1');
    await (f.dreaming as any).prepare(
      { id: 'extract-run-1', stage: 'extract', directory: extractDir, importLegacy: false },
      f.library,
    );
    expect(await exists(extractDir)).toBe(false);
    expect(await exists(join(extractDir, 'manifest.json'))).toBe(false);

    const consolidateDir = join(dreamingRoot, 'consolidate-run-1');
    await (f.dreaming as any).prepare(
      { id: 'consolidate-run-1', stage: 'consolidate', directory: consolidateDir, importLegacy: false },
      f.library,
    );
    expect(await exists(join(consolidateDir, 'manifest.json'))).toBe(true);

    // 2. Seed expired (>7d), recent (<7d), and orphaned directories under maintenance/dreaming/.
    const expiredDir = join(dreamingRoot, 'expired-run');
    const recentDir = join(dreamingRoot, 'recent-run');
    const orphanDir = join(dreamingRoot, 'orphan-historical-dir');
    await mkdir(expiredDir, { recursive: true });
    await mkdir(recentDir, { recursive: true });
    await mkdir(orphanDir, { recursive: true });
    await writeFile(join(expiredDir, 'manifest.json'), '{"versions":{},"legacy":[]}');
    await writeFile(join(recentDir, 'manifest.json'), '{"versions":{},"legacy":[]}');
    await writeFile(join(orphanDir, 'manifest.json'), '{"versions":{},"legacy":[]}');

    const baseRun = {
      agentId: 'a',
      rootSessionId: 'root-a',
      mode: 'automatic',
      stage: 'consolidate',
      cycleId: 'c1',
      generation: 0,
      batch: { id: 'b', units: [], ranges: [], blocked: [], filtered: 0, inputTokens: 0 },
      target: { roots: {}, children: {}, blocked: [], generation: 0, activationAt: 0 },
      summaries: [],
      receipts: [],
    };
    f.runs.set('expired-run', {
      ...baseRun,
      id: 'expired-run',
      state: 'completed',
      at: eightDaysAgo - 1000,
      endedAt: eightDaysAgo,
      directory: expiredDir,
    });
    f.runs.set('recent-run', {
      ...baseRun,
      id: 'recent-run',
      state: 'completed',
      at: twoDaysAgo - 1000,
      endedAt: twoDaysAgo,
      directory: recentDir,
    });
    // Also record consolidate-run-1 as active/non-expired so it stays while orphan is removed.
    f.runs.set('consolidate-run-1', {
      ...baseRun,
      id: 'consolidate-run-1',
      state: 'completed',
      at: twoDaysAgo,
      endedAt: twoDaysAgo,
      directory: consolidateDir,
    });

    await f.dreaming.recover();

    expect(await exists(expiredDir)).toBe(false);
    expect(await exists(orphanDir)).toBe(false);
    expect(await exists(recentDir)).toBe(true);
    expect(await exists(join(recentDir, 'manifest.json'))).toBe(true);
    expect(await exists(consolidateDir)).toBe(true);
  });

  it('preserves recent, non-terminal, and active run directories when config.agentHome accesses library.agentHome via symlink', async () => {
    const now = Date.UTC(2027, 0, 20, 0, 0, 0);
    const eightDaysAgo = now - 8 * 86_400_000;
    const twoDaysAgo = now - 2 * 86_400_000;

    const f = await makeDreamingWatchdogFixture(cleanups, {
      nowMs: () => now,
      sleepInhibitor: createSpySleepInhibitor().inhibitor,
    });
    const symlinkHome = join(f.workspace, 'agent-home-symlink');
    await symlink(f.library.agentHome, symlinkHome, process.platform === 'win32' ? 'junction' : 'dir');
    f.config.agentHome = symlinkHome;

    const canonicalDreamingRoot = join(f.library.agentHome, 'maintenance/dreaming');
    const recentDir = join(canonicalDreamingRoot, 'recent-symlink-run');
    const nonTerminalDir = join(canonicalDreamingRoot, 'non-terminal-symlink-run');
    const activeDir = join(canonicalDreamingRoot, 'active-symlink-run');
    const expiredDir = join(canonicalDreamingRoot, 'expired-symlink-run');
    const orphanDir = join(canonicalDreamingRoot, 'orphan-symlink-dir');
    for (const dir of [recentDir, nonTerminalDir, activeDir, expiredDir, orphanDir]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'manifest.json'), '{"versions":{},"legacy":[]}');
    }

    const baseRun = {
      agentId: 'a',
      rootSessionId: 'root-a',
      mode: 'automatic',
      stage: 'consolidate',
      cycleId: 'c1',
      generation: 0,
      batch: { id: 'b', units: [], ranges: [], blocked: [], filtered: 0, inputTokens: 0 },
      target: { roots: {}, children: {}, blocked: [], generation: 0, activationAt: 0 },
      summaries: [],
      receipts: [],
    };
    f.runs.set('recent-symlink-run', {
      ...baseRun,
      id: 'recent-symlink-run',
      state: 'completed',
      at: twoDaysAgo - 1000,
      endedAt: twoDaysAgo,
      directory: recentDir,
    });
    f.runs.set('non-terminal-symlink-run', {
      ...baseRun,
      id: 'non-terminal-symlink-run',
      state: 'running',
      at: twoDaysAgo,
      directory: nonTerminalDir,
    });
    f.runs.set('expired-symlink-run', {
      ...baseRun,
      id: 'expired-symlink-run',
      state: 'completed',
      at: eightDaysAgo - 1000,
      endedAt: eightDaysAgo,
      directory: expiredDir,
    });
    (f.dreaming as any).active.set('other-active-agent', {
      run: { directory: activeDir },
    });

    await f.dreaming.recover();
    (f.dreaming as any).active.delete('other-active-agent');

    expect(await exists(recentDir)).toBe(true);
    expect(await exists(nonTerminalDir)).toBe(true);
    expect(await exists(activeDir)).toBe(true);
    expect(await exists(expiredDir)).toBe(false);
    expect(await exists(orphanDir)).toBe(false);
  });

  it('does not roll back preexisting dirty tracked edits when failure occurs before consolidation followup starts', async () => {
    let followupCalls = 0;
    const f = await makeDreamingWatchdogFixture(cleanups, {
      sleepInhibitor: createSpySleepInhibitor().inhibitor,
      agentCreate: async sessionId => {
        const fake = makeFakeAgentHandle({ sessionId, cwd: f.workspace, completeImmediately: true });
        const origFollowup = fake.handle.agent.followup;
        fake.handle.agent.followup = (msg: unknown) => {
          followupCalls++;
          origFollowup(msg);
        };
        return fake.handle;
      },
    });
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });

    const preservedPartialEdit = '# Preserved prior partial edit\n';
    await writeFile(join(f.library.root, 'MEMORY.md'), preservedPartialEdit);
    vi.spyOn(f.dreaming as any, 'renderInput').mockRejectedValueOnce(new Error('pre-followup input failure'));

    const result = await f.dreaming.start(f.parent, false) as { state: string };
    expect(result.state).toBe('failed');
    expect(followupCalls).toBe(0);
    expect(await readFile(join(f.library.root, 'MEMORY.md'), 'utf8')).toBe(preservedPartialEdit);
  });
});
