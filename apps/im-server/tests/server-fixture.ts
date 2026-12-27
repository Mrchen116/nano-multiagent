import { seedDatabaseFile } from './helpers/database-file.js';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { onTestFinished, vi } from 'vitest';
import type { ImContext } from '../src/context.js';
import type { Connection } from '../src/gateway.js';
import { createServer } from '../src/server.js';

export function temporaryDirectory(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function createServerFixture(publicUrl = 'http://localhost') {
  const dir = temporaryDirectory('im-server-fixture-');
  const app = await createServer({
    dbPath: seedDatabaseFile(join(dir, 'im.db')), publicUrl, jwtSecret: 'im-server-fixture-test-secret',
  }) as FastifyInstance & { im: ImContext };
  onTestFinished(() => app.close());

  let registration = Promise.resolve();
  const register = (username: string, displayName = username) => {
    const next = registration.then(async () => {
      if (app.im.identity.isSetupRequired()) return app.im.identity.setupInitialAdmin({username,password:'password-123',displayName});
      const owner = app.im.db.prepare('SELECT admin_id FROM company_initialization WHERE singleton=1').get()!.admin_id as string;
      const invite = app.im.identity.createInvite(owner,{},publicUrl);
      return app.im.identity.registerAccount({username,password:'password-123',displayName,inviteCode:invite.code});
    });
    registration = next.then(() => undefined);
    return next;
  };
  function request(
    token: string, method: NonNullable<InjectOptions['method']>, url: string,
    payload?: InjectOptions['payload'], headers?: InjectOptions['headers'],
  ) {
    return app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}`, ...headers } });
  }
  return { app, db: app.im.db, dir, register, request };
}

export async function createTeamFixture() {
  const server = await createServerFixture();
  const { app, db, register } = server;
  const alice = await register('alice', 'Alice');
  app.im.identity.initializeCompany(alice.user.id);

  async function registerMember(username: string, displayName: string) {
    const member = await register(username, displayName);
    db.prepare("UPDATE users SET membership_status='active' WHERE id=?").run(member.user.id);
    return member;
  }
  const bob = await registerMember('bob', 'Bob');

  function attachOnlineNode(
    nodeId: string, ownerId: string,
    { node_epoch = 1, ...capabilities }: Partial<Pick<Connection, 'node_epoch' | 'agent_lifecycle_v1'>> = {},
  ) {
    db.prepare(
      "INSERT OR REPLACE INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES(?,?,?,'online',?,2,'2.5.0')",
    ).run(nodeId, ownerId, nodeId, new Date().toISOString());
    db.prepare('INSERT OR REPLACE INTO node_binding_state(node_id,owner_id,node_epoch) VALUES(?,?,?)').run(nodeId, ownerId, node_epoch);
    const sentFrames: Array<{ type: string; payload: any }> = [];
    const socket = Object.assign(new EventEmitter(), {
      readyState: 1,
      send(raw: string) { sentFrames.push(JSON.parse(raw)); },
      close: vi.fn(),
    });
    const connection = { node_id: nodeId, owner_id: ownerId, node_epoch, socket, ...capabilities } as unknown as Connection;
    app.im.gateway.nodes.set(nodeId, connection);
    return { connection, sentFrames };
  }

  return { ...server, alice, bob, registerMember, attachOnlineNode };
}
