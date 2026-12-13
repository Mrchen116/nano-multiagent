import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump } from 'js-yaml';
import { expect, it } from 'vitest';
import { controlHttp } from '@nano/product-contracts/im-control-http';
import { NodeConfiguration } from '../src/configuration.js';
import { LocalNodeBridge } from '../src/local-bridge.js';
import {
  cleanupSoloAgentClone,
  finalizeSoloAgentClone,
  inspectSoloAssets,
  mergeWriteDshCredentialsRecords,
  prepareSoloAgentClone,
} from '../src/solo-bridge.js';

const ROLE_PLACEHOLDER =
  '# Role agreement pending\n\nActively ask the user to clarify your long-term responsibilities, goals and any relevant division of work. Keep asking at suitable interactions until the user confirms the wording.\n';

async function createBridgeFixture() {
  const realRoot = await realpath(await mkdtemp(join(tmpdir(), 'nano-solo-agents-')));
  const actualRoot = join(realRoot, 'actual-root');
  const root = join(realRoot, 'sym-ancestor');
  await mkdir(actualRoot, { recursive: true });
  await symlink(actualRoot, root);
  const soloDir = join(root, 'connections', 'solo-local');
  const teamDir = join(root, 'connections', 'team-beta');
  const customRepoDir = join(root, 'my-code-repo');
  const soloDefaultWs = join(soloDir, 'workspaces', 'writer');
  await mkdir(join(soloDir, '.dsh-runtime', 'node-solo'), { recursive: true });
  await mkdir(join(teamDir, '.dsh-runtime', 'node-team'), { recursive: true });
  await mkdir(customRepoDir, { recursive: true });
  await mkdir(soloDefaultWs, { recursive: true });

  const soloConfigPath = join(soloDir, 'config.yaml');
  const teamConfigPath = join(teamDir, 'config.yaml');

  await writeFile(
    soloConfigPath,
    dump({
      node: {
        node_id: 'node-solo',
        node_name: 'Solo-Host',
        user_id: 'owner-alice',
        workspace_base: join(soloDir, 'workspaces'),
      },
      im_service: { url: 'http://127.0.0.1:18011', token: 'solo-tok' },
      gateway: {
        worker_runtimes: ['dsh', 'codex'],
        worker_runtime: 'dsh',
        environment: { NANO_OWNER_CONFIG_ROOT: soloDir },
      },
      llm: {
        default_model: 'nano-solo-custom/gpt-5',
        providers: [
          {
            name: 'nano-solo-custom',
            display_name: 'Local Proxy',
            native: false,
            protocol: 'openai-completions',
            base_url: 'http://127.0.0.1:4000',
            credential_stored: true,
            models: [
              { name: 'nano-solo-custom/gpt-5', id: 'gpt-5', display_name: 'GPT-5' },
              { name: 'nano-solo-custom/gpt-5-mini', id: 'gpt-5-mini', display_name: 'GPT-5 Mini' },
            ],
          },
        ],
      },
      agents: [
        {
          agent_id: 'pa-main',
          title: 'Personal Assistant',
          workspace_root: join(soloDir, 'workspaces', 'pa-main'),
          work_mode: 'global',
          skills_selection_mode: 'explicit_denylist',
          skills: [],
          personal_agent: {
            bindingId: 'bind-pa-1',
            ownerId: 'owner-alice',
            conversationId: 'conv-pa-1',
            epoch: 1,
          },
        },
        {
          agent_id: 'reviewer',
          title: 'Code Reviewer',
          description: 'Reviews PRs and architecture boundaries',
          avatar_variant: 7,
          workspace_root: customRepoDir,
          work_mode: 'global',
          default_model: 'nano-solo-custom/gpt-5',
          model_fallbacks: ['nano-solo-custom/gpt-5-mini'],
          skills_selection_mode: 'explicit_denylist',
          skills: ['disabled-skill'],
          approval_mode: 'cc',
          heartbeat: { every: '30m', active_hours: { start: '09:00', end: '19:00' } },
          knowledge: { dreaming: { nightlyHour: 4, minSourceTokens: 1500 } },
          worker_policy: {
            default_runtime: 'codex',
            allowed_runtimes: ['dsh', 'codex'],
            runtime_models: {
              dsh: {
                default_model: 'nano-solo-custom/gpt-5-mini',
                allowed_models: ['nano-solo-custom/gpt-5', 'nano-solo-custom/gpt-5-mini'],
              },
            },
          },
        },
        {
          agent_id: 'writer',
          title: 'Draft Writer',
          workspace_root: soloDefaultWs,
          work_mode: 'single_thread',
          skills_selection_mode: 'explicit_denylist',
          skills: [],
        },
      ],
    }),
  );

  await mergeWriteDshCredentialsRecords(
    join(soloDir, '.dsh-runtime', 'node-solo', '.credentials.yaml'),
    { 'nano-solo-custom': { kind: 'api-key', key: 'nano-local-proxy' } },
  );

  // Seed reviewer Agent Home with real ROLE.md, HEARTBEAT.md, MEMORY.md, policy, and excluded signals/USER.md.
  const reviewerHome = join(soloDir, 'agents', 'reviewer');
  await mkdir(join(reviewerHome, 'memory', 'knowledge'), { recursive: true });
  await mkdir(join(reviewerHome, 'memory', 'projects', 'completed'), { recursive: true });
  await writeFile(join(reviewerHome, 'ROLE.md'), '# Code Reviewer\n\nCheck security and contracts.\n');
  await writeFile(join(reviewerHome, 'HEARTBEAT.md'), 'Check open PR queue.\n');
  await writeFile(
    join(reviewerHome, 'memory', 'MEMORY.md'),
    '# Expert memory\n\n## 主动性与介入偏好\n\n详见 [knowledge/proactivity-policy.md](knowledge/proactivity-policy.md)。\n\n## 当前项目焦点\n\n- 重点审查跨空间桥接安全性。\n',
  );
  await writeFile(
    join(reviewerHome, 'memory', 'knowledge', 'proactivity-policy.md'),
    '---\ndescription: Reviewer proactive policy\naliases: [policy, review-cadence]\n---\n# Policy\n\nBatch low-priority findings.\n',
  );
  await writeFile(
    join(reviewerHome, 'memory', 'knowledge', 'proactivity-signals.md'),
    '# Signals\n\n- [2026-12-10] Private personal workspace observation signal\n',
  );
  await writeFile(join(reviewerHome, 'memory', 'USER.md'), 'Legacy personal user profile');
  await writeFile(
    join(reviewerHome, 'memory', 'projects', 'completed', 'phase1.md'),
    '# Phase 1 Audit\n\nCompleted cleanly.\n',
  );

  // Seed writer Agent Home with unfinalized ROLE placeholder, default seed MEMORY.md, and only proactivity-signals.md.
  const writerHome = join(soloDir, 'agents', 'writer');
  await mkdir(join(writerHome, 'memory', 'knowledge'), { recursive: true });
  await writeFile(join(writerHome, 'ROLE.md'), ROLE_PLACEHOLDER);
  await writeFile(
    join(writerHome, 'memory', 'MEMORY.md'),
    '# Expert memory\n\nDomain knowledge, environments, collaboration by audience, and verified work experience. No requester is implicitly the owner.\n\n## 当前项目焦点\n\n暂无已整理的长期记忆。\n',
  );
  await writeFile(
    join(writerHome, 'memory', 'knowledge', 'proactivity-signals.md'),
    '- Ignored signal only\n',
  );

  await writeFile(
    teamConfigPath,
    dump({
      node: {
        node_id: 'node-team',
        node_name: 'Team-Host',
        user_id: 'owner-alice',
        workspace_base: join(teamDir, 'workspaces'),
      },
      im_service: { url: 'https://team.example.com', token: 'team-tok' },
      gateway: {
        worker_runtimes: ['dsh'],
        worker_runtime: 'dsh',
        environment: { NANO_OWNER_CONFIG_ROOT: teamDir },
      },
      agents: [],
      llm: {
        default_model: 'nano-team-custom/gpt-5',
        providers: [
          {
            name: 'nano-team-custom',
            display_name: 'Local Proxy',
            native: false,
            protocol: 'openai-completions',
            base_url: 'http://127.0.0.1:4000',
            credential_stored: true,
            models: [{ name: 'nano-team-custom/gpt-5', id: 'gpt-5', display_name: 'GPT-5' }],
          },
        ],
      },
    }),
  );

  return { realRoot, root, soloDir, teamDir, customRepoDir, soloConfigPath, teamConfigPath, reviewerHome, writerHome };
}

it('filters PA, detects non-seed memory & ROLE placeholder, and clones ordinary agent with clean Git memory snapshot', async () => {
  const ctx = await createBridgeFixture();
  try {
    const assets = await inspectSoloAssets({
      origin: 'https://team.example.com',
      ownerId: 'owner-alice',
      configPath: ctx.teamConfigPath,
    });
    expect(assets.agents.map(a => a.agent_id)).toEqual(['reviewer', 'writer']);

    const reviewerSummary = assets.agents.find(a => a.agent_id === 'reviewer')!;
    expect(reviewerSummary).toMatchObject({
      workspace_is_default: false,
      default_workspace_strategy: 'reuse_source',
      has_memory_files: true,
      has_heartbeat: true,
      role_within_limit: true,
      required_providers: ['nano-solo-custom'],
      required_worker_runtimes: ['codex'],
    });
    expect(reviewerSummary.role_chars).toBeGreaterThan(10);

    const writerSummary = assets.agents.find(a => a.agent_id === 'writer')!;
    expect(writerSummary).toMatchObject({
      workspace_is_default: true,
      default_workspace_strategy: 'new_isolated',
      has_memory_files: false,
      has_heartbeat: false,
      role_chars: 0,
      role_within_limit: true,
      required_worker_runtimes: [],
    });

    // Hard-block PA export with 403 personal_agent_export_forbidden.
    const opts = { origin: 'https://team.example.com', ownerId: 'owner-alice', configPath: ctx.teamConfigPath };
    await expect(
      prepareSoloAgentClone(
        { source_agent_id: 'pa-main', collaboration_scope: 'owner_only', workspace_strategy: 'new_isolated', memory_strategy: 'copy_snapshot' },
        opts,
      ),
    ).rejects.toMatchObject({ status: 403, errorCode: 'personal_agent_export_forbidden' });

    await expect(prepareSoloAgentClone(
      {source_agent_id:'writer',collaboration_scope:'team',workspace_strategy:'new_isolated',memory_strategy:'empty'},opts,
    )).rejects.toMatchObject({status:422,errorCode:'single_thread_creation_disabled'});

    // Clone reviewer with memory snapshot & custom workspace reuse.
    const prepared = await prepareSoloAgentClone(
      { source_agent_id: 'reviewer', display_name: 'Team PR Reviewer', collaboration_scope: 'project', workspace_strategy: 'reuse_source', memory_strategy: 'copy_snapshot' },
      opts,
    );

    expect(prepared.target_agent_id).toMatch(/^reviewer-team-[0-9a-f]{4}$/);
    expect(prepared.team_node_id).toBe('node-team');
    expect(prepared.memory_copied).toBe(true);
    expect(prepared.workspace_root).toBe(ctx.customRepoDir);
    expect(prepared.custom_knowledge).toMatchObject({ dreaming: { nightlyHour: 4, minSourceTokens: 1500 } });

    // Verify model remapping (nano-solo-custom/* -> nano-team-custom/*) & upstream contract validity.
    const createBody = controlHttp.create.bodySchema.parse(prepared.create_payload);
    expect(createBody).toMatchObject({
      agent_id: prepared.target_agent_id,
      main_runtime: 'dsh',
      description: 'Reviews PRs and architecture boundaries',
      display_name: 'Team PR Reviewer',
      collaboration_scope: 'project',
      default_model: 'nano-team-custom/gpt-5',
      model_fallbacks: ['nano-team-custom/gpt-5-mini'],
      workspace_root: ctx.customRepoDir,
      confirm_existing_workspace: true,
      skills_selection_mode: 'explicit_denylist',
      skills: ['disabled-skill'],
      initial_role: '# Code Reviewer\n\nCheck security and contracts.\n',
    });
    expect(createBody.tool_allowlist).toEqual(expect.arrayContaining(['skill','plugin_manager','task_graph','schedule_create','read']));
    expect(createBody).not.toHaveProperty('signature_mode');
    expect(createBody).not.toHaveProperty('knowledge');
    expect(createBody).not.toHaveProperty('approval_mode');
    expect(createBody).not.toHaveProperty('dreaming');
    expect((createBody.worker_policy as { runtime_models: { dsh: { default_model: string } } }).runtime_models.dsh).toEqual({
      default_model: 'nano-team-custom/gpt-5-mini',
      allowed_models: ['nano-team-custom/gpt-5', 'nano-team-custom/gpt-5-mini'],
    });

    const updateBody = controlHttp.configure.bodySchema.parse({
      ...(prepared.update_base_payload as Record<string, unknown>),
      profile_version: 2,
    });
    expect(updateBody.heartbeat).toEqual({ every: '30m', active_hours: { start: '09:00', end: '19:00' } });
    expect(updateBody).not.toHaveProperty('knowledge');
    expect(updateBody).not.toHaveProperty('approval_mode');

    // Verify Team node auto-enabled 'codex' in worker_runtimes.
    const refreshedTeamCfg = await NodeConfiguration.read(ctx.teamConfigPath);
    expect(refreshedTeamCfg.enabledWorkerRuntimes()).toEqual(['dsh', 'codex']);

    // Verify target Agent Home: HEARTBEAT.md copied, ROLE.md NOT pre-written, memory Git repo 100% clean, signals excluded!
    const targetHome = join(ctx.teamDir, 'agents', prepared.target_agent_id);
    expect(existsSync(join(targetHome, 'ROLE.md'))).toBe(false);
    expect(await readFile(join(targetHome, 'HEARTBEAT.md'), 'utf8')).toBe('Check open PR queue.\n');

    const targetMemory = join(targetHome, 'memory');
    expect(existsSync(join(targetMemory, 'knowledge', 'proactivity-policy.md'))).toBe(true);
    expect(existsSync(join(targetMemory, 'knowledge', 'proactivity-signals.md'))).toBe(false);
    expect(existsSync(join(targetMemory, 'USER.md'))).toBe(false);

    const indexMd = await readFile(join(targetMemory, '_index.md'), 'utf8');
    expect(indexMd).toContain('knowledge/proactivity-policy.md');
    expect(indexMd).toContain('## Completed');
    expect(indexMd).toContain('projects/completed/phase1.md');
    expect(indexMd).not.toContain('proactivity-signals.md');

    const cleanGitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
    const porcelain = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
      cwd: targetMemory,
      env: cleanGitEnv,
      encoding: 'utf8',
    });
    expect(porcelain).toBe('');
  } finally {
    await rm(ctx.realRoot, { recursive: true, force: true });
  }
});

it('rejects oversized ROLE.md (> 2000 UTF-16 chars), finalizes custom_knowledge, and cleans up failed clone directories safely', async () => {
  const ctx = await createBridgeFixture();
  const opts = { origin: 'https://team.example.com', ownerId: 'owner-alice', configPath: ctx.teamConfigPath };
  try {
    const originalRole = await readFile(join(ctx.reviewerHome, 'ROLE.md'), 'utf8');
    await writeFile(join(ctx.reviewerHome, 'ROLE.md'), '责'.repeat(2001));
    await expect(
      prepareSoloAgentClone(
        { source_agent_id: 'reviewer', collaboration_scope: 'team', workspace_strategy: 'new_isolated', memory_strategy: 'empty' },
        opts,
      ),
    ).rejects.toMatchObject({ status: 422, errorCode: 'role_too_long' });
    await writeFile(join(ctx.reviewerHome, 'ROLE.md'), originalRole);

    const prepared = await prepareSoloAgentClone(
      { source_agent_id: 'reviewer', collaboration_scope: 'team', workspace_strategy: 'new_isolated', memory_strategy: 'copy_snapshot' },
      opts,
    );
    expect(prepared.workspace_root).toBeNull();
    const targetHome = join(ctx.teamDir, 'agents', prepared.target_agent_id);
    expect(existsSync(targetHome)).toBe(true);

    // Simulate failed CREATE_NODE_AGENT -> cleanup removes pre-seeded directory, while rejecting invalid IDs.
    await expect(cleanupSoloAgentClone({ target_agent_id: '../solo-local' }, opts)).rejects.toMatchObject({
      status: 400,
      errorCode: 'invalid_target_agent_id',
    });
    await cleanupSoloAgentClone({ target_agent_id: prepared.target_agent_id }, opts);
    expect(existsSync(targetHome)).toBe(false);

    // Simulate online Team daemon with LocalNodeBridge -> finalizeSoloAgentClone serializes via syncAgentKnowledge IPC.
    const teamCfg = await NodeConfiguration.read(ctx.teamConfigPath);
    teamCfg.value.agents.push({
      agent_id: prepared.target_agent_id,
      workspace_root: join(ctx.teamDir, 'workspaces', prepared.target_agent_id),
      work_mode: 'global',
      skills_selection_mode: 'explicit_denylist',
      skills: [],
    });
    await writeFile(ctx.teamConfigPath, dump(teamCfg.value));
    const liveCfg = await NodeConfiguration.read(ctx.teamConfigPath);
    const bridge = new LocalNodeBridge({
      configPath: ctx.teamConfigPath,
      nodeId: 'node-team',
      ownerId: () => 'owner-alice',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      runtime: { request: async () => ({}) },
      syncAgentKnowledge: async ({ target_agent_id, custom_knowledge }) => ({
        synced: Boolean(await liveCfg.setAgentKnowledge(target_agent_id, custom_knowledge)),
      }),
    });
    await bridge.start();
    try {
      await finalizeSoloAgentClone(
        { target_agent_id: prepared.target_agent_id, custom_knowledge: prepared.custom_knowledge },
        { origin: 'https://team.example.com', ownerId: 'owner-alice', configPath: ctx.teamConfigPath },
      );
    } finally {
      await bridge.close();
    }
    expect(liveCfg.value.agents[0]?.knowledge).toMatchObject({
      dreaming: { nightlyHour: 4, minSourceTokens: 1500 },
    });
    const finalized = await NodeConfiguration.read(ctx.teamConfigPath);
    expect(finalized.value.agents[0]?.knowledge).toMatchObject({
      dreaming: { nightlyHour: 4, minSourceTokens: 1500 },
    });
  } finally {
    await rm(ctx.realRoot, { recursive: true, force: true });
  }
});
