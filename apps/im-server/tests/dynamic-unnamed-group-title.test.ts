import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { formatUnnamedGroupTitle, type UnnamedGroupMemberName } from '@nano/product-contracts/client-parity';
import { createServerFixture } from './server-fixture.js';
import { one } from '../src/context.js';
import { projectBroadcastNotificationHints } from '../src/notification-projector.js';
import { PersonalActions } from '../src/personal-actions.js';
import { convergeAgentProfileFromNode } from '../src/control.js';
import { captureDynamicGroupTitles } from '../src/conversation-name.js';
import { publishCollaborationScopeTransitionEffects } from '../src/collaboration.js';
import { readAgentProfile } from '../src/configuration-records.js';

async function bootIm() {
  const fx = await createServerFixture();
  const ctx = fx.app.im;
  const broadcasts: Array<{ audience: unknown; frame: Record<string, any> }> = [];
  const origBroadcast = ctx.gateway.broadcast.bind(ctx.gateway);
  ctx.gateway.broadcast = vi.fn((audience: any, frame: any) => {
    broadcasts.push({ audience, frame });
    return origBroadcast(audience, frame);
  });
  return { ...fx, ctx, broadcasts };
}

function seedAgent(s: Awaited<ReturnType<typeof bootIm>>, opts: { agentId: string; displayName: string; ownerId: string; nodeId?: string; scope?: string }) {
  const nodeId = opts.nodeId ?? `node-${opts.ownerId}`;
  const at = new Date().toISOString();
  s.ctx.db.prepare(
    `INSERT OR IGNORE INTO nodes(node_id,owner_id,node_name,status,relay_enabled,created_at) VALUES(?,?,?,'online',1,?)`,
  ).run(nodeId, opts.ownerId, nodeId, at);
  s.ctx.db.prepare(
    `INSERT OR IGNORE INTO node_binding_state(node_id,node_epoch,owner_id) VALUES(?,1,?)`,
  ).run(nodeId, opts.ownerId);
  s.ctx.db.prepare(
    `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,collaboration_scope,work_mode,skills_json,skills_selection_mode,tool_allowlist_json,features_json,profile_version,created_at,updated_at,space_id)
     VALUES(?,?,?,?,?,'global','[]','explicit_denylist','[]','{}',1,?,?,'company:default')`,
  ).run(opts.agentId, opts.ownerId, nodeId, opts.displayName, opts.scope ?? 'team', at, at);
  return s.ctx.messaging.agentUser(opts.agentId);
}

describe('feat-1027: dynamic unnamed group titles', () => {
  it('matches all shared golden vectors in src/IM/shared/group-title-vectors.json', () => {
    const raw = readFileSync(new URL('../../../src/IM/shared/group-title-vectors.json', import.meta.url), 'utf8');
    const vectors = JSON.parse(raw) as {
      cases: Array<{
        id: string;
        creator_id: string | null;
        fallback?: string;
        members: UnnamedGroupMemberName[];
        expected: string;
      }>;
    };
    expect(vectors.cases.length).toBeGreaterThanOrEqual(8);
    for (const tc of vectors.cases) {
      expect(
        formatUnnamedGroupTitle(tc.members, {
          creatorId: tc.creator_id,
          ...(tc.fallback !== undefined ? { fallback: tc.fallback } : {}),
        }),
        tc.id,
      ).toBe(tc.expected);
    }
  });

  it('creates unnamed 2/3/4+ groups with creator pinned first, preserves direct title_is_custom=0, and rejects blank direct titles', async () => {
    const s = await bootIm();
    const u1 = await s.register('zhangsan', '张三');
    const u2 = await s.register('lisi', '李四');
    const u3 = await s.register('wangwu', '王五');
    const u4 = await s.register('zhaoliu', '赵六');

    // Direct chat still requires non-empty title
    const badDm = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      type: 'direct',
      participants: [{ type: 'user', id: u2.user.id }],
    });
    expect(badDm.statusCode).toBe(422);

    // Valid direct chat keeps title_is_custom = 0 so viewer-relative projection works
    const dmRes = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      title: '李四',
      type: 'direct',
      participants: [{ type: 'user', id: u2.user.id }],
    });
    expect(dmRes.statusCode).toBe(201);
    const dmId = dmRes.json().id as string;
    expect(one(s.ctx.db, 'SELECT title_is_custom FROM conversations WHERE id=?', dmId)!.title_is_custom).toBe(0);
    const dmFromU2 = await s.request(u2.access_token, 'GET', `/im/v1/conversations/${dmId}`);
    expect(dmFromU2.json().title).toBe('张三');

    // 2-person unnamed group (omitted title)
    const g2Res = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      type: 'group',
      participants: [{ type: 'user', id: u2.user.id }],
    });
    expect(g2Res.statusCode).toBe(201);
    expect(g2Res.json().title).toBe('张三、李四');

    // 3-person unnamed group (whitespace-only title + creator passed non-first)
    const g3Res = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      title: '   ',
      type: 'group',
      participants: [
        { type: 'user', id: u2.user.id },
        { type: 'user', id: u1.user.id },
        { type: 'user', id: u3.user.id },
      ],
    });
    expect(g3Res.statusCode).toBe(201);
    const g3 = g3Res.json();
    expect(g3.title).toBe('张三、李四、王五');
    const storedG3 = one(s.ctx.db, 'SELECT title, title_is_custom FROM conversations WHERE id=?', g3.id)!;
    expect(storedG3).toEqual({ title: '', title_is_custom: 0 });

    // Every member sees identical title in detail, list, and sync
    for (const member of [u1, u2, u3]) {
      const detail = await s.request(member.access_token, 'GET', `/im/v1/conversations/${g3.id}`);
      expect(detail.json().title).toBe('张三、李四、王五');
      const sync = await s.request(member.access_token, 'GET', '/im/v1/sync');
      expect(sync.json().items.find((item: any) => item.id === g3.id)?.title).toBe('张三、李四、王五');
    }

    // 4-person unnamed group truncates with 等
    const g4Res = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      type: 'group',
      participants: [
        { type: 'user', id: u2.user.id },
        { type: 'user', id: u3.user.id },
        { type: 'user', id: u4.user.id },
      ],
    });
    expect(g4Res.statusCode).toBe(201);
    expect(g4Res.json().title).toBe('张三、李四、王五等');
  });

  it('updates dynamic titles across membership changes, public join, human/agent renames, and all server read paths while locking custom and historical groups', async () => {
    const s = await bootIm();
    const u1 = await s.register('zhangsan', '张三');
    const u2 = await s.register('lisi', '李四');
    const u3 = await s.register('wangwu', '王五');
    const u4 = await s.register('zhaoliu', '赵六');
    const bot = seedAgent(s, { agentId: 'planner', displayName: '规划助手', ownerId: u1.user.owner_id });
    const pa = seedAgent(s, { agentId: 'pa_main', displayName: '个人助手', ownerId: u1.user.owner_id });
    const paAt = new Date().toISOString();
    s.ctx.db.prepare(
      `INSERT INTO conversations(id,title,type,owner_id,creator_id,config_agent_id,created_at,space_id,visibility) VALUES('pa-dm','个人助手','direct',?,?,?,?,'company:default','private')`,
    ).run(u1.user.owner_id, u1.user.id, 'pa_main', paAt);
    s.ctx.db.prepare(`INSERT INTO conversation_participants(conversation_id,user_id) VALUES('pa-dm',?),('pa-dm',?)`).run(u1.user.id, pa.id);
    s.ctx.db.prepare(
      `INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at)
       VALUES('b1',?,?,?,'node-'||?,1,'pa-dm','个人助手','rk-pa','active',?)`,
    ).run(u1.user.owner_id, u1.user.id, 'pa_main', u1.user.owner_id, paAt);
    s.ctx.db.prepare(
      `INSERT INTO pa_policies(binding_id,revision,excluded_json,disclosure_revision) VALUES('b1',1,'[]',0)`,
    ).run();

    // Seed a pre-existing historical group (non-empty title, title_is_custom = 0)
    s.ctx.db.prepare(
      `INSERT INTO conversations(id,title,title_is_custom,type,owner_id,creator_id,created_at,space_id,visibility)
       VALUES('hist-grp','李四, 王五',0,'group',?,?,?,'company:default','public')`,
    ).run(u1.user.owner_id, u1.user.id, paAt);
    s.ctx.db.prepare(
      `INSERT INTO conversation_participants(conversation_id,user_id) VALUES('hist-grp',?),('hist-grp',?),('hist-grp',?)`,
    ).run(u1.user.id, u2.user.id, u3.user.id);

    // Seed an external shadow group
    s.ctx.db.prepare(
      `INSERT INTO conversations(id,title,title_is_custom,type,owner_id,creator_id,config_agent_id,external_source,external_chat_id,created_at,space_id,visibility)
       VALUES('ext-grp','规划助手 · 飞书研发群 · feishu',0,'group',?,?,?,'feishu','oc_123',?,'company:default','private')`,
    ).run(u1.user.owner_id, u1.user.id, 'planner', paAt);
    s.ctx.db.prepare(
      `INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ext-grp',?),('ext-grp',?)`,
    ).run(u1.user.id, bot.id);

    // Create a custom-named group (trimmed)
    const customRes = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      title: '  需求评审群  ',
      type: 'group',
      visibility: 'public',
      participants: [{ type: 'user', id: u2.user.id }],
    });
    expect(customRes.statusCode).toBe(201);
    const customId = customRes.json().id as string;
    expect(customRes.json().title).toBe('需求评审群');
    expect(one(s.ctx.db, 'SELECT title_is_custom FROM conversations WHERE id=?', customId)!.title_is_custom).toBe(1);

    // Create a public 3-person unnamed group: 张三、李四、王五
    const gRes = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      type: 'group',
      visibility: 'public',
      participants: [{ type: 'user', id: u2.user.id }, { type: 'user', id: u3.user.id }],
    });
    expect(gRes.statusCode).toBe(201);
    const gid = gRes.json().id as string;
    expect(gRes.json().title).toBe('张三、李四、王五');

    // Public self-join by u4 -> 张三、李四、王五等 + broadcasts conversation.updated
    s.broadcasts.length = 0;
    const joinRes = await s.request(u4.access_token, 'POST', `/im/v1/conversations/${gid}/join`, {});
    expect(joinRes.statusCode).toBe(200);
    expect(joinRes.json().title).toBe('张三、李四、王五等');
    expect(
      s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated' && b.frame.data?.conversation_id === gid),
    ).toEqual([
      expect.objectContaining({
        audience: 'conversation-readers',
        frame: expect.objectContaining({ data: { conversation_id: gid, title: '张三、李四、王五等' } }),
      }),
    ]);

    // Renaming 4th member u4 should NOT broadcast conversation.updated
    s.broadcasts.length = 0;
    const renameU4 = await s.request(u4.access_token, 'PATCH', '/im/v1/me', { display_name: '赵大六' });
    expect(renameU4.statusCode).toBe(200);
    expect(s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated')).toHaveLength(0);

    // Renaming 2nd member u2 -> broadcasts conversation.updated ONLY for unnamed group (not custom/historical)
    s.broadcasts.length = 0;
    const renameU2 = await s.request(u2.access_token, 'PATCH', '/im/v1/me', { display_name: '李小明' });
    expect(renameU2.statusCode).toBe(200);
    const updatedFrames = s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated');
    expect(updatedFrames).toHaveLength(1);
    expect(updatedFrames[0]!.frame.data).toEqual({ conversation_id: gid, title: '张三、李小明、王五等' });

    // Historical & custom & external groups remain untouched
    expect(s.ctx.messaging.conversation('hist-grp', u1.user.id).title).toBe('李四, 王五');
    expect(s.ctx.messaging.conversation(customId, u1.user.id).title).toBe('需求评审群');
    expect(s.ctx.messaging.conversation('ext-grp', u1.user.id).title).toBe('规划助手 · 飞书研发群 · feishu');

    // Verify all read paths: search, notification projector, task-graphs (conversation.title + last_chat_title), PA personal-actions & authorization
    const msgRes = await s.request(u1.access_token, 'POST', `/im/v1/conversations/${gid}/messages`, {
      sender: { type: 'user', id: u1.user.id },
      content: '关键里程碑同步',
    });
    expect(msgRes.statusCode).toBe(201);
    const msgId = msgRes.json().id as string;

    // 1) Message search
    const searchRes = await s.request(u2.access_token, 'GET', `/im/v1/messages/search?q=${encodeURIComponent('里程碑')}`);
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().messages[0]?.conversation_name).toBe('张三、李小明、王五等');

    // 2) Notification projector
    const hints = projectBroadcastNotificationHints(
      s.ctx.db,
      [u2.user.id],
      { event_type: 'message.created', conversation_id: gid, message_id: msgId, data: { conversation_id: gid, message_id: msgId } },
    );
    expect(hints.get(u2.user.id)?.conversation_title).toBe('张三、李小明、王五等');

    // 3) Task graphs: both conversation.title AND nodes[].last_chat_title
    const taskCreate = await s.request(u1.access_token, 'POST', '/im/v1/task-graphs', {
      conversation_id: gid,
      title: '发布检查',
      request_key: 'rk-1',
    });
    expect(taskCreate.statusCode).toBe(200);
    const graphId = taskCreate.json().graph_id as string;
    const taskGet = await s.request(u1.access_token, 'GET', `/im/v1/task-graphs/${graphId}?view=all`);
    expect(taskGet.statusCode).toBe(200);
    expect(taskGet.json().conversation.title).toBe('张三、李小明、王五等');
    expect(taskGet.json().nodes[0]?.last_chat_title).toBe('张三、李小明、王五等');

    // 4) PA personal-actions evidence recipient.name
    const paPrincipal = { node_id: `node-${u1.user.owner_id}`, owner_id: u1.user.owner_id, node_epoch: 1 };
    const actions = new PersonalActions(s.ctx.personal!);
    const prepared = actions.prepare(
      paPrincipal,
      {
        agent_id: 'pa_main',
        request_key: 'pa-rk-1',
        conversation_id: gid,
        representation: 'owner',
        content: '同步进展',
      },
    );
    const opRow = one(s.ctx.db, "SELECT evidence_json FROM pa_operations WHERE request_key='pa-rk-1'")!;
    expect(prepared).toBeTruthy();
    expect(JSON.parse(opRow.evidence_json).recipient.name).toBe('张三、李小明、王五等');

    // 5) PA authorization conversation name & incidentEvent conversation name
    const authView = s.ctx.personal!.authorization(paPrincipal, { agent_id: 'pa_main' });
    expect(authView.conversations.find((c: any) => c.id === gid)?.name).toBe('张三、李小明、王五等');
    const binding = one(s.ctx.db, "SELECT * FROM personal_agent_bindings WHERE binding_id='b1'")!;
    const incident = s.ctx.personal!.incidentEvent(binding, {
      id: 'inc-1',
      conversation_id: gid,
      source_message_id: msgId,
      actor_id: u1.user.id,
      reason: 'test',
      owner_notice_message_id: null,
      peer_notice_message_id: null,
    });
    expect(incident.conversation?.name).toBe('张三、李小明、王五等');

    // 6) PA sourceConversations & work conversation info/list
    expect(s.ctx.personal!.sourceConversations(binding, 'joined', pa.id).find((c: any) => c.id === gid)?.title).toBe('张三、李小明、王五等');
    s.ctx.db.prepare(
      `INSERT INTO agent_work_sessions(session_id,root_agent_id,node_id,scope,payload) VALUES('sess-pa','pa_main',?,'global_main','{}')`,
    ).run(paPrincipal.node_id);
    const workList = s.ctx.gateway.work.query(
      { ...paPrincipal, socket: {} as any, ready: true, lastSeen: Date.now() } as any,
      { action: 'list', agent_id: 'pa_main', session_id: 'sess-pa', scope: 'joined' },
    ) as { conversations: Array<{ target: string; name: string }> };
    expect(workList.conversations.find(item => item.target === gid)?.name).toBe('张三、李小明、王五等');
    const workInfo = s.ctx.gateway.work.query(
      { ...paPrincipal, socket: {} as any, ready: true, lastSeen: Date.now() } as any,
      { action: 'info', agent_id: 'pa_main', session_id: 'sess-pa', target: gid },
    ) as { name: string };
    expect(workInfo.name).toBe('张三、李小明、王五等');

    // Remove 2nd member u2 -> promotes 4th member (赵大六) -> 张三、王五、赵大六
    s.broadcasts.length = 0;
    const rmU2 = await s.request(u1.access_token, 'DELETE', `/im/v1/conversations/${gid}/participants/${u2.user.id}`);
    expect(rmU2.statusCode).toBe(204);
    expect(s.ctx.messaging.conversation(gid, u1.user.id).title).toBe('张三、王五、赵大六');
    expect(
      s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated' && b.frame.data?.conversation_id === gid),
    ).toHaveLength(1);

    // Remove remaining members down to 1 -> 张三 (non-empty)
    await s.request(u1.access_token, 'DELETE', `/im/v1/conversations/${gid}/participants/${u3.user.id}`);
    await s.request(u1.access_token, 'DELETE', `/im/v1/conversations/${gid}/participants/${u4.user.id}`);
    expect(s.ctx.messaging.conversation(gid, u1.user.id).title).toBe('张三');

    // Add agent `planner` -> 张三、规划助手; converge rename + scope tightening in one tx deduplicates broadcast
    const addBot = await s.request(u1.access_token, 'POST', `/im/v1/conversations/${gid}/participants`, {
      participants: [{ type: 'agent', id: 'planner' }],
    });
    expect(addBot.statusCode).toBe(200);
    expect(addBot.json().title).toBe('张三、规划助手');

    // Rename agent while keeping team scope -> updates title to 张三、新规划助手
    s.broadcasts.length = 0;
    const beforeRenameBot = captureDynamicGroupTitles(s.ctx, { agentIds: ['planner'] });
    const renamed = convergeAgentProfileFromNode(s.ctx.db, readAgentProfile(s.ctx.db, 'planner')!, {
      agent_id: 'planner',
      display_name: '新规划助手',
      collaboration_scope: 'team',
    });
    expect(renamed.changed).toBe(true);
    beforeRenameBot();
    expect(s.ctx.messaging.conversation(gid, u1.user.id).title).toBe('张三、新规划助手');
    expect(s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated' && b.frame.data?.conversation_id === gid)).toHaveLength(1);

    // Simultaneous rename + tighten scope to owner_only removes agent from public group -> single deduplicated broadcast back to 张三
    s.broadcasts.length = 0;
    const beforeTighten = captureDynamicGroupTitles(s.ctx, { agentIds: ['planner'] });
    const tightened = convergeAgentProfileFromNode(s.ctx.db, readAgentProfile(s.ctx.db, 'planner')!, {
      agent_id: 'planner',
      display_name: '私密助手',
      collaboration_scope: 'owner_only',
    });
    expect(tightened.changed).toBe(true);
    if (tightened.scopeEffects) {
      publishCollaborationScopeTransitionEffects(s.ctx, 'planner', 'op-tighten', tightened.scopeEffects);
    }
    beforeTighten();
    expect(s.ctx.messaging.conversation(gid, u1.user.id).title).toBe('张三');
    expect(s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated' && b.frame.data?.conversation_id === gid)).toHaveLength(1);

    // Blank PATCH rename is rejected and keeps group dynamic
    const blankRename = await s.request(u1.access_token, 'PATCH', `/im/v1/conversations/${gid}`, { title: '   ' });
    expect(blankRename.statusCode).toBe(400);
    expect(one(s.ctx.db, 'SELECT title, title_is_custom FROM conversations WHERE id=?', gid)).toEqual({ title: '', title_is_custom: 0 });

    // Non-empty PATCH rename locks title_is_custom = 1; subsequent member add/rename does not overwrite
    const lockRename = await s.request(u1.access_token, 'PATCH', `/im/v1/conversations/${gid}`, { title: '周五团建' });
    expect(lockRename.statusCode).toBe(200);
    expect(lockRename.json().title).toBe('周五团建');
    s.broadcasts.length = 0;
    await s.request(u1.access_token, 'POST', `/im/v1/conversations/${gid}/participants`, {
      participants: [{ type: 'user', id: u2.user.id }],
    });
    expect(s.ctx.messaging.conversation(gid, u1.user.id).title).toBe('周五团建');
    expect(s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated' && b.frame.data?.conversation_id === gid)).toHaveLength(0);

    // Dissolved dynamic group skips broadcast on member rename
    const dRes = await s.request(u1.access_token, 'POST', '/im/v1/conversations', {
      type: 'group',
      participants: [{ type: 'user', id: u2.user.id }],
    });
    const did = dRes.json().id as string;
    const delRes = await s.request(u1.access_token, 'DELETE', `/im/v1/conversations/${did}`);
    expect(delRes.statusCode).toBe(204);
    s.broadcasts.length = 0;
    await s.request(u2.access_token, 'PATCH', '/im/v1/me', { display_name: '李小华' });
    expect(s.broadcasts.filter(b => b.frame.event_type === 'conversation.updated' && b.frame.data?.conversation_id === did)).toHaveLength(0);
  });
});
