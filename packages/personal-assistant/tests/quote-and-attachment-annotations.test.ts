import { describe, expect, it } from 'vitest';
import {
  formatAttachmentAnnotationAnchorLabel,
  formatAttachmentAnnotationForAgent,
  formatAttachmentAnnotationsBatchForAgent,
  projectChatReplyContext,
  type AttachmentAnnotationBatchItem,
  type AttachmentAnnotationRef,
  type RelayReply,
} from '@nano/product-contracts';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';

describe('Agent context projection for partial quotes & attachment annotations', () => {
  it('projects partial quoted_text with is_excerpt while keeping text compatibility', () => {
    const baseReply: RelayReply = {
      message_id: 'msg_0123456789abcdef',
      sender: { id: 'u1', user_id: 'u1', type: 'user', display_name: 'Alice', is_stale: null },
      content: 'Long first paragraph.\n\nCritical latency target is 200ms.',
      quoted_text: 'Critical latency target is 200ms.',
      attachments: [],
    };
    const projected = projectChatReplyContext(baseReply);
    expect(projected.text).toBe('Critical latency target is 200ms.');
    expect(projected.is_excerpt).toBe(true);

    const fullProjected = projectChatReplyContext({ ...baseReply, quoted_text: undefined });
    expect(fullProjected.text).toBe(baseReply.content);
    expect(fullProjected.is_excerpt).toBeUndefined();
  });

  it('formats all 5 attachment anchor kinds clearly for Agent consumption', () => {
    expect(formatAttachmentAnnotationAnchorLabel({ kind: 'lines', start: 12, end: 18 })).toBe('L12–18');
    expect(formatAttachmentAnnotationAnchorLabel({ kind: 'lines', start: 5, end: 5 })).toBe('L5');
    expect(formatAttachmentAnnotationAnchorLabel({ kind: 'md-section', heading_id: 'arch', heading_title: 'Architecture' })).toBe('§ Architecture');
    expect(formatAttachmentAnnotationAnchorLabel({ kind: 'csv-rows', start: 3, end: 5 })).toBe('Rows 3–5');
    expect(formatAttachmentAnnotationAnchorLabel({ kind: 'html-region', x: 10, y: 20, w: 300, h: 120, viewport_width: 600, viewport_height: 800 })).toBe('Region (10, 20, 300×120)');
    expect(formatAttachmentAnnotationAnchorLabel({ kind: 'media-timestamp', time_sec: 83 })).toBe('01:23');

    const ref: AttachmentAnnotationRef = {
      attachment_message_id: 'msg_host_1234567890abcdef',
      attachment_url: '/im/v1/conversations/c1/attachments/att_1',
      file_name: 'panel-layout.ts',
      content_type: 'text/typescript',
      anchor: { kind: 'lines', start: 12, end: 18, quote: 'const width = Math.max(340, next);' },
    };
    const formatted = formatAttachmentAnnotationForAgent(ref, { attachmentId: 'a_abc123' });
    expect(formatted).toBe(
      '[Attachment annotation on `panel-layout.ts` · L12–18 (attachment_id=a_abc123)]\n  File text (from the attachment, quoted):\n  > const width = Math.max(340, next);',
    );
  });

  it('compacts attachment_annotation IDs via ToolReferences and surfaces deduplicated header + attachment_id in Inbox.read', () => {
    const store = new NodeStore(':memory:', 'owner');
    const inbox = new InboxStore(':memory:');
    inbox.attachToolReferences(store.toolReferences);
    try {
      const ann: AttachmentAnnotationRef = {
        attachment_message_id: '1234567890abcdef1234567890abcdef',
        attachment_url: '/im/v1/conversations/conv-1/attachments/att_42',
        file_name: 'metrics.csv',
        content_type: 'text/csv',
        anchor: { kind: 'csv-rows', start: 3, end: 5, quote: 'APAC,1200,18%' },
      };

      // ToolReferences projection compacts attachment_message_id to <= 8 chars and attaches attachment_id
      const projected = store.toolReferences.projectMessageRecord('agent-a', {
        id: 'abcdef1234567890abcdef1234567890',
        content: 'Please verify APAC revenue',
        attachment_annotation: ann,
      });
      const projectedAnn = projected.attachment_annotation as Record<string, unknown>;
      expect(typeof projectedAnn.attachment_message_id).toBe('string');
      expect((projectedAnn.attachment_message_id as string).length).toBeLessThanOrEqual(8);
      expect(String(projectedAnn.attachment_id)).toMatch(/^a_/);

      // Inbox.read includes readable header with attachment_id without duplicating the structured quote
      inbox.receive({
        relay_task_id: 'rt-1',
        agent_id: 'agent-a',
        conversation_id: 'conv-1',
        idempotency_key: 'idem-1',
        metadata: { conversation_type: 'group', thread_root_message_id: '1234567890abcdef1234567890abcdef' },
        message: {
          id: 'abcdef1234567890abcdef1234567890',
          content: 'Please verify APAC revenue',
          sender_type: 'user',
          sender_user_id: 'u-alice',
          sender: { display_name: 'Alice' },
          attachments: [],
          attachment_annotation: ann,
        },
      }, true);
      const readRes = inbox.read(
        'agent-a',
        'sess-1',
        'call-1',
        { target: 'conv-1:1234567890abcdef1234567890abcdef' },
        payload => store.toolReferences.result('agent-a', 'inbox', payload, 'read') as Record<string, unknown>,
      ) as any;
      expect(readRes.messages).toHaveLength(1);
      const msg = readRes.messages[0];
      expect(msg.content[0].text).toMatch(/\[Attachment annotation on `metrics\.csv` · Rows 3–5 \(attachment_id=a_[^)]+\)\]/);
      expect(msg.content[0].text).not.toContain('APAC,1200,18%');
      expect(msg.content[1].text).toContain('Please verify APAC revenue');
      expect(msg.attachment_annotation.file_name).toBe('metrics.csv');
      expect(msg.attachment_annotation.anchor.quote).toBe('APAC,1200,18%');
      expect(msg.attachment_annotation.attachment_message_id.length).toBeLessThanOrEqual(8);
      expect(msg.attachment_annotation.attachment_id).toMatch(/^a_/);
    } finally {
      inbox.close();
      store.close();
    }
  });

  it('formats batched attachment_annotations for Agent turns and compacts all items in ToolReferences + Inbox.read', () => {
    const batch: AttachmentAnnotationBatchItem[] = [
      {
        attachment_message_id: '1234567890abcdef1234567890abcdef',
        attachment_url: '/im/v1/conversations/conv-1/attachments/att_retry',
        file_name: 'retry-policy.ts',
        content_type: 'text/typescript',
        anchor: { kind: 'lines', start: 3, end: 3, quote: 'const capped = Math.min(attempt, 6);' },
        comment: 'Extract MAX_RETRY_EXPONENT',
      },
      {
        attachment_message_id: '1234567890abcdef1234567890abcdef',
        attachment_url: '/im/v1/conversations/conv-1/attachments/att_retry',
        file_name: 'retry-policy.ts',
        content_type: 'text/typescript',
        anchor: { kind: 'lines', start: 2, end: 2, quote: 'const baseMs = 250;' },
        comment: 'Inject baseMs for tests',
      },
    ];

    const fullText = formatAttachmentAnnotationsBatchForAgent(batch, {
      attachmentIdForUrl: () => 'a_retry1',
    });
    expect(fullText).toContain('[Attachment review on `retry-policy.ts` (2 annotations, attachment_id=a_retry1)]');
    expect(fullText).toContain('1. L3:');
    expect(fullText).toContain('> const capped = Math.min(attempt, 6);');
    expect(fullText).toContain('Extract MAX_RETRY_EXPONENT');
    expect(fullText).toContain('2. L2:');
    expect(fullText).toContain('Inject baseMs for tests');

    const store = new NodeStore(':memory:', 'owner');
    const inbox = new InboxStore(':memory:');
    inbox.attachToolReferences(store.toolReferences);
    try {
      inbox.receive({
        relay_task_id: 'rt-batch-1',
        agent_id: 'agent-a',
        conversation_id: 'conv-1',
        idempotency_key: 'idem-batch-1',
        metadata: { conversation_type: 'group', thread_root_message_id: '1234567890abcdef1234567890abcdef' },
        message: {
          id: 'batchmsg1234567890abcdef12345678',
          content: '',
          sender_type: 'user',
          sender_user_id: 'u-alice',
          sender: { display_name: 'Alice' },
          attachments: [],
          attachment_annotations: batch,
        },
      }, true);

      const readRes = inbox.read(
        'agent-a',
        'sess-1',
        'call-batch-1',
        { target: 'conv-1:1234567890abcdef1234567890abcdef' },
        payload => store.toolReferences.result('agent-a', 'inbox', payload, 'read') as Record<string, unknown>,
      ) as any;
      expect(readRes.messages).toHaveLength(1);
      const msg = readRes.messages[0];
      expect(msg.content[0].text).toMatch(/\[Attachment review on `retry-policy\.ts` \(2 annotations, attachment_id=a_[^)]+\): L3, L2\]/);
      expect(msg.content[0].text).not.toContain('const baseMs = 250;');
      expect(msg.attachment_annotations).toHaveLength(2);
      expect(msg.attachment_annotations[0].attachment_message_id.length).toBeLessThanOrEqual(8);
      expect(msg.attachment_annotations[0].attachment_id).toMatch(/^a_/);
      expect(msg.attachment_annotations[1].comment).toBe('Inject baseMs for tests');
    } finally {
      inbox.close();
      store.close();
    }
  });
});
