import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { createServer } from '../src/server.js';
import { transaction } from '../src/context.js';

type App = Awaited<ReturnType<typeof createServer>>;

function setup(app: App, count: number) {
  const { db, identity, messaging } = app.im;
  identity.authenticateRequest = req => identity.user(String(req.headers['x-user']))!;
  const insertUser = db.prepare(`INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status)
    VALUES(?,?,?,?,datetime('now'),'active')`);
  const addMember = db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('group',?)");
  transaction(db, () => {
    db.exec("INSERT INTO conversations(id,title,type,created_at) VALUES('group','Group','group',datetime('now'))");
    for (let i = 0; i < count; i++) {
      const id = 'u' + i;
      insertUser.run(id, id, id, id);
      addMember.run(id);
    }
  });
  const send = (id: string) => messaging.insertMessage('group', id, 'user', 'hello', [], null, 'completed', { trackReceipts: true }).id;
  const confirm = async (userId: string, ids: string[], read = false) => {
    const response = await app.inject({
      method: 'POST', url: '/im/v1/message-receipts', headers: { 'x-user': userId },
      payload: read ? { message_ids: [], read_message_ids: ids } : { message_ids: ids },
    });
    expect(response.statusCode).toBe(200);
  };
  return { send, confirm };
}

function listen(app: App, userId: string, sessionId: string) {
  const events: Array<{event_id: number; data: Record<string, unknown>}> = [];
  const socket = {
    readyState: 1, bufferedAmount: 0, close() {},
    send(raw: string) {
      const frame = JSON.parse(raw);
      if (frame.event_type === 'message.receipts_changed') events.push(frame);
    },
  } as unknown as WebSocket;
  app.im.db.prepare(`INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at)
    VALUES(?,?,0,'test',unixepoch()+3600)`).run(sessionId, userId);
  const browser = { socket, userId, sessionId, ready: true, cursor: 0, connectedAt: Date.now(), lastSeen: Date.now() };
  app.im.gateway.browsers.add(browser);
  return { browser, events };
}

it('coalesces a thousand-member burst for current authors across devices, preserving individual facts and bounded replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'im-receipt-burst-'));
  const app = await createServer({ dbPath: ':memory:', uploadDir: dir, publicUrl: 'http://127.0.0.1', jwtSecret: 'test' });
  try {
    const { db, gateway } = app.im;
    const { send, confirm } = setup(app, 1000);
    const first = send('u0');
    const second = send('u1');
    const a = listen(app, 'u0', 'desktop');
    const b = listen(app, 'u0', 'phone');
    const c = listen(app, 'u1', 'other');
    const d = listen(app, 'u2', 'reader');
    const cursor = db.prepare('SELECT MAX(event_id) n FROM conversation_events').get()!.n as number;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 1; i < 1000; i++) await confirm('u' + i, [first]);
    vi.advanceTimersByTime(160);
    await confirm('u2', [first, second], true);
    expect(db.prepare('SELECT status, COUNT(*) n FROM message_receipts WHERE message_id=? GROUP BY status ORDER BY status').all(first))
      .toEqual([{ status: 1, n: 998 }, { status: 2, n: 1 }]);
    expect(a.events).toHaveLength(0);
    // The last ACK cannot postpone the initial deadline.
    vi.advanceTimersByTime(60);
    expect(a.events).toHaveLength(1);
    expect(b.events).toEqual(a.events);
    expect(c.events).toEqual(a.events);
    expect(d.events).toHaveLength(0);
    expect(a.events[0]!.data).not.toHaveProperty('receipts');
    await confirm('u2', [first, second], true);
    vi.advanceTimersByTime(300);
    expect(a.events).toHaveLength(1);

    // The generic replay hint also repairs badges after a missed live-only conversation.read.
    gateway.replay(d.browser, cursor);
    expect(d.events.map(e => e.event_id)).toEqual([a.events[0]!.event_id]);

    const result = await app.inject({
      method: 'POST', url: '/im/v1/conversations/group/read', headers: { 'x-user': 'u3' },
      payload: { last_read_message_id: second, receipt_message_ids: [first, second] },
    });
    expect(result.statusCode).toBe(200);
    db.exec("DELETE FROM conversation_participants WHERE conversation_id='group' AND user_id='u1'");
    db.exec("UPDATE auth_sessions SET revoked=1 WHERE session_id='phone'");
    vi.advanceTimersByTime(220);
    expect(a.events).toHaveLength(2);
    expect(b.events).toHaveLength(1);
    expect(c.events).toHaveLength(1);
    expect(d.events).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

it('recovers committed receipts after shutdown before the flush and retries a failed event transaction', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'im-receipt-restart-'));
  const options = { dbPath: join(dir, 'db.sqlite3'), uploadDir: dir, publicUrl: 'http://127.0.0.1', jwtSecret: 'test' };
  let app = await createServer(options);
  try {
    const { send, confirm } = setup(app, 50);
    const id = send('u0');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await confirm('u1', [id]);
    await app.close();
    app = await createServer(options);
    const { db } = app.im;
    const count = () => db.prepare("SELECT COUNT(*) n FROM conversation_events WHERE event_type='message.receipts_changed'").get()!.n;
    expect(count()).toBe(0);
    db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON conversation_events WHEN NEW.event_type='message.receipts_changed'
      BEGIN SELECT RAISE(ABORT, 'transient failure'); END`);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      vi.advanceTimersByTime(300);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('flush failed'), expect.anything());
    } finally {
      errors.mockRestore();
    }
    expect(count()).toBe(0);
    db.exec('DROP TRIGGER fail_receipt');
    vi.advanceTimersByTime(2000);
    expect(count()).toBe(1);
    expect(db.prepare("SELECT status FROM message_receipts WHERE message_id=? AND recipient_id='u1'").get(id)!.status).toBe(1);
  } finally {
    vi.useRealTimers();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps small-group confirmations immediate and rolls back receipt changes if an event cannot be persisted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'im-receipt-small-'));
  const app = await createServer({ dbPath: ':memory:', uploadDir: dir, publicUrl: 'http://127.0.0.1', jwtSecret: 'test' });
  try {
    const { db } = app.im;
    const { send, confirm } = setup(app, 3);
    const id = send('u0');
    const author = listen(app, 'u0', 'primary');
    await confirm('u1', [id]);
    expect(author.events).toHaveLength(1);
    const read = () => app.inject({
      method: 'POST', url: '/im/v1/conversations/group/read', headers: { 'x-user': 'u1' },
      payload: { last_read_message_id: id },
    });
    db.exec(`CREATE TEMP TRIGGER reject_notification BEFORE INSERT ON conversation_events WHEN NEW.event_type='message.receipts_changed'
      BEGIN SELECT RAISE(ABORT, 'receipt event rejected'); END`);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect((await read()).statusCode).toBe(500);
    } finally {
      stderr.mockRestore();
    }
    expect(author.events).toHaveLength(1);
    expect(db.prepare("SELECT status FROM message_receipts WHERE message_id=? AND recipient_id='u1'").get(id)!.status).toBe(1);
    db.exec('DROP TRIGGER reject_notification');
    expect((await read()).statusCode).toBe(200);
    expect(author.events).toHaveLength(2);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
