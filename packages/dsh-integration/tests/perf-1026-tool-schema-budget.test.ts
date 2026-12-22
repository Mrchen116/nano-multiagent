import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareProfile, RuntimeClient, type AgentConfiguration } from '../src/client.js';
import { syncBuiltinSkills } from '../../personal-assistant/src/builtin-skills.js';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';

interface CapturedTool {
  name: string;
  description: string;
  input_schema: Record<string, any>;
}

const defaultFeatures = {
  dreaming: true,
  intelligent_ui: true,
  plugin_management: true,
  computer_use: false,
  task_graph: true,
  proactive_planning: true,
  cron_scheduling: true,
  heartbeat: false,
};

async function captureFirstRequestTools(personal: boolean): Promise<CapturedTool[]> {
  const home = await mkdtemp(join(tmpdir(), `nano-perf1026-${personal ? 'pa' : 'global'}-`));
  const builtinRoot = join(home, 'builtin-skills');
  await syncBuiltinSkills(builtinRoot);
  const workspace = join(home, 'workspace');
  const agentHome = join(home, 'agents', personal ? 'pa-1' : 'global-1');
  const agentSkills = join(agentHome, 'skills');
  const sharedToolsRoot = join(home, 'tools');
  await mkdir(workspace, { recursive: true });
  await mkdir(agentSkills, { recursive: true });

  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const reply = beginAnthropicReply(res, 'fixture-1', { inputTokens: 100 });
    reply.text('ok');
    reply.finish('end_turn', 4);
  });

  let client: RuntimeClient | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await prepareProfile(home, [{
      id: 'llm-pi-ai',
      config: {
        providers: {
          wire: {
            api: 'anthropic-messages',
            apiKeyEnv: 'NANO_TEST_KEY',
            baseURL: `http://127.0.0.1:${port}`,
            cacheRetention: 'short',
            retryPolicy: { mode: 'normal', maxRetries: 0 },
            models: [{ id: 'fixture', contextWindow: 200000, input: ['text', 'image'] }],
          },
        },
      },
    }]);

    client = new RuntimeClient({ home, cwd: workspace, env: { NANO_TEST_KEY: 'fixture' }, onLog: () => {} });
    client.rpc.handle('product.task_context.prepare', () => ({ messages: [], revoked: [] }));
    client.rpc.handle('product.task_context.commit', () => ({ confirmed: [] }));
    client.rpc.handle('product.task_execution.snapshot', () => ({ kind: 'quiescent', tasks: [] }));

    const config: AgentConfiguration = {
      agentId: personal ? 'pa-1' : 'global-1',
      agentHome,
      sharedToolsRoot,
      displayName: personal ? 'PA' : 'Global',
      revision: '1',
      workspace,
      mode: 'global',
      executionMode: 'super',
      workerRuntime: 'dsh',
      workerRuntimes: ['dsh'],
      executionNode: { id: 'node_local', name: 'MacBook' },
      provider: 'wire',
      model: 'fixture',
      features: defaultFeatures,
      knowledge: { enabled: true, memoryMode: 'document' },
      skillSelection: { mode: 'explicit_denylist', names: [] },
      skillRoots: [
        { path: join(workspace, '.agents', 'skills'), source: 'project', audience: 'shared' },
        { path: agentSkills, source: 'agent', audience: 'shared' },
        { path: join(builtinRoot, 'root'), source: 'builtin', audience: 'root_only' },
        { path: join(builtinRoot, 'shared'), source: 'builtin', audience: 'shared' },
        { path: join(builtinRoot, 'computer'), source: 'builtin', audience: 'computer_use' },
        ...(personal ? [{ path: join(builtinRoot, 'personal'), source: 'builtin' as const, audience: 'root_only' as const }] : []),
      ],
      approval: { dangerouslySkipPermissions: true },
      ...(personal ? { personal: { bindingId: 'b1', ownerId: 'owner-1', conversationId: 'conv-dm', epoch: 1 } } : {}),
    };

    await client.rpc.request('initialize', { protocol: 1, agents: [config], bindings: [] });
    const sessionId = personal ? 'sess-pa' : 'sess-global';
    await client.rpc.request('session.ensure', { sessionId, agentId: config.agentId, ownerId: 'owner-1', revision: '1', cwd: workspace });
    await client.rpc.request('session.submit', {
      sessionId,
      inputId: 'turn-1',
      mode: 'followup',
      content: [{ type: 'text', text: 'hi' }],
      source: { kind: 'human', actorId: 'owner-1', channel: 'im', messageId: 'msg-1' },
    });
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const lookup = await client.rpc.request('session.lookup', { sessionId, inputId: 'turn-1' }) as { terminal?: unknown };
      if (lookup?.terminal) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return (requests[0]?.tools ?? []) as CapturedTool[];
  } finally {
    if (client) {
      try { await client.shutdown(); } catch { client.process.kill('SIGKILL'); }
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}

describe('perf-1026 Group A low-freq product tool schema slimming', () => {
  it('keeps Group A tool schemas compact, preserves folded additionalProperties:true and approval redlines, and leaves DSH/B+C tools intact', async () => {
    const [globalTools, paTools] = await Promise.all([
      captureFirstRequestTools(false),
      captureFirstRequestTools(true),
    ]);

    const byName = (list: CapturedTool[]) => new Map(list.map(t => [t.name, t]));
    const globalMap = byName(globalTools);
    const paMap = byName(paTools);

    const serializedChars = (tool: CapturedTool) => JSON.stringify(tool).length;

    // Group A serialized JSON char caps (calibrated tightly to achieved cl100k savings: Global -2,182 tok, PA -3,265 tok)
    const maxChars: Record<string, number> = {
      external_credential: 1_960,
      agent_management: 2_250,
      node_management: 1_450,
      propose_event_source: 1_500,
      workflow: 1_600,
      skill_manage: 1_000,
      plugin_manager: 920,
      dynamic_mcp: 1_020,
      events: 900,
    };

    for (const [name, cap] of Object.entries(maxChars)) {
      const tool = paMap.get(name);
      expect(tool, `PA missing ${name}`).toBeDefined();
      expect(serializedChars(tool!), `${name} serialized length`).toBeLessThanOrEqual(cap);
      if (name !== 'agent_management' && name !== 'node_management') {
        expect(globalMap.get(name), `Global missing ${name}`).toBeDefined();
        expect(serializedChars(globalMap.get(name)!)).toBeLessThanOrEqual(cap);
      }
    }

    // Folded sub-objects must allow keys via additionalProperties: true (never additionalProperties: false without properties)
    const extProps = paMap.get('external_credential')!.input_schema.properties;
    expect(extProps.target_binding).toMatchObject({ type: 'object', additionalProperties: true });
    expect(extProps.target_binding.description).not.toContain('file_arg_flag');
    expect(extProps.mount_spec).toMatchObject({ type: 'object', additionalProperties: true });
    expect(extProps.fields.items.properties.secret.type).toBe('boolean');

    const proposeDraft = paMap.get('propose_event_source')!.input_schema.properties.draft;
    expect(proposeDraft.required).toEqual(['source_type', 'display_name']);
    expect(proposeDraft.additionalProperties).toBe(false);
    for (const sub of ['webhook', 'local_plugin', 'gmail']) {
      expect(proposeDraft.properties[sub]).toMatchObject({ type: 'object', additionalProperties: true });
    }
    expect(proposeDraft.properties.gmail.description).toContain('gmail_message_id');
    expect(proposeDraft.properties.gmail.description).toContain('CATEGORY_PROMOTIONS');
    expect(proposeDraft.properties.gmail.description).toContain('replaces default');

    const acpWorker = paMap.get('node_management')!.input_schema.properties.acp_worker;
    expect(acpWorker).toMatchObject({ type: 'object', additionalProperties: true });
    expect(acpWorker.description).toContain('env_updates');
    expect(acpWorker.description).toContain('enable');

    // Critical safety & CodexApproval redlines retained directly in action.schema
    expect(paMap.get('plugin_manager')!.description).toContain('trusted local code, not an OS sandbox');
    expect(paMap.get('plugin_manager')!.description).toContain('approvedBuilds');
    expect(paMap.get('external_credential')!.description).toContain('NEVER ask for plaintext secrets');
    expect(paMap.get('dynamic_mcp')!.description).toContain('official or user-owned');
    expect(paMap.get('agent_management')!.description).toContain('explicit denylist');
    expect(paMap.get('agent_management')!.description).toContain('force_unverified');
    expect(paMap.get('agent_management')!.description).toContain('failure_category');
    expect(paMap.get('agent_management')!.description).not.toContain('freely');
    expect(paMap.get('node_management')!.description).not.toContain('freely');
    expect(paMap.get('events')!.description).toContain('arrival-time notification snapshots');
    expect(paMap.get('events')!.description).toContain('dedicated digest schedule');

    // Workflow retains all 4 non-obvious runtime invariants
    const wfDesc = paMap.get('workflow')!.description;
    expect(wfDesc).toContain('Omit reasoningEffort to inherit');
    expect(wfDesc).toContain('Child failure returns null');
    expect(wfDesc).toContain('children cannot launch agents/workflows');
    expect(wfDesc).toContain('without undoing side effects');

    // DSH native tools & Group B+C tools remain completely intact
    expect([...globalMap.keys()].filter(name => name === 'bash' || name === 'pwsh')).toEqual([process.platform === 'win32' ? 'pwsh' : 'bash']);
    for (const unchanged of ['read', 'write', 'edit', 'apply_patch', 'task_graph', 'schedule_create', 'send_message', 'delegate_worker']) {
      expect(globalMap.has(unchanged), `missing untouched tool ${unchanged}`).toBe(true);
    }
  }, 40_000);
});
