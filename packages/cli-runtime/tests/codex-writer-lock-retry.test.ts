import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { classifyCliError, CliMainRuntime, isCodexActiveWriterError } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFakeCodexLockFixture(dir: string, name: string, resumeHandler: string, threadId: string): string {
  return writeCliFixture(
    join(dir, name),
    `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
let threadId = ${JSON.stringify(threadId)};
let turnSeq = 0;
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/resume') {
    ${resumeHandler}
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turnSeq);
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: {
          id: turnId,
          status: 'completed',
          items: [{ id: 'm-' + turnSeq, type: 'agentMessage', phase: 'final_answer', text: 'Recovered' }],
        },
      },
    }) + '\\n');
  }
});
`,
  );
}

async function runWarmThenHibernate(
  runtime: CliMainRuntime,
  agentId: string,
  sessionId: string,
  workspace: string,
): Promise<void> {
  await runtime.request('session.ensure', {
    sessionId,
    agentId,
    ownerId: 'owner-1',
    cwd: workspace,
    revision: 'rev-1',
  });
  await runtime.request('session.submit', {
    sessionId,
    inputId: 'in-1',
    mode: 'followup',
    content: [{ type: 'text', text: 'warm' }],
    source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
  });
  await runtime.drainAgent(agentId);
  const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get(sessionId)!;
  await runtime.hibernateSession(slot);
}

afterEach(async () => {
  vi.restoreAllMocks();
  const dirs = tempDirs.splice(0, tempDirs.length);
  if (dirs.length > 0) await reapTestProcesses({ markerPaths: dirs });
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('OPT-14 Part 1: Codex writer-lock classification and bounded resume retry', () => {
  it('classifies Codex active writer errors with diagnosticCode=cli_writer_lock without degrading auth/rate health', () => {
    const detail = 'thread 019abc already has an active writer';
    expect(isCodexActiveWriterError(detail)).toBe(true);
    expect(isCodexActiveWriterError('thread not found')).toBe(false);
    expect(classifyCliError('codex', detail)).toEqual({
      category: null,
      confirmAuthWithProbe: false,
      diagnosticCode: 'cli_writer_lock',
    });
  });

  it('retries Codex thread/resume with bounded backoff on active writer lock without triggering session rehydration', async () => {
    const root = makeTempDir('nano-codex-lock-retry-');
    const workspace = join(root, 'work');
    const stateFile = join(root, 'resume-attempts.txt');
    const logFile = join(root, 'events.jsonl');
    writeFileSync(stateFile, '0', 'utf8');

    const fakeCodex = writeFakeCodexLockFixture(
      root,
      'fake-codex-lock.mjs',
      `const attempt = Number(readFileSync(${JSON.stringify(stateFile)}, 'utf8').trim() || '0') + 1;
       writeFileSync(${JSON.stringify(stateFile)}, String(attempt), 'utf8');
       appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ event: 'thread/resume', attempt }) + '\\n');
       if (attempt <= 2) {
         process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32000, message: \`thread \${msg.params.threadId} already has an active writer\` } }) + '\\n');
         return;
       }
       threadId = msg.params.threadId;
       process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');`,
      'codex-lock-thread-1',
    );

    const cfg: AgentConfiguration = {
      agentId: 'agent-lock',
      agentHome: join(root, 'home'),
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      executableOverrides: { codex: fakeCodex },
      resumeRetryDelaysMs: [10, 20, 40],
    });
    await runtime.start();
    try {
      await runWarmThenHibernate(runtime, cfg.agentId, 'sess-lock', workspace);
      expect(runtime.getSessionState('sess-lock')).toBe('hibernated');

      await runtime.request('session.submit', {
        sessionId: 'sess-lock',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'second turn' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent(cfg.agentId);

      const events = readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { event: string; attempt?: number });
      expect(events.map(e => e.attempt)).toEqual([1, 2, 3]);

      const observed = (await runtime.request('session.observe', {
        sessionId: 'sess-lock',
        afterSeq: -1,
      })) as { events: Array<{ type: string; data: Record<string, unknown> }> };
      expect(observed.events.some(e => e.type === 'system/notice' && e.data.kind === 'session_rehydrated')).toBe(false);
      expect(observed.events.filter(e => e.type === 'turn/end').at(-1)?.data.reason).toEqual({ kind: 'completed' });
    } finally {
      await runtime.shutdown();
    }
  });

  it('records cli_writer_lock diagnostic code when active writer lock persists past retries without rehydrating or degrading', async () => {
    const root = makeTempDir('nano-codex-lock-exhaust-');
    const workspace = join(root, 'work');
    const fakeCodex = writeFakeCodexLockFixture(
      root,
      'fake-codex-always-locked.mjs',
      `process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32000, message: \`thread \${msg.params.threadId} already has an active writer\` } }) + '\\n');`,
      'codex-perm-locked-1',
    );

    const healthSignals: Array<{ status: string; category?: string }> = [];
    const cfg: AgentConfiguration = {
      agentId: 'agent-lock-exhaust',
      agentHome: join(root, 'home'),
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      executableOverrides: { codex: fakeCodex },
      resumeRetryDelaysMs: [5, 10],
      onHealthSignal: sig => healthSignals.push({ status: sig.status, category: sig.category }),
    });
    await runtime.start();
    try {
      await runWarmThenHibernate(runtime, cfg.agentId, 'sess-exhaust', workspace);
      await runtime.request('session.submit', {
        sessionId: 'sess-exhaust',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'should hit lock' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent(cfg.agentId);

      expect(runtime.getSessionState('sess-exhaust')).not.toBe('degraded_paused');
      expect(healthSignals.every(s => s.status !== 'degraded')).toBe(true);

      const observed = (await runtime.request('session.observe', {
        sessionId: 'sess-exhaust',
        afterSeq: -1,
      })) as {
        events: Array<{ type: string; data: Record<string, unknown> }>;
        modelRuns: Array<{ attempts: Array<{ error?: { code?: string; message?: string } }> }>;
      };
      expect(observed.events.some(e => e.type === 'system/notice' && e.data.kind === 'session_rehydrated')).toBe(false);
      const lastAttemptError = observed.modelRuns.at(-1)?.attempts.at(-1)?.error;
      expect(lastAttemptError?.code).toBe('cli_writer_lock');
      expect(lastAttemptError?.message).toContain('already has an active writer');
    } finally {
      await runtime.shutdown();
    }
  });

  it('caps total retries when codex exits mid-retry with active writer stderr instead of running a second retry round', async () => {
    const root = makeTempDir('nano-codex-mid-exit-');
    const workspace = join(root, 'work');
    const stateFile = join(root, 'resume-count.txt');
    writeFileSync(stateFile, '0', 'utf8');

    const fakeCodex = writeFakeCodexLockFixture(
      root,
      'fake-codex-exit-mid-retry.mjs',
      `const count = Number(readFileSync(${JSON.stringify(stateFile)}, 'utf8').trim() || '0') + 1;
       writeFileSync(${JSON.stringify(stateFile)}, String(count), 'utf8');
       if (count === 1) {
         process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32000, message: \`thread \${msg.params.threadId} already has an active writer\` } }) + '\\n');
         return;
       }
       process.stderr.write(\`thread \${msg.params.threadId} already has an active writer\\n\`);
       process.exit(1);`,
      'codex-mid-exit-thread',
    );

    const cfg: AgentConfiguration = {
      agentId: 'agent-mid-exit',
      agentHome: join(root, 'home'),
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      executableOverrides: { codex: fakeCodex },
      resumeRetryDelaysMs: [5, 10, 15],
    });
    await runtime.start();
    try {
      await runWarmThenHibernate(runtime, cfg.agentId, 'sess-mid-exit', workspace);
      await runtime.request('session.submit', {
        sessionId: 'sess-mid-exit',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'resume with mid-exit' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent(cfg.agentId);

      // 1 initial attempt + 3 configured retries = 4 total attempts (never doubled to 7+).
      expect(Number(readFileSync(stateFile, 'utf8').trim())).toBe(4);
      const observed = (await runtime.request('session.observe', {
        sessionId: 'sess-mid-exit',
        afterSeq: -1,
      })) as { modelRuns: Array<{ attempts: Array<{ error?: { code?: string } }> }> };
      expect(observed.modelRuns.at(-1)?.attempts.at(-1)?.error?.code).toBe('cli_writer_lock');
    } finally {
      await runtime.shutdown();
    }
  });
});
