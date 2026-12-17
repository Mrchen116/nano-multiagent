import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyAgentFailure,
  deriveAgentLifecycleFlags,
  desensitizedFailureReason,
  resolveAgentAvatarDot,
  resolveAgentDisplayStatus,
  resolveAgentPresenceStatus,
  resolveDeviceConnectivity,
  sanitizeFailureDetail,
} from '../src/agent-health.js';
import { checkGatewayReply, checkNodeChatOperation } from '../src/im-chat-frames.js';
import { validateCanonicalUserStreamEvent } from '../src/im-user-events.js';

describe('agent-health contracts and failure classification', () => {
  it('recognizes memory exhaustion even inside a generic server failure', () => {
    for (const message of ['Allocation error : not enough memory', '500 Internal Server Error: CUDA out of memory', '内存不足', 'OOM']) {
      expect(classifyAgentFailure({message}).category).toBe('memory_exhausted');
    }
    expect(classifyAgentFailure({code:'OUT_OF_MEMORY'}).category).toBe('memory_exhausted');
    expect(classifyAgentFailure({message:'memory tool failed: disk full'}).category).toBe('execution_failed');
    expect(desensitizedFailureReason('memory_exhausted')).toContain('内存不足');
    expect(desensitizedFailureReason('memory_exhausted','en')).toContain('memory');
  });

  it('classifies upstream 503 No available accounts as model_unavailable', () => {
    const result = classifyAgentFailure({
      code: 'SERVER',
      message: '503 {"error":{"message":"No available accounts: no available accounts","type":"api_error"},"type":"error"}',
      model: 'claude-opus-5-5',
    });
    expect(result.category).toBe('model_unavailable');
    expect(result.model).toBe('claude-opus-5-5');
    expect(result.detail).toContain('503');
  });

  it('classifies auth, rate-limit, context overflow, network, and generic execution errors', () => {
    expect(classifyAgentFailure({ message: '401 invalid_api_key' }).category).toBe('auth_failed');
    expect(classifyAgentFailure({ message: '403 Forbidden: key revoked' }).category).toBe('auth_failed');
    expect(classifyAgentFailure({ message: '429 rate_limit_exceeded' }).category).toBe('rate_limited');
    expect(classifyAgentFailure({ message: '402 insufficient balance' }).category).toBe('rate_limited');
    expect(classifyAgentFailure({ message: 'maximum context length exceeded' }).category).toBe('context_overflow');
    expect(classifyAgentFailure({ message: 'fetch failed: ECONNREFUSED 127.0.0.1:4000' }).category).toBe('network_error');
    expect(classifyAgentFailure({ message: 'unexpected tool crash' }).category).toBe('execution_failed');
  });

  it('does not misclassify ordinary numeric IDs or timestamps as HTTP status codes', () => {
    expect(classifyAgentFailure({ message: 'session 1796894025001 aborted with reason unknown' }).category).toBe('execution_failed');
    expect(classifyAgentFailure({ message: 'request id req_503401429 failed unexpectedly' }).category).toBe('execution_failed');
    expect(classifyAgentFailure({ message: 'port 4020 closed' }).category).toBe('execution_failed');
  });

  it('redacts bearer tokens and API keys from failure detail and bounds length', () => {
    const raw = `Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret sk-ant-api03-abcdef123456 ${'x'.repeat(300)}`;
    const detail = sanitizeFailureDetail(raw)!;
    expect(detail).not.toContain('eyJhbGci');
    expect(detail).not.toContain('sk-ant-api03');
    expect(detail).toContain('[redacted-auth]');
    expect(detail).toContain('[redacted-key]');
    expect(detail.length).toBeLessThanOrEqual(240);
  });

  it('resolves 3-state avatar presence consistently (offline > degraded > online)', () => {
    expect(resolveAgentPresenceStatus('offline', { state: 'degraded' })).toBe('offline');
    expect(resolveAgentPresenceStatus('offline', { state: 'healthy' })).toBe('offline');
    expect(resolveAgentPresenceStatus('online', { state: 'degraded' })).toBe('degraded');
    expect(resolveAgentPresenceStatus('online', { state: 'healthy' })).toBe('online');
    expect(resolveAgentPresenceStatus('online', null)).toBe('online');
    expect(resolveAgentPresenceStatus(null, { state: 'degraded' })).toBeNull();
  });

  it('matches all cross-platform golden vectors in src/IM/shared/agent-status-vectors.json', () => {
    const vectorsPath = resolve(import.meta.dirname, '../../../src/IM/shared/agent-status-vectors.json');
    const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8')) as Array<{
      name: string;
      input: {
        node_status: string | null;
        health_state: 'healthy' | 'degraded' | null;
        lifecycle_disabled: boolean;
        lifecycle_stopping: boolean;
        is_deleted: boolean;
        runtime_unavailable: boolean;
      };
      expected: {
        display_status: string;
        avatar_dot: string | null;
        device_status: string;
      };
    }>;
    expect(vectors.length).toBeGreaterThanOrEqual(10);
    for (const vector of vectors) {
      const displayStatus = resolveAgentDisplayStatus({
        node_status: vector.input.node_status,
        health: vector.input.health_state ? { state: vector.input.health_state } : null,
        lifecycle_disabled: vector.input.lifecycle_disabled,
        lifecycle_stopping: vector.input.lifecycle_stopping,
        is_deleted: vector.input.is_deleted,
        runtime_unavailable: vector.input.runtime_unavailable,
      });
      expect(displayStatus, vector.name).toBe(vector.expected.display_status);
      expect(resolveAgentAvatarDot(displayStatus), vector.name).toBe(vector.expected.avatar_dot);
      expect(resolveDeviceConnectivity(vector.input.node_status), vector.name).toBe(vector.expected.device_status);
    }
  });

  it('derives lifecycle_disabled and lifecycle_stopping mutually exclusively', () => {
    expect(deriveAgentLifecycleFlags(null)).toEqual({ lifecycle_disabled: false, lifecycle_stopping: false });
    expect(deriveAgentLifecycleFlags({ desired: 'enabled', observed: 'enabled', revision: 1, applied_revision: 1 })).toEqual({
      lifecycle_disabled: false,
      lifecycle_stopping: false,
    });
    expect(deriveAgentLifecycleFlags({ desired: 'disabled', observed: 'stopping', revision: 2, applied_revision: 1 })).toEqual({
      lifecycle_disabled: false,
      lifecycle_stopping: true,
    });
    expect(deriveAgentLifecycleFlags({ desired: 'disabled', observed: 'stop_unconfirmed', revision: 2, applied_revision: 1 })).toEqual({
      lifecycle_disabled: false,
      lifecycle_stopping: true,
    });
    expect(deriveAgentLifecycleFlags({ desired: 'disabled', observed: 'disabled', revision: 2, applied_revision: 2 })).toEqual({
      lifecycle_disabled: true,
      lifecycle_stopping: false,
    });
  });

  it('returns desensitized localized labels without technical leakage', () => {
    expect(desensitizedFailureReason('model_unavailable', 'zh')).toBe('模型服务暂时不可用');
    expect(desensitizedFailureReason('auth_failed', 'en')).toContain('credentials');
  });

  it('validates agent.health.report gateway input, reply ACK, and agent.status_changed health payload', () => {
    checkNodeChatOperation('agent.health.report', {
      node_id: 'mac-mini',
      agent_id: 'personal-agent',
      state: 'degraded',
      failure_category: 'model_unavailable',
      failed_model: 'claude-opus-5-5',
      turn_id: '2793',
      detail: '503 No available accounts',
    });
    checkGatewayReply(
      'agent.health.report',
      { type: 'ack', payload: { message_type: 'agent.health.report', agent_id: 'personal-agent', state: 'degraded' } },
      { agent_id: 'personal-agent', state: 'degraded' },
    );
    expect(() =>
      validateCanonicalUserStreamEvent('agent.status_changed', {
        node_id: 'mac-mini',
        agent_id: 'personal-agent',
        status: 'degraded',
        runtime_unavailable: true,
        health: {
          state: 'degraded',
          failure_category: 'model_unavailable',
          consecutive_failures: 2,
          last_failure_at: '2026-12-10T08:33:49.340Z',
        },
      }),
    ).not.toThrow();
  });
});
