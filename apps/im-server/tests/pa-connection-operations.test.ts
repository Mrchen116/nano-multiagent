import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { personalFixture } from './personal-fixture.js';
import { connectFixtureGateway } from './control-fixture.js';
import { ChannelService } from '../src/channels.js';
import { EventDeliveryLoop } from '../src/event-delivery.js';
import { EventSourceService } from '../src/event-sources.js';
import { NodeUpdates } from '../src/node-updates.js';
import { PaOperations } from '../src/pa-operations.js';

function setup() {
  const f = personalFixture();
  const {ctx, db} = f;
  connectFixtureGateway(f);
  db.prepare("UPDATE agent_profiles SET work_mode='global',tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","node_management"]');
  const owner = ctx.messaging.insertMessage('chat','u1','user','Reconnect my channel and pause the listener',[],'connection','completed');
  const events = new EventSourceService(ctx, new EventDeliveryLoop(ctx));
  Object.assign(ctx, { eventSources: events });
  const service = new PaOperations(f.service);
  const sent: any[] = [];
  ctx.gateway.send = (_, frame) => { sent.push(frame); return true; };
  ctx.gateway.isOnline = node => ctx.gateway.nodes.has(node);
  const invoke = (values: object) => f.service.handle(f.principal, 'pa.operation', { ...f.args, ...values });
  const request = (operation: string, args: object, request_key = operation) =>
    invoke({ action: 'request', operation, args, source_message_id: owner.id, request_key });
  const query = (operation: string, args: object) => invoke({ action: 'query', operation, args });
  const status = (operation_ref: string) => invoke({ action: 'status', operation_ref });
  const approve = (card: any) => service.decide(ctx.identity.user('u1')!, card.operation_ref, { revision: card.revision, decision: 'confirm' });
  return { ...f, events, sent, request, query, status, approve };
}

it('pauses only the named source and checks the runtime report, including an offline node', async () => {
  const f = setup();
  const config = JSON.stringify({ command: 'listener', args: ['private-arg'] });
  f.db.prepare("INSERT INTO agent_event_sources(source_id,owner_id,agent_id,node_id,source_type,display_name,enabled,config_json,created_at,updated_at) VALUES('src','o1','a','n','local_plugin','Orders',1,?,datetime('now'),datetime('now'))").run(config);
  const args = { agent_id: 'a', source_id: 'src', expected_revision: 1 };
  expect(JSON.stringify(await f.query('events.list', { agent_id: 'a' }))).not.toContain('private-arg');
  for (const changes of [{enabled: true}, {config: {}}, {source_type: 'gmail'}, {expected_revision: 2}]) {
    await expect(f.request('events.pause', { ...args, ...changes })).rejects.toBeDefined();
  }
  f.ctx.gateway.nodes.delete('n');
  const paused = await f.request('events.pause', args);
  expect(paused.status).toBe('unknown');
  expect(paused.impact).toContain('漏收');
  expect(f.db.prepare("SELECT enabled,config_json,source_revision FROM agent_event_sources").get()).toEqual({ enabled: 0, config_json: config, source_revision: 2 });
  expect((await f.status(paused.operation_ref)).status).toBe('unknown');
  connectFixtureGateway(f);
  f.events.recordStatus('n', { source_id: 'src', agent_id: 'a', observed_revision: 2, status_sequence: 1,
    runtime_incarnation: 'node-receipt', runtime_state: 'disabled', node_id: 'n' } as any);
  expect((await f.status(paused.operation_ref)).status).toBe('completed');
});

it('reconnects only the original account and waits for a fresh runtime login without transmitting a secret or test message', async () => {
  const f = setup();
  f.db.prepare(`INSERT INTO agent_channels VALUES('chan','o1','a','n','wechat',1,?,'fingerprint',1,'{}',?,'k',1,3,datetime('now'),datetime('now'))`)
    .run(JSON.stringify({bot_id:'wx-1234',owner_user_id:'wx-private-owner',base_url:'https://localhost'}), '{"private":"sensitive"}');
  const service = new ChannelService(f.db, f.ctx);
  const report = (runtime_incarnation: string) => service.recordStatus({node_id:'n',channel_id:'chan',channel_revision:3,
    runtime_incarnation, instance_started:true,status_sequence:1,connection_state:'connected',status_message:'private diagnostic'});
  report('before');
  const args = { agent_id: 'a', channel_id: 'chan', expected_revision: 3 };
  const list = await f.query('channels.list', { agent_id: 'a' });
  expect(JSON.stringify(list)).not.toMatch(/sensitive|private diagnostic|wx-private-owner/);
  await expect(f.request('channels.reconnect', { ...args, enabled: true })).rejects.toBeDefined();
  await expect(f.request('channels.reconnect', { ...args, expected_revision: 1 })).rejects.toBeDefined();
  const queued = await f.request('channels.reconnect', args);
  expect(queued.status).toBe('unknown');
  expect((await f.status(queued.operation_ref)).status).toBe('unknown');
  expect(f.sent).toEqual([{type:'channel.reconnect',payload:{channel_id:'chan',channel_revision:3}}]);
  report('after');
  expect((await f.status(queued.operation_ref)).status).toBe('completed');
  expect((await f.request('channels.reconnect', args)).status).toBe('completed');
  expect(f.sent).toHaveLength(1);
  const remove = await f.request('channels.remove', args);
  expect(remove.status).toBe('pending');
  expect(f.db.prepare('SELECT channel_revision FROM agent_channels').get()).toMatchObject({channel_revision:3});
  f.db.prepare('UPDATE agent_channels SET channel_revision=4').run();
  expect((await f.approve(remove)).status).toBe('stale');
});

it('pins a managed upgrade to the owner-approved release and distinguishes requesting cancellation from completion', async () => {
  const f = setup();
  const dir = mkdtempSync(join(tmpdir(),'pa-update-'));
  try {
    const target = {version:'1.2.3',source_commit:'a'.repeat(40),sha256:'b'.repeat(64),package:'nano-node.tgz',
      node_major:24,pnpm_version:'11.7.0',updater_protocol:1,data_epoch:1,
      download_url:'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz'};
    writeFileSync(join(dir,'manifest.json'), JSON.stringify(target));
    const id = {node_id:'n',owner_id:'o1',node_epoch:1};
    const updates = f.ctx.updates = new NodeUpdates(f.ctx,dir);
    updates.register(id,{kind:'managed',version:'1.2.2',source_commit:'c'.repeat(40),sha256:'d'.repeat(64),updater_protocol:1,data_epoch:1});
    const query = () => f.query('node.update_status', { node_id: 'n' });
    expect(await query()).toMatchObject({ available: true, target_version: '1.2.3' });
    const pending = await f.request('node.update', { node_id: 'n', version:'1.2.3' });
    expect(pending.status).toBe('pending');
    expect(updates.view(id).operation).toBeNull();
    await f.approve(pending);
    const op = updates.view(id).operation!;
    expect(op.state).toBe('requested');
    const cancel = await f.request('node.cancel_update', { node_id: 'n', operation_id: op.id });
    expect(cancel.status).toBe('pending');
    expect(updates.view(id).operation!.cancel_requested).toBe(false);
    expect((await f.approve(cancel)).status).toBe('unknown');
    expect(updates.view(id).operation!.cancel_requested).toBe(true);
    updates.report(id, {operation_id:op.id,action:'terminal',state:'cancelled',resumed:true});
    expect((await f.status(cancel.operation_ref)).status).toBe('completed');
    expect((await f.status(pending.operation_ref)).status).toBe('failed');
    const delegated=updates.view(id).operation!;
    const manual=setup();
    const human=manual.ctx.updates=new NodeUpdates(manual.ctx,dir);
    human.register(id,{kind:'managed',version:'1.2.2',source_commit:'c'.repeat(40),sha256:'d'.repeat(64),updater_protocol:1,data_epoch:1});
    const request=human.begin('n','o1',{request_id:'manual',version:target.version,sha256:target.sha256});
    expect(request.state).toBe('requested');
    expect(human.cancel('n','o1',request.id).cancel_requested).toBe(true);
    human.report(id,{operation_id:request.id,action:'terminal',state:'cancelled',resumed:true});
    const projection=({id,request_id,updated_at,...business}:typeof delegated)=>business;
    expect(projection(delegated)).toEqual(projection(human.view(id).operation!));
  } finally { rmSync(dir, { recursive:true, force:true }); }
});

it('requires a card for changing node delivery or paid verification, withholds tickets and blocks restarting the active PA', async () => {
  const f=setup();
  let count=0;
  f.ctx.gateway.request = async (_node,method) => {
    expect(method).toBe('node.runtime.verify');
    count++;
    return { status:'verified',ticket:'private-ticket' };
  };
  await expect(f.request('node.configure',{node_id:'n',relay_enabled:false,alias:'extra'})).rejects.toBeDefined();
  const node = () => f.db.prepare("SELECT reporting_enabled FROM nodes WHERE node_id='n'").get();
  const change=await f.request('node.configure',{node_id:'n',reporting_enabled:false});
  expect(change.status).toBe('pending');
  expect(node()).toEqual({reporting_enabled:1});
  expect((await f.approve(change)).status).toBe('completed');
  expect(node()).toEqual({reporting_enabled:0});
  const test=await f.request('node.verify_runtime',{node_id:'n',main_runtime:'dsh',default_model:'test'});
  expect(count).toBe(0);
  expect((await f.approve(test)).status).toBe('completed');
  const result=await f.status(test.operation_ref);
  expect(count).toBe(1);
  expect(JSON.stringify(result)).not.toContain('private-ticket');
  expect(result.result.verification).toBe('verified');
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
  await expect(f.request('agent.restart',{agent_id:'a'})).rejects.toMatchObject({statusCode:403});
  await expect(f.query('node.update_status',{node_id:'n'})).rejects.toMatchObject({statusCode:403});
});

it('requires a protected owner login instead of changing the identity or echoing WeChat credentials', async () => {
  const f=setup();
  await expect(f.request('channels.connect',{agent_id:'a',provider:'wechat',bot_token:'forbidden'})).rejects.toBeDefined();
  const card=await f.request('channels.connect',{agent_id:'a',provider:'wechat'});
  expect(card.status).toBe('needs_owner');
  await expect(f.approve(card)).rejects.toMatchObject({statusCode:409});
  expect((await f.status(card.operation_ref)).result.settings_url).toContain('view=channels');
  f.db.prepare(`INSERT INTO agent_channels VALUES('chan','o1','a','n','wechat',1,?,'fingerprint',1,'{}',?,'k',1,3,datetime('now'),datetime('now'))`)
    .run(JSON.stringify({bot_id:'wx-1234',owner_user_id:'wx-private-owner',base_url:'https://localhost'}), '{"private":"sensitive"}');
  const service=new ChannelService(f.db,f.ctx);
  const report = (state:string, code:string, seq:number) => service.recordStatus({node_id:'n',channel_id:'chan',channel_revision:3,
    runtime_incarnation:'runtime',instance_started:seq===1,status_sequence:seq,connection_state:state,status_code:code});
  report('connected','connected',1);
  expect((await f.status(card.operation_ref)).status).toBe('completed');
  report('failed','wechat_token_revoked',2);
  const expired=await f.request('channels.reconnect',{agent_id:'a',channel_id:'chan',expected_revision:3});
  expect(expired.status).toBe('needs_owner');
  expect(f.sent.map(x=>x.type)).not.toContain('channel.reconnect');
  f.db.prepare("UPDATE agent_channels SET provider_identity_fingerprint='other',channel_revision=4").run();
  expect((await f.status(expired.operation_ref)).status).toBe('stale');
});

it('keeps Gmail OAuth with the owner and checks the fresh grant and runtime report on the same source', async () => {
  const f=setup();
  f.db.prepare("INSERT INTO agent_event_sources(source_id,owner_id,agent_id,node_id,source_type,display_name,enabled,config_json,created_at,updated_at) VALUES('gmail','o1','a','n','gmail','Mail',1,'{}',datetime('now'),datetime('now'))").run();
  const args={agent_id:'a',source_id:'gmail',expected_revision:1};
  const card=await f.request('events.authorize',args);
  expect(card.status).toBe('needs_owner');
  await expect(f.approve(card)).rejects.toMatchObject({statusCode:409});
  const pending=await f.status(card.operation_ref);
  expect(pending.result.settings_url).toContain('?view=events&source_id=gmail');
  expect(JSON.stringify(pending)).not.toContain('oauth_token');
  f.db.prepare("UPDATE agent_event_sources SET source_revision=2,secret_revision=1,secret_envelope_json=? WHERE source_id='gmail'").run('{"oauth_token":"secret"}');
  expect((await f.status(card.operation_ref)).status).toBe('needs_owner');
  f.events.recordStatus('n',{source_id:'gmail',agent_id:'a',observed_revision:2,runtime_incarnation:'mail',status_sequence:1,runtime_state:'running'});
  const done=await f.status(card.operation_ref);
  expect(done.status).toBe('completed');
  expect(JSON.stringify(done)).not.toContain('secret');
});

it('requires owner approval before resuming a paused listener and ignores old runtime state', async () => {
  const f=setup();
  f.db.prepare("INSERT INTO agent_event_sources(source_id,owner_id,agent_id,node_id,source_type,display_name,enabled,config_json,created_at,updated_at) VALUES('src','o1','a','n','local_plugin','Orders',0,?,datetime('now'),datetime('now'))").run(JSON.stringify({command:'node',args:['./orders.mjs']}));
  const args={agent_id:'a',source_id:'src',expected_revision:1};
  await expect(f.request('events.enable',{...args,command:'unexpected'})).rejects.toBeDefined();
  const card=await f.request('events.enable',args);
  expect(card.status).toBe('pending');
  expect(f.db.prepare('SELECT enabled FROM agent_event_sources').get()).toEqual({enabled:0});
  expect((await f.approve(card)).status).toBe('unknown');
  expect(f.db.prepare('SELECT enabled FROM agent_event_sources').get()).toEqual({enabled:1});
  f.events.recordStatus('n',{source_id:'src',agent_id:'a',observed_revision:2,runtime_incarnation:'new',status_sequence:1,runtime_state:'running'});
  expect((await f.status(card.operation_ref)).status).toBe('completed');
});

it('keeps webhook token rotation in the authenticated settings flow and observes the result without exposing any token', async () => {
  const f=setup();
  const profile=f.events.authorizeAgent(f.ctx.identity.user('u1')!,'a',true);
  const created=f.events.create(profile,{source_type:'webhook',display_name:'Hooks',config:{}});
  const args={agent_id:'a',source_id:created.source.source_id,expected_revision:1};
  const pending=await f.request('events.rotate',args);
  expect(pending.status).toBe('needs_owner');
  const before=await f.status(pending.operation_ref);
  expect(before.status).toBe('needs_owner');
  const rotated=f.events.rotateWebhookToken(profile,args.source_id);
  const updated=new PaOperations(f.service).view(f.ctx.identity.user('u1')!,pending.operation_ref);
  expect(updated).toMatchObject({status:'completed',actions:[],expires_at:null});
  expect(updated.settings_url).toBeUndefined();
  const done=await f.status(pending.operation_ref);
  expect(done.status).toBe('completed');
  const visible=JSON.stringify([before,done,await f.query('events.list',{agent_id:'a'})]);
  expect(visible).not.toContain(created.webhook_token);
  expect(visible).not.toContain(rotated.webhook_token);
  expect(visible).not.toContain(rotated.source.webhook_token_preview);
});

it('reads an owned agent schedule and removes only the explicitly requested job through the original node command',async()=>{
 const f=setup();
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
 const jobs=[{id:'daily',name:'daily',status:'active',instruction:'daily report',internal:'private'},{id:'weekly',status:'paused'}];
 const calls:any[]=[];
 f.ctx.gateway.request=async(_node,type,args)=>{
   if(type==='node.cron.jobs.request')return {jobs};
   if(type==='node.cron.delete.request'){calls.push(args);return {deleted:true};}
   throw new Error(type);
 };
 const result=await f.query('agent.schedules',{agent_id:'a'});
 expect(result.data).toHaveLength(2);
 expect(JSON.stringify(result)).not.toContain('private');
 await expect(f.request('agent.remove_schedule',{agent_id:'a',job_id:'missing'})).rejects.toBeDefined();
 expect(calls).toHaveLength(0);
 const receipt=await f.request('agent.remove_schedule',{agent_id:'a',job_id:'daily'});
 expect(receipt.status).toBe('completed');
 expect(calls).toMatchObject([{agent_id:'a',job_id:'daily',actor_user_id:'u1'}]);
});

it('binds a plugin approval to the displayed version and prevents a PA from extending itself',async()=>{
 const f=setup();
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
 f.db.exec("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,created_at,updated_at) VALUES('other','o1','n','B','[]','/other','global','1','1')");
 let version='1',writes=0;
 f.ctx.gateway.request=async(_node,_type,args)=>{
   if(args.action!=='list_bundles')writes++;
   return {plugins:{entries:[{name:'docs',version,enabled:false,removable:true}]}};
 };
 const args={agent_id:'other',action:'set_bundle',target:'docs',enabled:true};
 await expect(f.request('agent.plugin',{...args,agent_id:'a'})).rejects.toBeDefined();
 const planned=await f.request('agent.plugin',args);
 expect(planned.status).toBe('pending');
 version='2';
 expect((await f.approve(planned)).status).toBe('stale');
 expect(writes).toBe(0);
});

it('waits for owner renewal and a new connected report on the original channel identity',async()=>{
  const f=setup(),service=new ChannelService(f.db,f.ctx);
  f.db.prepare(`INSERT INTO agent_channels VALUES('chan','o1','a','n','wechat',1,?,'same',1,'{}',?,'k',1,3,datetime('now'),datetime('now'))`)
    .run(JSON.stringify({bot_id:'wx-1234',owner_user_id:'wx-private-owner',base_url:'https://localhost'}),'{"private":"sensitive"}');
  const report=(rev:number)=>service.recordStatus({node_id:'n',channel_id:'chan',channel_revision:rev,
    runtime_incarnation:'bound-'+rev,instance_started:true,status_sequence:1,
    connection_state:rev===3?'failed':'connected',status_code:rev===3?'wechat_token_revoked':'connected'});
  report(3);
  const card=await f.request('channels.authorize',{agent_id:'a',channel_id:'chan',expected_revision:3});
  expect(card.status).toBe('needs_owner');
  await expect(f.approve(card)).rejects.toMatchObject({statusCode:409});
  expect((await f.status(card.operation_ref)).status).toBe('needs_owner');
  f.db.exec('UPDATE agent_channels SET credential_revision=2,channel_revision=4');
  expect((await f.status(card.operation_ref)).status).toBe('needs_owner');
  report(4);
  const receipt=await f.status(card.operation_ref);
  expect(receipt.status).toBe('completed');
  expect(JSON.stringify([card,receipt])).not.toMatch(/sensitive|wx-private-owner/);
  expect(f.sent).toEqual([]);
});

it.each(['cancel','expire'])('provides only a time-limited settings handoff for a new channel: %s',async end=>{
  const f=setup(),ops=new PaOperations(f.service),user=f.ctx.identity.user('u1')!;
  const op=await f.request('channels.connect',{agent_id:'a',provider:'wechat'});
  const card=ops.view(user,op.operation_ref);
  expect(card).toMatchObject({status:'needs_owner',actions:['cancel'],settings_url:'/settings/agents/a?view=channels'});
  expect(Date.parse(card.expires_at!)).toBeGreaterThan(Date.now());
  if(end==='cancel')await ops.decide(user,op.operation_ref,{revision:card.revision,decision:'cancel'});
  else f.db.exec('UPDATE pa_delegated_operations SET expires_at=1');
  const done=ops.view(user,op.operation_ref);
  expect(done).toMatchObject({status:end==='cancel'?'cancelled':'expired',actions:[]});
  expect(done.settings_url).toBeUndefined();
  expect((await f.status(op.operation_ref)).result).toEqual(expect.objectContaining({status:done.status}));
  expect(f.db.prepare('SELECT 1 FROM agent_channels').get()).toBeUndefined();
  expect(f.sent).toEqual([]);
});

it('retires an owner handoff when the selected assistant disappears before settings open',async()=>{
  const f=setup(),ops=new PaOperations(f.service),user=f.ctx.identity.user('u1')!;
  f.db.exec("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES('helper','o1','n','Helper','global',datetime('now'),datetime('now'))");
  const card=await f.request('channels.connect',{agent_id:'helper',provider:'wechat'});
  f.db.exec("UPDATE agent_profiles SET is_stale=1 WHERE agent_id='helper'");
  const stale=ops.view(user,card.operation_ref);
  expect(stale).toMatchObject({status:'stale',actions:[],expires_at:null,details:[]});
  expect(stale.settings_url).toBeUndefined();
  expect((await f.status(card.operation_ref)).status).toBe('stale');
  expect(f.sent).toEqual([]);
});

it('includes the same active task count as the human capability usage view',async()=>{
  const f=setup();
  f.db.exec(`UPDATE agent_profiles SET tool_allowlist_json='["crewden","agent_management"]' WHERE agent_id='a'`);
  f.ctx.gateway.request=async()=>({usage:{checked_at:'now',active_schedules:2,busy:[]}});
  expect(await f.query('agent.capability_usage',{agent_id:'a'})).toMatchObject({active_tasks:0,active_schedules:2,busy:[]});
});
