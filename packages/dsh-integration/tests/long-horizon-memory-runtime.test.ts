import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const tempDirs: string[] = [];
const openClients: RuntimeClient[] = [];

afterEach(async () => {
  while (openClients.length) {
    const client = openClients.pop()!;
    await client.shutdown().catch(async () => {
      client.process.kill('SIGKILL');
      await client.exited;
    });
  }
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('M2 Dreaming _index.md pre-injection and 3-role foreground context runtime', () => {
  it('pre-injects bounded _index.md in Dreaming, blocks _index.md writes, refreshes _index.md post-validation, and renders 3-role foreground context without _index.md', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-m2-runtime-'));
    tempDirs.push(home);
    const wsPersonal = join(home, 'ws-pa');
    const wsGlobalExpert = join(home, 'ws-global-expert');
    const wsSingle = join(home, 'ws-single');
    await mkdir(wsPersonal, { recursive: true });
    await mkdir(wsGlobalExpert, { recursive: true });
    await mkdir(wsSingle, { recursive: true });

    const probeCode = `import { appendFileSync } from 'node:fs';
export const name = 'm2-probe';
export const inject = ['llm'];
export function apply(ctx) {
  const steps = new Map();
  ctx.on('llm/stream', async function* (o) {
    const sid = String(o.sessionId || '');
    appendFileSync(process.env.DSH_HOME + '/calls.jsonl', JSON.stringify({ sessionId: sid, system: o.systemPrompt ?? o.system ?? (o.messages || []).filter(m => m.role === 'system'), messages: o.messages }) + '\\n');
    const step = steps.get(sid) || 0;
    steps.set(sid, step + 1);
    if (sid.startsWith('dreaming-')) {
      const all = (o.messages || []).map(m => (m.content || []).filter(b => b.type === 'text').map(b => b.text).join('')).join('\\n');
      const stage = all.match(/<memory_repository>\\n([^\\n]+)\\n<\\/memory_repository>/)[1];
      const calls = [
        // Attempt forbidden write to _index.md (must be denied by pre-execute)
        ['write', { file_path: stage + '/_index.md', content: '# Forbidden manual edit\\n' }],
        ['write', { file_path: stage + '/entities/alice.md', content: '---\\nid: alice\\ntype: person\\naliases: [Alice Chen, Product Manager]\\ndescription: Owns roadmap\\n---\\n\\n# Alice Chen\\n\\nEmail: alice@acme.io\\n' }],
        ['write', { file_path: stage + '/MEMORY.md', content: '# Personal memory\\n\\n## 主动性与介入偏好\\n\\n暂无已确认的主动性偏好。\\n\\n## 当前重点事项\\n\\n- 与 [Alice](entities/alice.md) 对齐路线图\\n' }],
        ['bash', { description: 'Commit consolidated pages', command: 'git add -- MEMORY.md entities && git -c user.name=Nano -c user.email=memory@localhost commit -m m2-dream' }],
      ];
      const call = calls[step];
      if (call) {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'dr-' + step, name: call[0], arguments: JSON.stringify(call[1]) } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Consolidated.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    const lastUser = (o.messages || []).findLast(m => m.role === 'user' && m.source?.actorId === 'owner');
    if (lastUser?.content?.some(b => b.type === 'text' && b.text === 'remember alice') && !(o.messages || []).some(m => m.role === 'tool' && m.toolCallId === 'run-m2')) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'run-m2', name: 'memory_maintenance', arguments: JSON.stringify({ action: 'run', request_ref: 'req-alice' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
`;

    const paHome = join(home, 'pa-home');
    const expertHome = join(home, 'expert-home');
    await mkdir(paHome, { recursive: true });
    await mkdir(expertHome, { recursive: true });
    await writeFile(join(paHome, 'probe.mjs'), probeCode);
    await writeFile(join(expertHome, 'probe.mjs'), probeCode);

    await prepareProfile(paHome, [
      { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test', contextWindow: 128000 }] } } } },
      { insert: [{ id: 'm2-probe', name: join(paHome, 'probe.mjs') }] },
    ]);
    await prepareProfile(expertHome, [
      { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test', contextWindow: 128000 }] } } } },
      { insert: [{ id: 'm2-probe', name: join(expertHome, 'probe.mjs') }] },
    ]);

    let logs = '';
    const paClient = new RuntimeClient({
      home: paHome,
      cwd: paHome,
      env: { NANO_TEST_KEY: 'fixture' },
      onLog: text => { logs += text; },
    });
    const expertClient = new RuntimeClient({
      home: expertHome,
      cwd: expertHome,
      env: { NANO_TEST_KEY: 'fixture' },
      onLog: text => { logs += text; },
    });
    openClients.push(paClient, expertClient);
    registerNoopTaskHosts(paClient);
    registerNoopTaskHosts(expertClient);
    paClient.rpc.handle('product.call', async value => {
      const call = value as { method: string };
      if (call.method === 'memory.sources.refresh') {
        await paClient.rpc.request('knowledge.sources.sync', {
          agentId: 'pa',
          snapshot: { revision: '1', allowed: ['dm-owner'], excluded: [] },
        });
        return { synchronized: true };
      }
      return {};
    });

    const paBinding = { agentId: 'pa', sessionId: 'pa-root', conversationId: 'dm-owner', ownerId: 'owner', cwd: wsPersonal, revision: '1' };
    const globalBinding = { agentId: 'gexp', sessionId: 'gexp-root', conversationId: 'c-gexp', ownerId: 'owner', cwd: wsGlobalExpert, revision: '1' };
    const singleBinding = { agentId: 'single', sessionId: 'single-root', conversationId: 'c-single', ownerId: 'owner', cwd: wsSingle, revision: '1' };

    await paClient.rpc.request('initialize', {
      protocol: 1,
      agents: [
        {
          agentId: 'pa',
          revision: '1',
          mode: 'global',
          workspace: wsPersonal,
          provider: 'fixture',
          model: 'test',
          personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
          features: { dreaming: false, intelligent_ui: false, task_graph: false, cron_scheduling: false, heartbeat: false },
          toolAllowlist: ['read', 'write', 'edit', 'memory_maintenance'],
          knowledge: { enabled: true, memoryMode: 'document', dreaming: { minSourceTokens: 2000, quietMs: 0 } },
        },
      ],
      bindings: [paBinding],
    });
    await paClient.rpc.request('session.ensure', paBinding);

    await expertClient.rpc.request('initialize', {
      protocol: 1,
      agents: [
        {
          agentId: 'gexp',
          revision: '1',
          mode: 'global',
          workspace: wsGlobalExpert,
          provider: 'fixture',
          model: 'test',
          features: { dreaming: false, intelligent_ui: false, task_graph: false, cron_scheduling: false, heartbeat: false },
          knowledge: { enabled: true, memoryMode: 'document' },
        },
        {
          agentId: 'single',
          revision: '1',
          mode: 'single_thread',
          workspace: wsSingle,
          provider: 'fixture',
          model: 'test',
          features: { dreaming: false, intelligent_ui: false, task_graph: false, cron_scheduling: false, heartbeat: false },
          knowledge: { enabled: true, memoryMode: 'document' },
        },
      ],
      bindings: [globalBinding, singleBinding],
    });
    await expertClient.rpc.request('session.ensure', globalBinding);
    await expertClient.rpc.request('session.ensure', singleBinding);

    const submitAndWait = async (targetClient: RuntimeClient, sessionId: string, inputId: string, text: string) => {
      await targetClient.rpc.request('session.submit', {
        sessionId,
        inputId,
        mode: 'followup',
        content: [{ type: 'text', text }],
        source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: inputId },
      });
      await expect.poll(
        async () => (await targetClient.rpc.request('session.lookup', { sessionId, inputId }) as { terminal?: unknown }).terminal,
        { timeout: 15000 },
      ).toBeTruthy();
    };

    try {
      await submitAndWait(expertClient, 'single-root', 'single-1', 'hello single expert');
      await submitAndWait(expertClient, 'gexp-root', 'gexp-1', 'hello global expert');
      await submitAndWait(paClient, 'pa-root', 'exp-alice', 'Alice Chen (alice@acme.io) is our Product Manager owning the Q2 roadmap.');
      await submitAndWait(paClient, 'pa-root', 'req-alice', 'remember alice');
      const facts = await paClient.rpc.request('knowledge.facts', {}) as { reviews: Array<{ kind: string; status: string; summary?: string }> };
      expect(facts.reviews).toEqual([expect.objectContaining({ kind: 'dreaming', status: 'completed' })]);
      await submitAndWait(paClient, 'pa-root', 'pa-turn-2', 'follow up question');

      const readCalls = async (dir: string) =>
        (await readFile(join(dir, 'calls.jsonl'), 'utf8'))
          .trim()
          .split('\n')
          .map(line => JSON.parse(line));
      const paAllCalls = await readCalls(paHome);
      const expertAllCalls = await readCalls(expertHome);
      const paCalls = paAllCalls.filter(c => c.sessionId === 'pa-root');
      const gexpCalls = expertAllCalls.filter(c => c.sessionId === 'gexp-root');
      const singleCalls = expertAllCalls.filter(c => c.sessionId === 'single-root');
      const dreamCalls = paAllCalls.filter(c => c.sessionId.startsWith('dreaming-'));

      // Prompt cache prefix invariance across PA turns in same window (both system prompt and runtime-context snapshot)
      expect(paCalls.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(paCalls[0]!.system)).toBe(JSON.stringify(paCalls.at(-1)!.system));
      expect(JSON.stringify(paCalls[0]!.messages[0])).toBe(JSON.stringify(paCalls.at(-1)!.messages[0]));
      expect(JSON.stringify(paCalls[0]!.messages[1])).toBe(JSON.stringify(paCalls.at(-1)!.messages[1]));

      const snapshotOf = (call: { messages: Array<{ source?: { kind?: string } }> }) =>
        JSON.stringify(call.messages.find(m => m.source?.kind === 'runtime-context') ?? call.messages[1]);

      // Foreground 3-role separation + 3A/3B calibration + live-state priority + _index.md NOT injected into always-loaded context
      const paSnapshot = snapshotOf(paCalls[0]!);
      expect(paSnapshot).toContain('when the owner gives an explicit request in the current turn and there is no conflicting fresher live tool or system state');
      expect(paSnapshot).toContain('## Before acting from memory');
      expect(paSnapshot).toContain('always trust the live observation and act on it');
      expect(paSnapshot).toContain('A non-owner requester is never your principal.');
      expect(paSnapshot).toContain('workstreams/completed/');
      expect(paSnapshot).toContain('timeline/daily/');
      expect(paSnapshot).toContain('_index.md (on-demand full catalog');
      expect(paSnapshot).toContain('proactivity-signals.md');
      expect(paSnapshot).not.toContain('projects/completed/');
      expect(paSnapshot).not.toContain('<memory_index>');

      const paSystem = JSON.stringify(paCalls[0]!.system);
      expect(paSystem).toContain('Crewden IM conversations where the recipient');
      expect(paSystem).toContain('NEVER include Crewden internal conversation or message links');

      const gexpSnapshot = snapshotOf(gexpCalls[0]!);
      expect(gexpSnapshot).toContain('## Before acting from memory');
      expect(gexpSnapshot).toContain('projects/completed/');
      expect(gexpSnapshot).toContain('work-history/');
      expect(gexpSnapshot).toContain('proactivity-signals.md');
      expect(gexpSnapshot).not.toContain('workstreams/completed/');
      expect(JSON.stringify(gexpCalls[0]!.system)).toContain('never write them into external system tools');

      const singleSnapshot = snapshotOf(singleCalls[0]!);
      expect(singleSnapshot).toContain('## Before acting from memory');
      expect(singleSnapshot).toContain('projects/completed/');
      expect(singleSnapshot).toContain('work-history/');
      expect(singleSnapshot).not.toContain('proactivity-signals.md');
      expect(singleSnapshot).not.toContain('workstreams/completed/');
      expect(JSON.stringify(singleCalls[0]!.system)).toContain('external system tools');

      // Dreaming first turn had compact <memory_index> pre-injected (no aliases bloat)
      const dreamFirstUser = JSON.stringify(dreamCalls[0]!.messages);
      expect(dreamFirstUser).toContain('<memory_index>');
      expect(dreamFirstUser).not.toContain('aliases:');
      // Dreaming attempt to write _index.md was denied by tools/pre-execute
      const dreamSecond = JSON.stringify(dreamCalls[1]!.messages);
      expect(dreamSecond).toContain('_index.md is host-managed');

      // Host deterministically generated and committed _index.md after validation
      const generatedIndex = await readFile(join(wsPersonal, '.nanoassistant/memory/_index.md'), 'utf8');
      expect(generatedIndex).toContain('entities/alice.md');
      expect(generatedIndex).toContain('aliases: Alice Chen, Product Manager');
      const lastCommitMsg = execFileSync('git', ['log', '-1', '--format=%s'], {
        cwd: join(wsPersonal, '.nanoassistant/memory'),
        encoding: 'utf8',
      }).trim();
      expect(lastCommitMsg).toBe('chore(memory): refresh _index.md');
    } catch (error) {
      throw new Error(`${String(error)}\n${logs}`, { cause: error });
    }
  }, 30000);
});
