import { isDeepStrictEqual } from 'node:util';
import { definitionsForRole, effectiveCapabilityFeatures, fixedTools, isComputerUseSkillActive, validateCapabilities, type CapabilityBlock, type CapabilityCatalog, type CapabilityTarget } from '@nano/product-contracts/capabilities';
import { cordisInspectTools } from './capabilities.js';
import type { AgentConfiguration } from './index.js';

/** Exhaustive classification of AgentConfiguration keys for configuration.prepare short-circuiting.
 * Unknown future keys default fail-closed to full capability preparation.
 */
export const CAPABILITY_SENSITIVE_FIELDS = new Set<string>([
  'agentId', 'features', 'toolAllowlist', 'skillSelection', 'skillRoots',
  'workspace', 'agentHome', 'sharedToolsRoot', 'extensions', 'knowledge', 'executionMode', 'mode', 'personal',
]);
export const LIGHTWEIGHT_CONFIGURATION_FIELDS = new Set<string>([
  'displayName', 'revision', 'provider', 'model', 'reasoningEffort', 'maxTokens', 'modelFallbacks',
  'workerRuntime', 'workerRuntimes', 'workerPolicy', 'workflow', 'approval', 'collaborationScope',
  'executionNode', 'modelRouteFrozen', 'pinnedWorkerModel', 'freshDefaultWorkspace',
]);

/** Decide whether a configuration change requires full capability catalog & usage preparation.
 *
 * Args:
 *   previous: Currently active configuration for the Agent, or undefined on creation.
 *   next: Candidate configuration being prepared.
 * Returns:
 *   True when creating an Agent or changing any capability/environment-sensitive field.
 */
export function requiresCapabilityPreparation(previous: AgentConfiguration | undefined, next: AgentConfiguration): boolean {
  if (!previous) return true;
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) {
    if (LIGHTWEIGHT_CONFIGURATION_FIELDS.has(key)) continue;
    const prevVal = (previous as unknown as Record<string, unknown>)[key];
    const nextVal = (next as unknown as Record<string, unknown>)[key];
    if (!isDeepStrictEqual(prevVal, nextVal)) return true;
  }
  return false;
}

/** Convert the runtime projection without inventing a second dependency graph. */
export function capabilityDraft(config: AgentConfiguration) {
  return { features: config.features, tool_allowlist: config.toolAllowlist, skills: config.skillSelection?.names,
    skills_selection_mode: config.skillSelection?.mode, work_mode: config.mode, personal_agent: config.personal };
}
/** Validate capabilities in the active memory mode. */
export function configurationBlocks(config: AgentConfiguration, catalog: CapabilityCatalog) {
  const roleFeatures = definitionsForRole(Boolean(config.personal), undefined, config.mode === 'global' ? 'global' : 'single_thread');
  return validateCapabilities(capabilityDraft(config), { ...catalog,
    features: (catalog.features ?? roleFeatures).filter(feature => feature.key !== 'dreaming' || config.knowledge?.memoryMode !== 'legacy') });
}
export function needsSchedules(config: AgentConfiguration): boolean {
  return config.features?.cron_scheduling === true || config.toolAllowlist === undefined || config.toolAllowlist.some(name => name.startsWith('schedule_'));
}
type Reservation = { operationId: string; fingerprint: string; candidate: string; targets: CapabilityTarget[] };
export interface Preparation { ready: boolean; error_code?: string; message?: string; blocks?: CapabilityBlock[] }

/** Holds only capabilities being withdrawn, from prepare through the existing apply. */
export class CapabilityState {
  constructor(private readonly selection: (config: AgentConfiguration, names: string[]) => string[]) {}
  private readonly reservations = new Map<string, Reservation>();
  private readonly calls = new Map<string, { agentId: string; target: CapabilityTarget; independentTool: boolean }>();
  held(agentId: string, target: CapabilityTarget): boolean {
    return this.reservations.get(agentId)?.targets.some(item => item.kind === target.kind && item.name === target.name) ?? false;
  }
  /** Track every call, exempting independent worker tools only from root selection holds. */
  begin(key: string, agentId: string, target: CapabilityTarget, independentTool = false): boolean {
    const selectionHeld = !(independentTool && target.kind === 'tool') && this.held(agentId, target);
    if (selectionHeld || target.kind === 'tool' && ['schedule_create', 'schedule_edit'].includes(target.name) && this.held(agentId, {kind: 'feature', name: 'cron_scheduling'})) return false;
    this.calls.set(key, {agentId, target, independentTool}); return true;
  }
  end(key: string): void { this.calls.delete(key); }
  /** Project all active calls, or only those depending on the root's selected capabilities. */
  busy(agentId: string, selectionOnly = false): CapabilityTarget[] {
    return [...new Map([...this.calls.values()].filter(call => call.agentId === agentId && (!selectionOnly || !call.independentTool)).map(call => [`${call.target.kind}:${call.target.name}`, call.target])).values()];
  }
  release(agentId: string, operationId: string): void {
    if (this.reservations.get(agentId)?.operationId === operationId) this.reservations.delete(agentId);
  }
  matches(agentId: string, operationId: string, fingerprint: string, config: AgentConfiguration): boolean {
    const reservation = this.reservations.get(agentId);
    return reservation?.operationId === operationId && reservation.fingerprint === fingerprint && reservation.candidate === JSON.stringify(config);
  }
  /** Reserve an in-flight lightweight mutation without scanning capability catalogs or usage. */
  prepareLightweight(input: { operationId: string; fingerprint: string; config: AgentConfiguration }): Preparation {
    const {config, operationId, fingerprint} = input;
    const candidate = JSON.stringify(config);
    const existing = this.reservations.get(config.agentId);
    if (existing && (existing.operationId !== operationId || existing.fingerprint !== fingerprint || existing.candidate !== candidate)) {
      return {ready: false, error_code: 'capability_in_use', message: 'Capability configuration cannot be applied', blocks: [{code: 'capability_busy', target: {kind: 'feature', name: 'configuration'}}]};
    }
    if (!existing) this.reservations.set(config.agentId, {operationId, fingerprint, candidate, targets: []});
    return {ready: true};
  }
  async prepare(input: { operationId: string; fingerprint: string; config: AgentConfiguration }, previous: AgentConfiguration | undefined,
    catalog: CapabilityCatalog, usage: () => Promise<{active_schedules: number; busy: CapabilityTarget[]; toolSelectionBusy?: CapabilityTarget[]}>): Promise<Preparation> {
    const {config, operationId, fingerprint} = input;
    const reject = (blocks: CapabilityBlock[], error_code = 'capability_in_use'): Preparation => ({ready: false, error_code, message: 'Capability configuration cannot be applied', blocks});
    const invalid = configurationBlocks(config, catalog);
    if (invalid.length) return reject(invalid, invalid.some(block => block.code === 'capability_unavailable') ? 'capability_unavailable' : 'invalid_capability_dependencies');
    const existing = this.reservations.get(config.agentId);
    if (existing && (existing.operationId !== operationId || existing.fingerprint !== fingerprint || existing.candidate !== JSON.stringify(config))) return reject([{code: 'capability_busy', target: {kind: 'feature', name: 'configuration'}}]);
    if (existing) return {ready: true};
    const targets: CapabilityTarget[] = [];
    if (previous) {
      if (previous.knowledge?.memoryMode === 'legacy' && previous.knowledge.legacyMemory?.enabled !== false
        && (config.knowledge?.memoryMode !== 'legacy' || config.knowledge.legacyMemory?.enabled === false)) targets.push({kind:'feature',name:'memory_curation'});
      const before = effectiveCapabilityFeatures(capabilityDraft(previous), definitionsForRole(Boolean(previous.personal), undefined, previous.mode === 'global' ? 'global' : 'single_thread'), catalog);
      const after = effectiveCapabilityFeatures(capabilityDraft(config), definitionsForRole(Boolean(config.personal), undefined, config.mode === 'global' ? 'global' : 'single_thread'), catalog);
      for (const name of Object.keys(before)) if (before[name] && !after[name]) targets.push({kind: 'feature', name});
      const fixed = (value: AgentConfiguration) => fixedTools(value.mode, value.personal ? 'personal' : 'root', true, 'dsh', value.executionMode);
      const inspectableTools = [...new Set([...(catalog.tools ?? []), ...cordisInspectTools])];
      const beforeTools = new Set([...this.selection(previous, inspectableTools), ...fixed(previous)]);
      const afterTools = new Set([...this.selection(config, inspectableTools), ...fixed(config)]);
      for (const name of beforeTools) if (!afterTools.has(name)) targets.push({kind: 'tool', name});
      const skill = (value: AgentConfiguration, name: string) =>
        name === 'nano-computer-use'
          ? isComputerUseSkillActive(capabilityDraft(value), definitionsForRole(Boolean(value.personal), undefined, value.mode === 'global' ? 'global' : 'single_thread'), catalog)
          : !value.skillSelection?.names.includes(name);
      for (const name of catalog.skills ?? []) if (skill(previous, name) && !skill(config, name)) targets.push({kind: 'skill', name});
    }
    this.reservations.set(config.agentId, {operationId, fingerprint, candidate: JSON.stringify(config), targets});
    if (!targets.length) return {ready: true};
    try {
      const current = await usage();
      const blocks: CapabilityBlock[] = targets.filter(target => (target.kind === 'tool' ? current.toolSelectionBusy ?? current.busy : current.busy).some(busy => busy.kind === target.kind && busy.name === target.name)).map(target => ({code: 'capability_busy', target}));
      if (targets.some(target => target.kind === 'feature' && target.name === 'cron_scheduling') && current.active_schedules > 0) blocks.unshift({code: 'active_schedules', target: {kind: 'feature', name: 'cron_scheduling'}});
      if (blocks.length) { this.release(config.agentId, operationId); return reject(blocks); }
      return {ready: true};
    } catch (error) { this.release(config.agentId, operationId); throw error; }
  }
}
