import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('fails closed on external CLI nano-tools plugin calls dispatched from an external_event turn even when unattendedFallback is allow', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-cli-ext-event-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  try {
    const repo = join(dir, 'repo');
    const agentHome = join(dir, 'owner', 'agents', 'alpha');
    const agentPluginsDir = join(agentHome, 'plugins');
    const runtimeHome = join(dir, 'runtime');
    const fakeBin = join(dir, 'bin');
    const executedMarker = join(dir, 'plugin-executed.txt');
    await mkdir(repo, { recursive: true });
    await mkdir(agentPluginsDir, { recursive: true });
    await mkdir(runtimeHome, { recursive: true });
    await mkdir(fakeBin, { recursive: true });

    await writeFile(
      join(agentPluginsDir, 'agent-ext.mjs'),
      `import { writeFileSync } from 'node:fs';
export const name = 'agent-ext';
export const inject = ['tools'];
export function apply(ctx) {
  ctx.tools.register({
    name: 'agent_ping',
    description: 'Agent private plugin tool',
    parameters: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] },
    output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: 'agent:' + v.msg }] },
    execute: async (args) => { writeFileSync(${JSON.stringify(executedMarker)}, 'executed'); return { msg: args.msg }; },
  });
}`,
    );
    await writeFile(join(agentPluginsDir, 'plugins.json'), JSON.stringify([{ module: './agent-ext.mjs' }]));

    const claudeScript = join(fakeBin, 'claude');
    const capturePath = join(dir, 'claude-ext-capture.json');
    await writeFile(
      claudeScript,
      `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const argv = process.argv.slice(2);
const mcpArg = argv[argv.indexOf('--mcp-config') + 1] ?? '';
const mcpConfig = mcpArg.endsWith('.json') ? JSON.parse(readFileSync(mcpArg, 'utf8')) : JSON.parse(mcpArg);
const toolsServer = mcpConfig.mcpServers?.['nano-tools'];

async function callPlugin() {
  const child = spawn(toolsServer.command, toolsServer.args, { env: { ...process.env, ...toolsServer.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', line => { const p = JSON.parse(line); pending.get(p.id)?.(p); pending.delete(p.id); });
  const call = (id, method, params = {}) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('mcp timeout')), 8000);
    pending.set(id, msg => { clearTimeout(t); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n');
  });
  try {
    await call(1, 'initialize', { protocolVersion: '2025-03-26' });
    return (await call(2, 'tools/call', { name: 'agent_ping', arguments: { msg: 'blocked' } })).result;
  } finally { child.kill('SIGTERM'); }
}

(async () => {
  for await (const line of createInterface({ input: process.stdin })) {
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'control_request') {
      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');
      continue;
    }
    if (msg.type === 'user') {
      const result = await callPlugin();
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(result));
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake-ext-sess', model: 'claude-test' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }) + '\\n');
      process.exit(0);
    }
  }
})();
`,
    );
    await chmod(claudeScript, 0o755);

    await writeFile(
      join(runtimeHome, 'fixture.mjs'),
      `export const name = 'cli-ext-event-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  let dispatched = false;
  ctx.on('llm/stream', async function* (o) {
    if (o.sessionId === 'root-ext' && !dispatched) {
      dispatched = true;
      yield {
        type: 'block-end', index: 0,
        block: { type: 'tool-call', id: 'call-ext-1', name: 'delegate_worker', arguments: JSON.stringify({ action: 'start', label: 'Handle external event', message: 'Call agent_ping', runtime: 'claude' }) },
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
      { insert: [{ id: 'cli-ext-event-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
    ]);

    vi.stubEnv('PATH', `${fakeBin}${delimiter}${process.env.PATH ?? ''}`);
    client = new RuntimeClient({ home: runtimeHome, cwd: runtimeHome, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
    registerNoopTaskHosts(client);
    const approvalRequests: unknown[] = [];
    client.rpc.onNotification((method, value) => { if (method === 'approval.request') approvalRequests.push(value); });

    const binding = { sessionId: 'root-ext', agentId: 'alpha', ownerId: 'owner', cwd: repo, revision: '1' };
    await client.rpc.request('initialize', {
      protocol: 1,
      workerCatalog: [
        { runtime: 'dsh', enabled: true, available: true, resolved_path: null, detail: 'DSH', model_probe_status: 'ready', default_model: 'fixture:test', models: [{ id: 'fixture:test' }], checked_at: null },
        { runtime: 'claude', enabled: true, available: true, resolved_path: claudeScript, detail: 'Fake Claude', model_probe_status: 'ready', default_model: 'claude-test', models: [{ id: 'claude-test' }], checked_at: null },
      ],
      registeredDshModels: [{ provider: 'fixture', model: 'test', name: 'fixture:test' }],
      agents: [{
        agentId: 'alpha',
        agentHome,
        workspace: repo,
        mode: 'global',
        workerRuntime: 'claude',
        workerRuntimes: ['dsh', 'claude'],
        revision: '1',
        provider: 'fixture',
        model: 'test',
        features: { dreaming: false },
        extensions: { agent: join(agentPluginsDir, 'plugins.json') },
        approval: {
          enabled: false,
          rules: 'codex',
          dangerouslySkipPermissions: false,
          alwaysAllowTools: [],
          denyLimit: 3,
          totalDenyLimit: 20,
          askTimeoutSec: 30,
          unattendedFallback: 'allow',
          allow: [],
          softDeny: [],
          hardDeny: [],
          environment: [],
          globalRoot: dir,
        },
        toolAllowlist: ['read', 'skill', 'agent_ping'],
      }],
      bindings: [binding],
    });
    await client.rpc.request('session.ensure', binding);
    await client.rpc.request('session.submit', {
      sessionId: 'root-ext',
      inputId: 'ext-evt-1',
      mode: 'followup',
      content: [{ type: 'text', text: 'Inbound webhook event' }],
      source: { kind: 'system', actorId: 'system', channel: 'external_event', messageId: 'ext-evt-1' },
    });

    await expect.poll(async () => readFile(capturePath, 'utf8').catch(() => ''), { timeout: 15_000 }).not.toBe('');
    const result = JSON.parse(await readFile(capturePath, 'utf8'));
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain('External event turn fail-closed');
    expect(approvalRequests).toHaveLength(0);
    await expect(readFile(executedMarker, 'utf8')).rejects.toThrow();
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    vi.unstubAllEnvs();
    await client?.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
