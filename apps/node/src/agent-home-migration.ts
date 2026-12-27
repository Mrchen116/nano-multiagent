import { createHash, randomUUID } from 'node:crypto';
import { access, cp, lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { packagedBuiltinSkillNames } from '@nano/personal-assistant';
import { renameWithRetry } from './platform-io.js';

export interface AgentMigrationTarget {
  agent_id: string;
  workspace_root: string;
}

export interface AgentHomeMigrationOptions {
  ownerRoot: string;
  agents: readonly AgentMigrationTarget[];
  userGlobalSkillsDir?: string;
  log?: (message: string) => void;
}

export interface AgentHomeMigrationSummary {
  nodeMigrated: boolean;
  migratedGlobalPlugins: boolean;
  copiedGlobalSkills: string[];
  migratedAgents: string[];
  archivedWorkspaces: string[];
  warnings: string[];
}

const exists = (target: string) => access(target).then(() => true, () => false);

/**
 * Copy a legacy `plugins.json` manifest to a new directory level, resolving relative `./` or `../`
 * `module` specifiers against the legacy manifest directory (and remapping `dsh-plugins/*` into
 * the migrated `agentHome/plugins/*` directory when provided) so they keep loading after the move.
 */
async function copyPluginsManifest(
  srcPath: string,
  destPath: string,
  remapDir?: { from: string; to: string },
): Promise<boolean> {
  if (!(await exists(srcPath)) || (await exists(destPath))) return false;
  await mkdir(dirname(destPath), { recursive: true });
  try {
    const raw = await readFile(srcPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const baseDir = dirname(srcPath);
      const fromPrefix = remapDir ? `${resolve(remapDir.from)}${sep}` : undefined;
      const rewritten = parsed.map((entry: unknown) => {
        if (!entry || typeof entry !== 'object') return entry;
        const mod = (entry as { module?: unknown }).module;
        if (typeof mod === 'string' && /^(\.\.?[\\/])/.test(mod)) {
          const abs = resolve(baseDir, mod);
          const next = fromPrefix && abs.startsWith(fromPrefix)
            ? join(remapDir!.to, relative(remapDir!.from, abs))
            : abs;
          return { ...(entry as Record<string, unknown>), module: next };
        }
        return entry;
      });
      await writeFile(destPath, `${JSON.stringify(rewritten, null, 2)}\n`, 'utf8');
      return true;
    }
  } catch {
    // Fall back to verbatim copy if manifest is not standard JSON array.
  }
  await cp(srcPath, destPath);
  return true;
}

async function canonicalPath(target: string): Promise<string> {
  let current = resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.push(basename(current));
      current = parent;
    }
  }
}

async function skillStateKey(root: string): Promise<string> {
  const canonical = await canonicalPath(root).catch(() => resolve(root));
  return createHash('sha256').update(canonical).digest('hex').slice(0, 24);
}

async function atomicWriteJson(target: string, payload: unknown): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await renameWithRetry(temp, target);
  } finally {
    await rm(temp, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
  }
}

async function moveDirectory(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true });
  try {
    await renameWithRetry(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await cp(source, destination, { recursive: true, dereference: false, verbatimSymlinks: true });
    await rm(source, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
}

const STAGING_SKILL_RE = /^\..+\.migrating-[0-9a-f-]+$/i;

async function cleanupStaleSkillStagingDirs(skillsDir: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(skillsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (STAGING_SKILL_RE.test(entry.name)) {
      await rm(join(skillsDir, entry.name), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    }
  }
}

async function copySkillAtomically(source: string, target: string): Promise<boolean> {
  if (await exists(target)) return false;
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const staging = join(parent, `.${basename(target)}.migrating-${randomUUID()}`);
  try {
    await cp(source, staging, { recursive: true, dereference: false, verbatimSymlinks: true });
    await renameWithRetry(staging, target);
    return true;
  } catch (error) {
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
    throw error;
  }
}

/** Recursively copy files/directories without ever overwriting existing entries at destination. */
async function copyMissing(source: string, destination: string): Promise<void> {
  let stat;
  try {
    stat = await lstat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (stat.isDirectory()) {
    await mkdir(destination, { recursive: true });
    for (const entry of await readdir(source)) {
      await copyMissing(join(source, entry), join(destination, entry));
    }
    return;
  }
  if (await exists(destination)) return;
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination, { dereference: false, verbatimSymlinks: true });
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function cleanGitInfoExclude(workspace: string, backupDir: string): Promise<void> {
  const excludePath = join(workspace, '.git', 'info', 'exclude');
  let stat;
  try {
    stat = await lstat(excludePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!stat.isFile()) return;
  const current = await readFile(excludePath, 'utf8');
  const lines = current.split(/\r?\n/);
  const hasEntry = lines.some(line => /^\.nanoassistant\/?$/.test(line.trim()));
  if (!hasEntry) return;
  await mkdir(backupDir, { recursive: true });
  const backupPath = join(backupDir, 'git-info-exclude.bak');
  if (!(await exists(backupPath))) {
    await writeFile(backupPath, current, 'utf8');
  }
  const filtered = lines.filter(line => !/^\.nanoassistant\/?$/.test(line.trim()));
  const next = filtered.join('\n');
  await writeFile(excludePath, next, 'utf8');
}

/**
 * Idempotent startup migrator from legacy `<workspace>/.nanoassistant/` and `~/.nanoassistant/skills/`
 * to the three-plane layout (`~/.nanoassistant/agents/<agentId>/`, `<workspace>/.agents/skills/`,
 * `~/.agents/skills/`, `~/.nanoassistant/plugins/plugins.json`).
 *
 * Args:
 *   options: Owner root, configured agents, optional global skills destination and logger.
 * Returns:
 *   Summary of completed migration actions and warnings.
 */
export async function migrateAgentHomes(options: AgentHomeMigrationOptions): Promise<AgentHomeMigrationSummary> {
  const ownerRoot = resolve(options.ownerRoot);
  const userGlobalSkillsDir = resolve(options.userGlobalSkillsDir ?? join(homedir(), '.agents', 'skills'));
  const log = options.log ?? (message => process.stderr.write(`[agent-home-migration] ${message}\n`));
  const summary: AgentHomeMigrationSummary = {
    nodeMigrated: false,
    migratedGlobalPlugins: false,
    copiedGlobalSkills: [],
    migratedAgents: [],
    archivedWorkspaces: [],
    warnings: [],
  };

  const builtinNames = await packagedBuiltinSkillNames();
  const stamp = timestampSlug();

  // 1. Node-level migration: ~/.nanoassistant/plugins.json and ~/.nanoassistant/skills/
  const nodeReceiptPath = join(ownerRoot, '.layout-migrated-v1');
  if (!(await exists(nodeReceiptPath))) {
    let legacyGlobalSkillsBackup: string | null = null;
    const oldPlugins = join(ownerRoot, 'plugins.json');
    const newPlugins = join(ownerRoot, 'plugins', 'plugins.json');
    if (await copyPluginsManifest(oldPlugins, newPlugins)) {
      summary.migratedGlobalPlugins = true;
    }

    const oldGlobalSkills = join(ownerRoot, 'skills');
    if (await exists(oldGlobalSkills)) {
      await cleanupStaleSkillStagingDirs(userGlobalSkillsDir);
      const entries = await readdir(oldGlobalSkills, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (builtinNames.has(entry.name)) continue;
        const target = join(userGlobalSkillsDir, entry.name);
        if (await copySkillAtomically(join(oldGlobalSkills, entry.name), target)) {
          summary.copiedGlobalSkills.push(entry.name);
        }
      }
      legacyGlobalSkillsBackup = join(ownerRoot, 'backups', `legacy-global-skills-${stamp}`);
      await moveDirectory(oldGlobalSkills, legacyGlobalSkillsBackup);
    }

    await atomicWriteJson(nodeReceiptPath, {
      version: 1,
      migrated_at: new Date().toISOString(),
      migrated_global_plugins: summary.migratedGlobalPlugins,
      copied_global_skills: summary.copiedGlobalSkills,
      legacy_global_skills_backup: legacyGlobalSkillsBackup,
    });
    summary.nodeMigrated = true;
  }

  // 2. Per-Agent migration: <workspace>/.nanoassistant/ -> ~/.nanoassistant/agents/<agentId>/ + <workspace>/.agents/skills/
  const workspaceGroups = new Map<string, AgentMigrationTarget[]>();
  const agentCanonWorkspace = new Map<string, string>();
  for (const agent of options.agents) {
    const canonWs = await canonicalPath(agent.workspace_root).catch(() => resolve(agent.workspace_root));
    agentCanonWorkspace.set(agent.agent_id, canonWs);
    const list = workspaceGroups.get(canonWs) ?? [];
    list.push(agent);
    workspaceGroups.set(canonWs, list);
  }

  for (const agent of options.agents) {
    const canonWs = agentCanonWorkspace.get(agent.agent_id)!;
    const legacyDir = join(canonWs, '.nanoassistant');
    const agentHome = join(ownerRoot, 'agents', agent.agent_id);
    const receiptPath = join(agentHome, '.migrated-v1');

    if (await exists(receiptPath)) continue;
    if (!(await exists(legacyDir))) continue;

    await mkdir(agentHome, { recursive: true });
    const mappings: Array<[string, string]> = [
      ['ROLE.md', 'ROLE.md'],
      ['HEARTBEAT.md', 'HEARTBEAT.md'],
      ['memory', 'memory'],
      ['memory-backups', 'memory-backups'],
      ['memory-legacy', 'memory-legacy'],
      ['maintenance', 'maintenance'],
      ['dsh-plugins', 'plugins'],
      ['workflows', 'workflows'],
    ];
    for (const [fromRel, toRel] of mappings) {
      await copyMissing(join(legacyDir, fromRel), join(agentHome, toRel));
    }
    await copyPluginsManifest(
      join(legacyDir, 'plugins.json'),
      join(agentHome, 'plugins', 'plugins.json'),
      { from: join(legacyDir, 'dsh-plugins'), to: join(agentHome, 'plugins') },
    );

    let hadLegacyConfig = false;
    const legacyConfig = join(legacyDir, 'config.yaml');
    if (await exists(legacyConfig)) {
      hadLegacyConfig = true;
      const backupConfig = join(agentHome, 'maintenance', 'legacy-workspace-config.yaml.bak');
      if (!(await exists(backupConfig))) {
        await mkdir(dirname(backupConfig), { recursive: true });
        await cp(legacyConfig, backupConfig);
      }
      const warning = `Agent ${agent.agent_id}: legacy ${legacyConfig} is no longer loaded; backed up to ${backupConfig}.`;
      summary.warnings.push(warning);
      log(warning);
    }

    const copiedProjectSkills: string[] = [];
    const legacySkillsDir = join(legacyDir, 'skills');
    if (await exists(legacySkillsDir)) {
      const destSkillsDir = join(canonWs, '.agents', 'skills');
      await cleanupStaleSkillStagingDirs(destSkillsDir);
      const entries = await readdir(legacySkillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'archive') continue;
        if (builtinNames.has(entry.name)) continue;
        const target = join(destSkillsDir, entry.name);
        if (await copySkillAtomically(join(legacySkillsDir, entry.name), target)) {
          copiedProjectSkills.push(entry.name);
        }
      }

      const stateDir = join(agentHome, 'maintenance', 'skill-state');
      const key = await skillStateKey(destSkillsDir);
      const usageSrc = join(legacySkillsDir, '.usage.json');
      if (await exists(usageSrc)) {
        await copyMissing(usageSrc, join(stateDir, `${key}.usage.json`));
      }
      for (const curatorName of ['.curator.json', '.curator_state.json']) {
        const curatorSrc = join(legacySkillsDir, curatorName);
        if (await exists(curatorSrc)) {
          await copyMissing(curatorSrc, join(stateDir, `${key}.curator.json`));
          break;
        }
      }
      const archiveSrc = join(legacySkillsDir, 'archive');
      if (await exists(archiveSrc)) {
        await copyMissing(archiveSrc, join(stateDir, 'archive'));
      }
    }

    await atomicWriteJson(receiptPath, {
      version: 1,
      agent_id: agent.agent_id,
      source_workspace: canonWs,
      migrated_at: new Date().toISOString(),
      copied_project_skills: copiedProjectSkills,
      had_legacy_config: hadLegacyConfig,
    });
    summary.migratedAgents.push(agent.agent_id);
  }

  // 3. Archive <workspace>/.nanoassistant/ only after ALL configured Agents sharing it hold .migrated-v1
  for (const [canonWs, group] of workspaceGroups) {
    const legacyDir = join(canonWs, '.nanoassistant');
    if (!(await exists(legacyDir))) continue;
    const allMigrated = await Promise.all(
      group.map(agent => exists(join(ownerRoot, 'agents', agent.agent_id, '.migrated-v1'))),
    );
    if (!allMigrated.every(Boolean)) continue;

    const hash8 = createHash('sha256').update(canonWs).digest('hex').slice(0, 8);
    const backupDir = join(ownerRoot, 'backups', 'legacy-workspace-migration', `${hash8}-${stamp}`);
    await moveDirectory(legacyDir, backupDir);
    await cleanGitInfoExclude(canonWs, backupDir);
    summary.archivedWorkspaces.push(canonWs);
  }

  return summary;
}
