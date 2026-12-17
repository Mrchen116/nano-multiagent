import { describe, expect, it } from 'vitest';
import { DEFAULT_STICKER_PACK_ID, type RelayInput } from '@nano/product-contracts';
import { createSingleThread } from './agent-test-ports.js';
import { NodeStore } from '../src/store.js';
import { InboxStore } from '../src/inbox.js';
import { ToolReferences } from '../src/tool-references.js';

describe('PA / Agent default emoji & sticker reading', () => {
  it('projects stickers, quoted stickers, and inline emoji notes cleanly in SingleThread without bloating normal text', async () => {
    const store = new NodeStore(':memory:', 'owner');
    const submitted: any[] = [];
    const product = createSingleThread({
      store,
      agents: [{ agentId: 'a', revision: '1', mode: 'single_thread', provider: 'test', model: 'test', workspace: '/tmp' }],
      runtime: {
        async request(method, value) {
          if (method === 'session.submit') submitted.push(value);
          if (method === 'session.lookup') return { accepted: submitted.some(i => i.inputId === (value as any).inputId) };
          return { events: [], durable: true };
        },
      },
    });

    try {
      // 1. Standalone sticker message
      const stickerInput: RelayInput = {
        agent_id: 'a',
        conversation_id: 'c1',
        relay_task_id: 'r1',
        idempotency_key: 'r1',
        metadata: { conversation_type: 'direct', channel: 'web_relay' },
        message: {
          id: 'm1',
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' },
          sender_type: 'user',
          sender_user_id: 'owner',
          attachments: [],
        },
      };
      await product.receive(stickerInput);
      const stickerText = submitted[0].content.map((p: any) => p.text).join('\n');
      expect(stickerText).toContain('摸鱼中');
      expect(stickerText).toContain('Taking five');

      // 2. Inline emoji message with quote of a sticker message
      const inlineInput: RelayInput = {
        agent_id: 'a',
        conversation_id: 'c2',
        relay_task_id: 'r2',
        idempotency_key: 'r2',
        metadata: { conversation_type: 'direct', channel: 'web_relay' },
        message: {
          id: 'm2',
          content: '行吧你真厉害 [狗头]',
          reply_to: {
            message_id: 'm1',
            sender: { type: 'user', id: 'owner', user_id: 'owner', display_name: 'Owner', is_stale: null },
            content: '',
            attachments: [],
            sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'got_it' },
          },
          sender_type: 'user',
          sender_user_id: 'owner',
          attachments: [],
        },
      };
      await product.receive(inlineInput);
      const inlineText = submitted[1].content.map((p: any) => p.text).join('\n');
      expect(inlineText).toContain('行吧你真厉害 [狗头]');
      expect(inlineText).toContain('[IM Emoji meaning:');
      expect(inlineText).toContain('sarcasm');
      expect(inlineText).toContain('收到！');
      // Quoted sticker should NOT emit a spurious read_messages hint
      expect(inlineText).not.toContain('Read the original with read_messages');

      // 3. Plain message without emojis has zero extra emoji notes
      const plainInput: RelayInput = {
        agent_id: 'a',
        conversation_id: 'c3',
        relay_task_id: 'r3',
        idempotency_key: 'r3',
        metadata: { conversation_type: 'direct', channel: 'web_relay' },
        message: {
          id: 'm3',
          content: '请帮我总结一下今天的进度',
          sender_type: 'user',
          sender_user_id: 'owner',
          attachments: [],
        },
      };
      await product.receive(plainInput);
      const plainText = submitted[2].content.map((p: any) => p.text).join('\n');
      expect(plainText).not.toContain('IM Emoji meaning');
    } finally {
      await product.stop();
      store.close();
    }
  });

  it('stores pure sticker as a single Inbox part so recordQueryRead marks it read, and preserves sticker handoff & inline emoji metadata', () => {
    const store = new InboxStore(':memory:');
    try {
      const stickerInput: RelayInput = {
        relay_task_id: 'rel-sticker',
        agent_id: 'alice',
        conversation_id: 'chat-1',
        idempotency_key: 'rel-sticker',
        metadata: { conversation_type: 'direct', channel: 'web' },
        message: {
          id: 'msg-sticker',
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'got_it' },
          sender_user_id: 'owner',
          sender_type: 'user',
          attachments: [],
        },
      };
      const inlineInput: RelayInput = {
        relay_task_id: 'rel-inline',
        agent_id: 'alice',
        conversation_id: 'chat-2',
        idempotency_key: 'rel-inline',
        metadata: { conversation_type: 'direct', channel: 'web' },
        message: {
          id: 'msg-inline',
          content: '太棒了 [撒花]',
          sender_user_id: 'owner',
          sender_type: 'user',
          attachments: [],
        },
      };

      store.acceptRelay(stickerInput, true);
      store.acceptRelay(inlineInput, true);

      // recordQueryRead must accept single-part pure sticker message
      const rawQuery = { messages: [{ message_id: 'msg-sticker', complete_message: true }] };
      const projectedQuery = { messages: [{ message_id: 'm1', content: [{ type: 'sticker', sticker_id: 'got_it' }] }] };
      store.recordQueryRead('alice', 'sess-q', 'call-q', rawQuery, projectedQuery);
      expect(store.commitRead('sess-q', 'call-q', [{ type: 'text', text: JSON.stringify(projectedQuery) }], false)).toBe(true);

      // Re-accept another sticker to inspect inbox.read() + architectureHandoff()
      const stickerInput2: RelayInput = {
        ...stickerInput,
        relay_task_id: 'rel-sticker-2',
        idempotency_key: 'rel-sticker-2',
        message: { ...stickerInput.message, id: 'msg-sticker-2', sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' } },
      };
      store.acceptRelay(stickerInput2, true);
      const page = store.read('alice', 'sess-1', 'call-1', { target: 'chat-1' }) as any;
      expect(page.messages).toHaveLength(1);
      expect(page.messages[0].partial).toBeUndefined();
      expect(page.messages[0].sticker).toBeUndefined();
      expect(page.messages[0].content).toEqual([
        expect.objectContaining({
          type: 'sticker',
          pack_id: DEFAULT_STICKER_PACK_ID,
          sticker_id: 'slacking',
          label: '摸鱼中 / Taking five',
        }),
      ]);
      expect(store.commitRead('sess-1', 'call-1', [{ type: 'text', text: JSON.stringify(page) }], false, 1)).toBe(true);

      const handoff = JSON.parse(store.architectureHandoff('alice', 'sess-1'));
      expect(handoff.recent_messages[0].text).toContain('摸鱼中');

      const inlinePage = store.read('alice', 'sess-1', 'call-2', { target: 'chat-2' }) as any;
      expect(inlinePage.messages[0].emojis).toEqual([
        expect.objectContaining({ id: 'celebrate', token: '[撒花]' }),
      ]);
    } finally {
      store.close();
    }
  });

  it('projects read_messages records with inline emoji semantics and non-duplicated sticker content', () => {
    const store = new NodeStore(':memory:', 'owner');
    try {
      const refs = new ToolReferences((store as any).db);
      const inlineProjected = refs.projectMessageRecord('alice', {
        message_id: 'msg-1',
        sender: { id: 'u1', name: 'Owner', kind: 'user' },
        content: [{ type: 'text', text: '行吧 [狗头]' }],
      });
      expect(inlineProjected.emojis).toEqual([
        expect.objectContaining({ id: 'doge', token: '[狗头]' }),
      ]);

      const plainProjected = refs.projectMessageRecord('alice', {
        message_id: 'msg-2',
        sender: { id: 'u1', name: 'Owner', kind: 'user' },
        content: [{ type: 'text', text: 'plain text' }],
      });
      expect(plainProjected.emojis).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it('preserves directHumanText and interaction_contexts alongside pure stickers in SingleThread and InboxStore', async () => {
    const store = new NodeStore(':memory:', 'owner');
    const inbox = new InboxStore(':memory:');
    const submitted: any[] = [];
    const product = createSingleThread({
      store,
      agents: [{ agentId: 'alice', revision: '1', mode: 'single_thread', provider: 'test', model: 'test', workspace: '/tmp' }],
      runtime: {
        async request(method, value) {
          if (method === 'session.submit') submitted.push(value);
          if (method === 'session.lookup') return { accepted: submitted.some(i => i.inputId === (value as any).inputId) };
          return { events: [], durable: true };
        },
      },
    });
    try {
      const interactionCtx = [{ source_message_id: 'card-1', source_summary: 'Form', fields: [{ name: 'mood', label: 'Mood', value: 'chill' }] }] as any;
      const stickerWithInteraction: RelayInput = {
        relay_task_id: 'rel-ctx-1',
        agent_id: 'alice',
        conversation_id: 'chat-1',
        idempotency_key: 'rel-ctx-1',
        metadata: { conversation_type: 'direct', channel: 'web', interaction_contexts: interactionCtx },
        message: {
          id: 'msg-ctx-sticker',
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' },
          sender_user_id: 'owner',
          sender_type: 'user',
          attachments: [],
        },
      };

      await product.receive(stickerWithInteraction);
      const rendered = submitted[0].content.map((b: any) => b.text ?? '').join('\n');
      expect(rendered).toContain('摸鱼中');
      expect(rendered).toContain('Form');

      // InboxStore keeps both sticker part and interaction context part when both are present
      inbox.acceptRelay(stickerWithInteraction, true);
      const page = inbox.read('alice', 'sess-i', 'call-i', { target: 'chat-1' }) as any;
      expect(page.messages[0].content).toEqual([
        expect.objectContaining({ type: 'sticker', sticker_id: 'slacking' }),
      ]);
      expect(page.messages[0].partial).toBe(true);
    } finally {
      await product.stop();
      store.close();
      inbox.close();
    }
  });
});
