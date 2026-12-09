import { describe, expect, it } from 'vitest';
import {
  agentConfigurationFingerprint,
  canonicalAgentConfiguration,
  defaultWorkerRuntimeFor,
  normalizeAgentWorkerPolicy,
  normalizeNodeWorkerRuntimes,
} from '../src/index.js';

describe('worker-runtimes contracts', () => {
  it('normalizes node worker_runtimes with canonical order, dedupe, and legacy fallback', () => {
    expect(normalizeNodeWorkerRuntimes(['codex', 'dsh', 'codex'])).toEqual(['dsh', 'codex']);
    expect(normalizeNodeWorkerRuntimes(undefined, 'claude')).toEqual(['claude']);
    expect(normalizeNodeWorkerRuntimes(undefined, undefined)).toEqual(['dsh']);
    expect(() => normalizeNodeWorkerRuntimes([])).toThrow(/non-empty/i);
    expect(defaultWorkerRuntimeFor(['codex', 'claude'])).toBe('codex');
    expect(defaultWorkerRuntimeFor(['codex', 'dsh'])).toBe('dsh');
  });

  it('normalizes AgentWorkerPolicy and enforces allowed_runtimes / default_runtime / whitelist coupling', () => {
    const normalized = normalizeAgentWorkerPolicy({
      allowed_runtimes: ['codex', 'dsh', 'codex'],
      default_runtime: 'codex',
      runtime_models: {
        codex: {
          default_model: 'gpt-5.4',
          allowed_models: ['gpt-5.4', 'o4-mini', 'gpt-5.4'],
          reasoning_effort: ' high ',
        },
        dsh: {
          reasoning_effort: '   ',
        },
      },
    });
    expect(normalized).toEqual({
      allowed_runtimes: ['dsh', 'codex'],
      default_runtime: 'codex',
      runtime_models: {
        codex: {
          default_model: 'gpt-5.4',
          allowed_models: ['gpt-5.4', 'o4-mini'],
          reasoning_effort: 'high',
        },
      },
    });

    expect(() =>
      normalizeAgentWorkerPolicy({
        allowed_runtimes: ['dsh', 'codex'],
        default_runtime: 'codex',
        runtime_models: { claude: { default_model: 'claude-sonnet-4-6' } },
      }),
    ).toThrow(/not in allowed_runtimes/i);

    expect(() =>
      normalizeAgentWorkerPolicy({
        allowed_runtimes: [],
        default_runtime: 'dsh',
      }),
    ).toThrow(/allowed_runtimes/);

    expect(() =>
      normalizeAgentWorkerPolicy({
        allowed_runtimes: ['dsh'],
        default_runtime: 'codex',
      }),
    ).toThrow(/default_runtime/);

    expect(() =>
      normalizeAgentWorkerPolicy({
        allowed_runtimes: ['codex'],
        default_runtime: 'codex',
        runtime_models: {
          codex: {
            default_model: 'gpt-5.4',
            allowed_models: ['o4-mini'],
          },
        },
      }),
    ).toThrow(/allowed_models/);
  });

  it('preserves legacy fingerprint byte-equality when worker_policy is null or omitted', () => {
    const base = {
      agent_id: 'dev-1',
      display_name: 'Global Dev',
      default_model: 'deepseek:deepseek-chat',
      tool_allowlist: ['bash'],
      skills: [],
      skills_selection_mode: 'explicit_denylist',
      workspace_root: '/tmp/ws',
      work_mode: 'global',
      features: {
        intelligent_ui: true,
        task_graph: true,
        dreaming: false,
        cron_scheduling: true,
        heartbeat: false,
      },
    };
    const withoutPolicy = canonicalAgentConfiguration(base);
    const withNullPolicy = canonicalAgentConfiguration({ ...base, worker_policy: null });
    expect(agentConfigurationFingerprint(withNullPolicy)).toBe(agentConfigurationFingerprint(withoutPolicy));

    const customized = canonicalAgentConfiguration({
      ...base,
      worker_policy: {
        allowed_runtimes: ['dsh', 'codex'],
        default_runtime: 'codex',
      },
    });
    expect(agentConfigurationFingerprint(customized)).not.toBe(agentConfigurationFingerprint(withoutPolicy));
  });

  it('rejects non-null worker_policy on single_thread Agents', () => {
    expect(() =>
      canonicalAgentConfiguration({
        agent_id: 's-1',
        display_name: 'Single Thread',
        work_mode: 'single_thread',
        worker_policy: {
          allowed_runtimes: ['dsh'],
          default_runtime: 'dsh',
        },
      }),
    ).toThrow(/single_thread/i);
  });
});
