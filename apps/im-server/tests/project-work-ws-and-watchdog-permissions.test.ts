import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from '../src/server.js';
import { registerActiveUser } from './helpers/team-fixture.js';

describe('IM Server project-scoped Work WS broadcast, replay avatar batching, and watchdog permission cleanup', () => {
  const tempDirs: string[] = [];
  const makeTempDir = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    while (tempDirs.length) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('IM-5 & IM-12a: delivers live agent.work.updated WS frames to project teammates in O(1) queries and batches replay human avatars', async () => {
    const dir = makeTempDir('im-project-work-');
    const app = await createServer({
      dbPath: join(dir, 'im.sqlite'),
      publicUrl: 'http://127.0.0.1:18400',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      officialReleaseFallback: false,
    });
    try {
      const { db, identity, gateway } = app.im;
      const alice = await registerActiveUser(identity, 'alice', 'password-1234', 'Alice');
      identity.initializeCompany(alice.user.id);
      const bob = await registerActiveUser(identity, 'bob', 'password-1234', 'Bob');
      const carol = await registerActiveUser(identity, 'carol', 'password-1234', 'Carol');

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,space_id,is_stale,created_at,updated_at)
         VALUES('proj-agent',?,'node-a','Project Agent','global','project','company:default',0,?,?)`,
      ).run(alice.user.owner_id, nowIso, nowIso);
      const agentUser = app.im.messaging.agentUser('proj-agent');

      db.prepare(
        `INSERT INTO conversations(id,title,type,visibility,space_id,creator_id,created_at)
         VALUES('proj-group','Project Alpha','group','private','company:default',?,?)`,
      ).run(alice.user.id, nowIso);
      const addMember = db.prepare(
        'INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)',
      );
      addMember.run('proj-group', alice.user.id);
      addMember.run('proj-group', bob.user.id);
      addMember.run('proj-group', agentUser.id);

      const sessionRow = (userId: string) =>
        db.prepare('SELECT session_id FROM auth_sessions WHERE user_id=? LIMIT 1').get(userId) as {
          session_id: string;
        };

      const makeBrowser = (userId: string, sessionId = sessionRow(userId).session_id) => {
        const frames: Array<Record<string, unknown>> = [];
        const socket = {
          readyState: 1,
          send: (raw: string) => frames.push(JSON.parse(raw)),
          close: vi.fn(),
        };
        const browser = {
          userId,
          sessionId,
          socket,
          cursor: 0,
          ready: true,
        };
        gateway.browsers.add(browser as never);
        return { browser, frames };
      };

      const aliceWs = makeBrowser(alice.user.id);
      const bobWs = makeBrowser(bob.user.id);
      const carolWs = makeBrowser(carol.user.id);

      const countSql = (fn: () => void): number => {
        let count = 0;
        const orig = db.prepare.bind(db);
        const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
          count += 1;
          return orig(sql);
        }) as typeof db.prepare);
        try {
          fn();
        } finally {
          spy.mockRestore();
        }
        return count;
      };

      const baseAudience = [alice.user.id, bob.user.id, carol.user.id];
      // Warm compiled statement cache on first broadcast, then verify O(1) statement count invariance.
      gateway.broadcast(baseAudience, {
        op: 'event',
        event_type: 'agent.work.updated',
        data: { agent_id: 'proj-agent', revision: 6 },
      });
      aliceWs.frames.length = 0;
      bobWs.frames.length = 0;
      carolWs.frames.length = 0;

      const queriesAt3 = countSql(() =>
        gateway.broadcast(baseAudience, {
          op: 'event',
          event_type: 'agent.work.updated',
          data: { agent_id: 'proj-agent', revision: 7 },
        }),
      );

      expect(aliceWs.frames.some(f => f.event_type === 'agent.work.updated')).toBe(true);
      expect(bobWs.frames.some(f => f.event_type === 'agent.work.updated')).toBe(true);
      expect(carolWs.frames.some(f => f.event_type === 'agent.work.updated')).toBe(false);

      // Verify strict O(1) SQLite query count invariance as audience scales from 3 to 15 viewers.
      const expiresAt = Math.floor(Date.now() / 1000) + 3600;
      const expandedAudience = [...baseAudience];
      for (let i = 0; i < 12; i++) {
        const uid = `proj-extra-${i}`;
        db.prepare(
          `INSERT INTO users(id,username,display_name,owner_id,password_hash,created_at,membership_status,personal_space_enabled,auth_epoch)
           VALUES(?,?,?,?,'h',?,'active',1,1)`,
        ).run(uid, uid, uid, uid, nowIso);
        db.prepare(
          "INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at,revoked) VALUES(?,?,1,'rh',?,0)",
        ).run(`sess-${uid}`, uid, expiresAt);
        if (i % 2 === 0) addMember.run('proj-group', uid);
        makeBrowser(uid, `sess-${uid}`);
        expandedAudience.push(uid);
      }
      const queriesAt15 = countSql(() =>
        gateway.broadcast(expandedAudience, {
          op: 'event',
          event_type: 'agent.work.updated',
          data: { agent_id: 'proj-agent', revision: 8 },
        }),
      );
      expect(queriesAt15).toBe(queriesAt3);

      // Verify Gateway.replay() batches human avatar lookups across multiple replayed events (IM-12a).
      for (let i = 0; i < 15; i++) {
        app.im.messaging.insertMessage(
          'proj-group',
          i % 2 === 0 ? alice.user.id : bob.user.id,
          'user',
          `hello-${i}`,
          [],
          null,
          'completed',
        );
      }
      const replayFrames: Array<Record<string, unknown>> = [];
      const replayBrowser = {
        userId: bob.user.id,
        sessionId: sessionRow(bob.user.id).session_id,
        socket: {
          readyState: 1,
          send: (raw: string) => replayFrames.push(JSON.parse(raw)),
          close: vi.fn(),
        },
        cursor: 0,
        ready: false,
      };
      let avatarSelectCount = 0;
      const origPrepare = db.prepare.bind(db);
      const prepareSpy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
        if (sql.includes('SELECT id, avatar_version FROM users')) avatarSelectCount++;
        return origPrepare(sql);
      }) as typeof db.prepare);
      try {
        gateway.replay(replayBrowser as never, 0);
      } finally {
        prepareSpy.mockRestore();
      }
      const messageEvents = replayFrames.filter(f => f.event_type === 'message.created');
      expect(messageEvents.length).toBe(15);
      expect(avatarSelectCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('IM-6: invalidates pending/submitted permission cards on relay watchdog timeout and avoids replaying dead permissions on node.register', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const base = Date.parse('2026-12-20T00:00:00.000Z');
    vi.setSystemTime(base);
    vi.stubEnv('IM_RELAY_WATCHDOG_INTERVAL_SECONDS', '30');
    vi.stubEnv('IM_RELAY_WATCHDOG_TIMEOUT_SECONDS', '120');

    const dir = makeTempDir('im-watchdog-perm-');
    const app = await createServer({
      dbPath: join(dir, 'im.sqlite'),
      publicUrl: 'http://127.0.0.1:18500',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      officialReleaseFallback: false,
    });
    try {
      const { db, identity, gateway } = app.im;
      const owner = await registerActiveUser(identity, 'owner', 'password-1234', 'Owner');
      identity.initializeCompany(owner.user.id);
      const t = (offsetSec: number) => new Date(base + offsetSec * 1000).toISOString();

      db.prepare('INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES(?,?,?,?)').run(
        'node-1',
        owner.user.owner_id,
        'Node 1',
        'online',
      );
      db.prepare(
        'INSERT INTO node_binding_state(node_id,owner_id,node_epoch,runtime_token_hash) VALUES(?,?,?,?)',
      ).run('node-1', owner.user.owner_id, 2, 'hash-node-1');

      db.prepare("INSERT INTO conversations(id,title,created_at) VALUES('c1','Chat 1',?)").run(t(-300));
      const stalePerms = JSON.stringify([
        {
          request_id: 'req-pending',
          status: 'pending',
          node_id: 'node-1',
          node_epoch: 2,
          lifecycle_revision: 1,
        },
        {
          request_id: 'req-submitted',
          status: 'submitted',
          decision: 'allow_once',
          node_id: 'node-1',
          node_epoch: 2,
          lifecycle_revision: 1,
        },
        {
          request_id: 'req-resolved',
          status: 'resolved',
          decision: 'allow_once',
          node_id: 'node-1',
          node_epoch: 2,
          lifecycle_revision: 1,
        },
      ]);
      const livePerms = JSON.stringify([
        {
          request_id: 'req-live-submitted',
          status: 'submitted',
          decision: 'allow_once',
          node_id: 'node-1',
          node_epoch: 2,
          lifecycle_revision: 1,
        },
      ]);

      db.prepare(
        `INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,permission_request_json,awaiting_permission_at,created_at)
         VALUES(?,?,?,?,?,?,?,?)`,
      ).run('m-stale', 'c1', owner.user.id, 'Working...', 'running', stalePerms, t(-250), t(-250));

      db.prepare(
        `INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,permission_request_json,awaiting_permission_at,created_at)
         VALUES(?,?,?,?,?,?,?,?)`,
      ).run('m-dead-legacy', 'c1', owner.user.id, 'Old failed', 'failed', stalePerms, null, t(-500));

      db.prepare(
        `INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,permission_request_json,awaiting_permission_at,created_at)
         VALUES(?,?,?,?,?,?,?,?)`,
      ).run('m-live', 'c1', owner.user.id, 'Active run', 'running', livePerms, null, t(-10));

      await vi.advanceTimersByTimeAsync(30_000);

      const staleRow = db
        .prepare('SELECT delivery_status, awaiting_permission_at, permission_request_json FROM messages WHERE id=?')
        .get('m-stale') as {
        delivery_status: string;
        awaiting_permission_at: string | null;
        permission_request_json: string;
      };
      expect(staleRow.delivery_status).toBe('failed');
      expect(staleRow.awaiting_permission_at).toBeNull();
      const updatedPerms = JSON.parse(staleRow.permission_request_json) as Array<Record<string, unknown>>;
      expect(updatedPerms).toEqual([
        expect.objectContaining({
          request_id: 'req-pending',
          status: 'invalidated',
          reason: 'relay_watchdog_timeout',
        }),
        expect.objectContaining({
          request_id: 'req-submitted',
          status: 'invalidated',
          reason: 'relay_watchdog_timeout',
        }),
        expect.objectContaining({
          request_id: 'req-resolved',
          status: 'resolved',
        }),
      ]);

      const sentToNode: Array<Record<string, unknown>> = [];
      const sendSpy = vi.spyOn(gateway, 'send').mockImplementation((_nodeId, frame) => {
        sentToNode.push(frame as Record<string, unknown>);
        return true;
      });
      try {
        gateway.replaySubmittedPermissions({
          node_id: 'node-1',
          node_epoch: 2,
        });
      } finally {
        sendSpy.mockRestore();
      }
      const replayedPermissionResponses = sentToNode.filter(
        f => f.type === 'node.streaming_delta' && (f.payload as { kind?: string })?.kind === 'permission_response',
      );
      expect(replayedPermissionResponses).toHaveLength(1);
      expect(replayedPermissionResponses[0]).toMatchObject({
        type: 'node.streaming_delta',
        payload: {
          kind: 'permission_response',
          message_id: 'm-live',
          request_id: 'req-live-submitted',
          decision: 'allow_once',
        },
      });
    } finally {
      await app.close();
    }
  });
});
