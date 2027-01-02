import { openChannelNode, bindOwnerNode } from './channel-node-fixture.js';
import { temporaryDirectory } from './server-fixture.js';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FeishuFileValidationError, FeishuPermissionError, type ProtocolFrame } from '@nano/channels';
import { checkNodeChatOperation } from '@nano/product-contracts/im-chat-http';
import { ExternalChannels } from '../../../packages/personal-assistant/src/external.js';

it.each([true, false])('mirrors Feishu text and images over the Node HTTP adapter and recovers a lost receipt once (personal=%s)', async personal => {
  const directory = temporaryDirectory('nano-external-http-');
  const { app, store, connect, listen, close } = await openChannelNode(directory, 'isolated-external-http-test-secret');
  let external: ExternalChannels | undefined;
  try {
    const { db } = app.im, now = new Date().toISOString();
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('owner','owner','Owner','owner',?,'active')").run(now);
    bindOwnerNode(db);
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,created_at,updated_at) VALUES('agent','owner','node','Assistant','/assistant',?,?)").run(now, now);
    connect({ send() {} });
    if (personal) {
      db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('owner-chat','PA','direct',?)").run(now);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('owner-chat','owner')").run();
      db.prepare("INSERT INTO personal_agent_bindings VALUES('binding','owner','owner','agent','node',1,'owner-chat','PA','create','active',NULL,?)").run(now);
      db.prepare("INSERT INTO pa_policies(binding_id) VALUES('binding')").run();
    }
    db.prepare("INSERT INTO agent_channels VALUES('channel','owner','agent','node','feishu',1,'{\"app_id\":\"app\"}','fp',1,'{\"owner_open_id\":\"sender\"}','{}','key',1,1,?,?)").run(now, now);
    const nodeHttp = await listen();
    // Only the provider and runtime are doubles; HTTP, parsing, auth, routes and persistence are real.
    let loseReceipt = true;
    const errors: unknown[] = [];
    const options = { nodeId: 'node', ownerId: 'owner', store, personalAgent: () => personal,
      relay: { ready: true, request: async () => ({ type: 'ack', payload: {} }) },
      im: async (path: string, init?: RequestInit) => {
        const result = await nodeHttp(path, init);
        if (loseReceipt && /\/(external-incoming|messages)\?/.test(path)) {
          loseReceipt = false;
          throw new Error('Response lost after IM committed');
        }
        return result;
      },
      receive: async () => {}, permission: async () => {}, onError: (error: unknown) => errors.push(error),
    };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const connection = { config: { appId: 'app', ownerOpenId: 'sender' }, send: async () => 'provider-receipt',
      reaction: async () => undefined, image: async () => ({ data: png, mediaType: 'image/png' }), updateCard: async () => {} };
    external = new ExternalChannels(join(directory, 'external.sqlite3'), options);
    external.add('agent', connection);
    const message = { messageId: 'provider-message', chatId: 'provider-chat', senderId: 'sender', isGroup: false,
      mentioned: false, time: '1000', parts: [{ type: 'text' as const, text: 'Please read this image' }, { type: 'image' as const, key: 'image' }] };
    if (personal) await expect(external.receive('agent', message)).rejects.toThrow('Response lost after IM committed');
    else {
      await external.receive('agent', message);
      await expect(external.recover()).rejects.toThrow('Response lost after IM committed');
    }
    await external.stop();
    external = new ExternalChannels(join(directory, 'external.sqlite3'), options);
    external.add('agent', connection);
    await external.recover();
    await external.receive('agent', message);
    await external.recover();
    const rows = db.prepare("SELECT id,conversation_id,content,sender_source_id,caller_idempotency_key FROM messages WHERE caller_idempotency_key=?").all('shadow:external:agent:app:provider-message');
    expect(rows).toEqual([expect.objectContaining({ content: 'Please read this image[图片]', sender_source_id: 'sender' })]);
    const saved = app.im.messaging.message(rows[0]!.id as string);
    expect(saved.attachments).toHaveLength(1);
    expect(saved.attachments[0].content_type).toBe('image/png');
    if (personal) {
      const events = app.im.personal!.observations({ node_id: 'node', owner_id: 'owner', node_epoch: 1 }, { agent_id: 'agent', binding_id: 'binding', epoch: 1 });
      expect(events.items.filter((event: { message_id: string }) => event.message_id === rows[0]!.id)).toHaveLength(1);
    }
    // Exercise the IM boundary when an echo arrives on a device with no local sending history.
    const issued = app.im.identity.createInvite('owner', {}, 'https://im.example.test');
    await external.receive('agent', {...message, messageId:'echo', parts:[
      {type:'text', text:`回传 ${issued.invite_url}，已收到 ${issued.code.toLowerCase()}`},
    ]});
    await external.recover();
    const echo = db.prepare("SELECT id,content FROM messages WHERE caller_idempotency_key=?").get('shadow:external:agent:app:echo')!;
    expect(echo.content).toBe(`回传 ${issued.invite_url}，已收到 ${issued.code.toLowerCase()}`);
    expect(JSON.stringify(app.im.messaging.message(String(echo.id))).toUpperCase()).toContain(issued.code);
    expect(errors.every(error => String(error).includes('Response lost after IM committed'))).toBe(true);
  } finally {
    await external?.stop();
    await close();
  }
}, 30_000); // Includes real HTTP, SQLite close/reopen and recovery after a lost receipt.

it.each([
  { label: 'pa_owner_dm', paOwnChannel: true, isGroup: false },
  { label: 'worker_dm_observed_by_pa', paOwnChannel: false, isGroup: false },
  { label: 'pa_team_group_mentioned', paOwnChannel: true, isGroup: true },
])('mirrors deterministic Feishu inbound media failures as non-waking system notices over real IM gateway ($label)', async ({ paOwnChannel, isGroup }) => {
  const directory = temporaryDirectory(`nano-external-pa-nowake-${paOwnChannel}-${isGroup}-`);
  const { app, store, connect, listen, close } = await openChannelNode(directory, 'isolated-external-pa-nowake-secret');
  let external: ExternalChannels | undefined;
  const wakeFrames: unknown[] = [];
  const errors: unknown[] = [];
  try {
    const { db } = app.im;
    const now = new Date().toISOString();
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('owner','owner','Owner','owner',?,'active')").run(now);
    bindOwnerNode(db);
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,created_at,updated_at) VALUES('pa-agent','owner','node','PA','/pa',?,?)").run(now, now);
    db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('owner-pa-chat','PA','direct',?)").run(now);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('owner-pa-chat','owner')").run();
    db.prepare("INSERT INTO personal_agent_bindings VALUES('binding','owner','owner','pa-agent','node',1,'owner-pa-chat','PA','create','active',NULL,?)").run(now);
    db.prepare("INSERT INTO pa_policies(binding_id) VALUES('binding')").run();

    const targetAgentId = paOwnChannel ? 'pa-agent' : 'worker-agent';
    if (!paOwnChannel) {
      db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,created_at,updated_at) VALUES('worker-agent','owner','node','Worker','/worker',?,?)").run(now, now);
    }
    db.prepare("INSERT INTO agent_channels VALUES('channel','owner',?,'node','feishu',1,'{\"app_id\":\"app\"}','fp',1,'{\"owner_open_id\":\"sender\"}','{}','key',1,1,?,?)").run(targetAgentId, now, now);

    const conn = connect({ send(raw: string) { wakeFrames.push(JSON.parse(raw)); } });
    const nodeHttp = await listen();
    const sentToFeishu: string[] = [];
    const localReceiveCalls: unknown[] = [];
    let allowFileSuccess = false;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const extDbPath = join(directory, 'external.sqlite3');

    external = new ExternalChannels(extDbPath, {
      nodeId: 'node',
      ownerId: 'owner',
      store,
      personalAgent: agentId => agentId === 'pa-agent',
      relay: {
        ready: true,
        request: async (type, payload) => {
          const full = { ...payload, node_id: 'node' };
          checkNodeChatOperation(type, full);
          return await app.im.gateway.handle(conn, type, full) as ProtocolFrame;
        },
      },
      im: (path, init) => nodeHttp(path, init),
      receive: async input => { localReceiveCalls.push(input); },
      permission: async () => {},
      onError: error => { errors.push(error); },
    });

    external.add(targetAgentId, {
      config: { appId: 'app', botOpenId: 'ou_bot', ownerOpenId: 'sender' },
      send: async (_chatId, text) => {
        sentToFeishu.push(text);
        return `om_notice_${sentToFeishu.length}`;
      },
      reaction: async () => 'rx_1',
      image: async () => {
        if (!allowFileSuccess) throw new FeishuPermissionError('im:resource', 99991672);
        return { data: png, mediaType: 'image/png' };
      },
      file: async () => {
        if (!allowFileSuccess) throw new FeishuFileValidationError('too large', 'feishu_file_too_large');
        return { data: Buffer.from('k,v\n1,2\n'), mediaType: 'text/csv' };
      },
      updateCard: async () => {},
    }, 'feishu');

    const senderId = isGroup ? 'ou_colleague' : 'sender';
    const chatId = isGroup ? 'oc_grp_1' : 'oc_dm';

    // 1. Oversized inbound file fails deterministically -> notice sent, mirrored as non-waking system_notice, 0 pa_source_events
    await external.receive(targetAgentId, {
      messageId: 'om_fail_file',
      chatId,
      senderId,
      isGroup,
      mentioned: isGroup,
      time: '1700000001000',
      parts: [{ type: 'file', key: 'fk_huge', fileName: 'huge.zip' }],
    }, 'feishu');

    // 2. Permission-denied inbound image fails deterministically -> notice sent, mirrored as non-waking system_notice, 0 pa_source_events
    await external.receive(targetAgentId, {
      messageId: 'om_fail_img',
      chatId,
      senderId,
      isGroup,
      mentioned: isGroup,
      time: '1700000002000',
      parts: [{ type: 'image', key: 'img_denied' }],
    }, 'feishu');
    await external.recover(targetAgentId);

    expect(errors).toEqual([]);
    expect(sentToFeishu).toHaveLength(2);
    expect(sentToFeishu[0]).toContain('超过 25 MiB 上限');
    expect(sentToFeishu[1]).toContain('im:resource');
    expect(localReceiveCalls).toHaveLength(0);

    const fileRow = db.prepare("SELECT id, conversation_id, content FROM messages WHERE caller_idempotency_key=?").get(`shadow:external:${targetAgentId}:app:om_fail_file`) as { id: string; conversation_id: string; content: string } | undefined;
    const imgRow = db.prepare("SELECT id, conversation_id, content FROM messages WHERE caller_idempotency_key=?").get(`shadow:external:${targetAgentId}:app:om_fail_img`) as { id: string; conversation_id: string; content: string } | undefined;
    expect(fileRow?.content).toBe('[文件: huge.zip]');
    expect(imgRow?.content).toBe('[图片]');

    const fileFacts = JSON.parse((db.prepare('SELECT facts_json FROM provider_message_facts WHERE message_id=?').get(fileRow!.id) as { facts_json: string }).facts_json);
    const imgFacts = JSON.parse((db.prepare('SELECT facts_json FROM provider_message_facts WHERE message_id=?').get(imgRow!.id) as { facts_json: string }).facts_json);
    expect(fileFacts.scope_skipped).toBe(true);
    expect(imgFacts.scope_skipped).toBe(true);

    // Verify failure notices were persisted as `inbound_media_rejected` system messages in the IM shadow chat with zero stuck frames
    const noticeRows = db.prepare("SELECT sender_type, content, system_notice_json FROM messages WHERE conversation_id=? AND sender_type='system' ORDER BY rowid").all(fileRow!.conversation_id) as Array<{ sender_type: string; content: string; system_notice_json: string }>;
    expect(noticeRows).toHaveLength(2);
    expect(noticeRows[0]!.content).toContain('超过 25 MiB 上限');
    expect(JSON.parse(noticeRows[0]!.system_notice_json)).toMatchObject({ kind: 'inbound_media_rejected', source_agent_id: targetAgentId });
    expect(noticeRows[1]!.content).toContain('im:resource');
    expect(JSON.parse(noticeRows[1]!.system_notice_json)).toMatchObject({ kind: 'inbound_media_rejected', source_agent_id: targetAgentId });

    const extDb = new DatabaseSync(extDbPath, { readOnly: true });
    const unmirroredFrames = extDb.prepare('SELECT COUNT(*) AS cnt FROM frames WHERE mirrored=0').get() as { cnt: number };
    extDb.close();
    expect(unmirroredFrames.cnt).toBe(0);

    // Zero PA source events & zero PA wakes across ALL 3 topologies (including worker DM and PA team group!)
    const paEventsAfterFailure = db.prepare('SELECT * FROM pa_source_events').all();
    expect(paEventsAfterFailure).toHaveLength(0);
    expect(wakeFrames.filter(f => JSON.stringify(f).includes('pa.'))).toHaveLength(0);

    // 3. Reject `inbound_media_rejected` against an internal non-external conversation
    await expect(
      app.im.gateway.handle(conn, 'node.system_message', {
        node_id: 'node',
        conversation_id: 'owner-pa-chat',
        agent_id: targetAgentId,
        text: 'forged',
        system_notice: { kind: 'inbound_media_rejected', source_agent_id: targetAgentId },
      }),
    ).rejects.toThrow(/external_shadow_required|incoming_source_not_verified/);

    // 4. Subsequent valid inbound file still wakes PA normally (scope_skipped=false)
    allowFileSuccess = true;
    await external.receive(targetAgentId, {
      messageId: 'om_ok_file',
      chatId,
      senderId,
      isGroup,
      mentioned: isGroup,
      time: '1700000003000',
      parts: [{ type: 'file', key: 'fk_ok', fileName: 'ok.csv' }],
    }, 'feishu');
    await external.recover(targetAgentId);

    const paEventsAfterSuccess = db.prepare('SELECT message_id, state FROM pa_source_events').all();
    expect(paEventsAfterSuccess).toHaveLength(1);
    expect(paEventsAfterSuccess[0]).toMatchObject({ state: 'pending' });
  } finally {
    await external?.stop();
    await close();
  }
}, 30_000);

it.each([
  { label: 'non_pa_real_im', paOwnChannel: false },
  { label: 'pa_real_im', paOwnChannel: true },
])('mirrors skipped and silently degraded standalone Feishu media with readable placeholders, zero IM 400s, and zero empty PA wakes ($label)', async ({ paOwnChannel }) => {
  const directory = temporaryDirectory(`nano-external-degraded-im-${paOwnChannel}-`);
  const { app, store, connect, listen, close } = await openChannelNode(directory, 'isolated-external-degraded-secret');
  let external: ExternalChannels | undefined;
  const wakeFrames: unknown[] = [];
  const loggedErrors: unknown[] = [];
  try {
    const { db } = app.im;
    const now = new Date().toISOString();
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('owner','owner','Owner','owner',?,'active')").run(now);
    bindOwnerNode(db);
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,created_at,updated_at) VALUES('pa-agent','owner','node','PA','/pa',?,?)").run(now, now);
    db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('owner-pa-chat','PA','direct',?)").run(now);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('owner-pa-chat','owner')").run();
    db.prepare("INSERT INTO personal_agent_bindings VALUES('binding','owner','owner','pa-agent','node',1,'owner-pa-chat','PA','create','active',NULL,?)").run(now);
    db.prepare("INSERT INTO pa_policies(binding_id) VALUES('binding')").run();

    const targetAgentId = paOwnChannel ? 'pa-agent' : 'worker-agent';
    if (!paOwnChannel) {
      db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,created_at,updated_at) VALUES('worker-agent','owner','node','Worker','/worker',?,?)").run(now, now);
    }
    db.prepare("INSERT INTO agent_channels VALUES('channel','owner',?,'node','feishu',1,'{\"app_id\":\"app\"}','fp',1,'{\"owner_open_id\":\"sender\"}','{}','key',1,1,?,?)").run(targetAgentId, now, now);

    const conn = connect({ send(raw: string) { wakeFrames.push(JSON.parse(raw)); } });
    const nodeHttp = await listen();
    let scope: 'team' | 'owner_only' = 'owner_only';
    let allowImageSuccess = false;
    const sentToFeishu: string[] = [];
    const localReceiveCalls: Array<{ message: { content: string; attachments: unknown[] }; metadata: Record<string, unknown> }> = [];
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const extDbPath = join(directory, 'external.sqlite3');

    external = new ExternalChannels(extDbPath, {
      nodeId: 'node',
      ownerId: 'owner',
      store,
      collaborationScope: () => scope,
      personalAgent: agentId => agentId === 'pa-agent',
      relay: {
        ready: true,
        request: async (type, payload) => {
          const full = { ...payload, node_id: 'node' };
          checkNodeChatOperation(type, full);
          return await app.im.gateway.handle(conn, type, full) as ProtocolFrame;
        },
      },
      im: (path, init) => nodeHttp(path, init),
      receive: async input => {
        localReceiveCalls.push({
          message: { content: input.message.content, attachments: input.message.attachments },
          metadata: input.metadata as Record<string, unknown>,
        });
      },
      permission: async () => {},
      onError: error => { loggedErrors.push(error); },
    });

    external.add(targetAgentId, {
      config: { appId: 'app', botOpenId: 'ou_bot', ownerOpenId: 'sender' },
      send: async (_chatId, text) => {
        sentToFeishu.push(text);
        return `om_notice_${sentToFeishu.length}`;
      },
      reaction: async () => 'rx_1',
      image: async () => {
        if (!allowImageSuccess) throw new FeishuPermissionError('im:resource', 99991672);
        return { data: png, mediaType: 'image/png' };
      },
      file: async () => {
        throw new FeishuFileValidationError('Feishu file exceeds 26214400 bytes', 'feishu_file_too_large');
      },
      updateCard: async () => {},
    }, 'feishu');

    // 1. owner_only group standalone image (scope_skipped=true)
    await external.receive(targetAgentId, {
      messageId: 'om_owner_only_img',
      chatId: 'oc_grp_deg',
      senderId: 'ou_colleague',
      isGroup: true,
      mentioned: true,
      time: '1700000011000',
      parts: [{ type: 'image', key: 'img_owner_only' }],
    }, 'feishu');

    // 2. team unmentioned standalone image (FeishuPermissionError)
    scope = 'team';
    await external.receive(targetAgentId, {
      messageId: 'om_team_unmentioned_img',
      chatId: 'oc_grp_deg',
      senderId: 'ou_colleague',
      isGroup: true,
      mentioned: false,
      time: '1700000012000',
      parts: [{ type: 'image', key: 'img_unmentioned' }],
    }, 'feishu');

    // 3. team unmentioned standalone file (>25 MiB)
    await external.receive(targetAgentId, {
      messageId: 'om_team_unmentioned_file',
      chatId: 'oc_grp_deg',
      senderId: 'ou_colleague',
      isGroup: true,
      mentioned: false,
      time: '1700000013000',
      parts: [{ type: 'file', key: 'fk_huge', fileName: 'huge.zip' }],
    }, 'feishu');

    // 4. contextOnly historical standalone file (download skipped)
    await external.receive(targetAgentId, {
      messageId: 'om_ctx_only_file',
      chatId: 'oc_grp_deg',
      senderId: 'ou_colleague',
      isGroup: true,
      mentioned: false,
      contextOnly: true,
      time: '1700000014000',
      parts: [{ type: 'file', key: 'fk_hist', fileName: 'history.zip' }],
    }, 'feishu');
    await external.recover(targetAgentId);

    // Zero group notices, zero IM 400s, zero blank bubbles, zero PA wakes, zero non-PA empty turns
    expect(sentToFeishu).toHaveLength(0);
    expect(localReceiveCalls).toHaveLength(0);
    expect(db.prepare('SELECT * FROM pa_source_events').all()).toHaveLength(0);
    expect(wakeFrames.filter(f => JSON.stringify(f).includes('pa.'))).toHaveLength(0);
    expect(loggedErrors.every(err => err instanceof FeishuPermissionError || err instanceof FeishuFileValidationError)).toBe(true);

    const expectMirrored = (msgId: string, expectedContent: string, expectedScopeSkipped: boolean) => {
      const row = db.prepare('SELECT id, content FROM messages WHERE caller_idempotency_key=?').get(`shadow:external:${targetAgentId}:app:${msgId}`) as { id: string; content: string } | undefined;
      expect(row, `expected mirrored row for ${msgId}`).toBeDefined();
      expect(row!.content).toBe(expectedContent);
      const saved = app.im.messaging.message(row!.id);
      const facts = JSON.parse((db.prepare('SELECT facts_json FROM provider_message_facts WHERE message_id=?').get(row!.id) as { facts_json: string }).facts_json);
      expect(facts.scope_skipped).toBe(expectedScopeSkipped);
      return saved;
    };

    expect(expectMirrored('om_owner_only_img', '[图片]', true).attachments).toHaveLength(0);
    expect(expectMirrored('om_team_unmentioned_img', '[图片]', true).attachments).toHaveLength(0);
    expect(expectMirrored('om_team_unmentioned_file', '[文件: huge.zip]', true).attachments).toHaveLength(0);
    expect(expectMirrored('om_ctx_only_file', '[文件: history.zip]', true).attachments).toHaveLength(0);

    // 5. team unmentioned Post (valid text + failing image): text survives with scope_skipped=false & pruned content_parts
    await external.receive(targetAgentId, {
      messageId: 'om_team_unmentioned_post',
      chatId: 'oc_grp_deg',
      senderId: 'ou_colleague',
      isGroup: true,
      mentioned: false,
      time: '1700000015000',
      parts: [
        { type: 'text', text: '大家看下今天发布进度' },
        { type: 'image', key: 'img_post_fail' },
      ],
    }, 'feishu');
    await external.recover(targetAgentId);

    expect(expectMirrored('om_team_unmentioned_post', '大家看下今天发布进度[图片]', false).attachments).toHaveLength(0);
    if (paOwnChannel) {
      expect(db.prepare('SELECT * FROM pa_source_events').all()).toHaveLength(1);
    } else {
      expect(localReceiveCalls).toHaveLength(1);
      expect(localReceiveCalls[0]!.message.content).toBe('大家看下今天发布进度');
      expect(localReceiveCalls[0]!.message.attachments).toHaveLength(0);
      expect(localReceiveCalls[0]!.metadata.scope_skipped).toBe(false);
      expect(localReceiveCalls[0]!.metadata.content_parts).toEqual([{ type: 'text', text: '大家看下今天发布进度' }]);
    }

    // 6. Valid standalone image still mirrors with empty text + 1 image attachment (preserves standalone invariant)
    allowImageSuccess = true;
    await external.receive(targetAgentId, {
      messageId: 'om_team_valid_img',
      chatId: 'oc_grp_deg',
      senderId: 'ou_colleague',
      isGroup: true,
      mentioned: true,
      time: '1700000016000',
      parts: [{ type: 'image', key: 'img_valid' }],
    }, 'feishu');
    await external.recover(targetAgentId);

    const savedValid = expectMirrored('om_team_valid_img', '', false);
    expect(savedValid.attachments).toHaveLength(1);
    expect(savedValid.attachments[0]!.content_type).toBe('image/png');

    // Verify ZERO mirror_failed entries in ExternalStore
    const extDb = new DatabaseSync(extDbPath, { readOnly: true });
    const failedMirrors = extDb.prepare('SELECT id, mirror_failed FROM inbound WHERE mirror_failed IS NOT NULL').all();
    extDb.close();
    expect(failedMirrors).toEqual([]);
  } finally {
    await external?.stop();
    await close();
  }
}, 30_000);
