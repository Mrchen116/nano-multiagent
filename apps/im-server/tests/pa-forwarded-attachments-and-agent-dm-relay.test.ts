import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { Gateway } from '../src/gateway.js';
import { personalFixture } from './personal-fixture.js';

function addAgent(
  ctx: any,
  agentId: string,
  ownerId: string,
  nodeId: string,
  scope: 'team' | 'project' | 'owner_only',
  displayName: string,
) {
  const now = new Date().toISOString();
  const spaceId = scope === 'owner_only' ? `personal:${ownerId}` : 'company:default';
  ctx.db.prepare(
    `INSERT INTO agent_profiles(agent_id,owner_id,space_id,node_id,display_name,collaboration_scope,work_mode,is_stale,created_at,updated_at)
     VALUES(?,?,?,?,?,?,'global',0,?,?)`,
  ).run(agentId, ownerId, spaceId, nodeId, displayName, scope, now, now);
  ctx.messaging.agentUser(agentId);
}

it('materializes PA Markdown-forwarded native attachments (6 images + ZIPs) into message.attachments for reviewed and pure-owner-private deliveries while excluding interactive-only card images', async () => {
  const { ctx, db, service, principal, args } = personalFixture();
  db.prepare("UPDATE users SET personal_space_enabled=1 WHERE id='u1'").run();
  const gateway = new Gateway(ctx);
  gateway.broadcast = vi.fn();
  ctx.gateway = gateway as any;
  const work = gateway.work;

  addAgent(ctx, 'health-proj', 'o1', 'n', 'project', '家庭健康助手');
  addAgent(ctx, 'health-priv', 'o1', 'n', 'owner_only', '私有健康助手');

  const projDm = ctx.messaging.resolveTarget('a', 'agent:health-proj');
  const privDm = ctx.messaging.resolveTarget('a', 'agent:health-priv');

  const root = mkdtempSync(join(tmpdir(), 'pa-forward-att-'));
  ctx.dbPath = join(root, 'im.db');
  mkdirSync(join(root, 'message-images'));

  try {
    const imgLinks: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const tag = String(i).padStart(2, '0');
      const png = await sharp({
        create: { width: 10 + i, height: 10, channels: 3, background: { r: i * 30, g: 50, b: 90 } },
      }).png().toBuffer();
      const sha = createHash('sha256').update(png).digest('hex');
      writeFileSync(join(root, 'message-images', `src-img-${tag}`), png);
      db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)').run(
        `srcimg_${tag}`, 'chat', `upload-${tag}`, sha, 'image/png', `bp-${tag}.png`, png.length, `src-img-${tag}`,
      );
      imgLinks.push(`[bp-${tag}.png](/im/v1/conversations/chat/attachments/srcimg_${tag})`);
    }

    const zipBytes = Buffer.from('PK\x03\x04fake-zip-records');
    const zipSha = createHash('sha256').update(zipBytes).digest('hex');
    writeFileSync(join(root, 'message-images', 'src-zip-1'), zipBytes);
    db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)').run(
      'srczip_1', 'chat', 'upload-zip-1', zipSha, 'application/zip', '聊天记录_1.zip', zipBytes.length, 'src-zip-1',
    );

    const cardPng = await sharp({
      create: { width: 12, height: 12, channels: 3, background: { r: 20, g: 180, b: 120 } },
    }).png().toBuffer();
    const cardSha = createHash('sha256').update(cardPng).digest('hex');
    writeFileSync(join(root, 'message-images', 'src-card-img'), cardPng);
    db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)').run(
      'srccard_1', 'chat', 'upload-card', cardSha, 'image/png', 'card-only.png', cardPng.length, 'src-card-img',
    );

    // 1) Reviewed delivery of 6 Markdown-linked images to project agent DM (deduplicating repeated link)
    const sixProp = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'fwd-6-imgs',
      conversation_id: projDm,
      content: `Six reports:\n${imgLinks.join('\n')}\nDuplicate: ${imgLinks[0]}`,
    });
    const sixVerdict = service.actions.review(principal, {
      ...args,
      proposal_ref: sixProp.proposal_ref,
      payload_digest: sixProp.payload_digest,
      evidence_digest: sixProp.evidence_digest,
      verdict: { decision: 'allow' },
    });
    const sixCommitted = await service.actions.commitChecked(principal, {
      ...args,
      proposal_ref: sixProp.proposal_ref,
      verdict_ref: sixVerdict.verdict_ref,
    });
    expect(sixCommitted.state).toBe('confirmed');
    const sixMsg = ctx.messaging.message(sixCommitted.message_id);
    expect(sixMsg.attachments).toHaveLength(6);
    expect(sixMsg.attachments.map(a => a.file_name)).toEqual([
      'bp-01.png', 'bp-02.png', 'bp-03.png', 'bp-04.png', 'bp-05.png', 'bp-06.png',
    ]);
    for (const att of sixMsg.attachments) {
      expect(att.url).toMatch(new RegExp(`^/im/v1/conversations/${projDm}/attachments/[\\w-]+$`));
      expect(att.content_type).toBe('image/png');
      expect(sixMsg.content).toContain(att.url);
    }

    // 2) Reviewed delivery of ZIP via Markdown link + read_messages visibility for receiving agent
    const zipProp = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'fwd-zip',
      conversation_id: projDm,
      content: 'Zip archive:\n[聊天记录_1.zip](/im/v1/conversations/chat/attachments/srczip_1)',
    });
    const zipVerdict = service.actions.review(principal, {
      ...args,
      proposal_ref: zipProp.proposal_ref,
      payload_digest: zipProp.payload_digest,
      evidence_digest: zipProp.evidence_digest,
      verdict: { decision: 'allow' },
    });
    const zipCommitted = await service.actions.commitChecked(principal, {
      ...args,
      proposal_ref: zipProp.proposal_ref,
      verdict_ref: zipVerdict.verdict_ref,
    });
    const zipMsg = ctx.messaging.message(zipCommitted.message_id);
    expect(zipMsg.attachments).toEqual([
      expect.objectContaining({
        url: expect.stringMatching(new RegExp(`^/im/v1/conversations/${projDm}/attachments/[\\w-]+$`)),
        content_type: 'application/zip',
        file_name: '聊天记录_1.zip',
      }),
    ]);

    work.register('health-proj', 'sess-health', 'n', { scope: 'global_main', title: '家庭健康助手' });
    const allQueriedMessages: any[] = [];
    let cursor: string | undefined;
    for (let pageIdx = 0; pageIdx < 4; pageIdx++) {
      const page = work.query(
        { kind: 'gateway', node_id: 'n', owner_id: 'o1', node_epoch: 1 },
        { agent_id: 'health-proj', session_id: 'sess-health', action: 'read', target: projDm, limit: 10, ...(cursor ? { cursor } : {}) },
      );
      allQueriedMessages.push(...page.messages);
      if (!page.next_cursor) break;
      cursor = page.next_cursor;
    }
    const queriedZipParts = allQueriedMessages
      .filter((m: any) => m.message_id === zipMsg.id)
      .flatMap((m: any) => m.content);
    expect(queriedZipParts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'attachment',
          url: zipMsg.attachments[0]!.url,
          file_name: '聊天记录_1.zip',
          content_type: 'application/zip',
        }),
      ]),
    );
    const queriedSixParts = allQueriedMessages
      .filter((m: any) => m.message_id === sixMsg.id)
      .flatMap((m: any) => m.content);
    expect(queriedSixParts.filter((part: any) => part.type === 'image')).toHaveLength(6);

    // 3) Explicit args.attachments stays first and deduplicates against Markdown link in content
    const mixedProp = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'fwd-explicit-plus-link',
      conversation_id: projDm,
      attachments: [{ url: '/im/v1/conversations/chat/attachments/srczip_1' }],
      content: 'Explicit + link:\n[聊天记录_1.zip](/im/v1/conversations/chat/attachments/srczip_1)\n[bp-01.png](/im/v1/conversations/chat/attachments/srcimg_01)',
    });
    const mixedVerdict = service.actions.review(principal, {
      ...args,
      proposal_ref: mixedProp.proposal_ref,
      payload_digest: mixedProp.payload_digest,
      evidence_digest: mixedProp.evidence_digest,
      verdict: { decision: 'allow' },
    });
    const mixedCommitted = await service.actions.commitChecked(principal, {
      ...args,
      proposal_ref: mixedProp.proposal_ref,
      verdict_ref: mixedVerdict.verdict_ref,
    });
    const mixedMsg = ctx.messaging.message(mixedCommitted.message_id);
    expect(mixedMsg.attachments.map(a => a.file_name)).toEqual(['聊天记录_1.zip', 'bp-01.png']);

    // 4) Pure-owner-private delivery via Markdown link also materializes attachments,
    //    while an image referenced ONLY in interactive.source stays out of message.attachments
    const privCommitted = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'fwd-priv-zip-and-card',
      conversation_id: privDm,
      content: 'Private archive:\n[聊天记录_1.zip](/im/v1/conversations/chat/attachments/srczip_1)',
      interactive: {
        format: 'openui',
        catalog_version: 'nano-iui-1',
        source: 'root = Col([Text("![card](/im/v1/conversations/chat/images/srccard_1)")])',
      },
    });
    expect(privCommitted.state).toBe('confirmed');
    const privMsg = ctx.messaging.message(privCommitted.message_id);
    expect(privMsg.attachments).toEqual([
      expect.objectContaining({
        url: expect.stringMatching(new RegExp(`^/im/v1/conversations/${privDm}/attachments/[\\w-]+$`)),
        content_type: 'application/zip',
        file_name: '聊天记录_1.zip',
      }),
    ]);
    // Card-only image was re-hosted into privDm and rewritten inside interactive.source, not duplicated into attachments.
    expect(privMsg.interactive?.source).toMatch(new RegExp(`/im/v1/conversations/${privDm}/images/[\\w-]+`));
    expect(privMsg.attachments.some(a => a.file_name === 'card-only.png')).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('relays Agent-to-PA and Agent-to-Agent direct replies sent by conversation_id while enforcing PA exclusions and avoiding self/human/duplicate relays', () => {
  const { ctx, db, service, principal } = personalFixture();
  db.prepare("UPDATE users SET personal_space_enabled=1 WHERE id='u1'").run();
  const gateway = new Gateway(ctx);
  gateway.broadcast = vi.fn();
  ctx.gateway = gateway as any;

  addAgent(ctx, 'health', 'o1', 'n', 'project', '家庭健康助手');
  addAgent(ctx, 'peer-agent', 'o1', 'n', 'team', '同事助手');

  // 1) PA <-> health-assistant DM: health-assistant replies using conversation_id
  const paHealthDm = ctx.messaging.resolveTarget('a', 'agent:health');
  const replyToPa = ctx.messaging.publishAgent(
    { ...principal, kind: 'gateway' },
    'health',
    'op-reply-to-pa',
    { to: paHealthDm, text: 'Please resend as actual attachments.' },
  );
  expect(replyToPa.target_kind).toBe('conversation_id');

  const paRelays = db.prepare(
    "SELECT * FROM relay_tasks WHERE message_id=? AND json_extract(payload_json, '$.agent_id')='a'",
  ).all(replyToPa.message_id) as any[];
  expect(paRelays).toHaveLength(1);
  expect(paRelays[0].idempotency_key).toBe(`agent-dm:${replyToPa.message_id}:a`);
  const paPayload = JSON.parse(paRelays[0].payload_json);
  expect(paPayload.metadata).toMatchObject({
    conversation_type: 'direct',
    delivery: 'participant',
    addressed_to_agent: true,
    owner_internal: true,
  });

  // Sender does not relay to itself, and non-owner-participated PA DM does not also create pa_source_events
  expect(db.prepare('SELECT COUNT(*) n FROM relay_tasks WHERE message_id=?').get(replyToPa.message_id)).toEqual({ n: 1 });
  expect(db.prepare('SELECT COUNT(*) n FROM pa_source_events WHERE message_id=?').get(replyToPa.message_id)).toEqual({ n: 0 });

  // 2) PA excludes the DM conversation -> subsequent reply by conversation_id must NOT relay to PA
  service.updatePolicy('o1', { expected_revision: 1, excluded_conversation_ids: [paHealthDm] });
  const excludedReply = ctx.messaging.publishAgent(
    { ...principal, kind: 'gateway' },
    'health',
    'op-reply-excluded',
    { to: paHealthDm, text: 'Ping after exclusion' },
  );
  expect(db.prepare('SELECT COUNT(*) n FROM relay_tasks WHERE message_id=?').get(excludedReply.message_id)).toEqual({ n: 0 });

  // 3) Ordinary Agent <-> Agent DM reply using conversation_id (both root and threaded in_thread_of)
  const agentDm = ctx.messaging.resolveTarget('health', 'agent:peer-agent');
  const replyToPeer = ctx.messaging.publishAgent(
    { ...principal, kind: 'gateway' },
    'peer-agent',
    'op-reply-to-health',
    { to: agentDm, text: 'Got it, replying by conversation_id' },
  );
  expect(replyToPeer.target_kind).toBe('conversation_id');
  const healthRelays = db.prepare('SELECT * FROM relay_tasks WHERE message_id=?').all(replyToPeer.message_id) as any[];
  expect(healthRelays).toHaveLength(1);
  expect(healthRelays[0].idempotency_key).toBe(`agent-dm:${replyToPeer.message_id}:health`);

  const threadedReplyToPeer = ctx.messaging.publishAgent(
    { ...principal, kind: 'gateway' },
    'health',
    'op-threaded-reply-to-peer',
    { to: agentDm, in_thread_of: replyToPeer.message_id, text: 'Following up inside the DM thread' },
  );
  const threadedRelays = db.prepare('SELECT * FROM relay_tasks WHERE message_id=?').all(threadedReplyToPeer.message_id) as any[];
  expect(threadedRelays).toHaveLength(1);
  expect(threadedRelays[0].idempotency_key).toBe(`agent-dm:${threadedReplyToPeer.message_id}:peer-agent`);
  const threadedPayload = JSON.parse(threadedRelays[0].payload_json);
  expect(threadedPayload.metadata).toMatchObject({
    conversation_type: 'direct',
    thread_root_message_id: replyToPeer.message_id,
    thread_root_excerpt: 'Got it, replying by conversation_id',
  });

  // 4) Agent -> Human DM reply using conversation_id must NOT enqueue any agent-dm relay
  const humanDm = ctx.messaging.resolveTarget('health', 'user:u1');
  const replyToHuman = ctx.messaging.publishAgent(
    { ...principal, kind: 'gateway' },
    'health',
    'op-reply-to-human',
    { to: humanDm, text: 'Hi human' },
  );
  expect(db.prepare('SELECT COUNT(*) n FROM relay_tasks WHERE message_id=?').get(replyToHuman.message_id)).toEqual({ n: 0 });
});
