import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliMainRuntime,
  HostScheduler,
  MAX_HANDOFF_SNAPSHOT_BYTES,
  RuntimeHandoffStore,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeEchoCodex(dir: string): string {
  const scriptPath = join(dir, 'fake-switch-codex.mjs');
  const script = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
let turn = 0;
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: 't-sw' }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turn);
    const text = msg.params.input?.[0]?.text ?? '';
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId: 't-sw', turn: { id: turnId } } }) + '\\n');
    const answer = text.includes('SECRET_DM_A') ? 'ACK_A' : text.includes('SECRET_DM_B') ? 'ACK_B' : 'ECHO:' + text.slice(0, 80);
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: { threadId: 't-sw', turn: { id: turnId, status: 'completed', items: [{ id: 'm-' + turn, type: 'agentMessage', phase: 'final_answer', text: answer }] } },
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

describe('RuntimeHandoffStore per-(agent_id, conversation_id) isolation & 8 KiB ceiling', () => {
  it('isolates SingleThread multi-chat snapshots with zero cross-chat leakage and enforces 8 KiB cap', () => {
    const stateDir = makeTempDir('nano-handoff-');
    const store = new RuntimeHandoffStore(stateDir);
    try {
      store.save({
        agentId: 'st-1',
        conversationId: 'dm-alice',
        fromRuntime: 'dsh',
        toRuntime: 'codex',
        content: 'Confidential Alice roadmap discussion',
      });
      store.save({
        agentId: 'st-1',
        conversationId: 'dm-bob',
        fromRuntime: 'dsh',
        toRuntime: 'codex',
        content: 'Bob budget ' + '中'.repeat(5_000),
      });

      const alice = store.consume('st-1', 'dm-alice');
      expect(alice?.content).toBe('Confidential Alice roadmap discussion');
      expect(store.consume('st-1', 'dm-alice')).toBeNull(); // one-time consumption

      const bob = store.consume('st-1', 'dm-bob');
      expect(bob?.content).not.toContain('Alice');
      expect(Buffer.byteLength(bob!.content, 'utf8')).toBeLessThanOrEqual(MAX_HANDOFF_SNAPSHOT_BYTES);
    } finally {
      store.close();
    }
  });
});

describe('CLI <-> CLI hot switching, NodeStore session rotation, proactive directory, and purge', () => {
  it('saves per-conversation snapshots on CLI <-> CLI switch without cross-chat leakage and purges CLI state cleanly', async () => {
    const root = makeTempDir('nano-switch-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const fakeCodex = makeFakeEchoCodex(root);

    const handoffs = new RuntimeHandoffStore(root);
    const scheduler = new HostScheduler({
      resolveAgentHome: () => agentHome,
      listAgentIds: () => ['st-cli'],
      deliver: async () => ({ accepted: true }),
    });
    const cfg: AgentConfiguration = {
      agentId: 'st-cli',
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
      handoffs,
      hostScheduler: scheduler,
      executableOverrides: { codex: fakeCodex },
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', { sessionId: 's-dm-a', agentId: 'st-cli', conversationId: 'dm-a', ownerId: 'owner-1', cwd: workspace, revision: 'rev-1' });
      await runtime.request('session.ensure', { sessionId: 's-dm-b', agentId: 'st-cli', conversationId: 'dm-b', ownerId: 'owner-1', cwd: workspace, revision: 'rev-1' });
      await runtime.request('session.submit', { sessionId: 's-dm-a', inputId: 'in-a', mode: 'followup', content: [{ type: 'text', text: 'SECRET_DM_A' }], source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'ma' } });
      await runtime.request('session.submit', { sessionId: 's-dm-b', inputId: 'in-b', mode: 'followup', content: [{ type: 'text', text: 'SECRET_DM_B' }], source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'mb' } });
      await runtime.drainAgent('st-cli');

      // Hot-switch codex -> claude
      await runtime.request('configuration.apply', { ...cfg, mainRuntime: 'claude', provider: 'claude', model: 'sonnet', revision: 'rev-2' });

      const snapA = handoffs.peek('st-cli', 'dm-a');
      const snapB = handoffs.peek('st-cli', 'dm-b');
      expect(snapA?.content).toContain('SECRET_DM_A');
      expect(snapA?.content).not.toContain('SECRET_DM_B');
      expect(snapB?.content).toContain('SECRET_DM_B');
      expect(snapB?.content).not.toContain('SECRET_DM_A');

      // Create a proactive file + purge agent: removes all CLI-side state cleanly
      mkdirSync(join(agentHome, 'proactive'), { recursive: true });
      writeFileSync(join(agentHome, 'proactive', 'pending-morning-brief.md'), 'brief', 'utf8');
      await runtime.request('agent.deletion.purge', { agentId: 'st-cli', revision: 2, operationId: 'del-1', knownSessionIds: ['s-dm-a', 's-dm-b'] });
      expect(existsSync(join(agentHome, 'cli-ledger.sqlite3'))).toBe(false);
      expect(existsSync(join(agentHome, 'proactive'))).toBe(false);
      expect(handoffs.listConversations('st-cli')).toEqual([]);
    } finally {
      await runtime.shutdown();
      scheduler.stop();
      handoffs.close();
    }
  });
});
