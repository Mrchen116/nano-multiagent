import Fastify from 'fastify';
import { chatHttp } from '@nano/product-contracts/im-chat-http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { Gateway } from '../src/gateway.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { PersonalAgents, registerPersonalAgentRoutes } from '../src/personal-agent.js';
import { registerConversationActions } from '../src/conversation-actions.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function setup(options?: { paDeletion?: boolean; lifecycle?: boolean; deletion?: boolean; agents?: string[] }) {
  const f = fixture();
  f.ctx.messaging = new Messaging(f.ctx);
  f.ctx.personal = new PersonalAgents(f.ctx);
  const connection = connectFixtureGateway(f);
  const frames: any[] = [];
  connection.socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    close: vi.fn(),
  } as any;
  f.ctx.gateway = new Gateway(f.ctx);
  vi.spyOn(f.ctx.gateway, 'request').mockResolvedValue({} as any);
  const caps = {
    agent_lifecycle_v1: options?.lifecycle ?? true,
    agent_deletion_v1: options?.deletion ?? true,
    pa_deletion_v1: options?.paDeletion ?? true,
  };
  f.ctx.gateway.register(connection, { node_id: 'n', agents: options?.agents ?? ['a'], capabilities: caps });
  const app = Fastify();
  apps.push(app);
  registerControlRoutes(app, f.ctx);
  registerMessagingRoutes(app, f.ctx);
  registerConversationActions(app, f.ctx);
  registerPersonalAgentRoutes(app, f.ctx);
  const reportLifecycle = (agentId: string, revision: number, observed: string, errorDetail?: string) =>
    f.ctx.gateway.handle(connection, 'agent.lifecycle.report', {
      node_id: 'n',
      agent_id: agentId,
      revision,
      observed,
      process_instance_id: 'proc-1',
      ...(errorDetail ? { error_detail: errorDetail } : {}),
    });
  return { ...f, app, frames, connection, reportLifecycle };
}

function seedActivePa(f: ReturnType<typeof setup>, status: 'active' | 'pending' = 'active') {
  f.db
    .prepare(
      "INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES('pa','o1','n','My PA','global',datetime('now'),datetime('now'))",
    )
    .run();
  f.db
    .prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u-pa','agent:pa','My PA','o1',datetime('now'),'active')")
    .run();
  f.db
    .prepare("INSERT INTO conversations(id,title,type,owner_id,config_agent_id,created_at) VALUES('pa-chat','My PA','direct','o1','pa',datetime('now'))")
    .run();
  f.db
    .prepare("INSERT INTO conversation_participants(conversation_id,user_id,is_pinned) VALUES('pa-chat','u1',1),('pa-chat','u-pa',0)")
    .run();
  f.db
    .prepare(
      "INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b-pa','o1','u1','pa','n',1,'pa-chat','My PA','rk-pa',?,datetime('now'))",
    )
    .run(status);
  f.db.prepare("INSERT INTO pa_binding_scopes(binding_id,collaboration_scope) VALUES('b-pa','team')").run();
  f.db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b-pa',1,'[\"chat\"]')").run();
  f.db.prepare("INSERT OR IGNORE INTO pa_node_residencies(node_id,owner_id) VALUES('n','o1')").run();
  f.db.prepare("INSERT INTO pa_runtime_status(binding_id,node_epoch,available) VALUES('b-pa',1,1)").run();
  f.ctx.gateway.register(f.connection, {
    node_id: 'n',
    agents: ['a', 'pa'],
    capabilities: {
      agent_lifecycle_v1: f.connection.agent_lifecycle_v1,
      agent_deletion_v1: f.connection.agent_deletion_v1,
      pa_deletion_v1: f.connection.pa_deletion_v1,
    },
  });
}

async function deletePa(f: ReturnType<typeof setup>) {
  const post = await f.app.inject({
    method: 'POST',
    url: '/im/v1/agents/pa/deletion',
    headers: { 'x-user': 'u1' },
    payload: { request_id: 'del-pa-1', expected_revision: 1, expected_profile_version: 1 },
  });
  expect(post.statusCode, post.body).toBe(202);
  const opId = post.json().operation.operation_id;
  await f.reportLifecycle('pa', 2, 'disabled');
  await f.ctx.gateway.handle(f.connection, 'agent.deletion.report', {
    node_id: 'n',
    agent_id: 'pa',
    operation_id: opId,
    state: 'deleted',
  });
}

describe('PA permanent deletion, capability gates, and fresh recreation', () => {
  it('enforces pa_deletion_v1 capability, pending PA guard, and filters reconnect/heartbeat replays for legacy nodes', async () => {
    const f = setup({ paDeletion: false });
    seedActivePa(f, 'active');

    const legacyView = await f.app.inject({ method: 'GET', url: '/im/v1/agents/pa/deletion', headers: { 'x-user': 'u1' } });
    expect(legacyView.json()).toMatchObject({ eligible: false, reason: 'node_upgrade_required' });
    const legacyPost = await f.app.inject({
      method: 'POST',
      url: '/im/v1/agents/pa/deletion',
      headers: { 'x-user': 'u1' },
      payload: { request_id: 'del-pa-legacy', expected_revision: 1, expected_profile_version: 1 },
    });
    expect(legacyPost.statusCode).toBe(409);

    f.db
      .prepare(
        "INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,workspace_json,state) VALUES('pa','op-pa','rk','o1','n',1,2,1,NULL,'waiting_node')",
      )
      .run();
    const ack = f.ctx.gateway.register(f.connection, {
      node_id: 'n',
      agents: ['a', 'pa'],
      capabilities: { agent_lifecycle_v1: true, agent_deletion_v1: true, pa_deletion_v1: false },
    });
    expect(ack.agent_deletions).toEqual([]);
    f.frames.length = 0;
    await f.ctx.gateway.handle(f.connection, 'node.heartbeat', { node_id: 'n' });
    expect(f.frames.some((frame) => frame.type === 'agent.deletion.apply')).toBe(false);

    const f2 = setup({ paDeletion: true });
    seedActivePa(f2, 'pending');
    const pendingView = await f2.app.inject({ method: 'GET', url: '/im/v1/agents/pa/deletion', headers: { 'x-user': 'u1' } });
    expect(pendingView.json()).toMatchObject({ eligible: false, reason: 'agent_deletion_unavailable' });
  });

  it('permanently deletes an active PA cleanly across all PA tables, unpins its chat, preserves delegated history, and allows fresh PA creation', async () => {
    const f = setup({ paDeletion: true });
    seedActivePa(f, 'active');
    await f.reportLifecycle('pa', 1, 'enabling');
    await f.reportLifecycle('pa', 1, 'enabled');

    f.db
      .prepare(
        "INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m-pa-1','pa-chat','u-pa','agent','PA kept reply','completed',datetime('now')),('m-src-1','chat','u2','user','Source msg','completed',datetime('now')),('m-del-1','chat','u1','user','Delegated msg','completed',datetime('now'))",
      )
      .run();
    f.db
      .prepare("INSERT INTO pa_reply_drafts(message_id,target_conversation_id,source_message_id,field_name) VALUES('m-pa-1','chat','m-src-1','draft')")
      .run();
    f.db
      .prepare(
        "INSERT INTO pa_agent_creations(binding_id,request_key,node_id,agent_id,operation_id,source_message_id,configuration_json,created_at) VALUES('b-pa','rk-child','n','a','op-c','m-src-1','{}',datetime('now'))",
      )
      .run();
    f.db
      .prepare(
        "INSERT INTO pa_source_events(binding_id,kind,conversation_id,message_id,payload_json,policy_revision,state,created_at) VALUES('b-pa','message.created','chat','m-src-1','{}',1,'pending',datetime('now'))",
      )
      .run();
    f.db
      .prepare("INSERT INTO pa_source_reads(binding_id,message_id,conversation_id,policy_revision) VALUES('b-pa','m-src-1','chat',1)")
      .run();
    f.db
      .prepare(
        "INSERT INTO pa_incidents(id,binding_id,actor_id,conversation_id,source_message_id,category,reason,status) VALUES('inc-1','b-pa','u2','chat','m-src-1','privacy','test','open')",
      )
      .run();
    f.db
      .prepare("INSERT INTO pa_incident_evidence(binding_id,message_id,category,incident_id) VALUES('b-pa','m-src-1','privacy','inc-1')")
      .run();
    f.db.prepare("INSERT INTO pa_contact_blocks(binding_id,actor_id) VALUES('b-pa','u2')").run();
    f.db
      .prepare("INSERT INTO pa_contact_violations(binding_id,actor_id,message_id,incident_id) VALUES('b-pa','u2','m-src-1','inc-1')")
      .run();
    f.db
      .prepare(
        "INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,created_at) VALUES('op-kept','b-pa','rk-kept',1,0,'chat','[]','{}','d1','[]','committed',datetime('now')),('op-drop','b-pa','rk-drop',1,0,'chat','[]','{}','d2','[]','prepared',datetime('now'))",
      )
      .run();
    f.db
      .prepare(
        "INSERT INTO pa_delegated_messages(message_id,binding_id,agent_id,authorized_by,display_name,representation_operation_id) VALUES('m-del-1','b-pa','pa','u1','My PA','op-kept')",
      )
      .run();

    expect(
      (await f.app.inject({ method: 'GET', url: '/im/v1/agents/pa/deletion', headers: { 'x-user': 'u2' } })).statusCode,
    ).toBe(403);

    await deletePa(f);

    const paState = await f.app.inject({ method: 'GET', url: '/im/v1/personal-agent', headers: { 'x-user': 'u1' } });
    expect(paState.json()).toEqual({ binding: null, policy: null, creation: null });
    expect(f.db.prepare('SELECT is_pinned FROM conversation_participants WHERE conversation_id=? AND user_id=?').get('pa-chat', 'u1')).toEqual({
      is_pinned: 0,
    });
    expect(f.db.prepare('SELECT content FROM messages WHERE id=?').get('m-pa-1')).toEqual({ content: 'PA kept reply' });

    for (const table of [
      'personal_agent_bindings',
      'pa_binding_scopes',
      'pa_policies',
      'pa_agent_creations',
      'pa_source_events',
      'pa_source_reads',
      'pa_incidents',
      'pa_contact_blocks',
      'pa_contact_violations',
      'pa_incident_evidence',
      'pa_runtime_status',
      'pa_node_residencies',
      'pa_reply_drafts',
    ]) {
      expect(f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
    expect(f.db.prepare('SELECT operation_id FROM pa_operations').all()).toEqual([{ operation_id: 'op-kept' }]);
    expect(f.db.prepare('SELECT message_id, display_name FROM pa_delegated_messages').all()).toEqual([
      { message_id: 'm-del-1', display_name: 'My PA' },
    ]);

    expect(() =>
      f.db
        .prepare(
          "INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b-pa-2','o1','u1','pa_new','n',1,'pa-chat-2','Fresh PA','rk-pa-2','active',datetime('now'))",
        )
        .run(),
    ).not.toThrow();
  });

  it('keeps owner-only read-only cards after deletion and rejects old decisions and receipts after recreation', async () => {
    const f = setup();
    seedActivePa(f);
    await f.reportLifecycle('pa', 1, 'enabling');
    await f.reportLifecycle('pa', 1, 'enabled');
    f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='pa'").run('["crewden","node_management"]');
    f.db.prepare("UPDATE users SET password_hash='fixture-auth' WHERE id='u1'").run();
    const source = f.ctx.messaging.insertMessage('pa-chat','u1','user','Update policy, remove my avatar and manage workspaces');
    const request = (operation: string, args = {}) => f.ctx.personal!.handle(f.connection, 'pa.operation', {
      agent_id:'pa', binding_id:'b-pa', action:'request', source_message_id:source.id, operation, request_key:operation, args,
    });
    const policy = await request('account.update_policies', {retention_days:45});
    const confirm = (ref: string) => f.app.inject({method:'POST', url:`/im/v1/pa/operations/${ref}/decision`,
      payload:{revision:1, decision:'confirm'}});
    const completed = (await confirm(policy.operation_ref)).json();
    expect(completed.status).toBe('completed');
    const pending = await request('account.clear_avatar');
    const desktop = await request('desktop.manage_workspaces');
    expect(desktop.status).toBe('needs_owner');
    const inflight = await request('desktop.clone_agent');
    vi.spyOn(f.ctx.identity, 'accessSession').mockImplementation(sid => ({sid}));
    vi.mocked(f.ctx.gateway.request).mockResolvedValueOnce({verified:true});
    const claim = await f.app.inject({method:'POST', url:`/im/v1/pa/operations/${inflight.operation_ref}/desktop/claim`,
      headers:{authorization:'Bearer session'}, payload:{operation:'desktop.clone_agent', node_id:'n', revision:1, context_epoch:1, proof:'a'.repeat(64)}});
    expect(claim.statusCode,claim.body).toBe(200);
    const url = '/im/v1/conversations/pa-chat/messages';
    const readPage = async (path: string) => chatHttp.listMessages.response.parse((await f.app.inject({url:path})).json());
    const before = await readPage(url);
    const avatar = before.items.flatMap(item => item.type === 'message' ? [item.message] : [])
      .find(m => m.pa_operation?.operation_ref === pending.operation_ref)!;
    expect(avatar.pa_operation!.actions).toContain('confirm');

    await deletePa(f);
    expect(f.db.prepare('SELECT * FROM pa_delegated_operations').all()).toEqual([]);
    const page = await readPage(url+'?view=summary');
    expect(page.execution_cleanup_revision).toBe(1);
    const cards = page.items.flatMap(item => item.type === 'message' && item.message.pa_operation ? [item.message.pa_operation] : []);
    expect(cards).toMatchObject([
      {operation_ref:policy.operation_ref, status:'completed', impact:completed.impact},
      {operation_ref:pending.operation_ref, status:'stale', revision:2, title:avatar.pa_operation!.title, impact:pending.impact},
      {operation_ref:desktop.operation_ref, status:'stale', revision:2},
      {operation_ref:inflight.operation_ref, status:'unknown', revision:3},
    ]);
    for (const card of cards) {
      expect(card.actions).toEqual([]);
      expect(card.expires_at).toBeNull();
      expect(card).not.toHaveProperty('confirm_label');
      expect(card).not.toHaveProperty('settings_url');
    }
    const events = f.db.prepare(`SELECT payload_json FROM conversation_events
      WHERE json_type(payload_json,'$.pa_operation') IS NOT NULL`).all();
    expect(events.length).toBeGreaterThanOrEqual(cards.length);
    for (const e of events) expect(cards).toContainEqual(JSON.parse(String(e.payload_json)).pa_operation);

    f.ctx.gateway.request = async (_node,method,payload) => {
      if (method === 'node.capabilities.resolve') return {capabilities:{models:['model'],platform_default_model:'model',tools:[]}};
      expect(method).toBe('agent.create');
      return {status:'applied', operation_id:payload.operation_id, candidate_fingerprint:payload.candidate_fingerprint,
        agent:{...payload.agent,workspace_root:'/private/pa-new',workspace_is_default:true}};
    };
    const fresh = await f.app.inject({method:'POST',url:'/im/v1/personal-agent',
      payload:{request_key:'second',node_id:'n',display_name:'Fresh PA'}});
    expect(fresh.statusCode,fresh.body).toBe(201);
    const {agent_id,binding_id} = fresh.json().binding;
    expect(binding_id).not.toBe('b-pa');
    expect((await f.app.inject({url:url+'/'+avatar.id})).json().message.pa_operation).toEqual(cards[1]);
    expect((await confirm(pending.operation_ref)).statusCode).toBe(404);
    await expect(f.ctx.personal!.handle(f.connection,'pa.operation',{
      agent_id,binding_id,action:'status',operation_ref:policy.operation_ref,
    })).rejects.toThrow('operation_not_found');
    await expect(f.ctx.personal!.handle(f.connection,'pa.operation',{
      agent_id,binding_id,action:'request',operation:'account.clear_avatar',request_key:'old',source_message_id:source.id,
    })).rejects.toThrow('direct_owner_evidence_required');
    f.connection.token = 'node-token';
    const nodeHistory = await f.app.inject({url:url+'?agent_id='+agent_id,headers:{authorization:'Bearer node-token'}});
    expect(nodeHistory.statusCode,nodeHistory.body).toBe(200);
    expect(nodeHistory.body).not.toContain('pa_operation');
  });
});
