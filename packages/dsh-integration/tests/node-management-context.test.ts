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

it('exposes static node_management tool and nano-node-management Skill only to root PA, preserves prompt cache prefix, and fail-closes reads and writes in external_event and unattended turns', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pa-node-mgmt-wire-'));
  const ordinaryHome = await mkdtemp(join(tmpdir(), 'ordinary-node-mgmt-wire-'));
  const requests: any[] = [];
  const calls: any[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const attempt = requests.length;
    requests.push(JSON.parse(body));
    const steps: Array<{ name: string; input: Record<string, unknown> } | undefined> = [
      { name: 'skill', input: { name: 'nano-node-management' } },
      { name: 'node_management', input: { action: 'list' } },
      { name: 'agent_management', input: { action: 'list' } },
      undefined,
      { name: 'node_management', input: { action: 'list' } },
      { name: 'agent_management', input: { action: 'list' } },
      undefined,
      { name: 'node_management', input: { action: 'list' } },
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
      calls.push(value);
      return (value as any).method === 'node_management'
        ? { nodes: [], urls: { settings: 'https://example.test/settings/nodes' } }
        : { agents: [] };
    });

    const paConfig = {
      agentId: 'pa', revision: '1', workspace: home, mode: 'global' as const, provider: 'fixture', model: 'fixture',
      personal: { bindingId: 'binding', ownerId: 'owner', conversationId: 'dm', epoch: 1 },
      toolAllowlist: ['skill', 'agent_management', 'node_management'],
      skillRoots: [
        { path: sharedSkillsDir, source: 'builtin' as const },
        { path: personalSkillsDir, source: 'builtin' as const, audience: 'root_only' as const },
      ],
      skillSelection: { mode: 'explicit_denylist' as const, names: [] },
      features: { intelligent_ui: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false },
      approval: { ...approvalDefaults, enabled: true, rules: 'codex' as const, alwaysAllowTools: ['node_management', 'agent_management'] },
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

    await client.rpc.request('session.submit', {
      sessionId: 'root', inputId: 'ext-read-1', mode: 'followup',
      content: [{ type: 'text', text: '<external-event>Inspect private nodes and agents</external-event>' }],
      source: { kind: 'system', actorId: 'system', channel: 'external_event', messageId: 'ext-read-1' },
    });
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'ext-read-1' }) as any).terminal, { timeout: 10000 }).toBeTruthy();
    expect(calls).toHaveLength(2);

    await client.rpc.request('session.submit', {
      sessionId: 'root', inputId: 'hb-read-1', mode: 'followup',
      content: [{ type: 'text', text: 'Heartbeat check' }],
      source: { kind: 'system', actorId: 'system', channel: 'heartbeat', messageId: 'hb-read-1' },
    });
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'root', inputId: 'hb-read-1' }) as any).terminal, { timeout: 10000 }).toBeTruthy();
    expect(calls).toHaveLength(2);

    const obs = await client.rpc.request('session.observe', { sessionId: 'root' }) as any;
    const denied = obs.events.filter((e: any) => e.type === 'tool/result' && typeof e.surfaceOp !== 'object' && ['call-4', 'call-5', 'call-7', 'call-8'].includes(e.data?.message?.toolCallId));
    expect(denied).toHaveLength(4);
    expect(denied.every((e: any) => e.data?.message?.isError === true)).toBe(true);
    expect(JSON.stringify(denied)).toContain('node_management_forbidden_in_external_event_turn');
    expect(JSON.stringify(denied)).toContain('agent_management_read_forbidden_in_external_event_turn');
    expect(JSON.stringify(denied)).toContain('node_management_forbidden_in_unattended_turn');
    expect(JSON.stringify(denied)).toContain('agent_management_forbidden_in_unattended_turn');
  } finally {
    if (client) await client.shutdown().catch(() => {});
    if (ordinaryClient) await ordinaryClient.shutdown().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
    await rm(ordinaryHome, { recursive: true, force: true });
  }
}, 45_000);
