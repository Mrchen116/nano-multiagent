import { describe, expect, it } from 'vitest';
import {
  changeCapability,
  effectiveCapabilityFeatures,
  featureDependencies,
  isComputerUseSkillActive,
  isImplicitLegacyComputerUse,
  validateCapabilities,
  type CapabilityCatalog,
  type CapabilityDraft,
} from '../src/capabilities.js';

const fullCatalog: CapabilityCatalog = {
  features: featureDependencies,
  tools: ['read', 'send_message', 'skill', 'computer_use', 'plugin_manager', 'cordis_inspect_list', 'cordis_inspect_query', 'task_graph', 'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history'],
  skills: ['nano-interactive-ui', 'nano-plugin-development', 'nano-computer-use', 'custom-skill'],
};

describe('computer_use feature contract', () => {
  it('defaults off and gates nano-computer-use off when computer_use feature is disabled', () => {
    const draft: CapabilityDraft = {
      work_mode: 'global',
      features: { intelligent_ui: false, plugin_management: false, task_graph: false, proactive_planning: false, dreaming: false, cron_scheduling: false, heartbeat: false },
      tool_allowlist: ['read', 'skill'],
      skills: [],
      skills_selection_mode: 'explicit_denylist',
    };
    expect(effectiveCapabilityFeatures(draft, featureDependencies, fullCatalog).computer_use).toBe(false);
    expect(isComputerUseSkillActive(draft, featureDependencies, fullCatalog)).toBe(false);
    expect(validateCapabilities(draft, fullCatalog)).toEqual([]);
  });

  it('toggles computer_use tool and nano-computer-use skill atomically and blocks disabling required items', () => {
    const base: CapabilityDraft = {
      work_mode: 'global',
      features: { computer_use: false },
      tool_allowlist: ['read', 'skill'],
      skills: [],
      skills_selection_mode: 'explicit_denylist',
    };
    const enabled = changeCapability(base, { kind: 'feature', name: 'computer_use', enabled: true }, fullCatalog);
    expect(enabled.blocks).toEqual([]);
    expect(enabled.draft.features?.computer_use).toBe(true);
    expect(enabled.draft.tool_allowlist).toContain('computer_use');
    expect(isComputerUseSkillActive(enabled.draft, featureDependencies, fullCatalog)).toBe(true);

    const blockTool = changeCapability(enabled.draft, { kind: 'tool', name: 'computer_use', enabled: false }, fullCatalog);
    expect(blockTool.blocks).toEqual([
      { code: 'required_by_feature', target: { kind: 'tool', name: 'computer_use' }, required_by: ['computer_use'] },
    ]);

    const blockSkill = changeCapability(enabled.draft, { kind: 'skill', name: 'nano-computer-use', enabled: false }, fullCatalog);
    expect(blockSkill.blocks).toEqual([
      { code: 'required_by_feature', target: { kind: 'skill', name: 'nano-computer-use' }, required_by: ['computer_use'] },
    ]);

    const disabled = changeCapability(enabled.draft, { kind: 'feature', name: 'computer_use', enabled: false }, fullCatalog);
    expect(disabled.blocks).toEqual([]);
    expect(disabled.draft.features?.computer_use).toBe(false);
    expect(disabled.draft.tool_allowlist).not.toContain('computer_use');
    expect(isComputerUseSkillActive(disabled.draft, featureDependencies, fullCatalog)).toBe(false);

    // Re-enabling only the tool does not re-enable the Feature or the gated Skill.
    const toolOnly = changeCapability(disabled.draft, { kind: 'tool', name: 'computer_use', enabled: true }, fullCatalog);
    expect(toolOnly.blocks).toEqual([]);
    expect(toolOnly.draft.features?.computer_use).toBe(false);
    expect(toolOnly.draft.tool_allowlist).toContain('computer_use');
    expect(isComputerUseSkillActive(toolOnly.draft, featureDependencies, fullCatalog)).toBe(false);
  });

  it('infers computer_use=true for legacy pre-feat-883 configs without blocking unrelated edits', () => {
    const legacy: CapabilityDraft = {
      work_mode: 'global',
      features: { intelligent_ui: false, plugin_management: false, task_graph: false, proactive_planning: false, dreaming: false, cron_scheduling: false, heartbeat: false },
      tool_allowlist: ['read', 'computer_use'],
      skills: ['custom-skill'],
      skills_selection_mode: 'explicit_denylist',
    };

    expect(isImplicitLegacyComputerUse(legacy, featureDependencies, fullCatalog)).toBe(true);
    expect(effectiveCapabilityFeatures(legacy, featureDependencies, fullCatalog).computer_use).toBe(true);
    expect(isComputerUseSkillActive(legacy, featureDependencies, fullCatalog)).toBe(true);
    expect(validateCapabilities(legacy, fullCatalog)).toEqual([]);

    // Unrelated edits succeed without required_by_feature blocks and preserve inferred computer_use.
    const toggledHeartbeat = changeCapability(legacy, { kind: 'feature', name: 'heartbeat', enabled: true }, fullCatalog);
    expect(toggledHeartbeat.blocks).toEqual([]);
    expect(toggledHeartbeat.draft.features?.computer_use).toBe(true);
    expect(toggledHeartbeat.draft.features?.heartbeat).toBe(true);
    expect(toggledHeartbeat.draft.skills).not.toContain('nano-computer-use');

    // Explicit disable on legacy config withdraws both tool and skill.
    const turnedOff = changeCapability(legacy, { kind: 'feature', name: 'computer_use', enabled: false }, fullCatalog);
    expect(turnedOff.blocks).toEqual([]);
    expect(turnedOff.draft.features?.computer_use).toBe(false);
    expect(turnedOff.draft.tool_allowlist).not.toContain('computer_use');
    expect(turnedOff.draft.skills).toContain('nano-computer-use');

    // Legacy config that explicitly denied nano-computer-use does NOT infer computer_use on.
    const legacyDenied: CapabilityDraft = { ...legacy, skills: ['nano-computer-use'] };
    expect(isImplicitLegacyComputerUse(legacyDenied, featureDependencies, fullCatalog)).toBe(false);
    expect(effectiveCapabilityFeatures(legacyDenied, featureDependencies, fullCatalog).computer_use).toBe(false);
  });

  it('reports capability_unavailable when node catalog lacks required computer_use tool or skill', () => {
    const noSkillCatalog: CapabilityCatalog = { ...fullCatalog, skills: ['nano-interactive-ui'] };
    const draft: CapabilityDraft = {
      work_mode: 'global',
      features: { computer_use: false },
      tool_allowlist: ['read'],
      skills: [],
      skills_selection_mode: 'explicit_denylist',
    };
    const res = changeCapability(draft, { kind: 'feature', name: 'computer_use', enabled: true }, noSkillCatalog);
    expect(res.blocks).toEqual([
      { code: 'capability_unavailable', target: { kind: 'skill', name: 'nano-computer-use' }, required_by: ['computer_use'] },
    ]);
  });
});
