import { expectPrivateFile } from './private-file.js';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump, load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import { NodeConfiguration } from '../src/configuration.js';
import { LocalNodeBridge } from '../src/local-bridge.js';
import type { RuntimePartition } from '../src/runtime-partitions.js';
import {
  createDaemonModelImporter,
  importSoloModels,
  inspectSoloAssets,
  mergeImportedSoloModels,
  mergeWriteDshCredentialsRecords,
  readDshCredentialsRecords,
  type DshCredentialRecord,
} from '../src/solo-bridge.js';

async function setupWorkspaceLayout() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nano-solo-models-')));
  const soloDir = join(root, 'connections', 'solo-local');
  const teamDir = join(root, 'connections', 'team-alpha');
  const soloDshHome = join(soloDir, '.dsh-runtime', 'node-solo');
  const teamDshHome = join(teamDir, '.dsh-runtime', 'node-team');
  await mkdir(soloDshHome, { recursive: true });
  await mkdir(teamDshHome, { recursive: true });

  const soloConfigPath = join(soloDir, 'config.yaml');
  const teamConfigPath = join(teamDir, 'config.yaml');
  const secretApiKey = 'sk-SUPER-SECRET-SOLO-KEY-9911';

  await writeFile(
    soloConfigPath,
    dump({
      node: { node_id: 'node-solo', node_name: 'Solo-Mac', user_id: 'owner-alice' },
      im_service: { url: 'http://127.0.0.1:18011', token: 'solo-tok' },
      gateway: { environment: { NANO_OWNER_CONFIG_ROOT: soloDir } },
      agents: [],
      llm: {
        default_model: 'nano-solo-proxy/qwen-max',
        providers: [
          {
            name: 'openai-codex',
            display_name: 'ChatGPT',
            native: true,
            credential_stored: true,
            models: [{ name: 'openai-codex/gpt-5.4', id: 'gpt-5.4', display_name: 'GPT-5.4' }],
          },
          {
            name: 'anthropic',
            display_name: 'Anthropic',
            native: true,
            credential_stored: true,
            models: [{ name: 'anthropic/claude-sonnet-4-6', id: 'claude-sonnet-4-6' }],
          },
          {
            name: 'nano-solo-proxy',
            display_name: 'Local Proxy',
            native: false,
            protocol: 'openai-completions',
            base_url: 'http://127.0.0.1:4000/',
            credential_stored: false,
            models: [
              { name: 'nano-solo-proxy/qwen-max', id: 'qwen-max', display_name: 'Qwen Max' },
              { name: 'nano-solo-proxy/deepseek-v3', id: 'deepseek-v3', display_name: 'DeepSeek V3' },
            ],
          },
          {
            name: 'nano-unready',
            display_name: 'Unconfigured Cloud',
            native: false,
            protocol: 'openai-completions',
            base_url: 'https://api.unconfigured.example/v1',
            credential_stored: false,
            models: [{ name: 'nano-unready/m1', id: 'm1' }],
          },
        ],
      },
    }),
  );

  await mergeWriteDshCredentialsRecords(join(soloDshHome, '.credentials.yaml'), {
    'openai-codex': { kind: 'grant', payload: { refresh_token: 'rt-secret-oauth', expires_at: 9999999999 } },
    anthropic: { kind: 'api-key', key: secretApiKey },
  });

  return { root, soloDir, teamDir, soloDshHome, teamDshHome, soloConfigPath, teamConfigPath, secretApiKey };
}

it('redacts all Solo assets on foreign_owner and classifies oauth, api_key, local_keyless, and none without leaking secrets', async () => {
  const ctx = await setupWorkspaceLayout();
  try {
    await writeFile(
      ctx.teamConfigPath,
      dump({
        node: { node_id: 'node-team', node_name: 'Team-Mac', user_id: 'owner-alice' },
        im_service: { url: 'https://team.example.com', token: 'team-tok' },
        gateway: { environment: { NANO_OWNER_CONFIG_ROOT: ctx.teamDir } },
        agents: [],
        llm: {
          default_model: 'nano-team-existing/qwen-max',
          providers: [
            {
              name: 'nano-team-existing',
              display_name: 'Local Proxy',
              native: false,
              protocol: 'openai-completions',
              base_url: 'http://127.0.0.1:4000',
              credential_stored: true,
              models: [{ name: 'nano-team-existing/qwen-max', id: 'qwen-max', display_name: 'Qwen Max' }],
            },
          ],
        },
      }),
    );

    // 1. Foreign owner MUST receive empty arrays and solo_initialized=false.
    const foreign = await inspectSoloAssets({
      origin: 'https://team.example.com',
      ownerId: 'intruder-bob',
      configPath: ctx.teamConfigPath,
    });
    expect(foreign).toEqual({
      solo_initialized: false,
      solo_default_model: null,
      team_node_status: {
        ownership: 'foreign_owner',
        node_id: null,
        node_name: 'Team-Mac',
        running: false,
        connected: false,
      },
      model_services: [],
      agents: [],
    });

    // 2. Same owner sees redacted classifications and custom service matching, with zero secret leakage.
    const ownerView = await inspectSoloAssets({
      origin: 'https://team.example.com',
      ownerId: 'owner-alice',
      configPath: ctx.teamConfigPath,
    });
    const serialized = JSON.stringify(ownerView);
    expect(serialized).not.toContain(ctx.secretApiKey);
    expect(serialized).not.toContain('rt-secret-oauth');
    expect(ownerView.solo_initialized).toBe(true);
    expect(ownerView.solo_default_model).toBe('nano-solo-proxy/qwen-max');

    const byName = new Map(ownerView.model_services.map(s => [s.provider_name, s]));
    expect(byName.get('openai-codex')).toMatchObject({ auth_kind: 'oauth', credential_ready: true, already_on_team_node: false });
    expect(byName.get('anthropic')).toMatchObject({ auth_kind: 'api_key', credential_ready: true, already_on_team_node: false });
    expect(byName.get('nano-solo-proxy')).toMatchObject({
      auth_kind: 'local_keyless',
      credential_ready: true,
      already_on_team_node: false, // deepseek-v3 is not yet on team node
      matched_team_provider_name: 'nano-team-existing',
    });
    expect(byName.get('nano-unready')).toMatchObject({ auth_kind: 'none', credential_ready: false });
  } finally {
    await rm(ctx.root, { recursive: true, force: true });
  }
});

it('hot-imports models via LocalNodeBridge serial queue, preserves existing Team credentials, injects nano-local-proxy, and syncs PA partitions', async () => {
  const ctx = await setupWorkspaceLayout();
  let bridge: LocalNodeBridge | undefined;
  try {
    const activePaKey = 'personal:bind-live:1';
    const solo = await NodeConfiguration.read(ctx.soloConfigPath);
    solo.value.llm.providers.push({
      name: 'deepseek', native: true, models: [{ name: 'deepseek/deepseek-flash', id: 'deepseek-flash' }],
    });
    await writeFile(ctx.soloConfigPath, dump(solo.value));
    await mergeWriteDshCredentialsRecords(join(ctx.soloDshHome, '.credentials.yaml'), {
      deepseek: { kind: 'api-key', key: 'legacy-api-key' },
    });
    const inactivePaKey = 'personal:bind-cold:1';
    const inactivePaDir = join(ctx.teamDshHome, 'pa', Buffer.from(inactivePaKey).toString('base64url'));
    await mkdir(inactivePaDir, { recursive: true });
    await mergeWriteDshCredentialsRecords(join(inactivePaDir, '.credentials.yaml'), {
      'nano-team-keep': { kind: 'api-key', key: 'sk-team-keep-existing' },
    });

    await writeFile(
      ctx.teamConfigPath,
      dump({
        node: { node_id: 'node-team', node_name: 'Team-Mac', user_id: 'owner-alice' },
        im_service: { url: 'https://team.example.com', token: 'team-tok' },
        gateway: { environment: { NANO_OWNER_CONFIG_ROOT: ctx.teamDir } },
        agents: [],
        llm: {
          default_model: 'nano-team-keep/team-m1',
          tool_approval_model: 'nano-team-keep/team-m1',
          providers: [
            {name:'deepseek', native:true, credential_stored:true, models:[{name:'deepseek/deepseek-flash',id:'deepseek-flash'}]},
            {
              name: 'nano-team-keep',
              display_name: 'Existing Team Cloud',
              native: false,
              protocol: 'openai-completions',
              base_url: 'https://llm.team.internal/v1',
              credential_stored: true,
              models: [{ name: 'nano-team-keep/team-m1', id: 'team-m1' }],
            },
            {
              name: 'nano-team-proxy',
              display_name: 'Local Proxy',
              native: false,
              protocol: 'openai-completions',
              base_url: 'http://127.0.0.1:4000',
              credential_stored: true,
              models: [{ name: 'nano-team-proxy/qwen-max', id: 'qwen-max' }],
            },
          ],
        },
      }),
    );

    const teamConfiguration = await NodeConfiguration.read(ctx.teamConfigPath);
    const modelChangedRevisions: string[] = [];
    teamConfiguration.onModelsChanged = rev => modelChangedRevisions.push(rev);

    let ordinarySnapshot: {
      providers: Record<string, Record<string, unknown>>;
      records: Record<string, DshCredentialRecord | null>;
      legacyDeepSeekRecord?: DshCredentialRecord;
    } = {
      legacyDeepSeekRecord: {kind:'api-key',key:'old-team-legacy'},
      providers: { 'nano-team-keep': { api: 'openai-completions', baseURL: 'https://llm.team.internal/v1' } },
      records: { 'nano-team-keep': { kind: 'api-key', key: 'sk-team-keep-existing' } },
    };
    const syncedByPartition = new Map<string, typeof ordinarySnapshot>();

    const makePartition = (key: string): RuntimePartition => ({
      key,
      agents: [],
      generation: 1,
      state: 'available',
      runtime: {
        available: true,
        request: async (method: string, params: unknown) => {
          if (key === 'cli-main') throw new Error(`Unsupported CliMainRuntime method: ${method}`);
          if (method === 'model.setup.snapshot') return structuredClone(ordinarySnapshot);
          if (method === 'model.setup.sync') {
            const snap = structuredClone(params as typeof ordinarySnapshot);
            syncedByPartition.set(key, snap);
            if (key === 'ordinary') ordinarySnapshot = snap;
            return {};
          }
          return {};
        },
        onNotification: () => () => {},
        handle: () => {},
        start: async () => {},
        resumeAfterDependency: async () => {},
        shutdown: async () => {},
      },
    });

    const partitions = new Map<string, RuntimePartition>([
      ['ordinary', makePartition('ordinary')],
      [activePaKey, makePartition(activePaKey)],
      ['cli-main', makePartition('cli-main')],
    ]);
    let busy = false;
    const importer = createDaemonModelImporter({
      configuration: teamConfiguration,
      runtime: { partitions, start: async () => {} },
      dshHome: ctx.teamDshHome,
      isBusy: () => busy,
    });

    bridge = new LocalNodeBridge({
      configPath: ctx.teamConfigPath,
      nodeId: 'node-team',
      ownerId: () => 'owner-alice',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      runtime: { request: async () => ({}) },
      importModels: importer,
    });
    await bridge.start();

    // Busy rejection -> 409 node_busy
    busy = true;
    await expect(
      importSoloModels({ providers: ['anthropic'] }, { origin: 'https://team.example.com', ownerId: 'owner-alice', configPath: ctx.teamConfigPath }),
    ).rejects.toMatchObject({ status: 409, errorCode: 'node_busy' });
    busy = false;

    // Concurrent online imports serialize cleanly without revision conflict!
    const [resA, resB] = await Promise.all([
      importSoloModels(
        { providers: ['nano-solo-proxy', 'openai-codex'] },
        { origin: 'https://team.example.com', ownerId: 'owner-alice', configPath: ctx.teamConfigPath },
      ),
      importSoloModels(
        { providers: ['anthropic', 'deepseek'] },
        { origin: 'https://team.example.com', ownerId: 'owner-alice', configPath: ctx.teamConfigPath },
      ),
    ]);

    expect(resA.hot_reloaded).toBe(true);
    expect(resA.provider_name_map['nano-solo-proxy']).toBe('nano-team-proxy');
    expect(resA.model_name_map['nano-solo-proxy/deepseek-v3']).toBe('nano-team-proxy/deepseek-v3');
    expect(resB.hot_reloaded).toBe(true);
    expect(modelChangedRevisions).toHaveLength(2);
    expect(syncedByPartition.has('cli-main')).toBe(false);

    // Both ordinary and active PA partitions received full merged credentials without dropping nano-team-keep.
    for (const key of ['ordinary', activePaKey]) {
      const synced = syncedByPartition.get(key)!;
      expect(synced.records['nano-team-keep']).toEqual({ kind: 'api-key', key: 'sk-team-keep-existing' });
      expect(synced.records['nano-team-proxy']).toEqual({ kind: 'api-key', key: 'nano-local-proxy' });
      expect(synced.providers['nano-team-proxy']?.apiKeyEnv).toBeUndefined();
      expect(synced.records.anthropic).toEqual({ kind: 'api-key', key: ctx.secretApiKey });
      expect(synced.providers['deepseek-official']).toMatchObject({ legacyDeepSeek: true, models: [{ id: 'deepseek-flash' }] });
      expect(synced.records['deepseek-official']).toEqual({ kind: 'api-key', key: 'legacy-api-key' });
      expect(synced.legacyDeepSeekRecord).toEqual({kind:'api-key',key:'legacy-api-key'});
      expect(synced.records.deepseek).toBeUndefined();
      expect(synced).not.toHaveProperty('refs');
      expect(synced.records['openai-codex']).toMatchObject({ kind: 'grant' });
    }

    // Inactive PA directory on disk also received 0o600 .credentials.yaml update.
    const inactiveCredPath = join(inactivePaDir, '.credentials.yaml');
    await expectPrivateFile(inactiveCredPath);
    const inactiveCreds = await readDshCredentialsRecords(inactiveCredPath);
    expect(inactiveCreds['nano-team-keep']).toEqual({ kind: 'api-key', key: 'sk-team-keep-existing' });
    expect(inactiveCreds['nano-team-proxy']).toEqual({ kind: 'api-key', key: 'nano-local-proxy' });
    expect(inactiveCreds.anthropic).toEqual({ kind: 'api-key', key: ctx.secretApiKey });
    expect(inactiveCreds['deepseek-official']).toEqual({ kind: 'api-key', key: 'legacy-api-key' });
    expect(inactiveCreds.deepseek).toEqual({ kind: 'api-key', key: 'legacy-api-key' });
    const prior = {kind:'api-key' as const,key:'distinct-legacy'};
    ordinarySnapshot.legacyDeepSeekRecord = prior;
    await mergeWriteDshCredentialsRecords(inactiveCredPath,{deepseek:prior});
    await importSoloModels({providers:['anthropic']}, {origin:'https://team.example.com',ownerId:'owner-alice',configPath:ctx.teamConfigPath});
    expect(syncedByPartition.get(activePaKey)?.legacyDeepSeekRecord).toEqual(prior);
    expect((await readDshCredentialsRecords(inactiveCredPath)).deepseek).toEqual(prior);
  } finally {
    await bridge?.close();
    await rm(ctx.root, { recursive: true, force: true });
  }
});

it('merges models and 0o600 credentials offline when Team daemon is stopped and supports local-admin CLI', async () => {
  const ctx = await setupWorkspaceLayout();
  try {
    // Unbound team node -> 409 team_node_unbound
    await expect(
      importSoloModels({}, { origin: 'https://team.example.com', ownerId: 'owner-alice', configPath: ctx.teamConfigPath }),
    ).rejects.toMatchObject({ status: 409, errorCode: 'team_node_unbound' });

    await writeFile(
      ctx.teamConfigPath,
      dump({
        node: { node_id: 'node-team', node_name: 'Team-Offline', user_id: 'owner-alice' },
        im_service: { url: 'https://team.example.com', token: 'team-tok' },
        gateway: { environment: { NANO_OWNER_CONFIG_ROOT: ctx.teamDir } },
        agents: [],
        llm: { default_model: '', providers: [] },
      }),
    );

    const cliRun = spawnSync(
      process.execPath,
      ['apps/node/lib/cli.js', 'local-admin', 'import-solo-models', '--origin', 'https://team.example.com', '--owner-id', 'owner-alice', '--config', ctx.teamConfigPath],
      { env: { ...process.env, NANO_INSTALL_ROOT: ctx.root }, input: '{}', encoding: 'utf8' },
    );
    expect(cliRun.status).toBe(0);
    const parsed = JSON.parse(cliRun.stdout.trim());
    expect(parsed.ok).toBe(true);
    expect(parsed.data).toMatchObject({
      ok: true,
      hot_reloaded: false,
      default_model: 'nano-solo-proxy/qwen-max',
      imported_providers: ['openai-codex', 'anthropic', 'nano-solo-proxy'],
    });

    const teamCredFile = join(ctx.teamDshHome, '.credentials.yaml');
    await expectPrivateFile(teamCredFile);
    await expectPrivateFile(ctx.teamConfigPath);
    const rawTeamYaml = await readFile(ctx.teamConfigPath, 'utf8');
    expect(rawTeamYaml).not.toContain(ctx.secretApiKey);

    const diskCreds = await readDshCredentialsRecords(teamCredFile);
    expect(diskCreds['nano-solo-proxy']).toEqual({ kind: 'api-key', key: 'nano-local-proxy' });
    expect(diskCreds.anthropic).toEqual({ kind: 'api-key', key: ctx.secretApiKey });
    expect(diskCreds['openai-codex']).toMatchObject({ kind: 'grant' });
  } finally {
    await rm(ctx.root, { recursive: true, force: true });
  }
});

it('keeps credential_stored=false when importing keyless custom APIs and never overwrites an existing Team real API key with nano-local-proxy', () => {
  const merged = mergeImportedSoloModels({
    teamLlm: {
      default_model: 'nano-team-lan/m1',
      providers: [
        {
          name: 'nano-team-lan',
          display_name: 'Team LAN',
          native: false,
          protocol: 'openai-completions',
          base_url: 'http://10.0.2.2:18082/v1',
          credential_stored: true,
          models: [{ name: 'nano-team-lan/m1', id: 'm1' }],
        },
      ],
    },
    soloProviders: [
      {
        name: 'nano-solo-lan',
        display_name: 'Solo LAN Keyless',
        native: false,
        protocol: 'openai-completions',
        base_url: 'http://10.0.2.2:18082/v1',
        credential_stored: false,
        models: [{ name: 'nano-solo-lan/m2', id: 'm2' }],
      },
      {
        name: 'nano-solo-new-keyless',
        display_name: 'Solo New Keyless',
        native: false,
        protocol: 'google-generative-ai',
        base_url: 'http://10.0.2.2:18083/v1beta',
        credential_stored: false,
        models: [{ name: 'nano-solo-new-keyless/gemini-2.5-pro', id: 'gemini-2.5-pro' }],
      },
    ],
    soloCredentials: {
      'nano-solo-lan': { kind: 'api-key', key: 'nano-local-proxy' },
      'nano-solo-new-keyless': { kind: 'api-key', key: 'nano-local-proxy' },
    },
    hasExistingTeamCredential: name => name === 'nano-team-lan',
  });

  // Existing Team provider with real key must NOT be overwritten by nano-local-proxy.
  expect(merged.target_credentials['nano-team-lan']).toBeUndefined();
  const teamLan = merged.nextLlm.providers.find(p => p.name === 'nano-team-lan')!;
  expect(teamLan.credential_stored).toBe(true);

  // Newly imported keyless custom provider writes nano-local-proxy record but keeps credential_stored=false.
  expect(merged.target_credentials['nano-solo-new-keyless']).toEqual({ kind: 'api-key', key: 'nano-local-proxy' });
  const newKeyless = merged.nextLlm.providers.find(p => p.name === 'nano-solo-new-keyless')!;
  expect(newKeyless.credential_stored).toBe(false);

  // Legacy inline Team api_key must also be preserved when importing a keyless Solo service.
  const mergedLegacy = mergeImportedSoloModels({
    teamLlm: {
      default_model: 'nano-legacy/m1',
      providers: [
        {
          name: 'nano-legacy',
          display_name: 'Team Legacy Inline',
          native: false,
          protocol: 'openai-completions',
          base_url: 'http://10.0.2.2:18084/v1',
          api_key: 'sk-team-inline-real-key',
          models: [{ name: 'nano-legacy/m1', id: 'm1' }],
        },
      ],
    },
    soloProviders: [
      {
        name: 'nano-solo-legacy',
        display_name: 'Solo Legacy Keyless',
        native: false,
        protocol: 'openai-completions',
        base_url: 'http://10.0.2.2:18084/v1',
        credential_stored: false,
        models: [{ name: 'nano-solo-legacy/m2', id: 'm2' }],
      },
    ],
    soloCredentials: {
      'nano-solo-legacy': { kind: 'api-key', key: 'nano-local-proxy' },
    },
    hasExistingTeamCredential: () => false,
  });
  expect(mergedLegacy.target_credentials['nano-legacy']).toBeUndefined();
  expect(mergedLegacy.nextLlm.providers[0]!.api_key).toBe('sk-team-inline-real-key');
});

it('skips deps.runtime.start() in createDaemonModelImporter when ordinary DSH is dormant', async () => {
  const ctx = await setupWorkspaceLayout();
  try {
    await writeFile(
      ctx.teamConfigPath,
      dump({
        node: { node_id: 'node-team', node_name: 'Team-Dormant', user_id: 'owner-alice' },
        im_service: { url: 'https://team.example.com', token: 'team-tok' },
        gateway: { environment: { NANO_OWNER_CONFIG_ROOT: ctx.teamDir } },
        agents: [],
        llm: { default_model: '', providers: [] },
      }),
    );
    const teamConfig = await NodeConfiguration.read(ctx.teamConfigPath);
    const startMock = vi.fn(async () => {});
    const dormantOrdinary = {
      key: 'ordinary',
      state: 'dormant',
      agents: [],
      generation: 1,
      runtime: { available: false, request: vi.fn() },
    } as unknown as RuntimePartition;
    const importer = createDaemonModelImporter({
      configuration: teamConfig,
      runtime: {
        partitions: new Map([['ordinary', dormantOrdinary]]),
        start: startMock,
      },
      dshHome: ctx.teamDshHome,
      isBusy: () => false,
    });

    const result = await importer({
      providers: [
        {
          name: 'anthropic',
          display_name: 'Anthropic',
          native: true,
          credential_stored: true,
          models: [{ name: 'anthropic/claude-sonnet-4-5', id: 'claude-sonnet-4-5' }],
        },
      ],
      credentials: {
        anthropic: { kind: 'api-key', key: ctx.secretApiKey },
      },
    }) as { imported_providers: string[] };
    expect(result.imported_providers).toContain('anthropic');
    expect(startMock).not.toHaveBeenCalled();
    const diskCreds = await readDshCredentialsRecords(join(ctx.teamDshHome, '.credentials.yaml'));
    expect(diskCreds.anthropic).toEqual({ kind: 'api-key', key: ctx.secretApiKey });
  } finally {
    await rm(ctx.root, { recursive: true, force: true });
  }
});

it('uses the selected Desktop Solo root when taking over a team on another drive', async () => {
  const ctx = await setupWorkspaceLayout();
  const legacy = join(ctx.root, 'legacy', 'connections', 'team-alpha');
  try {
    await mkdir(legacy, { recursive: true });
    const configPath = join(legacy, 'config.yaml');
    await writeFile(configPath, dump({
      node: { node_id: 'old', node_name: 'Old', user_id: 'owner-alice' },
      im_service: { url: 'https://team.example.com', token: 'team-tok' },
      gateway: { environment: { NANO_OWNER_CONFIG_ROOT: legacy } },
      agents: [], llm: { default_model: '', providers: [] },
    }));
    vi.stubEnv('CREWDEN_DESKTOP_MANAGED', '1');
    vi.stubEnv('NANO_INSTALL_ROOT', ctx.root);
    const view = await inspectSoloAssets({origin: 'https://team.example.com', ownerId: 'owner-alice', configPath});
    expect(view.solo_initialized).toBe(true);
    expect(view.solo_default_model).toBe('nano-solo-proxy/qwen-max');
  } finally {
    vi.unstubAllEnvs();
    await rm(ctx.root, {recursive: true, force: true});
  }
});

it.each([
  { source: 'deepseek', target: 'deepseek-official', ref: undefined, expected: 'legacy-secret' },
  { source: 'deepseek-official', target: 'deepseek', ref: 'ref-secret', expected: 'ref-secret' },
  { source: 'deepseek', target: 'deepseek', ref: 'preferred-ref', expected: 'preferred-ref' },
])('merges $source into $target using the managed file key, preserving Team aliases and unrelated PA secrets', async ({ source, target, ref, expected }) => {
  const ctx = await setupWorkspaceLayout();
  const options = { ownerId: 'owner-alice', origin: 'https://team.example.com', configPath: ctx.teamConfigPath };
  const provider = (name: string) => ({
    name, native: true, credential_stored: true,
    models: [{ name: name + '/deepseek-v4-pro', id: 'deepseek-v4-pro' }],
  });
  try {
    const solo = await NodeConfiguration.read(ctx.soloConfigPath);
    solo.value.llm = { default_model: source + '/deepseek-v4-pro', providers: [provider(source)] };
    await writeFile(ctx.soloConfigPath, dump(solo.value));
    await writeFile(join(ctx.soloDshHome, '.credentials.yaml'), dump({
      version: 1, refs: { DEEPSEEK_API_KEY: ref, UNRELATED: 'solo-private' },
      records: { 'llm-pi-ai/deepseek': { kind: 'api-key', key: 'legacy-secret' } },
    }));
    await writeFile(ctx.teamConfigPath, dump({
      node: { node_id: 'node-team', user_id: 'owner-alice' }, im_service: { url: options.origin, token: 'team-token' },
      agents: [], llm: { default_model: target + '/deepseek-v4-pro', providers: [provider(target)] },
    }));
    const pa = join(ctx.teamDshHome, 'pa', 'inactive');
    await mkdir(pa, { recursive: true });
    await writeFile(join(pa, '.credentials.yaml'), dump({
      version: 1, refs: { UNRELATED: 'pa-private' },
      records: { 'llm-pi-ai/deepseek': { kind: 'api-key', key: 'preexisting' } },
    }));
    const inspected = await inspectSoloAssets(options);
    expect(inspected.model_services).toMatchObject([{ credential_ready: true, matched_team_provider_name: target, already_on_team_node: true }]);
    const result = await importSoloModels({ providers: [source] }, options);
    expect(result.model_name_map[source + '/deepseek-v4-pro']).toBe(target + '/deepseek-v4-pro');
    expect((await NodeConfiguration.read(ctx.teamConfigPath)).value.llm.providers).toEqual([provider(target)]);
    for (const dir of [ctx.teamDshHome, pa]) {
      const yaml = await readFile(join(dir, '.credentials.yaml'), 'utf8');
      const { refs, records } = load(yaml) as any;
      expect(refs.DEEPSEEK_API_KEY).toBe(expected);
      expect(yaml).not.toContain('solo-private');
      if (dir === pa) expect(refs.UNRELATED).toBe('pa-private');
      expect(records['llm-pi-ai/deepseek-official']).toBeUndefined();
      if (target === 'deepseek') expect(records['llm-pi-ai/deepseek'].key).toBe(expected);
      else if (dir === pa) expect(records['llm-pi-ai/deepseek'].key).toBe('preexisting');
    }
  } finally {
    await rm(ctx.root, { recursive: true, force: true });
  }
});

it('imports a legacy official Solo service alongside a same-named Team proxy without merging either service or key', () => {
  const service = { name: 'deepseek', native: true, models: [{ name: 'deepseek/deepseek-flash', id: 'deepseek-flash' }] };
  const proxy = { ...service, base_url: 'https://proxy.test/v1' };
  const merged = mergeImportedSoloModels({
    teamLlm: { default_model: 'deepseek/deepseek-flash', providers: [proxy] },
    soloProviders: [service], soloCredentials: { deepseek: { kind: 'api-key', key: 'direct-key' } },
    hasExistingTeamCredential: name => name === 'deepseek',
  });
  expect(merged.nextLlm.providers[0]).toEqual(proxy);
  expect(merged.nextLlm.providers[1]?.name).toBe('deepseek-official');
  expect(merged.target_credentials).toEqual({ 'deepseek-official': { kind: 'api-key', key: 'direct-key' } });
  expect(merged.model_name_map['deepseek/deepseek-flash']).toBe('deepseek-official/deepseek-flash');
  expect(() => mergeImportedSoloModels({
    teamLlm: { default_model: '', providers: [service] },
    soloProviders: [proxy], soloCredentials: { deepseek: { kind: 'api-key', key: 'proxy-key' } },
  })).toThrow(/deepseek/i);
});
