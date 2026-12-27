import { describe, expect, it } from 'vitest';
import { createThreadTitleFixture, flushAsync } from './thread-titles-harness.js';

describe('im-server thread titles: 4-type election, PA privacy boundaries, and watchdog retries', () => {
  it('covers Human-Human PA privacy, mixed-group pure-human PA, Agent-Agent peer retry, NO_REPLY skip, and disabled DM Agent guard', async () => {
    const fx = await createThreadTitleFixture();
    const { app, db, ts, aliceToken, bobToken, carolToken, nodeConns, rpcCalls, aliceBrowser } = fx;

    try {
      // --- 1. Human <-> Human DM: PA summarizes when allowed, strictly skipped when excluded or contact-blocked ---
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_hh_ok','direct','Bob','alice',?)").run(ts);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_hh_ok','alice'),('c_hh_ok','bob')").run();
      const rootHhOk = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_hh_ok/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: '周五上线前核对清单' },
      });
      const rootHhOkId = rootHhOk.json().id as string;
      rpcCalls.length = 0;
      fx.setRpcBehavior(async () => ({ title: '周五上线核对清单' }));

      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_hh_ok/messages',
        headers: { authorization: `Bearer ${bobToken}` },
        payload: {
          sender: { type: 'user', id: 'bob' },
          content: '我把前端发布项补齐了',
          thread_root_message_id: rootHhOkId,
        },
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(1);
      expect(rpcCalls[0]?.payload.agent_id).toBe('pa_alice');
      const hhOkThread = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_hh_ok/threads/${rootHhOkId}`,
        headers: { authorization: `Bearer ${bobToken}` },
      });
      expect(hhOkThread.json().title).toBe('周五上线核对清单');
      expect(hhOkThread.json().title_source).toBe('auto');

      // Excluded Human <-> Human DM: ZERO RPC calls.
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_hh_excl','direct','Private','alice',?)").run(ts);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_hh_excl','alice'),('c_hh_excl','bob')").run();
      db.prepare("UPDATE pa_policies SET excluded_json=? WHERE binding_id='b_alice'").run(JSON.stringify(['c_hh_excl']));
      const rootExcl = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_hh_excl/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: '私密薪资讨论' },
      });
      const rootExclId = rootExcl.json().id as string;
      rpcCalls.length = 0;
      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_hh_excl/messages',
        headers: { authorization: `Bearer ${bobToken}` },
        payload: { sender: { type: 'user', id: 'bob' }, content: '好的我们私下对齐', thread_root_message_id: rootExclId },
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(0);
      const exclThread = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_hh_excl/threads/${rootExclId}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(exclThread.json().title).toBe('私密薪资讨论');
      expect(exclThread.json().title_source).toBe('fallback');

      // Contact-blocked Human <-> Human DM (`pa_contact_blocks`): ZERO RPC calls.
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_hh_blk','direct','Carol','alice',?)").run(ts);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_hh_blk','alice'),('c_hh_blk','carol')").run();
      db.prepare("INSERT INTO pa_contact_blocks(binding_id,actor_id) VALUES('b_alice','carol')").run();
      const rootBlk = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_hh_blk/messages',
        headers: { authorization: `Bearer ${carolToken}` },
        payload: { sender: { type: 'user', id: 'carol' }, content: '屏蔽联系人消息' },
      });
      const rootBlkId = rootBlk.json().id as string;
      rpcCalls.length = 0;
      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_hh_blk/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: '收到', thread_root_message_id: rootBlkId },
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(0);

      // --- 2. Mixed Group Chat: pure-human thread uses authorized PA (NOT unmentioned group agent) ---
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_grp','group','Project Group','alice',?)").run(ts);
      db.prepare(
        "INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_grp','alice'),('c_grp','bob'),('c_grp','u_coder')",
      ).run();
      const rootGrpHuman = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_grp/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: '明天下午三点评审发布清单' },
      });
      const rootGrpHumanId = rootGrpHuman.json().id as string;
      rpcCalls.length = 0;
      fx.setRpcBehavior(async () => ({ title: '明午发布清单评审' }));
      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_grp/messages',
        headers: { authorization: `Bearer ${bobToken}` },
        payload: { sender: { type: 'user', id: 'bob' }, content: '我可以参加', thread_root_message_id: rootGrpHumanId },
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(1);
      expect(rpcCalls[0]?.payload.agent_id).toBe('pa_alice');

      // --- 3. Agent <-> Agent DM: transient failure retries via watchdog and falls back to peer online Agent ---
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_aa','direct','Coder ↔ Reviewer','alice',?)").run(ts);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_aa','u_coder'),('c_aa','u_reviewer')").run();
      const rootAa = app.im.messaging.insertMessage('c_aa', 'u_coder', 'agent', '请审查 PR #999 的内存泄漏修复', [], null, 'completed', { publish: false });
      const replyAa = app.im.messaging.insertMessage('c_aa', 'u_reviewer', 'agent', '已核对，引用计数释放正确。', [], null, 'completed', { thread_root_id: rootAa.id, publish: false });

      rpcCalls.length = 0;
      fx.setRpcBehavior(async () => ({ error: 'unavailable' }));
      app.im.threadTitles!.onThreadReply(replyAa.id);
      await flushAsync();
      expect(rpcCalls.length).toBe(1);
      expect(rpcCalls[0]?.payload.agent_id).toBe('reviewer');

      app.im.gateway.nodes.delete('node-bob');
      fx.advanceClockMs(120_000);
      fx.setRpcBehavior(async () => ({ title: 'PR 999 内存修复审查' }));
      app.im.threadTitles!.sweepDueRetries();
      await flushAsync();
      expect(rpcCalls.length).toBe(2);
      expect(rpcCalls[1]?.payload.agent_id).toBe('coder');

      expect(
        aliceBrowser.frames.some(
          (f) => f.event_type === 'thread.title_updated' && f.data?.root_message_id === rootAa.id && f.data?.title === 'PR 999 内存修复审查',
        ),
      ).toBe(true);

      // --- 4. Watchdog retry skips trailing NO_REPLY and uses prior substantive reply ---
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_ha','direct','Coder','alice',?)").run(ts);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_ha','alice'),('c_ha','u_coder')").run();
      rpcCalls.length = 0;
      fx.setRpcBehavior(async () => { throw new Error('temporary_timeout'); });
      const rootNoReply = app.im.messaging.insertMessage('c_ha', 'alice', 'user', '测试重试跳过 NO_REPLY', [], null, 'completed', { publish: false });
      const turnFail = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootNoReply.id,
        run_id: 'run-nr-1',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: turnFail.message_id!,
        run_id: 'run-nr-1',
        lifecycle_revision: 1,
        final_content: '初步定位是连接池泄漏。',
        delivery_status: 'completed',
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(1);

      const turnSilent = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootNoReply.id,
        run_id: 'run-nr-2',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: turnSilent.message_id!,
        run_id: 'run-nr-2',
        lifecycle_revision: 1,
        final_content: 'NO_REPLY',
        delivery_status: 'completed',
      });
      await flushAsync();
      fx.advanceClockMs(120_000);
      fx.setRpcBehavior(async () => ({ title: '连接池泄漏排查' }));
      app.im.threadTitles!.sweepDueRetries();
      await flushAsync();
      expect(rpcCalls.length).toBe(2);
      const nrDetail = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_ha/threads/${rootNoReply.id}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(nrDetail.json().title).toBe('连接池泄漏排查');
      expect(nrDetail.json().title_source).toBe('auto');

      // --- 5. Human <-> Agent DM with disabled Agent NEVER falls through to PA ---
      rpcCalls.length = 0;
      db.prepare(
        `INSERT INTO agent_lifecycle(agent_id, desired, revision, requested_at)
         VALUES('coder', 'disabled', 2, ?)
         ON CONFLICT(agent_id) DO UPDATE SET desired='disabled', revision=2, requested_at=excluded.requested_at`,
      ).run(new Date(fx.getClockMs()).toISOString());
      const rootDisabledDm = app.im.messaging.insertMessage('c_ha', 'alice', 'user', '停用 Agent 单聊根消息', [], null, 'completed', { publish: false });
      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_ha/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: '有人吗？看看这个问题', thread_root_message_id: rootDisabledDm.id },
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(0);

      // --- 6. Watchdog sweepDueRetries exhausts cleanly without throwing when no substantive reply exists ---
      const rootEmptyRetry = app.im.messaging.insertMessage('c_ha', 'alice', 'user', '无实质回复重试根消息', [], null, 'completed', { publish: false });
      db.prepare(
        `INSERT INTO thread_titles(conversation_id, root_message_id, title, source, status, claimed_agent_id, generation, attempts, retry_at, updated_at)
         VALUES('c_ha', ?, '', 'auto', 'failed', 'coder', 'gen-empty', 1, ?, ?)`,
      ).run(rootEmptyRetry.id, fx.getClockMs() - 1000, new Date(fx.getClockMs() - 1000).toISOString());
      expect(() => app.im.threadTitles!.sweepDueRetries()).not.toThrow();
      const exhausted = db.prepare(
        'SELECT attempts, retry_at FROM thread_titles WHERE conversation_id=? AND root_message_id=?',
      ).get('c_ha', rootEmptyRetry.id) as { attempts: number; retry_at: number };
      expect(exhausted).toEqual({ attempts: 3, retry_at: 0 });
    } finally {
      await fx.close();
    }
  });
});
