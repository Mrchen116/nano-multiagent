import { describe, expect, it } from 'vitest';
import {
  agentConfigurationFingerprint,
  BUILTIN_MODEL_CATALOG,
  canonicalAgentConfiguration,
  classifyAgentFailure,
  desensitizedFailureReason,
  isExternalCliMainRuntime,
  isMainAgentRuntime,
  normalizeWorkerPolicyForMainRuntime,
  parseAgentConfigurationFields,
  decodeWorkEvent,
} from '../src/index.js';
import {
  definitionsForRole,
  fixedTools,
  validateCapabilities,
} from '../src/capabilities.js';
import { workerRuntimeCatalogItemSchema } from '../src/worker-runtimes.js';

describe('main_runtime shared contracts', () => {
  it('preserves exact legacy configuration fingerprint when main_runtime is omitted or dsh', () => {
    const legacy = {
      agent_id: 'agent-1',
      display_name: 'Alpha',
      work_mode: 'global',
      default_model: 'openai/gpt-5',
      collaboration_scope: 'team',
      features: { task_graph: true },
    };
    const explicitDsh = { ...legacy, main_runtime: 'dsh' };
    const codex = { ...legacy, main_runtime: 'codex' };

    expect(canonicalAgentConfiguration(legacy).main_runtime).toBe('dsh');
    expect(agentConfigurationFingerprint(explicitDsh)).toBe(agentConfigurationFingerprint(legacy));
    expect(agentConfigurationFingerprint(codex)).not.toBe(agentConfigurationFingerprint(legacy));
    expect(parseAgentConfigurationFields({ main_runtime: 'claude', confirm_runtime_switch: true }).main_runtime).toBe('claude');
    expect(() => canonicalAgentConfiguration({ ...legacy, main_runtime: 'unknown-cli' })).toThrow('Invalid main_runtime');
  });

  it('recognizes main_runtime predicates and unconditionally strips dsh from worker_policy on CLI switch', () => {
    expect(isMainAgentRuntime('dsh')).toBe(true);
    expect(isMainAgentRuntime('codex')).toBe(true);
    expect(isExternalCliMainRuntime('dsh')).toBe(false);
    expect(isExternalCliMainRuntime('antigravity')).toBe(true);

    expect(
      normalizeWorkerPolicyForMainRuntime(
        { allowed_runtimes: ['dsh'], default_runtime: 'dsh' },
        'claude',
      ),
    ).toBeNull();

    expect(
      normalizeWorkerPolicyForMainRuntime(
        {
          allowed_runtimes: ['dsh', 'codex', 'claude'],
          default_runtime: 'dsh',
          runtime_models: {
            dsh: { default_model: 'openai/gpt-5' },
            codex: { default_model: 'gpt-5-codex' },
          },
        },
        'claude',
      ),
    ).toEqual({
      allowed_runtimes: ['codex', 'claude'],
      default_runtime: 'claude',
      runtime_models: { codex: { default_model: 'gpt-5-codex' } },
    });

    expect(
      normalizeWorkerPolicyForMainRuntime(
        { allowed_runtimes: ['dsh', 'codex'], default_runtime: 'dsh' },
        'dsh',
      ),
    ).toEqual({ allowed_runtimes: ['dsh', 'codex'], default_runtime: 'dsh' });
  });

  it('filters dshOnly features and satisfies CLI native read/skill tools for external CLI main_runtime', () => {
    const dshFeatures = definitionsForRole(true, undefined, 'global', 'dsh').map(f => f.key);
    const cliFeatures = definitionsForRole(true, undefined, 'global', 'claude').map(f => f.key);
    expect(dshFeatures).toContain('plugin_management');
    expect(cliFeatures).not.toContain('plugin_management');

    expect(fixedTools('global', 'root', true, 'dsh')).toContain('notes');
    expect(fixedTools('global', 'root', true, 'codex')).not.toContain('notes');

    // External CLI heartbeat & intelligent_ui validate cleanly without DSH read/skill tools in tool_allowlist
    const cliBlocks = validateCapabilities(
      {
        main_runtime: 'codex',
        work_mode: 'global',
        features: { heartbeat: true, intelligent_ui: true, task_graph: true, cron_scheduling: true },
        tool_allowlist: ['send_message', 'task_graph', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
        skills: [],
        skills_selection_mode: 'explicit_denylist',
      },
      {
        tools: ['send_message', 'task_graph', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
        skills: ['nano-interactive-ui'],
      },
    );
    expect(cliBlocks).toEqual([]);

    // Explicitly enabling plugin_management on external CLI is blocked
    const invalidCliBlocks = validateCapabilities({
      main_runtime: 'claude',
      work_mode: 'global',
      features: { plugin_management: true },
    });
    expect(invalidCliBlocks.some(b => b.code === 'capability_unavailable' && b.target.name === 'plugin_management')).toBe(true);
  });

  it('validates extended auth readiness fields, CLI health categories, work session runtime, and zero-DSH catalog', () => {
    const parsed = workerRuntimeCatalogItemSchema.parse({
      runtime: 'claude',
      enabled: true,
      available: true,
      resolved_path: '/opt/homebrew/bin/claude',
      detail: 'Authenticated',
      model_probe_status: 'ready',
      default_model: 'claude-sonnet-4-6',
      models: [{ id: 'claude-sonnet-4-6' }],
      checked_at: '2026-12-11T00:00:00.000Z',
      auth_status: 'authenticated',
      ready_for_main: true,
      unready_reason: null,
      auth_checked_at: '2026-12-11T00:00:00.000Z',
    });
    expect(parsed.ready_for_main).toBe(true);

    expect(classifyAgentFailure({ message: 'Not logged in. Please run /login', mainRuntime: 'claude' }).category).toBe('cli_auth_required');
    expect(classifyAgentFailure({ message: '5-hour limit reached (429)', mainRuntime: 'claude' }).category).toBe('cli_rate_limited');
    expect(classifyAgentFailure({ message: '401 Unauthorized', mainRuntime: 'dsh' }).category).toBe('auth_failed');
    expect(desensitizedFailureReason('cli_auth_required', 'zh')).toContain('未登录');
    expect(desensitizedFailureReason('cli_rate_limited', 'en')).toContain('limit');

    const decoded = decodeWorkEvent({
      seq: 1,
      event_id: 'evt-1',
      root_agent_id: 'agent-1',
      session_id: 'sess-2',
      type: 'session_registered',
      payload: {
        scope: 'global_main',
        runtime: 'codex',
        retired_reason: 'runtime_switch',
        supersedes_session_id: 'sess-1',
      },
    });
    expect(decoded.fact?.type).toBe('session_registered');

    expect(BUILTIN_MODEL_CATALOG.length).toBeGreaterThan(10);
    expect(BUILTIN_MODEL_CATALOG.some(p => p.provider === 'openai-codex')).toBe(true);
  });
});

it('distinguishes Native from stored Super and rejects an architecture outside Global', () => {
  const old = {agent_id:'assistant',work_mode:'global'};
  const native = {...old,execution_mode:'native'};
  expect(agentConfigurationFingerprint(native)).not.toBe(agentConfigurationFingerprint(old));
  expect(agentConfigurationFingerprint({...old,execution_mode:'super'})).toBe(agentConfigurationFingerprint(old));
  expect(canonicalAgentConfiguration(native).execution_mode).toBe('native');
  expect(() => canonicalAgentConfiguration({...old,execution_mode:'auto'})).toThrow(/execution_mode/);
  expect(() => canonicalAgentConfiguration({...native,work_mode:'single_thread'})).toThrow(/execution_mode/);
});
