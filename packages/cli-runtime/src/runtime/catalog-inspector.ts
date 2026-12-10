import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load as parseYaml } from 'js-yaml';
import type { AgentConfiguration, ExternalCliMainRuntime } from '@nano/product-contracts';
import { definitionsForRole, effectiveFeatures, isComputerUseSkillActive } from '@nano/product-contracts/capabilities';
import { buildCliMainSystemPrompt } from './prompt-builder.js';

export interface CatalogToolItem {
  name: string;
}

export interface CatalogSkillItem {
  name: string;
}

export interface CliConfigurationCatalog {
  tools: CatalogToolItem[];
  skills: CatalogSkillItem[];
  workflows: CatalogToolItem[];
  model_reasoning?: Record<string, { default?: string; levels: string[] }>;
}

export interface CliConfigurationPreview {
  prompt: string;
  section_count: number;
  tools: string[];
  skills: CatalogSkillItem[];
  catalog: CliConfigurationCatalog;
}

const GLOBAL_CLI_HOST_TOOLS = [
  'inbox',
  'conversations',
  'read_messages',
  'search_messages',
  'threads',
  'download_attachment',
  'send_message',
  'events',
  'propose_event_source',
  'task_graph',
  'schedule_create',
  'schedule_list',
  'schedule_view',
  'schedule_edit',
  'delegate_worker',
  'read_worker',
  'external_credential',
  'dynamic_mcp',
  'computer_use',
  'read',
  'skill',
] as const;

const PERSONAL_ONLY_HOST_TOOLS = [
  'send_user_message',
  'personal_sources',
  'agent_creation',
  'agent_management',
] as const;

const SINGLE_THREAD_CLI_HOST_TOOLS = [
  'read_messages',
  'search_messages',
  'download_attachment',
  'send_message',
  'events',
  'propose_event_source',
  'task_graph',
  'schedule_create',
  'schedule_list',
  'schedule_view',
  'schedule_edit',
  'external_credential',
  'dynamic_mcp',
  'computer_use',
  'read',
  'skill',
] as const;

/** Compute the effective host + native capability tool list for an external CLI main agent. */
export function cliMainToolsForConfig(config: AgentConfiguration): string[] {
  const mode = config.mode ?? 'single_thread';
  const base: string[] =
    mode === 'global'
      ? [...GLOBAL_CLI_HOST_TOOLS, ...(config.personal ? PERSONAL_ONLY_HOST_TOOLS : [])]
      : [...SINGLE_THREAD_CLI_HOST_TOOLS];

  const defs = definitionsForRole(
    Boolean(config.personal),
    undefined,
    mode === 'global' ? 'global' : 'single_thread',
    config.mainRuntime ?? 'codex',
  );
  const features = effectiveFeatures(config.features, defs);

  let filtered = base.filter(tool => {
    if (tool === 'computer_use' && !features.computer_use) return false;
    return true;
  });

  if (config.toolAllowlist && config.toolAllowlist.length > 0) {
    const allow = new Set(config.toolAllowlist);
    // Keep external CLI native satisfaction (`read`, `skill`) alongside explicitly allowed host tools.
    filtered = filtered.filter(tool => allow.has(tool) || tool === 'read' || tool === 'skill');
  }
  return [...new Set(filtered)];
}

async function scanSkillNamesFromRoot(rootPath: string): Promise<string[]> {
  if (!rootPath || !existsSync(rootPath)) return [];
  const names: string[] = [];
  let entries;
  try {
    entries = await readdir(rootPath, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillMd = join(rootPath, entry.name, 'SKILL.md');
    if (!existsSync(skillMd)) continue;
    try {
      const content = await readFile(skillMd, 'utf8');
      const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
      const parsed = match ? (parseYaml(match[1]!) as { name?: unknown } | null) : null;
      const name = typeof parsed?.name === 'string' && parsed.name.trim() ? parsed.name.trim() : entry.name;
      names.push(name);
    } catch {
      names.push(entry.name);
    }
  }
  return names;
}

/**
 * Zero-DSH catalog, skill discovery, and system prompt preview inspector for external CLI
 * main agents (`configuration.catalog`, `configuration.preview`, `configuration.selection`).
 */
export class CliCatalogInspector {
  async listSkills(config: AgentConfiguration): Promise<{ all: CatalogSkillItem[]; enabled: CatalogSkillItem[] }> {
    const mode = config.mode ?? 'single_thread';
    const defs = definitionsForRole(
      Boolean(config.personal),
      undefined,
      mode === 'global' ? 'global' : 'single_thread',
      config.mainRuntime ?? 'codex',
    );
    const computerSkillActive = isComputerUseSkillActive(
      {
        main_runtime: config.mainRuntime,
        features: config.features,
        tool_allowlist: config.toolAllowlist,
        skills: config.skillSelection?.names,
        skills_selection_mode: config.skillSelection?.mode,
        work_mode: mode,
        personal_agent: config.personal,
      },
      defs,
    );
    const seen = new Set<string>();
    for (const root of config.skillRoots ?? []) {
      if (root.audience === 'computer_use' && !computerSkillActive) continue;
      for (const name of await scanSkillNamesFromRoot(root.path)) {
        seen.add(name);
      }
    }
    const all = [...seen].sort().map(name => ({ name }));
    const denied = new Set(
      config.skillSelection?.mode === 'explicit_denylist' ? config.skillSelection.names : [],
    );
    const enabled = all.filter(item => !denied.has(item.name));
    return { all, enabled };
  }

  async catalog(config: AgentConfiguration): Promise<CliConfigurationCatalog> {
    const tools = cliMainToolsForConfig(config).map(name => ({ name }));
    const { all } = await this.listSkills(config);
    return {
      tools,
      skills: all,
      workflows: [],
    };
  }

  async selection(config: AgentConfiguration): Promise<{ tools: string[]; skills: CatalogSkillItem[] }> {
    const tools = cliMainToolsForConfig(config);
    const { enabled } = await this.listSkills(config);
    return { tools, skills: enabled };
  }

  async preview(config: AgentConfiguration): Promise<CliConfigurationPreview> {
    const runtime = (config.mainRuntime && config.mainRuntime !== 'dsh'
      ? config.mainRuntime
      : 'codex') as ExternalCliMainRuntime;
    const cat = await this.catalog(config);
    const { enabled } = await this.listSkills(config);
    const tools = cliMainToolsForConfig(config);
    const built = await buildCliMainSystemPrompt({
      config,
      runtime,
      agentHome: config.agentHome ?? join(config.workspace ?? process.cwd(), '.nanoassistant'),
      enabledTools: tools,
    });
    return {
      prompt: built.prompt,
      section_count: built.sectionCount,
      tools,
      skills: enabled,
      catalog: cat,
    };
  }
}
