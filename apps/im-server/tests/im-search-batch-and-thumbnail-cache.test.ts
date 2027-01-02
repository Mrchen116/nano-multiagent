import { existsSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { StatementSync } from 'node:sqlite';
import Fastify from 'fastify';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { registerMediaRoutes } from '../src/media.js';
import { registerMessagingRoutes } from '../src/messaging.js';
import { personalFixture } from './personal-fixture.js';

function countQueries<T>(fn: () => T): { result: T; queries: number } {
  let queries = 0;
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIterate = StatementSync.prototype.iterate;
  const origRun = StatementSync.prototype.run;
  StatementSync.prototype.get = function (...args: any[]) {
    queries++;
    return origGet.apply(this, args as any);
  };
  StatementSync.prototype.all = function (...args: any[]) {
    queries++;
    return origAll.apply(this, args as any);
  };
  StatementSync.prototype.iterate = function (...args: any[]) {
    queries++;
    return origIterate.apply(this, args as any);
  };
  StatementSync.prototype.run = function (...args: any[]) {
    queries++;
    return origRun.apply(this, args as any);
  };
  try {
    return { result: fn(), queries };
  } finally {
    StatementSync.prototype.get = origGet;
    StatementSync.prototype.all = origAll;
    StatementSync.prototype.iterate = origIterate;
    StatementSync.prototype.run = origRun;
  }
}

async function countQueriesAsync<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; queries: number; ms: number }> {
  let queries = 0;
  const origGet = StatementSync.prototype.get;
  const origAll = StatementSync.prototype.all;
  const origIterate = StatementSync.prototype.iterate;
  const origRun = StatementSync.prototype.run;
  StatementSync.prototype.get = function (...args: any[]) {
    queries++;
    return origGet.apply(this, args as any);
  };
  StatementSync.prototype.all = function (...args: any[]) {
    queries++;
    return origAll.apply(this, args as any);
  };
  StatementSync.prototype.iterate = function (...args: any[]) {
    queries++;
    return origIterate.apply(this, args as any);
  };
  StatementSync.prototype.run = function (...args: any[]) {
    queries++;
    return origRun.apply(this, args as any);
  };
  const t0 = performance.now();
  try {
    const result = await fn();
    return { result, queries, ms: performance.now() - t0 };
  } finally {
    StatementSync.prototype.get = origGet;
    StatementSync.prototype.all = origAll;
    StatementSync.prototype.iterate = origIterate;
    StatementSync.prototype.run = origRun;
  }
}

it('IM-12b: batches cross-conversation message hydration and conversation projection on GET /im/v1/messages/search', async () => {
  const { ctx, db } = personalFixture();
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  try {
    expect(countQueries(() => ctx.messaging.records.messagesByIds([])).queries).toBe(0);

    const createdIds: string[] = [];
    for (let c = 0; c < 5; c++) {
      const cid = `search-grp-${c}`;
      db.prepare(
        "INSERT INTO conversations(id,title,type,visibility,space_id,created_at) VALUES(?,?, 'group','private','company:default','2026-01-01T00:00:00Z')",
      ).run(cid, `Group ${c}`);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,'u1'),(?,'u2'),(?,'a1')").run(
        cid,
        cid,
        cid,
      );
      for (let i = 0; i < 10; i++) {
        const msg = ctx.messaging.insertMessage(
          cid,
          i % 3 === 0 ? 'a1' : i % 2 === 0 ? 'u1' : 'u2',
          i % 3 === 0 ? 'agent' : 'user',
          `searchtarget keyword item ${c}-${i}`,
          [],
          null,
          'completed',
          {
            created_at: `2026-02-01T00:${String(c).padStart(2, '0')}:${String(i).padStart(2, '0')}Z`,
            ...(i === 0 ? { trackReceipts: true } : {}),
          },
        );
        createdIds.push(msg.id);
      }
    }

    const reversed = [...createdIds].reverse();
    const batched = ctx.messaging.records.messagesByIds(reversed);
    const individual = reversed.map(id => ctx.messaging.message(id));
    expect(batched).toEqual(individual);
    expect(() => ctx.messaging.records.messagesByIds([createdIds[0]!, 'missing-id'])).toThrow('message not found');

    const searchRun = await countQueriesAsync(() =>
      app.inject({ url: '/im/v1/messages/search?q=searchtarget&limit=50', headers: { 'x-user': 'u1' } }),
    );
    expect(searchRun.result.statusCode).toBe(200);
    expect(searchRun.result.json().messages).toHaveLength(50);
    expect(searchRun.queries).toBeLessThan(25);
  } finally {
    await app.close();
  }
});

it('IM-13: configures sharp.cache({ files: 0 }), caches .thumb480.webp thumbnails atomically while keeping Cache-Control: private, no-store, and cleans up orphaned thumbnails', async () => {
  const { ctx, db } = personalFixture();
  const temp = mkdtempSync(join(tmpdir(), 'nano-im13-thumb-'));
  const mediaDir = join(temp, 'message-images');
  const app = Fastify();
  try {
    ctx.dbPath = join(temp, 'im.sqlite');
    ctx.uploadDir = temp;

    db.prepare("INSERT INTO attachment_storage VALUES('reserved-blob','o1',100,'reserved')").run();
    await registerMediaRoutes(app, ctx);
    registerMessagingRoutes(app, ctx);

    expect(sharp.cache().files.max).toBe(0);

    const original = await sharp({
      create: { width: 1400, height: 700, channels: 3, background: '#225588' },
    })
      .png()
      .toBuffer();
    writeFileSync(join(mediaDir, 'stored-1'), original);
    db.prepare(
      "INSERT INTO message_images VALUES('img-1','chat','src-1','sha-1','image/png','photo.png',?,'stored-1')",
    ).run(original.length);

    const burst = await Promise.all(
      Array.from({ length: 8 }, () => app.inject('/im/v1/conversations/chat/images/img-1?view=thumbnail')),
    );
    for (const res of burst) {
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-type']).toMatch(/^image\/webp/);
      expect(await sharp(res.rawPayload).metadata()).toMatchObject({ width: 480, height: 240 });
    }
    const cachedThumbPath = join(mediaDir, 'stored-1.thumb480.webp');
    expect(existsSync(cachedThumbPath)).toBe(true);
    expect(readdirSync(mediaDir).filter(name => name.endsWith('.tmp'))).toEqual([]);

    const sentinelWebp = await sharp({
      create: { width: 48, height: 24, channels: 3, background: '#884422' },
    })
      .webp({ quality: 76 })
      .toBuffer();
    writeFileSync(cachedThumbPath, sentinelWebp);
    const warmHit = await app.inject('/im/v1/conversations/chat/images/img-1?view=thumbnail');
    expect(warmHit.statusCode).toBe(200);
    expect(warmHit.headers['cache-control']).toBe('private, no-store');
    expect(warmHit.rawPayload.equals(sentinelWebp)).toBe(true);
    expect(
      (await app.inject({ url: '/im/v1/conversations/chat/images/img-1?view=thumbnail', headers: { 'x-user': 'u2' } }))
        .statusCode,
    ).toBe(404);

    db.prepare(
      "INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at) VALUES('solo-a','o1','n','Solo','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
    ).run();
    db.prepare(
      "INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u-solo-a','agent:solo-a','Solo','o1','2026-01-01T00:00:00Z','active')",
    ).run();
    db.prepare(
      "INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('solo-dm','Solo DM','direct','o1','u1','2026-01-01T00:00:00Z')",
    ).run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('solo-dm','u1'),('solo-dm','u-solo-a')").run();

    writeFileSync(join(mediaDir, 'stored-unshared'), original);
    writeFileSync(join(mediaDir, 'stored-unshared.thumb480.webp'), sentinelWebp);
    writeFileSync(join(mediaDir, 'stored-shared'), original);
    writeFileSync(join(mediaDir, 'stored-shared.thumb480.webp'), sentinelWebp);
    db.prepare(
      "INSERT INTO message_images VALUES('img-unshared','solo-dm','src-u','sha-1','image/png','u.png',?,'stored-unshared')",
    ).run(original.length);
    db.prepare(
      "INSERT INTO message_images VALUES('img-shared-solo','solo-dm','src-s','sha-1','image/png','s.png',?,'stored-shared')",
    ).run(original.length);
    db.prepare(
      "INSERT INTO message_images VALUES('img-shared-chat','chat','fork:solo-dm:img-shared-solo','sha-1','image/png','s.png',?,'stored-shared')",
    ).run(original.length);

    const delRes = await app.inject({ method: 'DELETE', url: '/im/v1/conversations/solo-dm', headers: { 'x-user': 'u1' } });
    expect(delRes.statusCode).toBe(204);
    expect(existsSync(join(mediaDir, 'stored-unshared.thumb480.webp'))).toBe(false);
    expect(existsSync(join(mediaDir, 'stored-shared.thumb480.webp'))).toBe(true);

    unlinkSync(join(mediaDir, 'stored-1'));
    const missingRes = await app.inject('/im/v1/conversations/chat/images/img-1?view=thumbnail');
    expect(missingRes.statusCode).toBe(404);
    expect(existsSync(cachedThumbPath)).toBe(false);

    writeFileSync(join(mediaDir, 'orphan-blob.thumb480.webp'), sentinelWebp);
    writeFileSync(join(mediaDir, '.stored-shared.thumb480.webp.deadbeef.tmp'), sentinelWebp);
    db.prepare("INSERT INTO attachment_storage VALUES('reserved-2','o1',100,'reserved')").run();
    writeFileSync(join(mediaDir, 'reserved-2'), original);
    writeFileSync(join(mediaDir, 'reserved-2.thumb480.webp'), sentinelWebp);

    const app2 = Fastify();
    try {
      await registerMediaRoutes(app2, ctx);
      expect(existsSync(join(mediaDir, 'orphan-blob.thumb480.webp'))).toBe(false);
      expect(existsSync(join(mediaDir, '.stored-shared.thumb480.webp.deadbeef.tmp'))).toBe(false);
      expect(existsSync(join(mediaDir, 'reserved-2.thumb480.webp'))).toBe(false);
      expect(existsSync(join(mediaDir, 'stored-shared.thumb480.webp'))).toBe(true);
    } finally {
      await app2.close();
    }
  } finally {
    await app.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
