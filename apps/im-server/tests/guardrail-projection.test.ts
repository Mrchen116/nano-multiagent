import { describe, expect, it } from 'vitest';
import { configurationDisplay } from '../src/agent-settings.js';

describe('guardrail authority projection in configurationDisplay (offline last_known support)', () => {
  const baseProfile = {
    agent_id: 'pa_cli',
    profile_version: 2,
    work_mode: 'global',
    main_runtime: 'codex',
    default_model: 'gpt-5.4',
    model_fallbacks_json: '[]',
    skills_json: '[]',
    skills_selection_mode: 'explicit_denylist',
    tool_allowlist_json: '["inbox","send_message"]',
    features_json: '{}',
    worker_policy_json: null,
    approval_mode: null,
    reasoning_effort: null,
    execution_mode: 'super',
  };

  it('persists guardrail status in configurationDisplay and preserves it across offline version diffs', () => {
    const enabledGuardrail = {
      enabled: true,
      source: 'default_model',
      model: 'gpt-5-mini',
      model_display_name: 'GPT-5 Mini',
    };

    const liveProjection = configurationDisplay(
      baseProfile,
      {
        models: [],
        skills: [],
        tools: [],
        features: [],
        worker_runtimes: [],
        guardrail: enabledGuardrail,
      },
      true,
    );
    expect(liveProjection.guardrail).toEqual(enabledGuardrail);

    // When read back offline after a profile version bump, guardrail stays intact as last_known!
    const offlineProjection = configurationDisplay(
      { ...baseProfile, profile_version: 3 },
      liveProjection,
      false,
    );
    expect(offlineProjection.guardrail).toEqual(enabledGuardrail);
    expect(offlineProjection.derived_current).toBe(false);
  });
});
