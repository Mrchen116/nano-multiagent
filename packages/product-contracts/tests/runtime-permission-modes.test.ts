import { describe, expect, it } from 'vitest';
import {
  CLAUDE_MODE_PRESETS,
  CODEX_MODE_PRESETS,
  DSH_MODE_PRESETS,
  agentConfigurationFingerprint,
  canonicalAgentConfiguration,
  decodeChatStream,
  defaultModeForBuiltinRuntime,
  inferRuntimeModeRiskTier,
  normalizeRuntimeDefaultModes,
  normalizeRuntimeMode,
  resolveRuntimeModeOption,
} from '../src/index.js';

describe('unified runtime permission mode contracts (feat-1280)', () => {
  it('classifies conservative, balanced, and elevated risk tiers across engines', () => {
    expect(inferRuntimeModeRiskTier('ask')).toBe('conservative');
    expect(inferRuntimeModeRiskTier('read-only')).toBe('conservative');
    expect(inferRuntimeModeRiskTier('on-request')).toBe('conservative');
    expect(inferRuntimeModeRiskTier('plan')).toBe('conservative');
    expect(inferRuntimeModeRiskTier('default', 'Ask before edits')).toBe('conservative');

    expect(inferRuntimeModeRiskTier('smart')).toBe('balanced');
    expect(inferRuntimeModeRiskTier('auto-review')).toBe('balanced');
    expect(inferRuntimeModeRiskTier('acceptEdits')).toBe('balanced');
    expect(inferRuntimeModeRiskTier('auto')).toBe('balanced');

    expect(inferRuntimeModeRiskTier('full-auto')).toBe('elevated');
    expect(inferRuntimeModeRiskTier('workspace-full-auto')).toBe('elevated');
    expect(inferRuntimeModeRiskTier('danger-full-access')).toBe('elevated');
    expect(inferRuntimeModeRiskTier('bypassPermissions')).toBe('elevated');
    expect(inferRuntimeModeRiskTier('turbo')).toBe('elevated');
    expect(inferRuntimeModeRiskTier('yolo')).toBe('elevated');
  });

  it('exposes exact built-in presets and default modes without auto-cc or auto-dsh', () => {
    expect(DSH_MODE_PRESETS.map(m => m.id)).toEqual(['ask', 'smart', 'full-auto']);
    expect(CODEX_MODE_PRESETS.map(m => m.id)).toEqual([
      'read-only',
      'on-request',
      'auto-review',
      'workspace-full-auto',
      'danger-full-access',
    ]);
    expect(CLAUDE_MODE_PRESETS.map(m => m.id)).toEqual([
      'default',
      'acceptEdits',
      'auto',
      'bypassPermissions',
    ]);
    expect(defaultModeForBuiltinRuntime('dsh')).toBe('smart');
    expect(defaultModeForBuiltinRuntime('codex')).toBe('auto-review');
    expect(defaultModeForBuiltinRuntime('claude')).toBe('auto');
    expect(defaultModeForBuiltinRuntime('antigravity')).toBe('auto');
    expect(resolveRuntimeModeOption('dsh', 'smart')?.name).toBe('智能守护（推荐）');
  });

  it('validates runtime_mode and runtime_default_modes cleanly', () => {
    expect(normalizeRuntimeMode(undefined)).toBeNull();
    expect(normalizeRuntimeMode('  ')).toBeNull();
    expect(normalizeRuntimeMode(' turbo ')).toBe('turbo');
    expect(() => normalizeRuntimeMode('a\nb')).toThrow();
    expect(() => normalizeRuntimeMode('x'.repeat(81))).toThrow();

    expect(normalizeRuntimeDefaultModes({ dsh: 'smart', codex: 'auto-review', antigravity: null })).toEqual({
      dsh: 'smart',
      codex: 'auto-review',
      antigravity: null,
    });
    expect(() => normalizeRuntimeDefaultModes({ 'invalid-rt': 'auto' })).toThrow();
  });

  it('keeps agentConfigurationFingerprint backward-compatible when runtime_mode is null', () => {
    const withoutField = canonicalAgentConfiguration({ agent_id: 'a1', display_name: 'Alpha' });
    const withNull = canonicalAgentConfiguration({ agent_id: 'a1', display_name: 'Alpha', runtime_mode: null });
    const withExplicit = canonicalAgentConfiguration({ agent_id: 'a1', display_name: 'Alpha', runtime_mode: 'full-auto' });

    expect(withoutField.runtime_mode).toBeNull();
    expect(withNull.runtime_mode).toBeNull();
    expect(agentConfigurationFingerprint(withoutField)).toBe(agentConfigurationFingerprint(withNull));
    expect(agentConfigurationFingerprint(withExplicit)).not.toBe(agentConfigurationFingerprint(withNull));
  });

  it('allows worker.runtime="dsh" in chat permission stream iff isMainAgent is true', () => {
    const base = {
      kind: 'worker_permission_request',
      message_id: 'msg-1',
      agent_id: 'agent-1',
      session_id: 'sess-1',
      run_id: 'run-1',
      expires_at: Date.now() + 60_000,
      worker: { workerId: 'agent-1', label: 'Agent 1', runtime: 'dsh', isMainAgent: true, runtimeDisplayName: 'Crewden 内置' },
      permission_request: {
        request_id: 'req-1',
        call_id: 'call-1',
        tool_name: 'bash',
        question: 'Run command?',
        tool_input: { command: 'ls' },
      },
    };
    expect(() => decodeChatStream(base)).not.toThrow();

    const disallowed = {
      ...base,
      worker: { workerId: 'worker-1', label: 'Worker 1', runtime: 'dsh' },
    };
    expect(() => decodeChatStream(disallowed)).toThrow(/invalid chat worker runtime/i);
  });
});
