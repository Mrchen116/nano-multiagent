import { execFileSync } from 'node:child_process';
import { access, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SleepInhibitor } from '@nano/cli-runtime';
import { makeDreamingWatchdogFixture, makeFakeAgentHandle } from './dreaming-timeout-watchdog-fixture.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function noopSleepInhibitor(): SleepInhibitor {
  return { activeCount: 0, acquire: () => () => {}, dispose: () => {} };
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

describe('Dreaming pre-batch dirty preservation, forceSettle rollback, and prune edge cases', () => {
  it('preserves preexisting uncommitted MEMORY.md edits when a new consolidation fails mid-turn and keeps state failed', async () => {
    const f = await makeDreamingWatchdogFixture(cleanups, {
      sleepInhibitor: noopSleepInhibitor(),
      agentCreate: async sessionId => {
        const fake = makeFakeAgentHandle({ sessionId, cwd: f.workspace, completeImmediately: false });
        const origFollowup = fake.handle.agent.followup;
        fake.handle.agent.followup = (msg: unknown) => {
          origFollowup(msg);
          void (async () => {
            await writeFile(join(f.library.root, 'MEMORY.md'), '# Corrupted mid-turn write\n');
            await writeFile(join(f.library.root, 'batch-scratch.md'), 'untracked from failed batch');
          })();
          fake.session.append('turn/start' as never, { turn: 1 } as never);
          fake.session.append('turn/end' as never, { turn: 1, reason: { kind: 'error', message: 'model error' } } as never);
        };
        fake.handle.agent.whenIdle = async () => {
          await new Promise(resolve => setTimeout(resolve, 30));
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

    const preExistingMemory = '# Prior Partial Memory\n\nValid user or partial edit before this batch.\n';
    await writeFile(join(f.library.root, 'MEMORY.md'), preExistingMemory);

    const result = await f.dreaming.start(f.parent, false) as { state: string };
    expect(result.state).toBe('failed');
    expect(await readFile(join(f.library.root, 'MEMORY.md'), 'utf8')).toBe(preExistingMemory);
    expect(await exists(join(f.library.root, 'batch-scratch.md'))).toBe(false);
  });

  it('rolls back uncommitted mid-flight edits before forceSettle releases locks on 1h timeout', async () => {
    const verifyEntered = Promise.withResolvers<void>();
    const releaseVerify = Promise.withResolvers<void>();
    const f = await makeDreamingWatchdogFixture(cleanups, {
      timeoutMs: 800,
      abortGraceMs: 250,
      sleepInhibitor: noopSleepInhibitor(),
      agentCreate: async sessionId => {
        const fake = makeFakeAgentHandle({ sessionId, cwd: f.workspace, completeImmediately: true });
        const origFollowup = fake.handle.agent.followup;
        fake.handle.agent.followup = (msg: unknown) => {
          origFollowup(msg);
          void (async () => {
            await writeFile(join(f.library.root, 'MEMORY.md'), '# Timed-out dirty memory\n');
            await writeFile(join(f.library.root, 'timeout-untracked.md'), 'should be cleaned');
          })();
        };
        return fake.handle;
      },
    });
    // Hang verifyCurrent() after consolidation followup wrote dirty edits so runDreamingAgent() never reaches catch() before forceSettle().
    vi.spyOn(f.dreaming as any, 'verifyCurrent').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
      verifyEntered.resolve();
      await releaseVerify.promise;
      throw new Error('late verifyCurrent failure after forceSettle');
    });
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });
    const originalMemory = await readFile(join(f.library.root, 'MEMORY.md'), 'utf8');
    await writeFile(join(f.library.root, 'seed.tmp'), 'trigger');

    const runPromise = f.dreaming.start(f.parent, false);
    await verifyEntered.promise;
    const result = await runPromise as { state: string; reason?: string };

    expect(result).toMatchObject({ state: 'failed', reason: 'dreaming_timeout' });
    expect(f.warnings.some(w => w.includes('force-settled'))).toBe(true);
    expect(await readFile(join(f.library.root, 'MEMORY.md'), 'utf8')).toBe(originalMemory);
    expect(await exists(join(f.library.root, 'timeout-untracked.md'))).toBe(false);
    await rm(join(f.library.root, 'seed.tmp'), { force: true });
    const gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: f.library.root, encoding: 'utf8' }).trim();
    expect(gitStatus).toBe('');
    releaseVerify.resolve();
  });

  it('skips retired runs, resolves ENOENT paths under symlinked parents, and guards concurrent active runs during prune', async () => {
    const now = Date.UTC(2027, 0, 20, 0, 0, 0);
    const eightDaysAgo = now - 8 * 86_400_000;

    const f = await makeDreamingWatchdogFixture(cleanups, {
      nowMs: () => now,
      sleepInhibitor: noopSleepInhibitor(),
    });
    const symlinkHome = join(f.workspace, 'symlink-home');
    await symlink(f.library.agentHome, symlinkHome, process.platform === 'win32' ? 'junction' : 'dir');
    const canonicalRoot = join(f.library.agentHome, 'maintenance/dreaming');

    // 1. canonicalDirKey resolves parent symlinks even when leaf path is ENOENT.
    const symlinkMissing = join(symlinkHome, 'maintenance/dreaming/future-run');
    const canonicalMissing = join(canonicalRoot, 'future-run');
    expect(await (f.dreaming as any).canonicalDirKey(symlinkMissing)).toBe(
      await (f.dreaming as any).canonicalDirKey(canonicalMissing),
    );

    // 2. recover(retired) does not delete expired directories belonging to a retired agent.
    const retiredDir = join(canonicalRoot, 'retired-expired-run');
    const activeDir = join(canonicalRoot, 'concurrent-active-run');
    await mkdir(retiredDir, { recursive: true });
    await mkdir(activeDir, { recursive: true });
    await writeFile(join(retiredDir, 'manifest.json'), '{}');
    await writeFile(join(activeDir, 'manifest.json'), '{}');

    f.runs.set('retired-expired-run', {
      id: 'retired-expired-run',
      agentId: 'retired-agent',
      rootSessionId: 'root-retired',
      mode: 'automatic',
      stage: 'consolidate',
      cycleId: 'c1',
      generation: 0,
      state: 'completed',
      at: eightDaysAgo - 1000,
      endedAt: eightDaysAgo,
      directory: retiredDir,
      batch: { id: 'b', units: [], ranges: [], blocked: [], filtered: 0, inputTokens: 0 },
      target: { roots: {}, children: {}, blocked: [], generation: 0, activationAt: 0 },
      summaries: [],
      receipts: [],
    });

    // Simulate an active run registered via symlink path before its directory is inspected during prune.
    (f.dreaming as any).active.set('concurrent-agent', {
      run: { directory: join(symlinkHome, 'maintenance/dreaming/concurrent-active-run') },
    });

    await f.dreaming.recover(agentId => agentId === 'retired-agent');
    (f.dreaming as any).active.delete('concurrent-agent');

    expect(await exists(retiredDir)).toBe(true);
    expect(await exists(activeDir)).toBe(true);
  });
});
