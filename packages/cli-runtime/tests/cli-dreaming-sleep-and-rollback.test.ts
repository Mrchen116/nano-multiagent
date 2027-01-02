import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeCliFixture } from '../../../tests/cli-fixture.js';
import {
  CliDreamingRunner,
  CliMainRuntime,
  createNodeDocumentFileSystem,
  MemoryDocuments,
  type SleepInhibitor,
} from '../src/index.js';
import {
  addEligibleInboxEvent,
  createTempDirTracker,
  makeFakeTraceCodex,
  seedAgentWithTranscript,
} from './cli-dreaming-work-recording.helpers.js';

const temps = createTempDirTracker();

afterEach(() => {
  vi.restoreAllMocks();
  temps.cleanup();
});

function createSpySleepInhibitor() {
  let activeCount = 0;
  let generation = 0;
  let acquireCalls = 0;
  let releaseCalls = 0;
  let disposeCalls = 0;
  const inhibitor: SleepInhibitor = {
    get activeCount() {
      return activeCount;
    },
    acquire() {
      let released = false;
      const gen = generation;
      acquireCalls++;
      activeCount++;
      return () => {
        if (released || gen !== generation) return;
        released = true;
        releaseCalls++;
        activeCount = Math.max(0, activeCount - 1);
      };
    },
    dispose() {
      disposeCalls++;
      generation++;
      activeCount = 0;
    },
  };
  return {
    inhibitor,
    stats: () => ({ activeCount, acquireCalls, releaseCalls, disposeCalls }),
  };
}

function makeHangingCodex(dir: string): string {
  return writeCliFixture(
    join(dir, 'fake-hang-codex.mjs'),
    `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return send({ id: msg.id, result: { ok: true } });
  if (msg.method === 'thread/start') return send({ id: msg.id, result: { thread: { id: 't1' }, model: 'gpt-5-codex' } });
  if (msg.method === 'turn/start') {
    send({ id: msg.id, result: { turn: { id: 'turn-1' } } });
    send({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-1' } } });
  }
});
`,
  );
}

describe('MemoryDocuments rollbackBatch pre-batch dirty preservation', () => {
  it('restores preexisting uncommitted tracked edits, tracked deletions, and preexisting untracked files while cleaning batch-created files', async () => {
    const agentHome = temps.makeTempDir('nano-mem-rollback-preserve-');
    const docs = await MemoryDocuments.open(agentHome, 'personal', createNodeDocumentFileSystem());
    try {
      await mkdir(join(docs.root, 'entities'), { recursive: true });
      await docs.apply({
        operationId: 'seed-entity',
        path: 'entities/preexisting.md',
        beforeHash: null,
        content: '# Preexisting Tracked\n',
      });

      // Pre-batch dirty state: uncommitted tracked edit (with CRLF), deleted tracked file, and preexisting untracked note.
      const preBatchMemory = '# Prior Partial Memory\r\n\r\nMust survive failed consolidation.\r\n';
      const preBatchUntracked = '# Prior Untracked Note\nkeep me\n';
      await writeFile(join(docs.root, 'MEMORY.md'), preBatchMemory, 'utf8');
      await rm(join(docs.root, 'entities/preexisting.md'), { force: true });
      await writeFile(join(docs.root, 'entities/pre-untracked.md'), preBatchUntracked, 'utf8');

      const start = await docs.batchStart();
      expect(start.dirtySnapshot?.['MEMORY.md']).toBeTruthy();
      expect(start.dirtySnapshot?.['entities/preexisting.md']).toBeNull();
      expect(start.dirtySnapshot?.['entities/pre-untracked.md']).toBeTruthy();

      // Simulate mid-flight consolidation mutations that overwrite tracked/untracked files and add new scratch files.
      await writeFile(join(docs.root, 'MEMORY.md'), '# Corrupted mid-flight edit\n', 'utf8');
      await writeFile(join(docs.root, 'entities/preexisting.md'), '# Unexpectedly recreated\n', 'utf8');
      await rm(join(docs.root, 'entities/pre-untracked.md'), { force: true });
      await writeFile(join(docs.root, 'entities/batch-added.md'), '# Should be deleted\n', 'utf8');

      const removed = await docs.rollbackBatch(start);
      expect(removed).toEqual(['entities/batch-added.md']);
      expect(await readFile(join(docs.root, 'MEMORY.md'), 'utf8')).toBe(preBatchMemory);
      expect(existsSync(join(docs.root, 'entities/preexisting.md'))).toBe(false);
      expect(await readFile(join(docs.root, 'entities/pre-untracked.md'), 'utf8')).toBe(preBatchUntracked);
      expect(existsSync(join(docs.root, 'entities/batch-added.md'))).toBe(false);
    } finally {
      await docs.close();
    }
  });
});

describe('CliDreamingRunner sleepInhibitor lifecycle and dispose()', () => {
  it('acquires and releases sleepInhibitor across success, failure, abort, timeout, and dispose()', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = temps.makeTempDir('nano-cli-dream-sleep-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-cli-sleep', 'root-cli-sleep', 'codex');
    const healthyScript = makeFakeTraceCodex(root, join(root, 'healthy.txt'), 'nothing_to_retain', 'no-secret');
    const hangingScript = makeHangingCodex(root);
    const missingScript = join(root, 'does-not-exist-codex');
    const overrides: { codex?: string } = { codex: healthyScript };
    const sleep = createSpySleepInhibitor();

    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-cli-sleep', workspace);
      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-sleep',
        executableOverrides: overrides,
        sleepInhibitor: sleep.inhibitor,
        timeoutMs: 15_000,
        abortGraceMs: 60,
      });

      // 1. Spawn/error failure releases assertion cleanly.
      overrides.codex = missingScript;
      const failed = await runner.run(cfg.agentId);
      expect(failed.status).toBe('failed');
      expect(sleep.stats()).toMatchObject({ activeCount: 0, acquireCalls: 1, releaseCalls: 1 });
      await runner.whenIdle(cfg.agentId);

      // 2. External AbortSignal cancellation releases assertion cleanly.
      overrides.codex = hangingScript;
      const abortCtrl = new AbortController();
      const cancelledPromise = runner.run(cfg.agentId, {
        sessionId: 'root-cli-sleep',
        turn: 1,
        requestRef: 'm1',
        signal: abortCtrl.signal,
      });
      expect(sleep.stats().activeCount).toBe(1);
      setTimeout(() => abortCtrl.abort(new Error('manual cancel')), 80);
      const cancelled = await cancelledPromise;
      expect(['skipped', 'failed']).toContain(cancelled.status);
      expect(sleep.stats()).toMatchObject({ activeCount: 0, acquireCalls: 2, releaseCalls: 2 });
      await runner.whenIdle(cfg.agentId);

      // 3. Timeout watchdog releases assertion cleanly.
      const timeoutRunner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-sleep',
        executableOverrides: { codex: hangingScript },
        sleepInhibitor: sleep.inhibitor,
        timeoutMs: 800,
        abortGraceMs: 60,
      });
      const timedOut = await timeoutRunner.run(cfg.agentId);
      expect(timedOut.status).toBe('failed');
      expect(timedOut.reason).toContain('dreaming_timeout');
      expect(sleep.stats()).toMatchObject({ activeCount: 0, acquireCalls: 3, releaseCalls: 3 });
      await timeoutRunner.whenIdle(cfg.agentId);

      // 4. Normal completion/nothing-to-retain releases assertion cleanly.
      overrides.codex = healthyScript;
      const okPromise = runner.run(cfg.agentId);
      expect(sleep.stats().activeCount).toBe(1);
      const ok = await okPromise;
      expect(ok.status).toBe('skipped');
      expect(ok.reason).toBe('nothing_to_retain');
      expect(sleep.stats()).toMatchObject({ activeCount: 0, acquireCalls: 4, releaseCalls: 4 });
      await runner.whenIdle(cfg.agentId);

      // 5. dispose() aborts an in-flight run and immediately disposes the sleep inhibitor.
      overrides.codex = hangingScript;
      const { ledger } = (await runtime.dreamingContext(cfg.agentId))!;
      ledger.appendEvent('root-cli-sleep', 2, 'tool/call', {
        turn: 2,
        name: 'inbox',
        callId: 'inbox-2',
        arguments: JSON.stringify({ action: 'read', target: 'dm' }),
      });
      ledger.appendEvent('root-cli-sleep', 2, 'tool/result', {
        turn: 2,
        message: {
          toolCallId: 'inbox-2',
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              target: 'dm',
              delivery: 'participant',
              messages: [{ id: 'm2', sender: { type: 'user', is_owner: true }, content: 'Also prefer vim keys.' }],
            }),
          }],
        },
      });
      const disposedPromise = runner.run(cfg.agentId);
      expect(sleep.stats().activeCount).toBe(1);
      runner.dispose();
      expect(sleep.stats().activeCount).toBe(0);
      expect(sleep.stats().disposeCalls).toBe(1);
      await disposedPromise;
      await runner.whenIdle(cfg.agentId);
    } finally {
      await runtime.shutdown();
    }
  });
});
