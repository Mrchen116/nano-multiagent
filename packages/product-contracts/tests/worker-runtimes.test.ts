import { describe, expect, it } from 'vitest';
import {
  agentConfigurationFingerprint,
  canonicalAgentConfiguration,
  decodeChatStream,
  decodeWorkEvent,
  defaultWorkerRuntimeFor,
  isCustomAcpWorkerRuntime,
  isExternalCliWorkerRuntime,
  isWorkerRuntime,
  normalizeAgentWorkerPolicy,
  normalizeCustomAcpWorkerUpsert,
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

  it('validates custom acp:<slug> runtimes, ordering, upsert payloads, and work/approval codecs', () => {
    expect(isCustomAcpWorkerRuntime('acp:my-agent_1.0')).toBe(true);
    expect(isExternalCliWorkerRuntime('acp:my-agent_1.0')).toBe(true);
    expect(isWorkerRuntime('acp:my-agent_1.0')).toBe(true);
    expect(isCustomAcpWorkerRuntime('acp:UPPER')).toBe(false);
    expect(isCustomAcpWorkerRuntime('acp:')).toBe(false);
    expect(isCustomAcpWorkerRuntime('acp:-bad')).toBe(false);
    expect(isWorkerRuntime('unknown')).toBe(false);

    expect(
      normalizeNodeWorkerRuntimes(['acp:zeta', 'codex', 'acp:alpha', 'dsh', 'acp:alpha']),
    ).toEqual(['dsh', 'codex', 'acp:alpha', 'acp:zeta']);
    expect(() =>
      normalizeNodeWorkerRuntimes(['dsh', 'acp:missing'], undefined, new Set(['acp:alpha'])),
    ).toThrow(/not configured/i);

    const policy = normalizeAgentWorkerPolicy({
      allowed_runtimes: ['acp:zeta', 'dsh', 'acp:alpha'],
      default_runtime: 'acp:alpha',
      runtime_models: {
        'acp:alpha': { default_model: 'my-model', reasoning_effort: 'high' },
      },
    });
    expect(policy).toEqual({
      allowed_runtimes: ['dsh', 'acp:alpha', 'acp:zeta'],
      default_runtime: 'acp:alpha',
      runtime_models: {
        'acp:alpha': { default_model: 'my-model', reasoning_effort: 'high' },
      },
    });

    const upsert = normalizeCustomAcpWorkerUpsert('acp:my-cli', {
      display_name: '  My CLI  ',
      command: ' /usr/local/bin/my-cli ',
      args: ['--acp', 'path with spaces'],
      mode: '  fast  ',
      env_updates: [
        { key: 'MY_API_KEY', value: 'sk-secret-123456' },
        { key: 'OLD_KEY', value: null },
      ],
      enable: true,
    });
    expect(upsert).toEqual({
      runtimeId: 'acp:my-cli',
      input: {
        display_name: 'My CLI',
        command: '/usr/local/bin/my-cli',
        args: ['--acp', 'path with spaces'],
        mode: 'fast',
        env_updates: [
          { key: 'MY_API_KEY', value: 'sk-secret-123456' },
          { key: 'OLD_KEY', value: null },
        ],
        enable: true,
      },
    });
    expect(() =>
      normalizeCustomAcpWorkerUpsert('acp:my-cli', {
        display_name: 'Bad',
        command: 'cmd',
        args: ['ok\nbad'],
      }),
    ).toThrow(/single-line/i);
    expect(() =>
      normalizeCustomAcpWorkerUpsert('acp:my-cli', {
        display_name: 'Bad',
        command: 'cmd',
        args: [],
        env_updates: [{ key: '1INVALID', value: 'x' }],
      }),
    ).toThrow(/environment variable/i);

    const decodedWork = decodeWorkEvent({
      seq: 1,
      event_id: 'ev-1',
      root_agent_id: 'agent-1',
      session_id: 'worker-1',
      type: 'worker_state',
      payload: {
        parent_session_id: 'root-1',
        title: 'Build',
        call_id: 'call-1',
        runtime: 'acp:my-cli',
        runtime_display_name: 'My CLI',
        status: 'running',
      },
    });
    expect(decodedWork.fact?.type).toBe('worker_state');

    const decodedPerm = decodeChatStream({
      kind: 'worker_permission_request',
      agent_id: 'agent-1',
      session_id: 'root-1',
      run_id: 'run-1',
      expires_at: 1700000000000,
      worker: {
        workerId: 'worker-1',
        label: 'Build',
        runtime: 'acp:my-cli',
        runtime_display_name: 'My CLI',
      },
      permission_request: {
        request_id: 'req-1',
        call_id: 'call-1',
        tool_name: 'write_file',
        question: 'Allow write?',
        tool_input: { path: '/tmp/a.txt' },
      },
    });
    expect(decodedPerm.kind).toBe('worker_permission_request');
  });
});
