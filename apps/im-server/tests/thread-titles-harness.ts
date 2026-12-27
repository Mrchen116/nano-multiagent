import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type WebSocket from 'ws';
import type { UserStreamNotificationHint } from '@nano/product-contracts';
import type { Connection } from '../src/gateway.js';
import { createServer } from '../src/server.js';

export interface RecordedFrame {
  op?: string;
  event_type?: string;
  conversation_id?: string;
  data?: Record<string, unknown>;
  notification_hint?: UserStreamNotificationHint;
}

export function attachBrowser(
  app: Awaited<ReturnType<typeof createServer>>,
  userId: string,
  sessionId: string,
): { frames: RecordedFrame[] } {
  const frames: RecordedFrame[] = [];
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    send(raw: string) {
      frames.push(JSON.parse(raw) as RecordedFrame);
    },
    close() {},
  } as unknown as WebSocket;
  app.im.gateway.browsers.add({ socket, userId, sessionId, ready: true, cursor: 0 });
  return { frames };
}

export function signTestAccessToken(secret: string, sub: string, sid: string): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub,
    sid,
    epoch: 1,
    iat: nowSec,
    exp: nowSec + 900,
    type: 'access',
    jti: randomBytes(8).toString('hex'),
  })}`;
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export async function flushAsync() {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export async function createThreadTitleFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'nano-im-thread-titles-'));
  let clockMs = Date.now();
  const app = await createServer({
    dbPath: join(dir, 'im.sqlite3'),
    uploadDir: join(dir, 'uploads'),
    publicUrl: 'http://127.0.0.1',
    jwtSecret: 'thread-titles-secret',
  });
  app.im.now = () => clockMs;

  const { db } = app.im;
  const ts = new Date(clockMs).toISOString();
  const expiresAt = Math.floor(clockMs / 1000) + 3600;

  for (const [id, name, locale] of [
    ['alice', 'Alice', 'zh'],
    ['bob', 'Bob', 'en'],
    ['carol', 'Carol', 'zh'],
  ] as const) {
    db.prepare(
      `INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,membership_status,personal_space_enabled,auth_epoch)
       VALUES(?,?,?,?, 'hash', ?, ?, 'active', 1, 1)`,
    ).run(id, id, name, id, locale, ts);
    db.prepare(
      "INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at,revoked) VALUES(?,?,1,'rhash',?,0)",
    ).run(`sess-${id}`, id, expiresAt);
  }

  const aliceToken = signTestAccessToken('thread-titles-secret', 'alice', 'sess-alice');
  const bobToken = signTestAccessToken('thread-titles-secret', 'bob', 'sess-bob');
  const carolToken = signTestAccessToken('thread-titles-secret', 'carol', 'sess-carol');

  const nodeConns = new Map<string, Connection>();
  for (const [nodeId, ownerId] of [
    ['node-alice', 'alice'],
    ['node-bob', 'bob'],
  ] as const) {
    db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES(?,?,?,'online')").run(
      nodeId,
      ownerId,
      nodeId,
    );
    db.prepare('INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES(?,?,1)').run(nodeId, ownerId);
    const conn: Connection = {
      node_id: nodeId,
      owner_id: ownerId,
      node_epoch: 1,
      token: `tok-${nodeId}`,
      lastSeen: clockMs,
      socket: { readyState: 1, bufferedAmount: 0, send() {}, close() {} } as unknown as WebSocket,
    };
    app.im.gateway.nodes.set(nodeId, conn);
    nodeConns.set(nodeId, conn);
  }

  const registerAgent = (agentId: string, ownerId: string, nodeId: string, displayName: string) => {
    db.prepare(
      `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at)
       VALUES(?,?,?,?,'/ws','global','team','company:default',?,?)`,
    ).run(agentId, ownerId, nodeId, displayName, ts, ts);
    db.prepare(
      `INSERT INTO users(id,username,display_name,owner_id,password_hash,created_at,membership_status,personal_space_enabled,auth_epoch)
       VALUES(?,?,?,?,'hash',?,'active',0,1)`,
    ).run(`u_${agentId}`, `agent:${agentId}`, displayName, ownerId, ts);
  };

  registerAgent('coder', 'alice', 'node-alice', 'Coder');
  registerAgent('reviewer', 'bob', 'node-bob', 'Reviewer');
  registerAgent('pa_alice', 'alice', 'node-alice', 'Alice PA');

  db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_pa_alice','direct','Alice PA','alice',?)").run(ts);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_pa_alice','alice'),('c_pa_alice','u_pa_alice')").run();
  db.prepare(
    `INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at)
     VALUES('b_alice','alice','alice','pa_alice','node-alice',1,'c_pa_alice','Alice PA','rk-1','active',?)`,
  ).run(ts);
  db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b_alice',1,'[]')").run();
  db.prepare("INSERT INTO pa_runtime_status(binding_id,node_epoch,available) VALUES('b_alice',1,1)").run();

  const rpcCalls: Array<{ nodeId: string; payload: Record<string, unknown> }> = [];
  let rpcBehavior: (nodeId: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>> = async () => ({
    title: '自动提炼短标题',
  });
  const origRequest = app.im.gateway.request.bind(app.im.gateway);
  app.im.gateway.request = (async (nodeId: string, type: string, payload: Record<string, unknown>) => {
    if (type === 'node.thread.title.request') {
      rpcCalls.push({ nodeId, payload });
      return rpcBehavior(nodeId, payload);
    }
    return origRequest(nodeId, type as never, payload as never);
  }) as typeof app.im.gateway.request;

  const aliceBrowser = attachBrowser(app, 'alice', 'sess-alice');
  const bobBrowser = attachBrowser(app, 'bob', 'sess-bob');

  return {
    app,
    db,
    ts,
    aliceToken,
    bobToken,
    carolToken,
    nodeConns,
    rpcCalls,
    aliceBrowser,
    bobBrowser,
    getClockMs: () => clockMs,
    advanceClockMs: (delta: number) => { clockMs += delta; },
    setRpcBehavior: (fn: typeof rpcBehavior) => { rpcBehavior = fn; },
    async close() {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
