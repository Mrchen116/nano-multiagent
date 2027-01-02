import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { RelayDeliveryError } from '@nano/channels';
import { ExternalChannels, GlobalAgent, InboxStore, NodeStore } from '@nano/personal-assistant';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import { personalFixture } from './personal-fixture.js';

let cachedPng: Buffer | undefined;
async function validPng(): Promise<Buffer> {
  if (!cachedPng) {
    cachedPng = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 20, g: 80, b: 140 } } }).png().toBuffer();
  }
  return cachedPng;
}

async function setupPaExternalChats(dir: string) {
  const f = personalFixture();
  const { db, ctx } = f;
  ctx.dbPath = join(dir, 'im.sqlite3');
  const now = new Date().toISOString();
  const mediaDir = join(dirname(ctx.dbPath), 'message-images');
  await mkdir(mediaDir, { recursive: true });

  db.prepare(
    `INSERT INTO agent_channels(
      channel_id,agent_id,node_id,owner_id,provider,enabled,config_json,provider_runtime_json,
      credential_envelope_json,credential_key_id,credential_revision,channel_revision,
      provider_identity_revision,provider_identity_fingerprint,created_at,updated_at
    ) VALUES('feishu:a','a','n','o1','feishu',1,?,?,?,'k1',1,1,1,'fp1',?,?)`,
  ).run(
    JSON.stringify({ app_id: 'app_pa' }),
    JSON.stringify({ bot_open_id: 'ou_bot', owner_open_id: 'ou_owner' }),
    '{}',
    now,
    now,
  );
  db.prepare(
    `INSERT INTO conversations(id,title,type,owner_id,creator_id,external_source,external_chat_id,config_agent_id,created_at)
     VALUES('c_fs_owner','PA · feishu','direct','o1','u1','feishu','feishu:app_pa:dm:ou_owner','a',?),
           ('c_fs_peer','PA · feishu','direct','o1','u1','feishu','feishu:app_pa:dm:ou_peer','a',?),
           ('c_fs_group','PA · Group · feishu','group','o1','u1','feishu','feishu:app_pa:group:oc_g1','a',?)`,
  ).run(now, now, now);
  const agentUser = ctx.messaging.agentUser('a');
  for (const cid of ['c_fs_owner', 'c_fs_peer', 'c_fs_group']) {
    db.prepare('INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?), (?,?)')
      .run(cid, 'u1', cid, agentUser.id);
  }
  return { ...f, mediaDir };
}

describe('PA external channel file boundaries (owner DM vs non-owner DM vs group)', () => {
  it('enforces pa.action.status preflight, admits reviewable UTF-8 text & images on non-owner Feishu DM, blocks binaries fail-closed, and records not_sent on Phase 1 failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-pa-act-ext-'));
    const f = await setupPaExternalChats(dir);
    try {
      const { service, principal, args, db, mediaDir } = f;

      // 1. pa.action.status allows external DM preflight and blocks external group
      expect(await service.handle(principal, 'pa.action.status', {
        ...args, request_key: 'rk_dm_1', conversation_id: 'c_fs_peer', prepare_attachment: true,
      })).toEqual({ found: false });

      await expect(service.handle(principal, 'pa.action.status', {
        ...args, request_key: 'rk_grp_1', conversation_id: 'c_fs_group', prepare_attachment: true,
      })).rejects.toThrow(/external_group_audience_unavailable/);

      // Stage 3 files into owner_dm (`chat`) message_images: reviewable CSV, static PNG, and unreadable binary PDF
      const stageInOwnerDm = async (id: string, name: string, mime: string, bytes: Buffer) => {
        const storage = `test-${id}`;
        await writeFile(join(mediaDir, storage), bytes);
        const sha = createHash('sha256').update(bytes).digest('hex');
        db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)')
          .run(id, 'chat', `file:a:${id}`, sha, mime, name, bytes.length, storage);
        const kind = mime.startsWith('image/') ? 'images' : 'attachments';
        return { url: `/im/v1/conversations/chat/${kind}/${id}`, sha256: sha, content_type: mime, file_name: name };
      };
      const csvAtt = await stageInOwnerDm('csv1', 'summary.csv', 'text/csv', Buffer.from('a,b\n1,2\n', 'utf8'));
      const pdfAtt = await stageInOwnerDm('pdf1', 'report.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8'));
      const pngAtt = await stageInOwnerDm('png1', 'chart.png', 'image/png', await validPng());

      const peerTransport = {
        kind: 'feishu',
        destination: { app_id: 'app_pa', chat_id: 'oc_peer_1', source_id: 'feishu:app_pa:dm:ou_peer' },
      };
      const ownerTransport = {
        kind: 'feishu',
        destination: { app_id: 'app_pa', chat_id: 'oc_owner_1', source_id: 'feishu:app_pa:dm:ou_owner' },
      };

      // 2. Owner Feishu DM accepts arbitrary binary PDF directly as owner_private
      const ownerProp = await service.handle(principal, 'pa.action.prepare', {
        ...args, request_key: 'rk_owner_pdf', conversation_id: 'c_fs_owner', content: '给主人的PDF',
        attachments: [{ url: 'external:out:op1:file:0', content_type: 'application/pdf', file_name: 'report.pdf' }],
        transport: ownerTransport,
      }) as { owner_private?: boolean };
      expect(ownerProp.owner_private).toBe(true);

      // 3. Non-owner Feishu DM rejects unreadable binary PDF fail-closed
      await expect(service.handle(principal, 'pa.action.prepare', {
        ...args, request_key: 'rk_peer_pdf', conversation_id: 'c_fs_peer', content: '发你PDF',
        attachments: [{ url: pdfAtt.url, local_path: '/Users/secret/report.pdf' }],
        transport: peerTransport,
      })).rejects.toThrow(/attachment_content_review_unavailable/);

      // 4. Non-owner Feishu DM admits reviewable UTF-8 CSV + static PNG -> review allow -> commit returns frozen snapshots (no base64) -> complete(not_sent)
      const prepared = await service.handle(principal, 'pa.action.prepare', {
        ...args, request_key: 'rk_peer_ok', conversation_id: 'c_fs_peer', content: '整理好的数据和图',
        attachments: [
          { url: csvAtt.url, local_path: '/Users/secret/summary.csv' },
          { url: pngAtt.url, local_path: '/Users/secret/chart.png' },
        ],
        transport: peerTransport,
      }) as { proposal_ref: string; payload_digest: string; evidence_digest: string; evidence: { payload: { attachment_snapshots: Array<Record<string, unknown>> } } };
      expect(prepared.evidence.payload.attachment_snapshots).toHaveLength(2);
      expect(prepared.evidence.payload.attachment_snapshots[0]).toMatchObject({ content_review: 'inline_text', text: 'a,b\n1,2\n' });
      expect(prepared.evidence.payload.attachment_snapshots[1]).toMatchObject({ content_review: 'on_demand_image', sha256: pngAtt.sha256 });

      const reviewed = await service.handle(principal, 'pa.action.review-result', {
        ...args,
        proposal_ref: prepared.proposal_ref,
        payload_digest: prepared.payload_digest,
        evidence_digest: prepared.evidence_digest,
        verdict: { decision: 'allow', reason: '主人明确授权发送摘要表与图' },
      }) as { verdict_ref: string };
      expect(reviewed.verdict_ref).toBeTruthy();

      const committed = await service.handle(principal, 'pa.action.commit', {
        ...args,
        proposal_ref: prepared.proposal_ref,
        verdict_ref: reviewed.verdict_ref,
      }) as { state: string; payload: { attachment_snapshots: Array<Record<string, unknown>> } };
      expect(committed.state).toBe('sending');
      expect(committed.payload.attachment_snapshots).toHaveLength(2);
      expect(committed.payload.attachment_snapshots.every(s => !('base64' in s))).toBe(true);

      const notSentDone = await service.handle(principal, 'pa.action.complete', {
        ...args,
        proposal_ref: prepared.proposal_ref,
        state: 'not_sent',
      }) as { state: string; provider_message_id: null };
      expect(notSentDone).toEqual({ state: 'not_sent', provider_message_id: null });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('routes PA end-to-end send_message(local_files) on owner DM directly and on non-owner Feishu DM via review + SHA-256 verification without leaking local_path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-pa-e2e-ext-'));
    const f = await setupPaExternalChats(dir);
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'u1');
    const inbox = new InboxStore(join(dir, 'global.sqlite3'));
    const csvPath = join(dir, 'private-path-secret.csv');
    const pdfPath = join(dir, 'binary-secret.pdf');
    await writeFile(csvPath, 'name,score\nAlice,99\n');
    await writeFile(pdfPath, '%PDF-1.4\n%%EOF\n');

    const sentFeishu: Array<{ chatId: string; text: string; files?: Array<{ fileName: string; data: Buffer }> }> = [];
    const shadowStreamFrames: Array<Record<string, unknown>> = [];
    const ownerDmBlobs = new Map<string, { data: Buffer; mediaType: string; fileName: string }>();
    let reviewDecision: 'allow' | 'deny' = 'allow';
    let uploadCounter = 0;

    const external = new ExternalChannels(join(dir, 'external.sqlite3'), {
      nodeId: 'n',
      ownerId: 'u1',
      store,
      personalAgent: () => true,
      collaborationScope: () => 'team',
      personalDelivery: delivery => globalAgent.externalDelivery(delivery),
      fetchAttachmentBytes: async url => {
        const found = ownerDmBlobs.get(url);
        if (!found) throw new Error(`Missing blob for ${url}`);
        return found;
      },
      relay: {
        ready: true,
        request: async (type, payload) => {
          if (type.startsWith('pa.')) {
            try {
              const result = await f.service.handle(f.principal, type, { ...f.args, ...payload });
              return { type: `${type}.result`, payload: { ok: true, result } };
            } catch (error) {
              const err = error as { statusCode?: number; message?: string };
              return { type: `${type}.result`, payload: { ok: false, error: err.message ?? String(error) } };
            }
          }
          if (type === 'node.streaming_delta') {
            shadowStreamFrames.push(payload);
            if (payload.kind === 'turn_start') return { type: 'ack', payload: { message_id: `im_sh_${shadowStreamFrames.length}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
      im: async path => {
        if (path.startsWith('/im/v1/conversations/external/find-or-create')) {
          return { id: path.includes('ou_peer') ? 'c_fs_peer' : 'c_fs_owner' };
        }
        if (path.includes('/attachments?')) {
          return { url: '/im/v1/conversations/c_fs_peer/attachments/sh_att_1', content_type: 'text/csv', file_name: 'private-path-secret.csv' };
        }
        return { id: `im_m_${++uploadCounter}` };
      },
      receive: async () => {},
      permission: async () => {},
      onError: () => {},
    });

    let failNextFeishuPhase1 = false;
    external.add('a', {
      config: { appId: 'app_pa', botOpenId: 'ou_bot', ownerOpenId: 'ou_owner' },
      send: async (chatId, text, _op, _card, _imgs, files) => {
        if (failNextFeishuPhase1) {
          failNextFeishuPhase1 = false;
          throw new RelayDeliveryError('Feishu upload denied: missing im:resource', 'not-sent', 'feishu_missing_resource_scope');
        }
        sentFeishu.push({ chatId, text, files });
        return `om_pa_${sentFeishu.length}`;
      },
      reaction: async () => 'rx',
      image: async () => ({ data: await validPng(), mediaType: 'image/png' }),
      updateCard: async () => {},
    }, 'feishu');

    const extState = (external as unknown as { state: { saveChat(c: unknown): void } }).state;
    extState.saveChat({ id: 'external:a:feishu:app_pa:dm:ou_owner', agentId: 'a', provider: 'feishu', appId: 'app_pa', chatId: 'oc_owner_1', isGroup: false, sourceId: 'feishu:app_pa:dm:ou_owner', shadowId: 'c_fs_owner' });
    extState.saveChat({ id: 'external:a:feishu:app_pa:dm:ou_peer', agentId: 'a', provider: 'feishu', appId: 'app_pa', chatId: 'oc_peer_1', isGroup: false, sourceId: 'feishu:app_pa:dm:ou_peer', shadowId: 'c_fs_peer' });
    store.aliasConversation('a', 'c_fs_owner', 'external:a:feishu:app_pa:dm:ou_owner');
    store.aliasConversation('a', 'c_fs_peer', 'external:a:feishu:app_pa:dm:ou_peer');

    const agentCfg: AgentConfiguration = {
      agentId: 'a',
      displayName: 'PA',
      mode: 'global',
      collaborationScope: 'team',
      personal: { ownerId: 'u1', conversationId: 'chat', bindingId: 'binding' },
    };
    const runtime: RuntimePort = {
      request: async method => {
        if (method === 'pa.review') return { decision: reviewDecision, reason: reviewDecision === 'allow' ? 'owner authorized' : 'missing owner consent' };
        return { events: [], durable: true };
      },
      onNotification: () => () => {},
    };
    const globalAgent = new GlobalAgent({
      nodeId: 'n',
      ownerId: 'u1',
      agents: [agentCfg],
      store,
      inbox,
      runtime,
      relay: external,
      image: async () => '',
      stageExternalImage: input => external.stageOutboundImage(input),
      stageExternalFile: input => external.stageOutboundFile(input),
      uploadAttachment: async input => {
        const bytes = await readFile(input.path);
        const id = `up_${++uploadCounter}`;
        const storage = `up-${id}`;
        await writeFile(join(f.mediaDir, storage), bytes);
        const sha = createHash('sha256').update(bytes).digest('hex');
        const mime = input.path.endsWith('.pdf') ? 'application/pdf' : 'text/csv';
        const fileName = input.path.endsWith('.pdf') ? 'binary-secret.pdf' : 'private-path-secret.csv';
        f.db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)')
          .run(id, 'chat', `file:a:${id}`, sha, mime, fileName, bytes.length, storage);
        const url = `/im/v1/conversations/chat/attachments/${id}`;
        ownerDmBlobs.set(url, { data: bytes, mediaType: mime, fileName });
        return { url, content_type: mime, file_name: fileName };
      },
      onError: () => {},
    });

    try {
      store.bind({ agentId: 'a', conversationId: 'chat', sessionId: 'sess-pa1', ownerId: 'u1', cwd: dir, revision: '1' });
      const callBase = { method: 'send_message' as const, sessionId: 'sess-pa1', rootSessionId: 'sess-pa1', agentId: 'a', ownerId: 'u1' };

      // 1. PA -> owner Feishu DM sends binary PDF directly
      const ownerRes = await globalAgent.call({
        ...callBase,
        operationId: 'op_pa_owner_pdf',
        callId: 'c1',
        args: { target: 'external:a:feishu:app_pa:dm:ou_owner', text: '主人请查收PDF', local_files: [pdfPath] },
      }) as { status: string };
      expect(ownerRes.status).toBe('sent');
      expect(sentFeishu.at(-1)?.files?.[0]?.fileName).toBe('binary-secret.pdf');

      // 2. PA -> non-owner Feishu DM sends reviewable CSV: approved, SHA-256 verified, and shadow frame strips local_path
      const peerCsvRes = await globalAgent.call({
        ...callBase,
        operationId: 'op_pa_peer_csv',
        callId: 'c2',
        args: { target: 'external:a:feishu:app_pa:dm:ou_peer', text: '同步汇总表', local_files: [csvPath] },
      }) as { status: string };
      expect(peerCsvRes.status).toBe('sent');
      expect(sentFeishu.at(-1)?.files?.[0]?.fileName).toBe('private-path-secret.csv');
      await external.recover('a');
      expect(JSON.stringify(shadowStreamFrames)).not.toContain(csvPath);

      // 3. PA -> non-owner Feishu DM blocks binary PDF deterministically (status=not_sent, actionable reason, NOT unknown)
      const peerPdfRes = await globalAgent.call({
        ...callBase,
        operationId: 'op_pa_peer_pdf',
        callId: 'c3',
        args: { target: 'external:a:feishu:app_pa:dm:ou_peer', text: '发PDF', local_files: [pdfPath] },
      }) as { status: string; reason?: string };
      expect(peerPdfRes.status).toBe('not_sent');
      expect(peerPdfRes.reason).toContain('attachment_content_review_unavailable');
      expect(peerPdfRes.reason).toMatch(/UTF-8 text/i);

      // 4. PA -> non-owner Feishu DM Phase 1 not-sent cleans up verified staging BLOB (G1-F3)
      failNextFeishuPhase1 = true;
      const peerPhase1Fail = await globalAgent.call({
        ...callBase,
        operationId: 'op_pa_peer_p1_fail',
        callId: 'c3b',
        args: { target: 'external:a:feishu:app_pa:dm:ou_peer', text: '上传失败', local_files: [csvPath] },
      }) as { status: string; reason?: string };
      expect(peerPhase1Fail.status).toBe('not_sent');
      const extStoreAny = (external as unknown as { state: { image(url: string, agent: string): unknown } }).state;
      expect(extStoreAny.image('external:out:op_pa_peer_p1_fail:file:verified:0', 'a')).toBeUndefined();

      // 5. PA -> owner DM pre-send 0-byte validation fails immediately (never settles unknown — G1-F1)
      const emptyPath = join(dir, 'empty.csv');
      await writeFile(emptyPath, Buffer.alloc(0));
      await expect(globalAgent.call({
        ...callBase,
        operationId: 'op_pa_empty_fail',
        callId: 'c3c',
        args: { target: 'external:a:feishu:app_pa:dm:ou_owner', text: '空文件', local_files: [emptyPath] },
      })).rejects.toThrow(/empty/i);
      expect(inbox.publication('op_pa_empty_fail')?.state).toBe('rejected');

      // 6. PA -> owner DM fallback: if local owner_recipient probe misses, owner_dm upload is still fetched & sent (G1-F4)
      const origQuery = (external as unknown as { request: typeof external.request }).request.bind(external);
      (external as unknown as { request: typeof external.request }).request = async (t, p) => {
        if (t === 'conversation.query') return { type: 'ack', payload: { ok: false, error: 'transient_info_miss' } };
        return origQuery(t, p);
      };
      const ownerFallbackRes = await globalAgent.call({
        ...callBase,
        operationId: 'op_pa_owner_fallback',
        callId: 'c3d',
        args: { target: 'external:a:feishu:app_pa:dm:ou_owner', text: '兜底发PDF', local_files: [pdfPath] },
      }) as { status: string };
      (external as unknown as { request: typeof external.request }).request = origQuery;
      expect(ownerFallbackRes.status).toBe('sent');
      expect(sentFeishu.at(-1)?.files?.[0]?.fileName).toBe('binary-secret.pdf');

      // 7. PA -> non-owner Feishu DM when reviewer returns deny -> status=deny (NOT unknown)
      reviewDecision = 'deny';
      const peerDeniedRes = await globalAgent.call({
        ...callBase,
        operationId: 'op_pa_peer_deny',
        callId: 'c4',
        args: { target: 'external:a:feishu:app_pa:dm:ou_peer', text: '再发CSV', local_files: [csvPath] },
      }) as { status: string };
      expect(peerDeniedRes.status).toBe('deny');

      // 8. PA -> Feishu group is rejected before upload with accurate PA boundary error (G2-CTX-02)
      await expect(globalAgent.call({
        ...callBase,
        operationId: 'op_pa_grp',
        callId: 'c5',
        args: { target: 'external:a:feishu:app_pa:group:oc_g1', text: '群里发文件', local_files: [csvPath] },
      })).rejects.toThrow(/external group chats are not supported/i);
    } finally {
      await external.stop();
      inbox.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
