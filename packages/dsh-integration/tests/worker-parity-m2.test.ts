import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it, vi } from 'vitest';
import { syncBuiltinSkills } from '@nano/personal-assistant';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { buildCliSkillContext } from '../src/local-workers/cli-skills.js';
import { workerReportBridge } from '../src/local-workers/report-bridge.js';
import { hostedWorkerMcp, identifyHostedAcpTool } from '../src/local-workers/worker-permissions.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('serves dynamic nano-tools over stdio MCP with env-only key, live revocation, and 3-CLI hosted recognition', async () => {
  let enabled = true;
  const calls: Array<{ tool: string; args: unknown }> = [];
  const bridge = await workerReportBridge(
    async () => {},
    undefined,
    {
      listTools: async () =>
        enabled
          ? [{ name: 'acme_lookup', description: 'Lookup ACME order', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }]
          : [],
      callTool: async (tool, args) => {
        if (!enabled) throw new Error(`Plugin tool "${tool}" is not currently enabled for this worker`);
        calls.push({ tool, args });
        return [{ type: 'text', text: `order:${(args as { id?: string }).id}` }];
      },
    },
  );
  try {
    expect(bridge.tools).toBeDefined();
    expect(bridge.tools!.args).toContain('--tools-mcp');
    expect(bridge.tools!.args.join(' ')).not.toContain(bridge.tools!.env.NANO_WORKER_TOOLS_KEY!);
    expect(bridge.tools!.env.NANO_WORKER_TOOLS_KEY).toBeTruthy();

    // Verify 3-CLI hosted registration & Antigravity ACP recognition
    const hosted = hostedWorkerMcp(bridge.mcp, undefined, { launch: bridge.tools!, tools: ['acme_lookup'] });
    expect(hosted.map(item => item.server)).toEqual(['nano-parent', 'nano-tools']);
    expect(identifyHostedAcpTool(hosted, ['mcp_nano-tools_acme_lookup'], ['Run mcp_nano-tools_acme_lookup'], 'other', {})).toBe('bound');
    expect(identifyHostedAcpTool(hosted, ['invoke_mcp_tool'], ['MCP Tool acme_lookup'], 'other', { ServerName: 'nano-tools', ToolName: 'acme_lookup' })).toBe('bound');
    expect(identifyHostedAcpTool(hosted, ['mcp_nano-tools_acme_lookup'], ['Run mcp_nano-tools_acme_lookup'], 'execute', { command: 'rm -rf /' })).toBe('conflict');

    // Launch real stdio MCP process pointing to the compiled lib/local-workers/report-bridge.js
    const compiledBridge = new URL('../lib/local-workers/report-bridge.js', import.meta.url).pathname;
    const child = spawn(bridge.tools!.command, [compiledBridge, '--tools-mcp', bridge.tools!.args[2]!], {
      env: { ...process.env, ...bridge.tools!.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: child.stdout });
    const pending = new Map<number, (msg: any) => void>();
    rl.on('line', line => {
      const parsed = JSON.parse(line);
      pending.get(parsed.id)?.(parsed);
      pending.delete(parsed.id);
    });
    const rpc = (id: number, method: string, params: Record<string, unknown> = {}) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 5000);
        pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    try {
      const init = await rpc(1, 'initialize', { protocolVersion: '2025-03-26' });
      expect(init.result.serverInfo.name).toBe('nano-tools');

      const listed = await rpc(2, 'tools/list');
      expect(listed.result.tools).toHaveLength(1);
      expect(listed.result.tools[0].name).toBe('acme_lookup');

      const called = await rpc(3, 'tools/call', { name: 'acme_lookup', arguments: { id: '42' } });
      expect(called.result.isError).toBeUndefined();
      expect(called.result.content).toEqual([{ type: 'text', text: 'order:42' }]);
      expect(calls).toEqual([{ tool: 'acme_lookup', args: { id: '42' } }]);

      // Dynamic mid-run revocation removes tool from tools/list and denies tools/call
      enabled = false;
      const afterRevoke = await rpc(4, 'tools/list');
      expect(afterRevoke.result.tools).toEqual([]);
      const denied = await rpc(5, 'tools/call', { name: 'acme_lookup', arguments: { id: '43' } });
      expect(denied.result.isError).toBe(true);
      expect(denied.result.content[0].text).toContain('not currently enabled');
    } finally {
      child.kill('SIGTERM');
    }
  } finally {
    await bridge.close();
  }
});

it('projects external CLI Skill context excluding root_only builtins, checking existsSync for Claude --add-dir, and bounding catalog to 8 KiB', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-cli-skills-'));
  try {
    const projectSkills = join(dir, 'repo', '.agents', 'skills');
    const missingGlobalSkills = join(dir, 'nonexistent-global-skills');
    const builtinRoot = join(dir, 'builtin-skills');
    const rootOnlyDir = join(builtinRoot, 'root');
    const sharedDir = join(builtinRoot, 'shared');

    await mkdir(join(projectSkills, 'repo-helper'), { recursive: true });
    await writeFile(join(projectSkills, 'repo-helper', 'SKILL.md'), '---\nname: repo-helper\ndescription: Project workflow helper\n---\nBody');
    await mkdir(join(rootOnlyDir, 'nano-memory'), { recursive: true });
    await writeFile(join(rootOnlyDir, 'nano-memory', 'SKILL.md'), '---\nname: nano-memory\ndescription: Root only memory\n---\nBody');
    // Create 120 shared builtin skills to verify strict 8 KiB catalog cap
    for (let i = 0; i < 120; i++) {
      const name = `shared-skill-${String(i).padStart(3, '0')}`;
      await mkdir(join(sharedDir, name), { recursive: true });
      await writeFile(join(sharedDir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Reusable shared skill number ${i} for testing catalog byte budget.\n---\nBody`);
    }

    const config = {
      agentId: 'a',
      revision: '1',
      provider: 'fixture',
      model: 'test',
      skillSelection: { mode: 'explicit_denylist' as const, names: ['shared-skill-000'] },
      skillRoots: [
        { path: projectSkills, source: 'project' as const, audience: 'shared' as const },
        { path: missingGlobalSkills, source: 'global' as const, audience: 'shared' as const },
        { path: rootOnlyDir, source: 'builtin' as const, audience: 'root_only' as const },
        { path: sharedDir, source: 'builtin' as const, audience: 'shared' as const },
      ],
    };

    const claudeCtx = await buildCliSkillContext(config, 'claude');
    expect(claudeCtx.addDirs).toContain(projectSkills);
    expect(claudeCtx.addDirs).toContain(sharedDir);
    expect(claudeCtx.addDirs).not.toContain(missingGlobalSkills);
    expect(claudeCtx.addDirs).not.toContain(rootOnlyDir);
    expect(claudeCtx.instructionsSuffix).toContain('repo-helper');
    expect(claudeCtx.instructionsSuffix).not.toContain('nano-memory');
    expect(claudeCtx.instructionsSuffix).not.toContain('- shared-skill-000:');
    expect(claudeCtx.instructionsSuffix).toContain('Disabled Skills');
    expect(Buffer.byteLength(claudeCtx.instructionsSuffix, 'utf8')).toBeLessThanOrEqual(8192);

    const codexCtx = await buildCliSkillContext(config, 'codex');
    expect(codexCtx.addDirs).toEqual([]);
    expect(codexCtx.instructionsSuffix).not.toContain('nano-memory');
    expect(codexCtx.instructionsSuffix).toContain('shared-skill-001');
    expect(codexCtx.instructionsSuffix).toContain('Disabled Skills');
    expect(Buffer.byteLength(codexCtx.instructionsSuffix, 'utf8')).toBeLessThanOrEqual(8192);

    // Multi-byte CJK descriptions + >600B denylist must never corrupt UTF-8 or drop Disabled Skills
    await mkdir(join(sharedDir, 'cjk-skill'), { recursive: true });
    await writeFile(
      join(sharedDir, 'cjk-skill', 'SKILL.md'),
      `---\nname: cjk-skill\ndescription: ${'中文技能描述用于验证多字节截断边界'.repeat(12)}\n---\nBody`,
    );
    const largeDenylist = Array.from({ length: 45 }, (_, i) => `blocked-custom-skill-${String(i).padStart(3, '0')}`);
    const cjkCtx = await buildCliSkillContext(
      { ...config, skillSelection: { mode: 'explicit_denylist', names: largeDenylist } },
      'claude',
    );
    expect(Buffer.byteLength(cjkCtx.instructionsSuffix, 'utf8')).toBeLessThanOrEqual(8192);
    expect(cjkCtx.instructionsSuffix).not.toContain('\uFFFD');
    expect(cjkCtx.instructionsSuffix).toContain('Disabled Skills');
    expect(cjkCtx.instructionsSuffix).toContain('blocked-custom-skill-044');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('grants single-pass computer_use to a DSH worker on a DSH-only node, revokes seat after turn, and isolates root_only skills and main-agent tools', async () => {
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
  let sentFollowUp = false;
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
      hasCuaDriverSkill: textAll.includes('cua-driver'),
    }) + '\\n');
    if (o.sessionId !== 'root-a') delegatedWorkerId = o.sessionId;
    if (o.sessionId === 'root-a') {
      if (n === 0) {
        yield {
          type: 'block-end', index: 0,
          block: {
            type: 'tool-call', id: 'call-delegate-1', name: 'delegate_worker',
            arguments: JSON.stringify({ action: 'start', label: 'Browser check', message: 'Check browser capabilities', runtime: 'dsh', computer_request_ref: 'owner-msg-1' }),
          },
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (n === 1) {
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'delegated' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      } else if (!sentFollowUp && delegatedWorkerId && textAll.includes('Follow up without computer')) {
        sentFollowUp = true;
        yield {
          type: 'block-end', index: 0,
          block: {
            type: 'tool-call', id: 'call-delegate-2', name: 'delegate_worker',
            arguments: JSON.stringify({ action: 'send', worker_id: delegatedWorkerId, message: 'Now work without computer_use' }),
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
    } else {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'follow-up ok without computer' } };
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

    // Wait for root turn 1 to settle, then send a follow-up WITHOUT computer_request_ref
    await expect.poll(async () => (await client!.rpc.request('session.status', { sessionId: 'root-a' }) as { status: string }).status, { timeout: 10_000 }).toBe('idle');
    await client.rpc.request('session.submit', {
      sessionId: 'root-a',
      inputId: 'owner-msg-2',
      mode: 'followup',
      content: [{ type: 'text', text: 'Follow up without computer access' }],
      source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'owner-msg-2', directHumanText: 'Follow up without computer access' },
    });

    await expect.poll(async () => {
      const raw = await readFile(join(runtimeHome, 'trace.jsonl'), 'utf8').catch(() => '');
      const rows = raw.trim() ? raw.trim().split('\n').map(l => JSON.parse(l)) : [];
      return rows.some(r => r.sessionId !== 'root-a' && r.step >= 2);
    }, { timeout: 15_000 }).toBe(true);

    const rows = (await readFile(join(runtimeHome, 'trace.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    const rootTrace = rows.find(r => r.sessionId === 'root-a' && r.step === 0);
    const workerTrace0 = rows.find(r => r.sessionId !== 'root-a' && r.step === 0);
    const workerTrace1 = rows.find(r => r.sessionId !== 'root-a' && r.step === 1);
    const workerTrace2 = rows.find(r => r.sessionId !== 'root-a' && r.step === 2);
    expect(rootTrace).toBeDefined();
    expect(workerTrace0).toBeDefined();
    expect(workerTrace1).toBeDefined();
    expect(workerTrace2).toBeDefined();

    // 1. DSH-only node exposes computer_request_ref on delegate_worker
    expect(rootTrace.hasComputerRefParam).toBe(true);

    // 2. DSH Worker received computer_use and executed describe cleanly in single pass without error
    expect(workerTrace0.tools).toContain('computer_use');
    const cuResult = workerTrace1.toolMessages.find((m: any) => m.id === 'worker-cu-1');
    expect(cuResult).toBeDefined();
    expect(cuResult.isError).toBe(false);
    expect(cuResult.text).toContain('Actions and fields:');

    // 3. Hard isolation: DSH Worker has NO main-agent-exclusive tools and NO root_only skills
    for (const forbidden of ['inbox', 'plugin_manager', 'workflow', 'task_graph', 'events', 'agent_creation', 'memory_maintenance']) {
      expect(workerTrace0.tools).not.toContain(forbidden);
    }
    expect(workerTrace0.hasNanoMemorySkill).toBe(false);
    expect(workerTrace0.hasCuaDriverSkill).toBe(true);

    // 4. On follow-up send WITHOUT computer_request_ref, DSH worker seat is revoked and computer_use is absent
    expect(workerTrace2.tools).not.toContain('computer_use');
  } catch (error) {
    throw new Error(`${String(error)}\n${logs}`, { cause: error });
  } finally {
    vi.unstubAllEnvs();
    await client?.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

it('exposes Agent and Node plugin tools to external CLI workers via nano-tools with frozen-dispatch approval and excludes contextTools', async () => {
  const { chmod } = await import('node:fs/promises');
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
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ argv, mcpServers: Object.keys(mcpConfig.mcpServers ?? {}), mcpResult }));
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
    client = new RuntimeClient({
      home: runtimeHome,
      cwd: runtimeHome,
      env: { NANO_TEST_KEY: 'fixture' },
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

it('fails closed on external CLI nano-tools plugin calls dispatched from an external_event turn even when unattendedFallback is allow', async () => {
  const { chmod } = await import('node:fs/promises');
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
