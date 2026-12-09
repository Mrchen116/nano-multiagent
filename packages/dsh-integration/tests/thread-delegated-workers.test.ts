import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { normalizeThreadReplyArguments } from '../src/message-arguments.js';
import { buildCliSkillContext } from '../src/local-workers/cli-skills.js';
import { hostedWorkerMcp } from '../src/local-workers/worker-permissions.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

describe('thread-delegated worker helpers', () => {
  it('normalizes thread_reply interactive OpenUI payloads and strips target', () => {
    const normalized = normalizeThreadReplyArguments({
      text: 'Summary',
      interactive: { source: 'Card { Text("Hi") }' },
    }) as Record<string, any>;
    expect(normalized.text).toBe('Summary');
    expect(normalized.interactive).toMatchObject({
      format: 'openui',
      catalog_version: 'nano-iui-1',
      source: 'Card { Text("Hi") }',
    });
    expect(() => normalizeThreadReplyArguments({ target: 'c1', text: 'bad' })).toThrow();
    expect(() => normalizeThreadReplyArguments({})).toThrow();
  });

  it('prioritizes nano-interactive-ui at priority 0 in CLI skill context', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-cli-skill-prio-'));
    try {
      const builtinRoot = join(dir, 'builtin');
      const userRoot = join(dir, 'user');
      await mkdir(join(builtinRoot, 'nano-interactive-ui'), { recursive: true });
      await writeFile(
        join(builtinRoot, 'nano-interactive-ui', 'SKILL.md'),
        '---\nname: nano-interactive-ui\ndescription: Interactive OpenUI cards\n---\nUse OpenUI',
      );
      for (let i = 0; i < 45; i++) {
        const name = `aaa-user-skill-${String(i).padStart(2, '0')}`;
        await mkdir(join(userRoot, name), { recursive: true });
        await writeFile(join(userRoot, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Filler ${i}\n---\nBody`);
      }
      const ctx = await buildCliSkillContext(
        {
          agentId: 'a',
          mode: 'global',
          provider: 'p',
          model: 'm',
          features: { intelligent_ui: true },
          skillRoots: [
            { path: userRoot, source: 'user', audience: 'all' },
            { path: builtinRoot, source: 'builtin', audience: 'all' },
          ],
        },
        'claude',
      );
      expect(ctx.instructionsSuffix).toContain('nano-interactive-ui');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('replaces nano-parent with nano-thread MCP across all external CLI runtimes', () => {
    const base = { command: 'node', args: ['bridge.js', '--mcp', '/tmp/s'], env: {} };
    const thread = { command: 'node', args: ['bridge.js', '--thread-mcp', '/tmp/s'], env: { NANO_WORKER_THREAD_KEY: 'secret-k' } };
    const mcp = hostedWorkerMcp(base, undefined, undefined, thread);
    expect(mcp.map(entry => entry.server)).toEqual(['nano-thread']);
    expect(mcp[0]?.launch.env).toEqual({ NANO_WORKER_THREAD_KEY: 'secret-k' });
    expect(mcp[0]?.tools).toEqual(['thread_read', 'thread_reply', 'parent_report', 'thread_handback']);
  });
});

describe('thread-delegated workers runtime integration', () => {
  it('mounts 4 tools on DSH PA thread worker under explicit toolAllowlist, emits non-conflict prompt, suppresses routine subagent-settled, and hands back cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-dsh-thread-worker-'));
    let client: RuntimeClient | undefined;
    let logs = '';
    const productCalls: Array<{ method: string; args: Record<string, unknown> }> = [];
    try {
      const repo = join(dir, 'repo');
      const runtimeHome = join(dir, 'runtime');
      await mkdir(repo, { recursive: true });
      await mkdir(runtimeHome, { recursive: true });

      const capturePath = join(dir, 'dsh-capture.json');
      await writeFile(
        join(runtimeHome, 'fixture.mjs'),
        `import { writeFileSync } from 'node:fs';
export const name = 'dsh-thread-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  let rootTurns = 0;
  let workerTurns = 0;
  const captured = { rootTurns: 0, workerToolsTurn1: [], workerSystemTurn1: '', workerTurn2Prompt: '', rootWakeTexts: [] };
  ctx.on('llm/stream', async function* (o) {
    if (o.sessionId === 'root-pa') {
      rootTurns++;
      captured.rootTurns = rootTurns;
      if (rootTurns === 1) {
        yield {
          type: 'block-end', index: 0,
          block: {
            type: 'tool-call', id: 'call-deleg-1', name: 'delegate_worker',
            arguments: JSON.stringify({
              action: 'start', label: 'Owner DM deep dive', message: 'Work with owner directly',
              runtime: 'dsh', thread_target: 'c_dm:m_root',
            }),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      const lastUser = (o.messages ?? []).filter(m => m.role === 'user').map(m => JSON.stringify(m.content)).join('\\n');
      captured.rootWakeTexts.push(lastUser);
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(captured));
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'root-done' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    workerTurns++;
    if (workerTurns === 1) {
      captured.workerToolsTurn1 = (o.tools ?? []).map(t => t.name).sort();
      captured.workerSystemTurn1 = JSON.stringify((o.messages ?? []).filter(m => m.role === 'system' || m.role === 'developer'));
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(captured));
      yield {
        type: 'block-end', index: 0,
        block: { type: 'tool-call', id: 'w-reply-1', name: 'thread_reply', arguments: JSON.stringify({ text: 'Hello directly from worker' }) },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (workerTurns === 2) {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'waiting for user follow-up' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    if (workerTurns === 3) {
      captured.workerTurn2Prompt = JSON.stringify((o.messages ?? []).at(-1)?.content ?? '');
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(captured));
      yield {
        type: 'block-end', index: 0,
        block: {
          type: 'tool-call', id: 'w-handback-1', name: 'thread_handback',
          arguments: JSON.stringify({ status: 'done', summary: 'Finished owner plan', worth_remembering: 'Owner prefers concise bullets' }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'handed back' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`,
      );

      await prepareProfile(runtimeHome, [
        { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }] } } } },
        { insert: [{ id: 'dsh-thread-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
      ]);

      client = new RuntimeClient({ home: runtimeHome, cwd: runtimeHome, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
      registerNoopTaskHosts(client);
      let boundWorkerId = '';
      client.rpc.handle('product.call', async (req: any) => {
        productCalls.push({ method: req.method, args: req.args });
        if (req.method === 'thread_delegation.bind') {
          boundWorkerId = String(req.args.worker_id);
          return {
            ok: true,
            worker_id: boundWorkerId,
            thread_target: 'c_dm:m_root',
            canonical_thread_target: 'conv-dm:msg-root',
            conversation_id: 'conv-dm',
            conversation_name: 'Owner DM',
            conversation_type: 'direct',
          };
        }
        if (req.method === 'send_message.context') {
          return { target: req.args.target, sender: { type: 'agent', agent_id: 'pa-1' }, recipient: { kind: 'owner' }, channel: 'web' };
        }
        if (req.method === 'worker.thread.reply') {
          return { status: 'sent', message_id: 'm_w1', thread_target: 'c_dm:m_root' };
        }
        if (req.method === 'worker.thread.handback') {
          return {
            ok: true,
            released: true,
            worker_id: req.args.worker_id,
            label: 'Owner DM deep dive',
            thread_target: 'conv-dm:msg-root',
            short_thread_target: 'c_dm:m_root',
            status: req.args.status ?? 'done',
            summary: req.args.summary,
            worth_remembering: req.args.worth_remembering,
            replayed_count: 0,
          };
        }
        return {};
      });

      const binding = { agentId: 'pa-1', sessionId: 'root-pa', ownerId: 'owner-1', cwd: repo, revision: '1' };
      await client.rpc.request('initialize', {
        protocol: 1,
        workerCatalog: [
          { runtime: 'dsh', enabled: true, available: true, resolved_path: null, detail: 'DSH', model_probe_status: 'ready', default_model: 'fixture:test', models: [{ id: 'fixture:test' }], checked_at: null },
        ],
        registeredDshModels: [{ provider: 'fixture', model: 'test', name: 'fixture:test' }],
        agents: [{
          agentId: 'pa-1',
          mode: 'global',
          provider: 'fixture',
          model: 'test',
          workspace: repo,
          revision: '1',
          toolAllowlist: ['read'],
          workerRuntime: 'dsh',
          workerRuntimes: ['dsh'],
          features: { dreaming: false },
          personal: { bindingId: 'b-1', ownerId: 'owner-1', conversationId: 'conv-dm', epoch: 1 },
          approval: {
            enabled: true, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: ['delegate_worker'],
            denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 30, unattendedFallback: 'deny',
            allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: dir,
          },
        }],
        bindings: [binding],
      });
      await client.rpc.request('session.ensure', binding);
      await client.rpc.request('session.submit', {
        sessionId: 'root-pa',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Delegate this owner DM thread' }],
        source: { kind: 'human', channel: 'web', actorId: 'owner-1', messageId: 'm_root', directHumanText: 'Delegate this owner DM thread' },
      });

      // Wait until worker finishes turn 1 reply and settles silently without waking root a 3rd time.
      await vi.waitFor(async () => {
        expect(productCalls.some(c => c.method === 'worker.thread.reply')).toBe(true);
      }, { timeout: 5_000 });
      await new Promise(r => setTimeout(r, 300));

      const afterTurn1 = JSON.parse(await readFile(capturePath, 'utf8'));
      // Under explicit toolAllowlist: ['read'], all 4 thread worker tools are STILL mounted.
      for (const name of ['thread_read', 'thread_reply', 'parent_report', 'thread_handback']) {
        expect(afterTurn1.workerToolsTurn1).toContain(name);
      }
      // PA prompt does NOT contain the conflicting "Only the bound root PA ... delivers public replies" sentence.
      expect(afterTurn1.workerSystemTurn1).toContain('bound owner 1:1 DM thread');
      expect(afterTurn1.workerSystemTurn1).not.toContain('Only the bound root PA queries product conversations, delivers public replies');
      // Routine worker turn completion did NOT wake root again (only turn 1 dispatch + turn 2 post-tool ack).
      expect(afterTurn1.rootTurns).toBeLessThanOrEqual(2);

      // Deliver turn 2 user message straight to DSH worker -> worker calls thread_handback -> single structured wake to root.
      const deliverRes = await client.rpc.request('worker.thread.deliver', {
        agentId: 'pa-1',
        sessionId: 'root-pa',
        workerId: boundWorkerId,
        threadTarget: 'conv-dm:msg-root',
        messageId: 'm_u2',
        mode: 'user_message',
        text: '[Thread message] Thanks, wrap it up!',
      });
      expect(deliverRes.delivered).toBe(true);

      await vi.waitFor(async () => {
        const cap = JSON.parse(await readFile(capturePath, 'utf8'));
        expect(cap.rootWakeTexts.some((t: string) => t.includes('[Thread handback | status=done'))).toBe(true);
      }, { timeout: 15_000 });
      await new Promise(r => setTimeout(r, 300));

      const finalCap = JSON.parse(await readFile(capturePath, 'utf8'));
      expect(finalCap.workerTurn2Prompt).toContain('Thanks, wrap it up!');
      expect(finalCap.rootWakeTexts.some((t: string) => t.includes('Owner prefers concise bullets'))).toBe(true);
      expect(finalCap.rootWakeTexts.some((t: string) => t.includes('[Worker usage:'))).toBe(true);
      // No duplicate subagent-settled wake after handback (root received only the single handback wake).
      const handbackWakes = finalCap.rootWakeTexts.filter((t: string) => t.includes('[Thread handback'));
      expect(handbackWakes).toHaveLength(1);
    } catch (error) {
      const obs = await client?.rpc.request('session.observe', { sessionId: 'root-pa' }).catch(e => String(e)) as any;
      const summary = obs?.events?.filter((e: any) => !['system/message', 'user/message', 'request/header'].includes(e.type)).map((e: any) => ({ type: e.type, data: e.data }));
      throw new Error(`${String(error)}\nproductCalls=${JSON.stringify(productCalls)}\nobs=${JSON.stringify(summary).slice(0, 4000)}\nlogs=${logs}`, { cause: error });
    } finally {
      await client?.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('wires external Claude CLI nano-thread MCP via 0o600 temp file (no key in argv), keeps thread worker alive across root session.cancel, and enforces non-owner fail-closed approval', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-cli-thread-worker-'));
    let client: RuntimeClient | undefined;
    let logs = '';
    try {
      const repo = join(dir, 'repo');
      const runtimeHome = join(dir, 'runtime');
      const fakeBin = join(dir, 'bin');
      await mkdir(repo, { recursive: true });
      await mkdir(runtimeHome, { recursive: true });
      await mkdir(fakeBin, { recursive: true });

      const claudeScript = join(fakeBin, 'claude');
      const capturePath = join(dir, 'claude-thread-capture.json');
      await writeFile(
        claudeScript,
        `#!${process.execPath}
const { readFileSync, statSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const argv = process.argv.slice(2);
const sidIdx = Math.max(argv.indexOf('--session-id'), argv.indexOf('--resume'));
const cliSessionId = sidIdx >= 0 ? argv[sidIdx + 1] : 'fake-claude-thread-sess';
const mcpIdx = argv.indexOf('--mcp-config');
const mcpArg = mcpIdx >= 0 ? argv[mcpIdx + 1] : '';
const isFile = mcpArg.endsWith('.json');
const fileMode = isFile ? (statSync(mcpArg).mode & 0o777) : null;
const mcpConfig = isFile ? JSON.parse(readFileSync(mcpArg, 'utf8')) : JSON.parse(mcpArg);
const threadServer = mcpConfig.mcpServers?.['nano-thread'];

async function runThreadMcp() {
  const child = spawn(threadServer.command, threadServer.args, {
    env: { ...process.env, ...threadServer.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', line => {
    const parsed = JSON.parse(line);
    pending.get(parsed.id)?.(parsed);
    pending.delete(parsed.id);
  });
  const call = (id, method, params = {}) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('mcp timeout: ' + method)), 8000);
    pending.set(id, msg => { clearTimeout(t); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
  });
  try {
    await call(1, 'initialize', { protocolVersion: '2025-03-26' });
    const listRes = await call(2, 'tools/list');
    const replyRes = await call(3, 'tools/call', { name: 'thread_reply', arguments: { text: 'Trying group reply' } });
    return { listed: (listRes.result?.tools ?? []).map(t => t.name).sort(), replyRes: replyRes.result };
  } finally {
    child.kill('SIGTERM');
  }
}

(async () => {
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'control_request') {
      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');
      continue;
    }
    if (msg.type === 'user') {
      const mcpResult = await runThreadMcp();
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({
        argv,
        isFile,
        fileMode,
        mcpServers: Object.keys(mcpConfig.mcpServers ?? {}),
        mcpResult,
      }));
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: cliSessionId, model: 'claude-test' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', session_id: cliSessionId, is_error: false, result: 'cli-turn-done' }) + '\\n');
    }
  }
})();
`,
      );
      await chmod(claudeScript, 0o755);

      await writeFile(
        join(runtimeHome, 'fixture.mjs'),
        `export const name = 'cli-thread-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  let dispatched = false;
  ctx.on('llm/stream', async function* (o) {
    if (o.sessionId === 'root-cli-thread' && !dispatched) {
      dispatched = true;
      yield {
        type: 'block-end', index: 0,
        block: {
          type: 'tool-call', id: 'call-cli-thread-1', name: 'delegate_worker',
          arguments: JSON.stringify({
            action: 'start', label: 'Group thread via Claude', message: 'Handle group thread',
            runtime: 'claude', thread_target: 'c_grp:m_root',
          }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`,
      );

      await prepareProfile(runtimeHome, [
        { id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_KEY', models: [{ id: 'test' }] } } } },
        { insert: [{ id: 'cli-thread-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
      ]);

      vi.stubEnv('PATH', `${fakeBin}${delimiter}${process.env.PATH ?? ''}`);
      client = new RuntimeClient({ home: runtimeHome, cwd: runtimeHome, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
      registerNoopTaskHosts(client);
      let boundWorkerId = '';
      client.rpc.handle('product.call', async (req: any) => {
        if (req.method === 'thread_delegation.bind') {
          boundWorkerId = String(req.args.worker_id);
          return {
            ok: true,
            worker_id: boundWorkerId,
            thread_target: 'c_grp:m_root',
            canonical_thread_target: 'conv-grp:msg-root',
            conversation_id: 'conv-grp',
            conversation_name: 'Eng Group',
            conversation_type: 'group',
          };
        }
        if (req.method === 'send_message.context') {
          return { target: req.args.target, sender: { type: 'agent', agent_id: 'g-1' }, recipient: { kind: 'group' }, channel: 'web' };
        }
        return {};
      });

      const binding = { agentId: 'g-1', sessionId: 'root-cli-thread', ownerId: 'owner-1', cwd: repo, revision: '1' };
      await client.rpc.request('initialize', {
        protocol: 1,
        workerCatalog: [
          { runtime: 'dsh', enabled: true, available: true, resolved_path: null, detail: 'DSH', model_probe_status: 'ready', default_model: 'fixture:test', models: [{ id: 'fixture:test' }], checked_at: null },
          { runtime: 'claude', enabled: true, available: true, resolved_path: claudeScript, detail: 'Fake Claude', model_probe_status: 'ready', default_model: 'claude-test', models: [{ id: 'claude-test' }], checked_at: null },
        ],
        registeredDshModels: [{ provider: 'fixture', model: 'test', name: 'fixture:test' }],
        agents: [{
          agentId: 'g-1',
          mode: 'global',
          provider: 'fixture',
          model: 'test',
          workspace: repo,
          revision: '1',
          workerRuntime: 'claude',
          workerRuntimes: ['dsh', 'claude'],
          features: { dreaming: false },
          // Auto approval OFF -> non-owner group thread_reply must fail closed with manual_required.
          approval: {
            enabled: false, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: ['delegate_worker'],
            denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 30, unattendedFallback: 'deny',
            allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: dir,
          },
        }],
        bindings: [binding],
      });
      await client.rpc.request('session.ensure', binding);
      await client.rpc.request('session.submit', {
        sessionId: 'root-cli-thread',
        inputId: 'in-cli-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Delegate group thread' }],
        source: { kind: 'human', channel: 'web', actorId: 'owner-1', messageId: 'm_root', directHumanText: 'Delegate group thread' },
      });

      await vi.waitFor(async () => {
        const cap = JSON.parse(await readFile(capturePath, 'utf8'));
        expect(cap.mcpServers).toEqual(['nano-thread']);
      }, { timeout: 5_000 });

      const cap = JSON.parse(await readFile(capturePath, 'utf8'));
      expect(cap.isFile).toBe(true);
      expect(cap.fileMode).toBe(0o600);
      expect(cap.argv.join(' ')).not.toContain('NANO_WORKER_THREAD_KEY');
      expect(cap.mcpResult.listed).toEqual(['parent_report', 'thread_handback', 'thread_read', 'thread_reply']);
      // Non-owner group reply under !policy.enabled failed closed cleanly without prompting an interactive card.
      expect(cap.mcpResult.replyRes.isError).toBe(true);
      expect(JSON.stringify(cap.mcpResult.replyRes.content)).toContain('manual_required');

      // Main-timeline session.cancel keeps the delegated thread worker intact so turn 2 still delivers!
      await client.rpc.request('session.cancel', { sessionId: 'root-cli-thread', stoppedAt: new Date().toISOString() });
      const turn2 = await client.rpc.request('worker.thread.deliver', {
        agentId: 'g-1',
        sessionId: 'root-cli-thread',
        workerId: boundWorkerId,
        threadTarget: 'conv-grp:msg-root',
        messageId: 'm_u2',
        mode: 'user_message',
        text: '[Thread message] Follow-up after main /stop',
      });
      expect(turn2.delivered).toBe(true);
    } catch (error) {
      const obs = await client?.rpc.request('session.observe', { sessionId: 'root-cli-thread' }).catch(e => String(e)) as any;
      const summary = obs?.events?.filter((e: any) => !['system/message', 'user/message', 'request/header'].includes(e.type)).map((e: any) => ({ type: e.type, data: e.data }));
      throw new Error(`${String(error)}\nobs=${JSON.stringify(summary).slice(0, 4000)}\nlogs=${logs}`, { cause: error });
    } finally {
      vi.unstubAllEnvs();
      await client?.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
