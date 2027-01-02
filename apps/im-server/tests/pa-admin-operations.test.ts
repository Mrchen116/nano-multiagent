import {changeMember} from '../src/team-administration.js';
import {Usage} from '../src/usage.js';
import {expect,it,vi} from 'vitest';
import {PaOperations} from '../src/pa-operations.js';
import {personalFixture} from './personal-fixture.js';

function fixture() {
  const f = personalFixture();
  const {db,ctx} = f;
  db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden"]');
  db.prepare("UPDATE users SET password_hash='test-sign-in' WHERE id IN ('u1','u2')").run();
  ctx.publicUrl = 'https://im.example.test';
  const operations = new PaOperations(f.service);
  const owner = ctx.identity.user('u1')!;
  const msg = ctx.messaging.insertMessage('chat','u1','user','Manage the team',[],'manage','completed');
  const call = (args:Record<string,unknown>) => f.service.handle(f.principal,'pa.operation',{...f.args,...args});
  let index=0;
  const ask = (operation:string,args:Record<string,unknown>) => call({action:'request',operation,args,
    request_key:'admin-'+(++index),source_message_id:msg.id});
  const query = (operation:string,args={}) => call({action:'query',operation,args});
  const confirm = (ref:string) => operations.decide(owner,ref,{revision:1,decision:'confirm'});
  return {...f,ask,query,confirm,owner,operations};
}

it('queries the administrator’s full invite list and rechecks the owner’s current role',async()=>{
  const f=fixture();
  const {ctx}=f;
  const invite=ctx.identity.createInvite('u1',{},ctx.publicUrl);
  expect(await f.query('team.overview')).toMatchObject({active_member_count:2});
  expect(await f.query('team.storage')).toHaveProperty('service.limit_bytes');
  expect(await f.query('team.usage')).toEqual({available:false});
  expect(await f.query('team.invites')).toMatchObject({invites:[invite]});
  expect(await f.query('team.members',{status:'active'})).toMatchObject({members:[{username:'alice'},{username:'bob'}]});
  f.db.prepare("UPDATE users SET is_company_admin=0 WHERE id='u1'").run();
  await expect(f.query('team.members')).rejects.toBeDefined();
  await expect(f.ask('team.settings',{name:'no'})).rejects.toBeDefined();
});

it('applies only requested fields and freezes an entire mixed change until owner approval',async()=>{
  const f=fixture();
  const {identity}=f.ctx;
  expect(await f.ask('team.settings',{welcome_note:'Welcome'})).toMatchObject({status:'completed'});
  const pending=await f.ask('team.settings',{name:'New team',open_join_enabled:true,open_join_max_members:3});
  expect(pending.status).toBe('pending');
  expect(identity.teamSettings().name).not.toBe('New team');
  expect((await f.confirm(pending.operation_ref)).status).toBe('completed');
  expect(identity.teamSettings()).toMatchObject({name:'New team',welcome_note:'Welcome',open_join_enabled:true});
  expect((await f.ask('team.settings',{open_join_max_members:2})).status).toBe('completed');
  const more=await f.ask('team.settings',{open_join_max_members:null});
  expect(more.status).toBe('pending');
  identity.updateTeamSettings(f.owner,{name:'Meanwhile'});
  expect((await f.confirm(more.operation_ref)).status).toBe('stale');
  expect((await f.ask('team.settings',{open_join_enabled:false})).status).toBe('completed');
  expect(identity.publicAdmissionState().admission_mode).toBe('approval_required');
  await expect(f.ask('team.settings',{name:'Mixed',secret:'no'})).rejects.toBeDefined();
});

it('returns the same code and URL as member settings, including on recovery, and uses normal revocation',async()=>{
  const f=fixture();
  const {identity,publicUrl}=f.ctx;
  const args={expires_in_hours:168,max_uses:2,note:'QA'};
  const short=await f.ask('team.invite',args);
  const replay=await f.ask('team.invite',args);
  const [invite]=identity.listInvites(publicUrl);
  expect(invite?.code).toBeTruthy();
  expect(new URL(invite!.invite_url).searchParams.get('invite')).toBe(invite!.code);
  expect(short).toMatchObject({status:'completed',result:{invite}});
  expect(replay).toEqual(short);
  expect((await f.query('team.invites')).invites).toEqual([invite]);
  for (const [patch,status] of [['use_count=2','exhausted'],['use_count=0,expires_at=1','expired']]) {
    identity.run('UPDATE auth_invite_codes SET '+patch+' WHERE id=?',invite!.id);
    expect(await f.query('team.invites',{status})).toMatchObject({invites:[{id:invite!.id,status}]});
  }
  identity.run('UPDATE auth_invite_codes SET expires_at=NULL WHERE id=?',invite!.id);
  expect((await f.ask('team.revoke_invite',{invite_id:invite!.id})).status).toBe('completed');
  expect(identity.listInvites(publicUrl)).toMatchObject([{id:invite!.id,status:'revoked'}]);
});

it('rolls back the invitation if its success receipt cannot be saved',async()=>{
  const f=fixture();
  f.db.exec(`CREATE TRIGGER reject_receipt BEFORE UPDATE OF status ON pa_delegated_operations
    WHEN new.status='completed' BEGIN SELECT raise(ABORT,'receipt_write_failed'); END;`);
  await expect(f.ask('team.invite',{expires_in_hours:24,max_uses:1})).rejects.toThrow('receipt_write_failed');
  expect(f.ctx.identity.listInvites(f.ctx.publicUrl)).toHaveLength(0);
});

it('requires a decision for extended, permanent or unlimited invitations and rechecks access',async()=>{
  const f=fixture();
  const {identity,publicUrl}=f.ctx;
  await expect(f.ask('team.invite',{expires_in_hours:2})).rejects.toBeDefined();
  for (const args of [{expires_in_hours:169,max_uses:1},{expires_in_hours:1,max_uses:null},{expires_in_hours:null,max_uses:5}]) {
    const action=await f.ask('team.invite',args);
    expect(action.status).toBe('pending');
    const count=identity.listInvites(publicUrl).length;
    const before=new Set(identity.listInvites(publicUrl).map(i=>i.id));
    const done=await f.confirm(action.operation_ref);
    expect(identity.listInvites(publicUrl)).toHaveLength(count+1);
    const invite=identity.listInvites(publicUrl).find(i=>!before.has(i.id))!;
    expect(done.impact).toContain(invite.code);
    expect(done.impact).toContain(invite.invite_url);
  }
  const privateRequest=await f.ask('team.invite',{expires_in_hours:null,max_uses:2,show_in_chat:false});
  const receipt=await f.confirm(privateRequest.operation_ref);
  expect(receipt.status).toBe('completed');
  expect(receipt.impact).not.toContain('invite=');
  f.db.exec("UPDATE users SET is_company_admin=0 WHERE id='u1'");
  await expect(f.query('team.invites')).rejects.toBeDefined();
});

it('shows actual suspension consequences and revokes access once after approval', async()=>{
  const f=fixture();
  const {identity,gateway}=f.ctx;
  gateway.closeUser=vi.fn(async()=>{});
  gateway.revokeOwner=vi.fn(async()=>{});
  identity.run("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('n2','o2','Other','online')");
  identity.run("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n2','o2',2)");
  const action=await f.ask('team.suspend',{user_id:'u2'});
  expect(action.status).toBe('pending');
  const card=f.operations.view(f.owner,action.operation_ref);
  expect(card.summary).toContain('bob');
  expect(card.impact).toContain('登录');
  expect(card.impact).toContain('助手');
  expect(card.impact).toContain('1 台电脑');
  expect(identity.user('u2')?.membership_status).toBe('active');
  await f.confirm(action.operation_ref);
  expect(identity.user('u2')?.membership_status).toBe('suspended');
  await expect(f.confirm(action.operation_ref)).rejects.toBeDefined();
  expect(gateway.closeUser).toHaveBeenCalledTimes(1);
  expect(gateway.revokeOwner).toHaveBeenCalledTimes(1);
  expect(gateway.revokeOwner).toHaveBeenCalledWith('o2');
  expect(identity.get("SELECT node_epoch FROM node_binding_state WHERE node_id='n2'")!.node_epoch).toBe(3);
});

it.each(['approve','reject'])('requires a live pending account for %s and stops after concurrent handling',async action=>{
  const f=fixture();
  const {identity}=f.ctx;
  identity.run("UPDATE users SET membership_status='pending',is_company_admin=0 WHERE id='u2'");
  const pending=await f.ask('team.'+action,{user_id:'u2'});
  expect(pending.status).toBe('pending');
  expect(identity.pendingRequestCount()).toBe(1);
  identity.transition('u1','u2',action==='approve'?'reject':'approve');
  const stale=await f.confirm(pending.operation_ref);
  expect(stale.status).toBe('stale');
  expect(stale.summary).toContain('bob');
  expect(stale.summary).not.toContain('待审批');
  expect(identity.user('u2')?.membership_status).toBe(action==='approve'?'rejected':'active');
  expect(identity.all("SELECT * FROM company_member_events WHERE user_id='u2'")).toHaveLength(1);
});

it('rejects an owner suspension, extra data in queries and widening a Solo team', async()=>{
  const f=fixture();
  const {identity}=f.ctx;
  identity.initializeCompany('u1');
  await expect(f.ask('team.suspend',{user_id:'u1'})).rejects.toBeDefined();
  await expect(f.query('team.members',{user_id:'u1',action:'approve'})).rejects.toBeDefined();
  await expect(f.ask('team.members',{})).rejects.toBeDefined();
  f.ctx.soloMode=true;
  f.ctx.publicUrl='http://127.0.0.1:8021';
  await expect(f.ask('team.invite',{max_uses:2,expires_in_hours:24})).rejects.toBeDefined();
});

it('distinguishes a suspended membership from an unconfirmed live disconnection',async()=>{
  const f=fixture();
  f.ctx.gateway.closeUser=vi.fn(()=>{throw new Error('offline');});
  f.ctx.gateway.revokeOwner=vi.fn();
  const request=await f.ask('team.suspend',{user_id:'u2'});
  const card=await f.confirm(request.operation_ref);
  expect(f.ctx.identity.user('u2')?.membership_status).toBe('suspended');
  expect(card.status).toBe('unknown');
  expect(card.impact).toContain('已停用');
  expect(card.actions).toEqual([]);
});

it.each([false,true])('matches the current administrator statistics view with receiving enabled=%s',async enabled=>{
  const f=fixture();
  const usage=f.ctx.usage=new Usage(enabled?{acceptToken:'test-only'}:{},':memory:');
  try{
    // Start the two real summary queries only after the ingest-only worker opens its store.
    if(enabled) await expect.poll(()=>usage.preference('o1',true),{timeout:5000}).toMatchObject({summary_available:true});
    const actual=enabled?await usage.summary(90,{platform:'ios'},true):undefined;
    const consent=await f.query('account.usage_consent');
    expect(consent).toMatchObject({enabled:false,available:false,summary_available:enabled});
    const result=await f.query('team.usage',{days:90,platform:'ios'});
    if(enabled){
      expect(result).toEqual({available:true,summary:{...actual,generated_at:expect.any(String)}});
    }else expect(result).toEqual({available:false});
    f.db.exec("UPDATE users SET is_company_admin=0 WHERE id='u1'");
    await expect(f.query('team.usage')).rejects.toMatchObject({statusCode:403});
    expect((await usage.preference('o1',true)).enabled).toBe(false);
  }finally{await usage.close();}
});

it.each(['approve','reject'])('matches the member page for %s and refuses a decision after losing admin rights',async action=>{
  const manual=fixture(),delegated=fixture(),revoked=fixture();
  for(const f of [manual,delegated,revoked]){
    f.db.exec("UPDATE users SET membership_status='pending',is_company_admin=0 WHERE id='u2'");
  }
  const state=(f:ReturnType<typeof fixture>)=>({
    member:f.ctx.identity.user('u2')?.membership_status,
    count:f.ctx.identity.pendingRequestCount(),
  });
  const pending=state(manual);
  const ask=(f:ReturnType<typeof fixture>)=>f.ask('team.'+action,{user_id:'u2'});
  const card=await ask(delegated);
  expect(state(delegated)).toEqual(pending);
  await changeMember(manual.ctx,'u1','u2',action);
  expect((await delegated.confirm(card.operation_ref)).status).toBe('completed');
  expect(state(delegated)).toEqual(state(manual));
  expect(state(delegated).count).toBe(0);
  const previous=await ask(revoked);
  revoked.db.exec("UPDATE users SET is_company_admin=0 WHERE id='u1'");
  await expect(revoked.confirm(previous.operation_ref)).rejects.toMatchObject({statusCode:403});
  expect(state(revoked)).toEqual(pending);
});

it('retires an invitation when the owner loses admin rights and never revives the old decision',async()=>{
  const f=fixture();
  const {operation_ref}=await f.ask('team.invite',{max_uses:1,expires_in_hours:720,note:'Proof'});
  f.db.exec("UPDATE users SET is_company_admin=0 WHERE id='u1'");
  await expect(f.confirm(operation_ref)).rejects.toMatchObject({statusCode:403});
  const card=f.operations.view(f.owner,operation_ref);
  expect(card).toMatchObject({status:'stale',actions:[],details:[],impact:expect.stringContaining('管理员权限')});
  f.db.exec("UPDATE users SET is_company_admin=1 WHERE id='u1'");
  await expect(f.confirm(operation_ref)).rejects.toMatchObject({statusCode:409});
  expect(f.db.prepare('SELECT count(*) n FROM auth_invite_codes').get()).toEqual({n:0});
});

it('retires the same pending admin card when the first request after demotion is PA cancellation',async()=>{
  const f=fixture();
  const {operation_ref}=await f.ask('team.invite',{max_uses:1,expires_in_hours:720,note:'Private draft'});
  const source=f.ctx.messaging.insertMessage('chat','u1','user','请取消原邀请申请');
  f.db.exec("UPDATE users SET is_company_admin=0 WHERE id='u1'");
  await expect(f.service.handle(f.principal,'pa.operation',{...f.args,action:'cancel',
    operation_ref,source_message_id:source.id})).rejects.toMatchObject({statusCode:403});
  const card=f.operations.view(f.owner,operation_ref);
  expect(card).toMatchObject({status:'stale',actions:[],details:[],summary:'团队管理'});
  expect(JSON.stringify(card)).not.toContain('Private draft');
});
