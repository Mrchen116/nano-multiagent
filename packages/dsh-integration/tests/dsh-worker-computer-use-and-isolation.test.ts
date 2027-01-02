import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { syncBuiltinSkills } from '@nano/personal-assistant';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('auto-grants computer_use to a DSH worker without computer_request_ref, keeps it across owner follow-ups, fails closed on external events, and isolates root_only skills/tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-dsh-worker-parity-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  try {
    const repo = join(dir, 'repo');
    const agentHome = join(dir, 'owner', 'agents', 'alpha');
    const builtinRoot = join(dir, 'owner', 'builtin-skills');
    const runtimeHome = join(dir, 'runtime');
    await mkdir(repo, { recursive: true });
    await mkdir(runtimeHome, { recursive: true });
    await syncBuiltinSkills(builtinRoot);

    await writeFile(
      join(runtimeHome, 'fixture.mjs'),
      `import { appendFileSync } from 'node:fs';
export const name = 'dsh-worker-parity-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  const steps = new Map();
  let delegatedWorkerId = null;
  let sentOwnerFollowUp = false;
  let sentExtFollowUp = false;
  ctx.on('llm/stream', async function* (o) {
    const n = steps.get(o.sessionId) || 0;
    steps.set(o.sessionId, n + 1);
    const toolNames = (o.tools || []).map(t => t.name).sort();
    const delegateTool = (o.tools || []).find(t => t.name === 'delegate_worker');
    const textAll = JSON.stringify(o.messages || []);
    const toolMessages = (o.messages || []).filter(m => m.role === 'tool').map(m => ({ id: m.toolCallId, isError: Boolean(m.isError), text: JSON.stringify(m.content) }));
    appendFileSync(process.env.DSH_HOME + '/trace.jsonl', JSON.stringify({
      sessionId: o.sessionId,
      step: n,
      tools: toolNames,
      toolMessages,
      hasComputerRefParam: Boolean(delegateTool?.parameters?.properties?.computer_request_ref),
      hasNanoMemorySkill: textAll.includes('nano-memory'),
      hasComputerUseSkill: textAll.includes('nano-computer-use'),
      hasCuaDriverSkill: textAll.includes('cua-driver'),
    }) + '\\n');
    if (o.sessionId !== 'root-a') delegatedWorkerId = o.sessionId;
    if (o.sessionId === 'root-a') {
      if (n === 0) {
        yield {
          type: 'block-end', index: 0,
          block: {
            type: 'tool-call', id: 'call-delegate-1', name: 'delegate_worker',
            arguments: JSON.stringify({ action: 'start', label: 'Browser check', message: 'Check browser capabilities', runtime: 'dsh' }),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (n === 1) {
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'delegated' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      } else if (!sentOwnerFollowUp && delegatedWorkerId && textAll.includes('Owner follow-up check')) {
        sentOwnerFollowUp = true;
        yield {
          type: 'block-end', index: 0,
          block: {
            type: 'tool-call', id: 'call-delegate-2', name: 'delegate_worker',
            arguments: JSON.stringify({ action: 'send', worker_id: delegatedWorkerId, message: 'Continue browser check for owner' }),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (!sentExtFollowUp && delegatedWorkerId && textAll.includes('Untrusted webhook event')) {
        sentExtFollowUp = true;
        yield {
          type: 'block-end', index: 0,
          block: {
            type: 'tool-call', id: 'call-delegate-3', name: 'delegate_worker',
            arguments: JSON.stringify({ action: 'send', worker_id: delegatedWorkerId, message: 'Handle webhook follow-up' }),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
      return;
    }
    // First-level DSH worker session
    if (n === 0) {
      yield {
        type: 'block-end', index: 0,
        block: {
          type: 'tool-call', id: 'worker-cu-1', name: 'computer_use',
          arguments: JSON.stringify({ surface: 'browser', action: 'describe' }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else if (n === 1) {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'browser described ok' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } else if (n === 2) {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'owner follow-up still has computer_use' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } else {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'external follow-up has no computer_use' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  });
}`,
    );

    await prepareProfile(runtimeHome, [
      { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }] } } } },
      { insert: [{ id: 'dsh-worker-parity-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
    ]);

    client = new RuntimeClient({ home: runtimeHome, cwd: runtimeHome, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
    registerNoopTaskHosts(client);
    const skillRoots = [
      { path: join(repo, '.agents', 'skills'), source: 'project' as const, audience: 'shared' as const },
      { path: join(builtinRoot, 'root'), source: 'builtin' as const, audience: 'root_only' as const },
      { path: join(builtinRoot, 'shared'), source: 'builtin' as const, audience: 'shared' as const },
      { path: join(builtinRoot, 'computer'), source: 'builtin' as const, audience: 'computer_use' as const },
    ];
    const binding = { sessionId: 'root-a', agentId: 'alpha', ownerId: 'owner', cwd: repo, revision: '1' };
    await client.rpc.request('initialize', {
      protocol: 1,
      workerCatalog: [{
        runtime: 'dsh',
        enabled: true,
        available: true,
        resolved_path: null,
        detail: 'Built-in DSH runtime',
        model_probe_status: 'ready',
        default_model: 'fixture:test',
        models: [{ id: 'fixture:test', display_name: 'test' }],
        checked_at: null,
      }],
      registeredDshModels: [{ provider: 'fixture', model: 'test', name: 'fixture:test' }],
      agents: [{
        agentId: 'alpha',
        agentHome,
        workspace: repo,
        mode: 'global',
        workerRuntime: 'dsh',
        workerRuntimes: ['dsh'],
        revision: '1',
        provider: 'fixture',
        model: 'test',
        features: { dreaming: false },
        approval: { enabled: true, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: [], denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 60, unattendedFallback: 'deny', allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: dir },
        skillRoots,
        toolAllowlist: ['read', 'skill', 'computer_use', 'plugin_manager', 'workflow', 'task_graph', 'events'],
      }],
      bindings: [binding],
    });
    await client.rpc.request('session.ensure', binding);
    await client.rpc.request('session.submit', {
      sessionId: 'root-a',
      inputId: 'owner-msg-1',
      mode: 'followup',
      content: [{ type: 'text', text: 'Please check browser capabilities for me.' }],
      source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'owner-msg-1', computerOwnerRequest: 'owner-msg-1', directHumanText: 'Please check browser capabilities for me.' },
    });

    await expect.poll(async () => {
      const raw = await readFile(join(runtimeHome, 'trace.jsonl'), 'utf8').catch(() => '');
      const rows = raw.trim() ? raw.trim().split('\n').map(l => JSON.parse(l)) : [];
      return rows.some(r => r.sessionId !== 'root-a' && r.step >= 1);
    }, { timeout: 15_000 }).toBe(true);

    // Owner follow-up without any computer_request_ref keeps computer_use on the DSH worker
    await expect.poll(async () => (await client!.rpc.request('session.status', { sessionId: 'root-a' }) as { status: string }).status, { timeout: 10_000 }).toBe('idle');
    await client.rpc.request('session.submit', {
      sessionId: 'root-a',
      inputId: 'owner-msg-2',
      mode: 'followup',
      content: [{ type: 'text', text: 'Owner follow-up check' }],
      source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'owner-msg-2', computerOwnerRequest: 'owner-msg-2', directHumanText: 'Owner follow-up check' },
    });

    await expect.poll(async () => {
      const raw = await readFile(join(runtimeHome, 'trace.jsonl'), 'utf8').catch(() => '');
      const rows = raw.trim() ? raw.trim().split('\n').map(l => JSON.parse(l)) : [];
      return rows.some(r => r.sessionId !== 'root-a' && r.step >= 2);
    }, { timeout: 15_000 }).toBe(true);

    // External event follow-up fails closed and revokes computer_use from the DSH worker
    await expect.poll(async () => (await client!.rpc.request('session.status', { sessionId: 'root-a' }) as { status: string }).status, { timeout: 10_000 }).toBe('idle');
    await client.rpc.request('session.submit', {
      sessionId: 'root-a',
      inputId: 'ext-msg-3',
      mode: 'followup',
      content: [{ type: 'text', text: 'Untrusted webhook event' }],
      source: { kind: 'system', actorId: 'system', channel: 'external_event', messageId: 'ext-msg-3' },
    });

    await expect.poll(async () => {
      const raw = await readFile(join(runtimeHome, 'trace.jsonl'), 'utf8').catch(() => '');
      const rows = raw.trim() ? raw.trim().split('\n').map(l => JSON.parse(l)) : [];
      return rows.some(r => r.sessionId !== 'root-a' && r.step >= 3);
    }, { timeout: 15_000 }).toBe(true);

    const rows = (await readFile(join(runtimeHome, 'trace.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    const rootTrace = rows.find(r => r.sessionId === 'root-a' && r.step === 0);
    const workerTrace0 = rows.find(r => r.sessionId !== 'root-a' && r.step === 0);
    const workerTrace1 = rows.find(r => r.sessionId !== 'root-a' && r.step === 1);
    const workerTrace2 = rows.find(r => r.sessionId !== 'root-a' && r.step === 2);
    const workerTrace3 = rows.find(r => r.sessionId !== 'root-a' && r.step === 3);
    expect(rootTrace).toBeDefined();
    expect(workerTrace0).toBeDefined();
    expect(workerTrace1).toBeDefined();
    expect(workerTrace2).toBeDefined();
    expect(workerTrace3).toBeDefined();

    // 1. delegate_worker exposes zero computer_request_ref parameter
    expect(rootTrace.hasComputerRefParam).toBe(false);

    // 2. DSH Worker automatically received computer_use and executed describe cleanly without ref param
    expect(workerTrace0.tools).toContain('computer_use');
    const cuResult = workerTrace1.toolMessages.find((m: any) => m.id === 'worker-cu-1');
    expect(cuResult).toBeDefined();
    expect(cuResult.isError).toBe(false);
    expect(cuResult.text).toContain('Actions and fields:');

    // 3. Hard isolation: DSH Worker has NO main-agent-exclusive tools and NO root_only skills
    for (const forbidden of ['inbox', 'plugin_manager', 'workflow', 'task_graph', 'events', 'crewden', 'agent_creation', 'agent_management', 'memory_maintenance']) {
      expect(workerTrace0.tools).not.toContain(forbidden);
    }
    expect(workerTrace0.hasNanoMemorySkill).toBe(false);
    expect(workerTrace0.hasComputerUseSkill).toBe(true);
    expect(workerTrace0.hasCuaDriverSkill).toBe(false);

    // 4. Owner follow-up send without ref keeps computer_use available
    expect(workerTrace2.tools).toContain('computer_use');

    // 5. External event follow-up fails closed and removes computer_use from DSH worker
    expect(workerTrace3.tools).not.toContain('computer_use');
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    vi.unstubAllEnvs();
    await client?.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
