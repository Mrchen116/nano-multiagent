import { openChannelNode, provisionWechatNode, bindWechatAssistant, wechatConnection, mentionedDirectText } from './channel-node-fixture.js';
import { temporaryDirectory } from './server-fixture.js';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { ExternalChannels } from '../../../packages/personal-assistant/src/external.js';
import { ownerDirect } from '../src/collaboration.js';
import { ChannelService } from '../src/channels.js';
import { openDatabase } from '../src/db.js';
import type { Connection } from '../src/gateway.js';

it('enforces interactive WeChat setup, seals bot_token without browser echo, and upgrades existing owner_direct_agent_messages view for PA', async () => {
  const dir = temporaryDirectory('nano-im-wechat-');
  const dbPath = join(dir, 'im.sqlite3');

  // Simulate an existing pre-feat-794 database with a legacy Feishu-only owner_direct_agent_messages view!
  const preDb = openDatabase(dbPath);
  preDb.exec(`
    DROP VIEW IF EXISTS owner_direct_agent_messages;
    CREATE VIEW owner_direct_agent_messages AS
      SELECT m.id AS message_id, a.agent_id
      FROM messages m
      JOIN conversations c ON c.id=m.conversation_id AND c.type='direct'
      JOIN agent_profiles a ON a.agent_id=c.config_agent_id
      WHERE m.sender_type='user' AND c.external_source='feishu';
    DELETE FROM schema_migrations WHERE version='owner-direct-wechat-view-v1';
  `);
  preDb.close();

  const { app, store, connect, listen, close } = await openChannelNode(dir, 'isolated-wechat-im-test-secret');
  let external: ExternalChannels | undefined;

  try {
    const { db } = app.im;
    const now = new Date().toISOString();
    provisionWechatNode(db, now);
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('pa_main','owner','node','Personal Assistant','/pa','global','owner_only','company:default',?,?)").run(now, now);
    bindWechatAssistant(db, now);

    const sentFrames: { type: string; payload: Record<string, unknown> }[] = [];
    const fakeConn = connect({
      send(raw: string) {
        const frame = JSON.parse(raw) as { type: string; payload: Record<string, unknown> };
        sentFrames.push(frame);
        if (frame.type === 'node.wechat.setup.request') {
          const reqId = frame.payload.request_id;
          const action = frame.payload.action;
          const rpc = (app.im.gateway as unknown as { rpc: { accept(c: Connection, t: string, p: unknown): boolean } }).rpc;
          queueMicrotask(() => {
            if (action === 'start') {
              rpc.accept(fakeConn, 'node.wechat.setup.result', {
                request_id: reqId, node_id: "node",
                setup_id: 'setup_1',
                state: 'waiting_scan',
                qr_svg: '<svg>qr</svg>',
              });
            } else if (action === 'verify_code') {
              rpc.accept(fakeConn, 'node.wechat.setup.result', {
                request_id: reqId, node_id: "node",
                setup_id: 'setup_1',
                state: 'confirmed',
                binding: {
                  bot_token: 'super_secret_wechat_bot_token',
                  bot_id: 'wxbot_pa_1',
                  owner_user_id: 'wxid_owner_real',
                  base_url: 'https://ilinkai.weixin.qq.com',
                },
              });
            }
          });
        }
      },
    });

    app.im.identity.authenticateRequest = () => app.im.identity.user('owner')!;
    const authHeaders = { 'Content-Type': 'application/json' };

    // 1. Direct REST POST with plaintext WeChat secret MUST be rejected (422)
    const directCreate = await app.inject({
      method: 'POST',
      url: '/im/v1/agents/pa_main/channels',
      headers: authHeaders,
      payload: {
        provider: 'wechat',
        enabled: true,
        config: { bot_id: 'wxbot_pa_1', owner_user_id: 'wxid_owner_real', base_url: 'https://ilinkai.weixin.qq.com' },
        credentials: { mode: 'replace', bot_token: 'plaintext_attempt' },
      },
    });
    expect(directCreate.statusCode).toBe(422);
    expect(directCreate.json()).toMatchObject({ detail: { code: 'channel_interactive_setup_required' } });

    // 2. Feishu channel can be created and coexist on the same PA
    const feishuCreate = await app.inject({
      method: 'POST',
      url: '/im/v1/agents/pa_main/channels',
      headers: authHeaders,
      payload: {
        provider: 'feishu',
        enabled: true,
        config: { app_id: 'cli_feishu_1' },
        credentials: { mode: 'replace', app_secret: 'fs_secret' },
      },
    });
    expect(feishuCreate.statusCode).toBe(201);

    // 3. Interactive WeChat setup: start -> verify_code -> confirmed (seals token, never echoes bot_token)
    const startRes = await app.inject({
      method: 'POST',
      url: '/im/v1/agents/pa_main/channels/wechat/setup',
      headers: authHeaders,
      payload: { action: 'start' },
    });
    expect(startRes.statusCode).toBe(200);
    expect(startRes.json()).not.toHaveProperty('node_id');
    expect(startRes.json()).toMatchObject({ setup_id: 'setup_1', state: 'waiting_scan', qr_svg: '<svg>qr</svg>' });

    const confirmRes = await app.inject({
      method: 'POST',
      url: '/im/v1/agents/pa_main/channels/wechat/setup',
      headers: authHeaders,
      payload: { action: 'verify_code', setup_id: 'setup_1', code: '482916' },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.body).not.toContain('super_secret_wechat_bot_token');
    const confirmedJson = confirmRes.json();
    expect(confirmedJson.state).toBe('confirmed');
    expect(confirmedJson.channel).toMatchObject({
      provider: 'wechat',
      enabled: true,
      secret_configured: true,
      config: {
        bot_id: 'wxbot_pa_1',
        owner_user_id: 'wxid_owner_real',
        base_url: 'https://ilinkai.weixin.qq.com',
      },
    });

    const wxChannelId = confirmedJson.channel.channel_id as string;

    // 4. PATCH keep-credentials toggle works, but PATCH secret replacement is rejected
    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/im/v1/agents/pa_main/channels/${wxChannelId}`,
      headers: authHeaders,
      payload: {
        channel_revision: 1,
        enabled: true,
        config: confirmedJson.channel.config,
        credentials: { mode: 'replace', bot_token: 'hack' },
      },
    });
    expect(badPatch.statusCode).toBe(422);

    const disablePatch = await app.inject({
      method: 'PATCH',
      url: `/im/v1/agents/pa_main/channels/${wxChannelId}`,
      headers: authHeaders,
      payload: {
        channel_revision: 1,
        enabled: false,
        config: confirmedJson.channel.config,
        credentials: { mode: 'keep' },
      },
    });
    expect(disablePatch.statusCode).toBe(200);
    expect(disablePatch.json().enabled).toBe(false);

    const enablePatch = await app.inject({
      method: 'PATCH',
      url: `/im/v1/agents/pa_main/channels/${wxChannelId}`,
      headers: authHeaders,
      payload: {
        channel_revision: 2,
        enabled: true,
        config: confirmedJson.channel.config,
        credentials: { mode: 'keep' },
      },
    });
    expect(enablePatch.statusCode).toBe(200);

    // 5. Mirror owner WeChat DM into Personal Agent (with collaboration_scope = 'owner_only'!)
    const nodeHttp = await listen();
    external = new ExternalChannels(join(dir, 'external.sqlite3'), {
      nodeId: 'node',
      ownerId: 'owner',
      store,
      personalAgent: () => true,
      relay: { ready: true, request: async () => ({ type: 'ack', payload: {} }) },
      im: nodeHttp,
      receive: async () => {},
      permission: async () => {},
      onError: err => { throw err; },
    });
    external.add('pa_main', wechatConnection('wxbot_pa_1', 'wxid_owner_real', 'wx_msg_out'), 'wechat');

    await external.receive('pa_main', mentionedDirectText('wxid_owner_real', {
      messageId: 'wx_pa_msg_1', time: '1700000005000', text: '提醒我下午三点开会',
    }), 'wechat');

    const msgRow = db.prepare("SELECT id, conversation_id FROM messages WHERE caller_idempotency_key=?").get(
      'shadow:external:pa_main:wechat:wxbot_pa_1:wx_pa_msg_1',
    ) as { id: string; conversation_id: string } | undefined;
    expect(msgRow).toBeDefined();
    expect(ownerDirect(db, 'pa_main', msgRow!.id)).toBe(true);

    const observations = app.im.personal!.observations(
      { node_id: 'node', owner_id: 'owner', node_epoch: 1 },
      { agent_id: 'pa_main', binding_id: 'binding', epoch: 1 },
    );
    expect(observations.items.some((item: { message_id: string; is_owner?: boolean; owner_direct?: boolean; channel?: string }) =>
      item.message_id === msgRow!.id && item.is_owner === true && item.owner_direct === true && item.channel === 'wechat')).toBe(true);

    const binding = app.im.personal!.binding('owner')!;
    expect(app.im.personal!.ownerConversation(binding, msgRow!.conversation_id)).toBe(true);

    const transportProposal = await app.im.personal!.handle(
      { node_id: 'node', owner_id: 'owner', node_epoch: 1 },
      'pa.action.prepare',
      {
        agent_id: 'pa_main',
        request_key: 'wx_reply_1',
        conversation_id: msgRow!.conversation_id,
        content: '好的，已为你记下下午三点的会议提醒。',
        attachments: [{ url: 'external:out:wx_reply_1:0', content_type: 'image/png', file_name: 'chart.png' }],
        transport: {
          kind: 'wechat',
          destination: {
            bot_id: 'wxbot_pa_1',
            chat_id: 'wxid_owner_real',
            source_id: 'wechat:wxbot_pa_1:dm:wxid_owner_real',
          },
        },
      },
    );
    expect(transportProposal).toMatchObject({ owner_private: true, conversation_id: msgRow!.conversation_id });

    // Uploaded shadow outbound image attaches cleanly onto message_completed in shadow chat.
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const uploadRes = await app.inject({
      method: 'POST',
      url: `/im/v1/conversations/${msgRow!.conversation_id}/images?agent_id=pa_main&file_name=chart.png&screenshot=1`,
      headers: {
        authorization: 'Bearer gateway-token',
        'content-type': 'image/png',
        'idempotency-key': 'shadow-out:1',
      },
      payload: png1x1,
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploadedAtt = uploadRes.json() as { url: string; content_type: string; file_name: string };

    const turnStart = app.im.gateway.streaming(
      { node_id: 'node', owner_id: 'owner', node_epoch: 1 },
      { kind: 'turn_start', agent_id: 'pa_main', conversation_id: msgRow!.conversation_id, idempotency_key: 'wx-out-img-1' },
    );
    app.im.gateway.streaming(
      { node_id: 'node', owner_id: 'owner', node_epoch: 1 },
      {
        kind: 'message_completed',
        message_id: turnStart.message_id!,
        final_content: '已发送图表',
        attachments: [uploadedAtt],
        delivery_status: 'completed',
      },
    );
    const completedMsg = app.im.messaging.message(turnStart.message_id!);
    expect(completedMsg.attachments).toEqual([uploadedAtt]);

    // Regression FE-F1: A sibling Feishu channel failure in last_apply_error_json must NOT taint a healthy connected WeChat channel.
    const channelSvc = new ChannelService(db);
    const fsCreated = feishuCreate.json() as { channel_id: string };
    const headRev = (db.prepare('SELECT manifest_revision FROM channel_manifest_heads WHERE node_id = ?').get('node') as { manifest_revision: number }).manifest_revision;
    const wxRev = (db.prepare('SELECT channel_revision FROM agent_channels WHERE channel_id = ?').get(wxChannelId) as { channel_revision: number }).channel_revision;
    channelSvc.recordStatus({ node_id: 'node', channel_id: wxChannelId, channel_revision: wxRev, runtime_incarnation: 'inc-wx-1', instance_started: true, status_sequence: 1, connection_state: 'connected', diagnostics_state: 'unknown', checks: [] });
    channelSvc.recordReconcile({ node_id: 'node', manifest_revision: headRev, outcome: 'retryable_failed', failures: [{ channel_id: fsCreated.channel_id, error_code: 'feishu_connect_failed', error_message: 'Channel connection could not start' }], removal_outcomes: [] });

    const channelList = channelSvc.list('owner', 'pa_main');
    const wxView = channelList.find((row: { channel_id: string }) => row.channel_id === wxChannelId)!;
    const fsView = channelList.find((row: { channel_id: string }) => row.channel_id === fsCreated.channel_id)!;
    expect(wxView).toMatchObject({ sync_state: 'applied', apply_error: null, observed: { connection_state: 'connected' } });
    expect(fsView).toMatchObject({ sync_state: 'failed', apply_error: { code: 'feishu_connect_failed', message: 'Channel connection could not start' } });

    // Regression PJ-F1: task.execution.pause accepts authenticated WeChat shadow /stop input without relay_tasks.
    const graph = app.im.gateway.tasks.execute({ kind: 'user', id: 'owner' }, 'create', {
      title: 'Follow up WeChat task', mode: 'dag', conversation_id: msgRow!.conversation_id, request_key: 'wx-graph-1', status: 'doing', assignee: { type: 'agent', id: 'pa_main' },
    });
    await external.receive('pa_main', { messageId: 'wx_stop_1', chatId: 'wxid_owner_real', senderId: 'wxid_owner_real', isGroup: false, mentioned: true, time: String(Date.now()), parts: [{ type: 'text', text: '/stop' }], plainSingleText: true }, 'wechat');
    const stopShadowRow = db.prepare("SELECT id, conversation_id FROM messages WHERE caller_idempotency_key='shadow:external:pa_main:wechat:wxbot_pa_1:wx_stop_1'").get() as { id: string; conversation_id: string } | undefined;
    expect(stopShadowRow).toBeTruthy();

    app.im.gateway.valid = () => true;
    const pauseRes = await app.im.gateway.handle(
      fakeConn,
      'task.execution.pause',
      { node_id: 'node', agent_id: 'pa_main', request_id: 'pause-wx-1', request_key: 'task-stop:pa_main:wx_stop_1', control_message_id: stopShadowRow!.id },
    );
    expect(pauseRes).toMatchObject({ type: 'task.execution.pause.result', payload: { ok: true, result: { paused: 1 } } });
    expect(app.im.gateway.tasks.execute({ kind: 'user', id: 'owner' }, 'get', { graph_id: graph.graph_id, view: 'all' }).nodes[0]?.status).toBe('paused');
  } finally {
    await external?.stop();
    await close();
  }
});
