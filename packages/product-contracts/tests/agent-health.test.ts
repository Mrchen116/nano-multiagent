import { describe, expect, it } from 'vitest';
import {
  classifyAgentFailure,
  desensitizedFailureReason,
  resolveAgentPresenceStatus,
  sanitizeFailureDetail,
} from '../src/agent-health.js';
import { checkGatewayReply, checkNodeChatOperation } from '../src/im-chat-frames.js';
import { validateCanonicalUserStreamEvent } from '../src/im-user-events.js';

describe('agent-health contracts and failure classification', () => {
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
        status: 'online',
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
