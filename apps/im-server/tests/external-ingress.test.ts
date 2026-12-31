import { openChannelNode, bindOwnerNode } from './channel-node-fixture.js';
import { temporaryDirectory } from './server-fixture.js';
import { join } from 'node:path';
import { expect, it } from 'vitest';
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
    db.prepare(`INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,
      conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,created_at)
      VALUES('ext','binding','outbound',1,0,?,'[]',?,'fingerprint','{}','confirmed',?)`)
      .run(saved.conversation_id, JSON.stringify({invite:{id:issued.id}, transport:{kind:'feishu'}}), now);
    await external.receive('agent', {...message, messageId:'echo', parts:[
      {type:'text', text:`回传 ${issued.invite_url}，已收到 ${issued.code.toLowerCase()}`},
    ]});
    await external.recover();
    const echo = db.prepare("SELECT id,content FROM messages WHERE caller_idempotency_key=?").get('shadow:external:agent:app:echo')!;
    expect(echo.content).toBe('回传 [团队邀请]，已收到 [团队邀请]');
    expect(JSON.stringify(app.im.messaging.message(String(echo.id))).toUpperCase()).not.toContain(issued.code);
    expect(errors.every(error => String(error).includes('Response lost after IM committed'))).toBe(true);
  } finally {
    await external?.stop();
    await close();
  }
}, 30_000); // Includes real HTTP, SQLite close/reopen and recovery after a lost receipt.
