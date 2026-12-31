/** Resident read-only capability catalog without spawning disposable DSH subprocesses or creating Sessions. */
import { randomUUID } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import ContextRolloverEngine from 'dsh-agent-context';
import { readPluginMeta } from '@deepseek-ai/dsh-app-boot';
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope';
import { agentContextBundle, contextTools } from './agent-context.js';
import { canonicalAgentPath, resolveAgentHome } from './agent-home.js';
import type { ConfigurationScopes } from './agent-config.js';
import { cordisInspectTools } from './capabilities.js';
import { registerCredentialAndMcpTools } from './credentials/tools.js';
import { registerHandoffTool } from './harness-handoff.js';
import * as Cron from './features/cron.js';
import * as MemoryCuration from './features/memory-curation.js';
import * as SkillCreation from './features/skill-creation.js';
import * as TaskGraphs from './features/task-graphs.js';
import * as GlobalMode from './global-mode.js';
import type { AgentConfiguration } from './index.js';
import * as PersonalTools from './personal-security.js';
import {
  PLUGIN_MANAGER_TOOL_SCHEMA,
  type CatalogToolSchema,
  type WorkspaceToolMetadata,
} from './workspace-tools.js';

const STANDARD_PLUGIN_DIR_ENTRIES = new Set([
  'package.json',
  'cordis.patch.yml',
  'pnpm-workspace.yaml',
  'runtime.json',
  'nano-tool-owners.json',
]);

const cordisInspectSet = new Set<string>(cordisInspectTools);

const CATALOG_ALL_FEATURES = {
  task_graph: true,
  proactive_planning: true,
  memory_curation: true,
  skill_creation: true,
  cron_scheduling: true,
  heartbeat: true,
} as const;

export type ResidentCatalogTool = CatalogToolSchema & {
  source_group?: 'workspace';
  enabled?: boolean;
  plugin_bundle?: string;
  plugin_title?: string | Record<string, string>;
};

export type ResidentCatalogEligibility =
  | {
      eligible: true;
      isIsolatedPreviewHome: boolean;
      contextBundleEnabled: boolean;
      allowGlobalPluginTools: boolean;
      mountedAgentExtensionPath?: string;
      hasLiveWorkspaceMount: boolean;
      canonicalAgentHome?: string;
    }
  | {
      eligible: false;
      reason: string;
    };

type DeclarativeManifestCheck =
  | { status: 'absent_or_empty' }
  | { status: 'non_empty'; path: string }
  | { status: 'ineligible'; reason: string };

async function inspectDeclarativeManifest(manifest: string | undefined): Promise<DeclarativeManifestCheck> {
  if (!manifest) return { status: 'absent_or_empty' };
  if (!isAbsolute(manifest)) return { status: 'ineligible', reason: 'relative_extension_manifest' };
  let source: string;
  try {
    source = await readFile(manifest, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'absent_or_empty' };
    return { status: 'ineligible', reason: 'extension_manifest_unreadable' };
  }
  try {
    const parsed = JSON.parse(source) as unknown;
    if (!Array.isArray(parsed)) return { status: 'ineligible', reason: 'invalid_extension_manifest' };
    return parsed.length === 0 ? { status: 'absent_or_empty' } : { status: 'non_empty', path: manifest };
  } catch {
    return { status: 'ineligible', reason: 'invalid_extension_manifest' };
  }
}

export type AgentPluginsDirCheck =
  | { kind: 'standard'; contextBundleEnabled: boolean }
  | { kind: 'custom' }
  | { kind: 'unreadable'; reason: string };

export async function inspectAgentPluginsDirectory(dir: string): Promise<AgentPluginsDirCheck> {
  let entries: string[];
  try {
    const files = await readdir(dir, { withFileTypes: true });
    // DSH saves the profile via a same-directory atomic rename. Only the committed
    // manifest controls loading; unrelated files and non-regular entries stay custom.
    entries = files.filter(file => !(file.isFile() && /^package\.json\.[a-f0-9]{12}\.tmp$/.test(file.name)))
      .map(file => file.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'standard', contextBundleEnabled: true };
    }
    return { kind: 'unreadable', reason: 'plugin_dir_unreadable' };
  }
  if (entries.length === 0) return { kind: 'standard', contextBundleEnabled: true };
  if (entries.some(name => !STANDARD_PLUGIN_DIR_ENTRIES.has(name))) return { kind: 'custom' };
  if (entries.includes('cordis.patch.yml')) {
    try {
      const parsed = loadYaml(await readFile(join(dir, 'cordis.patch.yml'), 'utf8'));
      if (parsed !== undefined && parsed !== null && (!Array.isArray(parsed) || parsed.length > 0)) {
        return { kind: 'custom' };
      }
    } catch {
      return { kind: 'unreadable', reason: 'cordis_patch_unreadable' };
    }
  }
  if (entries.includes('pnpm-workspace.yaml')) {
    try {
      const parsed = loadYaml(await readFile(join(dir, 'pnpm-workspace.yaml'), 'utf8')) as { packages?: unknown } | null | undefined;
      if (parsed && parsed.packages !== undefined) {
        if (!Array.isArray(parsed.packages) || parsed.packages.some(item => item !== '.')) {
          return { kind: 'custom' };
        }
      }
    } catch {
      return { kind: 'unreadable', reason: 'pnpm_workspace_unreadable' };
    }
  }
  if (entries.includes('runtime.json')) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'runtime.json'), 'utf8')) as unknown;
      if (!Array.isArray(parsed) || parsed.length > 0) return { kind: 'custom' };
    } catch {
      return { kind: 'unreadable', reason: 'runtime_json_unreadable' };
    }
  }
  let contextBundleEnabled = true;
  if (entries.includes('package.json')) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
        optionalDependencies?: Record<string, unknown>;
        dsh?: { profile?: { bundles?: unknown; localPackages?: unknown; linkedRoots?: unknown; overlays?: unknown } };
        nano?: { agentContextDefaultInitialized?: unknown };
      };
      for (const depMap of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
        if (depMap && Object.keys(depMap).some(name => name !== agentContextBundle)) {
          return { kind: 'custom' };
        }
      }
      const profile = pkg.dsh?.profile;
      if (profile !== undefined) {
        if (typeof profile !== 'object' || profile === null || Array.isArray(profile)) {
          return { kind: 'unreadable', reason: 'invalid_profile_manifest' };
        }
        if (profile.bundles !== undefined && (!Array.isArray(profile.bundles) || profile.bundles.some(b => b !== agentContextBundle))) {
          return { kind: 'custom' };
        }
        if (profile.localPackages !== undefined && (!Array.isArray(profile.localPackages) || profile.localPackages.length > 0)) {
          return { kind: 'custom' };
        }
        if (profile.linkedRoots !== undefined && (!Array.isArray(profile.linkedRoots) || profile.linkedRoots.length > 0)) {
          return { kind: 'custom' };
        }
        if (profile.overlays !== undefined && (!Array.isArray(profile.overlays) || profile.overlays.length > 0)) {
          return { kind: 'custom' };
        }
      }
      // Match initializeContextProfile (`agent-context.ts:15-21`): `setBundleEnabled(..., false)`
      // removes `dsh-agent-context` from `dsh.profile.bundles`, while an uninitialized manifest
      // with `dependencies['dsh-agent-context']` also represents a prior explicit opt-out.
      const bundles = Array.isArray(profile?.bundles) ? profile.bundles : [];
      contextBundleEnabled =
        bundles.includes(agentContextBundle)
        || (!pkg.nano?.agentContextDefaultInitialized && !pkg.dependencies?.[agentContextBundle]);
    } catch {
      return { kind: 'unreadable', reason: 'package_json_unreadable' };
    }
  }
  return { kind: 'standard', contextBundleEnabled };
}

async function isFreshEmptyWorkspace(
  config: AgentConfiguration,
  cwd: string,
  freshDefaultWorkspace?: true,
): Promise<boolean> {
  if (!freshDefaultWorkspace || config.workspace !== cwd) return false;
  try {
    if ((await readdir(cwd)).length > 0) return false;
    for (const manifest of Object.values(config.extensions ?? {})) {
      if (!manifest) continue;
      if (!isAbsolute(manifest)) return false;
      const present = await lstat(manifest).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT');
      if (present) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Decide fail-closed whether `config` can be cataloged directly in the resident DSH runtime.
 *
 * Args:
 *   config: Target Agent configuration candidate.
 *   cwd: Effective workspace directory.
 *   scopes: Resident `ConfigurationScopes` service tracking live plugin mounts.
 *   freshDefaultWorkspace: Whether Node just created a fresh default workspace for creation preview.
 * Returns:
 *   Eligibility decision with context bundle & live plugin merge flags, or an ineligibility reason.
 */
export async function assessResidentCatalogEligibility(
  config: AgentConfiguration,
  cwd: string,
  scopes: ConfigurationScopes,
  freshDefaultWorkspace?: true,
): Promise<ResidentCatalogEligibility> {
  const verifiedFresh = await isFreshEmptyWorkspace(config, cwd, freshDefaultWorkspace);
  const isIsolatedPreviewHome = Boolean(verifiedFresh || (config.agentId === 'preview' && !config.agentHome));
  const effectiveExtensions = verifiedFresh ? undefined : config.extensions;

  let allowGlobalPluginTools = false;
  const globalCheck = await inspectDeclarativeManifest(effectiveExtensions?.global);
  if (globalCheck.status === 'ineligible') return { eligible: false, reason: globalCheck.reason };
  if (globalCheck.status === 'non_empty') {
    if (!scopes.hasMountedGlobalExtension(globalCheck.path)) {
      return { eligible: false, reason: 'unmounted_global_extension' };
    }
    allowGlobalPluginTools = true;
  }

  let mountedAgentExtensionPath: string | undefined;
  const agentManifest = effectiveExtensions?.agent ?? effectiveExtensions?.workspace;
  const agentCheck = await inspectDeclarativeManifest(agentManifest);
  if (agentCheck.status === 'ineligible') return { eligible: false, reason: agentCheck.reason };
  if (agentCheck.status === 'non_empty') {
    if (!scopes.hasMountedAgentExtension(config.agentId, agentCheck.path)) {
      return { eligible: false, reason: 'unmounted_agent_extension' };
    }
    mountedAgentExtensionPath = agentCheck.path;
  }

  if (isIsolatedPreviewHome) {
    return {
      eligible: true,
      isIsolatedPreviewHome: true,
      contextBundleEnabled: true,
      allowGlobalPluginTools,
      mountedAgentExtensionPath,
      hasLiveWorkspaceMount: false,
    };
  }

  const agentHome = resolveAgentHome(config, cwd);
  if (!agentHome) {
    return {
      eligible: true,
      isIsolatedPreviewHome: false,
      contextBundleEnabled: true,
      allowGlobalPluginTools,
      mountedAgentExtensionPath,
      hasLiveWorkspaceMount: false,
    };
  }

  const canonicalHome = await canonicalAgentPath(agentHome).catch(() => undefined);
  const pluginsCheck = await inspectAgentPluginsDirectory(join(agentHome, 'plugins'));
  if (pluginsCheck.kind === 'unreadable') {
    return { eligible: false, reason: pluginsCheck.reason };
  }
  if (pluginsCheck.kind === 'custom') {
    if (canonicalHome && scopes.hasLiveWorkspaceMount(config.agentId, canonicalHome)) {
      return {
        eligible: true,
        isIsolatedPreviewHome: false,
        contextBundleEnabled: scopes.liveMountContextEnabled(config.agentId, canonicalHome) ?? false,
        allowGlobalPluginTools,
        mountedAgentExtensionPath,
        hasLiveWorkspaceMount: true,
        canonicalAgentHome: canonicalHome,
      };
    }
    return { eligible: false, reason: 'unmounted_custom_agent_plugins' };
  }

  const hasLiveWorkspaceMount = Boolean(canonicalHome && scopes.hasLiveWorkspaceMount(config.agentId, canonicalHome));
  const liveContext = hasLiveWorkspaceMount && canonicalHome ? scopes.liveMountContextEnabled(config.agentId, canonicalHome) : undefined;
  return {
    eligible: true,
    isIsolatedPreviewHome: false,
    contextBundleEnabled: liveContext ?? pluginsCheck.contextBundleEnabled,
    allowGlobalPluginTools,
    mountedAgentExtensionPath,
    hasLiveWorkspaceMount,
    ...(hasLiveWorkspaceMount && canonicalHome ? { canonicalAgentHome: canonicalHome } : {}),
  };
}

interface TemplateKeyParams {
  mode: 'global' | 'single_thread';
  executionMode: 'native' | 'super';
  personal: boolean;
  hasWorkspace: boolean;
  contextBundleEnabled: boolean;
  hasCredentialsMcp: boolean;
}

/** Single-flight cache of immutable shipped tool schemas sampled in an isolated Cordis scope. */
export class ResidentToolTemplates {
  private readonly cache = new Map<string, readonly CatalogToolSchema[]>();
  private readonly inFlight = new Map<string, Promise<readonly CatalogToolSchema[]>>();

  /** Retrieve or sample the immutable built-in tool schema list for one configuration tuple. */
  async get(
    scopes: ConfigurationScopes,
    params: TemplateKeyParams,
  ): Promise<{ schemas: readonly CatalogToolSchema[]; cacheHit: boolean }> {
    const key = [
      params.mode,
      params.executionMode,
      params.personal ? '1' : '0',
      params.hasWorkspace ? '1' : '0',
      params.contextBundleEnabled ? '1' : '0',
      params.hasCredentialsMcp ? '1' : '0',
    ].join(':');
    const cached = this.cache.get(key);
    if (cached) return { schemas: cached, cacheHit: true };
    let pending = this.inFlight.get(key);
    if (!pending) {
      pending = this.sample(scopes, params).then(schemas => {
        this.cache.set(key, schemas);
        return schemas;
      }).finally(() => {
        if (this.inFlight.get(key) === pending) this.inFlight.delete(key);
      });
      this.inFlight.set(key, pending);
    }
    return { schemas: await pending, cacheHit: false };
  }

  private async sample(scopes: ConfigurationScopes, params: TemplateKeyParams): Promise<readonly CatalogToolSchema[]> {
    const host = scopes.hostContext();
    return scopes.withToolChangeSuppressed(async () => {
      const probe = createScope(host, {});
      try {
        const probeCtx = probe.ctx;
        if (params.mode !== 'global') {
          await probeCtx.plugin(GlobalMode, { mode: params.mode, personal: params.personal }).await();
        } else {
          if (params.executionMode !== 'native') {
            await probeCtx.plugin(GlobalMode.delegation, { workerRuntime: 'dsh' }).await();
          }
          await probeCtx.plugin(GlobalMode, {
            mode: params.mode,
            executionMode: params.executionMode,
            personal: params.personal,
            proactiveCare: false,
          }).await();
        }
        await probeCtx.inject(['tools', 'nanoProduct', 'nanoKnowledge', 'nanoComputer', 'skills'], child => {
          TaskGraphs.registerTool(child, () => undefined);
          MemoryCuration.registerTool(child);
          SkillCreation.registerTool(child);
          child.nanoKnowledge.documents.registerTool(child);
          child.nanoComputer.register(child);
          registerHandoffTool(child);
        }).await();

        const probeId = `__resident_template_${randomUUID()}`;
        const scheduleScope = probeCtx.isolate('nanoScheduleOwner', Cron.scheduleOwnerRealm(probeId));
        scheduleScope.provide('nanoScheduleOwner', { mode: 'logical' });
        await probeCtx.plugin(Cron, { agentId: probeId }).await();
        await new Promise<void>(ready => {
          scheduleScope.inject(['nanoScheduleOwner'], () => ready());
        });

        if (params.hasWorkspace) {
          probeCtx.tools.register({
            ...PLUGIN_MANAGER_TOOL_SCHEMA,
            execute: async () => ({}),
          });
        }
        if (params.contextBundleEnabled) {
          await probeCtx
            .isolate('compaction', Symbol())
            .plugin(ContextRolloverEngine, { modelSurface: 'always' })
            .await();
        }
        if (params.hasCredentialsMcp) {
          registerCredentialAndMcpTools(probeCtx, () => undefined);
        }
        if (params.personal) {
          const templatePersonal: AgentConfiguration = {
            agentId: probeId,
            revision: 'template',
            provider: 'template',
            model: 'template',
            mode: 'global',
            executionMode: params.executionMode,
            workspace: '/template',
            personal: { bindingId: 'template', ownerId: 'template', conversationId: 'template', epoch: 0 },
          };
          await probeCtx.plugin(PersonalTools, templatePersonal).await();
          GlobalMode.registerUserMessage(probeCtx);
        }

        const globalPlugins = scopes.globalPluginToolNames();
        // The synthetic preset has no model route. Agent-specific search
        // readiness is resolved at execution time, not during configuration.
        const registered = [...probeCtx.tools.getAll(scopeOf(probeCtx))];
        for (const name of ['web_search', 'exit_plan_mode']) {
          const tool = probeCtx.tools.get(name);
          if (tool && !registered.some(entry => entry.name === name)) registered.push(tool);
        }
        return registered.filter(tool => !globalPlugins.has(tool.name) && !tool.name.startsWith('mcp__'))
          .map(tool => Object.freeze({
            name: tool.name,
            description: tool.description ?? '',
            ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
          }));
      } finally {
        await probe.dispose();
      }
    });
  }
}

/** Assemble the exact resident tool catalog matching `ToolSelection.catalog` without creating an Agent.
 *
 * Args:
 *   scopes: Resident `ConfigurationScopes` service.
 *   templates: Process-lifetime template cache.
 *   config: Target Agent configuration candidate.
 *   eligibility: Approved resident eligibility flags.
 * Returns:
 *   Projected tool catalog entries and whether the base template hit cache.
 */
export async function buildResidentTools(
  scopes: ConfigurationScopes,
  templates: ResidentToolTemplates,
  config: AgentConfiguration,
  eligibility: Extract<ResidentCatalogEligibility, { eligible: true }>,
): Promise<{ tools: ResidentCatalogTool[]; templateCacheHit: boolean }> {
  const host = scopes.hostContext();
  const mode = config.mode === 'global' ? 'global' : 'single_thread';
  const executionMode = config.executionMode === 'native' ? 'native' : 'super';
  const hasCredentialsMcp = Boolean(host.get('nanoCredentials') && host.get('nanoDynamicMcp'));
  const { schemas: baseSchemas, cacheHit: templateCacheHit } = await templates.get(scopes, {
    mode,
    executionMode,
    personal: Boolean(config.personal),
    hasWorkspace: Boolean(config.workspace),
    contextBundleEnabled: eligibility.contextBundleEnabled,
    hasCredentialsMcp,
  });

  const byName = new Map<string, CatalogToolSchema>();
  for (const schema of baseSchemas) byName.set(schema.name, schema);
  if (eligibility.allowGlobalPluginTools) {
    for (const schema of scopes.globalPluginSchemas()) {
      if (!byName.has(schema.name)) byName.set(schema.name, schema);
    }
  }
  if (eligibility.hasLiveWorkspaceMount && eligibility.canonicalAgentHome) {
    for (const schema of scopes.liveWorkspaceMountToolSchemas(config.agentId, eligibility.canonicalAgentHome)) {
      if (!schema.name.startsWith('mcp__') && !byName.has(schema.name)) byName.set(schema.name, schema);
    }
  }
  if (eligibility.mountedAgentExtensionPath) {
    for (const schema of scopes.liveAgentExtensionToolSchemas(config.agentId, eligibility.mountedAgentExtensionPath)) {
      if (!schema.name.startsWith('mcp__') && !byName.has(schema.name)) byName.set(schema.name, schema);
    }
  }

  const inspectAllowed = Boolean(config.workspace);
  const visibleSchemas = [...byName.values()].filter(
    tool => (inspectAllowed || !cordisInspectSet.has(tool.name)) && !tool.name.startsWith('mcp__'),
  );

  const workspaceToolNames = new Set<string>();
  const metadata = new Map<string, WorkspaceToolMetadata>();
  if (Boolean(config.workspace) && eligibility.contextBundleEnabled) {
    const contextMeta: WorkspaceToolMetadata = {
      plugin_bundle: agentContextBundle,
      plugin_title: readPluginMeta(agentContextBundle, import.meta.url)?.title ?? agentContextBundle,
    };
    for (const name of contextTools) {
      if (byName.has(name)) {
        workspaceToolNames.add(name);
        metadata.set(name, contextMeta);
      }
    }
  }
  if (eligibility.hasLiveWorkspaceMount && eligibility.canonicalAgentHome) {
    for (const name of scopes.liveWorkspaceMountTools(config.agentId, eligibility.canonicalAgentHome)) {
      if (byName.has(name)) workspaceToolNames.add(name);
    }
    for (const [name, meta] of scopes.liveWorkspaceMountToolMetadata(config.agentId, eligibility.canonicalAgentHome)) {
      metadata.set(name, meta);
    }
  }

  // Match `preview(..., catalogOnly=true)` (`index.ts:838`) which projects selection with all features enabled.
  const selectionConfig: AgentConfiguration = {
    ...config,
    features: { ...CATALOG_ALL_FEATURES },
  };
  const selected = new Set(scopes.selection(selectionConfig, visibleSchemas.map(tool => tool.name)));

  const tools: ResidentCatalogTool[] = visibleSchemas.map(tool => {
    const base: CatalogToolSchema = {
      name: tool.name,
      description: tool.description,
      ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
    };
    if (!workspaceToolNames.has(tool.name)) {
      return base;
    }
    const owner = metadata.get(tool.name);
    return {
      ...base,
      source_group: 'workspace' as const,
      enabled: selected.has(tool.name),
      ...(owner ? { plugin_bundle: owner.plugin_bundle, plugin_title: owner.plugin_title } : {}),
    };
  });

  return { tools, templateCacheHit };
}
