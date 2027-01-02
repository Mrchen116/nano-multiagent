import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FeishuFileValidationError,
  FeishuPermissionError,
  RelayDeliveryError,
  type FeishuMessage,
  type FeishuOutboundFile,
  type ProtocolFrame,
} from '@nano/channels';
import type { AgentConfiguration, RelayInput, RuntimePort } from '@nano/product-contracts';
import { ExternalChannels } from '../src/external.js';
import { GlobalAgent } from '../src/global-agent.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { createSingleThread } from './agent-test-ports.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
);

describe('External channel bidirectional files, group local_images, and safety boundaries', () => {
  it('supports Feishu inbound file download, offline autonomy, BLOB release after mirror, scope_skipped silence, and deterministic failure feedback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-feishu-in-'));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const dbPath = join(dir, 'external.sqlite3');
    let online = false;
    let scope: 'team' | 'owner_only' = 'team';
    let downloadBehavior: 'ok' | 'too_large' | 'perm_denied' = 'ok';
    const admitted: RelayInput[] = [];
    const sentToFeishu: Array<{ chatId: string; text: string; files?: FeishuOutboundFile[] }> = [];
    const mirroredBodies: Array<Record<string, unknown>> = [];
    const fileBytes = Buffer.from('col1,col2\n1,2\n', 'utf8');

    const external = new ExternalChannels(dbPath, {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      store,
      collaborationScope: () => scope,
      relay: {
        get ready() { return online; },
        request: async (type, payload): Promise<ProtocolFrame> => {
          if (type === 'node.system_message' || (type === 'node.streaming_delta' && payload.kind === 'turn_start')) {
            return { type: 'ack', payload: { message_id: `im_out_${Date.now()}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
      im: async (path, init) => {
        if (path.startsWith('/im/v1/conversations/external/find-or-create')) return { id: 'c_fs_shadow' };
        if (path.startsWith('/im/v1/uploads')) {
          return { url: '/im/v1/conversations/c_fs_shadow/attachments/att_in_1', file_name: 'sheet.csv', content_type: 'text/csv' };
        }
        if (init?.body && typeof init.body === 'string') {
          mirroredBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return { id: `im_in_${mirroredBodies.length}` };
      },
      receive: async input => { admitted.push(input); },
      permission: async () => {},
      onError: () => {},
    });

    external.add('agent-1', {
      config: { appId: 'app_fs', botOpenId: 'ou_bot', ownerOpenId: 'ou_owner' },
      send: async (chatId, text, _op, _card, _imgs, files) => {
        sentToFeishu.push({ chatId, text, files });
        return `om_reply_${sentToFeishu.length}`;
      },
      reaction: async () => 'rx_1',
      image: async () => ({ data: PNG_1X1, mediaType: 'image/png' }),
      file: async () => {
        if (downloadBehavior === 'too_large') throw new FeishuFileValidationError('too large', 'feishu_file_too_large');
        if (downloadBehavior === 'perm_denied') throw new FeishuPermissionError('im:resource', 99991672);
        return { data: fileBytes, mediaType: 'application/octet-stream' };
      },
      updateCard: async () => {},
    }, 'feishu');

    try {
      // 1. Offline Feishu inbound file is staged locally, inferred as text/csv, and resolvable before IM mirroring
      const inboundFile: FeishuMessage = {
        messageId: 'om_f1',
        chatId: 'oc_dm_1',
        senderId: 'ou_owner',
        isGroup: false,
        mentioned: false,
        time: '1700000001000',
        parts: [{ type: 'file', key: 'fk_1', fileName: 'sheet.csv' }],
      };
      await external.receive('agent-1', inboundFile, 'feishu');
      expect(admitted).toHaveLength(1);
      expect(admitted[0]!.message.attachments).toEqual([
        { url: 'external:agent-1:app_fs:om_f1:fk_1', content_type: 'text/csv', file_name: 'sheet.csv' },
      ]);
      const staged = external.resolveAttachment('external:agent-1:app_fs:om_f1:fk_1', 'agent-1');
      expect(staged.source).toBe('staged');
      if (staged.source === 'staged') expect(staged.data).toEqual(fileBytes);

      // Bring IM online -> mirror completes -> local BLOB released to 0 bytes -> resolves to canonical IM URL
      online = true;
      await external.recover('agent-1');
      const mirrored = external.resolveAttachment('external:agent-1:app_fs:om_f1:fk_1', 'agent-1');
      expect(mirrored).toMatchObject({
        source: 'mirrored',
        canonicalUrl: '/im/v1/conversations/c_fs_shadow/attachments/att_in_1',
        fileName: 'sheet.csv',
      });
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const blobRow = db.prepare('SELECT octet_length(data) AS len, blob_released AS rel FROM images WHERE url=?').get('external:agent-1:app_fs:om_f1:fk_1') as { len: number; rel: number };
      db.close();
      expect(blobRow).toEqual({ len: 0, rel: 1 });
      // Standalone file shadow message has empty text (no [图片] placeholder)
      expect(mirroredBodies[0]?.content).toBe('');

      // 2. Deterministic inbound file failure (>25 MiB & im:resource) reports readable notice to Feishu without looping
      downloadBehavior = 'too_large';
      await external.receive('agent-1', { ...inboundFile, messageId: 'om_f2', parts: [{ type: 'file', key: 'fk_2', fileName: 'huge.zip' }] }, 'feishu');
      expect(sentToFeishu.at(-1)?.text).toContain('超过 25 MiB 上限');

      downloadBehavior = 'perm_denied';
      await external.receive('agent-1', { ...inboundFile, messageId: 'om_f3', parts: [{ type: 'file', key: 'fk_3', fileName: 'doc.pdf' }] }, 'feishu');
      expect(sentToFeishu.at(-1)?.text).toContain('im:resource');

      // 3. scope_skipped (owner_only in group) & contextOnly NEVER download or send error notices to Feishu
      const priorSentCount = sentToFeishu.length;
      scope = 'owner_only';
      await external.receive('agent-1', {
        messageId: 'om_grp_skip',
        chatId: 'oc_grp_1',
        senderId: 'ou_colleague',
        isGroup: true,
        mentioned: true,
        time: '1700000005000',
        parts: [{ type: 'file', key: 'fk_skip', fileName: 'secret.pdf' }],
      }, 'feishu');
      scope = 'team';
      await external.receive('agent-1', {
        messageId: 'om_grp_ctx',
        chatId: 'oc_grp_1',
        senderId: 'ou_colleague',
        isGroup: true,
        mentioned: false,
        contextOnly: true,
        time: '1700000006000',
        parts: [{ type: 'file', key: 'fk_ctx', fileName: 'history.pdf' }],
      }, 'feishu');
      expect(sentToFeishu).toHaveLength(priorSentCount);
    } finally {
      await external.stop();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('delivers combined local_images + local_files on Feishu team group with held_for_revalidation, Phase 1 not-sent cleanup, and scope blocking', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-feishu-grp-'));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const inbox = new InboxStore(join(dir, 'global.sqlite3'));
    const imgPath = join(dir, 'chart.png');
    const csvPath = join(dir, 'summary.csv');
    await writeFile(imgPath, PNG_1X1);
    await writeFile(csvPath, 'metric,val\nlatency,12\n');

    let scope: 'team' | 'project' = 'team';
    let failPhase1 = false;
    const sentPayloads: Array<{ text: string; images?: unknown[]; files?: FeishuOutboundFile[] }> = [];
    const shadowFrames: Array<Record<string, unknown>> = [];
    const uploadedPaths: string[] = [];

    const external = new ExternalChannels(join(dir, 'external.sqlite3'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      store,
      collaborationScope: () => scope,
      globalAgent: () => true,
      relay: {
        ready: true,
        request: async (type, payload): Promise<ProtocolFrame> => {
          if (type === 'node.streaming_delta') {
            shadowFrames.push(payload);
            if (payload.kind === 'turn_start') return { type: 'ack', payload: { message_id: `im_msg_${shadowFrames.length}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
      im: async path => {
        uploadedPaths.push(path);
        if (path.startsWith('/im/v1/conversations/external/find-or-create')) return { id: 'c_fs_grp' };
        if (path.includes('/attachments?')) {
          return { url: '/im/v1/conversations/c_fs_grp/attachments/a1', content_type: 'text/csv', file_name: 'summary.csv' };
        }
        if (path.includes('/images?')) {
          return { url: '/im/v1/conversations/c_fs_grp/images/i1', content_type: 'image/png', file_name: 'chart.png' };
        }
        return { id: 'im_in_grp' };
      },
      receive: async () => {},
      permission: async () => {},
      onError: () => {},
    });

    external.add('g1', {
      config: { appId: 'app_fs', botOpenId: 'ou_bot', ownerOpenId: 'ou_owner' },
      send: async (_chatId, text, _op, _card, images, files) => {
        if (failPhase1) throw new FeishuPermissionError('im:resource', 99991672);
        sentPayloads.push({ text, images, files });
        return `om_out_${sentPayloads.length}`;
      },
      reaction: async () => 'rx',
      image: async () => ({ data: PNG_1X1, mediaType: 'image/png' }),
      updateCard: async () => {},
    }, 'feishu');

    const agentCfg: AgentConfiguration = {
      agentId: 'g1',
      displayName: 'G1',
      mode: 'global',
      collaborationScope: 'team',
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
      onError: () => {},
    });

    try {
      // Seed Feishu group conversation via inbound mention
      await external.receive('g1', {
        messageId: 'om_m1',
        chatId: 'oc_group_1',
        senderId: 'ou_alice',
        isGroup: true,
        mentioned: true,
        time: '1700000010000',
        chatName: '研发群',
        parts: [{ type: 'text', text: '@G1 发一下图表和汇总表' }],
      }, 'feishu');
      await external.recover('g1');

      store.bind({ agentId: 'g1', conversationId: 'global:g1', sessionId: 'sess-g1', ownerId: 'owner-1', cwd: dir, revision: '1' });
      const groupTarget = 'external:g1:feishu:app_fs:group:oc_group_1';

      // 1. Send BOTH local_images and local_files to Feishu team group in one call (no key collision!)
      const res = await globalAgent.call({
        method: 'send_message',
        args: { target: groupTarget, text: '图表与汇总表如下', local_images: [imgPath], local_files: [csvPath] },
        operationId: 'op_grp_both',
        callId: 'call_1',
        sessionId: 'sess-g1',
        rootSessionId: 'sess-g1',
        agentId: 'g1',
        ownerId: 'owner-1',
      }) as { status: string; message_id: string };
      expect(res.status).toBe('sent');
      expect(sentPayloads).toHaveLength(1);
      expect(sentPayloads[0]!.images).toHaveLength(1);
      expect(sentPayloads[0]!.files).toHaveLength(1);
      expect(sentPayloads[0]!.files![0]!.fileName).toBe('summary.csv');

      await external.recover('g1');
      expect(uploadedPaths.some(p => p.includes('/images?') && p.includes('screenshot=1'))).toBe(true);
      expect(uploadedPaths.some(p => p.includes('/attachments?') && p.includes('file=1'))).toBe(true);

      // 2. Phase 1 deterministic not-sent (missing im:resource) returns not_sent and leaves ZERO orphan shadow turn_start frames
      const framesBeforeFail = shadowFrames.length;
      failPhase1 = true;
      const failRes = await globalAgent.call({
        method: 'send_message',
        args: { target: groupTarget, text: '再发一份', local_files: [csvPath] },
        operationId: 'op_grp_p1_fail',
        callId: 'call_2',
        sessionId: 'sess-g1',
        rootSessionId: 'sess-g1',
        agentId: 'g1',
        ownerId: 'owner-1',
      }) as { status: string; reason: string };
      expect(failRes.status).toBe('not_sent');
      expect(failRes.reason).toContain('im:resource');
      await external.recover('g1');
      expect(shadowFrames).toHaveLength(framesBeforeFail);
      failPhase1 = false;

      // 3. held_for_revalidation triggers when Feishu group has unread blocking message
      inbox.receive({
        relay_task_id: 'unread_grp_1',
        idempotency_key: 'unread_grp_1',
        agent_id: 'g1',
        conversation_id: groupTarget,
        metadata: { conversation_type: 'group', channel: 'feishu', addressed_to_agent: true },
        message: { id: 'm_new', content: '等等先别发', sender_type: 'user', sender_user_id: 'ou_alice', attachments: [], created_at: new Date().toISOString() },
      }, true);
      const heldRes = await globalAgent.call({
        method: 'send_message',
        args: { target: groupTarget, text: '过时草稿', local_files: [csvPath] },
        operationId: 'op_grp_held',
        callId: 'call_3',
        sessionId: 'sess-g1',
        rootSessionId: 'sess-g1',
        agentId: 'g1',
        ownerId: 'owner-1',
      }) as { status: string };
      expect(heldRes.status).toBe('held_for_revalidation');
      expect(sentPayloads).toHaveLength(1);

      // 4. Project scope blocks non-owner Feishu group file send before platform dispatch
      const page = inbox.read('g1', 'sess-g1', 'read_grp_1', { target: groupTarget });
      inbox.commitRead('sess-g1', 'read_grp_1', [{ type: 'text', text: JSON.stringify(page) }], false);
      scope = 'project';
      agentCfg.collaborationScope = 'project';
      await expect(
        globalAgent.call({
          method: 'send_message',
          args: { target: groupTarget, text: '越界外发', local_files: [csvPath] },
          operationId: 'op_grp_scope',
          callId: 'call_4',
          sessionId: 'sess-g1',
          rootSessionId: 'sess-g1',
          agentId: 'g1',
          ownerId: 'owner-1',
        }),
      ).rejects.toThrow(/Project scope/i);
      expect(sentPayloads).toHaveLength(1);
    } finally {
      await external.stop();
      inbox.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('handles Feishu inbound image deterministic failures symmetrically, preserves contextOnly history images, skips scope_skipped images, and cleans partial blobs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-feishu-img-sym-'));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const dbPath = join(dir, 'external.sqlite3');
    let scope: 'team' | 'owner_only' = 'team';
    let imageBehavior: 'ok' | 'perm_denied' | 'empty' | 'oversized' | 'second_fails' = 'perm_denied';
    let imageCalls = 0;
    const admitted: RelayInput[] = [];
    const sentNotices: string[] = [];
    const removedReactions: string[] = [];
    const loggedErrors: unknown[] = [];
    const mirroredBodies: Array<Record<string, unknown>> = [];

    const external = new ExternalChannels(dbPath, {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      store,
      collaborationScope: () => scope,
      relay: {
        ready: true,
        request: async (type, payload): Promise<ProtocolFrame> => {
          if (type === 'node.system_message' || (type === 'node.streaming_delta' && payload.kind === 'turn_start')) {
            return { type: 'ack', payload: { message_id: `im_out_${Date.now()}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
      im: async (path, init) => {
        if (path.startsWith('/im/v1/conversations/external/find-or-create')) return { id: 'c_fs_img_shadow' };
        if (path.startsWith('/im/v1/uploads')) {
          return { url: '/im/v1/conversations/c_fs_img_shadow/images/img_in_1', file_name: 'image.png', content_type: 'image/png' };
        }
        if (init?.body && typeof init.body === 'string') {
          mirroredBodies.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return { id: `im_in_${mirroredBodies.length}` };
      },
      receive: async input => { admitted.push(input); },
      permission: async () => {},
      onError: err => { loggedErrors.push(err); },
    });

    external.add('agent-1', {
      config: { appId: 'app_fs', botOpenId: 'ou_bot', ownerOpenId: 'ou_owner' },
      send: async (_chatId, text) => {
        sentNotices.push(text);
        return `om_notice_${sentNotices.length}`;
      },
      reaction: async (_msgId, reactionId) => {
        if (reactionId) {
          removedReactions.push(reactionId);
          return undefined;
        }
        return `rx_${removedReactions.length + 1}`;
      },
      image: async (_msgId, key) => {
        imageCalls++;
        if (imageBehavior === 'perm_denied') throw new FeishuPermissionError('im:resource', 99991672);
        if (imageBehavior === 'empty') throw new FeishuFileValidationError('Feishu image is empty (0 bytes)', 'feishu_image_empty');
        if (imageBehavior === 'oversized') throw new FeishuFileValidationError('Feishu image exceeds 20971520 bytes', 'feishu_image_too_large');
        if (imageBehavior === 'second_fails' && key === 'img_2') {
          throw new FeishuFileValidationError('Feishu image exceeds 20971520 bytes', 'feishu_image_too_large');
        }
        return { data: PNG_1X1, mediaType: 'image/png' };
      },
      file: async () => {
        throw new FeishuFileValidationError('Feishu file exceeds 26214400 bytes', 'feishu_file_too_large');
      },
      updateCard: async () => {},
    }, 'feishu');

    try {
      // 1. Missing im:resource, 0-byte, and >20 MiB inbound images all settle cleanly with user notice, reaction removal, and scope_skipped mirror
      for (const [idx, mode, expectedSubstr] of [
        [1, 'perm_denied', 'im:resource'],
        [2, 'empty', '0 字节'],
        [3, 'oversized', '超过 20 MiB 上限'],
      ] as const) {
        imageBehavior = mode;
        await external.receive('agent-1', {
          messageId: `om_img_fail_${idx}`,
          chatId: 'oc_dm_1',
          senderId: 'ou_owner',
          isGroup: false,
          mentioned: false,
          time: String(1700000000000 + idx * 1000),
          parts: [{ type: 'image', key: `img_k_${idx}` }],
        }, 'feishu');
        expect(sentNotices.at(-1)).toContain(expectedSubstr);
      }
      await external.recover('agent-1');
      expect(admitted).toHaveLength(0);
      expect(removedReactions).toHaveLength(3);
      expect(mirroredBodies.slice(0, 3).every(b => (b.provider_facts as Record<string, unknown>)?.scope_skipped === true)).toBe(true);
      expect(mirroredBodies.slice(0, 3).every(b => b.content === '[图片]')).toBe(true);

      // 2. Multi-image post where image 1 downloads and image 2 fails deterministically cleans up image 1's unmirrored staging BLOB
      imageBehavior = 'second_fails';
      await external.receive('agent-1', {
        messageId: 'om_img_multi_fail',
        chatId: 'oc_dm_1',
        senderId: 'ou_owner',
        isGroup: false,
        mentioned: false,
        time: '1700000004000',
        parts: [
          { type: 'text', text: '看看这两张图' },
          { type: 'image', key: 'img_1' },
          { type: 'image', key: 'img_2' },
        ],
      }, 'feishu');
      await external.recover('agent-1');
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const pendingRows = db.prepare('SELECT id FROM inbound WHERE accepted=0').all();
      const orphanMultiBlob = db.prepare("SELECT url FROM images WHERE inbound_id='external:agent-1:app_fs:om_img_multi_fail'").all();
      db.close();
      expect(pendingRows).toHaveLength(0);
      expect(orphanMultiBlob).toHaveLength(0);

      // 3. scope_skipped (owner_only group) NEVER downloads images or sends error notices
      const noticesBeforeSkip = sentNotices.length;
      imageCalls = 0;
      imageBehavior = 'perm_denied';
      scope = 'owner_only';
      await external.receive('agent-1', {
        messageId: 'om_img_scope_skip',
        chatId: 'oc_grp_1',
        senderId: 'ou_colleague',
        isGroup: true,
        mentioned: true,
        time: '1700000005000',
        parts: [{ type: 'image', key: 'img_skip' }],
      }, 'feishu');
      expect(imageCalls).toBe(0);
      expect(sentNotices).toHaveLength(noticesBeforeSkip);

      // 4. contextOnly (team group history): valid image is still preserved as group context; deterministic failure degrades quietly
      scope = 'team';
      imageBehavior = 'ok';
      await external.receive('agent-1', {
        messageId: 'om_img_ctx_ok',
        chatId: 'oc_grp_1',
        senderId: 'ou_colleague',
        isGroup: true,
        mentioned: false,
        contextOnly: true,
        time: '1700000006000',
        parts: [{ type: 'image', key: 'img_ctx_ok' }],
      }, 'feishu');
      expect(admitted).toHaveLength(1);
      expect(admitted[0]!.message.attachments).toHaveLength(1);

      const noticesBeforeCtxFail = sentNotices.length;
      const errorsBeforeCtxFail = loggedErrors.length;
      imageBehavior = 'perm_denied';
      await external.receive('agent-1', {
        messageId: 'om_img_ctx_fail',
        chatId: 'oc_grp_1',
        senderId: 'ou_colleague',
        isGroup: true,
        mentioned: false,
        contextOnly: true,
        time: '1700000007000',
        parts: [{ type: 'image', key: 'img_ctx_fail' }],
      }, 'feishu');
      expect(sentNotices).toHaveLength(noticesBeforeCtxFail);
      expect(loggedErrors.length).toBeGreaterThan(errorsBeforeCtxFail);
      // Standalone failed image has no surviving text or attachment -> scope_skipped=true (not admitted as empty turn)
      expect(admitted).toHaveLength(1);

      // 5. Real-time unmentioned team group Post (text + failing image) preserves text with pruned content_parts; standalone failing file becomes scope_skipped
      const noticesBeforeUnmentioned = sentNotices.length;
      const errorsBeforeUnmentioned = loggedErrors.length;
      imageBehavior = 'perm_denied';
      await external.receive('agent-1', {
        messageId: 'om_grp_unmentioned_post',
        chatId: 'oc_grp_1',
        senderId: 'ou_colleague',
        isGroup: true,
        mentioned: false,
        time: '1700000008000',
        parts: [
          { type: 'text', text: '大家看下今天发布进度' },
          { type: 'image', key: 'img_unmentioned' },
        ],
      }, 'feishu');
      await external.receive('agent-1', {
        messageId: 'om_grp_unmentioned_file',
        chatId: 'oc_grp_1',
        senderId: 'ou_colleague',
        isGroup: true,
        mentioned: false,
        time: '1700000009000',
        parts: [{ type: 'file', key: 'fk_unmentioned', fileName: 'huge.zip' }],
      }, 'feishu');
      await external.recover('agent-1');
      expect(sentNotices).toHaveLength(noticesBeforeUnmentioned);
      expect(loggedErrors.length).toBeGreaterThanOrEqual(errorsBeforeUnmentioned + 2);
      expect(admitted).toHaveLength(2);
      expect(admitted[1]!.message.content).toBe('大家看下今天发布进度');
      expect(admitted[1]!.message.attachments).toHaveLength(0);
      expect(admitted[1]!.metadata.scope_skipped).toBe(false);
      expect(admitted[1]!.metadata.content_parts).toEqual([{ type: 'text', text: '大家看下今天发布进度' }]);
      // Mirrored standalone skipped/degraded media carry readable placeholders and scope_skipped=true
      expect(mirroredBodies.some(b => b.content === '[图片]' && (b.provider_facts as Record<string, unknown>)?.scope_skipped === true)).toBe(true);
      expect(mirroredBodies.some(b => b.content === '[文件: huge.zip]' && (b.provider_facts as Record<string, unknown>)?.scope_skipped === true)).toBe(true);
    } finally {
      await external.stop();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('prunes undownloaded media from metadata.content_parts so SingleThread model input preserves valid text without Unsupported image media type', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-feishu-st-parts-'));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const submittedInputs: Array<{ inputId?: string; content?: Array<{ type: string; text?: string; url?: string }> }> = [];
    const singleThreadErrors: unknown[] = [];

    const agentCfg: AgentConfiguration = {
      agentId: 'st-agent',
      displayName: 'ST',
      mode: 'single_thread',
      collaborationScope: 'team',
    };
    const runtime: RuntimePort = {
      request: async (method, params) => {
        const args = (params ?? {}) as { inputId?: string; content?: Array<{ type: string; text?: string; url?: string }> };
        if (method === 'session.submit') submittedInputs.push(args);
        if (method === 'session.lookup') {
          return { accepted: submittedInputs.some(item => item.inputId === args.inputId) };
        }
        return { events: [], durable: true };
      },
      onNotification: () => () => {},
    };
    const singleThread = createSingleThread({
      nodeId: 'node-1',
      ownerId: 'owner-1',
      agents: [agentCfg],
      store,
      runtime,
      onError: error => { singleThreadErrors.push(error); },
    });

    const external = new ExternalChannels(join(dir, 'external.sqlite3'), {
      nodeId: 'node-1',
      ownerId: 'owner-1',
      store,
      collaborationScope: () => 'team',
      relay: { ready: false, request: async () => ({ type: 'ack', payload: {} }) },
      im: async () => ({ id: 'c_unused' }),
      receive: input => singleThread.receive(input),
      permission: async () => {},
      onError: () => {},
    });

    external.add('st-agent', {
      config: { appId: 'app_fs', botOpenId: 'ou_bot', ownerOpenId: 'ou_owner' },
      send: async () => 'om_out',
      reaction: async () => 'rx',
      image: async () => { throw new FeishuPermissionError('im:resource', 99991672); },
      file: async () => { throw new FeishuFileValidationError('too large', 'feishu_file_too_large'); },
      updateCard: async () => {},
    }, 'feishu');

    try {
      // 1. Unmentioned group Post: valid text + failing image -> content_parts pruned to text only
      await external.receive('st-agent', {
        messageId: 'om_st_post_fail_img',
        chatId: 'oc_grp_st',
        senderId: 'ou_alice',
        senderName: 'Alice',
        isGroup: true,
        mentioned: false,
        time: '1700000020000',
        parts: [
          { type: 'text', text: '大家看下今天发布进度' },
          { type: 'image', key: 'img_fail_1' },
        ],
      }, 'feishu');

      // 2. Historical contextOnly Post: valid text + skipped file -> content_parts pruned to text only
      await external.receive('st-agent', {
        messageId: 'om_st_ctx_skip_file',
        chatId: 'oc_grp_st',
        senderId: 'ou_bob',
        senderName: 'Bob',
        isGroup: true,
        mentioned: false,
        contextOnly: true,
        time: '1700000021000',
        parts: [
          { type: 'text', text: '历史附件背景说明' },
          { type: 'file', key: 'fk_ctx_1', fileName: 'spec.pdf' },
        ],
      }, 'feishu');

      // 3. Unmentioned standalone oversized zip -> scope_skipped=true, never enters SingleThread
      await external.receive('st-agent', {
        messageId: 'om_st_standalone_zip',
        chatId: 'oc_grp_st',
        senderId: 'ou_bob',
        senderName: 'Bob',
        isGroup: true,
        mentioned: false,
        time: '1700000022000',
        parts: [{ type: 'file', key: 'fk_huge_st', fileName: 'huge.zip' }],
      }, 'feishu');

      // 4. Subsequent @Bot mention flushes buffered group messages into SingleThread model input
      await external.receive('st-agent', {
        messageId: 'om_st_mention',
        chatId: 'oc_grp_st',
        senderId: 'ou_alice',
        senderName: 'Alice',
        isGroup: true,
        mentioned: true,
        time: '1700000023000',
        parts: [{ type: 'text', text: '@ST 总结刚才群里的进展' }],
      }, 'feishu');

      // Wait briefly for SingleThread async drain to submit the flushed group turn
      for (let i = 0; i < 40 && submittedInputs.length < 1; i++) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }

      expect(singleThreadErrors).toEqual([]);
      expect(submittedInputs.length).toBeGreaterThanOrEqual(1);
      const renderedModelInput = submittedInputs
        .flatMap(item => item.content ?? [])
        .map(part => part.text ?? '')
        .join('\n');
      expect(renderedModelInput).toContain('大家看下今天发布进度');
      expect(renderedModelInput).toContain('历史附件背景说明');
      expect(renderedModelInput).toContain('@ST 总结刚才群里的进展');
      expect(renderedModelInput).not.toContain('Unsupported image media type');
      expect(renderedModelInput).not.toContain('[Image unavailable:');
      expect(renderedModelInput).not.toContain('huge.zip');
    } finally {
      await singleThread.stop();
      await external.stop();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
