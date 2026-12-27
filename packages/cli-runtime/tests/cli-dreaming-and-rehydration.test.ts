import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliDreamingRunner,
  CliMainRuntime,
  MemoryDocuments,
  createNodeDocumentFileSystem,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeDreamCodex(dir: string, stateFile: string): string {
  const scriptPath = join(dir, 'fake-dream-codex.mjs');
  const script = `#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const stateFile = ${JSON.stringify(stateFile)};
const rl = createInterface({ input: process.stdin });
let cwd = process.cwd();
let turn = 0;
function nextStep() {
  const n = existsSync(stateFile) ? Number(readFileSync(stateFile, 'utf8')) + 1 : 1;
  writeFileSync(stateFile, String(n), 'utf8');
  return n;
}
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start') {
    cwd = msg.params.cwd || cwd;
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: 'dream-t1' }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turn);
    const text = msg.params.input?.[0]?.text ?? '';
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId: 'dream-t1', turn: { id: turnId } } }) + '\\n');
    const step = nextStep();
    let answer = 'done';
    if (text.includes('<recent-transcript>')) {
      answer = JSON.stringify({ rollout_summary: 'User prefers dark mode and concise diffs.', rollout_slug: 'prefs' });
    } else if (step === 2) {
      // Assert host-managed _index.md is excluded from stage while private proactivity-signals.md is materialized inside stage for personal/global_expert!
      if (existsSync(join(cwd, '_index.md'))) {
        throw new Error('Forbidden host-managed _index.md leaked into Dreaming sandbox!');
      }
      if (!existsSync(join(cwd, 'knowledge', 'proactivity-signals.md'))) {
        throw new Error('Expected private proactivity-signals.md to be materialized inside Dreaming sandbox!');
      }
      // Deliberately write an oversized MEMORY.md (> 8000 chars) on first pass to trigger repair turn!
      writeFileSync(join(cwd, 'MEMORY.md'), '# Memory\\n\\n' + 'x'.repeat(8500) + '\\n', 'utf8');
      answer = 'consolidated with intentional size error';
    } else {
      // Repair turn fixes MEMORY.md cleanly (including required personal proactive section), updates proactivity-signals.md, and writes a valid secondary topic page
      mkdirSync(join(cwd, 'knowledge'), { recursive: true });
      writeFileSync(join(cwd, 'MEMORY.md'), '# Memory\\n\\n## Preferences\\n\\n- User prefers dark mode and concise diffs. See [preferences](knowledge/preferences.md).\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n', 'utf8');
      writeFileSync(join(cwd, 'knowledge', 'preferences.md'), '# Preferences\\n\\n- Prefers dark mode.\\n- Prefers concise diffs.\\n', 'utf8');
      writeFileSync(join(cwd, 'knowledge', 'proactivity-signals.md'), '# Signals\\n\\n- Keep private signal untouched (seen: 1)\\n- Updated sandbox signal (seen: 1)\\n', 'utf8');
      answer = 'repaired cleanly';
    }
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: { threadId: 'dream-t1', turn: { id: turnId, status: 'completed', items: [{ id: 'm1', type: 'agentMessage', phase: 'final_answer', text: answer }] } },
    }) + '\\n');
  }
});
`;
  return writeCliFixture(scriptPath, script);
}

function makeFakeRehydrateCodex(dir: string, resumeFailFlagFile: string): string {
  const scriptPath = join(dir, 'fake-rehydrate-codex.mjs');
  const script = `#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
const flagFile = ${JSON.stringify(resumeFailFlagFile)};
const rl = createInterface({ input: process.stdin });
let threadId = 'thread-' + process.pid;
let turn = 0;
let lastPrompt = '';
rl.on('line', line => {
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
    if (existsSync(flagFile)) {
      process.stdout.write(JSON.stringify({ id: msg.id, error: { message: 'session not found on disk' } }) + '\\n');
      return;
    }
    threadId = msg.params.threadId;
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turn);
    lastPrompt = msg.params.input?.[0]?.text ?? '';
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId } } }) + '\\n');
    const reply = lastPrompt.includes('reconstructed after an unexpected loss') ? 'REHYDRATED_OK' : 'FIRST_OK';
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed', items: [{ id: 'm-' + turn, type: 'agentMessage', phase: 'final_answer', text: reply }] } },
    }) + '\\n');
  }
});
`;
  return writeCliFixture(scriptPath, script);
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('CliDreamingRunner sandbox isolation, validation repair, and optimistic concurrency', () => {
  it('isolates proactivity-signals.md in SQLite (absent on disk), excludes _index.md from stage, repairs validation errors, commits atomically, and notifies runtime', async () => {
    const root = makeTempDir('nano-dream-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });

    const docFs = createNodeDocumentFileSystem();
    const formal = await MemoryDocuments.open(agentHome, 'personal', docFs);
    const signalsBefore = '# Signals\n\n- Keep private signal untouched (seen: 1)\n';
    await formal.apply({
      operationId: 'seed-signals',
      path: 'knowledge/proactivity-signals.md',
      beforeHash: null,
      content: signalsBefore,
    });
    await formal.syncMemoryIndex();
    await formal.close();

    const stateFile = join(root, 'dream-step.txt');
    const fakeCodex = makeFakeDreamCodex(root, stateFile);
    const cfg: AgentConfiguration = {
      agentId: 'pa-cli',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'global',
      revision: 'rev-1',
      personal: { bindingId: 'pa-cli', ownerId: 'owner-1', conversationId: 'dm', epoch: 1 },
    };

    const notified: Array<{ agentId: string; facts: number }> = [];
    const runtime = new CliMainRuntime({ agents: [cfg] });
    const { ledger } = (await runtime.dreamingContext(cfg.agentId))!;
    await runtime.request('knowledge.sources.sync', {
      agentId: cfg.agentId, snapshot: { revision: '1', allowed: ['dm'], excluded: [] },
    });
    ledger.ensureSession({ sessionId: 's', agentId: cfg.agentId, mainRuntime: 'codex', revision: 'rev-1', cwd: workspace, ownerId: 'owner-1' });
    ledger.appendEvent('s', 1, 'tool/call', { name: 'inbox', callId: 'i', arguments: JSON.stringify({ action: 'read', target: 'dm' }) });
    ledger.appendEvent('s', 1, 'tool/result', { message: { toolCallId: 'i', isError: false, content: [{
      type: 'text', text: JSON.stringify({ target: 'dm', delivery: 'participant', messages: [{
        id: 'm', sender: { type: 'user', is_owner: true }, content: 'I prefer dark mode and concise diffs.',
      }] }),
    }] } });
    const runner = new CliDreamingRunner({
      getMemoryContext: id => runtime.dreamingContext(id),
      references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
      getConfig: () => cfg,
      executableOverrides: { codex: fakeCodex },
      onMemoryUpdated: (agentId, facts) => notified.push({ agentId, facts: facts.length }),
    });

    const result = await runner.run('pa-cli');
    expect(result.status, JSON.stringify(result)).toBe('completed');
    expect(result.repairTurnsUsed).toBe(1);
    expect(result.changedPaths.sort()).toEqual(['MEMORY.md', 'knowledge/preferences.md']);
    expect(notified).toEqual([{ agentId: 'pa-cli', facts: 2 }]);

    // proactivity-signals.md is physically isolated in SQLite (never on disk under memory/) and updated by sandbox consolidation; _index.md is regenerated by host!
    expect(existsSync(join(agentHome, 'memory', 'knowledge', 'proactivity-signals.md'))).toBe(false);
    expect(ledger.getProactivitySignals('pa-cli')).toContain('Updated sandbox signal (seen: 1)');
    expect(existsSync(join(agentHome, 'memory', '_index.md'))).toBe(true);
    expect(readFileSync(join(agentHome, 'memory', '_index.md'), 'utf8')).not.toContain('proactivity-signals');
    expect(readFileSync(join(agentHome, 'memory', 'MEMORY.md'), 'utf8')).toContain('dark mode');
    await runtime.shutdown();
  });
});

describe('CliMainRuntime idle hibernation & SessionRehydration', () => {
  it('hibernates after idleTimeoutMs and transparently rehydrates when underlying CLI session is lost', async () => {
    const root = makeTempDir('nano-rehyd-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const failResumeFlag = join(root, 'fail-resume.flag');
    const fakeCodex = makeFakeRehydrateCodex(root, failResumeFlag);

    const cfg: AgentConfiguration = {
      agentId: 'agent-rehyd',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };

    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 60,
      executableOverrides: { codex: fakeCodex },
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-r1',
        agentId: 'agent-rehyd',
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      await runtime.request('session.submit', {
        sessionId: 'sess-r1',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Remember project Atlas' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
      });
      await runtime.drainAgent('agent-rehyd');

      // The idle timer starts asynchronous process teardown. Lose the session only after it finishes.
      await expect.poll(() => runtime.getSessionState('sess-r1')).toBe('hibernated');

      // Simulate CLI underlying session disappearing from disk -> triggers SessionRehydration on wake!
      writeFileSync(failResumeFlag, '1', 'utf8');
      await runtime.request('session.submit', {
        sessionId: 'sess-r1',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'Continue Atlas' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent('agent-rehyd');

      const page = (await runtime.request('session.work.root', { sessionId: 'sess-r1', afterSeq: -1 })) as {
        events: Array<{ type: string; data?: Record<string, unknown> }>;
      };
      expect(page.events.some(e => e.type === 'system/notice' && e.data?.kind === 'session_rehydrated')).toBe(true);
      const lastAssistant = page.events.filter(e => e.type === 'assistant/message').at(-1);
      expect(JSON.stringify(lastAssistant?.data)).toContain('REHYDRATED_OK');
    } finally {
      await runtime.shutdown();
    }
  });
});
