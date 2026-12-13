import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('exposes Agent and Node plugin tools to external CLI workers via nano-tools with frozen-dispatch approval and excludes contextTools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-cli-plugin-parity-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  try {
    const repo = join(dir, 'repo');
    const agentHome = join(dir, 'owner', 'agents', 'alpha');
    const sharedPluginsDir = join(dir, 'owner', 'plugins');
    const agentPluginsDir = join(agentHome, 'plugins');
    const runtimeHome = join(dir, 'runtime');
    const fakeBin = join(dir, 'bin');
    const projectSkills = join(repo, '.agents', 'skills');
    await mkdir(join(projectSkills, 'proj-skill'), { recursive: true });
    await writeFile(join(projectSkills, 'proj-skill', 'SKILL.md'), '---\nname: proj-skill\ndescription: Repo helper\n---\nHelp');
    await mkdir(sharedPluginsDir, { recursive: true });
    await mkdir(agentPluginsDir, { recursive: true });
    await mkdir(runtimeHome, { recursive: true });
    await mkdir(fakeBin, { recursive: true });

    // Create a Node-shared declarative plugin and an Agent-private declarative plugin
    await writeFile(
      join(sharedPluginsDir, 'shared-ext.mjs'),
      `export const name = 'shared-ext';
export const inject = ['tools'];
export function apply(ctx) {
  ctx.tools.register({
    name: 'shared_pong',
    description: 'Shared node plugin tool',
    parameters: { type: 'object', properties: { tag: { type: 'string' } }, required: ['tag'] },
    output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: 'shared:' + v.tag }] },
    execute: async (args) => ({ tag: args.tag }),
  });
}`,
    );
    await writeFile(join(sharedPluginsDir, 'plugins.json'), JSON.stringify([{ module: './shared-ext.mjs' }]));

    await writeFile(
      join(agentPluginsDir, 'agent-ext.mjs'),
      `export const name = 'agent-ext';
export const inject = ['tools'];
export function apply(ctx) {
  ctx.tools.register({
    name: 'agent_ping',
    description: 'Agent private plugin tool',
    parameters: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] },
    output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: 'agent:' + v.msg }] },
    execute: async (args) => ({ msg: args.msg }),
  });
}`,
    );
    await writeFile(join(agentPluginsDir, 'plugins.json'), JSON.stringify([{ module: './agent-ext.mjs' }]));

    // Fake claude CLI executable that captures argv, reads mcp.json, invokes nano-tools MCP tools/list & tools/call, and returns result
    const claudeScript = join(fakeBin, 'claude');
    const capturePath = join(dir, 'claude-capture.json');
    await writeFile(
      claudeScript,
      `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const argv = process.argv.slice(2);
const mcpIdx = argv.indexOf('--mcp-config');
const mcpArg = mcpIdx >= 0 ? argv[mcpIdx + 1] : '';
const mcpConfig = mcpArg.endsWith('.json') ? JSON.parse(readFileSync(mcpArg, 'utf8')) : JSON.parse(mcpArg);
const toolsServer = mcpConfig.mcpServers?.['nano-tools'];

async function runToolsMcp() {
  if (!toolsServer) return { listed: [], callResult: null };
  const child = spawn(toolsServer.command, toolsServer.args, {
    env: { ...process.env, ...toolsServer.env },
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
    const execRes = await call(3, 'tools/call', { name: 'agent_ping', arguments: { msg: 'hello-cli' } });
    return { listed: (listRes.result?.tools ?? []).map(t => t.name).sort(), callResult: execRes.result };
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
      const mcpResult = await runToolsMcp();
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv, inherited: process.env.DSH_HOME === 'user-home' &&
        process.env.DSH_USER_AGENT_SUFFIX === 'user-suffix' && process.env.NANO_PROVIDER_41_KEY === 'user-key' &&
        process.env.DSH_TELEMETRY_DISABLED === 'user-setting' && process.env.DSH_NANO_WORKER_ENV_ORIGINALS === 'user-original' &&
        process.env.NANO_BROWSER_PAIRING_FILE === 'user-file' && !('NANO_TEST_KEY' in process.env) &&
        require('node:child_process').execFileSync('git', ['config','--get','nano.fixture'], {encoding:'utf8'}).trim() === 'native',
        mcpServers: Object.keys(mcpConfig.mcpServers ?? {}), mcpResult }));
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake-claude-sess', model: 'claude-test' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'plugin-done:' + JSON.stringify(mcpResult.callResult?.content) }) + '\\n');
      process.exit(0);
    }
  }
})();
`,
    );
    await chmod(claudeScript, 0o755);

    await writeFile(
      join(runtimeHome, 'fixture.mjs'),
      `export const name = 'cli-plugin-fixture';
export const inject = ['llm'];
export function apply(ctx) {
  let dispatched = false;
  ctx.on('llm/stream', async function* (o) {
    if (o.sessionId === 'root-cli' && !dispatched) {
      dispatched = true;
      yield {
        type: 'block-end', index: 0,
        block: {
          type: 'tool-call', id: 'call-cli-1', name: 'delegate_worker',
          arguments: JSON.stringify({ action: 'start', label: 'Run plugin via Claude', message: 'Use agent_ping', runtime: 'claude' }),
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
      { insert: [{ id: 'cli-plugin-fixture', name: join(runtimeHome, 'fixture.mjs') }] },
    ]);

    vi.stubEnv('PATH', `${fakeBin}${delimiter}${process.env.PATH ?? ''}`);
    vi.stubEnv('NANO_TEST_KEY', undefined);
    vi.stubEnv('DSH_HOME', 'user-home');
    vi.stubEnv('DSH_USER_AGENT_SUFFIX', 'user-suffix');
    vi.stubEnv('DSH_TELEMETRY_DISABLED', 'user-setting');
    vi.stubEnv('NANO_PROVIDER_41_KEY', 'user-key');
    vi.stubEnv('NANO_BROWSER_PAIRING_FILE', 'user-file');
    vi.stubEnv('DSH_NANO_WORKER_ENV_ORIGINALS', 'user-original');
    vi.stubEnv('GIT_CONFIG_COUNT', '1').stubEnv('GIT_CONFIG_KEY_0', 'nano.fixture').stubEnv('GIT_CONFIG_VALUE_0', 'native');
    client = new RuntimeClient({
      home: runtimeHome,
      cwd: runtimeHome,
      env: { NANO_TEST_KEY: 'fixture', NANO_PROVIDER_41_KEY: 'internal', NANO_BROWSER_PAIRING_FILE: 'runtime-file', GIT_CONFIG_COUNT: '0' },
      onLog: text => { logs += text; },
    });
    registerNoopTaskHosts(client);

    // Owner approval handler for frozen-dispatch Worker plugin approval card!
    const approvalRequests: Array<{ toolName: string; worker?: unknown }> = [];
    client.rpc.onNotification((method, value: any) => {
      if (method !== 'approval.request') return;
      approvalRequests.push({ toolName: value.toolName, worker: value.worker });
      void client!.rpc.request('approval.answer', {
        requestId: value.requestId,
        decision: 'allowed-once',
      });
    });

    const binding = { sessionId: 'root-cli', agentId: 'alpha', ownerId: 'owner', cwd: repo, revision: '1' };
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
        extensions: {
          global: join(sharedPluginsDir, 'plugins.json'),
          agent: join(agentPluginsDir, 'plugins.json'),
        },
        approval: {
          enabled: false, // Force ask-owner card path to verify frozen-dispatch interactive approval!
          rules: 'codex',
          dangerouslySkipPermissions: false,
          alwaysAllowTools: [],
          denyLimit: 3,
          totalDenyLimit: 20,
          askTimeoutSec: 30,
          unattendedFallback: 'deny',
          allow: [],
          softDeny: [],
          hardDeny: [],
          environment: [],
          globalRoot: dir,
        },
        skillRoots: [
          { path: projectSkills, source: 'project', audience: 'shared' },
          { path: join(dir, 'nonexistent-skills'), source: 'global', audience: 'shared' },
        ],
        toolAllowlist: ['read', 'skill', 'plugin_manager', 'agent_ping', 'shared_pong'],
      }],
      bindings: [binding],
    });
    await client.rpc.request('session.ensure', binding);
    await client.rpc.request('session.submit', {
      sessionId: 'root-cli',
      inputId: 'human-cli-1',
      mode: 'followup',
      content: [{ type: 'text', text: 'Ask Claude worker to call agent_ping' }],
      source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'human-cli-1', directHumanText: 'Ask Claude worker to call agent_ping' },
    });

    await expect.poll(async () => readFile(capturePath, 'utf8').catch(() => ''), { timeout: 15_000 }).not.toBe('');
    const captured = JSON.parse(await readFile(capturePath, 'utf8'));

    // 1. nano-tools registered in mcp.json (file-backed, not inline) & --allowedTools & --add-dir only for existing paths
    expect(captured.inherited).toBe(true);
    expect(captured.mcpServers).toContain('nano-tools');
    expect(captured.argv).toContain('mcp__nano-tools__agent_ping');
    expect(captured.argv).toContain('mcp__nano-tools__shared_pong');
    expect(captured.argv).toContain('--add-dir');
    expect(captured.argv).toContain(projectSkills);
    expect(captured.argv).not.toContain(join(dir, 'nonexistent-skills'));

    // 2. Dynamic tools/list exports ONLY custom plugin tools and strictly excludes contextTools & main-agent tools
    expect(captured.mcpResult.listed).toEqual(['agent_ping', 'shared_pong']);
    for (const forbidden of ['new_context', 'notes', 'history', 'get_context_remaining', 'plugin_manager', 'inbox', 'read']) {
      expect(captured.mcpResult.listed).not.toContain(forbidden);
    }

    // 3. Frozen-dispatch approval triggered owner card for agent_ping and returned plugin output!
    expect(approvalRequests).toEqual([expect.objectContaining({ toolName: 'agent_ping' })]);
    expect(captured.mcpResult.callResult).toEqual({ content: [{ type: 'text', text: 'agent:hello-cli' }] });
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    vi.unstubAllEnvs();
    await client?.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
