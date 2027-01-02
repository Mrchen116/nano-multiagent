import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConfigurationOperations } from '@nano/personal-assistant';
import { agentConfigurationFingerprint } from '@nano/product-contracts';
import { expect, it, vi } from 'vitest';
import { prepareConfiguredAgents } from '../src/agent-configuration-service.js';
import { CapabilityRequests } from '../src/capability-requests.js';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';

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

it('recovers an already-persisted pending receipt with legacy invalid reasoning_effort without crashing ordinary partition boot', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-pending-legacy-recover-'));
  const configPath = join(home, 'config.yaml');
  const dbPath = join(home, 'configuration.sqlite3');
  try {
    await writeFile(configPath, JSON.stringify(legacyUpgradedConfig(home)));
    const beforeYaml = await readFile(configPath, 'utf8');
    const config = await NodeConfiguration.read(configPath);
    const staleCurrent = config.current('agent-stale')!;
    const desired = agentConfigurationFingerprint(staleCurrent);

    const appliedConfigs: Array<{ agentId: string; reasoningEffort?: string }> = [];
    const operations = new ConfigurationOperations(dbPath, {
      current: (agentId) => config.current(agentId),
      resolve: (candidate, create) => config.resolve(candidate, create),
      persist: (candidate) => config.persist(candidate),
      prepare: async (candidate, _intent, _replay, _priorSwitch, persisted) => {
        // Mirrors `agent-configuration-service.ts`: persisted replay projects with `allowUnsupportedReasoningEffort: persisted`.
        const next = config.runtime(candidate, { allowUnsupportedReasoningEffort: persisted });
        expect(next.reasoningEffort).toBe('minimal');
        return { ready: true };
      },
      apply: async (candidate) => {
        const next = config.runtime(candidate, { allowUnsupportedReasoningEffort: true });
        appliedConfigs.push({ agentId: next.agentId, reasoningEffort: next.reasoningEffort });
      },
    });

    // Seed a crash-before-applied `pending` receipt matching disk `config.yaml` (`fingerprint === desired`).
    const db = new DatabaseSync(dbPath);
    const intent = {
      operation_id: 'op-crash-before-upgrade',
      agent: staleCurrent,
      candidate_fingerprint: desired,
      expected_previous_fingerprint: 'prior-before-crash',
    };
    db.prepare('INSERT INTO operations (id, receipt) VALUES (?, ?)').run(
      intent.operation_id,
      JSON.stringify({ kind: 'apply', status: 'pending', intent, candidate: staleCurrent }),
    );
    db.close();

    await expect(operations.recover()).resolves.toBeUndefined();
    expect(operations.pending()).toEqual([]);
    expect(appliedConfigs).toEqual([{ agentId: 'agent-stale', reasoningEffort: 'minimal' }]);
    expect(await readFile(configPath, 'utf8')).toBe(beforeYaml);
    await operations.close();
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
});
