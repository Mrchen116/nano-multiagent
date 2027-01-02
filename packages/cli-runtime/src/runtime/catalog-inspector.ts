import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load as parseYaml } from 'js-yaml';
import { normalizeSkillDenylist, type AgentConfiguration, type ExternalCliMainRuntime } from '@nano/product-contracts';
import { definitionsForRole, effectiveFeatures, isComputerUseSkillActive } from '@nano/product-contracts/capabilities';
import { buildCliMainSystemPrompt } from './prompt-builder.js';

export interface CatalogToolItem {
  name: string;
}

export interface CatalogSkillItem {
  name: string;
  description?: string;
  path?: string;
  source?: string;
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
  'read_handoff',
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
  'memory_maintenance',
  'computer_use',
  'read',
  'skill',
] as const;

const PERSONAL_ONLY_HOST_TOOLS = [
  'send_user_message',
  'personal_sources',
  'crewden',
  'agent_creation',
  'agent_management',
  'node_management',
] as const;

const SINGLE_THREAD_CLI_HOST_TOOLS = [
  'read_messages',
  'read_handoff',
  'search_messages',
  'download_attachment',
  'send_message',
  'task_graph',
  'schedule_create',
  'schedule_list',
  'schedule_view',
  'schedule_edit',
  'external_credential',
  'dynamic_mcp',
  'memory_maintenance',
  'computer_use',
  'read',
  'skill',
] as const;

/** Mode-fixed Nano host tools stripped from persisted `tool_allowlist` by `sanitizeStaticToolAllowlist`. */
const FIXED_GLOBAL_CLI_HOST_TOOLS = new Set<string>([
  'inbox',
  'conversations',
  'read_messages',
  'read_handoff',
  'search_messages',
  'threads',
  'download_attachment',
  'send_message',
  'events',
  'propose_event_source',
  'delegate_worker',
  'read_worker',
  'external_credential',
  'dynamic_mcp',
  'memory_maintenance',
  'read',
  'skill',
]);

const FIXED_PERSONAL_CLI_HOST_TOOLS = new Set<string>([
  'send_user_message',
  'personal_sources',
]);

const FIXED_SINGLE_THREAD_CLI_HOST_TOOLS = new Set<string>([
  'read_messages',
  'read_handoff',
  'search_messages',
  'download_attachment',
  'send_message',
  'external_credential',
  'dynamic_mcp',
  'memory_maintenance',
  'read',
  'skill',
]);

const DSH_ONLY_CLI_SKILLS = new Set<string>(['nano-plugin-development', 'skill-creator']);

/** Return the full node-supported tool catalog for an external CLI main agent's mode and role. */
export function cliMainCatalogToolsForConfig(config: AgentConfiguration): string[] {
  const mode = config.mode ?? 'single_thread';
  const base: string[] =
    mode === 'global'
      ? [...GLOBAL_CLI_HOST_TOOLS, ...(config.personal ? PERSONAL_ONLY_HOST_TOOLS : [])]
      : [...SINGLE_THREAD_CLI_HOST_TOOLS];
  return [...new Set(base)].filter(name => config.executionMode !== 'native' || (name !== 'delegate_worker' && name !== 'read_worker'));
}

/** Compute the effective host + native capability tool list for an external CLI main agent. */
export function cliMainToolsForConfig(config: AgentConfiguration): string[] {
  const mode = config.mode ?? 'single_thread';
  const base = cliMainCatalogToolsForConfig(config);
  const fixedTools =
    mode === 'global'
      ? new Set<string>([
          ...FIXED_GLOBAL_CLI_HOST_TOOLS,
          ...(config.personal ? FIXED_PERSONAL_CLI_HOST_TOOLS : []),
        ])
      : FIXED_SINGLE_THREAD_CLI_HOST_TOOLS;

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
    // Mode-fixed Nano host tools are omitted from persisted `tool_allowlist` by IM; always retain them.
    filtered = filtered.filter(
      tool =>
        fixedTools.has(tool)
        || allow.has(tool)
        || (tool === 'computer_use' && Boolean(features.computer_use)),
    );
  }
  return [...new Set(filtered)];
}

async function scanSkillsFromRoot(rootPath: string, source: string): Promise<CatalogSkillItem[]> {
  if (!rootPath || !existsSync(rootPath)) return [];
  const items: CatalogSkillItem[] = [];
  let entries;
  try {
    entries = await readdir(rootPath, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillMd = join(rootPath, entry.name, 'SKILL.md');
    if (!existsSync(skillMd)) continue;
    try {
      const content = await readFile(skillMd, 'utf8');
      const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
      const parsed = match ? (parseYaml(match[1]!) as { name?: unknown; description?: unknown } | null) : null;
      const name = typeof parsed?.name === 'string' && parsed.name.trim() ? parsed.name.trim() : entry.name;
      const description = typeof parsed?.description === 'string' ? parsed.description.trim() : '';
      items.push({ name, description, path: skillMd, source });
    } catch {
      items.push({ name: entry.name, description: '', path: skillMd, source });
    }
  }
  return items;
}

function isCliCatalogSkillVisible(mode: 'global' | 'single_thread', name: string, source: string): boolean {
  if (DSH_ONLY_CLI_SKILLS.has(name)) return false;
  if (name === 'nano-ecosystem' && (source !== 'builtin' || mode !== 'global')) return false;
  if (name === 'nano-proactive-care' && (source !== 'builtin' || mode !== 'global')) return false;
  if (name === 'nano-event-source-development' && (source !== 'builtin' || mode !== 'global')) return false;
  if (name === 'nano-computer-use' && source !== 'builtin') return false;
  if (name === 'conversation-skill-distiller' && mode === 'global') return false;
  return true;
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
    const seenAll = new Map<string, CatalogSkillItem>();
    const seenActive = new Map<string, CatalogSkillItem>();
    for (const root of config.skillRoots ?? []) {
      const items = await scanSkillsFromRoot(root.path, root.source);
      for (const item of items) {
        if (!isCliCatalogSkillVisible(mode, item.name, root.source)) continue;
        if (!seenAll.has(item.name)) seenAll.set(item.name, item);
        if (root.audience === 'computer_use' && !computerSkillActive) continue;
        if (!seenActive.has(item.name)) seenActive.set(item.name, item);
      }
    }
    const all = [...seenAll.values()].sort((a, b) => a.name.localeCompare(b.name));
    const denied = new Set(
      config.skillSelection?.mode === 'explicit_denylist' ? normalizeSkillDenylist(config.skillSelection.names) : [],
    );
    const enabled = [...seenActive.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter(item => !denied.has(item.name));
    return { all, enabled };
  }

  async catalog(config: AgentConfiguration): Promise<CliConfigurationCatalog> {
    const tools = cliMainCatalogToolsForConfig(config).map(name => ({ name }));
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
