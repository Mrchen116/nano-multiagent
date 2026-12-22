import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { migrateAgentHomes } from '../src/agent-home-migration.js';

const execFileAsync = promisify(execFile);
const exists = (target: string) => access(target).then(() => true, () => false);

it('migrates legacy node skills/plugins and single-agent workspace .nanoassistant idempotently without leaving repo pollution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-home-mig-'));
  try {
    const ownerRoot = join(root, 'owner');
    const userGlobalSkills = join(root, 'user-home', '.agents', 'skills');
    const repo = join(root, 'repo');

    await mkdir(repo, { recursive: true });
    await execFileAsync('git', ['init'], { cwd: repo });
    await writeFile(join(repo, '.git', 'info', 'exclude'), '# user rule\n.DS_Store\n.nanoassistant/\n');

    // Legacy node-level assets
    await mkdir(join(ownerRoot, 'skills', 'nano-memory'), { recursive: true });
    await writeFile(join(ownerRoot, 'skills', 'nano-memory', 'SKILL.md'), 'old builtin');
    await mkdir(join(ownerRoot, 'skills', 'my-custom-global'), { recursive: true });
    await writeFile(join(ownerRoot, 'skills', 'my-custom-global', 'SKILL.md'), 'custom global skill');
    await mkdir(join(ownerRoot, 'skills', 'already-exists'), { recursive: true });
    await writeFile(join(ownerRoot, 'skills', 'already-exists', 'SKILL.md'), 'legacy copy');
    await mkdir(join(userGlobalSkills, 'already-exists'), { recursive: true });
    await writeFile(join(userGlobalSkills, 'already-exists', 'SKILL.md'), 'newer user copy');
    await writeFile(join(ownerRoot, 'plugins.json'), JSON.stringify([{ module: './shared.mjs' }]));

    // Legacy workspace .nanoassistant assets
    const legacyWs = join(repo, '.nanoassistant');
    await mkdir(join(legacyWs, 'memory'), { recursive: true });
    await execFileAsync('git', ['init'], { cwd: join(legacyWs, 'memory') });
    await writeFile(join(legacyWs, 'memory', 'MEMORY.md'), '# Agent Memory');
    await writeFile(join(legacyWs, 'ROLE.md'), 'Ship reliable releases.');
    await writeFile(join(legacyWs, 'HEARTBEAT.md'), 'Check CI daily.');
    await writeFile(join(legacyWs, 'config.yaml'), 'auto_mode:\n  enabled: false\n');
    await mkdir(join(legacyWs, 'dsh-plugins'), { recursive: true });
    await writeFile(join(legacyWs, 'dsh-plugins', 'cordis.patch.yml'), 'plugins: []\n');
    await writeFile(join(legacyWs, 'plugins.json'), JSON.stringify([{ module: './agent.mjs' }]));
    await mkdir(join(legacyWs, 'workflows'), { recursive: true });
    await writeFile(join(legacyWs, 'workflows', 'deploy.js'), '// nano-workflow: {"name":"deploy","description":"d"}\n');
    await mkdir(join(legacyWs, 'skills', 'project-helper'), { recursive: true });
    await writeFile(join(legacyWs, 'skills', 'project-helper', 'SKILL.md'), 'project helper');
    await writeFile(join(legacyWs, 'skills', '.usage.json'), JSON.stringify({ 'project-helper': { use_count: 7 } }));
    await writeFile(join(legacyWs, 'skills', '.curator.json'), JSON.stringify({ last_curated_at: '2026-01-01T00:00:00Z' }));

    const warnings: string[] = [];
    const first = await migrateAgentHomes({
      ownerRoot,
      agents: [{ agent_id: 'alpha', workspace_root: repo }],
      userGlobalSkillsDir: userGlobalSkills,
      log: msg => warnings.push(msg),
    });

    expect(first.nodeMigrated).toBe(true);
    expect(first.migratedGlobalPlugins).toBe(true);
    expect(first.copiedGlobalSkills).toEqual(['my-custom-global']);
    expect(first.migratedAgents).toEqual(['alpha']);
    expect(first.archivedWorkspaces).toHaveLength(1);
    expect(warnings.some(msg => msg.includes('config.yaml'))).toBe(true);

    // Verify node-level results
    expect(JSON.parse(await readFile(join(ownerRoot, 'plugins', 'plugins.json'), 'utf8')))
      .toEqual([{ module: join(ownerRoot, 'shared.mjs') }]);
    expect(await readFile(join(userGlobalSkills, 'my-custom-global', 'SKILL.md'), 'utf8')).toBe('custom global skill');
    expect(await readFile(join(userGlobalSkills, 'already-exists', 'SKILL.md'), 'utf8')).toBe('newer user copy');
    expect(await exists(join(userGlobalSkills, 'nano-memory'))).toBe(false);
    expect(await exists(join(ownerRoot, 'skills'))).toBe(false);

    // Verify Agent Home results
    const agentHome = join(ownerRoot, 'agents', 'alpha');
    expect(await readFile(join(agentHome, 'ROLE.md'), 'utf8')).toBe('Ship reliable releases.');
    expect(await readFile(join(agentHome, 'HEARTBEAT.md'), 'utf8')).toBe('Check CI daily.');
    expect(await readFile(join(agentHome, 'memory', 'MEMORY.md'), 'utf8')).toBe('# Agent Memory');
    expect(await exists(join(agentHome, 'memory', '.git'))).toBe(true);
    expect(await readFile(join(agentHome, 'plugins', 'cordis.patch.yml'), 'utf8')).toContain('plugins: []');
    expect(await readFile(join(agentHome, 'plugins', 'plugins.json'), 'utf8')).toContain('agent.mjs');
    expect(await readFile(join(agentHome, 'workflows', 'deploy.js'), 'utf8')).toContain('deploy');
    expect(await readFile(join(agentHome, 'maintenance', 'legacy-workspace-config.yaml.bak'), 'utf8')).toContain('enabled: false');

    // Verify standard project skills and externalized skill-state hash
    const destSkills = join(await realpath(repo), '.agents', 'skills');
    expect(await readFile(join(destSkills, 'project-helper', 'SKILL.md'), 'utf8')).toBe('project helper');
    const expectedKey = createHash('sha256').update(await realpath(destSkills)).digest('hex').slice(0, 24);
    expect(JSON.parse(await readFile(join(agentHome, 'maintenance', 'skill-state', `${expectedKey}.usage.json`), 'utf8'))['project-helper'].use_count).toBe(7);
    expect(JSON.parse(await readFile(join(agentHome, 'maintenance', 'skill-state', `${expectedKey}.curator.json`), 'utf8')).last_curated_at).toBe('2026-01-01T00:00:00Z');
    expect(await exists(join(destSkills, '.usage.json'))).toBe(false);

    // Verify workspace cleanup & .git/info/exclude restoration
    expect(await exists(legacyWs)).toBe(false);
    const exclude = await readFile(join(repo, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('.DS_Store');
    expect(exclude).not.toContain('.nanoassistant');

    // Verify idempotent re-run does not overwrite edits
    await writeFile(join(agentHome, 'ROLE.md'), 'Updated role after migration.');
    const second = await migrateAgentHomes({
      ownerRoot,
      agents: [{ agent_id: 'alpha', workspace_root: repo }],
      userGlobalSkillsDir: userGlobalSkills,
    });
    expect(second.nodeMigrated).toBe(false);
    expect(second.migratedAgents).toEqual([]);
    expect(second.archivedWorkspaces).toEqual([]);
    expect(await readFile(join(agentHome, 'ROLE.md'), 'utf8')).toBe('Updated role after migration.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('migrates shared-workspace legacy .nanoassistant to every sharing Agent before archiving source once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-shared-mig-'));
  try {
    const ownerRoot = join(root, 'owner');
    const sharedRepo = join(root, 'shared-repo');
    const legacyWs = join(sharedRepo, '.nanoassistant');
    await mkdir(join(legacyWs, 'memory'), { recursive: true });
    await writeFile(join(legacyWs, 'ROLE.md'), 'Shared legacy role.');
    await writeFile(join(legacyWs, 'memory', 'MEMORY.md'), '# Shared legacy memory');
    await writeFile(join(legacyWs, 'plugins.json'), JSON.stringify([{ module: './local-ext.mjs' }, { module: '@scope/pkg' }]));

    const result = await migrateAgentHomes({
      ownerRoot,
      agents: [
        { agent_id: 'agent-a', workspace_root: sharedRepo },
        { agent_id: 'agent-b', workspace_root: sharedRepo },
      ],
      userGlobalSkillsDir: join(root, 'user-skills'),
    });

    expect(result.migratedAgents.sort()).toEqual(['agent-a', 'agent-b']);
    expect(result.archivedWorkspaces).toHaveLength(1);
    expect(await exists(legacyWs)).toBe(false);
    expect(await readFile(join(ownerRoot, 'agents', 'agent-a', 'ROLE.md'), 'utf8')).toBe('Shared legacy role.');
    expect(await readFile(join(ownerRoot, 'agents', 'agent-b', 'ROLE.md'), 'utf8')).toBe('Shared legacy role.');
    expect(await readFile(join(ownerRoot, 'agents', 'agent-a', 'memory', 'MEMORY.md'), 'utf8')).toBe('# Shared legacy memory');
    expect(await readFile(join(ownerRoot, 'agents', 'agent-b', 'memory', 'MEMORY.md'), 'utf8')).toBe('# Shared legacy memory');
    const migratedPlugins = JSON.parse(await readFile(join(ownerRoot, 'agents', 'agent-a', 'plugins', 'plugins.json'), 'utf8'));
    expect(migratedPlugins[0].module).toMatch(/^[/A-Za-z].*local-ext\.mjs$/);
    expect(migratedPlugins[0].module).not.toMatch(/^\.\//);
    expect(migratedPlugins[1].module).toBe('@scope/pkg');
    const backupDirs = await readdir(join(ownerRoot, 'backups', 'legacy-workspace-migration'));
    expect(backupDirs).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
