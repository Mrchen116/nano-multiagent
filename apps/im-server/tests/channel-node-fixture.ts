import { seedDatabaseFile } from './helpers/database-file.js';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { NodeStore } from '../../../packages/personal-assistant/src/store.js';
import { requestIm } from '../../node/src/im-http.js';
import type { FastifyInstance } from 'fastify';
import type { ImContext } from '../src/context.js';
import type { Connection } from '../src/gateway.js';
import { createServer } from '../src/server.js';

/** A file-backed IM and its owner's Node store, with an explicit boundary for the test socket. */
export async function openChannelNode(dir: string, jwtSecret: string) {
  const app = await createServer({
    dbPath: seedDatabaseFile(join(dir, 'im.sqlite3')), uploadDir: join(dir, 'uploads'), publicUrl: 'http://127.0.0.1', jwtSecret,
  }) as FastifyInstance & { im: ImContext };
  const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner');

  function connect(socket: { bufferedAmount?: number; send(raw: string): void }) {
    const connection = {
      node_id: 'node', owner_id: 'owner', node_epoch: 1, token: 'gateway-token',
      socket: { readyState: 1, ...socket, close() {} },
    } as unknown as Connection;
    app.im.gateway.nodes.set('node', connection);
    return connection;
  }

  async function listen() {
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    return (path: string, init?: RequestInit) => requestIm(base, 'gateway-token', path, init);
  }

  async function close() {
    store.close();
    await app.close();
  }
  return { app, store, connect, listen, close };
}

export function bindOwnerNode(db: DatabaseSync) {
  db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('node','owner','Node','online')").run();
  db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node','owner',1)").run();
}

/** The WeChat setup and receipt suites use a personal-space owner and a fresh credential key. */
export function provisionWechatNode(db: DatabaseSync, now: string) {
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,personal_space_enabled) VALUES('owner','owner','Owner','owner',?,'active',1)").run(now);
  bindOwnerNode(db);
  const { publicKey } = generateKeyPairSync('x25519');
  const encoded = Buffer.from(publicKey.export({format: 'jwk'}).x!, 'base64url').toString('base64');
  db.prepare("INSERT INTO node_credential_keys(node_id,owner_id,key_id,algorithm,public_key,updated_at) VALUES('node','owner','key-1','X25519-HKDF-SHA256-AES-256-GCM',?,?)").run(encoded, now);
}

export function bindWechatAssistant(db: DatabaseSync, now: string) {
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,config_agent_id,created_at) VALUES('owner-chat','PA','direct','owner','personal:owner','pa_main',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('owner-chat','owner')").run();
  db.prepare("INSERT INTO personal_agent_bindings VALUES('binding','owner','owner','pa_main','node',1,'owner-chat','PA','create','active',NULL,?)").run(now);
  db.prepare("INSERT INTO pa_policies(binding_id) VALUES('binding')").run();
}

export function wechatConnection(botId: string, ownerId: string, receipt: string) {
  return {
    supportsReactions: false,
    supportsCards: false,
    config: { appId: botId, botOpenId: botId, ownerOpenId: ownerId },
    send: async () => receipt,
    reaction: async () => undefined,
    image: async () => ({ data: Buffer.alloc(0), mediaType: 'image/png' }),
    updateCard: async () => {},
  };
}

export function mentionedDirectText(senderId: string, message: { messageId: string; time: string; text: string }) {
  return {
    messageId: message.messageId, chatId: senderId, senderId, isGroup: false, mentioned: true,
    time: message.time, parts: [{ type: 'text' as const, text: message.text }],
  };
}
