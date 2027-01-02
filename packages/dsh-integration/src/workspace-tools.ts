/** Workspace ownership around native DSH package installation and scoped plugin trees. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ContextRolloverEngine from 'dsh-agent-context';
import { agentContextBundle, contextTools, initializeContextProfile } from './agent-context.js';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { Loader, EntryTree, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { PluginManager, type ChangeResult } from '@deepseek-ai/dsh-plugin-manager';
import type { PluginInstallRequestId } from '@deepseek-ai/dsh-plugin-manager/types';
import { type ProfilePnpmInvocation, type RuntimeResolution, PluginPackages, composeEntries, createRuntimeResolution, loadProfileDirectory, readPluginMeta, readProfileManifest } from '@deepseek-ai/dsh-app-boot';
import { auditRows, leakedServices } from '@deepseek-ai/dsh-agent-preset-registry';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import type {} from '@deepseek-ai/dsh-hmr';
import type { AgentConfiguration } from './index.js';
import { describePluginApi, pluginApiTopics, type PluginApiTopic } from './plugin-development.js';
import { canonicalAgentPath, resolveAgentHome } from './agent-home.js';

const anchor = fileURLToPath(new URL('../package.json', import.meta.url));
const inside = (root: string, path: string) => { const value = relative(root, path); return value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value); };
export type PluginText = string | Record<string, string>;
export interface WorkspaceToolMetadata { plugin_bundle: string; plugin_title: PluginText }
export interface CatalogToolSchema { name: string; description: string; parameters?: unknown }
interface Mount {
  ctx: Context;
  config: AgentConfiguration;
  canonicalAgentHome: string;
  tree: EntryTree;
  namespace: string;
  baseline: Set<string>;
  tools: string[];
  toolMetadata: Map<string, WorkspaceToolMetadata>;
  toolSchemas: Map<string, CatalogToolSchema>;
}

/** Shared static declaration for `plugin_manager`, reused by live mounts and resident catalog templates. */
export const PLUGIN_MANAGER_TOOL_SCHEMA = {
  name: 'plugin_manager',
  description: 'Manage Agent-private DSH plugins. Load nano-plugin-development first; call describe_api(topic) before coding. Agent plugins are trusted local code, not an OS sandbox; never edit installed package files/runtime.json; approvedBuilds only after explicit user approval. Verify live result (restart-required is not live).',
  parameters: {
    type: 'object' as const,
    properties: {
      action: { enum: ['list_bundles', 'describe_api', 'install_bundle', 'set_bundle', 'remove_bundle'] },
      topic: { enum: pluginApiTopics },
      target: { type: 'string' as const },
      enabled: { type: 'boolean' as const },
      approvedBuilds: { type: 'array' as const, items: { type: 'string' as const } },
      registry: { type: 'string' as const },
    },
    required: ['action'],
    additionalProperties: false,
  },
  output: {
    schema: { type: 'object' as const },
    render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
  },
  timeoutMs: 600_000,
  isConcurrencySafe: () => false,
};
export interface PluginCommand { action: 'list_bundles' | 'describe_api' | 'install_bundle' | 'set_bundle' | 'remove_bundle'; topic?: PluginApiTopic; target?: string; enabled?: boolean; approvedBuilds?: string[]; registry?: string }
export interface PluginView {
  workspace: string;
  entries: {name: string; display_name: PluginText; description: PluginText; version?: string; enabled: boolean; state: string;
    rows: {id: string; name: PluginText}[]; removable: boolean; diagnostics: string[]}[];
  pending?: {action: string; target: string; enabled?: boolean; phase: 'waiting' | 'applying'};
  error?: string;
  diagnostics: string[];
}

/** Native in-memory preset tree; the workspace profile owns persistence. */
class WorkspaceTree extends EntryTree {
  constructor(ctx: Context) {
    // Match DSH's PresetTree: a secondary tree must not replace the owning preset's inventory.
    const owner = ctx.fiber.entry;
    const subtree = owner?.subtree;
    const subgroup = owner?.subgroup;
    super(ctx);
    if (owner) {
      if (subtree === undefined) delete owner.subtree; else owner.subtree = subtree;
      if (subgroup === undefined) delete owner.subgroup; else owner.subgroup = subgroup;
    }
  }
  override commit(): void {}
}

/** Own workspace profiles while native DSH owns package operations and plugin lifecycles. */
export class WorkspaceExtensions {
  packageManager?: ProfilePnpmInvocation;
  private readonly owners = new Map<string, Promise<WorkspaceOwner>>();
  private readonly agentHomes = new Map<string, Set<string>>();
  private creating: Promise<unknown> = Promise.resolve();
  private readonly mounts = new Set<Pick<Mount, 'config' | 'canonicalAgentHome' | 'tools' | 'toolMetadata' | 'toolSchemas'>>();
  constructor(private readonly ctx: Context, private readonly changed: (agentId: string, catalogChanged: boolean) => void,
    private readonly beforeOwnerPlugin?: () => Promise<void>) {
    ctx.effect(() => async () => { for (const owner of [...this.owners.values()].reverse()) await (await owner).close(); });
  }
  private owner(agentHome: string, workspace: string): Promise<WorkspaceOwner> {
    let pending = this.owners.get(agentHome);
    if (!pending) {
      // Native resolver wrappers must be installed and released in opposite orders.
      pending = this.creating.then(() => WorkspaceOwner.create(this.ctx, agentHome, workspace, (id, catalogChanged) => this.changed(id, catalogChanged), this.packageManager, this.beforeOwnerPlugin));
      this.creating = pending.catch(() => {});
      this.owners.set(agentHome, pending);
    }
    return pending;
  }
  private async activeOwner(agentHome: string, workspace: string): Promise<WorkspaceOwner> {
    let owner = await this.owner(agentHome, workspace);
    while (owner.closed) owner = await this.owner(agentHome, workspace);
    return owner;
  }
  /** Mount only the trusted configured Agent Home profile, never a model-supplied scope.
   *
   * Args:
   *   ctx: Native preset scope receiving the tools.
   *   config: Node-owned Agent Home, workspace and capability selection.
   *   directContext: Skip creating a persistent WorkspaceOwner/watchers; mount built-in context bundle directly iff `contextBundleEnabled`.
   */
  async attach(ctx: Context, config: AgentConfiguration, directContext?: { contextBundleEnabled: boolean }): Promise<void> {
    const mountContext = () => ctx.isolate('compaction', Symbol()).plugin(ContextRolloverEngine, {modelSurface: 'always'}).await();
    if (!config.workspace) {
      await mountContext();
      return;
    }
    const workspace = await realpath(config.workspace);
    const agentHome = await canonicalAgentPath(resolveAgentHome(config, workspace)!);
    const owner = directContext ? undefined : await this.activeOwner(agentHome, workspace);
    let knownHomes = this.agentHomes.get(config.agentId);
    if (!knownHomes) { knownHomes = new Set(); this.agentHomes.set(config.agentId, knownHomes); }
    knownHomes.add(agentHome);
    ctx.tools.register({
      ...PLUGIN_MANAGER_TOOL_SCHEMA,
      execute: async (args, exec) => ((owner && !owner.closed) ? owner : await this.activeOwner(agentHome, workspace)).command(args as PluginCommand, exec.callId, exec.signal),
    });
    const baseline = new Set(ctx.tools.getAll(scopeOf(ctx)).map(tool => tool.name));
    if (!owner) {
      if (directContext?.contextBundleEnabled !== false) {
        await mountContext();
      }
      const addedSchemas = ctx.tools.getAll(scopeOf(ctx)).filter(tool => !baseline.has(tool.name));
      const tools = addedSchemas.map(tool => tool.name);
      const toolSchemas = new Map<string, CatalogToolSchema>(
        addedSchemas.map(tool => [tool.name, { name: tool.name, description: tool.description ?? '', ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}) }]),
      );
      const meta = {plugin_bundle: agentContextBundle, plugin_title: readPluginMeta(agentContextBundle, import.meta.url)?.title ?? agentContextBundle};
      const mount = {config, canonicalAgentHome: agentHome, tools, toolMetadata: new Map(tools.filter(name => contextTools.has(name)).map(name => [name, meta])), toolSchemas};
      this.mounts.add(mount);
      ctx.effect(() => () => { this.mounts.delete(mount); });
      this.changed(config.agentId, false);
      return;
    }
    const tree = new WorkspaceTree(ctx);
    const mount: Mount = { ctx, config, canonicalAgentHome: agentHome, tree, namespace: randomUUID(), baseline, tools: [], toolMetadata: new Map(), toolSchemas: new Map() };
    this.mounts.add(mount); owner.mounts.add(mount);
    ctx.effect(() => () => { tree.root.stop(); this.mounts.delete(mount); owner.mounts.delete(mount); });
    // A broken persisted bundle must not prevent access to the management tool needed to repair it.
    await this.ctx.hmr.runExclusive(() => owner.refresh());
  }
  /** Manage an installed bundle through trusted configuration, retaining its scope until settlement.
   *
   * Args:
   *   config: Node-owned Agent configuration whose preset has been acquired.
   *   command: Read, enable/disable or remove command from the owner control plane.
   *   maintain: Reserve this Agent's idle sessions for the native mutation.
   */
  async manage(config: AgentConfiguration, command: PluginCommand, maintain: (agentId: string, job: () => Promise<void>) => Promise<void>): Promise<{view: PluginView; settled: Promise<void>}> {
    if (!config.workspace) throw new Error('Agent has no configured workspace');
    const workspace = await realpath(config.workspace);
    const agentHome = await canonicalAgentPath(resolveAgentHome(config, workspace)!);
    const owner = await this.owners.get(agentHome);
    if (!owner || owner.closed) throw new Error('Agent plugin preset is not mounted');
    return owner.manage(command, job => maintain(config.agentId, job));
  }
  /** Return active profile additions (including context tools) for ToolSelection. */
  tools(agentId: string): string[] {
    return [...new Set([...this.mounts].filter(mount => mount.config.agentId === agentId).flatMap(mount => mount.tools))];
  }
  /** Return active custom plugin tool names owned by this Agent, excluding built-in contextTools. */
  pluginTools(agentId: string): string[] {
    return this.tools(agentId).filter(name => !contextTools.has(name));
  }
  /** Return owning bundle metadata for active workspace tools on the Agent's mounts. */
  toolMetadata(agentId: string): ReadonlyMap<string, WorkspaceToolMetadata> {
    const result = new Map<string, WorkspaceToolMetadata>();
    for (const mount of this.mounts) {
      if (mount.config.agentId === agentId) {
        for (const [name, meta] of mount.toolMetadata) result.set(name, meta);
      }
    }
    return result;
  }
  /** Return whether the given Agent has an active live workspace mount for `canonicalAgentHome`. */
  hasLiveMount(agentId: string, canonicalAgentHome: string): boolean {
    for (const mount of this.mounts) {
      if (mount.config.agentId === agentId && mount.canonicalAgentHome === canonicalAgentHome) return true;
    }
    return false;
  }
  /** Return live `dsh-agent-context` enabled state if this Agent has an active mount for `canonicalAgentHome`. */
  liveMountContextEnabled(agentId: string, canonicalAgentHome: string): boolean | undefined {
    let found = false;
    for (const mount of this.mounts) {
      if (mount.config.agentId !== agentId || mount.canonicalAgentHome !== canonicalAgentHome) continue;
      found = true;
      if (mount.tools.some(name => contextTools.has(name))) return true;
    }
    return found ? false : undefined;
  }
  /** Return active workspace tool names for `(agentId, canonicalAgentHome)`. */
  liveMountTools(agentId: string, canonicalAgentHome: string): string[] {
    return [...new Set([...this.mounts]
      .filter(mount => mount.config.agentId === agentId && mount.canonicalAgentHome === canonicalAgentHome)
      .flatMap(mount => mount.tools))];
  }
  /** Return owning bundle metadata for active workspace tools on `(agentId, canonicalAgentHome)`. */
  liveMountToolMetadata(agentId: string, canonicalAgentHome: string): ReadonlyMap<string, WorkspaceToolMetadata> {
    const result = new Map<string, WorkspaceToolMetadata>();
    for (const mount of this.mounts) {
      if (mount.config.agentId !== agentId || mount.canonicalAgentHome !== canonicalAgentHome) continue;
      for (const [name, meta] of mount.toolMetadata) result.set(name, meta);
    }
    return result;
  }
  /** Return `{ name, description }` schemas for active workspace plugin tools mounted on `(agentId, canonicalAgentHome)`. */
  liveMountToolSchemas(agentId: string, canonicalAgentHome: string): CatalogToolSchema[] {
    const result = new Map<string, CatalogToolSchema>();
    for (const mount of this.mounts) {
      if (mount.config.agentId !== agentId || mount.canonicalAgentHome !== canonicalAgentHome) continue;
      for (const [name, schema] of mount.toolSchemas) result.set(name, schema);
    }
    return [...result.values()];
  }
  /** Close and remove the WorkspaceOwner (and its HMR config watchers) for a deleted Agent Home. */
  async disposeAgent(agentId: string, agentHome?: string): Promise<void> {
    await this.creating;
    const targets = new Set<string>();
    if (agentHome) {
      const canonical = await canonicalAgentPath(agentHome).catch(() => undefined);
      if (canonical) targets.add(canonical);
    }
    for (const recorded of this.agentHomes.get(agentId) ?? []) targets.add(recorded);
    this.agentHomes.delete(agentId);
    for (const mount of [...this.mounts]) {
      if (mount.config.agentId === agentId) {
        targets.add(mount.canonicalAgentHome);
        this.mounts.delete(mount);
      }
    }
    for (const key of targets) {
      const pending = this.owners.get(key);
      if (!pending) continue;
      let owner: WorkspaceOwner;
      try { owner = await pending; }
      catch { if (this.owners.get(key) === pending) this.owners.delete(key); continue; }
      for (const mount of [...owner.mounts]) {
        if (mount.config.agentId === agentId) {
          mount.tree.root.stop();
          owner.mounts.delete(mount);
        }
      }
      if (owner.mounts.size > 0) continue;
      if (this.owners.get(key) === pending) this.owners.delete(key);
      if (owner.closed) continue;
      owner.closed = true;
      await owner.close();
    }
  }
}

class WorkspaceOwner {
  readonly mounts = new Set<Mount>();
  closed = false;
  private chain: Promise<unknown> = Promise.resolve();
  private changing = false;
  private pending?: {action: string; target: string; enabled?: boolean; phase: 'waiting' | 'applying'};
  private pendingEntries?: Awaited<ReturnType<WorkspaceOwner['entries']>>;
  private error?: string;
  private readonly watches: (() => Promise<void>)[] = [];
  private diagnostics: string[] = [];
  private readonly toolOwners = new Map<string, string>();
  private constructor(private readonly host: Context, readonly agentHome: string, readonly workspace: string, readonly dir: string, private readonly managerRoot: Context, private readonly resolver: Context, private resolution: RuntimeResolution, private readonly changed: (agentId: string, catalogChanged: boolean) => void, private readonly beforeOwnerPlugin?: () => Promise<void>) {}
  static async create(host: Context, agentHome: string, workspace: string, changed: (agentId: string, catalogChanged: boolean) => void, packageManager = host.profileContext.packageManager, beforeOwnerPlugin?: () => Promise<void>): Promise<WorkspaceOwner> {
    const dir = join(agentHome, 'plugins');
    await mkdir(agentHome, { recursive: true });
    // The profile owns only extensions; its default migration never rewrites user patches.
    await initializeContextProfile(dir);
    const managerRoot = new Context();
    managerRoot.provide('profileContext', { name: 'workspace', dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor, cwd: workspace,
      home: dir, startedBundles: [], overlayPaths: [], telemetryDisabledEnv: '1', ...(packageManager ? { packageManager } : {}) });
    // Each profile routes only its own files to the shared installation, never another Agent.
    const resolution = await createRuntimeResolution({ installAnchor: anchor, profile: loadProfileDirectory('nano', dir, anchor), home: dir });
    // Keep native manager auto-refresh separate: retiring fibers need the old mappings until cleanup finishes.
    const resolver = managerRoot.isolate('pluginPackages', Symbol());
    await resolver.plugin(PluginPackages, { resolution }).await();
    await managerRoot.plugin(Loader).await();
    await managerRoot.plugin(PluginManager, {}).await();
    const owner = new WorkspaceOwner(host, agentHome, workspace, dir, managerRoot, resolver, resolution, changed, beforeOwnerPlugin);
    await owner.loadToolOwners();
    // watchConfig reports existing files during registration. Attach reads the latest profile under the HMR lock.
    let registering = true;
    for (const file of ['package.json', 'cordis.patch.yml']) owner.watches.push(await host.hmr.watchConfig(join(dir, file), async () => {
      // Management refreshes explicitly after the native package transaction; its intermediate writes are not activations.
      if (!registering && !owner.changing) await owner.refresh();
    }));
    registering = false;
    return owner;
  }
  private async loadToolOwners(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(join(this.dir, 'nano-tool-owners.json'), 'utf8')) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [tool, bundle] of Object.entries(raw)) {
          if (typeof bundle === 'string' && bundle) this.toolOwners.set(tool, bundle);
        }
      }
    } catch { /* Sidecar attribution index is optional and rebuilt on installations/toggles. */ }
  }
  private async saveToolOwners(): Promise<void> {
    try {
      await writeFile(join(this.dir, 'nano-tool-owners.json'), JSON.stringify(Object.fromEntries(this.toolOwners)), 'utf8');
    } catch { /* Never block plugin activation on attribution metadata persistence. */ }
  }
  private publish(next: RuntimeResolution): void {
    // Match DSH app-boot's ordered routing table, including linked workspace roots.
    const table = ({localPackageNames, entries, linkedRoots}: RuntimeResolution) =>
      JSON.stringify([localPackageNames, entries, linkedRoots]);
    if (table(this.resolution) !== table(next)) this.resolver.pluginPackages.replace(next);
    this.resolution = next;
  }
  async refresh(): Promise<void> {
    let rows: EntryOptions[];
    let next: RuntimeResolution;
    let hasOwnerPlugin: boolean;
    try {
      const profile = loadProfileDirectory('nano', this.dir, anchor);
      if (profile.skippedBundles.length) throw new Error(profile.skippedBundles.map(item => `${item.packageName}: ${item.reason}`).join('\n'));
      next = await createRuntimeResolution({ installAnchor: anchor, profile, home: this.dir });
      hasOwnerPlugin = !!(profile.patches.length || profile.layers.some(layer=>layer.packageName!==agentContextBundle)
        || next.localPackageNames.length || next.linkedRoots.length);
      rows = composeEntries([...profile.layers.map(layer => layer.patches), profile.patches]);
      const retained = { ...next,
        entries: [...next.entries, ...this.resolution.entries.filter(old => !next.entries.some(entry => entry.name === old.name))],
        localPackageNames: [...new Set([...next.localPackageNames, ...this.resolution.localPackageNames])],
        linkedRoots: [...next.linkedRoots, ...this.resolution.linkedRoots.filter(old => !next.linkedRoots.some(root => root.realPath === old.realPath))],
      };
      this.publish(retained);
    }
    catch (error) { this.diagnostics = [String(error)]; return; }
    if (hasOwnerPlugin) await this.beforeOwnerPlugin?.();
    const diagnostics: string[] = [];
    for (const mount of this.mounts) {
      // Services can contribute static tools after preset construction (for example Cron previews).
      // Only names introduced by this Include update may become workspace additions.
      for (const tool of mount.ctx.tools.getAll(scopeOf(mount.ctx))) {
        if (!mount.tools.includes(tool.name)) mount.baseline.add(tool.name);
      }
      const loadErrors: string[] = [];
      // Loader deliberately logs import failures instead of throwing them; retain the original local diagnostic too.
      // ESM stack frames use file URLs, including percent-encoded directory names.
      const localPrefixes = [this.workspace, this.dir].flatMap(root => [
        root.endsWith(sep) ? root : root + sep,
        // Resolve from a child so drive roots have exactly one trailing slash.
        new URL('.', pathToFileURL(join(root, 'package.json'))).href,
      ]);
      const stop = this.host.logger.exporter({ levels: { default: 2 }, export: message => {
        if (message.type !== 'error' || loadErrors.length >= 8) return;
        for (const arg of message.args) {
          const stack = arg instanceof Error && arg.stack;
          if (stack && localPrefixes.some(prefix => stack.includes(prefix))) loadErrors.push(stack.slice(0, 3000));
        }
      } });
      const retired = new Set([...mount.tree.entries()].flatMap(entry => entry.fiber ? [entry.fiber] : []));
      const scoped = (entries: EntryOptions[]): EntryOptions[] => entries.map(row => ({ ...row,
        ...(row.isolate ? {isolate: Object.fromEntries(Object.entries(row.isolate).map(([name, label]) => [name, typeof label === 'string' ? `${mount.namespace}:${label}` : label]))} : {}),
        ...(row.group && Array.isArray(row.config) ? {config: scoped(row.config)} : {}),
      }));
      const mountedRows = scoped(rows);
      let audit: Awaited<ReturnType<typeof auditRows>>;
      try { await mount.tree.root.update(structuredClone(mountedRows)); audit = await auditRows(mount.tree); }
      finally { stop(); }
      const leaking = new Set<string>();
      for (const entry of mount.tree.entries()) if (entry.fiber && !entry.disabled) {
        const services = leakedServices(mount.ctx, entry.fiber.ctx.fiber);
        if (services.length) { leaking.add(entry.options.id); audit.failed.push(`${entry.options.id} (${entry.options.name}): root services ${services.join(', ')}; use a local isolate group`); }
      }
      diagnostics.push(...audit.failed, ...audit.pending);
      if (audit.failed.length || audit.pending.length) diagnostics.push(...loadErrors);
      // Retire failed rows so a saved broken bundle cannot poison the preset or leave partial registrations callable.
      if (audit.failed.length || audit.pending.length) {
        const unusable = new Set(leaking);
        for (const entry of mount.tree.entries()) {
          if (entry.disabled) continue;
          if (entry.fiber) retired.add(entry.fiber);
          try {
            if (!entry.fiber) throw new Error('Not loaded');
            await entry.fiber.await();
            if (Object.keys(entry.fiber.inject).some(name => entry.fiber!.ctx.get(name) === undefined)) throw new Error('Missing service');
          } catch { unusable.add(entry.options.id); }
        }
        const usable = (entries: EntryOptions[]): EntryOptions[] => entries.filter(row => !unusable.has(row.id)).map(row => row.group && Array.isArray(row.config)
          ? { ...row, config: usable(row.config) } : row);
        await mount.tree.root.update(structuredClone(usable(mountedRows)));
        await mount.tree.await();
      }
      const active = new Set([...mount.tree.entries()].filter(entry => !entry.disabled).map(entry => entry.fiber));
      await Promise.all([...retired].filter(fiber => !active.has(fiber)).map(fiber => fiber.inertia));
      const mountedSchemas = mount.ctx.tools.getAll(scopeOf(mount.ctx)).filter(tool => !mount.baseline.has(tool.name));
      mount.tools = mountedSchemas.map(tool => tool.name);
      mount.toolSchemas = new Map(mountedSchemas.map(tool => [tool.name, { name: tool.name, description: tool.description ?? '', ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}) }]));
      await this.assignToolMetadata(mount);
      this.changed(mount.config.agentId, false);
    }
    // The removed plugins have drained; their dependency mappings can now leave the native table.
    this.publish(next);
    this.diagnostics = [...new Set(diagnostics)];
  }
  private async assignToolMetadata(mount: Mount): Promise<void> {
    const enabledBundles = (await this.managerRoot.pluginManager.listBundles())
      .filter(bundle => (bundle.installed || bundle.name === agentContextBundle) && bundle.enabled);
    const byBundle = new Map<string, WorkspaceToolMetadata>(
      enabledBundles.map(bundle => [bundle.name, { plugin_bundle: bundle.name, plugin_title: bundle.meta?.title ?? bundle.name }]),
    );
    const customBundles = enabledBundles.filter(bundle => bundle.name !== agentContextBundle);
    const nextMeta = new Map<string, WorkspaceToolMetadata>();
    for (const tool of mount.tools) {
      if (contextTools.has(tool) && byBundle.has(agentContextBundle)) {
        nextMeta.set(tool, byBundle.get(agentContextBundle)!);
      } else if (customBundles.length === 1) {
        const single = customBundles[0]!;
        this.toolOwners.set(tool, single.name);
        nextMeta.set(tool, byBundle.get(single.name)!);
      } else {
        const owner = this.toolOwners.get(tool);
        if (owner && byBundle.has(owner)) nextMeta.set(tool, byBundle.get(owner)!);
      }
    }
    mount.toolMetadata = nextMeta;
  }
  private async localSource(target: string): Promise<string | undefined> {
    if (!(isAbsolute(target) || target.startsWith('.') || target.startsWith('file:') || target.startsWith('link:'))) return;
    const source = await realpath(resolve(this.workspace, target.replace(/^(file|link):/, '')));
    if (!inside(this.workspace, source) || inside(source, this.dir)) throw new Error('Local plugin bundle must be inside this workspace and outside its managed profile');
    return source;
  }
  private async entries() {
    return (await this.managerRoot.pluginManager.listBundles()).filter(bundle => bundle.installed || bundle.name === agentContextBundle).map(bundle => {
      const diagnostics = [...(bundle.error ? [bundle.error.diagnostic ?? bundle.error.code] : []),
        ...this.diagnostics.filter(message => bundle.rows.some(row => message.startsWith(`${row.rowId} (`)))];
      return { name: bundle.name, display_name: bundle.meta?.title ?? bundle.name, description: bundle.meta?.description ?? bundle.description ?? '',
        version: bundle.version, enabled: bundle.enabled, state: diagnostics.length ? 'failed' : bundle.enabled ? 'enabled' : 'disabled',
        rows: bundle.rows.map(row => ({id: row.rowId, name: row.meta?.title ?? row.rowId})), removable: bundle.removable, diagnostics };
    });
  }
  private async view() {
    return {workspace: this.workspace, entries: this.pendingEntries ?? await this.entries(), ...(this.pending ? {pending: {...this.pending}} : {}),
      ...(this.error ? {error: this.error} : {}), diagnostics: this.diagnostics};
  }
  async manage(args: PluginCommand, maintain: (job: () => Promise<void>) => Promise<void>) {
    if (args.action === 'list_bundles') return {view: await this.view(), settled: Promise.resolve()};
    if (!['set_bundle', 'remove_bundle'].includes(args.action) || !args.target || args.action === 'set_bundle' && typeof args.enabled !== 'boolean') throw new Error('Invalid plugin control command');
    if (this.pending) throw new Error('Workspace plugin change is already pending');
    this.pending = {action: args.action, target: args.target, ...(args.enabled !== undefined ? {enabled: args.enabled} : {}), phase: 'waiting'};
    this.error = undefined;
    try { this.pendingEntries = await this.entries(); }
    catch (error) { this.pending = undefined; throw error; }
    const settled = this.chain.then(() => maintain(async () => {
      this.pending!.phase = 'applying';
      const result = await this.execute(args, randomUUID(), new AbortController().signal);
      if (result.error) this.error = result.error.diagnostic ?? result.error.code;
    })).catch(error => {this.error = String(error);}).finally(() => {this.pending = undefined; this.pendingEntries = undefined;});
    this.chain = settled;
    return {view: await this.view(), settled};
  }
  command(args: PluginCommand, callId: string, signal: AbortSignal): Promise<unknown> {
    // Reads must never sit behind an operation waiting for the calling Agent to become idle.
    if (args.action === 'list_bundles') return this.managerRoot.pluginManager.listBundles().then(entries => ({profileDir: this.dir, entries: entries.filter(bundle => bundle.installed || bundle.name === agentContextBundle), diagnostics: this.diagnostics, ...(this.pending ? {pending: this.pending} : {})}));
    if (args.action === 'describe_api') return Promise.resolve(describePluginApi(this.workspace, args.topic));
    if (this.pending) return Promise.resolve({application:'failed', error:{code:'busy',diagnostic:'A plugin change for this Agent is pending. Finish this turn and retry later.'}});
    const task = this.chain.then(() => this.execute(args, callId, signal));
    this.chain = task.catch(() => {});
    return task;
  }
  private async execute(args: PluginCommand, callId: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const manager = this.managerRoot.pluginManager;
      const requestId = callId as PluginInstallRequestId;
      if (!args.target) throw new Error('target is required');
      const previousDiagnostics = new Set(this.diagnostics);
      const previousTools = new Set([...this.mounts].flatMap(mount => mount.tools));
      const previousBundles = await manager.listBundles();
      const previousPackages = new Set(Object.keys(readProfileManifest('nano', this.dir).dependencies ?? {}));
      this.changing = true;
      let result: ChangeResult;
      const cancel = () => { void manager.cancelInstall(requestId); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        if (args.action === 'install_bundle') {
          const local = await this.localSource(args.target);
          signal.throwIfAborted();
          const localName = local && readProfileManifest('nano', local).name;
          const prior = previousBundles.find(bundle => bundle.name === localName || bundle.name === args.target);
          // An unchanged path dependency needs its name for the native manager to identify a reinstall.
          const spec = local ? `${localName}@${args.target.startsWith('file:') ? 'file:' : 'link:'}${local}` : args.target;
          result = await manager.installBundle(spec, { enabled: args.enabled ?? (prior?.installed ? prior.enabled : undefined), approvedBuilds: args.approvedBuilds, registry: args.registry, requestId });
          // Package specs can include aliases or versions. The native result owns their resolved name.
          if (!result.error && args.enabled === undefined && result.bundle && previousBundles.some(bundle => bundle.name === result.bundle && bundle.installed && !bundle.enabled)) {
            const restored = await manager.setBundleEnabled(result.bundle, false);
            if (restored.error) return restored;
            result = {...result, enabled: false};
          }
        } else {
          const selected = (await manager.listBundles()).find(bundle => bundle.name === args.target && (bundle.installed || bundle.name === agentContextBundle));
          if (!selected) throw new Error('Bundle is not installed for this Agent');
          if (args.action === 'remove_bundle' && !selected.removable) throw new Error('Shipped bundle cannot be removed; disable it instead');
          if (args.action === 'set_bundle') {
            if (args.enabled === undefined) throw new Error('enabled is required');
            result = await manager.setBundleEnabled(args.target, args.enabled);
          } else {
            result = await manager.setBundleEnabled(args.target, false);
            if (result.error) return result;
            await this.host.hmr.runExclusive(() => this.refresh());
            result = await manager.removeBundle(args.target);
          }
        }
        signal.throwIfAborted();
        if (result.error || result.application === 'cancelled') return result;
        // Native manager owns no execution tree. Only this scoped activation can report that a tool is actually live.
        if (args.action === 'install_bundle' && result.application === 'restart-required'
          && result.bundle && previousPackages.has(result.bundle)) {
          for (const mount of this.mounts) this.changed(mount.config.agentId, true);
          return result;
        }
        const resolvedBundle = result.bundle ?? args.target;
        if (args.action === 'remove_bundle' || (args.action === 'set_bundle' && args.enabled === false)) {
          for (const [tool, owner] of this.toolOwners) if (owner === resolvedBundle) this.toolOwners.delete(tool);
        }
        await this.host.hmr.runExclusive(() => this.refresh());
        if (args.action === 'install_bundle' || (args.action === 'set_bundle' && args.enabled === true)) {
          let added = false;
          for (const mount of this.mounts) {
            for (const tool of mount.tools) {
              if (!previousTools.has(tool) && !contextTools.has(tool)) {
                this.toolOwners.set(tool, resolvedBundle);
                added = true;
              }
            }
          }
          if (added) for (const mount of this.mounts) await this.assignToolMetadata(mount);
        }
        await this.saveToolOwners();
        // Publish catalog invalidation only after mount.tools and attribution metadata reflect the settled runtime.
        for (const mount of this.mounts) this.changed(mount.config.agentId, true);
        const target = (await manager.listBundles()).find(bundle => bundle.name === (result.bundle ?? args.target));
        const failures = this.diagnostics.filter(diagnostic => !previousDiagnostics.has(diagnostic)
          || args.action !== 'remove_bundle' && args.enabled !== false && target?.rows.some(row => diagnostic.startsWith(`${row.rowId} (`)));
        return { ...result, profileDir: this.dir, application: failures.length ? 'failed' : 'applied', warnings: this.diagnostics,
          ...(failures.length ? { error: { code: 'activation-failed', diagnostic: failures.join('\n') } } : {}),
          tools: [...new Set([...this.mounts].flatMap(mount => mount.tools))] };
      } finally { signal.removeEventListener('abort', cancel); this.changing = false; }
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.chain.catch(() => {});
    for (const dispose of this.watches) await dispose();
    for (const mount of this.mounts) {
      const fibers = [...mount.tree.entries()].flatMap(entry => entry.fiber ? [entry.fiber] : []);
      await mount.tree.root.update([]);
      await Promise.all(fibers.map(fiber => fiber.inertia));
    }
    await this.managerRoot.fiber.dispose();
  }
}
