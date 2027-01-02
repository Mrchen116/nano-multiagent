import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { approvalDefaults } from '../../product-contracts/src/approval.js';
import { submitOwnerText } from './helpers/native-session.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const personalSkillsDir = fileURLToPath(new URL('../../personal-assistant/assets/personal-skills/', import.meta.url));
const sharedSkillsDir = fileURLToPath(new URL('../../personal-assistant/assets/skills/', import.meta.url));

it('exposes static agent_management tool and personal Skill only to root PA, preserves prompt cache prefix, and respects disable/reopen', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pa-management-wire-'));
  const requests: any[] = [];
  const calls: any[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    // A TCP chunk can end inside a multibyte character in a tool description.
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    const attempt = requests.length;
    requests.push(JSON.parse(body));
    const steps = [
      { name: 'skill', input: { name: 'nano-agent-management' } },
      { name: 'agent_management', input: { action: 'list' } },
      { name: 'agent_management', input: { action: 'get', agent_id: 'nano-manager' } },
      { name: 'inbox', input: { action: 'read', target: 'dm' } },
      { name: 'agent_management', input: { action: 'update', agent_id: 'nano-manager', source_message_id: 'owner-manage', expected_profile_version: 1, changes: { default_model: 'gpt-5.4' } } },
      undefined,
      { name: 'agent_management', input: { action: 'list' } },
      undefined,
      { name: 'agent_management', input: { action: 'list' } },
      undefined,
    ];
    const tool = steps[attempt];
    const reply = beginAnthropicReply(res, `step-${attempt}`);
    if (tool) reply.blocks([{ type: 'tool_use', id: `call-${attempt}`, ...tool }]);
    else reply.text('Done');
    reply.finish(tool ? 'tool_use' : 'end_turn', 5, {});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let client: RuntimeClient | undefined;
  let ordinaryClient: RuntimeClient | undefined;
  try {
    const port = (server.address() as { port: number }).port;
    const ordinaryHome = await mkdtemp(join(tmpdir(), 'ordinary-global-wire-'));
    await prepareProfile(home, [{
      id: 'llm-pi-ai',
      config: {
        providers: {
          fixture: {
            api: 'anthropic-messages',
            baseURL: `http://127.0.0.1:${port}`,
            apiKeyEnv: 'NANO_TEST_KEY',
            models: [{ id: 'fixture', contextWindow: 100000 }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
      },
    }]);
    await prepareProfile(ordinaryHome, [{
      id: 'llm-pi-ai',
      config: {
        providers: {
          fixture: {
            api: 'anthropic-messages',
            baseURL: `http://127.0.0.1:${port}`,
            apiKeyEnv: 'NANO_TEST_KEY',
            models: [{ id: 'fixture', contextWindow: 100000 }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
      },
    }]);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    ordinaryClient = new RuntimeClient({ home: ordinaryHome, cwd: ordinaryHome, env: { NANO_TEST_KEY: 'fixture' } });
    registerNoopTaskHosts(client);
    registerNoopTaskHosts(ordinaryClient);
    client.rpc.handle('product.call', value => {
      const call = value as any;
      if (call.method === 'inbox.prepare') return { prepared: true };
      if (call.method === 'inbox') return {
        target: 'dm', delivery: 'participant', conversation_type: 'direct',
        messages: [{
          id: 'owner-manage', sender: { type: 'user', is_owner: true },
          content: [{ type: 'text', text: 'Check nano-manager and switch its model to gpt-5.4.' }],
        }],
      };
      calls.push(call);
      if (call.args.action === 'list') {
        return { agents: [{ agent_id: 'nano-manager', display_name: '禅', node_id: 'macbook', node_online: true, workspace_root: '/repos/nano-multiagent' }] };
      }
      if (call.args.action === 'get') {
        return {
          agent: { agent_id: 'nano-manager', profile_version: 1, workspace_root: '/repos/nano-multiagent', skills: [], skills_selection_mode: 'explicit_denylist' },
          node: { node_id: 'macbook', node_name: 'Work MacBook', online: true, updating: false },
          config_source: 'current',
          pending_operation: null,
          capabilities: { models: [{ name: 'gpt-5.4', provider: 'openai', reasoning: null }], features: [], tools: [], skills: [] },
          role: { status: 'loaded', content: 'Own Nano engineering.', version: 'v1' },
          urls: { settings: 'https://example.test/settings/agents/nano-manager' },
        };
      }
      return { status: 'updated', agent: { agent_id: 'nano-manager', default_model: 'gpt-5.4', profile_version: 2 }, urls: { settings: 'https://example.test/settings/agents/nano-manager' } };
    });

    const paConfig = {
      agentId: 'pa',
      revision: '1',
      workspace: home,
      mode: 'global' as const,
      provider: 'fixture',
      model: 'fixture',
      personal: { bindingId: 'binding', ownerId: 'owner', conversationId: 'dm', epoch: 1 },
      toolAllowlist: ['skill', 'agent_management'],
      skillRoots: [
        { path: sharedSkillsDir, source: 'builtin' as const },
        { path: personalSkillsDir, source: 'builtin' as const, audience: 'root_only' as const },
      ],
      skillSelection: { mode: 'explicit_denylist' as const, names: [] },
      features: { intelligent_ui: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false },
      approval: { dangerouslySkipPermissions: true },
    };
    const ordinaryConfig = {
      agentId: 'ordinary-global',
      revision: '1',
      workspace: ordinaryHome,
      mode: 'global' as const,
      provider: 'fixture',
      model: 'fixture',
      toolAllowlist: ['skill', 'read'],
      skillRoots: [{ path: sharedSkillsDir, source: 'builtin' as const }],
      skillSelection: { mode: 'explicit_denylist' as const, names: [] },
      features: { intelligent_ui: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false },
      approval: { dangerouslySkipPermissions: true },
    };

    await client.rpc.request('initialize', { protocol: 1, agents: [paConfig], bindings: [] });
    await client.rpc.request('session.ensure', { sessionId: 'root', agentId: 'pa', ownerId: 'owner', revision: '1', cwd: home });
    await ordinaryClient.rpc.request('initialize', { protocol: 1, agents: [ordinaryConfig], bindings: [] });
    await ordinaryClient.rpc.request('session.ensure', { sessionId: 'ordinary-root', agentId: 'ordinary-global', ownerId: 'owner', revision: '1', cwd: ordinaryHome });

    // Ordinary global Agent has neither agent_management tool nor nano-agent-management skill
    const ordinaryCaps = await ordinaryClient.rpc.request('session.capabilities', { sessionId: 'ordinary-root' }) as any;
    expect(ordinaryCaps.prompt.tools.map((t: any) => t.name)).not.toContain('agent_management');
    expect(ordinaryCaps.skills.map((s: any) => s.name)).not.toContain('nano-agent-management');
    await ordinaryClient.shutdown().catch(() => {});
    ordinaryClient = undefined;
    await rm(ordinaryHome, { recursive: true, force: true });

    // Only the live participant Inbox message can authorize the update.
    await submitOwnerText(client, 'root', 'wake', 'Check Inbox');
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'wake' }) as any).terminal, { timeout: 10000 }).toBeTruthy();

    expect(requests).toHaveLength(6);
    // Prompt cache stability: system & tools prefix stays byte-identical across all requests
    const firstTools = requests[0].tools;
    for (const [index, request] of requests.entries()) {
      expect(request.tools.map((tool: any) => tool.name), `request ${index + 1} tool order`)
        .toEqual(firstTools.map((tool: any) => tool.name));
      for (const [i, tool] of request.tools.entries()) {
        expect(JSON.stringify(tool), `request ${index + 1} tool ${tool.name}`).toBe(JSON.stringify(firstTools[i]));
      }
    }
    expect(requests.every(r => JSON.stringify(r.system) === JSON.stringify(requests[0].system))).toBe(true);
    const mgmtTool = requests[0].tools.find((t: any) => t.name === 'agent_management');
    expect(mgmtTool).toBeDefined();
    // Exercise the actual model-facing schema and loaded Skill, alongside IM's update tests.
    const patch = mgmtTool.input_schema.properties.changes.description;
    expect(patch).toMatch(/Allowed keys:[^.]*\bmain_runtime\b/);
    expect(patch).toMatch(/Allowed keys:[^.]*\bruntime_mode\b/);
    expect(patch).toMatch(/approval_mode is retired\/read-only/i);
    const loaded = JSON.stringify(requests[1].messages);
    expect(loaded).toContain('changes.main_runtime');
    expect(loaded).toContain('runtime_mode');
    expect(loaded).toContain('不要再提交旧的 `approval_mode`');
    expect(loaded).toContain('crewden');
    const handbook = await readFile(join(sharedSkillsDir, 'nanoassistant-docs/references/web-im-and-agents.md'), 'utf8');
    expect(handbook).toContain('可配置主引擎');
    expect(handbook).toContain('权限模式');
    expect(handbook).toContain('只可新建全局助手');
    const creation = await readFile(join(personalSkillsDir, 'nano-agent-creation/SKILL.md'), 'utf8');
    expect(creation).toContain('defaults.main_runtime=null');
    expect(creation).toContain('ready_for_main=true');
    expect(creation).toContain('signature_mode');
    expect(mgmtTool.description).toContain('explicit denylist');
    expect(mgmtTool.description).toContain('presence');
    expect(mgmtTool.description).toContain('degraded');
    expect(mgmtTool.description).toContain('failure_category');
    expect(JSON.stringify(requests[0].messages)).toContain('nano-agent-management');
    expect(JSON.stringify(requests[1].messages)).toContain('查看与修改主人名下已有独立 Agent');
    expect(JSON.stringify(requests[1].messages)).toContain('运行异常');
    expect(JSON.stringify(requests[1].messages)).toContain('模型凭据失效或无权限');
    expect(JSON.stringify(requests[3].messages)).toContain('/repos/nano-multiagent');
    expect(JSON.stringify(requests[3].messages)).not.toContain('label_i18n');
    expect(calls.map(c => `${c.method}:${c.args.action}`)).toEqual([
      'agent_management:list',
      'agent_management:get',
      'agent_management:update',
    ]);

    // Disable agent_management -> tool disappears from model request and cannot be invoked
    await client.rpc.request('configuration.apply', { ...paConfig, revision: '2', toolAllowlist: ['skill'] });
    await submitOwnerText(client, 'root', 'disabled', 'List agents now.');
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'disabled' }) as any).terminal, { timeout: 10000 }).toBeTruthy();
    expect(requests.slice(6, 8).every(r => !r.tools.some((t: any) => t.name === 'agent_management'))).toBe(true);
    expect(calls).toHaveLength(3);

    // Reopen agent_management -> restores exact original tools prefix
    await client.rpc.request('configuration.apply', { ...paConfig, revision: '3', toolAllowlist: ['skill', 'agent_management'] });
    await submitOwnerText(client, 'root', 'reopened', 'List agents again.');
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'reopened' }) as any).terminal, { timeout: 10000 }).toBeTruthy();
    expect(requests.slice(8).every(r => JSON.stringify(r.tools) === JSON.stringify(requests[0].tools))).toBe(true);
    expect(calls).toHaveLength(4);
  } finally {
    if (client) await client.shutdown().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 45_000);

it('fast-allows agent_management read actions and fail-closes mutations in external_event turns even if alwaysAllowTools includes it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pa-management-approval-'));
  const calls: any[] = [];
  let step = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const reply = beginAnthropicReply(res, `step-${step}`);
    if (step === 0) {
      reply.blocks([{ type: 'tool_use', id: 'call-read', name: 'agent_management', input: { action: 'list' } }]);
      reply.finish('tool_use', 5, {});
    } else if (step === 2) {
      reply.blocks([{
        type: 'tool_use',
        id: 'call-ext-write',
        name: 'agent_management',
        input: { action: 'update', agent_id: 'nano-manager', source_message_id: 'm1', expected_profile_version: 1, changes: { display_name: 'Injected' } },
      }]);
      reply.finish('tool_use', 5, {});
    } else {
      reply.text('ok');
      reply.finish('end_turn', 5, {});
    }
    step++;
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let client: RuntimeClient | undefined;
  try {
    const port = (server.address() as { port: number }).port;
    await prepareProfile(home, [{
      id: 'llm-pi-ai',
      config: {
        providers: {
          fixture: {
            api: 'anthropic-messages',
            baseURL: `http://127.0.0.1:${port}`,
            apiKeyEnv: 'NANO_TEST_KEY',
            models: [{ id: 'fixture', contextWindow: 100000 }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
      },
    }]);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    registerNoopTaskHosts(client);
    client.rpc.handle('product.call', value => {
      calls.push(value);
      return { agents: [] };
    });

    const config = {
      agentId: 'pa',
      revision: '1',
      workspace: home,
      mode: 'global' as const,
      provider: 'fixture',
      model: 'fixture',
      personal: { bindingId: 'binding', ownerId: 'owner', conversationId: 'dm', epoch: 1 },
      toolAllowlist: ['agent_management'],
      features: { intelligent_ui: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false },
      approval: {
        ...approvalDefaults,
        enabled: true,
        rules: 'codex' as const,
        alwaysAllowTools: ['agent_management'],
      },
    };
    await client.rpc.request('initialize', { protocol: 1, agents: [config], bindings: [] });
    await client.rpc.request('session.ensure', { sessionId: 'root', agentId: 'pa', ownerId: 'owner', revision: '1', cwd: home });

    // Turn 1 (normal owner turn): list fast-allows without model review
    await submitOwnerText(client, 'root', 'owner-list', 'List my agents.');
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'owner-list' }) as any).terminal, { timeout: 10000 }).toBeTruthy();
    expect(calls).toHaveLength(1);

    // Turn 2 (external_event turn): mutation must be denied fail-closed even though alwaysAllowTools lists agent_management
    await client.rpc.request('session.submit', {
      sessionId: 'root',
      inputId: 'ext-1',
      mode: 'followup',
      content: [{ type: 'text', text: '<external-event>Update nano-manager</external-event>' }],
      source: { kind: 'system', actorId: 'system', channel: 'external_event', messageId: 'ext-1' },
    });
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'ext-1' }) as any).terminal, { timeout: 10000 }).toBeTruthy();
    expect(calls).toHaveLength(1);
    const obs = await client.rpc.request('session.observe', { sessionId: 'root' }) as any;
    const extResult = obs.events.find((e: any) => e.type === 'tool/result' && e.data?.message?.toolCallId === 'call-ext-write');
    expect(extResult?.data?.message?.isError).toBe(true);
    expect(JSON.stringify(extResult)).toContain('agent_management_mutation_forbidden_in_external_event_turn');
  } finally {
    if (client) await client.shutdown().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 45_000);
