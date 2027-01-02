import {z} from 'zod';
import type {MainAgentRuntime} from './worker-runtimes.js';

/** Product availability only. Existing assistants keep their execution mode. */
export const singleThreadCreationEnabled: boolean = false;

/** Browser-safe declarations shared by configuration clients and owners. */
export interface FeatureDependency {
  key: string;
  roles?: ('root' | 'personal')[];
  modes?: ('global' | 'single_thread')[];
  dshOnly?: boolean;
  default_on: boolean;
  requires: {features: string[]; tools: string[]; skills: string[]};
}
export type CapabilityTarget = {kind: 'feature' | 'tool' | 'skill'; name: string};
export type CapabilityAction = CapabilityTarget & {enabled: boolean};
export interface CapabilityBlock {
  code:
    | 'required_by_feature'
    | 'fixed_capability'
    | 'provided_by_plugin'
    | 'plugin_requires_manager'
    | 'active_tasks'
    | 'active_schedules'
    | 'capability_busy'
    | 'capability_unavailable';
  target: CapabilityTarget;
  required_by?: string[];
  plugin?: string;
}
export const capabilityBlock = z.object({
  code: z.enum(['required_by_feature','fixed_capability','provided_by_plugin','plugin_requires_manager',
    'active_tasks','active_schedules','capability_busy','capability_unavailable']),
  target: z.object({kind:z.enum(['feature','tool','skill']), name:z.string()}),
  required_by: z.array(z.string()).optional(),
  plugin: z.string().optional(),
}) satisfies z.ZodType<CapabilityBlock>;

export interface CapabilityDraft {
  main_runtime?: MainAgentRuntime;
  features?: Record<string, boolean>;
  tool_allowlist?: string[];
  skills?: string[] | null;
  skills_selection_mode?: string | null;
  work_mode?: string;
  personal_agent?: unknown;
}
export interface PluginToolCatalogEntry {
  bundle?: string | null;
  title?: string | Record<string, string> | null;
  enabled?: boolean | null;
}
export interface CapabilityCatalog {
  features?: FeatureDependency[];
  tools?: string[];
  skills?: string[];
  fixed_tools?: string[];
  plugin_tools?: Record<string, PluginToolCatalogEntry>;
}
export const pluginInspectTools = ['cordis_inspect_list', 'cordis_inspect_query'] as const;
export const contextWindowTools = ['notes', 'history', 'new_context', 'get_context_remaining'] as const;
/** Retired pre-feat-908 schedule tool names replaced by `schedule_view` and `schedule_edit`. */
export const legacyScheduleTools = ['schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history'] as const;
const legacyScheduleToolSet = new Set<string>(legacyScheduleTools);

/** Normalize pre-feat-908 schedule tool names to `schedule_view`/`schedule_edit` idempotently.
 *
 * Args:
 *   tools: Persisted static tool allowlist entries.
 * Returns:
 *   Deduplicated allowlist with legacy schedule names mapped to `schedule_view` and `schedule_edit`;
 *   lists without legacy schedule names are returned unchanged so intentional misconfigurations stay rejected.
 */
export function normalizeLegacyScheduleTools(tools: readonly string[]): string[] {
  let hasLegacy = false;
  for (const raw of tools) {
    if (legacyScheduleToolSet.has(raw.trim())) {
      hasLegacy = true;
      break;
    }
  }
  if (!hasLegacy) return [...tools];
  let replaced = false;
  const seen = new Set<string>();
  const normalized: string[] = [];
  const append = (name: string) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    normalized.push(name);
  };
  for (const raw of tools) {
    const name = raw.trim();
    if (!name) continue;
    if (legacyScheduleToolSet.has(name)) {
      if (!replaced) {
        replaced = true;
        append('schedule_view');
        append('schedule_edit');
      }
      continue;
    }
    append(name);
  }
  return normalized;
}
/** Tools natively satisfied by external CLI main runtimes without requiring DSH built-in tool IDs. */
export const cliNativeSatisfiedTools = ['read', 'skill'] as const;
/** Full set of Nano host/native tool IDs recognized when an Agent runs on an external CLI / custom ACP main runtime. */
export const externalCliSupportedTools = [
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
  'read_handoff',
  'external_credential',
  'dynamic_mcp',
  'memory_maintenance',
  'computer_use',
  'read',
  'skill',
  'crewden',
  'agent_creation',
  'agent_management',
  'node_management',
] as const;
const externalCliSupportedToolSet = new Set<string>(externalCliSupportedTools);
const personalOnlyCliTools = new Set<string>(['crewden','agent_creation', 'agent_management', 'node_management']);

/** Filter a static tool allowlist to tools supported by the target `main_runtime`. */
export function filterToolsForMainRuntime(
  tools: readonly string[],
  mainRuntime: MainAgentRuntime = 'dsh',
  role: 'root' | 'personal' | 'subagent' = 'root',
): string[] {
  if (mainRuntime === 'dsh') return [...tools];
  return tools.filter(name => externalCliSupportedToolSet.has(name) && (role === 'personal' || !personalOnlyCliTools.has(name)));
}
export const featureDependencies: FeatureDependency[] = [
  {key: 'intelligent_ui', default_on: true, requires: {features: [], tools: ['send_message', 'skill'], skills: ['nano-interactive-ui']}},
  {key: 'plugin_management', dshOnly: true, default_on: true, requires: {features: [], tools: ['plugin_manager', ...pluginInspectTools], skills: ['nano-plugin-development']}},
  {key: 'computer_use', default_on: false, requires: {features: [], tools: ['computer_use'], skills: ['nano-computer-use']}},
  {key: 'task_graph', default_on: true, requires: {features: ['cron_scheduling'], tools: ['task_graph'], skills: []}},
  {key: 'proactive_planning', modes: ['global'], default_on: true, requires: {features: ['task_graph'], tools: ['task_graph'], skills: []}},
  {key: 'dreaming', default_on: true, requires: {features: [], tools: [], skills: []}},
  {key: 'cron_scheduling', default_on: false, requires: {features: [], tools: ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'], skills: []}},
  {key: 'heartbeat', default_on: false, requires: {features: [], tools: ['read'], skills: []}},
];

function draftWorkMode(draft: Pick<CapabilityDraft, 'work_mode' | 'personal_agent'>): 'global' | 'single_thread' {
  if (draft.personal_agent) return 'global';
  return draft.work_mode === 'global' ? 'global' : 'single_thread';
}

function draftMainRuntime(draft: Pick<CapabilityDraft, 'main_runtime'>): MainAgentRuntime {
  return draft.main_runtime ?? 'dsh';
}

/** Select Feature declarations applicable to an Agent's runtime role, work mode, and main runtime. */
export function definitionsForRole(
  isPersonal = false,
  definitions = featureDependencies,
  workMode: 'global' | 'single_thread' = 'global',
  mainRuntime: MainAgentRuntime = 'dsh',
): FeatureDependency[] {
  const role = isPersonal ? 'personal' : 'root';
  const effectiveMode = isPersonal ? 'global' : workMode;
  return definitions.filter(feature => {
    const canonical = featureDependencies.find(item => item.key === feature.key);
    const roles = feature.roles ?? canonical?.roles;
    const modes = feature.modes ?? canonical?.modes;
    const dshOnly = feature.dshOnly ?? canonical?.dshOnly ?? false;
    return (!roles || roles.includes(role)) && (!modes || modes.includes(effectiveMode)) && (!dshOnly || mainRuntime === 'dsh');
  });
}

/** Resolve declared defaults without repairing the submitted dependency graph. */
export function effectiveFeatures(
  features: Record<string, boolean> = {},
  definitions = definitionsForRole(false),
  draft?: Pick<CapabilityDraft, 'tool_allowlist'>,
): Record<string, boolean> {
  const resolved: Record<string, boolean> = {
    ...Object.fromEntries(definitions.map(feature => [feature.key, feature.default_on])),
    ...Object.fromEntries(Object.entries(features).filter(([key]) => definitions.some(feature => feature.key === key) || !['memory_curation', 'skill_creation'].includes(key))),
  };
  // Legacy Personal Agents saved before proactive_planning existed may have explicitly
  // disabled task_graph; keep proactive_planning implicitly off rather than breaking startup.
  if (
    definitions.some(feature => feature.key === 'proactive_planning') &&
    features.proactive_planning === undefined &&
    (resolved.task_graph === false || (draft?.tool_allowlist !== undefined && !draft.tool_allowlist.includes('task_graph')))
  ) {
    resolved.proactive_planning = false;
  }
  return resolved;
}

/** Expand only Feature dependencies for a newly generated default selection. */
export function featureClosure(features: Record<string, boolean> = {}, definitions = definitionsForRole(false)): Record<string, boolean> {
  const result = effectiveFeatures(features, definitions);
  const enable = (key: string) => {
    result[key] = true;
    for (const required of definitions.find(feature => feature.key === key)?.requires.features ?? []) if (!result[required]) enable(required);
  };
  for (const key of Object.keys(result)) if (result[key]) enable(key);
  return result;
}

/** Universal root-only infrastructure tools fixed across both Global/PA and SingleThread root sessions. */
export const rootCredentialTools = ['external_credential', 'dynamic_mcp'] as const;

/** Fixed tools belong to the runtime role, never to a user's click history.
 *
 * Args:
 *   mode: Agent work mode; an unknown or absent mode has no cross-chat fixed tools.
 *   role: Session role (`root`, `personal`, or `subagent`).
 *   executionMode: Native roots omit Nano Worker delegation and inspection.
 *   contextEnabled: Whether the default context-window plugin tools are enabled.
 */
export function fixedTools(
  mode: string | undefined,
  role: 'root' | 'personal' | 'subagent' = 'root',
  contextEnabled = true,
  mainRuntime: MainAgentRuntime = 'dsh',
  executionMode?: 'native' | 'super',
): string[] {
  return [
    ...((mode === 'global' || mode === 'single_thread') && role !== 'subagent' ? [...rootCredentialTools, 'read_handoff'] : []),
    ...(mode === 'global' && role !== 'subagent' ? ['inbox', 'conversations', 'read_messages', 'search_messages', 'threads', 'send_message', 'download_attachment', ...(executionMode === 'native' ? [] : ['delegate_worker', 'read_worker']), 'events', 'propose_event_source', ...(role === 'personal' ? ['personal_sources', 'send_user_message'] : [])] : []),
    ...(contextEnabled && mainRuntime === 'dsh' ? [...contextWindowTools] : []),
  ];
}

/** Check whether a Skill is enabled in the draft's denylist selection. */
export function skillSelected(draft: CapabilityDraft, name: string): boolean {
  return !draft.skills?.includes(name);
}

/** Check whether a pre-feat-883 config implicitly enables computer_use via tool_allowlist. */
export function isImplicitLegacyComputerUse(
  draft: CapabilityDraft,
  definitions = definitionsForRole(Boolean(draft.personal_agent), featureDependencies, draftWorkMode(draft)),
  catalog: CapabilityCatalog = {},
): boolean {
  const computerFeature = definitions.find(feature => feature.key === 'computer_use');
  if (!computerFeature || draft.features?.computer_use !== undefined) return false;
  const hasTool = draft.tool_allowlist !== undefined && draft.tool_allowlist.includes('computer_use');
  const notExplicitlyDenied = skillSelected(draft, 'nano-computer-use');
  const toolsAvailable = computerFeature.requires.tools.every(name => catalog.tools?.includes(name) ?? true);
  const skillsAvailable = computerFeature.requires.skills.every(name => catalog.skills?.includes(name) ?? true);
  return hasTool && notExplicitlyDenied && toolsAvailable && skillsAvailable;
}

/** Resolve effective Feature flags, preserving pre-feat-791 plugin_manager and pre-feat-883 computer_use selections without disk migration. */
export function effectiveCapabilityFeatures(
  draft: CapabilityDraft,
  definitions = definitionsForRole(Boolean(draft.personal_agent), featureDependencies, draftWorkMode(draft), draftMainRuntime(draft)),
  catalog: CapabilityCatalog = {},
): Record<string, boolean> {
  const result = effectiveFeatures(draft.features, definitions, draft);
  const pluginFeature = definitions.find(feature => feature.key === 'plugin_management');
  if (pluginFeature && draft.features?.plugin_management === undefined) {
    const hasManager = draft.tool_allowlist === undefined || draft.tool_allowlist.includes('plugin_manager');
    const hasSkills = pluginFeature.requires.skills.every(name => skillSelected(draft, name));
    const toolsAvailable = pluginFeature.requires.tools.every(name => catalog.tools?.includes(name) ?? true);
    const skillsAvailable = pluginFeature.requires.skills.every(name => catalog.skills?.includes(name) ?? true);
    result.plugin_management = hasManager && hasSkills && toolsAvailable && skillsAvailable;
  }
  const computerFeature = definitions.find(feature => feature.key === 'computer_use');
  if (computerFeature && draft.features?.computer_use === undefined) {
    result.computer_use = isImplicitLegacyComputerUse(draft, definitions, catalog);
  }
  return result;
}

/** Whether the Feature-gated builtin nano-computer-use Skill is active for this draft. */
export function isComputerUseSkillActive(
  draft: CapabilityDraft,
  definitions = definitionsForRole(Boolean(draft.personal_agent), featureDependencies, draftWorkMode(draft)),
  catalog: CapabilityCatalog = {},
): boolean {
  const effective = effectiveCapabilityFeatures(draft, definitions, catalog);
  if (effective.computer_use !== true) return false;
  return skillSelected(draft, 'nano-computer-use');
}

/** Expand implicit companion inspect tools only for pre-feat-791 configs that allowed plugin_manager. */
export function effectiveSelectedTools(draft: CapabilityDraft, catalog: CapabilityCatalog = {}): string[] {
  const definitions = definitionsForRole(Boolean(draft.personal_agent), catalog.features ?? featureDependencies, draftWorkMode(draft), draftMainRuntime(draft));
  const rawBase = draft.tool_allowlist ?? catalog.tools ?? definitions.flatMap(feature => feature.requires.tools);
  const base = normalizeLegacyScheduleTools(rawBase);
  if (draftMainRuntime(draft) === 'dsh' && draft.features?.plugin_management === undefined && (draft.tool_allowlist === undefined || base.includes('plugin_manager'))) {
    const availableInspect = pluginInspectTools.filter(name => catalog.tools?.includes(name) ?? true);
    return [...new Set([...base, ...availableInspect])];
  }
  return [...new Set(base)];
}

/** Strip mode-fixed, context-plugin, workspace-plugin, and DSH-only tool names from persisted static allowlists. */
export function sanitizeStaticToolAllowlist(
  tools: readonly string[],
  workMode?: string,
  role: 'root' | 'personal' | 'subagent' = 'root',
  workspaceToolNames: Iterable<string> = [],
  mainRuntime: MainAgentRuntime = 'dsh',
): string[] {
  const excluded = new Set<string>([
    ...fixedTools(workMode, role, false),
    ...contextWindowTools,
    ...workspaceToolNames,
  ]);
  const base = [...new Set(tools.map(name => name.trim()).filter(name => Boolean(name) && !excluded.has(name)))];
  return filterToolsForMainRuntime(base, mainRuntime, role);
}

const requiredKey = {feature: 'features', tool: 'tools', skill: 'skills'} as const;
function owners(features: Record<string, boolean>, target: CapabilityTarget, definitions: FeatureDependency[]): string[] {
  return definitions.filter(feature => features[feature.key] && feature.requires[requiredKey[target.kind]].includes(target.name)).map(feature => feature.key);
}
function catalogFeatures(draft: CapabilityDraft, catalog: CapabilityCatalog): FeatureDependency[] {
  return definitionsForRole(Boolean(draft.personal_agent), catalog.features ?? featureDependencies, draftWorkMode(draft), draftMainRuntime(draft));
}
function isCliNativeTool(draft: CapabilityDraft, name: string): boolean {
  return draftMainRuntime(draft) !== 'dsh' && (cliNativeSatisfiedTools as readonly string[]).includes(name);
}
function selected(draft: CapabilityDraft, target: CapabilityTarget, catalog: CapabilityCatalog): boolean {
  const definitions = catalogFeatures(draft, catalog);
  if (target.kind === 'feature') return !!effectiveCapabilityFeatures(draft, definitions, catalog)[target.name];
  if (target.kind === 'tool') return isCliNativeTool(draft, target.name)
    || draft.tool_allowlist === undefined || effectiveSelectedTools(draft, catalog).includes(target.name)
    || (catalog.fixed_tools ?? fixedTools(draft.work_mode, draft.personal_agent ? 'personal' : 'root', true, draftMainRuntime(draft))).includes(target.name);
  return skillSelected(draft, target.name);
}
function setSkill(draft: CapabilityDraft, name: string, enabled: boolean): void {
  draft.skills_selection_mode = 'explicit_denylist';
  const names = new Set(draft.skills ?? []);
  if (enabled) names.delete(name); else names.add(name);
  draft.skills = [...names];
}

/** Validate a final snapshot; API validation never infers omitted click actions. */
export function validateCapabilities(draft: CapabilityDraft, catalog: CapabilityCatalog = {}): CapabilityBlock[] {
  const mainRuntime = draftMainRuntime(draft);
  const definitions = catalogFeatures(draft, catalog);
  const roleAllowed = definitionsForRole(Boolean(draft.personal_agent), featureDependencies, draftWorkMode(draft), mainRuntime);
  const features = effectiveCapabilityFeatures(draft, definitions, catalog);
  const blocks: CapabilityBlock[] = [];
  for (const [key, enabled] of Object.entries(draft.features ?? {})) {
    if (!enabled) continue;
    if (featureDependencies.some(item => item.key === key) && !roleAllowed.some(item => item.key === key)) {
      blocks.push({code: 'capability_unavailable', target: {kind: 'feature', name: key}});
    }
  }
  const add = (code: CapabilityBlock['code'], target: CapabilityTarget, owner: string) => {
    const existing = blocks.find(block => block.code === code && block.target.kind === target.kind && block.target.name === target.name);
    if (existing) existing.required_by!.push(owner); else blocks.push({code, target, required_by: [owner]});
  };
  for (const feature of definitions) {
    if (!features[feature.key]) continue;
    for (const kind of ['feature', 'tool', 'skill'] as const) {
      for (const name of feature.requires[requiredKey[kind]]) {
        const target = {kind, name};
        const available = kind === 'feature'
          ? definitions.some(item => item.key === name)
          : (kind === 'tool' && isCliNativeTool(draft, name)) || (catalog[requiredKey[kind]]?.includes(name) ?? true);
        if (!available) add('capability_unavailable', target, feature.key);
        else if (!selected(draft, target, catalog)) add('required_by_feature', target, feature.key);
      }
    }
  }
  return blocks;
}

/** Apply one UI action atomically, retaining fixed and shared dependencies. */
export function changeCapability<T extends CapabilityDraft>(draft: T, action: CapabilityAction, catalog: CapabilityCatalog): {draft: T; blocks: CapabilityBlock[]} {
  const definitions = catalogFeatures(draft, catalog);
  const features = effectiveCapabilityFeatures(draft, definitions, catalog);
  const fixed = catalog.fixed_tools ?? fixedTools(draft.work_mode, draft.personal_agent ? 'personal' : 'root', true, draftMainRuntime(draft));
  if (action.kind === 'tool' && catalog.plugin_tools && Object.hasOwn(catalog.plugin_tools, action.name)) {
    const pluginEntry = catalog.plugin_tools[action.name]!;
    const pluginName = typeof pluginEntry.title === 'string' && pluginEntry.title.trim() ? pluginEntry.title.trim() : pluginEntry.bundle ?? undefined;
    const code = !action.enabled || fixed.includes(action.name) || pluginEntry.enabled !== false
      ? 'provided_by_plugin'
      : 'plugin_requires_manager';
    return {draft, blocks: [{code, target: {kind: 'tool', name: action.name}, ...(pluginName ? {plugin: pluginName} : {})}]};
  }
  if (!action.enabled) {
    const required = owners(features, action, definitions);
    if (required.length) return {draft, blocks: [{code: 'required_by_feature', target: {kind: action.kind, name: action.name}, required_by: required}]};
    if (action.kind === 'tool' && fixed.includes(action.name)) return {draft, blocks: [{code: 'fixed_capability', target: {kind: 'tool', name: action.name}}]};
  }
  const next = {...draft, features, tool_allowlist: effectiveSelectedTools(draft, catalog), skills: draft.skills ? [...draft.skills] : draft.skills} as T;
  const tools = new Set(next.tool_allowlist);
  if (action.kind === 'feature') {
    const feature = definitions.find(item => item.key === action.name);
    if (!feature) return {draft, blocks: [{code: 'capability_unavailable', target: {kind: 'feature', name: action.name}}]};
    features[action.name] = action.enabled;
    if (action.enabled) {
      Object.assign(features, featureClosure(features, definitions));
      for (const dependency of definitions.filter(item => features[item.key])) {
        dependency.requires.tools.forEach(tool => tools.add(tool));
        dependency.requires.skills.forEach(skill => setSkill(next, skill, true));
      }
    } else {
      for (const tool of feature.requires.tools) if (!fixed.includes(tool) && !owners(features, {kind: 'tool', name: tool}, definitions).length) tools.delete(tool);
      for (const skill of feature.requires.skills) if (!owners(features, {kind: 'skill', name: skill}, definitions).length) setSkill(next, skill, false);
    }
  } else if (action.kind === 'tool') {
    if (action.enabled) tools.add(action.name); else tools.delete(action.name);
  } else setSkill(next, action.name, action.enabled);
  next.tool_allowlist = [...tools];
  const blocks = validateCapabilities(next, catalog);
  return {draft: blocks.length ? draft : next, blocks};
}

/** Only named PA reads may bypass the requirement for a direct owner turn. */
export function isPaAutonomousRead(tool:string, action:unknown):boolean {
  if(typeof action !== 'string') return false;
  switch(tool) {
    case 'personal_sources': return action==='list';
    case 'crewden': return ['describe','query','status'].includes(action);
    case 'agent_creation': return ['options','status'].includes(action);
    case 'agent_management': return ['list','get','get_role'].includes(action);
    case 'node_management': return ['list','get'].includes(action);
    default: return false;
  }
}
export { crewdenTool, paToolDescriptions, paManagementGuidance, crewdenGuidance, productEventCluesGuidance } from './crewden-tool.js';
