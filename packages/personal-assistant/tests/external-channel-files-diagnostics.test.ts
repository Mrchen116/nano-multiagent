import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChannelKey, FEISHU_RESOURCE_MISSING_CHECK, FeishuPermissionError, RelayDeliveryError } from '@nano/channels';
import { ExternalChannels, GlobalAgent, InboxStore, ManagedChannels, NodeStore } from '../src/index.js';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';

describe('External channel files: WeChat outbound owner DM, internal_shadow_only, and ManagedChannels diagnostics', () => {
  it('delivers WeChat owner DM local_files with shadow mirror and keeps internal_shadow_only inside IM without sending back to WeChat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-wx-files-'));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const inbox = new InboxStore(join(dir, 'global.sqlite3'));
    const shadowFrames: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const uploadedPaths: string[] = [];
    const wechatSent: Array<{ chatId: string; text: string; files?: unknown[] }> = [];
    const imSent: Array<{ conversationId: string; text: string; attachments?: unknown[] }> = [];

    const pdfPath = join(dir, 'report.pdf');
    await writeFile(pdfPath, Buffer.from('%PDF-1.4\nhello\n%%EOF\n', 'utf8'));

    const external = new ExternalChannels(join(dir, 'external.sqlite3'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      store,
      collaborationScope: () => 'owner_only',
      relay: {
        ready: true,
        request: async (type, payload) => {
          shadowFrames.push({ type, payload });
          if (type === 'node.streaming_delta' && payload.kind === 'turn_start') {
            return { type: 'ack', payload: { message_id: `sh_${shadowFrames.length}` } };
          }
          if (type === 'node.message.send') {
            imSent.push({
              conversationId: String(payload.conversation_id ?? ''),
              text: String(payload.content ?? ''),
              attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
            });
            return { type: 'ack', payload: { message_id: `im_msg_${imSent.length}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
      im: async path => {
        if (path.startsWith('/im/v1/conversations/external/find-or-create')) return { id: 'c_wx_shadow' };
        if (path.includes('/attachments?')) {
          uploadedPaths.push(path);
          return { url: '/im/v1/conversations/c_wx_shadow/attachments/att_1', content_type: 'application/pdf', file_name: 'report.pdf' };
        }
        return { id: 'im_1' };
      },
      receive: async () => {},
      permission: async () => {},
      onError: err => { throw err; },
    });

    const target = 'external:g1:wechat:wx_bot_1:dm:wx_owner_1';
    external.add('g1', {
      config: { appId: 'wx_bot_1', ownerOpenId: 'wx_owner_1' },
      send: async (chatId, text, _op, _card, _imgs, files) => {
        wechatSent.push({ chatId, text, files });
        return 'wx_out_1';
      },
      reaction: async () => 'rx',
      image: async () => ({ data: Buffer.alloc(0), mediaType: 'image/png' }),
      updateCard: async () => {},
    }, 'wechat');
    const extState = (external as unknown as { state: { saveChat(c: unknown): void } }).state;
    extState.saveChat({
      id: target,
      agentId: 'g1',
      provider: 'wechat',
      appId: 'wx_bot_1',
      chatId: 'wx_owner_1',
      isGroup: false,
      sourceId: 'wechat:wx_bot_1:dm:wx_owner_1',
      shadowId: 'c_wx_shadow',
      contextToken: 'ctx_tok_1',
    });
    store.aliasConversation('g1', 'c_wx_shadow', target);

    const agentCfg: AgentConfiguration = {
      agentId: 'g1',
      displayName: 'Global',
      mode: 'global',
      collaborationScope: 'owner_only',
    };
    const runtime: RuntimePort = {
      request: async () => ({ events: [], durable: true }),
      onNotification: () => () => {},
    };
    const globalAgent = new GlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner-1',
      agents: [agentCfg],
      store,
      inbox,
      runtime,
      relay: external,
      image: async () => '',
      stageExternalImage: input => external.stageOutboundImage(input),
      stageExternalFile: input => external.stageOutboundFile(input),
      uploadAttachment: async input => ({
        url: `/im/v1/conversations/${input.conversationId}/attachments/im_f1`,
        content_type: 'application/pdf',
        file_name: 'report.pdf',
      }),
      onError: err => { throw err; },
    });

    try {
      store.bind({ agentId: 'g1', conversationId: 'global:g1', sessionId: 'sess-g1', ownerId: 'owner-1', cwd: dir, revision: '1' });
      // 1. WeChat owner DM allows outbound PDF file under owner_only scope
      const sent = await globalAgent.call({
        method: 'send_message',
        args: { target, text: '微信发你PDF', local_files: [pdfPath] },
        operationId: 'op_wx_pdf',
        callId: 'c1',
        sessionId: 'sess-g1',
        rootSessionId: 'sess-g1',
        agentId: 'g1',
        ownerId: 'owner-1',
      }) as { status: string };
      expect(sent.status).toBe('sent');
      expect(wechatSent).toHaveLength(1);
      expect(wechatSent[0].files).toHaveLength(1);
      await external.recover('g1');
      expect(uploadedPaths.some(p => p.includes('/attachments?') && p.includes('file=1'))).toBe(true);
      expect(shadowFrames.some(f => f.type === 'node.streaming_delta' && f.payload.kind === 'message_completed' && String(f.payload.final_content ?? '').includes('微信发你PDF'))).toBe(true);

      // 2. internal_shadow_only reply triggered from internal IM stays inside Crewden IM shadow conversation and never writes back to WeChat
      inbox.receive({
        relay_task_id: 'im_shadow_trig_1',
        idempotency_key: 'im_shadow_trig_1',
        agent_id: 'g1',
        conversation_id: 'c_wx_shadow',
        metadata: { conversation_type: 'direct', trigger_source: 'im' },
        message: { id: 'm_im_trig', content: '就在IM里发给我', sender_type: 'user', sender_user_id: 'owner-1', attachments: [], created_at: new Date().toISOString() },
      }, true);
      const imPage = inbox.read('g1', 'sess-g1', 'read_im_1', { target: 'c_wx_shadow' });
      inbox.commitRead('sess-g1', 'read_im_1', [{ type: 'text', text: JSON.stringify(imPage) }], false);
      const shadowBefore = shadowFrames.length;
      const imOnly = await globalAgent.call({
        method: 'send_message',
        args: { target: 'c_wx_shadow', text: '仅在IM内补充一份PDF', local_files: [pdfPath] },
        operationId: 'op_wx_im_only',
        callId: 'c2',
        sessionId: 'sess-g1',
        rootSessionId: 'sess-g1',
        agentId: 'g1',
        ownerId: 'owner-1',
      }) as { status: string };
      expect(imOnly.status).toBe('sent');
      expect(wechatSent).toHaveLength(1);
      expect(shadowFrames.slice(shadowBefore).some(f => f.type === 'node.streaming_delta' && f.payload.kind === 'message_completed' && String(f.payload.final_content ?? '').includes('仅在IM内补充一份PDF'))).toBe(true);

      // 3. Text-only Phase 1 deterministic not-sent (e.g. missing WeChat context_token) settles rejected, not unknown (G1-F5)
      external.add('g1', {
        config: { appId: 'wx_bot_1', ownerOpenId: 'wx_owner_1' },
        send: async () => {
          throw new RelayDeliveryError('Missing WeChat context_token', 'not-sent', 'wechat_missing_context_token');
        },
        reaction: async () => 'rx',
        image: async () => ({ data: Buffer.alloc(0), mediaType: 'image/png' }),
        updateCard: async () => {},
      }, 'wechat');
      const textNotSent = await globalAgent.call({
        method: 'send_message',
        args: { target, text: '纯文字缺上下文' },
        operationId: 'op_wx_text_not_sent',
        callId: 'c3',
        sessionId: 'sess-g1',
        rootSessionId: 'sess-g1',
        agentId: 'g1',
        ownerId: 'owner-1',
      }) as { status: string; reason?: string };
      expect(textNotSent.status).toBe('not_sent');
      expect(textNotSent.reason).toContain('context_token');
      expect(inbox.publication('op_wx_text_not_sent')?.state).toBe('rejected');
    } finally {
      await external.stop();
      inbox.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('forwards structured Feishu limited diagnostics through ManagedChannels without flattening checks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-mc-diag-'));
    const sentFrames: Array<{ type: string; payload: Record<string, unknown> }> = [];
    let emitStatus!: (report: unknown) => void;
    const key = await ChannelKey.load(join(dir, 'key.pem'));
    const managed = new ManagedChannels(join(dir, 'channels.sqlite3'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      key,
      hasAgent: () => true,
      relay: {
        ready: true,
        request: async (type, payload) => {
          sentFrames.push({ type, payload });
          if (type === 'channel.reconcile.result') return { type: 'ack', payload: { head_outcome: 'accepted' } };
          return { type: 'ack', payload: {} };
        },
      },
      create: (_channel, _secret, callbacks) => {
        emitStatus = callbacks.status;
        return { start: async () => {}, stop: () => {} };
      },
      remove: () => {},
      onError: err => { throw err; },
    });

    try {
      const fp = createHash('sha256').update('feishu\0cli_a1').digest('hex');
      const envelope = key.seal(
        { app_secret: 'sec_a1' },
        { owner_id: 'owner-1', node_id: 'node-1', agent_id: 'a1', channel_id: 'feishu:a1', provider: 'feishu', credential_revision: 1 },
      );
      await managed.handle({
        type: 'channel.reconcile',
        payload: {
          request_id: 'req-mc-1',
          owner_id: 'owner-1',
          node_id: 'node-1',
          manifest_revision: 1,
          channels: [{
            channel_id: 'feishu:a1',
            agent_id: 'a1',
            node_id: 'node-1',
            provider: 'feishu',
            enabled: true,
            config: { app_id: 'cli_a1' },
            provider_runtime: {},
            credential_key_id: key.registration.credential_key_id,
            credential_revision: 1,
            channel_revision: 1,
            provider_identity_revision: 1,
            provider_identity_fingerprint: fp,
            credential_envelope: envelope,
          }],
          removals: [],
        },
      });
      emitStatus({
        state: 'ready',
        code: 'missing_resource_scope',
        message: 'Feishu connected (missing im:resource)',
        diagnosticsState: 'limited',
        checks: [FEISHU_RESOURCE_MISSING_CHECK],
      });
      await managed.flush();
      const limitedFrame = sentFrames.find(f => f.type === 'channel.status' && f.payload.diagnostics_state === 'limited');
      expect(limitedFrame?.payload).toMatchObject({
        connection_state: 'connected',
        diagnostics_state: 'limited',
        checks: [FEISHU_RESOURCE_MISSING_CHECK],
      });
    } finally {
      await managed.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('delivers deterministic Feishu inbound file failure notice to both Feishu and IM shadow even on PA first message without shadowId (G1-F2)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-pa-in-fail-'));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const feishuReplies: string[] = [];
    const shadowFrames: Array<{ type: string; payload: Record<string, unknown> }> = [];
    let personalDeliveryCalls = 0;

    const external = new ExternalChannels(join(dir, 'external.sqlite3'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      store,
      personalAgent: () => true,
      personalDelivery: async () => {
        personalDeliveryCalls += 1;
        throw new RelayDeliveryError('Should not route deterministic system notice through PA review', 'not-sent');
      },
      relay: {
        ready: true,
        request: async (type, payload) => {
          shadowFrames.push({ type, payload });
          if (type === 'node.system_message' || (type === 'node.streaming_delta' && payload.kind === 'turn_start')) {
            return { type: 'ack', payload: { message_id: `sh_${shadowFrames.length}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
      im: async path => {
        if (path.startsWith('/im/v1/conversations/external/find-or-create')) return { id: 'c_pa_first_shadow' };
        return { id: 'im_in_1' };
      },
      receive: async () => {},
      permission: async () => {},
      onError: err => { throw err; },
    });

    external.add('pa1', {
      config: { appId: 'app_pa1', botOpenId: 'ou_bot', ownerOpenId: 'ou_owner' },
      send: async (_chatId, text) => {
        feishuReplies.push(text);
        return `om_err_${feishuReplies.length}`;
      },
      reaction: async () => 'rx',
      image: async () => ({ data: Buffer.alloc(0), mediaType: 'image/png' }),
      file: async () => { throw new FeishuPermissionError('im:resource', 99991672); },
      updateCard: async () => {},
    }, 'feishu');

    try {
      await external.receive('pa1', {
        messageId: 'om_first_file',
        chatId: 'oc_first_dm',
        chatType: 'p2p',
        senderId: 'ou_peer_1',
        text: '',
        parts: [{ type: 'file', key: 'fk_first', fileName: 'secret.xlsx' }],
      }, 'feishu');
      await external.recover('pa1');
      expect(personalDeliveryCalls).toBe(0);
      expect(feishuReplies.some(t => t.includes('im:resource'))).toBe(true);
      expect(shadowFrames.some(f =>
        f.type === 'node.system_message'
        && String(f.payload.text ?? '').includes('im:resource')
        && (f.payload.system_notice as Record<string, unknown> | undefined)?.kind === 'inbound_media_rejected'
        && (f.payload.system_notice as Record<string, unknown> | undefined)?.source_agent_id === 'pa1',
      )).toBe(true);
    } finally {
      await external.stop();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
