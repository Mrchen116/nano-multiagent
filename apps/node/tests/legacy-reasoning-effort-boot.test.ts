import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildProviderPatches, prepareProfile, RuntimeClient } from '@nano/dsh-integration/client';
import { prepareConfiguredAgents } from '../src/agent-configuration-service.js';
import { CapabilityRequests } from '../src/capability-requests.js';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import { providerProfiles } from '../src/providers.js';

const flash = 'gemini-flash-latest';

const minimalSingleThreadFeatures = {
  task_graph: false,
  cron_scheduling: false,
  intelligent_ui: false,
  dreaming: false,
  memory_curation: false,
  skill_creation: false,
  plugin_management: false,
  heartbeat: false,
};

function legacyUpgradedConfig(home: string): NodeConfigurationFile {
  return {
    node: { node_id: 'node-upgrade', user_id: 'owner', workspace_base: join(home, 'workspaces') },
    im_service: { url: 'https://im.test', token: 'fixture' },
    llm: {
      default_model: `google/${flash}`,
      providers: [
        {
          name: 'google',
          native: true,
          models: [
            {
              id: flash,
              name: `google/${flash}`,
              // Exact DSH 0.2.2-rc.5 probe levels; 0.4.0-rc.2 drops "minimal".
              reasoning: { levels: ['minimal', 'low', 'medium', 'high'] },
            },
          ],
        },
        {
          name: 'fixed-api',
          native: false,
          protocol: 'openai-completions',
          base_url: 'http://127.0.0.1:9/v1',
          models: [
            {
              id: 'fixed-model',
              name: 'fixed-api/fixed-model',
              reasoning: 'fixed',
            },
          ],
        },
      ],
    },
    agents: [
      {
        agent_id: 'agent-healthy',
        title: 'Healthy Agent',
        workspace_root: join(home, 'workspaces', 'agent-healthy'),
        default_model: `google/${flash}`,
        reasoning_effort: 'high',
        work_mode: 'single_thread',
        features: minimalSingleThreadFeatures,
        skills: [],
        skills_selection_mode: 'explicit_denylist',
      },
      {
        agent_id: 'agent-stale',
        title: 'Stale Effort Agent',
        workspace_root: join(home, 'workspaces', 'agent-stale'),
        default_model: `google/${flash}`,
        reasoning_effort: 'minimal',
        work_mode: 'single_thread',
        features: minimalSingleThreadFeatures,
        skills: [],
        skills_selection_mode: 'explicit_denylist',
      },
      {
        agent_id: 'agent-fixed-stale',
        title: 'Fixed Model Stale Agent',
        workspace_root: join(home, 'workspaces', 'agent-fixed-stale'),
        default_model: 'fixed-api/fixed-model',
        reasoning_effort: 'high',
        work_mode: 'single_thread',
        features: minimalSingleThreadFeatures,
        skills: [],
        skills_selection_mode: 'explicit_denylist',
      },
    ],
  };
}

it('boots upgraded config when persisted agents carry unsupported or fixed reasoning_effort without silently replacing them', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-legacy-effort-boot-'));
  const configPath = join(home, 'config.yaml');
  const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    await writeFile(configPath, JSON.stringify(legacyUpgradedConfig(home)));
    const beforeYaml = await readFile(configPath, 'utf8');
    const config = await NodeConfiguration.read(configPath);

    // 1. Node startup projection succeeds for all agents without throwing or mutating YAML.
    const prepared = await prepareConfiguredAgents(config);
    expect(prepared.map((agent) => agent.agentId)).toEqual([
      'agent-healthy',
      'agent-stale',
      'agent-fixed-stale',
    ]);
    // Persisted explicit choices are preserved (never silently substituted).
    expect(prepared.find((a) => a.agentId === 'agent-healthy')?.reasoningEffort).toBe('high');
    expect(prepared.find((a) => a.agentId === 'agent-stale')?.reasoningEffort).toBe('minimal');
    expect(prepared.find((a) => a.agentId === 'agent-fixed-stale')?.reasoningEffort).toBe('high');
    expect(await readFile(configPath, 'utf8')).toBe(beforeYaml);
    const warnings = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(warnings).toContain('agent-stale');
    expect(warnings).toContain('agent-fixed-stale');

    // 2. Unrelated node-level settings & file-owned agent metadata writes remain unblocked.
    await expect(
      config.persistNodeSettings({
        ...config.value,
        gateway: { ...(config.value.gateway ?? {}), autostart: false },
      }),
    ).resolves.toBeUndefined();
    await expect(config.setWorkflowGuideline('agent-stale', 'large')).resolves.toMatchObject({
      agentId: 'agent-stale',
      reasoningEffort: 'minimal',
      workflow: { sizeGuideline: 'large' },
    });

    // 3. Settings page capability & prompt preview succeed for the affected agents so the user can fix them.
    const inspectedConfigs: Array<{ method: string; reasoningEffort?: string }> = [];
    const requests = new CapabilityRequests({
      configuration: config,
      packageManager: 'pnpm',
      inspector: {
        inspect: vi.fn(async (input: { method: string; config: { reasoningEffort?: string } }) => {
          inspectedConfigs.push({ method: input.method, reasoningEffort: input.config.reasoningEffort });
          return input.method === 'catalog'
            ? { tools: [], skills: [], workflows: [] }
            : { prompt: 'preview prompt', section_count: 1 };
        }),
        cancelAll: vi.fn(),
      } as never,
    });
    const replies: unknown[] = [];
    await requests.catalog(
      { agent_id: 'agent-stale' },
      { requestId: 'req-cat-1' },
      async (reply) => { replies.push(reply); },
    );
    await requests.preview(
      { agent_id: 'agent-fixed-stale', work_mode: 'single_thread', features: {}, tool_ids: [], skill_ids: [] },
      { requestId: 'req-prev-1' },
      async (reply) => { replies.push(reply); },
    );
    expect(replies[0]).toMatchObject({
      agent_id: 'agent-stale',
      capabilities: {
        models: expect.arrayContaining([
          expect.objectContaining({
            name: `google/${flash}`,
            reasoning: { kind: 'selectable', default: 'medium', levels: ['low', 'medium', 'high'] },
          }),
        ]),
      },
    });
    expect(replies[1]).toMatchObject({ preview: { prompt: 'preview prompt', section_count: 1 } });
    // Ephemeral inspection drops invalid reasoningEffort so preview mount does not fail.
    expect(inspectedConfigs).toEqual([
      { method: 'catalog', reasoningEffort: undefined },
      { method: 'preview', reasoningEffort: undefined },
    ]);

    // 4. Strict write invariants remain intact: default runtime(), resolve(), and persist() still reject invalid values.
    const staleStored = config.current('agent-stale')!;
    const fixedStored = config.current('agent-fixed-stale')!;
    expect(() => config.runtime(staleStored)).toThrow(/Unsupported reasoning effort/);
    expect(() => config.runtime(fixedStored)).toThrow(/fixed reasoning/);
    await expect(config.resolve(staleStored, false)).rejects.toThrow(/Unsupported reasoning effort/);
    await expect(config.resolve(fixedStored, false)).rejects.toThrow(/fixed reasoning/);
    await expect(config.persist(staleStored)).rejects.toThrow(/Unsupported reasoning effort/);

    // 5. Updating the affected agent to a valid effort succeeds cleanly.
    const fixedCandidate = await config.resolve({ ...staleStored, reasoning_effort: 'medium' }, false);
    await config.persist(fixedCandidate);
    expect(config.runtime(config.current('agent-stale')!).reasoningEffort).toBe('medium');
  } finally {
    stderrSpy.mockRestore();
    await rm(home, { recursive: true, force: true });
  }
});

it('still rejects invalid provider-level default reasoning even in boot tolerance mode', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-bad-provider-default-'));
  const configPath = join(home, 'config.yaml');
  try {
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'n', user_id: 'u', workspace_base: home },
        im_service: { url: 'https://im.test', token: 'fixture' },
        llm: {
          default_model: 'custom/m',
          providers: [
            {
              name: 'custom',
              native: false,
              protocol: 'openai-completions',
              base_url: 'http://127.0.0.1:9/v1',
              models: [
                {
                  id: 'm',
                  name: 'custom/m',
                  reasoning_efforts: { off: null, low: 'low', high: 'high' },
                  reasoning: { default: 'medium' },
                },
              ],
            },
          ],
        },
        agents: [
          {
            agent_id: 'a1',
            workspace_root: home,
            default_model: 'custom/m',
            skills: [],
            skills_selection_mode: 'explicit_denylist',
          },
        ],
      }),
    );
    const config = await NodeConfiguration.read(configPath);
    expect(() =>
      config.runtime(config.value.agents[0]!, { allowUnsupportedReasoningEffort: true }),
    ).toThrow(/reasoning effort/i);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('initializes real DSH partition with healthy and stale-effort agents, isolates stale turns, and recovers in-place after fixing', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-upgrade-boot-'));
  const configPath = join(home, 'config.yaml');
  const runtimeHome = join(home, 'runtime');
  let client: RuntimeClient | undefined;
  const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    const raw: NodeConfigurationFile = {
      node: { node_id: 'node-dsh', user_id: 'owner', workspace_base: join(home, 'workspaces') },
      im_service: { url: 'https://im.test', token: 'fixture' },
      llm: {
        default_model: 'custom/flash',
        providers: [
          {
            name: 'custom',
            native: false,
            protocol: 'openai-completions',
            base_url: 'http://127.0.0.1:9/v1',
            models: [
              {
                id: 'flash',
                name: 'custom/flash',
                reasoning_efforts: { low: 'low', medium: 'medium', high: 'high' },
              },
            ],
          },
        ],
      },
      agents: [
        {
          agent_id: 'agent-healthy',
          title: 'Healthy',
          workspace_root: join(home, 'workspaces', 'agent-healthy'),
          default_model: 'custom/flash',
          reasoning_effort: 'high',
          work_mode: 'single_thread',
          features: minimalSingleThreadFeatures,
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        },
        {
          agent_id: 'agent-stale',
          title: 'Stale',
          workspace_root: join(home, 'workspaces', 'agent-stale'),
          default_model: 'custom/flash',
          reasoning_effort: 'minimal',
          work_mode: 'single_thread',
          features: minimalSingleThreadFeatures,
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        },
      ],
    };
    await writeFile(configPath, JSON.stringify(raw));
    const config = await NodeConfiguration.read(configPath);
    const agents = await prepareConfiguredAgents(config);

    const { providers, env } = providerProfiles(config.value.llm);
    const plugin = join(home, 'probe.mjs');
    await writeFile(
      plugin,
      `import { appendFile } from 'node:fs/promises';
      export const name = 'boot-upgrade-probe';
      export const inject = ['llm'];
      export function apply(ctx) {
        ctx.on('llm/stream', async function*(request) {
          await appendFile(process.env.DSH_HOME + '/calls', JSON.stringify({ model: request.model, effort: request.reasoningEffort }) + '\\n');
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        });
      }`,
    );
    await prepareProfile(runtimeHome, [
      ...buildProviderPatches(providers),
      { insert: [{ id: 'boot-upgrade-probe', name: plugin }] },
    ]);
    client = new RuntimeClient({ home: runtimeHome, cwd: home, env });
    client.rpc.handle('product.task_context.prepare', () => ({ messages: [], revoked: [] }));
    client.rpc.handle('product.task_context.commit', () => ({ confirmed: [] }));
    client.rpc.handle('model.check', () => ({ published: false }));

    // Real DSH partition initializes cleanly with both healthy and stale-effort agents.
    await expect(
      client.rpc.request('initialize', { protocol: 1, agents, bindings: [], providers }),
    ).resolves.toMatchObject({ protocol: 1 });

    const healthy = agents.find((a) => a.agentId === 'agent-healthy')!;
    const stale = agents.find((a) => a.agentId === 'agent-stale')!;

    // Healthy agent chats normally.
    await client.rpc.request('session.ensure', {
      sessionId: 'sess-healthy',
      agentId: healthy.agentId,
      revision: healthy.revision,
      ownerId: 'owner',
      cwd: healthy.workspace,
    });
    const ended = Promise.withResolvers<void>();
    const stop = client.rpc.onNotification((method, value) => {
      const hint = value as { sessionId: string; event: { type: string } };
      if (method === 'session.event' && hint.sessionId === 'sess-healthy' && hint.event.type === 'turn/end') {
        ended.resolve();
      }
    });
    try {
      await client.rpc.request('session.submit', {
        sessionId: 'sess-healthy',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'hello' }],
        source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: 'in-1' },
      });
      await ended.promise;
    } finally {
      stop();
    }
    expect(await client.rpc.request('session.lookup', { sessionId: 'sess-healthy', inputId: 'in-1' })).toMatchObject({
      terminal: { kind: 'completed' },
    });

    // Stale agent explicitly fails its own turn without crashing the partition, making an outbound call, or silently replacing effort.
    await client.rpc.request('session.ensure', {
      sessionId: 'sess-stale',
      agentId: stale.agentId,
      revision: stale.revision,
      ownerId: 'owner',
      cwd: stale.workspace,
    });
    const staleEnded = Promise.withResolvers<void>();
    const stopStale = client.rpc.onNotification((method, value) => {
      const hint = value as { sessionId: string; event: { type: string } };
      if (method === 'session.event' && hint.sessionId === 'sess-stale' && hint.event.type === 'turn/end') {
        staleEnded.resolve();
      }
    });
    try {
      await client.rpc.request('session.submit', {
        sessionId: 'sess-stale',
        inputId: 'in-stale-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'hello stale' }],
        source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: 'in-stale-1' },
      });
      await staleEnded.promise;
    } finally {
      stopStale();
    }
    expect(
      await client.rpc.request('session.lookup', { sessionId: 'sess-stale', inputId: 'in-stale-1' }),
    ).toMatchObject({ terminal: { kind: 'error' } });
    // Verify no outbound LLM call was made for the stale turn.
    expect((await readFile(join(runtimeHome, 'calls'), 'utf8')).trim().split('\n')).toHaveLength(1);

    // Fix the stale agent's effort to a valid level and apply live; it recovers in-place.
    const repaired = await config.resolve({ ...config.current('agent-stale')!, reasoning_effort: 'medium' }, false);
    await config.persist(repaired);
    const repairedRuntime = config.runtime(config.current('agent-stale')!);
    await expect(
      client.rpc.request('configuration.apply', {
        ...repairedRuntime,
        operationId: 'op-repair-1',
        fingerprint: repairedRuntime.revision,
      }),
    ).resolves.toMatchObject({ effective: true });

    await client.rpc.request('session.ensure', {
      sessionId: 'sess-stale-repaired',
      agentId: repairedRuntime.agentId,
      revision: repairedRuntime.revision,
      ownerId: 'owner',
      cwd: repairedRuntime.workspace,
    });
    const repairedEnded = Promise.withResolvers<void>();
    const stopRepaired = client.rpc.onNotification((method, value) => {
      const hint = value as { sessionId: string; event: { type: string } };
      if (method === 'session.event' && hint.sessionId === 'sess-stale-repaired' && hint.event.type === 'turn/end') {
        repairedEnded.resolve();
      }
    });
    try {
      await client.rpc.request('session.submit', {
        sessionId: 'sess-stale-repaired',
        inputId: 'in-repaired-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'now repaired' }],
        source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: 'in-repaired-1' },
      });
      await repairedEnded.promise;
    } finally {
      stopRepaired();
    }
    expect(
      await client.rpc.request('session.lookup', { sessionId: 'sess-stale-repaired', inputId: 'in-repaired-1' }),
    ).toMatchObject({ terminal: { kind: 'completed' } });

    const calls = (await readFile(join(runtimeHome, 'calls'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(calls).toEqual([
      { model: 'flash', effort: 'high' },
      { model: 'flash', effort: 'medium' },
    ]);
  } finally {
    stderrSpy.mockRestore();
    if (client) await client.shutdown().catch(() => {});
    await rm(home, { recursive: true, force: true });
  }
}, process.platform === 'win32' ? 60_000 : 30_000);
