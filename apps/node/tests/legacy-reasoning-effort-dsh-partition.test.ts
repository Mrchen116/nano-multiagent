import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildProviderPatches, prepareProfile, RuntimeClient } from '@nano/dsh-integration/client';
import { prepareConfiguredAgents } from '../src/agent-configuration-service.js';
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

    // 2a. Non-model updates (`setWorkflowGuideline` / `setAgentKnowledge`) succeed end-to-end through DSH
    // `configuration.apply` without disk/memory split and without silently rewriting invalid reasoningEffort.
    const staleWithGuideline = await config.setWorkflowGuideline('agent-stale', 'large');
    await expect(
      client.rpc.request('configuration.apply', {
        ...staleWithGuideline,
        operationId: 'op-stale-guideline',
        fingerprint: staleWithGuideline.revision,
      }),
    ).resolves.toMatchObject({ effective: true });
    const fixedWithKnowledge = await config.setAgentKnowledge('agent-native-fixed', {
      enabled: false,
      sources: [],
    });
    expect(fixedWithKnowledge).not.toBeNull();
    await expect(
      client.rpc.request('configuration.apply', {
        ...fixedWithKnowledge!,
        operationId: 'op-fixed-knowledge',
        fingerprint: fixedWithKnowledge!.revision,
      }),
    ).resolves.toMatchObject({ effective: true });
    expect(await runTurn('sess-stale-post-guideline', staleWithGuideline, 'in-stale-post-gl', 'still stale')).toMatchObject({
      terminal: { kind: 'error' },
    });
    expect(await runTurn('sess-fixed-post-knowledge', fixedWithKnowledge!, 'in-fixed-post-kn', 'still fixed')).toMatchObject({
      terminal: { kind: 'error' },
    });

    // 2b. Adding an unrelated provider via `model.setup.sync` must NOT silently replace invalid explicit
    // `reasoningEffort` in memory on untouched providers (`agent-native-narrow`, `agent-native-fixed`).
    await client.rpc.request('model.setup.sync', {
      providers: {
        ...providers,
        openai: {
          api: 'openai-responses',
          baseURL: 'https://api.openai.com/v1',
          defaultModel: 'gpt-5-mini',
          models: [{ id: 'gpt-5-mini', name: 'GPT-5 Mini' }],
        },
      },
      records: {
        openai: { kind: 'api-key', key: 'fixture-openai' },
      },
    });
    expect(await runTurn('sess-native-narrow-post-sync', nativeNarrow, 'in-nnarrow-post-sync', 'still invalid')).toMatchObject({
      terminal: { kind: 'error' },
    });
    expect(await runTurn('sess-native-fixed-post-sync', nativeFixed, 'in-nfixed-post-sync', 'still fixed')).toMatchObject({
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
