import { projectToolSchema } from '@deepseek-ai/dsh-tools';
import type { ScopeKey } from '@deepseek-ai/dsh-scope';
import { mkdirSync } from 'node:fs';
import {globalWorkRole, isOrdinaryChild} from './child-role.js';
import {normalizeSkillDenylist} from '@nano/product-contracts';
import {definitionsForRole, effectiveFeatures, effectiveSelectedTools, fixedTools, isComputerUseSkillActive} from '@nano/product-contracts/capabilities';
import { freezeMessage, MessageId, type UserMessage } from '@deepseek-ai/dsh-llm';
import { isUserInvocable, renderSkillContent } from '@deepseek-ai/dsh-skill';
import type {} from '@deepseek-ai/dsh-tool-skill';
import type {} from './policy/approval.js';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem';
import type { SkillCandidate, SkillProviderControl } from '@deepseek-ai/dsh-skill';
import type { AgentConfiguration } from './index.js';
import { contextTools } from './agent-context.js';
import { isHumanSource } from './input-source.js';
import type { WorkspaceToolMetadata } from './workspace-tools.js';

export const goalTools = ['create_goal', 'get_goal', 'update_goal'];
export const cordisInspectTools = ['cordis_inspect_list', 'cordis_inspect_query'] as const;
export const THREAD_WORKER_TOOL_NAMES = ['thread_read', 'thread_reply', 'parent_report', 'thread_handback'] as const;
/** Tools strictly reserved for the main Agent and never exposed to external CLI or DSH workers via plugin bridges. */
export const MAIN_AGENT_EXCLUSIVE_TOOLS: ReadonlySet<string> = new Set([
  'inbox', 'conversations', 'read_messages', 'search_messages', 'threads', 'download_attachment',
  'send_message', 'send_user_message',
  ...THREAD_WORKER_TOOL_NAMES,
  'memory', 'memory_maintenance',
  'crewden', 'agent_creation', 'agent_management', 'node_management', 'events', 'propose_event_source', 'plugin_manager', 'workflow',
  'external_credential', 'dynamic_mcp',
  ...cordisInspectTools,
  'delegate_worker', 'read_worker', 'read_handoff', 'personal_sources',
  'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit',
  'task_graph', 'computer_use', 'run_code',
]);
const cordisInspectSet = new Set<string>(cordisInspectTools);
const defaultOff = ['computer_use', ...goalTools, 'subagent_fork', 'exit_plan_mode'];
const userEntryTools = new Set(['ask_user_question', 'present', 'enter_plan_mode', 'exit_plan_mode', 'plugin_manager', 'workflow', ...cordisInspectTools]);

/** Keep conditional tools selectable before plan entry or search provider activation. */
export function catalogTools(ctx: Context, scope: ScopeKey | undefined) {
  const registered = [...ctx.tools.getAll(scope)];
  for (const name of ['web_search', 'exit_plan_mode']) {
    const tool = ctx.tools.get(name);
    if (tool && !registered.some(entry => entry.name === name)) registered.push(tool);
  }
  return registered;
}

function allowsCordisInspect(config: AgentConfiguration, agent?: Agent): boolean {
  if (!config.workspace) return false;
  if (agent && (isOrdinaryChild(agent) || globalWorkRole(agent, config))) return false;
  return true;
}

/** Check whether the builtin nano-event-source-development Skill is active for a root Global session. */
export function allowsEventSourceDevSkill(config: AgentConfiguration, isInternalOrWorker = false): boolean {
  if (isInternalOrWorker || config.mode !== 'global') return false;
  return !config.skillSelection?.names.includes('nano-event-source-development');
}

/** Check whether the builtin nano-proactive-care Skill is active for a root Global session. */
export function allowsProactiveCareSkill(config: AgentConfiguration, isInternalOrWorker = false): boolean {
  if (isInternalOrWorker || config.mode !== 'global') return false;
  const eff = effectiveFeatures(config.features, definitionsForRole(Boolean(config.personal), undefined, 'global'), {
    tool_allowlist: config.toolAllowlist,
  });
  if (eff.proactive_planning !== true || eff.task_graph === false || (config.toolAllowlist && !config.toolAllowlist.includes('task_graph'))) {
    return false;
  }
  return !config.skillSelection?.names.includes('nano-proactive-care');
}

/** Check whether the builtin nano-computer-use Skill is active under the computer_use Feature gate. */
export function allowsComputerUseSkill(config: AgentConfiguration | undefined): boolean {
  if (!config) return false;
  return isComputerUseSkillActive(
    {
      features: config.features,
      tool_allowlist: config.toolAllowlist,
      skills: config.skillSelection?.names,
      skills_selection_mode: config.skillSelection?.mode,
      work_mode: config.mode,
      personal_agent: config.personal,
    },
    definitionsForRole(Boolean(config.personal), undefined, config.mode === 'global' ? 'global' : 'single_thread'),
  );
}

/** Filters the native callable view after preset contributions are assembled. */
export class ToolSelection {
  private readonly agents = new Map<Agent, { config: AgentConfiguration; isWorkWorker: boolean; dispose?: () => void }>();
  private changing = false;
  private suppressCount = 0;
  private nativeDefaults?: Set<string>;
  constructor(
    private readonly ctx: Context,
    private readonly installed: (config: AgentConfiguration) => string[] = () => [],
    private readonly installedMetadata: (config: AgentConfiguration) => ReadonlyMap<string, WorkspaceToolMetadata> = () => new Map(),
    private readonly dynamicMcpTools: (config: AgentConfiguration) => string[] = () => [],
  ) {
    ctx.on('tools/change', () => {
      if (this.changing || this.suppressCount > 0) return;
      this.changing = true;
      try { for (const [agent, state] of this.agents) this.refresh(agent, state); }
      finally { this.changing = false; }
    });
  }
  /** Suppress live Agent restriction refreshes while sampling an isolated catalog template scope. */
  async withToolChangeSuppressed<T>(fn: () => Promise<T>): Promise<T> {
    this.suppressCount += 1;
    try { return await fn(); }
    finally { this.suppressCount -= 1; }
  }
  /** Snapshot the loaded runtime before Nano mounts product or workspace contributions. */
  captureDefaults(): void { this.nativeDefaults ??= new Set(this.ctx.tools.getAll().map(tool => tool.name)); }
  /** Return the captured native default tool names (excluding product and plugin additions). */
  defaults(): ReadonlySet<string> { return this.nativeDefaults ?? new Set(); }
  /** Whether a Global child tool remains available independently of root selection. */
  independentTool(agent: Agent, config: AgentConfiguration, name: string): boolean {
    if (name.startsWith('mcp__') || name === 'external_credential' || name === 'dynamic_mcp') return false;
    return !!globalWorkRole(agent, config) && !!this.nativeDefaults?.has(name) && !goalTools.includes(name) && !userEntryTools.has(name);
  }
  /** Resolve the same configured and workspace-installed collection for dispatch and selection previews. */
  selection(config: AgentConfiguration, names: string[], agent?: Agent): string[] {
    const allow = config.toolAllowlist;
    const inspectAllowed = allowsCordisInspect(config, agent);
    const isChildOrWorker = Boolean(agent && (isOrdinaryChild(agent) || globalWorkRole(agent, config)));
    const dynamicMcp = isChildOrWorker ? [] : this.dynamicMcpTools(config);
    if (allow === undefined) return names.filter(name => {
      if (isChildOrWorker && (name.startsWith('mcp__') || name === 'external_credential' || name === 'dynamic_mcp')) return false;
      return cordisInspectSet.has(name) ? inspectAllowed : (agent && this.independentTool(agent, config, name) || !defaultOff.includes(name));
    });
    const effectiveAllow = effectiveSelectedTools({ features: config.features, tool_allowlist: allow, work_mode: config.mode, personal_agent: config.personal }, { tools: names });
    const installed = allow.includes('plugin_manager') ? this.installed(config) : [];
    const selected = new Set([...effectiveAllow, ...installed, ...dynamicMcp, ...contextTools]);
    return names.filter(name => {
      if (isChildOrWorker && (name.startsWith('mcp__') || name === 'external_credential' || name === 'dynamic_mcp')) return false;
      return cordisInspectSet.has(name) ? (inspectAllowed && selected.has(name)) : (selected.has(name) || agent && this.independentTool(agent, config, name));
    });
  }
  attach(agent: Agent, config: AgentConfiguration, isWorkWorker: boolean) {
    const state = { config, isWorkWorker }; this.agents.set(agent, state);
    agent.ctx.effect(() => () => { this.agents.delete(agent); });
    this.update(config.agentId);
  }
  catalog(agent: Agent) {
    const state = this.agents.get(agent)!;
    this.changing = true;
    try {
      state.dispose?.(); state.dispose = undefined;
      const inspectAllowed = allowsCordisInspect(state.config, agent);
      const schemas = catalogTools(agent.ctx, agent).filter(tool => inspectAllowed || !cordisInspectSet.has(tool.name))
        .map(tool => projectToolSchema(tool, true));
      const installed = new Set(this.installed(state.config));
      const metadata = this.installedMetadata(state.config);
      const selected = new Set(this.selection(state.config, schemas.map(tool => tool.name), agent));
      return schemas.map(tool => {
        if (!installed.has(tool.name)) return tool;
        const owner = metadata.get(tool.name);
        return {
          ...tool,
          source_group: 'workspace' as const,
          enabled: selected.has(tool.name),
          ...(owner ? { plugin_bundle: owner.plugin_bundle, plugin_title: owner.plugin_title } : {}),
        };
      });
    }
    finally { this.refresh(agent, state); this.changing = false; }
  }
  update(agentId: string) {
    this.changing = true;
    try { for (const [agent, state] of this.agents) if (state.config.agentId === agentId) this.refresh(agent, state); }
    finally { this.changing = false; }
  }
  private refresh(agent: Agent, state: { config: AgentConfiguration; isWorkWorker: boolean; dispose?: () => void }) {
    // Provider teardown publishes tools/change while sibling Agent scopes are
    // already unloading; rebuilding their restrictions would register new effects.
    if (agent.ctx.fiber.uid === null) return;
    state.dispose?.(); state.dispose = undefined;
    const workRole = globalWorkRole(agent, state.config);
    const hasWorkerComputerSeat = workRole === 'worker' && this.ctx.get('nanoComputer')?.hasWorkerSeat(agent.id) === true;
    const disabled: string[] = [state.config.knowledge?.memoryMode === 'legacy' ? 'memory_maintenance' : 'memory'];
    if (state.isWorkWorker) disabled.push('memory', 'memory_maintenance');
    if (!allowsCordisInspect(state.config, agent)) disabled.push(...cordisInspectTools);
    if (state.config.toolAllowlist === undefined) disabled.push(...(hasWorkerComputerSeat ? [] : ['computer_use']), ...goalTools, 'exit_plan_mode', ...(!workRole ? ['subagent_fork'] : []));
    // Explicit root forks inherit the root declarations, including its delegation boundary.
    if (state.config.mode === 'global' && state.config.executionMode !== 'native' && (agent.session.header.origin !== 'subagent' ||
      agent.session.header.delegationDepth === 1 && !isOrdinaryChild(agent))) disabled.push('subagent', 'list_agents', 'interrupt_agent');
    if (workRole) disabled.push(...userEntryTools, 'memory', 'memory_maintenance', 'task_graph');
    if (isOrdinaryChild(agent) || workRole) {
      disabled.push(
        ...(hasWorkerComputerSeat ? [] : ['computer_use']),
        'conversations', 'read_messages', 'search_messages', 'threads', 'download_attachment', 'read_worker',
        'personal_sources', 'crewden', 'agent_creation', 'agent_management', 'node_management', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit', 'events', 'propose_event_source',
        'plugin_manager', 'workflow', 'external_credential', 'dynamic_mcp',
        ...this.dynamicMcpTools(state.config),
      );
    }
    if (state.config.toolAllowlist === undefined && !disabled.length) return;
    const known = new Set(catalogTools(agent.ctx, agent).map(tool => tool.name));
    // A program-only root declares run_code. Its callable bindings are still
    // inherited registrations and need exactly the same allowlist as native tools.
    if (known.has('run_code')) {
      const candidates = [...this.ctx.tools.getAll().map(tool => tool.name), ...state.config.toolAllowlist ?? [],
        ...this.installed(state.config), ...this.dynamicMcpTools(state.config)];
      for (const name of candidates) if (agent.ctx.tools.getRegistration(name, agent)) known.add(name);
    }
    // Global root communication is part of the work mode, not an optional selection.
    const fixed = fixedTools(state.config.mode, isOrdinaryChild(agent) || globalWorkRole(agent, state.config) ? 'subagent' : state.config.personal ? 'personal' : 'root', true, 'dsh', state.config.executionMode);
    // Scope-local product & thread-worker tools must be excluded from DSH's global tools.restrict() mask;
    // their lifecycle is owned directly by their scope registrations.
    state.dispose = agent.ctx.tools.restrict({ allow: [...new Set([...this.selection(state.config, [...known], agent), ...fixed])].filter(name => known.has(name) && name !== 'run_code' && name !== 'structured_output' && name !== 'read_handoff' && name !== 'send_user_message' && !(THREAD_WORKER_TOOL_NAMES as readonly string[]).includes(name) && !(state.config.mode === 'global' && ['inbox', 'conversations', 'read_messages', 'search_messages', 'threads', 'download_attachment', 'delegate_worker', 'read_worker', 'events', 'propose_event_source'].includes(name)) && !disabled.includes(name)) });
  }
}

export const name = 'nano-selected-skills';
export const inject = ['skills', 'nanoApproval'];
const providers = new WeakMap<AgentConfiguration, Set<{ native: FileSystemSkillProvider; control: SkillProviderControl; index: number; source: string }>>();
export function invalidateSkills(config: AgentConfiguration) { for (const provider of providers.get(config) ?? []) provider.control.invalidate(); }
function isCatalogSkillVisible(config: AgentConfiguration, name: string, source: string): boolean {
  if (name === 'skill-creator') return false;
  if (name === 'nano-ecosystem' && (source !== 'builtin' || config.mode !== 'global')) return false;
  if (name === 'nano-proactive-care' && (source !== 'builtin' || config.mode !== 'global')) return false;
  if (name === 'nano-event-source-development' && (source !== 'builtin' || config.mode !== 'global')) return false;
  if (name === 'nano-computer-use' && source !== 'builtin') return false;
  if (name === 'conversation-skill-distiller' && config.mode === 'global') return false;
  return true;
}

/** Unselected candidates for settings, using the same native discovery and precedence. */
export async function skillCatalog(config: AgentConfiguration, cwd: string) {
  const found = new Map<string, SkillCandidate>();
  for (const provider of [...(providers.get(config) ?? [])].sort((a, b) => a.index - b.index)) {
    const result = await provider.native.list({ cwd });
    const candidates = (Array.isArray(result) ? result : result.candidates) as SkillCandidate[];
    for (const skill of candidates) {
      if (!isCatalogSkillVisible(config, skill.name, provider.source)) continue;
      if (!found.has(skill.name)) found.set(skill.name, { ...skill, rank: provider.index, source: provider.source });
    }
  }
  return [...found.values()];
}

const noopSkillControl: SkillProviderControl = { invalidate() {}, signal: new AbortController().signal };

/** Discover Skill candidates directly from disk without creating a temporary Agent or file watcher.
 *
 * Args:
 *   ctx: Resident Cordis host context providing DSH filesystem services.
 *   config: Target Agent configuration supplying ordered `skillRoots` and mode.
 *   cwd: Effective workspace directory for relative discovery resolution.
 * Returns:
 *   Deduplicated Skill candidates matching `skillCatalog` precedence and builtin filters.
 */
export async function discoverSkillCatalog(ctx: Context, config: AgentConfiguration, cwd: string): Promise<SkillCandidate[]> {
  const found = new Map<string, SkillCandidate>();
  for (const [index, root] of (config.skillRoots ?? []).entries()) {
    const native = new FileSystemSkillProvider(ctx, noopSkillControl, {
      providerName: `nano-resident-files-${index}`,
      includeDefaultRoots: false,
      customSkillDirs: [root.path],
      watch: false,
    });
    try {
      const result = await native.list({ cwd });
      const candidates = (Array.isArray(result) ? result : result.candidates) as SkillCandidate[];
      for (const skill of candidates) {
        if (!isCatalogSkillVisible(config, skill.name, root.source)) continue;
        if (!found.has(skill.name)) found.set(skill.name, { ...skill, rank: index, source: root.source });
      }
    } finally {
      await native.dispose();
    }
  }
  return [...found.values()];
}
type SkillGesture = { id: string; name: string };
function skillGestures(inputs: { id: string; content: UserMessage['content'] }[]): SkillGesture[] {
  return inputs.flatMap(input => input.content.flatMap(block => {
    if (block.type !== 'text') return [];
    const name = /^(?:\[[^\]]*\]\s*)*\/(?:skill:)?([a-z0-9][a-z0-9-]*)(?:\s|$)/.exec(block.text)?.[1];
    return name ? [{ id: `nano-skill:${input.id}:${name}`, name }] : [];
  }));
}
/** Native file parsing and resource loading with one selected provider surface. */
export function apply(ctx: Context, {config, isWorkWorker, isInternalChild = false}: {config: AgentConfiguration; isWorkWorker: boolean; isInternalChild?: boolean}) {
  const pending = new WeakMap<Agent, SkillGesture[]>();
  // Consume the complete host value once; later pruning may make its rendered JSON incomplete.
  ctx.on('tools/result', (exec, result) => {
    const agent = exec.agent;
    if (exec.name !== 'inbox' || !agent || result.isError || !ctx.nanoApproval.sources.isLiveInbox(agent.id, exec.callId)) return;
    const body = (result.value as unknown as { body: {
      messages?: { id: string; sender: { type: string }; partial?: boolean; content: UserMessage['content'] }[];
    } }).body;
    const gestures = skillGestures((body.messages ?? []).filter(input => input.sender.type === 'user' && !input.partial));
    if (gestures.length) pending.set(agent, [...(pending.get(agent) ?? []), ...gestures]);
  });
  // Native /name owns direct user gestures. Only bridge Nano's older syntax
  // (/skill:name or an attached [label]) and pending legacy nano-human inputs.
  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    const decision = await next(); if (decision.kind === 'reject') return decision;
    // The native middleware may append its injections after this scope returns.
    // Detect its /name syntax here solely to suppress the compatibility copy.
    const nativeNames = new Set(messages.filter(message => message.source.kind === 'user').flatMap(message => message.content.flatMap(block =>
      block.type === 'text' ? [...block.text.matchAll(/(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g)].map(match => match[2]) : [])));
    const compatibility = messages.filter(message => isHumanSource(message.source) && (message.source.kind === 'nano-human'
      || message.content.some(block => block.type === 'text' && /^(?:\[[^\]]*\]\s*)*\/skill:|^(?:\[[^\]]*\]\s*)+\//.test(block.text))));
    const gestures = [...skillGestures(compatibility).filter(gesture => !nativeNames.has(gesture.name)), ...(pending.get(agent) ?? [])];
    if (!gestures.length) { pending.delete(agent); return decision; }
    const invoked = new Set(agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data.id as string] : []));
    const additions: UserMessage[] = [];
    for (const { id, name } of gestures) {
      if (invoked.has(id)) continue;
      const skill = await ctx.skills.get(name, { scope: agent, cwd: agent.session.header.cwd, signal });
      if (skill && isUserInvocable(skill)) {
        invoked.add(id); additions.push(freezeMessage({ id: MessageId(id), role: 'user', content: [{ type: 'text', text: renderSkillContent(skill) }], source: { kind: 'skill-invocation', name, form: 'instructions' } }));
      }
    }
    pending.delete(agent);
    return additions.length ? { ...decision, messages: [...decision.messages, ...additions] } : decision;
  });
  // Only the host-supplied package root owns fixed guidance; user copies cannot shadow it.
  const deniedSkills = () => normalizeSkillDenylist(config.skillSelection?.names ?? []);
  const allowed = (name: string, source: string) => {
    if (isWorkWorker && name === 'nano-memory') return false;
    if (name === 'skill-creator') return source === 'builtin';
    if (name === 'nano-ecosystem') {
      return source === 'builtin' && config.mode === 'global' && !(isWorkWorker || isInternalChild) && !deniedSkills().includes('nano-ecosystem');
    }
    if (name === 'conversation-skill-distiller' && config.mode === 'global') return false;
    if (name === 'nano-proactive-care') {
      return source === 'builtin' && allowsProactiveCareSkill(config, isWorkWorker || isInternalChild);
    }
    if (name === 'nano-event-source-development') {
      return source === 'builtin' && allowsEventSourceDevSkill(config, isWorkWorker || isInternalChild);
    }
    if (name === 'nano-computer-use') {
      return source === 'builtin' && allowsComputerUseSkill(config);
    }
    return !deniedSkills().includes(name);
  };
  const isWorkerOrInternal = isWorkWorker || isInternalChild;
  for (const [index, root] of (config.skillRoots ?? []).entries()) {
    if (isWorkerOrInternal && root.audience === 'root_only') continue;
    if (!process.env.NANO_CONFIGURATION_INSPECTION_ID && root.source === 'agent' && root.path) {
      try { mkdirSync(root.path, { recursive: true }); } catch { /* Best-effort pre-create for live watcher. */ }
    }
    let native!: FileSystemSkillProvider;
    const providerName = `nano-files-${index}`;
    ctx.skills.registerProvider(control => {
      // A single-use inspector reads each root directly. A live watcher only delays its teardown.
      native = new FileSystemSkillProvider(ctx, control, {
        providerName, includeDefaultRoots: false, customSkillDirs: [root.path],
        watch: !process.env.NANO_CONFIGURATION_INSPECTION_ID,
      });
      let entries = providers.get(config); if (!entries) { entries = new Set(); providers.set(config, entries); }
      const entry = { native, control, index, source: root.source }; entries.add(entry);
      ctx.effect(() => () => { entries.delete(entry); });
      return { name: providerName,
        async list(options) {
          const found = await native.list(options);
          const candidates = (Array.isArray(found) ? found : found.candidates) as SkillCandidate[];
          return { candidates: candidates.filter(candidate => allowed(candidate.name, root.source)).map(candidate => ({ ...candidate, rank: index, source: root.source })),
            complete: Array.isArray(found) || found.complete };
        },
        async get(candidate, options) {
          return allowed(candidate.name, root.source) ? native.get(candidate, options) : undefined;
        },
      };
    });
    ctx.effect(() => async () => { await native.dispose(); });
  }
}
