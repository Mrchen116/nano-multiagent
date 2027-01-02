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

it('initializes real DSH partition with healthy, stale, native fixed, and narrowed-effort agents, isolates stale turns, and recovers in-place', async () => {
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
        default_model: `google/${flash}`,
        providers: [
          {
            name: 'google',
            native: true,
            models: [
              {
                id: flash,
                name: `google/${flash}`,
                reasoning: { levels: ['minimal', 'low', 'medium', 'high'] },
              },
              {
                id: 'gemini-2.5-pro',
                name: 'google/gemini-2.5-pro',
                reasoning: 'fixed',
              },
              {
                id: 'gemini-2.5-flash',
                name: 'google/gemini-2.5-flash',
                reasoning: { levels: ['low', 'high'] },
              },
            ],
          },
          {
            name: 'custom-fixed',
            native: false,
            protocol: 'openai-completions',
            base_url: 'http://127.0.0.1:9/v1',
            models: [
              {
                id: 'fixed-model',
                name: 'custom-fixed/fixed-model',
                reasoning: 'fixed',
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
          default_model: `google/${flash}`,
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
          default_model: `google/${flash}`,
          reasoning_effort: 'minimal',
          work_mode: 'single_thread',
          features: minimalSingleThreadFeatures,
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        },
        {
          agent_id: 'agent-native-fixed',
          title: 'Native Fixed Stale',
          workspace_root: join(home, 'workspaces', 'agent-native-fixed'),
          default_model: 'google/gemini-2.5-pro',
          reasoning_effort: 'high',
          work_mode: 'single_thread',
          features: minimalSingleThreadFeatures,
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        },
        {
          agent_id: 'agent-native-narrow',
          title: 'Native Narrow Stale',
          workspace_root: join(home, 'workspaces', 'agent-native-narrow'),
          default_model: 'google/gemini-2.5-flash',
          reasoning_effort: 'medium',
          work_mode: 'single_thread',
          features: minimalSingleThreadFeatures,
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        },
        {
          agent_id: 'agent-custom-fixed',
          title: 'Custom Fixed Stale',
          workspace_root: join(home, 'workspaces', 'agent-custom-fixed'),
          default_model: 'custom-fixed/fixed-model',
          reasoning_effort: 'high',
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
          await appendFile(process.env.DSH_HOME + '/calls', JSON.stringify({ model: request.model, effort: request.reasoningEffort ?? null }) + '\\n');
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        });
      }`,
    );
    await prepareProfile(runtimeHome, [
      ...buildProviderPatches(providers),
      { insert: [{ id: 'boot-upgrade-probe', name: plugin }] },
    ]);
    client = new RuntimeClient({ home: runtimeHome, cwd: home, env: { ...env, GOOGLE_API_KEY: 'fixture' } });
    client.rpc.handle('product.task_context.prepare', () => ({ messages: [], revoked: [] }));
    client.rpc.handle('product.task_context.commit', () => ({ confirmed: [] }));
    client.rpc.handle('model.check', () => ({ published: false }));

    const healthy = agents.find((a) => a.agentId === 'agent-healthy')!;
    const stale = agents.find((a) => a.agentId === 'agent-stale')!;
    const nativeFixed = agents.find((a) => a.agentId === 'agent-native-fixed')!;
    const nativeNarrow = agents.find((a) => a.agentId === 'agent-native-narrow')!;
    const customFixed = agents.find((a) => a.agentId === 'agent-custom-fixed')!;

    // Real DSH partition initializes cleanly even with pendingConfigurations carrying an effortOverrides-stale candidate.
    await expect(
      client.rpc.request('initialize', {
        protocol: 1,
        agents,
        bindings: [],
        providers,
        pendingConfigurations: [
          { operationId: 'pending-stale-fixed', fingerprint: nativeFixed.revision, config: nativeFixed },
        ],
      }),
    ).resolves.toMatchObject({ protocol: 1 });

    // Release the replayed pending reservation (simulating recovery rejecting/clearing the stale pending op)
    // before exercising live recovery on agent-native-fixed.
    await client.rpc.request('configuration.release', {
      agentId: nativeFixed.agentId,
      operationId: 'pending-stale-fixed',
    });

    const runTurn = async (sessionId: string, agent: typeof healthy, inputId: string, text: string) => {
      await client!.rpc.request('session.ensure', {
        sessionId,
        agentId: agent.agentId,
        revision: agent.revision,
        ownerId: 'owner',
        cwd: agent.workspace,
      });
      const ended = Promise.withResolvers<void>();
      const stop = client!.rpc.onNotification((method, value) => {
        const hint = value as { sessionId: string; event: { type: string } };
        if (method === 'session.event' && hint.sessionId === sessionId && hint.event.type === 'turn/end') {
          ended.resolve();
        }
      });
      try {
        await client!.rpc.request('session.submit', {
          sessionId,
          inputId,
          mode: 'followup',
          content: [{ type: 'text', text }],
          source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: inputId },
        });
        await ended.promise;
      } finally {
        stop();
      }
      return client!.rpc.request('session.lookup', { sessionId, inputId });
    };

    // 1. Healthy agent chats normally.
    expect(await runTurn('sess-healthy', healthy, 'in-1', 'hello')).toMatchObject({
      terminal: { kind: 'completed' },
    });

    // 2. All four stale agents attach via session.ensure without crashing and fail ONLY their own turn with zero outbound calls.
    expect(await runTurn('sess-stale', stale, 'in-stale-1', 'hello stale')).toMatchObject({
      terminal: { kind: 'error' },
    });
    expect(await runTurn('sess-native-fixed', nativeFixed, 'in-nfixed-1', 'hello fixed')).toMatchObject({
      terminal: { kind: 'error' },
    });
    expect(await runTurn('sess-native-narrow', nativeNarrow, 'in-nnarrow-1', 'hello narrow')).toMatchObject({
      terminal: { kind: 'error' },
    });
    expect(await runTurn('sess-custom-fixed', customFixed, 'in-cfixed-1', 'hello custom fixed')).toMatchObject({
      terminal: { kind: 'error' },
    });
    expect((await readFile(join(runtimeHome, 'calls'), 'utf8')).trim().split('\n')).toHaveLength(1);

    // 3. Recover selectable stale agent by setting a valid effort ('medium').
    const repairedStale = await config.resolve({ ...config.current('agent-stale')!, reasoning_effort: 'medium' }, false);
    await config.persist(repairedStale);
    const repairedStaleRt = config.runtime(config.current('agent-stale')!);
    await expect(
      client.rpc.request('configuration.apply', {
        ...repairedStaleRt,
        operationId: 'op-repair-stale',
        fingerprint: repairedStaleRt.revision,
      }),
    ).resolves.toMatchObject({ effective: true });
    expect(await runTurn('sess-stale-repaired', repairedStaleRt, 'in-repaired-stale', 'now repaired')).toMatchObject({
      terminal: { kind: 'completed' },
    });

    // 4. Recover fixed-model stale agent by clearing reasoning_effort to null (inherit).
    const repairedFixed = await config.resolve({ ...config.current('agent-native-fixed')!, reasoning_effort: null }, false);
    await config.persist(repairedFixed);
    const repairedFixedRt = config.runtime(config.current('agent-native-fixed')!);
    expect(repairedFixedRt.reasoningEffort).toBeUndefined();
    await expect(
      client.rpc.request('configuration.apply', {
        ...repairedFixedRt,
        operationId: 'op-repair-fixed',
        fingerprint: repairedFixedRt.revision,
      }),
    ).resolves.toMatchObject({ effective: true });
    expect(await runTurn('sess-fixed-repaired', repairedFixedRt, 'in-repaired-fixed', 'fixed cleared')).toMatchObject({
      terminal: { kind: 'completed' },
    });

    const calls = (await readFile(join(runtimeHome, 'calls'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(calls).toEqual([
      { model: flash, effort: 'high' },
      { model: flash, effort: 'medium' },
      { model: 'gemini-2.5-pro', effort: 'off' },
    ]);
  } finally {
    stderrSpy.mockRestore();
    if (client) await client.shutdown().catch(() => {});
    await rm(home, { recursive: true, force: true });
  }
}, process.platform === 'win32' ? 60_000 : 30_000);
