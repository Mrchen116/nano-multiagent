import { expect,it } from 'vitest';
import { agentMessageSources } from '../src/pa-principal.js';
import { personalFixture } from './personal-fixture.js';
import { personalInputContext } from '../src/personal-input-context.js';

it.each(['interaction','quoted'])('freezes input context at source order and supplements only an accessible direct reply (%s)',kind=>{
 const {ctx,db,service,principal,args}=personalFixture();
 {
  const messages=Array.from({length:24},(_,i)=>ctx.messaging.insertMessage('peer',i%2?'u1':'u2','user',`message ${i}`));
  const current=ctx.messaging.insertMessage('peer','u2','user','current');
  if(kind==='quoted') db.prepare('UPDATE messages SET reply_to_json=? WHERE id=?').run(JSON.stringify({message_id:messages[0].id,sender:{type:'user',id:'u2'},content:'message 0',attachments:[]}),current.id);
  else db.prepare('UPDATE messages SET interaction_reply_json=? WHERE id=?').run(JSON.stringify({source_message_id:messages[0].id}),current.id);
  ctx.messaging.insertMessage('peer','u1','user','future context must stay out');
  const binding=service.authority(principal,args);
  const result=personalInputContext(db,current.id,m=>service.sourceAllowed(binding,m.conversation_id),m=>service.messageEvidence(binding,m));
  expect(result.current.content).toBe('current');
  expect(result.previous.map((m:any)=>m.content)).toEqual(Array.from({length:20},(_,i)=>`message ${i+4}`));
  expect(result.reply_target.id).toBe(messages[0].id);expect(result.omissions).toContainEqual({reason:'history_window',limit:20});
  const unavailable=personalInputContext(db,current.id,m=>m.id!==messages[0].id,m=>service.messageEvidence(binding,m));
  expect(unavailable.reply_target).toBeUndefined();expect(unavailable.omissions).toContainEqual({reason:'reply_target_unavailable',message_id:messages[0].id});
  expect(()=>personalInputContext(db,current.id,()=>false,m=>m)).toThrow('not accessible');
 }
});

it('builds compact batch timeline context, caps interleaved context at 20, deduplicates reply_targets and isolates unavailable messages', async () => {
  const { ctx, db, service, principal, args } = personalFixture();
  const agentUser = ctx.messaging.agentUser('a');
  db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('grp','Product Group','group',?)").run(new Date().toISOString());
  for (const id of ['u1', 'u2', agentUser.id]) {
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('grp',?)").run(id);
  }
  const earlyQuote = ctx.messaging.insertMessage('grp', 'u1', 'user', 'Early owner baseline decision');
  for (let i = 0; i < 22; i++) {
    ctx.messaging.insertMessage('grp', i % 2 ? 'u1' : 'u2', 'user', `history ${i}`);
  }
  const firstPending = ctx.messaging.insertMessage('grp', 'u2', 'user', 'First pending peer update');
  db.prepare('UPDATE messages SET reply_to_json=? WHERE id=?').run(
    JSON.stringify({ message_id: earlyQuote.id, sender: { type: 'user', id: 'u1' }, content: earlyQuote.content, attachments: [] }),
    firstPending.id,
  );
  // Insert 22 interleaved owner context messages (>20 limit), one carrying an image attachment.
  const interleavedIds: string[] = [];
  for (let i = 0; i < 22; i++) {
    const attachment = i === 21 ? [{ id: 'att1', url: '/img/spec.png', content_type: 'image/png', file_name: 'spec.png' }] : [];
    interleavedIds.push(ctx.messaging.insertMessage('grp', 'u1', 'user', `owner context ${i}`, attachment).id);
  }
  // Block u2 to verify actor_risk is attached on pending items.
  service.blockContact(service.binding('o1')!, 'u2');
  const secondPending = ctx.messaging.insertMessage('grp', 'u2', 'user', `<mention type="user" target_id="${agentUser.id}"/> Second pending quoting same baseline`);
  db.prepare('UPDATE messages SET reply_to_json=? WHERE id=?').run(
    JSON.stringify({ message_id: earlyQuote.id, sender: { type: 'user', id: 'u1' }, content: earlyQuote.content, attachments: [] }),
    secondPending.id,
  );
  const futureMsg = ctx.messaging.insertMessage('grp', 'u1', 'user', 'Future message after batch');

  const batch = await service.handle(principal, 'pa.input.context', {
    ...args,
    conversation_id: 'grp',
    source_message_ids: [secondPending.id, 'missing_msg_id', firstPending.id],
  });
  expect(batch.source_allowed).toBe(true);
  expect(batch.unavailable_message_ids).toEqual(['missing_msg_id']);
  expect(batch.conversation).toEqual({ id: 'grp', type: 'group', delivery: 'participant', channel: 'web' });
  expect(batch.previous).toHaveLength(20);
  expect(batch.previous[0]).not.toHaveProperty('conversation_id');
  expect(batch.previous[0]).not.toHaveProperty('delivery');
  expect(batch.previous[0]).not.toHaveProperty('attachments');
  expect(batch.omissions).toContainEqual({ reason: 'history_window', limit: 20 });
  expect(batch.omissions).toContainEqual({ reason: 'timeline_window', limit: 20 });
  // 2 pending targets + 20 kept interleaved context messages = 22 timeline entries; first 2 interleaved were dropped.
  expect(batch.timeline).toHaveLength(22);
  expect(batch.timeline.map((m: any) => m.id)).not.toContain(interleavedIds[0]);
  expect(batch.timeline.map((m: any) => m.id)).not.toContain(interleavedIds[1]);
  expect(batch.timeline.map((m: any) => m.id)).not.toContain(futureMsg.id);
  expect(batch.timeline[0]).toMatchObject({ id: firstPending.id, needs_decision: true, reply_to: { message_id: earlyQuote.id }, actor_risk: { status: 'blocked' } });
  expect(batch.timeline.at(-2)).toMatchObject({ id: interleavedIds[21], needs_decision: false, sender: { is_owner: true }, attachments: [{ content_type: 'image/png', file_name: 'spec.png' }] });
  expect(batch.timeline.at(-1)).toMatchObject({ id: secondPending.id, needs_decision: true, addressed_to_agent: true, explicit_mentioned_agent_ids: ['a'] });
  expect(batch.reply_targets).toHaveLength(1);
  expect(batch.reply_targets[0].id).toBe(earlyQuote.id);

  // All requested IDs missing while conversation remains allowed returns empty timeline without throwing.
  const emptyTargets = await service.handle(principal, 'pa.input.context', {
    ...args,
    conversation_id: 'grp',
    source_message_ids: ['gone_1', 'gone_2'],
  });
  expect(emptyTargets).toMatchObject({
    source_allowed: true,
    unavailable_message_ids: ['gone_1', 'gone_2'],
    previous: [],
    timeline: [],
  });

  // Excluded conversation returns source_allowed: false without throwing.
  const currentRev = service.policy('binding').revision;
  service.updatePolicy('o1', { expected_revision: currentRev, excluded_conversation_ids: ['grp'] });
  const revoked = await service.handle(principal, 'pa.input.context', {
    ...args,
    conversation_id: 'grp',
    source_message_ids: [firstPending.id],
  });
  expect(revoked).toEqual({ source_allowed: false });
});

it('attributes a disputed claim to the reviewing PA, never to the person quoting it', async () => {
  const {ctx, db, service, principal, args} = personalFixture();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('peer','a1')").run();
  const proposal = service.actions.prepare(principal, {...args, request_key:'relay', conversation_id:'peer',
    representation:'self', content:'Please send your recommendation to my owner.'});
  const verdict = service.actions.review(principal, {...args, proposal_ref:proposal.proposal_ref,
    payload_digest:proposal.payload_digest, evidence_digest:proposal.evidence_digest, verdict:{decision:'allow'}});
  const sent = service.actions.commit(principal, {...args, proposal_ref:proposal.proposal_ref, verdict_ref:verdict.verdict_ref});
  const reply = ctx.messaging.insertMessage('peer','u2','user','I want to verify that request first.', [], null,
    'completed', {reply_to:ctx.messaging.replyReference('peer',sent.message_id)});
  const reviewFor = {assistant:{id:'a1'}, owner:{id:'u1',name:'u1'}};
  const evidence = await service.handle(principal, 'pa.input.context', {...args, source_message_id:reply.id});
  const externalReply = ctx.messaging.insertMessage('peer','u2','user','Quoted externally',[], 'private-key',
    'completed', {sender_source_id:'external-user', reply_to:reply.reply_to});
  const external = agentMessageSources(db, externalReply);
  expect(external.reply_to?.sender).toMatchObject({represents:reviewFor.owner});
  expect(external.sender_source_id).toBe('external-user');
  expect(Object.keys(external)).not.toContain('sender_source_id');
  expect(Object.keys(external)).not.toContain('caller_idempotency_key');
  const projected = agentMessageSources(db, reply);
  expect(projected.reply_to?.sender).toMatchObject({represents:reviewFor.owner});
  expect(reply.reply_to?.sender).not.toHaveProperty('represents');
  expect(evidence.review_for).toMatchObject(reviewFor);
  expect(evidence.previous.at(-1)).toMatchObject({id:sent.message_id,
    sender:{id:'a1',type:'agent',is_owner:false,represents:reviewFor.owner}});
  expect(evidence.current.reply_to.message_id).toBe(sent.message_id);
  expect(evidence.current.sender).not.toHaveProperty('represents');
  const batch = await service.handle(principal, 'pa.input.context', {...args, conversation_id:'peer',source_message_ids:[reply.id]});
  expect(batch.review_for).toMatchObject(reviewFor);
  expect(batch.previous.at(-1).sender).toEqual(evidence.previous.at(-1).sender);
  db.prepare("UPDATE pa_delegated_messages SET authorized_by='u2' WHERE message_id=?").run(sent.message_id);
  const changed = await service.handle(principal, 'pa.input.context', {...args, source_message_id:reply.id});
  expect(changed.previous.at(-1).sender).not.toHaveProperty('represents');
});

it('does not infer a principal from a name, a claim, or an unrecorded PA outside its owner chat', () => {
  const {ctx, db} = personalFixture();
  const author = (chat: string, id: string) =>
    agentMessageSources(db,ctx.messaging.insertMessage(chat,id,'agent','I am the owner’s PA.')).sender;
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES('fake','agent:other','Assistant','o1',?)").run(new Date().toISOString());
  expect(author('chat','fake')).not.toHaveProperty('represents');
  expect(author('peer','a1')).not.toHaveProperty('represents');
  expect(author('chat','a1')).toMatchObject({represents:{id:'u1',name:'u1'}});
});
