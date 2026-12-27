import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

describe('feat-1144 unread anchor metadata and read receipt decoupling', () => {
  const dirs: string[] = [];
  const servers: Array<Awaited<ReturnType<typeof createServer>>> = [];

  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  async function boot() {
    const dir = mkdtempSync(join(tmpdir(), 'im-unread-anchor-'));
    dirs.push(dir);
    const app = await createServer({
      publicUrl: 'http://127.0.0.1',
      dbPath: join(dir, 'im.sqlite'),
      uploadDir: join(dir, 'files'),
      jwtSecret: 'test-secret-feat-1144',
    });
    servers.push(app);
    async function call(method: 'GET' | 'POST' | 'PATCH', url: string, token?: string, payload?: unknown) {
      const res = await app.inject({
        method,
        url,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        payload: payload as Record<string, unknown> | undefined,
      });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
      return res.json();
    }
    const alice = await call('POST', '/im/v1/auth/setup', undefined, {
      username: 'alice',
      display_name: 'Alice',
      password: 'password-1144',
    });
    const invite = await call('POST', '/im/v1/company/invites', alice.access_token, {});
    const bob = await call('POST', '/im/v1/auth/register', undefined, {
      username: 'bob',
      display_name: 'Bob',
      password: 'password-1144',
      invite_code: invite.code,
    });
    const carol = await call('POST', '/im/v1/auth/register', undefined, {
      username: 'carol',
      display_name: 'Carol',
      password: 'password-1144',
      invite_code: invite.code,
    });
    return { app, call, alice, bob, carol };
  }

  it('returns pure main first_unread_message_id with watermark and NULL-watermark offset, decoupled from thread unread', async () => {
    const { call, alice, bob, carol } = await boot();
    const group = await call('POST', '/im/v1/conversations', alice.access_token, {
      title: 'Team',
      type: 'group',
      visibility: 'public',
      participants: [{ type: 'user', id: bob.user.id }],
    });

    // Historical messages before Carol joins
    const m1 = await call('POST', `/im/v1/conversations/${group.id}/messages`, bob.access_token, {
      sender: { type: 'user', id: bob.user.id },
      content: 'old-1',
    });
    const m2 = await call('POST', `/im/v1/conversations/${group.id}/messages`, bob.access_token, {
      sender: { type: 'user', id: bob.user.id },
      content: 'old-2',
    });
    const m3 = await call('POST', `/im/v1/conversations/${group.id}/messages`, bob.access_token, {
      sender: { type: 'user', id: bob.user.id },
      content: 'old-3',
    });

    // Alice marks m2 read -> m3 is her first unread
    await call('POST', `/im/v1/conversations/${group.id}/read`, alice.access_token, {
      last_read_message_id: m2.id,
      receipt_message_ids: [],
    });
    const alicePage = await call('GET', `/im/v1/conversations/${group.id}/messages?limit=50`, alice.access_token);
    expect(alicePage.viewer_last_read_message_id).toBe(m2.id);
    expect(alicePage.first_unread_message_id).toBe(m3.id);

    // Paged older request omits anchor metadata
    const olderPage = await call(
      'GET',
      `/im/v1/conversations/${group.id}/messages?limit=2&before_message_id=${m3.id}`,
      alice.access_token,
    );
    expect(olderPage.first_unread_message_id).toBeUndefined();
    expect(olderPage.viewer_last_read_message_id).toBeUndefined();

    // Alice marks m3 read, then Bob starts a thread under m1 and Alice follows it -> thread unread=1, main unread=0
    await call('POST', `/im/v1/conversations/${group.id}/read`, alice.access_token, {
      last_read_message_id: m3.id,
      receipt_message_ids: [],
    });
    await call('POST', `/im/v1/conversations/${group.id}/threads/${m1.id}/follow`, alice.access_token, {
      following: true,
    });
    const t1 = await call('POST', `/im/v1/conversations/${group.id}/messages`, bob.access_token, {
      sender: { type: 'user', id: bob.user.id },
      content: 'thread-reply-1',
      thread_root_message_id: m1.id,
    });
    const t2 = await call('POST', `/im/v1/conversations/${group.id}/messages`, bob.access_token, {
      sender: { type: 'user', id: bob.user.id },
      content: 'thread-reply-2',
      thread_root_message_id: m1.id,
    });

    // Pure main unread is 0 -> main first_unread_message_id MUST be null even though thread has 2 unread!
    const aliceMainAfterThread = await call('GET', `/im/v1/conversations/${group.id}/messages?limit=50`, alice.access_token);
    expect(aliceMainAfterThread.viewer_last_read_message_id).toBe(m3.id);
    expect(aliceMainAfterThread.first_unread_message_id).toBeNull();

    // Thread first page returns exact first_unread_message_id = t1, unread_count = 2
    const threadFirst = await call(
      'GET',
      `/im/v1/conversations/${group.id}/threads/${m1.id}?limit=15`,
      alice.access_token,
    );
    expect(threadFirst.first_unread_message_id).toBe(t1.id);
    expect(threadFirst.viewer_last_read_message_id).toBeNull();
    expect(threadFirst.unread_count).toBe(2);

    // Thread with from_cursor omits anchor metadata
    const threadCursor = await call(
      'GET',
      `/im/v1/conversations/${group.id}/threads/${m1.id}?limit=15&from_cursor=${encodeURIComponent(`${m1.id}:1`)}`,
      alice.access_token,
    );
    expect(threadCursor.first_unread_message_id).toBeUndefined();
    expect(threadCursor.unread_count).toBeUndefined();

    // Partial thread read (t1) moves thread first_unread_message_id to t2 and unread_count to 1
    await call('POST', `/im/v1/conversations/${group.id}/read`, alice.access_token, {
      last_read_message_id: t1.id,
      receipt_message_ids: [],
    });
    const threadAfterPartial = await call(
      'GET',
      `/im/v1/conversations/${group.id}/threads/${m1.id}?limit=15`,
      alice.access_token,
    );
    expect(threadAfterPartial.viewer_last_read_message_id).toBe(t1.id);
    expect(threadAfterPartial.first_unread_message_id).toBe(t2.id);
    expect(threadAfterPartial.unread_count).toBe(1);

    // Carol joins public group AFTER m1..m3 (last_read_message_id IS NULL, unread_count = 0),
    // then Bob sends m4 and m5 -> Carol's first_unread_message_id MUST be m4 (NOT historical m1!)
    await call('POST', `/im/v1/conversations/${group.id}/join`, carol.access_token, {});
    const m4 = await call('POST', `/im/v1/conversations/${group.id}/messages`, bob.access_token, {
      sender: { type: 'user', id: bob.user.id },
      content: 'new-for-carol-4',
    });
    const m5 = await call('POST', `/im/v1/conversations/${group.id}/messages`, bob.access_token, {
      sender: { type: 'user', id: bob.user.id },
      content: 'new-for-carol-5',
    });
    const carolPage = await call('GET', `/im/v1/conversations/${group.id}/messages?limit=50`, carol.access_token);
    expect(carolPage.viewer_last_read_message_id).toBeNull();
    expect(carolPage.first_unread_message_id).toBe(m4.id);

    // Carol has not followed thread m1 -> thread anchor is null / 0
    const carolThread = await call(
      'GET',
      `/im/v1/conversations/${group.id}/threads/${m1.id}?limit=15`,
      carol.access_token,
    );
    expect(carolThread.first_unread_message_id).toBeNull();
    expect(carolThread.unread_count).toBe(0);

    // Verify receipt_message_ids: [] clears Carol's personal unread without marking m4/m5 read receipts = 2
    await call('POST', `/im/v1/conversations/${group.id}/read`, carol.access_token, {
      last_read_message_id: m5.id,
      receipt_message_ids: [],
    });
    const bobView = await call('GET', `/im/v1/conversations/${group.id}/messages?limit=50`, bob.access_token);
    const m4Row = bobView.items.find((it: any) => it.type === 'message' && it.message.id === m4.id)?.message;
    expect(m4Row?.receipt_summary?.read_count ?? 0).toBe(0);
    const carolAfterClear = await call('GET', `/im/v1/conversations/${group.id}/messages?limit=50`, carol.access_token);
    expect(carolAfterClear.viewer_last_read_message_id).toBe(m5.id);
    expect(carolAfterClear.first_unread_message_id).toBeNull();
  });
});
