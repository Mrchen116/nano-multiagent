import {attachChildRole, globalWorkRole, isOrdinaryChild, trackForkCreation} from './child-role.js';
import * as PersonalTools from './personal-security.js';
import { assertPersonalConfiguration } from './personal-security.js';
import { realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import type { ProfilePnpmInvocation } from '@deepseek-ai/dsh-app-boot';
import { Context, Service } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import * as Skills from './capabilities.js';
import { MAIN_AGENT_EXCLUSIVE_TOOLS, ToolSelection } from './capabilities.js';
import { isDiagnosticPromptAssembly } from './prompt-assembly.js';
import { contextTools } from './agent-context.js';
import { mountExtensions } from './extensions.js';
import * as GlobalMode from './global-mode.js';
import * as ContextOrder from './context-order.js';
import { defaultWorkerRuntimeFor, type WorkerRuntime } from '@nano/product-contracts';
import { effectiveAllowedRuntimes } from './local-workers/policy.js';
import * as TaskGraphs from './features/task-graphs.js';
import * as Heartbeat from './features/heartbeat.js';
import * as IntelligentUI from './features/intelligent-ui.js';
import * as MemoryCuration from './features/memory-curation.js';
import * as SkillCreation from './features/skill-creation.js';
import * as Cron from './features/cron.js';
import type { AgentConfiguration } from './index.js';
import { WorkspaceExtensions, type CatalogToolSchema, type PluginCommand, type WorkspaceToolMetadata } from './workspace-tools.js';
import { registerHandoffTool } from './harness-handoff.js';
import { registerCredentialAndMcpTools } from './credentials/tools.js';

type Fiber = ReturnType<Context['plugin']>;
interface PresetScope { agentId: string; ctx: Context; features: Map<string, Fiber> }
interface AgentScope { agent: Agent; isWorkWorker: boolean; config: AgentConfiguration; workspace?: string; skills?: Fiber; delegation?: Fiber; disposeThreadTools?: () => void }
declare module '@deepseek-ai/cordis' { interface Context { nanoConfiguration: ConfigurationScopes } }

/** Keeps inherited tool contributions filterable and history configuration Agent-local. */
export class ConfigurationScopes extends Service {
  static inject = ['tools', 'hmr'];
  private readonly maintenance = new Map<string, Promise<void>>();
  private readonly presets = new Set<PresetScope>();
  private readonly presetReadiness = new Map<string, Set<Promise<void>>>();
  private readonly agents = new Map<Agent, AgentScope>();
  private readonly tools: ToolSelection;
  private readonly sharedExtensions = new Map<string, Promise<void>>();
  private readonly mountedGlobalExtensions = new Set<string>();
  private readonly globalPluginTools = new Set<string>();
  private readonly globalPluginToolSchemas = new Map<string, CatalogToolSchema>();
  private readonly mountedAgentExtensions = new Map<string, Set<string>>();
  private readonly agentDeclarativeTools = new Map<string, Set<string>>();
  private readonly agentDeclarativeToolSchemas = new Map<string, Map<string, Map<string, CatalogToolSchema>>>();
  private readonly host: Context;
  private readonly extensions: WorkspaceExtensions;
  readonly configurations: Map<string, AgentConfiguration>;
  private readonly beforeOwnerPlugin?: () => Promise<void>;
  private readonly directContextOverride?: (agentId: string) => { contextBundleEnabled: boolean } | undefined;
  constructor(ctx: Context, options: {configurations: Map<string, AgentConfiguration>; changed: (agentId: string) => void; beforeOwnerPlugin?: () => Promise<void>; directContextOverride?: (agentId: string) => { contextBundleEnabled: boolean } | undefined}) {
    super(ctx, 'nanoConfiguration'); this.host = ctx; this.configurations = options.configurations;
    trackForkCreation(ctx);
    this.beforeOwnerPlugin = options.beforeOwnerPlugin;
    this.directContextOverride = options.directContextOverride;
    this.extensions = new WorkspaceExtensions(ctx, (id, catalogChanged) => {this.tools.update(id); if (catalogChanged) options.changed(id);}, this.beforeOwnerPlugin);
    this.tools = new ToolSelection(
      ctx,
      config => this.extensions.tools(config.agentId),
      config => this.extensions.toolMetadata(config.agentId),
      config => this.host.get('nanoDynamicMcp')?.toolNamesForAgent(config.agentId) ?? [],
    );
  }
  /** Configure the trusted Node package invocation before any workspace is mounted.
   *
   * Args:
   *   invocation: Application-owned package command, or the native source default.
   */
  packageManager(invocation?: ProfilePnpmInvocation) { this.extensions.packageManager = invocation; }
  forAgent(agent: Agent) { return this.agents.get(agent)?.config; }
  /** Advance metadata without replacing a historical branch's distinct execution choices.
   *
   * Args:
   *   next: Current requested configuration.
   * Returns:
   *   Whether every live/template scope already has the requested execution settings.
   */
  applyRevisionOnly(next: AgentConfiguration): boolean {
    const configs = [...this.allConfigurations()].filter(config => config.agentId === next.agentId);
    const { revision: _, collaborationScope, ...execution } = next;
    if (!configs.length || configs.some(({ revision: _revision, collaborationScope: _scope, ...current }) => !isDeepStrictEqual(current, execution))) return false;
    for (const config of configs) { config.revision = next.revision; config.collaborationScope = collaborationScope; }
    return true;
  }
  /** Apply pure approval/runtimeMode changes without waiting for idle or disposing skills.
   *
   * Args:
   *   next: Current requested configuration.
   * Returns:
   *   Whether every live/template scope matched except approval/runtimeMode/revision/collaborationScope,
   *   and whether any live scope is currently running a turn.
   */
  applyApprovalOnly(next: AgentConfiguration): { applied: boolean; busy: boolean } {
    const configs = [...this.allConfigurations()].filter(config => config.agentId === next.agentId);
    const { revision: _, collaborationScope, approval: _approval, runtimeMode: _runtimeMode, ...execution } = next;
    if (!configs.length || configs.some(({ revision: _revision, collaborationScope: _scope, approval: _a, runtimeMode: _m, ...current }) => !isDeepStrictEqual(current, execution))) {
      return { applied: false, busy: false };
    }
    for (const config of configs) {
      config.revision = next.revision;
      config.collaborationScope = collaborationScope;
      config.runtimeMode = next.runtimeMode;
      config.approval = next.approval ? { ...next.approval } : undefined;
    }
    const liveScopes = [...this.agents.values()].filter(scope => scope.config.agentId === next.agentId);
    const busy = liveScopes.some(scope => scope.agent.status === 'running');
    if (!busy) {
      const approvalService = this.host.get('nanoApproval');
      for (const scope of liveScopes) {
        approvalService?.syncSessionPreset(scope.agent, scope.config);
      }
    }
    return { applied: true, busy };
  }
  /** Exclude the root being recovered without weakening the idle barrier for other scopes. */
  busyOutsideRoot(agentId:string, root:string):boolean {
    return [...this.agents.values()].some(scope => scope.config.agentId === agentId &&
      scope.agent.id !== root && (scope.agent.status === 'running' || scope.agent.inbox.nextTurn.length > 0 || scope.agent.inbox.nextStep.length > 0));
  }
  async whenIdle(agentId: string) { await Promise.all([...this.agents.values()].filter(scope => scope.config.agentId === agentId).map(scope => scope.agent.whenIdle())); }
  catalog(agent: Agent) { return this.tools.catalog(agent); }
  /** Keep native worker tools outside a root-only selection withdrawal. */
  independentTool(agent: Agent, name: string): boolean {
    const config = this.forAgent(agent); return !!config && this.tools.independentTool(agent, config, name);
  }
  /** Return the resident host Cordis context for read-only resident catalog inspection. */
  hostContext(): Context { return this.host; }
  /** Suppress live Agent restriction refreshes while sampling a read-only catalog template scope. */
  withToolChangeSuppressed<T>(fn: () => Promise<T>): Promise<T> { return this.tools.withToolChangeSuppressed(fn); }
  /** Return whether the given global declarative manifest path has been mounted on this resident host. */
  hasMountedGlobalExtension(path: string): boolean { return this.mountedGlobalExtensions.has(path); }
  /** Return whether the given Agent has mounted the declarative manifest path in this resident host. */
  hasMountedAgentExtension(agentId: string, path: string): boolean { return this.mountedAgentExtensions.get(agentId)?.has(path) === true; }
  /** Return whether the given Agent has an active live workspace plugin mount for `canonicalAgentHome`. */
  hasLiveWorkspaceMount(agentId: string, canonicalAgentHome: string): boolean { return this.extensions.hasLiveMount(agentId, canonicalAgentHome); }
  /** Return live `dsh-agent-context` enabled state for an active mounted Agent, or undefined if unmounted. */
  liveMountContextEnabled(agentId: string, canonicalAgentHome: string): boolean | undefined { return this.extensions.liveMountContextEnabled(agentId, canonicalAgentHome); }
  /** Return globally mounted declarative plugin tool names (used to prevent cross-Agent leakage). */
  globalPluginToolNames(): ReadonlySet<string> { return this.globalPluginTools; }
  /** Return globally mounted declarative plugin tool schemas. */
  globalPluginSchemas(): CatalogToolSchema[] { return [...this.globalPluginToolSchemas.values()]; }
  /** Return active workspace tool names for `(agentId, canonicalAgentHome)`. */
  liveWorkspaceMountTools(agentId: string, canonicalAgentHome: string): string[] {
    return this.extensions.liveMountTools(agentId, canonicalAgentHome);
  }
  /** Return active workspace tool attribution metadata for `(agentId, canonicalAgentHome)`. */
  liveWorkspaceMountToolMetadata(agentId: string, canonicalAgentHome: string): ReadonlyMap<string, WorkspaceToolMetadata> {
    return this.extensions.liveMountToolMetadata(agentId, canonicalAgentHome);
  }
  /** Return `{ name, description }` schemas for active live workspace plugin tools on `(agentId, canonicalAgentHome)`. */
  liveWorkspaceMountToolSchemas(agentId: string, canonicalAgentHome: string): CatalogToolSchema[] {
    return this.extensions.liveMountToolSchemas(agentId, canonicalAgentHome);
  }
  /** Return `{ name, description }` schemas for a specific live declarative extension manifest on `agentId`. */
  liveAgentExtensionToolSchemas(agentId: string, manifestPath: string): CatalogToolSchema[] {
    return [...(this.agentDeclarativeToolSchemas.get(agentId)?.get(manifestPath)?.values() ?? [])];
  }
  /** Apply owner plugin changes only while this Agent's sessions are reserved idle. */
  managePlugins(config: AgentConfiguration, command: PluginCommand) {
    return this.extensions.manage(config, command, (agentId, job) => this.maintain(agentId, job));
  }
  /** Release per-Agent workspace plugin watchers and mounts before Agent Home removal. */
  disposeAgent(agentId: string, agentHome?: string): Promise<void> {
    return this.extensions.disposeAgent(agentId, agentHome);
  }
  /** Return active custom plugin tool names (Agent-private + Node-shared), excluding built-in contextTools. */
  pluginToolsForAgent(agentId: string): ReadonlySet<string> {
    return new Set([
      ...this.extensions.pluginTools(agentId),
      ...(this.agentDeclarativeTools.get(agentId) ?? []),
      ...this.globalPluginTools,
    ]);
  }
  /** Resolve the exact plugin tool names exportable to external CLI workers over nano-tools MCP. */
  exportedPluginTools(agentId: string, config: AgentConfiguration, allToolNames: string[]): string[] {
    const candidates = this.pluginToolsForAgent(agentId);
    if (!candidates.size) return [];
    const selected = new Set(this.tools.selection(config, allToolNames));
    const defaults = this.tools.defaults();
    return [...candidates]
      .filter(name =>
        selected.has(name)
        && !contextTools.has(name)
        && !defaults.has(name)
        && !MAIN_AGENT_EXCLUSIVE_TOOLS.has(name)
        && !name.startsWith('mcp__'),
      )
      .sort();
  }
  /** Refresh tool restrictions for all live scopes belonging to an Agent (e.g. after seat or thread-binding changes). */
  refreshTools(agentId: string, bindingWorkerId?: string): void {
    if (bindingWorkerId) {
      for (const scope of this.agents.values()) {
        if (scope.agent.id !== bindingWorkerId || scope.config.agentId !== agentId) continue;
        if (globalWorkRole(scope.agent, scope.config) === 'worker' && this.host.nanoWorkers.isThreadDelegated(scope.agent.id)) {
          scope.disposeThreadTools ??= GlobalMode.registerThreadTools(scope.agent.ctx);
        } else {
          scope.disposeThreadTools?.();
          scope.disposeThreadTools = undefined;
        }
      }
    }
    this.tools.update(agentId);
  }
  private async maintain(agentId: string, job: () => Promise<void>): Promise<void> {
    const agents = () => [...this.agents.values()].filter(scope => scope.config.agentId === agentId).map(scope => scope.agent);
    for (;;) {
      await Promise.all(agents().map(agent => agent.whenIdle()));
      let release!: () => void;
      const released = new Promise<void>(resolve => {release = resolve;});
      const tasks: Promise<unknown>[] = [];
      this.maintenance.set(agentId, released);
      let reserved = true;
      // No await between the fresh snapshot and all native idle reservations.
      try { for (const agent of agents()) tasks.push(agent.runMaintenance(() => released)); }
      catch { reserved = false; }
      try { if (reserved) {await job(); return;} }
      finally { this.maintenance.delete(agentId); release(); await Promise.allSettled(tasks); }
    }
  }
  /** Project the callable selection, including authorized workspace installations. */
  selection(config: AgentConfiguration, names: string[]) { return this.tools.selection(config, names); }
  private allConfigurations() { return new Set([...this.configurations.values(), ...[...this.agents.values()].map(scope => scope.config)]); }
  private config(agentId: string) {
    const config = [...this.configurations.values()].find(config => config.agentId === agentId);
    if (!config) throw new Error(`Missing configuration for ${agentId}`);
    return config;
  }
  /** Called while the native preset generation is assembled, above Agent restrictions. */
  attach(ctx: Context, agentId: string): Promise<void> {
    const pending = this.presetReadiness.get(agentId) ?? new Set<Promise<void>>();
    this.presetReadiness.set(agentId, pending);
    const ready = this.attachPreset(ctx, agentId);
    pending.add(ready);
    ctx.effect(() => () => { pending.delete(ready); if (!pending.size) this.presetReadiness.delete(agentId); });
    return ready;
  }
  /** Await Nano's asynchronous workspace composition before projecting a cold preset. */
  async ready(agentId: string): Promise<void> { await Promise.all(this.presetReadiness.get(agentId) ?? []); }
  private async attachPreset(ctx: Context, agentId: string): Promise<void> {
    const config = this.config(agentId);
    this.tools.captureDefaults();
    assertPersonalConfiguration(config);
    if (config.extensions?.global) {
      const path = config.extensions.global;
      if (!this.sharedExtensions.has(path)) {
        const before = new Set(this.host.tools.getAll().map(tool => tool.name));
        const mounting = mountExtensions(this.host, path, this.beforeOwnerPlugin).then(() => {
          for (const tool of this.host.tools.getAll()) {
            if (!before.has(tool.name)) {
              this.globalPluginTools.add(tool.name);
              this.globalPluginToolSchemas.set(tool.name, { name: tool.name, description: tool.description ?? '', ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}) });
            }
          }
          this.mountedGlobalExtensions.add(path);
        });
        this.sharedExtensions.set(path, mounting);
      }
      await this.sharedExtensions.get(path);
    }
    const agentManifest = config.extensions?.agent ?? config.extensions?.workspace;
    if (agentManifest) {
      const before = new Set(ctx.tools.getAll(scopeOf(ctx)).map(tool => tool.name));
      await mountExtensions(ctx, agentManifest, this.beforeOwnerPlugin);
      const mountedPaths = this.mountedAgentExtensions.get(agentId) ?? new Set<string>();
      mountedPaths.add(agentManifest);
      this.mountedAgentExtensions.set(agentId, mountedPaths);
      ctx.effect(() => () => {
        const current = this.mountedAgentExtensions.get(agentId);
        if (!current) return;
        current.delete(agentManifest);
        if (!current.size) this.mountedAgentExtensions.delete(agentId);
      });
      const added = new Map<string, CatalogToolSchema>();
      for (const tool of ctx.tools.getAll(scopeOf(ctx))) {
        if (!before.has(tool.name)) added.set(tool.name, { name: tool.name, description: tool.description ?? '', ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}) });
      }
      if (added.size) {
        const existing = this.agentDeclarativeTools.get(agentId) ?? new Set<string>();
        const byManifest = this.agentDeclarativeToolSchemas.get(agentId) ?? new Map<string, Map<string, CatalogToolSchema>>();
        const existingSchemas = byManifest.get(agentManifest) ?? new Map<string, CatalogToolSchema>();
        for (const [name, schema] of added) {
          existing.add(name);
          existingSchemas.set(name, schema);
        }
        byManifest.set(agentManifest, existingSchemas);
        this.agentDeclarativeTools.set(agentId, existing);
        this.agentDeclarativeToolSchemas.set(agentId, byManifest);
        ctx.effect(() => () => {
          const current = this.agentDeclarativeTools.get(agentId);
          const currentByManifest = this.agentDeclarativeToolSchemas.get(agentId);
          const currentSchemas = currentByManifest?.get(agentManifest);
          if (current) {
            for (const name of added.keys()) current.delete(name);
            if (!current.size) this.agentDeclarativeTools.delete(agentId);
          }
          if (currentSchemas) {
            for (const name of added.keys()) currentSchemas.delete(name);
            if (!currentSchemas.size) currentByManifest!.delete(agentManifest);
            if (!currentByManifest!.size) this.agentDeclarativeToolSchemas.delete(agentId);
          }
        });
      }
    }
    const scope: PresetScope = { agentId, ctx, features: new Map() };
    this.presets.add(scope); ctx.effect(() => () => { this.presets.delete(scope); });
    // Product chat tools must not be inherited through the shared Global preset.
    if (config.mode !== 'global') await ctx.plugin(GlobalMode, { mode: config.mode, personal: !!config.personal }).await();
    await ctx.inject(['tools', 'nanoProduct', 'nanoKnowledge', 'skills'], child => {
      TaskGraphs.registerTool(child, agent => this.forAgent(agent)); MemoryCuration.registerTool(child); SkillCreation.registerTool(child); child.nanoKnowledge.documents.registerTool(child);
    }).await();
    await ctx.plugin(Cron, { agentId }).await();
    this.host.nanoComputer.register(ctx);
    await this.features(scope);
    await this.extensions.attach(ctx, config, this.directContextOverride?.(agentId));
    if (this.host.get('nanoCredentials') && this.host.get('nanoDynamicMcp')) {
      registerCredentialAndMcpTools(ctx, agent => this.forAgent(agent));
      if (!process.env.NANO_CONFIGURATION_INSPECTION_ID) {
        await this.host.get('nanoDynamicMcp')!.attachPreset(agentId, ctx, config.workspace ?? process.cwd());
      }
    }
    if (config.personal) await ctx.plugin(PersonalTools, config).await();
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const assembly = await next(); const agent = context.agent ?? context.scope as Agent | undefined;
      const selected = agent && this.forAgent(agent); if (!selected) return assembly;
      const disabled = new Set<string>();
      if (globalWorkRole(agent, selected) === 'subagent') {
        // A nested native worker receives its assignment, not Nano's product identity or business duties.
        for (const section of [...assembly.sections, ...assembly.contexts]) if (section.name.startsWith('nano-')) disabled.add(section.name);
      }
      if (isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, selected))) {
        // Dynamic MCP servers mount on PresetScope; strip `mcp:*` server instructions from subagents/workers
        // because they never receive dynamic `mcp__*` tools.
        for (const section of [...assembly.sections, ...assembly.contexts]) {
          if (section.name.startsWith('mcp:')) disabled.add(section.name);
        }
      }
      for (const [feature, section] of [['intelligent_ui', 'nano-interactive-replies'], ['task_graph', 'nano-task-graphs'], ['memory_curation', 'nano-memory']] as const) if (selected.features?.[feature] === false) disabled.add(section);
      if (!this.extensions.tools(selected.agentId).some(name => contextTools.has(name))) disabled.add('context:agent-context');
      if (!selected.features?.cron_scheduling) disabled.add('nano-cron');
      if (!selected.features?.heartbeat) disabled.add('nano-heartbeat');
      if (!this.tools.selection(selected, Skills.goalTools).length) disabled.add('tool:goal');
      // DSH keeps previously admitted instructions when a section is omitted.
      // Explicit retirements also work after a restart and are ignored unless previously admitted.
      assembly.sections = assembly.sections.filter(section => !disabled.has(section.name));
      if (!isDiagnosticPromptAssembly()) {
        for (const name of disabled) {
          assembly.sections.push({ name, order: 0, retire: true, interpolate: false,
            text: `The earlier instructions from ${name} no longer apply.` });
        }
      }
      assembly.contexts = assembly.contexts.filter(section => !disabled.has(section.name));
      return assembly;
    }, { prepend: true });
  }
  async attachAgent(agent: Agent, config: AgentConfiguration, isWorkWorker: boolean): Promise<void> {
    attachChildRole(agent, config);
    if (agent.session.header.origin === 'subagent' && agent.session.header.cwd) {
      const currentWd = this.host.get('workingDirectory')?.get(agent.session);
      if (currentWd && currentWd !== agent.session.header.cwd) {
        const headerReal = await realpath(agent.session.header.cwd).catch(() => undefined);
        if (headerReal === currentWd) {
          for (const msg of [...agent.inbox.nextTurn, ...agent.inbox.nextStep]) {
            if ((msg.source as { kind?: string }).kind === 'working-directory') agent.inbox.remove(msg.id);
          }
        }
      }
    }
    const role = globalWorkRole(agent, config);
    const internal = isOrdinaryChild(agent) || role === 'worker-fork';
    const workspace = config.workspace ? await realpath(config.workspace) : undefined;
    while (this.maintenance.has(config.agentId)) await this.maintenance.get(config.agentId);
    const scope: AgentScope = { agent, config, workspace, isWorkWorker }; this.agents.set(agent, scope);
    agent.ctx.effect(() => () => { this.agents.delete(agent); });
    if (role !== 'subagent') agent.ctx.systemPrompt.section({ name: 'nano-product-identity', order: 5, interpolate: false, text: () => {
      const name = JSON.stringify(scope.config.displayName ?? scope.config.agentId);
      const id = JSON.stringify(scope.config.agentId);
      if (internal) return `You are an internal subagent of this product Agent:\nAgent name: ${name}\nAgent ID: ${id}`;
      const paAnchor = scope.config.personal
        ? 'You are the personal assistant exclusively serving your owner (identified by sender.is_owner=true).\n'
        : '';
      const identity = `${paAnchor}Product: Crewden\nYour Agent name: ${name}\nYour Agent ID: ${id}`;
      const node = scope.config.executionNode;
      if (!node) return identity;
      const nodeName = node.name && node.name !== node.id ? `, name=${JSON.stringify(node.name)}` : '';
      return `${identity}\nExecution node: id=${JSON.stringify(node.id)}${nodeName}
Other Agents in Crewden IM may run on different nodes. A local path shared by another Agent belongs to the environment where the file was produced. Use the latest group info when you need to check where that Agent runs now. If the node differs, the file's origin is unclear, or a local read fails, ask for an attachment in the conversation or a link you can access. When sharing local images or files with peers who may run on another node, attach images via send_message(local_images) or files via send_message(local_files) instead of sending only a local path, and use download_attachment(attachment_id) to retrieve received attachments locally. Verify file access before working from a path known to be local.`;
    } });
    for (const preset of this.presets) if (preset.agentId === config.agentId) await this.features(preset);
    scope.skills = agent.ctx.plugin(Skills, {config, isWorkWorker, isInternalChild: internal}); await scope.skills.await();
    const agentSkillsRoot = config.skillRoots?.find(root => root.source === 'agent')?.path;
    if (!internal && !isWorkWorker && agentSkillsRoot && config.sharedToolsRoot) {
      // Static per-Agent ecosystem paths; never injected into workers, Dreaming, or fresh previews.
      agent.ctx.systemPrompt.context({
        name: 'nano-agent-paths',
        order: 195,
        interpolate: false,
        text: () => {
          const skillsDir = scope.config.skillRoots?.find(root => root.source === 'agent')?.path;
          const toolsDir = scope.config.sharedToolsRoot;
          if (!skillsDir || !toolsDir) return '';
          return `Agent private skills directory: ${skillsDir}\nShared ecosystem tools directory: ${toolsDir}`;
        },
      });
    }
    const isThreadWorker = role === 'worker' && this.host.get('nanoWorkers')?.isThreadDelegated(agent.id) === true;
    if (internal && role !== 'subagent') {
      scope.disposeThreadTools = GlobalMode.registerChildGuidance(
        agent.ctx,
        config.mode !== 'global',
        role === 'worker' || role === 'worker-fork',
        this.host.tools.get('send_message'),
        isThreadWorker,
        config.features?.intelligent_ui !== false,
        Boolean(config.personal),
      );
    }
    else if (!internal && config.mode === 'global') {
      if (config.executionMode !== 'native') await this.mountDelegation(scope);
      await agent.ctx.plugin(GlobalMode,{mode:config.mode,executionMode:config.executionMode,personal:!!config.personal,proactiveCare:Skills.allowsProactiveCareSkill(config, false)}).await();
    }
    if (config.personal && !internal) await agent.ctx.inject(['tools', 'nanoProduct'], child => GlobalMode.registerUserMessage(child)).await();
    // Explicit root forks retain the parent's wire prefix but never its product identity.
    if (!internal && !isWorkWorker) await agent.ctx.inject(['tools', 'nanoProduct'], registerHandoffTool).await();
    this.tools.attach(agent, config, isWorkWorker);
    await agent.ctx.plugin(ContextOrder).await();
  }
  private async mountDelegation(scope: AgentScope) {
    if (scope.delegation) return;
    const { config, agent } = scope;
    scope.delegation = agent.ctx.plugin(GlobalMode.delegation, {
      workerRuntime: config.workerRuntime,
      getConfig: () => scope.config,
    });
    await scope.delegation.await();
  }
  async setFeatures(agentId: string, features: Record<string, boolean>): Promise<void> {
    for (const config of this.allConfigurations()) if (config.agentId === agentId) config.features = { ...features };
    for (const scope of this.presets) if (scope.agentId === agentId) await this.features(scope);
    this.tools.update(agentId);
  }
  /** Withdraw choices now; additions and the rest of the configuration wait for idle. */
  async restrictSelection(next: AgentConfiguration): Promise<void> {
    if (!next.toolAllowlist?.includes('computer_use')) this.host.nanoComputer.revokeAgent(next.agentId);
    const restrictedFeatures = Object.entries(next.features ?? {}).filter(([, enabled]) => enabled === false);
    for (const config of this.allConfigurations()) if (config.agentId === next.agentId) {
      if (restrictedFeatures.length) config.features = { ...(config.features ?? {}), ...Object.fromEntries(restrictedFeatures) };
      if (next.toolAllowlist !== undefined) config.toolAllowlist = this.tools.selection(config, next.toolAllowlist);
      if (next.skillSelection) {
        config.skillSelection = { mode: 'explicit_denylist', names: [...new Set([...(config.skillSelection?.names ?? []), ...next.skillSelection.names])] };
      }
      if (next.workerRuntimes !== undefined) config.workerRuntimes = [...next.workerRuntimes];
      if (next.workerPolicy !== undefined) config.workerPolicy = next.workerPolicy;
      if (next.workerRuntime !== undefined) config.workerRuntime = next.workerRuntime;
      Skills.invalidateSkills(config);
    }
    for (const scope of this.agents.values()) if (scope.delegation && scope.config.agentId === next.agentId)
      await this.mountDelegation(scope);
    this.tools.update(next.agentId);
  }
  async setConfiguration(next: AgentConfiguration): Promise<void> {
    for (const config of this.allConfigurations()) if (config.agentId === next.agentId) {
      for (const key of Object.keys(config)) delete (config as unknown as Record<string, unknown>)[key];
      Object.assign(config, next);
    }
    const approvalService = this.host.get('nanoApproval');
    for (const scope of this.agents.values()) if (scope.config.agentId === next.agentId) {
      approvalService?.syncSessionPreset(scope.agent, scope.config);
      if (scope.delegation) await this.mountDelegation(scope);
      const isInternalChild = isOrdinaryChild(scope.agent) || globalWorkRole(scope.agent, scope.config) === 'worker-fork';
      await scope.skills?.dispose(); scope.skills = scope.agent.ctx.plugin(Skills, {config: scope.config, isWorkWorker: scope.isWorkWorker, isInternalChild}); await scope.skills.await();
    }
    await this.setFeatures(next.agentId, next.features ?? {});
  }
  /** Hot-update node-enabled worker runtimes across all cached and live Agent scopes without restarting sessions. */
  async updateNodeWorkerRuntimes(workerRuntimes: readonly WorkerRuntime[]): Promise<void> {
    const nextList = [...workerRuntimes];
    const nextDefault = defaultWorkerRuntimeFor(nextList);
    for (const config of this.allConfigurations()) {
      config.workerRuntimes = [...nextList];
      config.workerRuntime = config.workerPolicy?.default_runtime ?? nextDefault;
    }
    for (const scope of this.agents.values()) {
      if (scope.delegation) await this.mountDelegation(scope);
    }
  }
  /** Hot-update the node approval reviewer model across all cached and live Agent scopes that enable approval. */
  updateApprovalReviewer(reviewer: { provider: string; model: string } | null): void {
    for (const config of this.allConfigurations()) {
      if (!config.approval) continue;
      if (reviewer) {
        config.approval.reviewer = { provider: reviewer.provider, model: reviewer.model };
      } else {
        delete config.approval.reviewer;
      }
    }
  }
  private async features(scope: PresetScope) {
    // Historical branches may retain a Feature disabled in the current template.
    // The native Agent restriction and prompt view still apply its exact choices.
    const configs = [...this.allConfigurations()].filter(config => config.agentId === scope.agentId);
    for (const [key, plugin] of [['intelligent_ui', IntelligentUI], ['memory_curation', MemoryCuration], ['skill_creation', SkillCreation], ['task_graph', TaskGraphs], ['heartbeat', Heartbeat]] as const) {
      const enabled = configs.some(config => key === 'skill_creation' ? true : key === 'memory_curation' ? config.knowledge?.memoryMode === 'legacy' : key === 'heartbeat' ? config.features?.[key] === true : config.features?.[key] !== false);
      const existing = scope.features.get(key);
      if (!enabled && existing) { await existing.dispose(); scope.features.delete(key); }
      if (enabled && !existing) { const fiber = scope.ctx.plugin(plugin, { agentId: scope.agentId, mode: configs[0]?.mode }); await fiber.await(); scope.features.set(key, fiber); }
    }
  }
}

export const name = 'nano-agent-config';
export const inject = ['nanoConfiguration', 'tools'];
/** Native presets retain the shared capability layer used by Agent restrictions. */
export function apply(ctx: Context, config: { agentId: string }) { return ctx.nanoConfiguration.attach(ctx, config.agentId); }
