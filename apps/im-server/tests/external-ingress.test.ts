import { openChannelNode, bindOwnerNode } from './channel-node-fixture.js';
import { temporaryDirectory } from './server-fixture.js';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FeishuFileValidationError, FeishuPermissionError } from '@nano/channels';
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
    expect(errors.every(error => String(error).includes('Response lost after IM committed'))).toBe(true);
  } finally {
    await external?.stop();
    await close();
  }
}, 30_000); // Includes real HTTP, SQLite close/reopen and recovery after a lost receipt.

it.each([true, false])('marks deterministic Feishu inbound media failures scope_skipped so IM shadow mirroring never extra-wakes PA (paOwnChannel=%s)', async paOwnChannel => {
  const directory = temporaryDirectory(`nano-external-pa-nowake-${paOwnChannel}-`);
  const { app, store, connect, listen, close } = await openChannelNode(directory, 'isolated-external-pa-nowake-secret');
  let external: ExternalChannels | undefined;
  const wakeFrames: unknown[] = [];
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

    connect({ send(frame: unknown) { wakeFrames.push(frame); } });
    const nodeHttp = await listen();
    const sentToFeishu: string[] = [];
    const localReceiveCalls: unknown[] = [];
    let allowFileSuccess = false;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');

    external = new ExternalChannels(join(directory, 'external.sqlite3'), {
      nodeId: 'node',
      ownerId: 'owner',
      store,
      personalAgent: agentId => agentId === 'pa-agent',
      relay: {
        ready: true,
        request: async (type, payload) => {
          if (type === 'node.streaming_delta' && payload.kind === 'turn_start') {
            return { type: 'ack', payload: { message_id: `im_notice_${Date.now()}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
      im: (path, init) => nodeHttp(path, init),
      receive: async input => { localReceiveCalls.push(input); },
      permission: async () => {},
      onError: () => {},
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

    // 1. Oversized inbound file fails deterministically -> notice sent, mirrored with scope_skipped=true, 0 pa_source_events
    await external.receive(targetAgentId, {
      messageId: 'om_fail_file',
      chatId: 'oc_dm',
      senderId: 'sender',
      isGroup: false,
      mentioned: false,
      time: '1700000001000',
      parts: [{ type: 'file', key: 'fk_huge', fileName: 'huge.zip' }],
    }, 'feishu');

    // 2. Permission-denied inbound image fails deterministically -> notice sent, mirrored with scope_skipped=true, 0 pa_source_events
    await external.receive(targetAgentId, {
      messageId: 'om_fail_img',
      chatId: 'oc_dm',
      senderId: 'sender',
      isGroup: false,
      mentioned: false,
      time: '1700000002000',
      parts: [{ type: 'image', key: 'img_denied' }],
    }, 'feishu');
    await external.recover(targetAgentId);

    expect(sentToFeishu).toHaveLength(2);
    expect(sentToFeishu[0]).toContain('超过 25 MiB 上限');
    expect(sentToFeishu[1]).toContain('im:resource');
    expect(localReceiveCalls).toHaveLength(0);

    const fileRow = db.prepare("SELECT id, content FROM messages WHERE caller_idempotency_key=?").get(`shadow:external:${targetAgentId}:app:om_fail_file`) as { id: string; content: string } | undefined;
    const imgRow = db.prepare("SELECT id, content FROM messages WHERE caller_idempotency_key=?").get(`shadow:external:${targetAgentId}:app:om_fail_img`) as { id: string; content: string } | undefined;
    expect(fileRow?.content).toBe('[文件: huge.zip]');
    expect(imgRow?.content).toBe('[图片]');

    const fileFacts = JSON.parse((db.prepare('SELECT facts_json FROM provider_message_facts WHERE message_id=?').get(fileRow!.id) as { facts_json: string }).facts_json);
    const imgFacts = JSON.parse((db.prepare('SELECT facts_json FROM provider_message_facts WHERE message_id=?').get(imgRow!.id) as { facts_json: string }).facts_json);
    expect(fileFacts.scope_skipped).toBe(true);
    expect(imgFacts.scope_skipped).toBe(true);

    const paEventsAfterFailure = db.prepare('SELECT * FROM pa_source_events').all();
    expect(paEventsAfterFailure).toHaveLength(0);
    expect(wakeFrames.filter(f => JSON.stringify(f).includes('pa.') || JSON.stringify(f).includes('observation'))).toHaveLength(0);

    // 3. Subsequent valid inbound file still wakes PA normally (scope_skipped=false)
    allowFileSuccess = true;
    await external.receive(targetAgentId, {
      messageId: 'om_ok_file',
      chatId: 'oc_dm',
      senderId: 'sender',
      isGroup: false,
      mentioned: false,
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
