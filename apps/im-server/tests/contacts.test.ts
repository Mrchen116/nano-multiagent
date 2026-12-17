import {broadcastContactDirectoryChange, captureContactChanges, contactsRevision} from '../src/contact-changes.js';
import {registerIdentityRoutes} from '../src/identity-routes.js';
import {peoplePage} from '../src/contacts.js';
import {Gateway} from '../src/gateway.js';
import {userEventFrame, userResume, userControl} from '@nano/product-contracts/im-chat-http';
import Fastify from 'fastify';
import { StatementSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from './control-fixture.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });
function setup() {
  const f = fixture(), app = Fastify(); apps.push(app);
  f.ctx.messaging = new Messaging(f.ctx);
  registerMessagingRoutes(app, f.ctx);
  f.db.exec("UPDATE users SET password_hash='registered',personal_space_enabled=1 WHERE username NOT LIKE 'agent:%'");
  const get = async (url: string) => app.inject({method:'GET',url,headers:{'x-user':'u1'}});
  const agent = (id: string, space = 'company:default', owner = 'o2', scope: 'team' | 'owner_only' = 'team') => {
    f.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,space_id,collaboration_scope,created_at,updated_at) VALUES(?,?,'n',?,?,?, '2026-01-01','2026-01-01')").run(id, owner, `Älpha ${id}`, space, scope);
    f.db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?, '2026-01-01')").run(id, `agent:${id}`, id, owner);
  };
  return {...f,app,get,agent};
}

it('keeps names private to each reader of the same group without changing the message or audience', async () => {
  const {app, ctx, db, agent} = setup();
  ctx.gateway.broadcast = () => {};
  agent('private', 'company:default', 'o1', 'owner_only');
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
  const text = 'Review <mention type="user" target_id="private"/>';
  const message = ctx.messaging.insertMessage('chat', 'u1', 'user', text);
  for (const [viewer, expected] of [['u1','Review @Älpha private'], ['u2','Review @unknown'], ['u1','Review @Älpha private']] as const) {
    const get = (url: string) => app.inject({method:'GET',url,headers:{'x-user':viewer}});
    const list = (await get('/im/v1/conversations')).json();
    expect(list.items.find((c: {id:string}) => c.id === 'chat').last_message_preview).toBe(expected);
    const detail = (await get('/im/v1/conversations/chat')).json();
    expect(detail.last_message_preview).toBe(expected);
    expect(detail.participant_ids).not.toContain('private');
    const results = (await get('/im/v1/messages/search?q=Review')).json();
    expect(results.messages[0].snippet).toBe(expected);
  }
  expect(ctx.messaging.message(message.id).content).toBe(text);
});

it('batches names across search hits without rendering the latest preview of every hit chat', async () => {
  const {db, ctx, get} = setup();
  ctx.gateway.broadcast = () => {};
  for (const id of ['first', 'second', 'third']) {
    db.prepare("INSERT INTO conversations(id,title,created_at) VALUES(?,?,datetime('now'))").run(id,id);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,'u1')").run(id);
    ctx.messaging.insertMessage(id, 'u1', 'user', 'Review <mention type="user" target_id="u2"/>');
  }
  const calls = vi.spyOn(StatementSync.prototype, 'all');
  try {
    const result = (await get('/im/v1/messages/search?q=Review')).json();
    expect(result.messages.map((m: {snippet: string}) => m.snippet)).toEqual(Array(3).fill('Review @u2'));
    expect(calls.mock.contexts.filter(stmt => stmt.sourceSQL.includes('u.id IN (SELECT value FROM json_each'))).toHaveLength(1);
  } finally {
    calls.mockRestore();
  }
});

it('paginates visible contacts without gaps across hidden candidates and keeps Unicode search and detail aligned', async () => {
  const {get,agent} = setup();
  const expected: string[] = [];
  for (let i = 0; i < 180; i++) {
    const id = `p${String(i).padStart(3,'0')}`;
    const visibleToTeam = i % 3 === 0;
    agent(id, i % 2 === 0 ? 'company:default' : 'company:default', 'o2', visibleToTeam ? 'team' : 'owner_only');
    if (visibleToTeam) expected.push(id);
  }
  const first = (await get('/im/v1/contacts?kind=agent&q=%C3%A4LPHA')).json();
  expect(first.items.map((r:any)=>r.user_id)).toEqual(expected.slice(0,50));
  expect(first.next_cursor).toBe(expected[49]);
  const owned = (await get('/im/v1/contacts?kind=agent&q=u2')).json();
  expect(owned.items.map((r:any)=>r.user_id)).toEqual(expected.slice(0,50));
  const second = (await get(`/im/v1/contacts?kind=agent&q=%C3%A4LPHA&cursor=${first.next_cursor}`)).json();
  expect(second.items.map((r:any)=>r.user_id)).toEqual(expected.slice(50));
  expect(second.next_cursor).toBeNull();
  expect((await get('/im/v1/contacts/p000')).json()).toEqual(first.items[0]);
  expect((await get('/im/v1/contacts/p001')).statusCode).toBe(404);
  expect((await get('/im/v1/contacts/absent')).statusCode).toBe(404);
  const humans = (await get('/im/v1/contacts?kind=human')).json();
  expect(humans.items).toEqual([
    {user_id:'u1',kind:'human',display_name:'u1',username:'alice',avatar_version:null},
    {user_id:'u2',kind:'human',display_name:'u2',username:'bob',avatar_version:null},
  ]);
  expect((await get('/im/v1/contacts?kind=human&q=bob')).json().items.map((r:any)=>r.user_id)).toEqual(['u2']);
  expect((await get('/im/v1/contacts?kind=human&q=%40bob')).json().items.map((r:any)=>r.user_id)).toEqual(['u2']);
  expect((await get('/im/v1/contacts/u2')).json()).toEqual({user_id:'u2',kind:'human',display_name:'u2',username:'bob',avatar_version:null});
  expect((await get('/im/v1/contacts/a1')).json()).toMatchObject({user_id:'a1',agent_id:'a',owner_id:'o1',owner_user_id:'u1',owner_display_name:'u1'});
  expect((await get('/im/v1/contacts?kind=invalid')).statusCode).toBe(400);
});

it('shares live owner and personal-agent eligibility between list and detail', async () => {
  const {db,get,agent} = setup();
  agent('pa','company:default'); agent('stale'); agent('own','company:default','o1');
  db.prepare("UPDATE agent_profiles SET is_stale=1 WHERE agent_id='stale'").run();
  db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('pa','o2','u2','pa','n',1,'pa-chat','PA','pa','active','2026-01-01')").run();
  db.prepare("UPDATE agent_lifecycle SET desired='disabled',observed='disabled',applied_revision=revision WHERE agent_id='pa'").run();
  expect((await get('/im/v1/contacts/pa')).json()).toMatchObject({user_id:'pa',role:'personal',lifecycle_disabled:true});
  expect((await get('/im/v1/contacts/pa')).json()).not.toHaveProperty('space_id');
  expect((await get('/im/v1/contacts/stale')).statusCode).toBe(404);
  db.prepare("UPDATE users SET membership_status='suspended' WHERE id='u2'").run();
  expect((await get('/im/v1/contacts/pa')).statusCode).toBe(404);
  expect((await get('/im/v1/contacts?kind=agent')).json().items.map((r:any)=>r.user_id)).toEqual(['a1','own']);
  db.prepare("UPDATE users SET membership_status='pending' WHERE id='u1'").run();
  expect((await get('/im/v1/contacts?kind=agent')).json().items).toEqual([]);
  expect((await get('/im/v1/contacts/own')).statusCode).toBe(404);
});

it('preserves personal-agent work mode in list and detail for chat work entry points', async () => {
  const {db,get,agent} = setup();
  agent('pa','company:default','o1');
  db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='pa'").run();
  db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('pa','o1','u1','pa','n',1,'pa-chat','PA','pa','active','2026-01-01')").run();
  const detail = (await get('/im/v1/contacts/pa')).json();
  expect(detail).toMatchObject({agent_id:'pa',role:'personal',work_mode:'global'});
  expect((await get('/im/v1/contacts?kind=agent')).json().items.find((row:any) => row.agent_id === 'pa')).toEqual(detail);
  expect(detail).not.toHaveProperty('space_id');
});

it('publishes the directory badge only for a confirmed stop in the current generation', async () => {
  const {db,get} = setup();
  const badge = async () => (await get('/im/v1/contacts?kind=agent')).json().items[0].lifecycle_disabled;
  const update = db.prepare('UPDATE agent_lifecycle SET desired=?,observed=?,revision=2,applied_revision=? WHERE agent_id=?');
  update.run('disabled','stopping',1,'a');
  expect(await badge()).toBe(false);
  update.run('disabled','disabled',1,'a');
  expect(await badge()).toBe(false);
  update.run('disabled','disabled',2,'a');
  expect(await badge()).toBe(true);
  update.run('enabled','disabled',2,'a');
  expect(await badge()).toBe(false);
});

it('pages by human, searches unseen owners by username or visible assistant, and rechecks visibility', async () => {
  const {db,get,agent} = setup();
  const insert = db.prepare(`INSERT INTO users(id,username,display_name,owner_id,password_hash,membership_status,created_at)
    VALUES(?,?,?,?,'registered','active','2026-01-01')`);
  const ids = Array.from({length:55}, (_, i) => 'p' + String(i).padStart(2,'0'));
  for (const id of ids) insert.run(id,id,'A teammate','owner-' + id);
  agent('linked','company:default','owner-p54');
  agent('secret','company:default','owner-p54','owner_only');
  db.prepare("UPDATE users SET avatar_version='photo-v1' WHERE id='p54'").run();
  const first = (await get('/im/v1/people')).json();
  expect(first.items.map((row:any) => row.person.user_id)).toEqual(ids.slice(0,50));
  const next = (await get('/im/v1/people?cursor=' + first.next_cursor)).json();
  expect(next.items.map((row:any) => row.person.user_id)).toEqual([...ids.slice(50),'u1','u2']);
  expect(next.next_cursor).toBeNull();
  const matched = (await get('/im/v1/people?q=' + encodeURIComponent('älpha linked'))).json().items;
  expect(matched).toEqual([{person:{kind:'human',user_id:'p54',display_name:'A teammate',username:'p54',avatar_version:'photo-v1'},
    agents:[{kind:'agent',user_id:'linked',agent_id:'linked',display_name:'Älpha linked',avatar_variant:null}]}]);
  expect((await get('/im/v1/people?q=%40P54')).json().items).toEqual(matched);
  expect((await get('/im/v1/people?q=secret')).json().items).toEqual([]);
  db.prepare("UPDATE agent_profiles SET collaboration_scope='owner_only' WHERE agent_id='linked'").run();
  expect((await get('/im/v1/people?q=linked')).json().items).toEqual([]);
  db.prepare("UPDATE users SET membership_status='suspended' WHERE id='p54'").run();
  expect((await get('/im/v1/people?q=%40P54')).json().items).toEqual([]);
  expect((await get('/im/v1/people?cursor=invalid')).statusCode).toBe(400);
});

it('scopes new, renamed and withdrawn Agent rows, never revealing a private ID to a stranger', () => {
  const {ctx,db,agent}=setup();
  ctx.gateway = new Gateway(ctx);
  for (const userId of ['u1','u2']) ctx.gateway.browsers.add({userId,ready:true} as never);
  const broadcast=vi.spyOn(ctx.gateway,'broadcast').mockImplementation(() => {});
  const capture=()=>captureContactChanges(ctx,{agentIds:['private']});
  const create=capture();
  agent('private','company:default','o1','owner_only');
  create();
  expect(broadcast).toHaveBeenCalledTimes(1);
  const [audience,frame]=broadcast.mock.calls[0]!;
  expect(audience).toEqual(['u1']);
  expect(userEventFrame(frame)?.contactDelta?.upserts[0]).toMatchObject({user_id:'private',kind:'agent'});
  expect(userEventFrame({op:'event',event_type:'contacts.changed',data:{}})?.contactDelta).toBeUndefined();
  expect(()=>userEventFrame({...frame, contact_delta:{upserts:[{}]}})).toThrow();
  const rename=capture();
  db.exec("UPDATE agent_profiles SET display_name='Renamed' WHERE agent_id='private'");
  rename();
  expect(broadcast.mock.calls[1]).toMatchObject([['u1'],{contact_delta:{upserts:[{display_name:'Renamed'}]}}]);
  const remove=capture();
  db.exec("UPDATE agent_profiles SET is_stale=1 WHERE agent_id='private'");
  remove();
  expect(broadcast.mock.calls[2]).toEqual([['u1'],{op:'event',event_type:'contacts.changed',data:{},contact_delta:{upserts:[],removed_user_ids:['private']}}]);
  expect(broadcast).toHaveBeenCalledTimes(3);
});

it('detects access changes between sync and resume but leaves continuous recovery alone',async () => {
  const {ctx,db,get}=setup();
  const gateway = new Gateway(ctx);
  ctx.gateway = gateway;
  const sync = (await get('/im/v1/sync?view=cursor')).json();
  const resume=userControl(userResume(sync.max_event_id,sync.contacts_revision));
  if(resume?.op!=='resume') throw Error('missing resume');
  const frames: any[]=[];
  const reader={userId:'u1',cursor:0,socket:{readyState:1,send:(s:string)=>frames.push(JSON.parse(s))},ready:false} as never;
  expect(resume.contacts_revision).toBe(contactsRevision(db));
  gateway.replay(reader,0,resume.contacts_revision);
  expect(frames.filter(f=>f.event_type==='contacts.changed')).toHaveLength(0);
  const commit=captureContactChanges(ctx,{memberId:'u2'});
  db.exec("UPDATE users SET membership_status='suspended' WHERE id='u2'");
  commit();
  gateway.replay(reader,0,resume.contacts_revision);
  expect(frames.filter(f=>f.event_type==='contacts.changed')).toEqual([{op:'event',event_type:'contacts.changed',data:{}}]);
});

it('keeps preferences private and still broadcasts a combined title and preference edit', async () => {
  const {ctx,app}=setup();
  const broadcast=vi.fn();ctx.gateway.broadcast=broadcast;
  const patch=(payload:object)=>app.inject({method:'PATCH',url:'/im/v1/conversations/chat',payload});
  expect((await patch({is_pinned:true,is_muted:true})).statusCode).toBe(200);
  expect(broadcast.mock.calls).toMatchObject([[['u1'],{event_type:'conversation.preference_updated',data:{is_muted:true,is_pinned:true}}]]);
  broadcast.mockClear();
  expect((await patch({title:'New title',is_muted:false})).statusCode).toBe(200);
  expect(broadcast.mock.calls.map(([,f])=>f.event_type)).toEqual(expect.arrayContaining(['conversation.updated','conversation.preference_updated']));
  expect(broadcast.mock.calls.map(([,f])=>f.event_type)).not.toContain('conversation.membership_changed');
});

it('keeps ownership and shared-project visibility separate without querying once per reader', () => {
  const {ctx,db,agent}=setup();
  ctx.gateway = new Gateway(ctx);
  agent('design','company:default','o1');
  db.exec(`INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2'),('chat','design')`);
  for (const userId of ['u1','u2']) ctx.gateway.browsers.add({userId,ready:true} as never);
  const insert=db.prepare("INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at,password_hash) VALUES(?,?,?,?,'active','now','fixture')");
  for(let i=0; i<200; i++) {
    const id='unrelated-'+i;
    insert.run(id,id,id,id);
    ctx.gateway.browsers.add({userId:id,ready:true} as never);
  }
  const broadcast=vi.spyOn(ctx.gateway,'broadcast').mockImplementation(() => {});
  const gets=vi.spyOn(StatementSync.prototype,'get');
  try {
    const publish=captureContactChanges(ctx,{agentIds:['design']});
    db.exec("UPDATE agent_profiles SET collaboration_scope='project' WHERE agent_id='design'");
    publish();
    expect(gets.mock.calls.length).toBeLessThan(50);
  } finally { gets.mockRestore(); }
  const received=(user:string)=>broadcast.mock.calls.find(([audience])=>audience.includes(user))?.[1]?.contact_delta;
  expect(received('u2').upserts[0]).toMatchObject({user_id:'design',collaboration_scope:'project'});
  expect(received('unrelated-1')).toEqual({removed_user_ids:['design'],upserts:[]});
  broadcast.mockClear();
  const leave=captureContactChanges(ctx,{agentIds:['design']});
  db.exec("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='u2'");
  leave();
  expect(received('u2')).toEqual({removed_user_ids:['design'],upserts:[]});
  expect(received('unrelated-1')).toBeUndefined();
  expect(received('u1')).toBeUndefined();
});

it('excludes suspended accounts with a legacy personal flag from team invalidations', () => {
  const {ctx, db} = setup();
  db.exec("UPDATE users SET membership_status='suspended', personal_space_enabled=1 WHERE id='u2'");
  ctx.gateway = new Gateway(ctx);
  for (const userId of ['u1', 'u2']) ctx.gateway.browsers.add({userId, ready:true} as never);
  const broadcast = vi.spyOn(ctx.gateway, 'broadcast').mockImplementation(() => {});
  broadcastContactDirectoryChange(ctx);
  expect(broadcast.mock.calls).toEqual([[['u1'], {op:'event', event_type:'contacts.changed', data:{}}]]);
});

function readsDuring(run: () => void) {
  const gets = vi.spyOn(StatementSync.prototype, 'get');
  const lists = vi.spyOn(StatementSync.prototype, 'all');
  try {
    run();
    return [...gets.mock.contexts, ...lists.mock.contexts].map(stmt => stmt.sourceSQL);
  } finally {
    gets.mockRestore();
    lists.mockRestore();
  }
}

it('reads a page of identities without touching node or health data', () => {
  const {db,agent,ctx} = setup();
  for (let i = 0; i < 100; i++) agent('helper-'+i);
  const viewer = ctx.identity.user('u1')!;
  const reads = readsDuring(() => {
    const page = peoplePage(db, viewer, {});
    expect(page.items.find((item:any) => item.person.user_id === 'u2').agents).toHaveLength(100);
  });
  expect(reads.join(' ')).not.toMatch(/\b(nodes|agent_health|agent_lifecycle)\b/i);
  expect(reads.length).toBeLessThanOrEqual(10);
});

it('bounds replay and live status queries as both the team and its assistants grow', () => {
  const {db,agent,ctx} = setup();
  const gateway = new Gateway(ctx);
  const sent: string[] = [];
  const insert=db.prepare("INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES(?,?,?,?,'active','now')");
  for (let i=0; i<60; i++) {
    const id='reader-'+i;
    insert.run(id,id,id,id);
    agent('helper-'+i);
    gateway.browsers.add({userId:id,sessionId:id,ready:true,cursor:0,
      socket:{readyState:1,send:(s:string)=>sent.push(s)}} as never);
  }
  gateway.validBrowserSessionIds = ids => new Set(ids);
  const single = [...gateway.browsers][0]!;
  const replay = readsDuring(() => gateway.replay(single,0));
  const replaySent = sent.splice(0);
  const live = readsDuring(() => gateway.publishAgentHealth('helper-0','n',{state:'degraded',detail:'private'}));
  expect(replaySent).toHaveLength(61);
  expect(sent).toHaveLength(60);
  expect([...replaySent, ...sent].join('')).not.toContain('private');
  expect(live.length).toBeLessThanOrEqual(10);
  expect(replay.length).toBeLessThanOrEqual(10);
});

it('keeps People, live delivery and replay scoped after project, PA and owner changes', async () => {
  const {db, ctx, agent, get, app} = setup();
  const gateway = new Gateway(ctx);
  const peer = ctx.identity.user('u2')!;
  const alerts = new Map<string, any[]>();
  function connect(userId: string, sessionId: string) {
    const events: any[] = [];
    alerts.set(sessionId, events);
    const socket = {readyState:1, send:(s:string) => events.push(JSON.parse(s)), close:vi.fn()};
    const browser = {userId, sessionId, cursor:0, ready:true, socket:socket as never};
    gateway.browsers.add(browser);
    return browser;
  }
  connect('u1','owner');
  const reader = connect('u2','peer');
  connect('u2','revoked');
  gateway.validBrowserSessionIds = () => new Set(['owner', 'peer']);
  agent('private','company:default','o1','owner_only');
  agent('project','company:default','o1');
  agent('pa','company:default','o1');
  agent('stale','company:default','o1');
  db.exec(`UPDATE agent_profiles SET collaboration_scope='project' WHERE agent_id='project';
    UPDATE agent_profiles SET is_stale=1 WHERE agent_id='stale';
    INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2'),('chat','project');
    INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at)
      VALUES('binding','o1','u1','pa','n',1,'pa-chat','PA','key','active','now');
    INSERT INTO agent_health(agent_id,state,detail,updated_at) SELECT agent_id,'degraded','owner diagnostic','now' FROM agent_profiles;`);
  const names = () => peoplePage(db, peer, {}).items.flatMap((p:any) => p.agents.map((a:any) => a.agent_id)).sort();
  const statuses = (sessionId:string) => alerts.get(sessionId)!.filter(e => e.event_type === 'agent.status_changed');
  const ids = (sessionId:string) => statuses(sessionId).map(e => e.data.agent_id).sort();
  const publish = () => {
    for (const id of ['a','private','project','pa','stale']) gateway.publishAgentHealth(id,'n',{state:'degraded',detail:'owner diagnostic'});
  };
  expect(names()).toEqual(['a','pa','project']);
  const mine = (await get('/im/v1/people')).json().items.find((p:any) => p.person.user_id === 'u1');
  db.exec(`UPDATE users SET signature='Human' WHERE id='u1';
    INSERT INTO agent_signatures(agent_id,owner_id,mode,signature,status,generation)
      SELECT agent_id,owner_id,'manual','Public '||agent_id,'ready','gen' FROM agent_profiles`);
  const profile = () => app.inject({url:'/im/v1/people/u1',headers:{'x-user':'u2'}});
  const peerView = (await profile()).json();
  expect(peerView.person).toMatchObject({signature:'Human',user_id:'u1'});
  expect(peerView.agents.map((a:any)=>a.agent_id)).toEqual(['a','pa','project']);
  expect(peerView.agents[0]).toMatchObject({owner_user_id:'u1',signature:'Public a'});
  expect(peerView.agents[1]).not.toHaveProperty('signature');
  expect(JSON.stringify(peerView)).not.toContain('owner diagnostic');
  expect((await get('/im/v1/people/u1')).json().agents.map((a:any)=>a.agent_id)).toEqual(['a','pa']);
  expect((await get('/im/v1/people/a1')).statusCode).toBe(404);
  expect((await get('/im/v1/people/o1')).statusCode).toBe(404);
  expect((await get('/im/v1/people')).body).not.toContain('signature');
  expect(mine.agents.map((a:any)=>a.agent_id)).toEqual(['a','pa']);
  expect(mine.agents.find((a:any) => a.agent_id === 'pa')).toMatchObject({role:'personal'});
  publish();
  expect(ids('owner')).toEqual(['a','pa','private','project']);
  expect(ids('peer')).toEqual(names());
  expect(ids('revoked')).toEqual([]);
  expect(statuses('owner')[0].data.health.detail).toBe('owner diagnostic');
  expect(JSON.stringify(statuses('peer'))).not.toContain('owner diagnostic');
  alerts.get('peer')!.length = 0;
  gateway.replay(reader, 0);
  expect(ids('peer')).toEqual(names());
  expect(JSON.stringify(statuses('peer'))).not.toContain('owner diagnostic');

  db.exec("UPDATE conversations SET dissolved_at='now' WHERE id='chat'; UPDATE personal_agent_bindings SET status='pending'");
  expect(names()).toEqual(['a']);
  expect((await profile()).json().agents.map((a:any)=>a.agent_id)).toEqual(['a']);
  alerts.get('peer')!.length = 0;
  publish();
  expect(ids('peer')).toEqual(['a']);
  db.exec("UPDATE users SET membership_status='suspended' WHERE id='u1'");
  expect(names()).toEqual([]);
  expect((await profile()).statusCode).toBe(404);
  alerts.get('peer')!.length = 0;
  gateway.replay(reader, 0);
  publish();
  expect(ids('peer')).toEqual([]);
});

it('publishes a whole node going offline with one batch of visibility checks', () => {
  const {ctx, agent} = setup();
  const gateway = new Gateway(ctx);
  const connection = {node_id:'n', owner_id:'o1'} as never;
  gateway.nodes.set('n', connection);
  for (let i=0; i<50; i++) agent('node-helper-'+i, 'company:default', 'o1');
  const frames: any[] = [];
  gateway.browsers.add({userId:'u2',sessionId:'reader',ready:true,cursor:0,
    socket:{readyState:1,send:(s:string)=>frames.push(JSON.parse(s))} as never});
  gateway.validBrowserSessionIds = ids => new Set(ids);
  const reads = readsDuring(() => gateway.disconnect(connection));
  expect(frames).toHaveLength(51);
  expect(frames.every(f => f.event_type === 'agent.status_changed' && f.data.status === 'offline')).toBe(true);
  expect(reads.length).toBeLessThanOrEqual(10);
});

it('edits a single-line signature without changing account defaults or disclosing it in profile events', async () => {
  const {app,ctx,db,get} = setup();
  registerIdentityRoutes(app,ctx);
  db.exec("UPDATE users SET default_entry_node_id='n',avatar_version='v1' WHERE id='u1'");
  ctx.gateway.browsers.add({userId:'u2',ready:true} as never);
  const broadcast = vi.fn();
  ctx.gateway.broadcast = broadcast;
  const patch = (signature?:unknown) => app.inject({method:'PATCH',url:'/im/v1/me',payload:{display_name:'Alice',signature}});
  const signature = '🌲'.repeat(80);
  expect((await patch('  '+signature+'  ')).json()).toMatchObject({signature,avatar_version:'v1'});
  expect(db.prepare("SELECT default_entry_node_id FROM users WHERE id='u1'").get()).toMatchObject({default_entry_node_id:'n'});
  const frames = broadcast.mock.calls.map(([,event]) => event);
  expect(frames.find(event=>event.event_type==='contacts.changed').contact_delta.upserts).toContainEqual(expect.objectContaining({user_id:'u1',signature}));
  expect(frames.find(event=>event.event_type==='user.profile_updated').data).not.toHaveProperty('signature');
  for (const invalid of [signature+'a','a\nb','a\rb','a\u2028b','a\u2029b',null,42]) {
    expect((await patch(invalid)).statusCode).toBe(422);
  }
  expect((await patch()).json().signature).toBe(signature);
  expect((await get('/im/v1/me')).json().signature).toBe(signature);
  expect((await get('/im/v1/contacts/u1')).json().signature).toBe(signature);
  broadcast.mockClear();
  expect((await patch('  ')).json()).not.toHaveProperty('signature');
  expect(broadcast.mock.calls[0]![1].contact_delta.upserts[0]).not.toHaveProperty('signature');
  expect((await get('/im/v1/people/u1')).json().person).not.toHaveProperty('signature');
});

it('reads contact health once per candidate batch and keeps diagnostics owner-only', async () => {
  const {db, agent, get} = setup();
  for (let i = 0; i < 60; i++) agent('peer' + i);
  db.exec(`INSERT INTO agent_health(agent_id,state,detail,updated_at)
    SELECT agent_id,'degraded','diagnostic-'||agent_id,'now' FROM agent_profiles`);
  const gets = vi.spyOn(StatementSync.prototype, 'get');
  const lists = vi.spyOn(StatementSync.prototype, 'all');
  try {
    const first = (await get('/im/v1/contacts?kind=agent')).json();
    expect(first.items).toHaveLength(50);
    expect(first.items[0]).toMatchObject({agent_id:'a',health:{state:'degraded',detail:'diagnostic-a'}});
    expect(first.items[1].health.state).toBe('degraded');
    expect(JSON.stringify(first.items)).not.toContain('diagnostic-peer');
    const reads = [...gets.mock.contexts, ...lists.mock.contexts];
    expect(reads.filter(stmt => /\bagent_health\b/.test(stmt.sourceSQL)).length).toBeLessThanOrEqual(1);
  } finally {
    gets.mockRestore();
    lists.mockRestore();
  }
});
