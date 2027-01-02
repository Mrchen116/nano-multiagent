import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeRuntimeResult } from '@nano/product-contracts/runtime-rpc';
import {
  CliDreamingRunner,
  CliMainRuntime,
  CliProcess,
  DEFAULT_CLI_DREAMING_TIMEOUT_MS,
} from '../src/index.js';
import {
  addEligibleInboxEvent,
  createTempDirTracker,
  makeFakeTraceCodex,
  seedAgentWithTranscript,
} from './cli-dreaming-work-recording.helpers.js';

const temps = createTempDirTracker();

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await temps.cleanupAsync();
});

function removeFailedStage(cwd: string) {
  expect(realpathSync(dirname(cwd))).toBe(realpathSync(tmpdir()));
  expect(basename(cwd)).toMatch(/^nano-cli-dream-/);
  rmSync(cwd, {recursive:true, force:true});
}

function makeHangingCodexScript(dir: string, pidFile?: string): string {
  const scriptPathFile = join(dir, 'fake-hanging-codex.mjs');
  const writePid = pidFile
    ? `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');\n`
    : '';
  const scriptPath = writeCliFixture(
    scriptPathFile,
    `#!/usr/bin/env node
import { createInterface } from 'node:readline';
${writePid}
const rl = createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return send({ id: msg.id, result: { ok: true } });
  if (msg.method === 'thread/start') {
    return send({ id: msg.id, result: { thread: { id: 'dream-hang-t' }, model: 'gpt-5-codex' } });
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-hang-1';
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId: 'dream-hang-t', turn: { id: turnId } } });
    // Intentionally never emit turn/completed and ignore turn/interrupt.
  }
});
`,
  );
  return scriptPath;
}

function makeHandshakeHangCodexScript(dir: string): string {
  const scriptPathFile = join(dir, 'fake-handshake-hang-codex.mjs');
  const scriptPath = writeCliFixture(
    scriptPathFile,
    `#!/usr/bin/env node
// Never reply to initialize so openCliWorker hangs until timeout abort.
setInterval(() => {}, 10_000);
`,
  );
  return scriptPath;
}

describe('CliDreamingRunner 1h timeout watchdog', () => {
  it('defaults to 1 hour (3,600,000 ms)', () => {
    expect(DEFAULT_CLI_DREAMING_TIMEOUT_MS).toBe(60 * 60 * 1000);
  });

  it('aborts a hanging CLI subprocess on timeout, records failed review & receipt, releases busy(), and lets subsequent runs succeed', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = temps.makeTempDir('nano-cli-dream-timeout-');
    const pidFile = join(root, 'hang-codex.pid');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-cli-timeout', 'root-cli-timeout', 'codex');
    const hangingScript = makeHangingCodexScript(root, pidFile);
    const healthyScript = makeFakeTraceCodex(root, join(root, 'healthy-state.txt'), 'nothing_to_retain', 'no-secret');
    const overrides: { codex?: string } = { codex: hangingScript };
    const updatedReviews: Array<Record<string, unknown>> = [];

    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-cli-timeout', workspace);
      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-timeout',
        executableOverrides: overrides,
        timeoutMs: 1_500,
        abortGraceMs: 60,
        onMemoryUpdated: (agentId, facts, review) => {
          updatedReviews.push(review);
          runtime.notifyMemoryUpdated(agentId, facts, review);
        },
      });

      const firstPromise = runner.run(cfg.agentId);
      expect(runner.busy(cfg.agentId)).toBe(true);
      const firstResult = await firstPromise;
      expect(firstResult.status).toBe('failed');
      expect(firstResult.reason).toContain('dreaming_timeout');
      expect(runner.busy(cfg.agentId)).toBe(false);
      expect(runner.busy()).toBe(false);
      await runner.whenIdle(cfg.agentId);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('dreaming_timeout'));
      if (existsSync(pidFile)) {
        const hungPid = Number(readFileSync(pidFile, 'utf8').trim());
        expect(Number.isInteger(hungPid) && hungPid > 0).toBe(true);
        expect(() => process.kill(hungPid, 0)).toThrow();
      }

      const facts = decodeRuntimeResult('knowledge.facts', {}, await runtime.request('knowledge.facts', {}));
      expect(facts.reviews).toHaveLength(1);
      expect(facts.reviews[0]).toMatchObject({
        status: 'failed',
        childSessionId: `dreaming-${firstResult.runId}`,
        summary: expect.stringContaining('dreaming_timeout'),
      });
      expect(updatedReviews).toHaveLength(1);
      const page = decodeRuntimeResult('session.work.child', {
        sessionId: 'root-cli-timeout',
        childId: `dreaming-${firstResult.runId}`,
        afterSeq: -1,
      }, await runtime.request('session.work.child', {
        sessionId: 'root-cli-timeout',
        childId: `dreaming-${firstResult.runId}`,
        afterSeq: -1,
      }));
      expect(page.events.some(e =>
        e.type === 'user/message'
        && (e.data.source as { channel?: string })?.channel === 'dreaming-receipt'
        && JSON.stringify(e.data).includes('dreaming_timeout'),
      )).toBe(true);

      // Next run on the exact same runner instance with a healthy executable starts immediately and completes.
      overrides.codex = healthyScript;
      const secondResult = await runner.run(cfg.agentId);
      expect(secondResult.status).toBe('skipped');
      expect(secondResult.reason).toBe('nothing_to_retain');
      expect(runner.busy(cfg.agentId)).toBe(false);
    } finally {
      await runtime.shutdown();
    }
  });

  it('force-settles when getMemoryContext hangs past timeout and allows subsequent runs without corruption', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = temps.makeTempDir('nano-cli-dream-context-hang-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-cli-ctx-hang', 'root-cli-ctx-hang', 'codex');
    const healthyScript = makeFakeTraceCodex(root, join(root, 'healthy-ctx.txt'), 'nothing_to_retain', 'no-secret');
    let calls = 0;
    let releaseFirst!: () => void;

    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-cli-ctx-hang', workspace);
      const runner = new CliDreamingRunner({
        getMemoryContext: async id => {
          calls++;
          if (calls === 1) {
            await new Promise<void>(resolve => { releaseFirst = resolve; });
            return runtime.dreamingContext(id);
          }
          return runtime.dreamingContext(id);
        },
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-ctx-hang',
        executableOverrides: { codex: healthyScript },
        timeoutMs: 2_000,
        abortGraceMs: 50,
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });

      const first = await runner.run(cfg.agentId);
      expect(first.status).toBe('failed');
      expect(first.reason).toContain('dreaming_timeout');
      expect(runner.busy(cfg.agentId)).toBe(false);

      // Start second run and release stalled first context promise concurrently.
      const secondPromise = runner.run(cfg.agentId);
      releaseFirst();
      const second = await secondPromise;
      expect(second.status, JSON.stringify(second)).toBe('skipped');
      expect(second.reason).toBe('nothing_to_retain');
      expect(runner.busy(cfg.agentId)).toBe(false);
    } finally {
      await runtime.shutdown();
    }
  });

  it('clears watchdog timers and avoids false timeout on normal completion and manual request.signal abort', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const root = temps.makeTempDir('nano-cli-dream-normal-abort-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-cli-clean', 'root-cli-clean', 'codex');
    const healthyScript = makeFakeTraceCodex(root, join(root, 'clean-state.txt'), 'nothing_to_retain', 'no-secret');
    const pidFile = join(root, 'manual-stop.pid');
    const hangingScript = makeHangingCodexScript(root, pidFile);

    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-cli-clean', workspace);
      const normalRunner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-clean',
        executableOverrides: { codex: healthyScript },
        timeoutMs: 60_000,
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });
      const normal = await normalRunner.run(cfg.agentId);
      expect(normal.reason).toBe('nothing_to_retain');
      expect(clearTimeoutSpy).toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();

      // Add a fresh eligible event ('m2') for a manual abort test so m1's consumption does not skip it.
      const { ledger } = (await runtime.dreamingContext(cfg.agentId))!;
      ledger.appendEvent('root-cli-clean', 2, 'tool/call', {
        turn: 2,
        name: 'inbox',
        callId: 'inbox-2',
        arguments: JSON.stringify({ action: 'read', target: 'dm' }),
      });
      ledger.appendEvent('root-cli-clean', 2, 'tool/result', {
        turn: 2,
        message: {
          toolCallId: 'inbox-2',
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              target: 'dm',
              delivery: 'participant',
              messages: [{
                id: 'm2',
                sender: { type: 'user', is_owner: true },
                content: 'Remember to test manual abort cleanly.',
              }],
            }),
          }],
        },
      });
      const abortController = new AbortController();
      const abortRunner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-clean',
        executableOverrides: { codex: hangingScript },
        timeoutMs: 60_000,
        abortGraceMs: 60,
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });
      clearTimeoutSpy.mockClear();
      const abortPromise = abortRunner.run(cfg.agentId, {
        sessionId: 'root-cli-clean',
        turn: 2,
        requestRef: 'm2',
        signal: abortController.signal,
      });
      // Aborting during source selection skips the run. Exercise cancellation of a live CLI.
      try {
        await expect.poll(() => existsSync(pidFile), { timeout: 5000 }).toBe(true);
      } finally {
        abortController.abort(new Error('manual stop'));
      }
      const aborted = await abortPromise;
      expect(aborted.status).toBe('failed');
      expect(aborted.reason ?? '').not.toContain('dreaming_timeout');
      expect(abortRunner.busy(cfg.agentId)).toBe(false);
      await abortRunner.whenIdle(cfg.agentId);
      expect(clearTimeoutSpy).toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      await runtime.shutdown();
    }
  });

  it.each(['handshake', 'completed', 'cleanup-error'])('keeps the stage until real process shutdown after %s', async mode => {
    const root = temps.makeTempDir('nano-delayed-reap-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-reap', 'root-reap', 'codex');
    const marker = join(root, 'peer.json');
    temps.trackPidFile(marker);
    const executable = writeCliFixture(join(root, 'peer.cjs.test'), `
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ pid: process.pid, parent: process.ppid, cwd: process.cwd() }));
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        if (${mode === 'handshake'}) return;
        const {id, method} = JSON.parse(line);
        const emit = frame => console.log(JSON.stringify(frame));
        if (method === 'initialize') emit({id, result:{}});
        if (method === 'thread/start') emit({id, result:{thread:{id:'dream'}}});
        if (method === 'turn/start') {
          emit({id, result:{turn:{id:'t'}}});
          const items = [{type:'agentMessage', id:'answer', phase:'final_answer', text: JSON.stringify({rollout_summary:''})}];
          emit({method:'turn/completed', params:{threadId:'dream',turn:{id:'t',status:'completed',items}}});
        }
      });`);
    const other = await seedAgentWithTranscript(join(root, 'other'), 'pa-other', 'other-root', 'acp:missing');
    let clockTick = false;
    const runner = new CliDreamingRunner({
      getMemoryContext: id => runtime.dreamingContext(id),
      references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
      getConfig: id => id === other.cfg.agentId ? other.cfg : cfg,
      isAgentPaused: id => clockTick && id === cfg.agentId,
      resolveRootSessionId: id => id === other.cfg.agentId ? 'other-root' : 'root-reap',
      executableOverrides: {codex: executable},
      timeoutMs: 1500, abortGraceMs: 50,
    });
    const runtime = new CliMainRuntime({agents:[cfg, other.cfg], dreamingRunner: runner});
    const release = Promise.withResolvers<void>();
    const close = CliProcess.prototype.close;
    // Hold only the teardown boundary. The driver still owns the actual process and its pipes.
    vi.spyOn(CliProcess.prototype, 'close').mockImplementation(async function(this: CliProcess) {
      await release.promise;
      await close.call(this);
      if (mode === 'cleanup-error') throw new Error('controlled close failure');
    });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-reap', workspace);
      await addEligibleInboxEvent(runtime, other.cfg.agentId, 'other-root', other.workspace);
      const result = await runner.run(cfg.agentId);
      if (mode === 'handshake') expect(result).toMatchObject({status:'failed', reason:expect.stringContaining('dreaming_timeout')});
      else expect(result).toMatchObject({status:'skipped', reason:'nothing_to_retain'});
      expect(runner.busy(cfg.agentId)).toBe(false);
      const {pid, parent, cwd} = JSON.parse(readFileSync(marker, 'utf8'));
      const pids = process.platform === 'win32' ? [parent, pid] : [pid];
      for (const id of pids) expect(() => process.kill(id, 0)).not.toThrow();
      expect(existsSync(cwd)).toBe(true);
      const facts = decodeRuntimeResult('knowledge.facts', {}, await runtime.request('knowledge.facts', {}));
      expect(facts.reviews).toHaveLength(1);
      expect(facts.reviews[0]?.status).toBe(mode === 'handshake' ? 'failed' : 'completed');
      let drained = false;
      const idle = runner.whenIdle(cfg.agentId).then(() => { drained = true; });
      clockTick = true;
      await runtime.request('runtime.clock.advance', {nowMs: Date.now() + 26 * 60 * 60_000});
      await runner.whenIdle(other.cfg.agentId);
      const afterTick = decodeRuntimeResult('knowledge.facts', {}, await runtime.request('knowledge.facts', {}));
      expect(afterTick.reviews.find(r => r.agentId === other.cfg.agentId)?.summary).toContain('custom_acp_unconfigured');
      expect(drained).toBe(false);
      const report = vi.spyOn(console, 'error');
      release.resolve();
      if (mode === 'cleanup-error') {
        try {
          await expect(idle).rejects.toThrow('controlled close failure');
          expect(report).toHaveBeenCalledWith(expect.stringContaining('cleanup failed'), expect.any(Error));
          expect(existsSync(cwd)).toBe(true);
        } finally {
          removeFailedStage(cwd);
        }
      } else {
        await idle;
        expect(existsSync(cwd)).toBe(false);
      }
      for (const id of pids) expect(() => process.kill(id, 0)).toThrow();
    } finally {
      release.resolve();
      await runner.whenIdle(cfg.agentId).catch(() => {});
      await runtime.shutdown().catch(() => {});
    }
  });

  it('reports a shared close failure to callers already waiting before the receipt', async () => {
    const root = temps.makeTempDir('nano-reap-error-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-close', 'root-close');
    const marker = join(root, 'cwd');
    const executable = makeFakeTraceCodex(root, join(root, 'step'), 'nothing_to_retain', '', marker);
    const runtime = new CliMainRuntime({agents:[cfg]});
    const close = CliProcess.prototype.close;
    let shared: Promise<void> | undefined;
    vi.spyOn(CliProcess.prototype, 'close').mockImplementation(function(this: CliProcess) {
      return shared ??= close.call(this).then(() => { throw new Error('shared close failure'); });
    });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-close', workspace);
      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-close',
        executableOverrides: {codex: executable},
      });
      const run = runner.run(cfg.agentId);
      const before = runner.whenIdle(cfg.agentId).catch(error => error);
      const result = await run;
      const after = runner.whenIdle(cfg.agentId).catch(error => error);
      expect(result.reason).toBe('nothing_to_retain');
      expect(await before).toMatchObject({message:'shared close failure'});
      expect(await after).toMatchObject({message:'shared close failure'});
    } finally {
      await runtime.shutdown();
      if (existsSync(marker)) removeFailedStage(readFileSync(marker, 'utf8'));
    }
  });

  it('handles pre-aborted request.signal without arming watchdog and aborts a hanging openCliWorker handshake', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = temps.makeTempDir('nano-cli-dream-handshake-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-cli-handshake', 'root-cli-handshake', 'codex');
    const handshakeHang = makeHandshakeHangCodexScript(root);

    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-cli-handshake', workspace);
      const runner = new CliDreamingRunner({
        getMemoryContext: id => runtime.dreamingContext(id),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-handshake',
        executableOverrides: { codex: handshakeHang },
        timeoutMs: 200,
        abortGraceMs: 50,
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });

      const alreadyAborted = new AbortController();
      alreadyAborted.abort(new Error('already cancelled'));
      const skipped = await runner.run(cfg.agentId, {
        sessionId: 'root-cli-handshake',
        turn: 1,
        requestRef: 'm1',
        signal: alreadyAborted.signal,
      });
      expect(skipped).toMatchObject({ status: 'skipped', reason: 'cancelled' });
      expect(warnSpy).not.toHaveBeenCalled();

      const timedOut = await runner.run(cfg.agentId);
      expect(timedOut.status).toBe('failed');
      expect(timedOut.reason).toContain('dreaming_timeout');
      expect(runner.busy(cfg.agentId)).toBe(false);
      await runner.whenIdle(cfg.agentId);
    } finally {
      await runtime.shutdown();
    }
  });

  it('reports dreaming_timeout instead of cancelled when timeout hits empty-extraction canPublish()', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = temps.makeTempDir('nano-cli-dream-empty-timeout-');
    const { cfg, workspace } = await seedAgentWithTranscript(root, 'pa-cli-empty-to', 'root-cli-empty-to', 'codex');
    const emptyScript = makeFakeTraceCodex(root, join(root, 'empty-to.txt'), 'nothing_to_retain', 'no-secret');

    const runtime = new CliMainRuntime({ agents: [cfg] });
    await runtime.start();
    try {
      await addEligibleInboxEvent(runtime, cfg.agentId, 'root-cli-empty-to', workspace);
      const baseCtx = (await runtime.dreamingContext(cfg.agentId))!;
      let stallStatus = false;
      let releaseStatus!: () => void;
      const runner = new CliDreamingRunner({
        getMemoryContext: async () => ({
          ledger: baseCtx.ledger,
          documents: new Proxy(baseCtx.documents, {
            get(target, prop, receiver) {
              if (prop === 'status') {
                return async () => {
                  const st = await target.status();
                  if (stallStatus) {
                    // Hold post-extraction canPublish() until the watchdog fires.
                    await new Promise<void>(resolve => { releaseStatus = resolve; });
                  }
                  return st;
                };
              }
              if (prop === 'versions') {
                return async () => {
                  stallStatus = true;
                  return target.versions();
                };
              }
              const value = Reflect.get(target, prop, receiver);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
        }),
        references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
        getConfig: () => cfg,
        resolveRootSessionId: () => 'root-cli-empty-to',
        executableOverrides: { codex: emptyScript },
        timeoutMs: 3_000,
        abortGraceMs: 50,
        onMemoryUpdated: (agentId, facts, review) => runtime.notifyMemoryUpdated(agentId, facts, review),
      });
      const runPromise = runner.run(cfg.agentId);
      await expect.poll(() => warnSpy.mock.calls.length > 0, { timeout: 5_000 }).toBe(true);
      releaseStatus?.();
      const timedOutEmpty = await runPromise;
      expect(timedOutEmpty.status).toBe('failed');
      expect(timedOutEmpty.reason).toContain('dreaming_timeout');
      expect(timedOutEmpty.reason).not.toBe('sources_changed');
    } finally {
      await runtime.shutdown();
    }
  });
});
