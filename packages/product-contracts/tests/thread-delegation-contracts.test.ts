import { describe, expect, it } from 'vitest';
import {
  checkProductCall,
  decodeRuntimeInput,
  decodeRuntimeNotification,
  decodeRuntimeResult,
  productCalls,
} from '../src/runtime-rpc.js';

describe('thread delegation runtime contracts', () => {
  it('validates worker.thread.* RPC inputs and outputs', () => {
    const deliverInput = decodeRuntimeInput('worker.thread.deliver', {
      agentId: 'agent-1',
      sessionId: 'sess-1',
      workerId: 'worker-1',
      threadTarget: 'conv-1:msg-root',
      messageId: 'msg-2',
      mode: 'user_message',
      text: '[Thread message] hello',
      images: [{ mediaType: 'image/png', data: 'base64data', name: 'shot.png' }],
    });
    expect(deliverInput.mode).toBe('user_message');
    expect(deliverInput.images).toHaveLength(1);

    const deliverOut = decodeRuntimeResult('worker.thread.deliver', undefined, {
      delivered: true,
      state: 'running',
    });
    expect(deliverOut.delivered).toBe(true);

    const stopIn = decodeRuntimeInput('worker.thread.stop', {
      agentId: 'agent-1',
      sessionId: 'sess-1',
      workerId: 'worker-1',
      reason: 'stop_command',
    });
    expect(stopIn.reason).toBe('stop_command');
    expect(
      decodeRuntimeResult('worker.thread.stop', undefined, { stopped: true, state: 'interrupted' }),
    ).toEqual({ stopped: true, state: 'interrupted' });

    const releaseOut = decodeRuntimeResult('worker.thread.release', undefined, { released: true });
    expect(releaseOut.released).toBe(true);
  });

  it('validates worker.thread.terminated notification and product.call methods', () => {
    const [method, notif] = decodeRuntimeNotification('worker.thread.terminated', {
      agentId: 'agent-1',
      sessionId: 'sess-1',
      workerId: 'worker-1',
      threadTarget: 'conv-1:msg-root',
      state: 'failed',
      reason: 'crash',
    });
    expect(method).toBe('worker.thread.terminated');
    expect(notif).toMatchObject({ state: 'failed', workerId: 'worker-1' });

    const bind = productCalls['thread_delegation.bind'].input;
    const args = { worker_id: 'w-1', label: 'Task', runtime: 'dsh', thread_target: 'c_1:m_1', rebind: true };
    expect(bind.parse(args)).toEqual(args);
    expect(bind.safeParse({ ...args, rebind: 'true' }).success).toBe(false);
    for (const m of [
      'thread_delegation.bind',
      'thread_delegation.undelegate',
      'worker.thread.read',
      'worker.thread.reply',
      'worker.thread.reply.evidence',
      'worker.thread.report',
      'worker.thread.handback',
    ] as const) {
      expect(m in productCalls).toBe(true);
    }
    expect(() =>
      checkProductCall(
        'input',
        {
          method: 'thread_delegation.bind',
          args: { worker_id: 'w-1', label: 'Task', runtime: 'dsh', thread_target: 'c_1:m_1' },
        },
        undefined,
      ),
    ).not.toThrow();
  });
});
