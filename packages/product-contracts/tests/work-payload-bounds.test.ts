import { describe, expect, it } from 'vitest';
import { decodeWorkEvent } from '../src/work-event-codec.js';
import {
  boundWorkEventForStorage,
  skeletonizeWorkEventForSync,
  skeletonizeWorkItemPayload,
  truncateUtf8Bytes,
  utf8Bytes,
  WORK_STORAGE_BOUNDS,
} from '../src/work-payload-bounds.js';

describe('work-payload-bounds', () => {
  it('truncates UTF-8 strings safely without splitting multi-byte characters or emojis', () => {
    const text = '你好世界🚀'.repeat(20);
    const res = truncateUtf8Bytes(text, 19);
    expect(res.truncated).toBe(true);
    expect(utf8Bytes(res.text)).toBeLessThanOrEqual(19);
    // Must not end with an unpaired surrogate or replacement char.
    expect(Buffer.from(res.text, 'utf8').toString('utf8')).toBe(res.text);
  });

  it('bounds >32 KiB text fields, strips >2 KiB base64 images, caps total event to 64 KiB, and remains decodeWorkEvent valid', () => {
    const bigStdout = 'x'.repeat(80 * 1024);
    const bigImage = `data:image/png;base64,${'A'.repeat(12_000)}`;
    const event = {
      seq: 1,
      event_id: 'ev-1',
      root_agent_id: 'a1',
      session_id: 's1',
      turn_id: 't1',
      type: 'tool_end',
      observed_at: '2026-12-19T00:00:00Z',
      payload: {
        call_id: 'c1',
        tool_name: 'bash',
        duration_ms: 420,
        output: `${bigImage}\n${bigStdout}`,
        detail: {
          stdout: bigStdout,
          stderr: 'e'.repeat(40 * 1024),
          attachments: [{ type: 'image', mimeType: 'image/png', data: 'B'.repeat(10_000) }],
        },
      },
    };
    const bounded = boundWorkEventForStorage(event);
    expect(utf8Bytes(JSON.stringify(bounded))).toBeLessThanOrEqual(WORK_STORAGE_BOUNDS.eventMaxBytes);
    expect(bounded.payload.truncated).toBe(true);
    expect(bounded.payload.images_omitted).toBe(true);
    expect(String(bounded.payload.output)).toContain('[omitted image/png base64 image');
    expect(() => decodeWorkEvent(bounded)).not.toThrow();
  });

  it('skeletonizes tool & message items to <=4 KiB while preserving operationEvidence and exempting control/permission kinds', () => {
    const toolPayload = {
      id: 'c1',
      name: 'delegate_worker',
      status: 'completed',
      duration_ms: 910,
      input: { action: 'start', worker_id: 'w1', label: 'Fix auth', prompt: 'P'.repeat(10_000) },
      output: 'O'.repeat(12_000),
      detail: {
        child_session_id: 'child-1',
        delegation_kind: 'continuable',
        native_view: 'worker',
        status: 'async_launched',
        agent: { agent_id: 'sub-1', extra_blob: 'Z'.repeat(8_000) },
        urls: { settings: '/settings/agents/sub-1' },
        stdout: 'S'.repeat(20_000),
      },
    };
    const slim = skeletonizeWorkItemPayload('tool', toolPayload);
    expect(slim.stripped).toBe(true);
    expect(slim.payload.detail_stripped).toBe(true);
    expect(utf8Bytes(JSON.stringify(slim.payload))).toBeLessThanOrEqual(WORK_STORAGE_BOUNDS.skeletonItemMaxBytes);
    expect(slim.payload.input).toMatchObject({ action: 'start', worker_id: 'w1', label: 'Fix auth' });
    expect(slim.payload.detail).toMatchObject({
      child_session_id: 'child-1',
      delegation_kind: 'continuable',
      native_view: 'worker',
      status: 'async_launched',
      agent: { agent_id: 'sub-1' },
      urls: { settings: '/settings/agents/sub-1' },
    });

    // Exempt permission & control_result verbatim
    const perm = { request_id: 'p1', status: 'pending', node_epoch: 3, lifecycle_revision: 1, options: [{ id: 'allow' }] };
    expect(skeletonizeWorkItemPayload('permission', perm)).toEqual({ payload: perm, stripped: false });
    const compact = { command: 'compact', manual: true, replaced_tokens: 12000 };
    expect(skeletonizeWorkItemPayload('control_result', compact)).toEqual({ payload: compact, stripped: false });
  });

  it('skeletonizes WorkSync wire events with valid content_sha256 and keeps structural events verbatim', () => {
    const sha = 'a'.repeat(64);
    const msg = {
      seq: 2,
      event_id: 'ev-2',
      root_agent_id: 'a1',
      session_id: 's1',
      turn_id: 't1',
      type: 'message',
      payload: { role: 'assistant', text: 'T'.repeat(2000), reasoning_content: 'R'.repeat(3000) },
    };
    const wire = skeletonizeWorkEventForSync(msg, sha);
    expect(wire.skeleton).toBe(true);
    expect(wire.content_sha256).toBe(sha);
    expect(wire.payload.detail_stripped).toBe(true);
    expect(String(wire.payload.text).length).toBe(320);
    expect(String(wire.payload.reasoning_content).length).toBe(320);
    expect(() => decodeWorkEvent(wire)).not.toThrow();

    const sent = {
      seq: 3,
      event_id: 'ev-3',
      root_agent_id: 'a1',
      session_id: 's1',
      turn_id: 't1',
      type: 'message_sent',
      payload: { message_id: 'm1', target: 'c1', text: 'hi' },
    };
    const wireSent = skeletonizeWorkEventForSync(sent, sha);
    expect(wireSent.skeleton).toBeUndefined();
    expect(wireSent.payload).toEqual(sent.payload);

    // DSH tool_end stores stdout/delegation inside presentation.detail: strip large stdout while keeping link evidence & setting detail_stripped.
    const toolEnd = {
      seq: 4,
      event_id: 'ev-4',
      root_agent_id: 'a1',
      session_id: 's1',
      turn_id: 't1',
      type: 'tool_end',
      payload: {
        call_id: 'call-1',
        name: 'bash',
        arguments: { command: 'cat log' },
        presentation: {
          summary: 'done',
          detail: { stdout: 'L'.repeat(16_000), child_session_id: 'child-9', delegation_kind: 'background' },
        },
      },
    };
    const wireTool = skeletonizeWorkEventForSync(toolEnd, sha);
    expect(wireTool.skeleton).toBe(true);
    expect(wireTool.payload.detail_stripped).toBe(true);
    expect((wireTool.payload.presentation as any).detail).toEqual({ child_session_id: 'child-9', delegation_kind: 'background' });
    expect(() => decodeWorkEvent(wireTool)).not.toThrow();

    // Preserves detail.native_view object, work_facts, error alongside detail, source_worker_id, and surrogate-safe previews.
    const nativeTool = skeletonizeWorkItemPayload('tool', {
      id: 'c-nv',
      name: 'subagent',
      status: 'failed',
      error: 'boom',
      detail: { child_session_id: 'cs-1', delegation_kind: 'continuable', native_view: { rows: [1, 2, 3] } },
      work_facts: [{ type: 'message_sent', message_id: 'm-1', conversation_id: 'c-1', text: `${'a'.repeat(319)}😀tail` }],
    });
    expect(nativeTool.stripped).toBe(true);
    expect((nativeTool.payload.detail as any).native_view).toEqual({});
    expect(nativeTool.payload.error).toBe('boom');
    const factText = String((nativeTool.payload.work_facts as any[])[0].text);
    expect(factText.length).toBe(319); // emoji surrogate pair not split!
    expect((nativeTool.payload.work_facts as any[])[0].message_id).toBe('m-1');

    const workerMsg = skeletonizeWorkItemPayload('message', {
      role: 'assistant',
      source_worker_id: 'w-9',
      text: 'x'.repeat(1000),
    });
    expect(workerMsg.payload.source_worker_id).toBe('w-9');
  });
});
