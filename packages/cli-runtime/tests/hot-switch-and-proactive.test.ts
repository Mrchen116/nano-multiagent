import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliMainRuntime,
  HostScheduler,
  HostEventLedger,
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
import { writeFileSync } from 'node:fs';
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
    writeFileSync(${JSON.stringify(join(dir, 'prompt'))}, text);
    if (text.endsWith('reject-turn')) {
      process.stdout.write(JSON.stringify({ id: msg.id, error: { message: 'rejected' } }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId: 't-sw', turn: { id: turnId } } }) + '\\n');
    const answer = text.includes('SECRET_DM_A') ? 'ACK_A' : text.includes('SECRET_DM_B') ? 'ACK_B' : 'ECHO:' + text.slice(0, 80);
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: { threadId: 't-sw', turn: { id: turnId, status: 'completed', items: [
        { id: 'test', type: 'commandExecution', command: 'test', exitCode: 17, aggregatedOutput: 'failure' },
        { id: 'edit', type: 'fileChange', status: 'completed', changes: [{ path: 'file.ts', diff: 'hidden' }] },
        { id: 'm-' + turn, type: 'agentMessage', phase: 'final_answer', text: answer }] } },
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

it('cold-reads only the matching CLI root and continues a large original result after 200 later events', () => {
  const home = makeTempDir('nano-ledger-page-');
  const identity = { sessionId: 'old', agentId: 'a', limit: 2 };
  expect(HostEventLedger.readHandoff(home, identity).events).toEqual([]);
  expect(existsSync(join(home, 'cli-ledger.sqlite3'))).toBe(false);
  const ledger = new HostEventLedger(home);
  const text = '中'.repeat(9999) + '🤖tail';
  try {
    ledger.ensureSession({ ...identity, mainRuntime: 'codex', revision: 'r', ownerId: 'u', cwd: home });
    ledger.appendEvent('old', 1, 'tool/result', { message: { toolCallId: 'tool', content: [{ type: 'text', text }] } });
    for (let i = 1; i < 205; i++) ledger.appendEvent('old', 2, 'turn/start', {});
  } finally { ledger.close(); }
  expect(HostEventLedger.readHandoff(home, { ...identity, agentId: 'other' }).events).toEqual([]);
  const page = HostEventLedger.readHandoff(home, identity);
  expect(page.events.map(e => e.seq)).toEqual([203, 204]);
  expect(HostEventLedger.readHandoff(home, { ...identity, beforeSeq: page.beforeSeq }).events.map(e => e.seq)).toEqual([201, 202]);
  const first = HostEventLedger.readHandoff(home, { ...identity, detailSeq: 0 });
  expect(first.nextOffset).toBe(9999);
  const second = HostEventLedger.readHandoff(home, { ...identity, detailSeq: 0, offset: first.nextOffset });
  expect([first, second].map(p => (p.events[0]!.data.message as { content: { text: string }[] }).content[0]!.text).join('')).toBe(text);
  expect(first.events[0]!.data.turn).toBe(1);
});

it.each(['success', 'reject-turn', 'revoked'] as const)('injects managed CLI history into the send only and confirms delivery on success (%s)', async scenario => {
  const root = makeTempDir('nano-managed-');
  const agentHome = join(root, 'agent');
  const cfg: AgentConfiguration = {
    agentId: 'a', agentHome, workspace: root, mainRuntime: 'codex', provider: 'codex', mode: 'single_thread', revision: 'r', model: '',
  };
  const handoffs = new RuntimeHandoffStore(root);
  handoffs.save({ agentId: 'a', conversationId: 'c', fromRuntime: 'dsh', toRuntime: 'codex', content: 'obsolete' });
  const runtime = new CliMainRuntime({ agents: [cfg], handoffs, executableOverrides: { codex: makeFakeEchoCodex(root) } });
  const prepare = vi.fn(async () => {
    if (scenario === 'revoked') await runtime.request('configuration.restrictChat', { agentId: 'a', changes: [{ sessionId: 'old', inputId: 'old-input' }] });
    return { managed: true, content: 'old-context', token: 'key', fromRuntime: 'dsh" <&' };
  });
  const commit = vi.fn(() => ({ ok: true }));
  runtime.handle('product.handoff.prepare', prepare);
  runtime.handle('product.handoff.commit', commit);
  await runtime.start();
  try {
    const key = { sessionId: 'new', agentId: 'a' };
    await runtime.request('session.ensure', { ...key, conversationId: 'c', ownerId: 'owner', cwd: root, revision: 'r' });
    const text = '继续 ' + scenario;
    await runtime.request('session.submit', { sessionId: 'new', inputId: 'input', mode: 'followup', content: [{ type: 'text', text }], source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'now' } });
    await runtime.drainAgent('a');
    const prompt = readFileSync(join(root, 'prompt'), 'utf8');
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ ...key, inputIds: ['input'], currentBytes: expect.any(Number) }));
    expect(prompt).not.toMatch(/obsolete|Treat historical messages/);
    expect(prompt.endsWith(text)).toBe(true);
    if (scenario === 'revoked') expect(prompt).not.toContain('old-context');
    else expect(prompt).toContain('from="dsh&quot; &lt;&amp;" to="codex" scope="c">\nold-context');
    if (scenario === 'success') {
      expect(commit).toHaveBeenCalledExactlyOnceWith({ ...key, token: 'key' });
      const { events } = HostEventLedger.readHandoff(agentHome, { ...key, limit: 64 });
      expect(JSON.stringify(events.filter(e => e.type === 'user/message'))).not.toContain('old-context');
      expect(events.filter(e => e.type === 'tool/result').map(e => e.data)).toMatchObject([
        { handoff_terminal: 'result', exit_code: 17 }, { handoff_terminal: 'result', changes: [{ path: 'file.ts' }] },
      ]);
      await runtime.request('configuration.apply', { ...cfg, mainRuntime: 'claude', provider: 'claude', revision: 'r2' });
      expect(handoffs.peek('a', 'c')).toBeNull();
    } else expect(commit).not.toHaveBeenCalled();
  } finally {
    await runtime.shutdown();
    handoffs.close();
  }
});

it('refreshes the current CLI wake without projecting over an unconfirmed handoff', async () => {
  const root = makeTempDir('nano-ack-');
  const cfg: AgentConfiguration = {
    agentId: 'a', agentHome: join(root, 'agent'), workspace: root, mainRuntime: 'codex',
    provider: 'codex', mode: 'global', revision: 'r', model: '',
  };
  const runtime = new CliMainRuntime({ agents: [cfg], executableOverrides: { codex: makeFakeEchoCodex(root) } });
  const prepare = vi.fn(async () => ({ managed: true, content: 'prior-context', token: 'first' }));
  const commit = vi.fn(async () => { throw new Error('lost acknowledgement'); });
  runtime.handle('product.handoff.prepare', prepare);
  runtime.handle('product.handoff.commit', commit);
  await runtime.start();
  try {
    await runtime.request('session.ensure', { sessionId: 's', agentId: 'a', conversationId: 'global:a', ownerId: 'owner', cwd: root, revision: 'r' });
    for (const inputId of ['a1', 'b2']) {
      await runtime.request('session.submit', { sessionId: 's', inputId, mode: 'followup',
        content: [{ type: 'text', text: inputId }], source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: inputId } });
      await runtime.drainAgent('a');
      const prompt = readFileSync(join(root, 'prompt'), 'utf8');
      expect(prompt.endsWith(inputId)).toBe(true);
      expect(prompt.includes('prior-context')).toBe(inputId === 'a1');
    }
    expect(commit).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenNthCalledWith(2, expect.objectContaining({ inputIds: ['b2'], scopeOnly: true }));
  } finally {
    await runtime.shutdown();
  }
});
