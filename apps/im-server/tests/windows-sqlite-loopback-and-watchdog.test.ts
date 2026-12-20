import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  allowedBrowserOrigins,
  createServer,
  defaultLoopbackPublicUrl,
} from '../src/server.js';
import { getWorkSyncDirectory } from '../src/work-sync.js';
import { registerActiveUser } from './helpers/team-fixture.js';

describe('IM Server Windows NTFS/SQLite hygiene, loopback IPv6 parity, project Work WS, and watchdog cleanup', () => {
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

  it('IM-2: avoids illegal Windows NTFS :memory: colon paths for work-sync and usage stores', async () => {
    const isolatedCwd = makeTempDir('im-mem-cwd-');
    const previousCwd = process.cwd();
    process.chdir(isolatedCwd);
    try {
      const memApp = await createServer({
        dbPath: ':memory:',
        uploadDir: join(isolatedCwd, 'uploads'),
        publicUrl: 'http://127.0.0.1:18200',
        jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
        officialReleaseFallback: false,
        usage: {
          receiverUrl: 'https://stats.example.test/im/v1/usage/ingest',
          token: 'test-token',
          acceptToken: 'test-token',
          channel: 'test',
        },
      });
      let stagedDir: string | undefined;
      try {
        expect(existsSync(join(isolatedCwd, ':memory:.work-sync'))).toBe(false);
        expect(existsSync(join(isolatedCwd, ':memory:.usage.sqlite'))).toBe(false);
        const owner = await registerActiveUser(memApp.im.identity, 'owner', 'password-1234', 'Owner');
        await expect.poll(() => memApp.im.usage?.state(owner.user.owner_id).available, { timeout: 10_000 }).toBe(true);
        const consentRes = await memApp.inject({
          method: 'PATCH',
          url: '/im/v1/usage/consent',
          headers: { authorization: `Bearer ${owner.access_token}` },
          payload: {
            enabled: true,
            receiver: 'https://stats.example.test/im/v1/usage/ingest',
            policy_version: '1',
          },
        });
        expect(consentRes.statusCode).toBe(200);
        expect(existsSync(join(isolatedCwd, ':memory:.usage.sqlite'))).toBe(false);
        stagedDir = getWorkSyncDirectory(memApp.im.db);
        expect(stagedDir).toBeDefined();
        expect(existsSync(stagedDir!)).toBe(true);
      } finally {
        await memApp.close();
      }
      if (stagedDir) expect(existsSync(stagedDir)).toBe(false);
    } finally {
      process.chdir(previousCwd);
    }
  }, 30_000);

  it('IM-3: awaits Usage worker thread and SQLite handle closure before app.close() resolves', async () => {
    const dbDir = makeTempDir('im-usage-close-');
    const dbFile = join(dbDir, 'im_service.sqlite3');
    const fileApp = await createServer({
      dbPath: dbFile,
      publicUrl: 'http://127.0.0.1:18201',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      officialReleaseFallback: false,
      usage: {
        receiverUrl: 'https://stats.example.test/im/v1/usage/ingest',
        token: 'test-token',
        acceptToken: 'test-token',
        channel: 'test',
      },
    });
    const owner = await registerActiveUser(fileApp.im.identity, 'admin', 'password-1234', 'Admin');
    fileApp.im.identity.initializeCompany(owner.user.id);
    await expect.poll(() => fileApp.im.usage?.state(owner.user.owner_id).available, { timeout: 10_000 }).toBe(true);
    await fileApp.im.usage!.consent(owner.user.owner_id, true, {}, true);

    const workerRef = (fileApp.im.usage as unknown as { worker?: { threadId: number } }).worker;
    expect(workerRef).toBeDefined();
    let workerExited = false;
    (workerRef as unknown as NodeJS.EventEmitter).once('exit', () => {
      workerExited = true;
    });

    await fileApp.close();
    expect(workerExited).toBe(true);
  }, 30_000);

  it('IM-4 & IM-8: aligns loopback IPv4/IPv6 default publicUrl, CORS, and CSP, and guards dotted static directories from EISDIR', async () => {
    expect(defaultLoopbackPublicUrl('127.0.0.1', 8011)).toBe('http://127.0.0.1:8011');
    expect(defaultLoopbackPublicUrl('::1', 8011)).toBe('http://[::1]:8011');
    expect(defaultLoopbackPublicUrl('[::1]', 8011)).toBe('http://[::1]:8011');
    expect(defaultLoopbackPublicUrl('localhost', 8011)).toBe('http://localhost:8011');
    expect(defaultLoopbackPublicUrl('0.0.0.0', 8011)).toBe('http://localhost:8011');

    for (const url of ['http://127.0.0.1:18300', 'http://localhost:18300', 'http://[::1]:18300']) {
      expect(allowedBrowserOrigins(url, '')).toEqual(
        expect.arrayContaining([
          'http://127.0.0.1:18300',
          'http://localhost:18300',
          'http://[::1]:18300',
        ]),
      );
    }

    const dist = makeTempDir('im-static-dir-');
    const trajDist = makeTempDir('im-traj-dir-');
    writeFileSync(join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
    mkdirSync(join(dist, 'folder.with.dot'), { recursive: true });
    mkdirSync(join(trajDist, 'viewer.dir'), { recursive: true });

    const app = await createServer({
      dbPath: ':memory:',
      uploadDir: join(dist, 'uploads'),
      publicUrl: 'http://[::1]:18300',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      frontendDistDir: dist,
      trajectoryDistDir: trajDist,
      officialReleaseFallback: false,
    });
    try {
      const rootRes = await app.inject({
        method: 'GET',
        url: '/login',
        headers: { origin: 'http://[::1]:18300' },
      });
      expect(rootRes.statusCode).toBe(200);
      const csp = String(rootRes.headers['content-security-policy'] ?? '');
      expect(csp).toContain('ws://[::1]:18300');
      expect(csp).toContain('ws://127.0.0.1:18300');
      expect(csp).toContain('ws://localhost:18300');

      const corsPreflight = await app.inject({
        method: 'OPTIONS',
        url: '/im/v1/auth/config',
        headers: { origin: 'http://127.0.0.1:18300' },
      });
      expect(corsPreflight.statusCode).toBe(204);
      expect(corsPreflight.headers['access-control-allow-origin']).toBe('http://127.0.0.1:18300');

      // Dotted directories must return 404 instead of 500 EISDIR read stream failure.
      const dottedFrontendDir = await app.inject({ method: 'GET', url: '/folder.with.dot' });
      expect(dottedFrontendDir.statusCode).toBe(404);
      const dottedTrajDir = await app.inject({
        method: 'GET',
        url: '/trajectory/viewer.dir',
      });
      expect(dottedTrajDir.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('IM-5 & IM-12a: delivers live agent.work.updated WS frames to project teammates (blocking non-members) and batches human avatar queries during replay', async () => {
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

      // Shared active private project group containing Alice, Bob, and proj-agent (not Carol).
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

      const makeBrowser = (userId: string) => {
        const frames: Array<Record<string, unknown>> = [];
        const socket = {
          readyState: 1,
          send: (raw: string) => frames.push(JSON.parse(raw)),
          close: vi.fn(),
        };
        const browser = {
          userId,
          sessionId: sessionRow(userId).session_id,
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

      gateway.broadcast(
        [alice.user.id, bob.user.id, carol.user.id],
        {
          op: 'event',
          event_type: 'agent.work.updated',
          data: { agent_id: 'proj-agent', revision: 7 },
        },
      );

      expect(aliceWs.frames.some(f => f.event_type === 'agent.work.updated')).toBe(true);
      expect(bobWs.frames.some(f => f.event_type === 'agent.work.updated')).toBe(true);
      expect(carolWs.frames.some(f => f.event_type === 'agent.work.updated')).toBe(false);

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

      // Also insert a legacy already-failed message that still had 'submitted' in permission_request_json
      // and an active running message within the cutoff window.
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

      // Simulate node reconnect registration: only m-live may be replayed, never m-stale or m-dead-legacy.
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
