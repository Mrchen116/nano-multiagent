import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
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

it('exposes static node_management tool and nano-node-management Skill only to root PA, preserves prompt cache prefix, allows autonomous reads and denies new background mandates', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pa-node-mgmt-wire-'));
  const ordinaryHome = await mkdtemp(join(tmpdir(), 'ordinary-node-mgmt-wire-'));
  const requests: any[] = [];
  const calls: any[] = [];
  const reads = [
    { name: 'node_management', input: { action: 'list' } },
    { name: 'node_management', input: { action: 'get', node_id: 'n1' } },
    { name: 'agent_management', input: { action: 'list' } },
    { name: 'agent_management', input: { action: 'get', agent_id: 'a1' } },
    { name: 'agent_management', input: { action: 'get_role', agent_id: 'a1' } },
    { name: 'agent_creation', input: { action: 'options' } },
    { name: 'agent_creation', input: { action: 'status', request_key: 'k1' } },
    { name: 'crewden', input: { action: 'describe' } },
    { name: 'crewden', input: { action: 'query', operation: 'chat.people' } },
    { name: 'crewden', input: { action: 'status', operation_ref: 'o1' } },
  ];
  const writes = [
    { name: 'node_management', input: { action: 'refresh_workers', node_id: 'n1', source_message_id: 'm1' } },
    { name: 'agent_management', input: { action: 'reconnect', agent_id: 'a1', source_message_id: 'm1' } },
    { name: 'agent_creation', input: { action: 'create', source_message_id: 'm1' } },
    { name: 'crewden', input: { action: 'cancel', operation_ref: 'o1', source_message_id: 'm1' } },
  ];
  const channels = ['external_event', 'heartbeat', 'proactive_review', 'proactive_nightly', 'event-source-diagnostic', 'schedule'];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const attempt = requests.length;
    requests.push(JSON.parse(body));
    const request = { name: 'crewden', input: { action: 'request', operation: 'chat.set_preferences', args: { conversation_id: 'chat', pinned: true }, request_key: 'k1', source_message_id: 'm1' } };
    const steps = [
      [{ name: 'skill', input: { name: 'nano-node-management' } }],
      [reads[0]], [reads[2]], [],
      ...channels.flatMap(() => [[...reads, ...writes], []]),
      [{ name: 'inbox', input: { action: 'read', target: 'chat' } }], [request], [],
      [request], [],
      [reads[7]], [],
    ];
    const tools = steps[attempt] ?? [];
    const reply = beginAnthropicReply(res, `step-${attempt}`);
    if (tools.length) reply.blocks(tools.map((tool, index) => ({ type: 'tool_use', id: `call-${attempt}-${index}`, ...tool })));
    else reply.text('Done');
    reply.finish(tools.length ? 'tool_use' : 'end_turn', 5, {});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let client: RuntimeClient | undefined;
  let ordinaryClient: RuntimeClient | undefined;
  try {
    const port = (server.address() as { port: number }).port;
    const llmPlugin = [{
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
    }];
    await prepareProfile(home, llmPlugin);
    await prepareProfile(ordinaryHome, llmPlugin);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    ordinaryClient = new RuntimeClient({ home: ordinaryHome, cwd: ordinaryHome, env: { NANO_TEST_KEY: 'fixture' } });
    registerNoopTaskHosts(client);
    registerNoopTaskHosts(ordinaryClient);
    client.rpc.handle('product.call', value => {
      if ((value as any).method === 'inbox') return {
        target: 'chat', delivery: 'participant', conversation_type: 'direct',
        messages: [{ id: 'm1', sender: { type: 'user', is_owner: true }, content: [{ type: 'text', text: 'Pin this chat' }] }],
      };
      if ((value as any).method === 'inbox.prepare') return { prepared: true };
      calls.push(value);
      return (value as any).method === 'node_management'
        ? { nodes: [], urls: { settings: 'https://example.test/settings/nodes' } }
        : { agents: [] };
    });

    const paConfig = {
      agentId: 'pa', revision: '1', workspace: home, mode: 'global' as const, provider: 'fixture', model: 'fixture',
      personal: { bindingId: 'binding', ownerId: 'owner', conversationId: 'dm', epoch: 1 },
      toolAllowlist: ['skill', 'agent_management', 'node_management', 'agent_creation', 'crewden', 'task_graph', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
      skillRoots: [
        { path: sharedSkillsDir, source: 'builtin' as const },
        { path: personalSkillsDir, source: 'builtin' as const, audience: 'root_only' as const },
      ],
      skillSelection: { mode: 'explicit_denylist' as const, names: [] },
      features: { intelligent_ui: false, task_graph: true, proactive_planning: true, dreaming: false, cron_scheduling: true, heartbeat: false },
      approval: { ...approvalDefaults, enabled: true, rules: 'codex' as const, alwaysAllowTools: ['node_management', 'agent_management', 'agent_creation', 'crewden'] },
    };
    const ordinaryConfig = {
      agentId: 'ordinary-global', revision: '1', workspace: ordinaryHome, mode: 'global' as const, provider: 'fixture', model: 'fixture',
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

    const ordinaryCaps = await ordinaryClient.rpc.request('session.capabilities', { sessionId: 'ordinary-root' }) as any;
    expect(ordinaryCaps.prompt.tools.map((t: any) => t.name)).not.toContain('node_management');
    expect(ordinaryCaps.prompt.tools.map((t: any) => t.name)).not.toContain('crewden');
    expect(ordinaryCaps.skills.map((s: any) => s.name)).not.toContain('nano-node-management');
    await ordinaryClient.shutdown().catch(() => {});
    ordinaryClient = undefined;

    await submitOwnerText(client, 'root', 'owner-node-check', 'Check which of my computers are online.');
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'owner-node-check' }) as any).terminal, { timeout: 10000 }).toBeTruthy();

    expect(requests.slice(0, 4).every(r => JSON.stringify(r.tools) === JSON.stringify(requests[0].tools))).toBe(true);
    expect(requests.slice(0, 4).every(r => JSON.stringify(r.system) === JSON.stringify(requests[0].system))).toBe(true);
    const nodeTool = requests[0].tools.find((t: any) => t.name === 'node_management');
    const agentTool = requests[0].tools.find((t: any) => t.name === 'agent_management');
    expect(nodeTool.description).not.toContain('freely');
    expect(agentTool.description).not.toContain('freely');
    expect(agentTool.input_schema.properties.action.enum).toEqual(expect.arrayContaining(['set_enabled', 'reconnect']));
    expect(JSON.stringify(requests[1].messages)).toContain('查看与管理主人名下电脑');
    expect(calls.map(c => `${c.method}:${c.args.action}`)).toEqual(['node_management:list', 'agent_management:list']);

    expect(requests[0].tools.find((t: any) => t.name === 'crewden').input_schema.properties.action.enum)
      .toEqual(['describe', 'query', 'request', 'status', 'cancel']);
    expect(JSON.stringify(requests[0].system)).toContain('independently check other owned Agents');
    expect(JSON.stringify(requests[0].system)).toContain('crewden describe');
    expect(JSON.stringify(requests[0].system)).toContain('Client-only settings');
    expect(JSON.stringify(requests[0].system)).toContain('current continuation message');
    expect(nodeTool.description).toContain('any turn');
    expect(agentTool.description).toContain('any turn');
    for (const channel of channels) {
      const start = calls.length;
      const submitted = await client.rpc.request('session.submit', {
        sessionId: 'root', inputId: channel, mode: 'followup',
        content: [{ type: 'text', text: 'Check responsibilities' }],
        source: { kind: 'system', actorId: 'system', channel, messageId: channel },
      });
      expect(submitted, channel).not.toMatchObject({ accepted: false });
      await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: channel }) as any).terminal, { timeout: 10000 }).toBeTruthy();
      expect(calls.slice(start).map(c => c.method + '.' + c.args.action).sort(), channel)
        .toEqual(reads.map(r => r.name + '.' + r.input.action).sort());
    }
    const obs = await client.rpc.request('session.observe', { sessionId: 'root' }) as any;
    const denied = obs.events.filter((e: any) => e.type === 'tool/result' && typeof e.surfaceOp !== 'object' && e.data?.message?.isError === true);
    expect(denied).toHaveLength(writes.length * channels.length);
    expect(JSON.stringify(denied)).toContain('node_management_forbidden_in_external_event_turn');
    expect(JSON.stringify(denied)).toContain('agent_management_forbidden_in_unattended_turn');
    const start = calls.length;
    for (const inputId of ['live', 'stale', 'disabled']) {
      if (inputId === 'disabled') {
        await client.rpc.request('configuration.apply', { ...paConfig, revision: '2', toolAllowlist: paConfig.toolAllowlist.filter(tool => tool !== 'crewden') });
      }
      await submitOwnerText(client, 'root', inputId, 'Check Inbox');
      await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId }) as any).terminal, { timeout: 10000 }).toBeTruthy();
      expect(calls.slice(start), inputId).toMatchObject([{ method: 'crewden', args: { action: 'request', source_message_id: 'm1' } }]);
    }
    expect(requests.at(-1).tools.map((t: any) => t.name)).not.toContain('crewden');
  } finally {
    if (client) await client.shutdown().catch(() => {});
    if (ordinaryClient) await ordinaryClient.shutdown().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
    await rm(ordinaryHome, { recursive: true, force: true });
  }
}, 45_000);
