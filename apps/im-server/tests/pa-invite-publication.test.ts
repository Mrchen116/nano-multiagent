import {expect, it} from 'vitest';
import {createServerFixture} from './server-fixture.js';

import {personalFixture} from './personal-fixture.js';
import {PaOperations} from '../src/pa-operations.js';
import {claimPublishedInvite,freezeInvite,redactPublishedInvites,renderInvite} from '../src/pa-invite-publication.js';

it('refuses unconfirmed or invented links instead of treating the reference as a credential',async()=>{
  const {register,request}=await createServerFixture();
  const person=await register('viewer');
  const received=await request(person.access_token,'POST','/im/v1/team/invite-publications/never-sent/claim',{});
  expect(received.statusCode).toBe(403);
  expect(received.body).not.toContain('invite_url');
});

function fixture(){
  const f=personalFixture();
  f.db.prepare("UPDATE users SET password_hash='fixture' WHERE id IN ('u1','u2')").run();
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","send_user_message"]');
  f.ctx.publicUrl='https://im.example.test';
  const owner=f.ctx.identity.user('u1')!;
  const peer=f.ctx.identity.user('u2')!;
  const {id}=f.ctx.identity.createProtectedInvite(owner.id,{maxUses:2,expiresInHours:12},f.ctx.publicUrl);
  const url=f.ctx.identity.claimProtectedInvite(owner.id,id,f.ctx.publicUrl).invite_url;
  const code=new URL(url).searchParams.get('invite')!;
  const binding=f.service.authority(f.principal,f.args);
  const frozen=freezeInvite(f.service,binding,id);
  return {...f,owner,peer,id,url,code,binding,frozen};
}

it('sends only one controlled reference, never a credential, through review, approval and chat',async()=>{
  const f=fixture();
  const source=f.ctx.messaging.insertMessage('chat','u1','user','把邀请发给小林');
  const proposal=await f.service.handle(f.principal,'pa.action.prepare',{...f.args,
    request_key:'invitation',representation:'owner',conversation_id:'peer',content:'邀请你加入团队',
    invite_id:f.id,owner_card_source:source.id});
  expect(JSON.stringify(proposal)).not.toContain(f.code);
  const ref=proposal.proposal_ref;
  expect(proposal.evidence.payload.content).toContain('{{crewden_invite}}');
  const approved=f.service.actions.review(f.principal,{...f.args,proposal_ref:ref,
    payload_digest:proposal.payload_digest,evidence_digest:proposal.evidence_digest,verdict:{decision:'allow'}});
  const params={...f.args,proposal_ref:ref,verdict_ref:approved.verdict_ref};
  const pending=await f.service.handle(f.principal,'pa.action.commit',params);
  expect(pending.state).toBe('pending_approval');
  expect(()=>claimPublishedInvite(f.ctx,f.peer,ref)).toThrow();
  const ops=new PaOperations(f.service);
  expect(JSON.stringify(ops.view(f.owner,pending.operation_ref))).not.toContain(f.code);
  await ops.decide(f.owner,pending.operation_ref,{decision:'confirm',revision:1});
  const result=await f.service.handle(f.principal,'pa.action.commit',{...params,decision_ref:pending.operation_ref});
  expect(result.state).toBe('confirmed');
  const message=f.ctx.messaging.message(result.message_id);
  expect(message.content).toContain('/join?invitation_ref='+ref);
  expect(JSON.stringify([message,f.ctx.identity.get('SELECT * FROM pa_operations WHERE operation_id=?',ref)])).not.toContain(f.code);
  expect(claimPublishedInvite(f.ctx,f.peer,ref)).toEqual({invite_url:f.url});
  f.db.prepare("UPDATE pa_operations SET audience_json='[\"u1\"]' WHERE operation_id=?").run(ref);
  expect(()=>claimPublishedInvite(f.ctx,f.peer,ref)).toThrow();
  f.db.prepare("UPDATE pa_operations SET audience_json='[\"u1\",\"u2\"]' WHERE operation_id=?").run(ref);
  f.ctx.identity.revokeProtectedInvite('u2',f.id);
  expect(()=>claimPublishedInvite(f.ctx,f.peer,ref)).toThrow();
});

it('checks the precise authority, current public URL, limits and reviewed placeholder at delivery',()=>{
  const f=fixture();
  const text='Welcome\n{{crewden_invite}}';
  const render=(value=text)=>renderInvite(f.service,f.binding,f.frozen,value,true,'op');
  expect(render()).toBe('Welcome\n'+f.url);
  for (const invalid of [text+text,text+'!',f.code+text,'no placeholder']) expect(()=>render(invalid)).toThrow();
  expect(JSON.stringify(f.frozen)).not.toContain(f.code);
  const other=f.ctx.identity.createProtectedInvite('u2',{maxUses:1},f.ctx.publicUrl);
  expect(()=>freezeInvite(f.service,f.binding,other.id)).toThrow('invite_owner_required');
  f.ctx.publicUrl='https://elsewhere.example.test';
  expect(()=>render()).toThrow('invitation_changed');
  f.ctx.publicUrl='https://im.example.test';
  f.db.prepare("UPDATE users SET is_company_admin=0 WHERE id='u1'").run();
  expect(()=>render()).toThrow();
  f.db.prepare("UPDATE users SET is_company_admin=1 WHERE id='u1'").run();
  f.db.prepare('UPDATE auth_invite_codes SET use_count=max_uses WHERE id=?').run(f.id);
  expect(()=>render()).toThrow();
});

it('removes the issued URL and bare code before provider echoes can enter the message projection',()=>{
  const f=fixture();
  const echo='received '+f.url+' code '+f.code+' not OTHER-CODE';
  f.db.prepare(`INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,
    conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,created_at)
    VALUES('ext','binding','outbound',1,0,'peer','[]',?,'fingerprint','{}','sending','now')`)
    .run(JSON.stringify({invite:f.frozen,transport:{kind:'feishu'}}));
  expect(redactPublishedInvites(f.db,echo)).toBe('received [团队邀请] code [团队邀请] not OTHER-CODE');
  f.ctx.identity.revokeProtectedInvite('u2',f.id);
  expect(redactPublishedInvites(f.db,echo)).not.toContain(f.code);
});

it.each(['allow','deny'])('after the owner click independently reviews the same frozen invitation with %s',async decision=>{
 const f=fixture();
 const source=f.ctx.messaging.insertMessage('chat','u1','user','把邀请发给小林，先给我审批');
 const original=await f.service.handle(f.principal,'pa.action.prepare',{...f.args,request_key:'card-first',representation:'owner',
   conversation_id:'peer',content:'邀请你加入团队',invite_id:f.id,owner_card_source:source.id});
 const proposal_ref=original.proposal_ref;
 const pending=await f.service.handle(f.principal,'pa.operation',{...f.args,action:'request',operation:'message.send',
   args:{proposal_ref},source_message_id:source.id,request_key:'card-first'});
 const card=new PaOperations(f.service).view(f.owner,pending.operation_ref);
 expect(JSON.stringify(card)).not.toContain('{{crewden_invite}}');
 expect(card.details.find(d=>d.label==='内容')?.value).toContain('领取团队邀请（受保护链接）');
 expect(card.summary).toContain('代你发送');
 const refs={proposal_ref,decision_ref:pending.operation_ref};
 const prepare=()=>f.service.handle(f.principal,'pa.action.prepare',{...f.args,...refs});
 await expect(prepare()).rejects.toBeDefined();
 const ops=new PaOperations(f.service);
 await ops.decide(f.owner,pending.operation_ref,{revision:1,decision:'confirm'});
 expect(f.service.observations(f.principal,f.args).approved_deliveries).toEqual([{...refs,verdict_ref:null}]);
 const ready=await prepare();
 expect(ready.evidence.owner_decision).toMatchObject({decision:'confirm',decided_by:'u1',operation_ref:pending.operation_ref,source_message_id:source.id,conversation_id:'peer'});
 expect(ready.payload_digest).toBe(original.payload_digest);
 expect(JSON.stringify(ready)).not.toContain(f.code);
 const approval=f.service.actions.review(f.principal,{...f.args,...refs,payload_digest:ready.payload_digest,
    evidence_digest:ready.evidence_digest,verdict:{decision}});
 const outcome=await f.service.handle(f.principal,'pa.action.commit',{...f.args,...refs,verdict_ref:approval.verdict_ref});
 expect(outcome.state).toBe(decision==='allow'?'confirmed':'not_sent');
 expect(ops.view(f.owner,pending.operation_ref).status).toBe(decision==='allow'?'completed':'failed');
 expect(f.service.observations(f.principal,f.args).approved_deliveries).toBeUndefined();
});
