import {createHash} from 'node:crypto';
import {mkdirSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import sharp from 'sharp';
import {expect,it,vi} from 'vitest';
import {PaOperations} from '../src/pa-operations.js';
import {personalFixture} from './personal-fixture.js';
import {temporaryDirectory} from './server-fixture.js';

function fixture() {
  const f=personalFixture();
  const {ctx,db}=f;
  const dir=temporaryDirectory('pa-account-');
  ctx.dbPath=join(dir,'im.db');
  for (const sub of ['user-avatars','message-images']) mkdirSync(join(dir,sub));
  db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden"]');
  db.prepare("UPDATE users SET password_hash='fixture-auth' WHERE id IN ('u1','u2')").run();
  const owner=ctx.identity.user('u1')!;
  const ops=new PaOperations(f.service);
  const msg=ctx.messaging.insertMessage('chat','u1','user','Update my account');
  const call=(args:Record<string,unknown>)=>f.service.handle(f.principal,'pa.operation',{...f.args,...args});
  let i=0;
  const ask=(operation:string,args={})=>call({operation,args,source_message_id:msg.id,action:'request',request_key:'profile-'+(++i)});
  const read=(operation:string,args={})=>call({operation,args,action:'query'});
  const decide=(ref:string,decision:'confirm'|'cancel'='confirm')=>ops.decide(owner,ref,{revision:1,decision});
  return {...f,dir,owner,ops,ask,read,decide};
}

it('limits profile access to the owner and preserves unmentioned fields',async()=>{
  const f=fixture();
  const original=await f.read('account.profile');
  expect(original).toMatchObject({username:'alice'});
  expect(original).not.toHaveProperty('password_hash');
  expect(original).not.toHaveProperty('email');
  await expect(f.read('account.profile',{display_name:'hack'})).rejects.toBeDefined();
  await expect(f.ask('account.update',{password:'hack'})).rejects.toBeDefined();
  await expect(f.ask('account.update',{default_entry_node_id:'foreign',display_name:'wrong'})).rejects.toBeDefined();
  await expect(f.ask('account.update',{signature:'one\ntwo'})).rejects.toBeDefined();
  const first=await f.ask('account.update',{signature:'产品',locale:'zh',default_entry_node_id:'n'});
  expect(first.status).toBe('completed');
  expect((await f.read('account.profile')).display_name).toBe(original.display_name);
  expect((await f.ask('account.update',{display_name:'小林'})).status).toBe('completed');
  expect(await f.read('account.profile')).toMatchObject({display_name:'小林',locale:'zh',signature:'产品',default_entry_node_id:'n'});
  await f.ask('account.update',{signature:'',default_entry_node_id:null});
  expect(f.ctx.identity.get("SELECT signature,default_entry_node_id FROM users WHERE id='u1'"))
    .toEqual({signature:null,default_entry_node_id:null});
  expect((await f.read('account.profile')).default_entry_node_id).toBe('n');
});

it('binds policy changes to a snapshot and current administrator eligibility',async()=>{
  const f=fixture();
  const before=await f.read('account.policies');
  const proposal=await f.ask('account.update_policies',{retention_days:45});
  expect(proposal.status).toBe('pending');
  expect(f.ops.view(f.owner,proposal.operation_ref).details).toEqual([{label:'保留天数',value:`${before.retention_days} → 45`}]);
  expect(await f.read('account.policies')).toEqual(before);
  f.db.prepare('UPDATE settings_policies SET max_turn_per_run=999').run();
  expect((await f.decide(proposal.operation_ref)).status).toBe('stale');
  const next=await f.ask('account.update_policies',{retention_days:60});
  expect((await f.decide(next.operation_ref)).status).toBe('completed');
  expect(await f.read('account.policies')).toMatchObject({max_turn_per_run:999,retention_days:60});
  f.db.prepare("UPDATE users SET is_company_admin=0 WHERE id='u1'").run();
  await expect(f.ask('account.update_policies',{retention_days:1})).rejects.toBeDefined();
  expect(await f.read('account.policies')).toMatchObject({retention_days:60});
});

it('only commits the chosen, still accessible image after owner confirmation, including removal',async()=>{
  const f=fixture();
  const bytes=await sharp({create:{width:40,height:32,channels:3,background:'red'}}).png().toBuffer();
  const dir=join(f.dir,'user-avatars');
  f.db.prepare("INSERT INTO message_images VALUES('pic','peer','upload',?,'image/png','head.png',?,'localpic')")
    .run(createHash('sha256').update(bytes).digest('hex'),bytes.length);
  writeFileSync(join(f.dir,'message-images','localpic'),bytes);
  const pick=f.ctx.messaging.insertMessage('peer','u1','user','这张图',[{url:'/im/v1/conversations/peer/attachments/pic',file_name:'head.png',content_type:'image/png'}]);
  const args={conversation_id:'peer',message_id:pick.id,attachment_index:0};
  await expect(f.ask('account.set_avatar',{...args,attachment_index:1})).rejects.toBeDefined();
  await expect(f.ask('account.set_avatar',{...args,local_path:'not-a-path'})).rejects.toBeDefined();
  const denied=await f.ask('account.set_avatar',args);
  expect(denied.status).toBe('pending');
  expect(readdirSync(dir)).toHaveLength(0);
  f.db.prepare("UPDATE pa_policies SET excluded_json='[\"peer\"]'").run();
  expect((await f.decide(denied.operation_ref)).status).toBe('stale');
  expect(readdirSync(dir)).toHaveLength(0);
  f.db.prepare("UPDATE pa_policies SET excluded_json='[]'").run();
  const ask=f.ctx.messaging.insertMessage('chat','u1','user','Use that picture');
  const pending=await f.service.handle(f.principal,'pa.operation',{...f.args,action:'request',operation:'account.set_avatar',args,request_key:'owner-set',source_message_id:ask.id});
  expect((await f.decide(pending.operation_ref)).status).toBe('completed');
  const metadata=await sharp(join(dir,readdirSync(dir)[0]!)).metadata();
  expect(metadata).toMatchObject({format:'webp',width:256,height:256});
  const clear=await f.ask('account.clear_avatar');
  expect(clear.status).toBe('pending');
  expect(readdirSync(dir)).toHaveLength(1);
  await f.decide(clear.operation_ref);
  expect(readdirSync(dir)).toHaveLength(0);
  expect(f.ctx.identity.user('u1')!.avatar_version).toBeNull();
});

it('only requeues a confirmed failure once, reports pending and reads the actual retry status',async()=>{
  const f=fixture();
  const {db,ctx}=f;
  const original=ctx.messaging.insertMessage('chat','u1','user','帮我整理资料');
  const notice=ctx.messaging.insertMessage('chat','a1','system','未能完成处理',[],null,'completed',{system_notice:{
    kind:'agent_processing_failed',agent_id:'a',agent_display_name:'Agent',source_message_id:original.id,relay_task_id:'failed',
    failure_category:'network_error',retry_state:'failed',retry_count:0,failed_at:'now',detail:'private failure detail',
  }});
  db.prepare("INSERT INTO relay_tasks VALUES('failed',?,'chat','n','{}','initial','failed','failed',NULL,'now','now')").run(original.id);
  db.prepare("INSERT INTO agent_failure_notices VALUES('failed',?,'chat',?,'a','',NULL,1,0,NULL,'now','now')").run(notice.id,original.id);
  const deliver=vi.spyOn(ctx.messaging,'deliverRelays').mockReturnValue(true);
  const args={conversation_id:'chat',notice_message_id:notice.id};
  await expect(f.ask('message.retry',{...args,notice_message_id:original.id})).rejects.toBeDefined();
  const pending=await f.ask('message.retry',args);
  expect(pending.status).toBe('pending');
  expect(JSON.stringify(pending)).not.toContain('private failure detail');
  expect(deliver).not.toHaveBeenCalled();
  const result=await f.decide(pending.operation_ref);
  expect(result.status).toBe('unknown');
  expect(deliver).toHaveBeenCalledTimes(1);
  await expect(f.decide(pending.operation_ref)).rejects.toBeDefined();
  expect(await f.read('message.retry_status',args)).toMatchObject({status:'unknown',retry_count:1});
  db.prepare("UPDATE messages SET system_notice_json=json_set(system_notice_json,'$.retry_state','recovered') WHERE id=?").run(notice.id);
  expect(await f.read('message.retry_status',args)).toMatchObject({status:'completed'});
  expect(f.ops.view(f.owner,pending.operation_ref).status).toBe('completed');
  const receipt=await f.service.handle(f.principal,'pa.operation',{...f.args,action:'status',operation_ref:pending.operation_ref});
  expect(receipt.status).toBe('completed');
  expect(f.ops.view(f.owner,pending.operation_ref)).toMatchObject({status:'completed',actions:[]});
  await expect(f.read('message.retry_status',{...args,retry_count:2})).rejects.toBeDefined();
  db.prepare("UPDATE pa_policies SET excluded_json='[\"chat\"]'").run();
  await expect(f.read('message.retry_status',args)).rejects.toBeDefined();
  await expect(f.ask('message.retry',{...args,notice_message_id:notice.id,another:true})).rejects.toBeDefined();
});
