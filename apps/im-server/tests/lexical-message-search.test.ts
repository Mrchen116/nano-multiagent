import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import {
  extractSnippetWindow,
  MESSAGE_FTS_TOKENIZER_VERSION,
  SEARCH_SNIPPET_LIMIT,
  syncMessagesFts,
  tokenizeSearchText,
} from '../src/lexical-search.js';
import { registerMessagingRoutes } from '../src/messaging.js';
import { searchMessages } from '../src/message-search.js';
import { Work } from '../src/work.js';
import { personalFixture } from './personal-fixture.js';

it('tokenizes English stems, punctuation normalization, Han/Latin boundaries and Chinese 2-grams', () => {
  expect(tokenizeSearchText('rate-limit')).toBe('rate limit');
  expect(tokenizeSearchText('rate_limit')).toBe('rate limit');
  expect(tokenizeSearchText('部署nginx服务')).toBe('部署 nginx 服务');
  expect(tokenizeSearchText('预算对照表')).toBe('预算 算对 对照 照表');
  expect(tokenizeSearchText('ＡＢＣ-123')).toBe('abc 123');
});

it('supports bilingual lexical search, single-expression AND precision, alternates RRF and exact literal fallback', () => {
  const { ctx, principal, args } = personalFixture();
  const work = new Work(ctx);
  const query = (input: Record<string, unknown>) => work.query(principal, { ...args, action: 'search', ...input });

  const mStem = ctx.messaging.insertMessage('peer', 'u1', 'user', 'We deployed rate limiting on gateway yesterday', [], null, 'completed', { created_at: '2026-01-10T00:00:00Z' });
  const mUnderscore = ctx.messaging.insertMessage('peer', 'u1', 'user', 'Updated rate_limit config for nginx', [], null, 'completed', { created_at: '2026-01-11T00:00:00Z' });
  const mOnlyRate = ctx.messaging.insertMessage('peer', 'u1', 'user', 'Exchange rate discussion without cap', [], null, 'completed', { created_at: '2026-01-12T00:00:00Z' });
  const mZh = ctx.messaging.insertMessage('peer', 'u1', 'user', '今天讨论了预算对照表和部署nginx网关方案', [], null, 'completed', { created_at: '2026-01-13T00:00:00Z' });
  const mEmail = ctx.messaging.insertMessage('peer', 'u1', 'user', 'Contact jordan.lee@acme-corp.io for https://status.acme.io/v2/outage', [], null, 'completed', { created_at: '2026-01-14T00:00:00Z' });
  const mSingleHan = ctx.messaging.insertMessage('peer', 'u1', 'user', '真龙天子项目代号', [], null, 'completed', { created_at: '2026-01-15T00:00:00Z' });
  const mDeployZh = ctx.messaging.insertMessage('peer', 'u1', 'user', '昨晚完成了新版本的发布与回滚预案', [], null, 'completed', { created_at: '2026-01-16T00:00:00Z' });
  const mBothEnZh = ctx.messaging.insertMessage('peer', 'u1', 'user', 'Deployment rollout 完成发布上线验收', [], null, 'completed', { created_at: '2026-01-05T00:00:00Z' });

  // English stemming + hyphen/underscore normalization + single-expression AND (excludes mOnlyRate)
  const rateHits = query({ query: 'rate-limit' }).messages.map((m: any) => m.message_id);
  expect(new Set(rateHits)).toEqual(new Set([mStem.id, mUnderscore.id]));
  expect(rateHits).not.toContain(mOnlyRate.id);

  // Bilingual Han/Latin boundary + Chinese 2-gram substring inside longer Han run
  expect(query({ query: '预算对照' }).messages.map((m: any) => m.message_id)).toEqual([mZh.id]);
  expect(query({ query: '部署 nginx' }).messages.map((m: any) => m.message_id)).toEqual([mZh.id]);

  // Exact fallback for email, URL, and single Han char inside longer Han phrase
  expect(query({ query: 'jordan.lee@acme-corp.io' }).messages.map((m: any) => m.message_id)).toEqual([mEmail.id]);
  expect(query({ query: 'https://status.acme.io/v2/outage' }).messages.map((m: any) => m.message_id)).toEqual([mEmail.id]);
  expect(query({ query: '龙' }).messages.map((m: any) => m.message_id)).toEqual([mSingleHan.id]);

  // Multi-query RRF with query + alternates: message matching multiple expressions ranks #1 even when older
  const altResult = query({ query: 'deploy', alternates: ['发布', 'rollout'] });
  const altIds = altResult.messages.map((m: any) => m.message_id);
  expect(altIds[0]).toBe(mBothEnZh.id);
  expect(new Set(altIds)).toEqual(new Set([mBothEnZh.id, mStem.id, mDeployZh.id]));

  // Pagination preserves v3 alternates identity and rejects changing alternates
  const page1 = query({ query: 'deploy', alternates: ['发布', 'rollout'], limit: 1 });
  expect(page1.has_more).toBe(true);
  const page2 = query({ query: 'deploy', alternates: ['发布', 'rollout'], limit: 1, cursor: page1.next_cursor });
  expect(page2.messages).toHaveLength(1);
  expect(() => query({ query: 'deploy', alternates: ['发布'], limit: 1, cursor: page1.next_cursor })).toThrow('invalid_cursor');
});

it('validates alternates constraints strictly', () => {
  const { ctx, principal, args } = personalFixture();
  const work = new Work(ctx);
  const query = (input: Record<string, unknown>) => work.query(principal, { ...args, ...input });

  expect(() => query({ action: 'read', target: 'chat', query: 'a', alternates: ['b'] })).toThrow('invalid_arguments');
  expect(() => query({ action: 'search', alternates: ['b'] })).toThrow('invalid_arguments');
  expect(() => query({ action: 'search', query: '   ', alternates: ['b'] })).toThrow('invalid_arguments');
  expect(() => query({ action: 'search', query: 'a', keywords: ['c'], alternates: ['b'] })).toThrow('invalid_arguments');
  expect(() => query({ action: 'search', query: 'a', alternates: 'b' })).toThrow('invalid_arguments');
  expect(() => query({ action: 'search', query: 'a', alternates: ['ok', '  '] })).toThrow('invalid_arguments');
  expect(() => query({ action: 'search', query: 'a', alternates: ['1', '2', '3', '4', '5', '6', '7'] })).toThrow('invalid_arguments');

  // Duplicates collapse before the 6-item limit check
  expect(() => query({ action: 'search', query: 'a', alternates: ['b', 'B', 'c', 'd', 'e', 'f', 'g'] })).not.toThrow();
});

it('combines lexical relevance with gentle recency boost without drowning out stronger historical hits', () => {
  const { ctx, principal, args } = personalFixture();
  const work = new Work(ctx);
  const query = (input: Record<string, unknown>) => work.query(principal, { ...args, action: 'search', ...input });

  for (let i = 0; i < 20; i++) {
    ctx.messaging.insertMessage('peer', 'u1', 'user', `background engineering note number ${i} about database maintenance`, [], null, 'completed', { created_at: '2026-01-01T00:00:00Z' });
  }
  const strongOld = ctx.messaging.insertMessage(
    'peer',
    'u1',
    'user',
    'Q4 budget forecast budget review budget allocation finalized',
    [],
    null,
    'completed',
    { created_at: '2026-01-01T00:00:00Z' },
  );
  const weakRecent = ctx.messaging.insertMessage(
    'peer',
    'u1',
    'user',
    'Today we talked through office snacks, weather, parking passes, sprint ceremonies, travel booking logistics, desk monitors, keyboard ergonomics, and briefly noted budget at the very end of the call',
    [],
    null,
    'completed',
    { created_at: '2026-05-01T00:00:00Z' },
  );
  expect(query({ query: 'budget' }).messages.map((m: any) => m.message_id)).toEqual([strongOld.id, weakRecent.id]);

  // Near-tie lexical relevance: newer message ranks ahead
  const olderTie = ctx.messaging.insertMessage('peer', 'u1', 'user', 'apollo checklist confirmed', [], null, 'completed', { created_at: '2026-01-01T00:00:00Z' });
  const newerTie = ctx.messaging.insertMessage('peer', 'u1', 'user', 'apollo checklist confirmed', [], null, 'completed', { created_at: '2026-04-01T00:00:00Z' });
  expect(query({ query: 'apollo checklist' }).messages.map((m: any) => m.message_id)).toEqual([newerTie.id, olderTie.id]);
});

it('treats human and agent messages equally while demoting system notices only', () => {
  const { ctx, db, principal, args } = personalFixture();
  db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at) VALUES('sys','system','System','sys',datetime('now'))").run();
  const work = new Work(ctx);
  const query = (input: Record<string, unknown>) => work.query(principal, { ...args, action: 'search', ...input });

  const sysRecent = ctx.messaging.insertMessage('chat', 'sys', 'system', 'phoenix rollout status update', [], null, 'completed', { created_at: '2026-05-10T00:00:00Z' });
  const userOlder = ctx.messaging.insertMessage('chat', 'u1', 'user', 'phoenix rollout status update', [], null, 'completed', { created_at: '2026-05-01T00:00:00Z' });
  const agentNewer = ctx.messaging.insertMessage('chat', 'a1', 'agent', 'phoenix rollout status update', [], null, 'completed', { created_at: '2026-05-05T00:00:00Z' });

  // Agent beats older human purely on recency (team equality), and both beat newer system notice.
  expect(query({ query: 'phoenix rollout' }).messages.map((m: any) => m.message_id)).toEqual([agentNewer.id, userOlder.id, sysRecent.id]);

  // Filter-only search (no query) also demotes system notices under relevance sort
  const filtered = query({ target: 'chat', after: '2026-05-01T00:00:00Z' }).messages.map((m: any) => m.message_id);
  expect(filtered).toEqual([agentNewer.id, userOlder.id, sysRecent.id]);
});

it('returns match-centered <=1200-char snippets so many long hits fit on one page', () => {
  const { ctx, principal, args } = personalFixture();
  const work = new Work(ctx);
  const query = (input: Record<string, unknown>) => work.query(principal, { ...args, action: 'search', ...input });

  const longIds: string[] = [];
  for (let i = 0; i < 16; i++) {
    const body = `${'prefix '.repeat(450)}MILESTONE_TOKEN_${i} important decision context${' suffix'.repeat(450)}`;
    longIds.push(ctx.messaging.insertMessage('peer', 'u1', 'user', body, [], null, 'completed', { created_at: `2026-02-${String(i + 1).padStart(2, '0')}T00:00:00Z` }).id);
  }
  const shortMsg = ctx.messaging.insertMessage('peer', 'u1', 'user', 'short MILESTONE_TOKEN summary', [], null, 'completed', { created_at: '2026-02-20T00:00:00Z' });

  const page = query({ query: 'MILESTONE_TOKEN', limit: 20 });
  expect(page.messages.length).toBe(17);
  const shortHit = page.messages.find((m: any) => m.message_id === shortMsg.id);
  expect(shortHit).toMatchObject({ complete_message: true });
  expect(shortHit).not.toHaveProperty('snippet_truncated');

  const longHit = page.messages.find((m: any) => m.message_id === longIds[0]);
  expect(longHit).toMatchObject({ complete_message: false, snippet_truncated: true });
  expect(longHit.content[0].text.length).toBeLessThanOrEqual(SEARCH_SNIPPET_LIMIT);
  expect(longHit.content[0].text).toContain('MILESTONE_TOKEN_0');
  expect(longHit.content[0].text.startsWith('…')).toBe(true);
  expect(longHit.content[0].text.endsWith('…')).toBe(true);

  // Full text remains available via read_messages
  const full = work.query(principal, { ...args, action: 'read', target: 'peer', message_id: longIds[0] });
  expect(full.messages[0].content[0].text.length).toBeGreaterThan(5000);
  expect(full.messages[0]).not.toHaveProperty('snippet_truncated');

  // Direct helper check on surrogate safety and empty query
  const emojiText = '😀'.repeat(700);
  const emojiSnippet = extractSnippetWindow(emojiText, [], 1200);
  expect(emojiSnippet.truncated).toBe(true);
  expect(emojiSnippet.text.length).toBeLessThanOrEqual(1200);
});

it('keeps messages_fts synchronized across updates, deletes, bulk copies and startup backfill', () => {
  const { ctx, db } = personalFixture();
  const msg = ctx.messaging.insertMessage('peer', 'u1', 'user', 'initial alpha', [], null, 'running');
  expect(searchMessages(db, { targets: ['peer'], terms: ['alpha'], action: 'search' }).map(r => r.id)).toEqual([msg.id]);

  // appendDelta skips per-delta FTS rebuilds; complete syncs accumulated delta and final content once
  ctx.messaging.records.appendDelta(msg.id, ' appended beta');
  expect(searchMessages(db, { targets: ['peer'], terms: ['beta'], action: 'search' })).toEqual([]);
  ctx.messaging.records.complete(ctx.messaging.message(msg.id), { kind: 'message_completed' });
  expect(searchMessages(db, { targets: ['peer'], terms: ['beta'], action: 'search' }).map(r => r.id)).toEqual([msg.id]);
  ctx.messaging.records.complete(ctx.messaging.message(msg.id), { kind: 'message_completed', final_content: 'finalized gamma' });
  expect(searchMessages(db, { targets: ['peer'], terms: ['alpha'], action: 'search' })).toEqual([]);
  expect(searchMessages(db, { targets: ['peer'], terms: ['gamma'], action: 'search' }).map(r => r.id)).toEqual([msg.id]);

  // Bulk sync helper (used by branch copy)
  db.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,attachments_json,delivery_status,created_at) VALUES('copied-1','peer','u1','user','branched delta','[]','completed','2026-01-01T00:00:00Z')").run();
  syncMessagesFts(db, ['copied-1']);
  expect(searchMessages(db, { targets: ['peer'], terms: ['delta'], action: 'search' }).map(r => r.id)).toEqual(['copied-1']);

  // DELETE trigger cleans messages_fts automatically
  db.prepare("DELETE FROM messages WHERE id='copied-1'").run();
  expect(db.prepare("SELECT * FROM messages_fts WHERE message_id='copied-1'").get()).toBeUndefined();

  // Startup idempotent backfill and tokenizer version rebuild on reopen
  const directory = mkdtempSync(join(tmpdir(), 'nano-fts-backfill-'));
  const path = join(directory, 'im.sqlite');
  try {
    db.prepare('VACUUM INTO ?').run(path);
    const raw = new DatabaseSync(path);
    try {
      raw.exec("DELETE FROM messages_fts; UPDATE messages_fts_meta SET value='v0' WHERE key='tokenizer_version'");
    } finally {
      raw.close();
    }
    const reopened = openDatabase(path);
    try {
      expect(reopened.prepare("SELECT value FROM messages_fts_meta WHERE key='tokenizer_version'").get()).toEqual({ value: MESSAGE_FTS_TOKENIZER_VERSION });
      expect(searchMessages(reopened, { targets: ['peer'], terms: ['gamma'], action: 'search' }).map(r => r.id)).toEqual([msg.id]);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('serves bilingual FTS5 lexical search and centered snippets on client GET /im/v1/messages/search', async () => {
  const { ctx } = personalFixture();
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  try {
    const mSplitZh = ctx.messaging.insertMessage(
      'peer',
      'u1',
      'user',
      `${'前面是一段很长的会议纪要背景铺垫。'.repeat(6)}Q3预算明天走财务审批流程`,
      [],
      null,
      'completed',
      { created_at: '2026-02-01T00:00:00Z' },
    );
    const mStemEn = ctx.messaging.insertMessage(
      'peer',
      'u1',
      'user',
      'We deployed rate_limit config for nginx gateway',
      [],
      null,
      'completed',
      { created_at: '2026-02-02T00:00:00Z' },
    );
    const mEmail = ctx.messaging.insertMessage(
      'peer',
      'u1',
      'user',
      'Reach ops@acme-corp.io for single-char 龙 fallback',
      [],
      null,
      'completed',
      { created_at: '2026-02-03T00:00:00Z' },
    );

    const search = async (q: string) => {
      const res = await app.inject({ url: `/im/v1/messages/search?q=${encodeURIComponent(q)}`, headers: { 'x-user': 'u1' } });
      expect(res.statusCode).toBe(200);
      return res.json();
    };

    const zh = await search('预算 审批');
    expect(zh.messages.map((m: any) => m.message_id)).toEqual([mSplitZh.id]);
    expect(zh.messages[0].snippet).toContain('预算');
    expect(zh.messages[0].snippet.startsWith('…')).toBe(true);

    expect((await search('deploying rate-limit')).messages.map((m: any) => m.message_id)).toEqual([mStemEn.id]);
    expect((await search('ops@acme-corp.io')).messages.map((m: any) => m.message_id)).toEqual([mEmail.id]);
    expect((await search('龙')).messages.map((m: any) => m.message_id)).toEqual([mEmail.id]);
  } finally {
    await app.close();
  }
});
