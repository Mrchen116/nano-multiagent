import { describe, expect, it } from 'vitest';
import { createThreadTitleFixture, flushAsync } from './thread-titles-harness.js';

describe('im-server thread titles: fallback, Human-Agent DM, manual CAS lock, and notification_hint', () => {
  it('covers 0ms fallback, Human-Agent DM distillation, manual rename CAS lock, notification_hint, and viewer locale fallback', async () => {
    const fx = await createThreadTitleFixture();
    const { app, db, ts, aliceToken, bobToken, nodeConns, rpcCalls, aliceBrowser, bobBrowser } = fx;

    try {
      // --- 1. Human <-> Agent DM: 0ms fallback + defer on user reply + auto-distill on Agent reply ---
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_ha','direct','Coder','alice',?)").run(ts);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_ha','alice'),('c_ha','u_coder')").run();

      const rootHa = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_ha/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: '## **排查** 登录 502 超时问题\n详细日志省略' },
      });
      expect(rootHa.statusCode).toBe(201);
      const rootHaId = rootHa.json().id as string;

      const beforeReply = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_ha/threads/${rootHaId}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(beforeReply.statusCode).toBe(200);
      expect(beforeReply.json().title).toBe('排查 登录 502 超时问题');
      expect(beforeReply.json().title_source).toBe('fallback');

      // Human thread reply in Human-Agent DM relays to Coder -> must DEFER (0 RPC calls).
      const userReplyHa = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_ha/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: {
          sender: { type: 'user', id: 'alice' },
          content: '帮我看下是不是上游超时',
          thread_root_message_id: rootHaId,
        },
      });
      expect(userReplyHa.statusCode).toBe(201);
      await flushAsync();
      expect(rpcCalls.length).toBe(0);

      // Agent substantive streamed reply completes -> Coder summarizes with its own node/harness.
      fx.setRpcBehavior(async () => ({ title: '「排查登录 502 超时」。' }));
      const turnStart = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootHaId,
        run_id: 'run-1',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: turnStart.message_id!,
        run_id: 'run-1',
        lifecycle_revision: 1,
        final_content: '已经定位到 nginx upstream timeout 过短导致的 502。',
        delivery_status: 'completed',
      });
      await flushAsync();

      expect(rpcCalls.length).toBe(1);
      expect(rpcCalls[0]).toMatchObject({ nodeId: 'node-alice', payload: { agent_id: 'coder' } });

      const afterAuto = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_ha/threads/${rootHaId}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(afterAuto.json().title).toBe('排查登录 502 超时');
      expect(afterAuto.json().title_source).toBe('auto');

      expect(
        aliceBrowser.frames.some(
          (f) =>
            f.event_type === 'thread.title_updated' &&
            f.data?.root_message_id === rootHaId &&
            f.data?.title === '排查登录 502 超时' &&
            f.data?.title_source === 'auto',
        ),
      ).toBe(true);

      const unreadRes = await app.inject({
        method: 'GET',
        url: '/im/v1/conversations/c_ha/unread-threads',
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(unreadRes.json().unread_threads[0]?.thread_title).toBe('排查登录 502 超时');

      // Follow-up short reply does NOT overwrite ready auto title.
      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_ha/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: '好的', thread_root_message_id: rootHaId },
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(1);

      // --- 2. Manual rename lock & invalid input rejection + notification_hint ---
      const badRename = await app.inject({
        method: 'PATCH',
        url: `/im/v1/conversations/c_ha/threads/${rootHaId}/title`,
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { title: '   ' },
      });
      expect(badRename.statusCode).toBe(400);

      const goodRename = await app.inject({
        method: 'PATCH',
        url: `/im/v1/conversations/c_ha/threads/${rootHaId}/title`,
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { title: '  网关 502 根因排查  ' },
      });
      expect(goodRename.statusCode).toBe(200);
      expect(goodRename.json()).toEqual({
        root_message_id: rootHaId,
        title: '网关 502 根因排查',
        title_source: 'manual',
      });

      aliceBrowser.frames.length = 0;
      const turn2 = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootHaId,
        run_id: 'run-2',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: turn2.message_id!,
        run_id: 'run-2',
        lifecycle_revision: 1,
        final_content: '补丁已验证完成。',
        delivery_status: 'completed',
      });
      const completedFrame = aliceBrowser.frames.find((f) => f.event_type === 'message.completed');
      expect(completedFrame?.notification_hint?.thread_root_message_id).toBe(rootHaId);
      expect(completedFrame?.notification_hint?.thread_title).toBe('网关 502 根因排查');

      // --- 3. In-flight CAS race: manual rename while auto RPC is pending wins permanently ---
      let resolveInFlight!: (v: Record<string, unknown>) => void;
      fx.setRpcBehavior(() => new Promise((resolve) => { resolveInFlight = resolve; }));
      const rootCas = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_ha/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: 'CAS 竞态测试根消息' },
      });
      const rootCasId = rootCas.json().id as string;
      const turnCas = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootCasId,
        run_id: 'run-cas',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: turnCas.message_id!,
        run_id: 'run-cas',
        lifecycle_revision: 1,
        final_content: '收到，开始处理。',
        delivery_status: 'completed',
      });
      await flushAsync();
      expect(typeof resolveInFlight).toBe('function');

      const manualCas = await app.inject({
        method: 'PATCH',
        url: `/im/v1/conversations/c_ha/threads/${rootCasId}/title`,
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { title: '手动锁定标题' },
      });
      expect(manualCas.statusCode).toBe(200);

      resolveInFlight({ title: '迟到的自动标题' });
      await flushAsync();
      const checkCas = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_ha/threads/${rootCasId}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(checkCas.json().title).toBe('手动锁定标题');
      expect(checkCas.json().title_source).toBe('manual');

      // --- 4. Media root fallback respects viewer locale (Alice=zh vs Bob=en) ---
      db.prepare("INSERT INTO conversations(id,type,title,owner_id,created_at) VALUES('c_media','direct','Bob','alice',?)").run(ts);
      db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_media','alice'),('c_media','bob')").run();
      const rootMedia = app.im.messaging.insertMessage(
        'c_media',
        'alice',
        'user',
        '',
        [{ url: '/im/v1/conversations/c_media/images/img1', content_type: 'image/png', file_name: 'a.png' }],
        null,
        'completed',
        { publish: false },
      );
      const zhMedia = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_media/threads/${rootMedia.id}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      const enMedia = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_media/threads/${rootMedia.id}`,
        headers: { authorization: `Bearer ${bobToken}` },
      });
      expect(zhMedia.json().title).toBe('[图片]');
      expect(enMedia.json().title).toBe('[Image]');
      expect(bobBrowser.frames.length).toBeGreaterThanOrEqual(0);

      // --- 5. Provisional needs_refinement triggers at most ONE refinement pass with context & roles ---
      rpcCalls.length = 0;
      const longRootContent = `Investigate Android pairing. ${'noise log '.repeat(220)} Preserve iOS flow.`;
      const rootRefine = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/c_ha/messages',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { sender: { type: 'user', id: 'alice' }, content: longRootContent },
      });
      const rootRefineId = rootRefine.json().id as string;
      fx.setRpcBehavior(async () => ({ title: '初步排查问题', needs_refinement: true }));
      const tRef1 = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootRefineId,
        run_id: 'run-ref-1',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: tRef1.message_id!,
        run_id: 'run-ref-1',
        lifecycle_revision: 1,
        final_content: '请补充具体配对报错。',
        delivery_status: 'completed',
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(1);
      expect(rpcCalls[0]?.payload).toMatchObject({
        conversation_title: 'Coder',
        conversation_type: 'direct',
        root_role: 'user',
        reply_role: 'agent',
      });
      expect(String(rpcCalls[0]?.payload.root_text)).toContain('[Content truncated]');
      expect(String(rpcCalls[0]?.payload.root_text)).toContain('Preserve iOS flow.');

      // Provisional title is already immediately visible and projected in notification_hint.
      const provDetail = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_ha/threads/${rootRefineId}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(provDetail.json().title).toBe('初步排查问题');
      expect(provDetail.json().title_source).toBe('auto');

      aliceBrowser.frames.length = 0;
      // Second substantive Agent reply triggers the ONE refinement pass with previous_title.
      fx.setRpcBehavior(async () => ({ title: 'Android 配对异常排查', needs_refinement: true }));
      const tRef2 = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootRefineId,
        run_id: 'run-ref-2',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: tRef2.message_id!,
        run_id: 'run-ref-2',
        lifecycle_revision: 1,
        final_content: '已定位是 Android 端配对令牌过期导致的失败，且不影响 iOS 流程。',
        delivery_status: 'completed',
      });
      const provHint = aliceBrowser.frames.find((f) => f.event_type === 'message.completed');
      expect(provHint?.notification_hint?.thread_title).toBe('初步排查问题');
      await flushAsync();
      expect(rpcCalls.length).toBe(2);
      expect(rpcCalls[1]?.payload.previous_title).toBe('初步排查问题');
      const refinedDetail = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/c_ha/threads/${rootRefineId}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(refinedDetail.json().title).toBe('Android 配对异常排查');
      expect(refinedDetail.json().title_source).toBe('auto');

      // Third reply does NOT trigger a 3rd distillation (bounded at most one refinement).
      const tRef3 = app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'turn_start',
        agent_id: 'coder',
        conversation_id: 'c_ha',
        thread_root_message_id: rootRefineId,
        run_id: 'run-ref-3',
        lifecycle_revision: 1,
      });
      app.im.gateway.chat.receive(nodeConns.get('node-alice')!, {
        kind: 'message_completed',
        message_id: tRef3.message_id!,
        run_id: 'run-ref-3',
        lifecycle_revision: 1,
        final_content: '后续补充说明。',
        delivery_status: 'completed',
      });
      await flushAsync();
      expect(rpcCalls.length).toBe(2);

      // Stale pending refinement with an existing provisional title finalizes to 'ready' without erasing title.
      const rootStaleProv = app.im.messaging.insertMessage('c_ha', 'alice', 'user', '陈旧精炼根消息', [], null, 'completed', { publish: false });
      const staleTs = new Date(fx.getClockMs() - 120_000).toISOString();
      db.prepare(
        `INSERT INTO thread_titles(conversation_id, root_message_id, title, source, status, claimed_agent_id, generation, attempts, retry_at, updated_at)
         VALUES('c_ha', ?, '暂定保留标题', 'auto', 'pending', 'coder', 'gen-stale', 2, 0, ?)`,
      ).run(rootStaleProv.id, staleTs);
      const staleReply = app.im.messaging.insertMessage('c_ha', 'u_coder', 'agent', '后续回复触发回收', [], null, 'completed', { thread_root_id: rootStaleProv.id, publish: false });
      rpcCalls.length = 0;
      app.im.threadTitles!.onThreadReply(staleReply.id);
      await flushAsync();
      expect(rpcCalls.length).toBe(0);
      const finalized = db.prepare('SELECT title, status FROM thread_titles WHERE conversation_id=? AND root_message_id=?').get('c_ha', rootStaleProv.id);
      expect(finalized).toEqual({ title: '暂定保留标题', status: 'ready' });
    } finally {
      await fx.close();
    }
  });
});
