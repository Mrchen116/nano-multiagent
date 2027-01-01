import {expect, it} from 'vitest';


import {personalFixture} from './personal-fixture.js';
import {PaOperations} from '../src/pa-operations.js';

function fixture(){
  const f=personalFixture();
  f.db.prepare("UPDATE users SET password_hash='fixture' WHERE id IN ('u1','u2')").run();
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","send_user_message"]');
  f.ctx.publicUrl='https://im.example.test';
  const owner=f.ctx.identity.user('u1')!;
  const {invite_url}=f.ctx.identity.createInvite(owner.id,{maxUses:2,expiresInHours:12},f.ctx.publicUrl);
  return {...f,owner,content:'邀请你加入团队 '+invite_url};
}

it('reviews, confirms and sends the same plain invitation through ordinary message publication',async()=>{
  const f=fixture();
  const source=f.ctx.messaging.insertMessage('chat','u1','user','把邀请发给小林');
  const proposal=await f.service.handle(f.principal,'pa.action.prepare',{...f.args,
    request_key:'invitation',representation:'owner',conversation_id:'peer',content:f.content,
    owner_card_source:source.id});
  const ref=proposal.proposal_ref;
  expect(proposal.evidence.payload.content).toBe(f.content);
  const approved=f.service.actions.review(f.principal,{...f.args,proposal_ref:ref,
    payload_digest:proposal.payload_digest,evidence_digest:proposal.evidence_digest,verdict:{decision:'allow'}});
  const params={...f.args,proposal_ref:ref,verdict_ref:approved.verdict_ref};
  const pending=await f.service.handle(f.principal,'pa.action.commit',params);
  expect(pending.state).toBe('pending_approval');
  const ops=new PaOperations(f.service);
  expect(JSON.stringify(ops.view(f.owner,pending.operation_ref))).toContain(f.content);
  await ops.decide(f.owner,pending.operation_ref,{decision:'confirm',revision:1});
  const result=await f.service.handle(f.principal,'pa.action.commit',{...params,decision_ref:pending.operation_ref});
  expect(result.state).toBe('confirmed');
  const message=f.ctx.messaging.message(result.message_id);
  expect(message.content).toBe(f.content);
});
