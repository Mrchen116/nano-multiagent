import { describe, expect, it, vi } from 'vitest';
import { personalFixture } from './personal-fixture.js';
import { all, one } from '../src/context.js';
import { assertChatReceiptAccess, planChatOperation, queryChatOperation } from '../src/pa-chat-operations.js';

function setup() {
  const {ctx, db} = personalFixture();
  db.exec(`
    INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES
      ('u3','bob2','小周','o3',datetime('now'),'active'),
      ('a2','agent:design','设计','o1',datetime('now'),'active');
    UPDATE users SET password_hash='fixture' WHERE id IN ('u1','u2','u3');
    UPDATE users SET display_name='小周' WHERE id='u2';
    INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at)
      VALUES('design','o1','n','设计','global',datetime('now'),datetime('now'));
  `);
  const owner = ctx.identity.user('u1')!, peer = ctx.identity.user('u2')!;
  const excluded = new Set<string>();
  const allowed = (id:string) => !excluded.has(id);
  const plan = (action:string,args:Record<string,unknown>) => planChatOperation(ctx,owner,'chat.'+action,args,allowed);
  const query = (action:string,args:Record<string,unknown>) => queryChatOperation(ctx,owner,'chat.'+action,args,allowed);
  const group = (visibility = 'private') => ctx.messaging.createConversation(owner,{title:'发布',type:'group',visibility}).id;
  return {ctx,db,owner,peer,plan,query,excluded,group};
}
const design = {type:'agent',id:'design'};
const bob = {type:'user',id:'u2'};

describe('PA owner chat operations', () => {
  it('resolves duplicate names to separate contacts and freezes the people and history affected by an invitation', () => {
    const {ctx,db,query,group,plan,owner} = setup();
    expect(query('contacts',{query:'小周'}).items).toEqual(expect.arrayContaining([
      expect.objectContaining({id:'u2',username:'bob'}), expect.objectContaining({id:'u3',username:'bob2'}),
    ]));
    const conversation_id = group();
    const invite = () => plan('add_participants',{conversation_id,participants:[bob]});
    const first = invite();
    const duplicate = plan('add_participants',{conversation_id,participants:[bob,bob]});
    expect(duplicate.summary).toBe(first.summary);
    expect(duplicate.details).toEqual(first.details);
    expect(first.requiresConfirmation).toBe(true);
    expect(first.summary).toContain('小周（@bob）');
    expect(first.summary).toContain('1 位');
    expect(first.details).toContainEqual(expect.objectContaining({label:'申请时成员（1 人）'}));
    expect(JSON.stringify(first.details)).toContain('@bob');
    expect(ctx.messaging.members(conversation_id).map(m=>m.id)).toEqual(['u1']);
    ctx.messaging.insertMessage(conversation_id,'u1','user','private release brief');
    const second = invite();
    expect(second.snapshot).not.toEqual(first.snapshot);
    expect(JSON.stringify(second)).not.toContain('private release brief');
    expect(second.impact).toContain('历史');
    plan('set_preferences',{conversation_id,pinned:true}).execute();
    second.execute();
    const more=plan('add_participants',{conversation_id,participants:[bob,{type:'user',id:'u3'}]});
    expect(more.summary).toContain('1 位');
    expect(more.summary).toContain('小周（@bob2）');
    expect(more.summary).not.toContain('小周（@bob）');
    expect(plan('remove_participant',{conversation_id,participant:bob}).summary).toContain('小周（@bob）');
    expect(ctx.messaging.members(conversation_id).map(m=>m.id)).toEqual([owner.id,'u2']);
    expect(one(db,'SELECT is_pinned FROM conversation_participants WHERE conversation_id=? AND user_id=?',conversation_id,'u1')?.is_pinned).toBe(1);
  });

  it('permits empty internal groups and own assistants, rejects private mixing and non-owner invitations before a card', () => {
    const {ctx,db,group,plan,peer} = setup();
    const conversation_id = group();
    const add = () => plan('add_participants',{conversation_id,participants:[design]});
    expect(add().requiresConfirmation).toBe(false);
    ctx.messaging.insertMessage(conversation_id,'u1','user','planning');
    expect(add().requiresConfirmation).toBe(true);
    db.exec("UPDATE agent_profiles SET collaboration_scope='owner_only' WHERE agent_id='design'");
    const create = plan('create_group',{title:'内部',participants:[design]});
    expect(create.requiresConfirmation).toBe(false);
    const created = create.execute();
    expect(ctx.messaging.conversation(String(created.conversation_id),'u1')).toMatchObject({creator_id:'u1',visibility:'private',participant_ids:['u1','a2']});
    expect(() => plan('add_participants',{conversation_id:created.conversation_id,participants:[bob]})).toThrow(/private assistant/i);
    expect(() => plan('set_visibility',{conversation_id:created.conversation_id,visibility:'public'})).toThrow(/private assistant/i);
    expect(() => plan('create_group',{title:'外部',participants:[design,bob]})).toThrow(/private assistant/i);
    db.exec("UPDATE agent_profiles SET collaboration_scope='team',owner_id='o2' WHERE agent_id='design'");
    expect(add).toThrow();
    expect(ctx.messaging.conversations(peer.id).some(c=>c.id===created.conversation_id)).toBe(false);
  });

  it('joins, follows, renames, mutes and leaves as the owner without adding the PA or sending read receipts', () => {
    const {ctx,db,plan,query,peer,excluded} = setup();
    const conversation_id = ctx.messaging.createConversation(peer,{title:'发布',type:'group',visibility:'public'}).id;
    const root_id = ctx.messaging.insertMessage(conversation_id,peer.id,'user','发布计划').id;
    const thread = {conversation_id,root_id};
    expect(query('public_groups',{query:'发'}).items).toContainEqual(expect.objectContaining({conversation_id}));
    expect(() => plan('set_preferences',{conversation_id,pinned:true})).toThrow();
    excluded.add(conversation_id);
    expect(query('public_groups',{}).items).toEqual([]);
    expect(() => plan('join_as_owner',{conversation_id})).toThrow();
    excluded.clear();
    plan('join_as_owner',{conversation_id}).execute();
    db.prepare('INSERT INTO message_receipts(message_id,recipient_id,status) VALUES(?,?,1)').run(root_id,'u1');
    plan('follow_thread',{...thread,following:true}).execute();
    plan('rename_thread',{...thread,title:'灰度发布'}).execute();
    expect(query('thread',thread)).toMatchObject({following:true,title:'灰度发布'});
    query('unread_threads',{conversation_id});
    plan('set_preferences',{conversation_id,pinned:true,muted:true}).execute();
    plan('rename',{conversation_id,title:'春季'}).execute();
    expect(ctx.messaging.conversation(conversation_id,'u1')).toMatchObject({is_pinned:true,is_muted:true,title:'春季'});
    expect(ctx.messaging.conversation(conversation_id,peer.id)).toMatchObject({is_pinned:false,is_muted:false,title:'春季'});
    expect(ctx.messaging.members(conversation_id).map(m=>m.id)).toEqual(['u2','u1']);
    plan('hide',{conversation_id}).execute();
    expect(ctx.messaging.conversations('u1').some(c=>c.id===conversation_id)).toBe(false);
    expect(one(db,'SELECT status FROM message_receipts WHERE message_id=? AND recipient_id=?',root_id,'u1')?.status).toBe(1);
    const leave = plan('leave',{conversation_id});
    expect(leave.requiresConfirmation).toBe(true);
    leave.execute();
    expect(ctx.messaging.members(conversation_id).map(m=>m.id)).toEqual(['u2']);
    expect(all(db,'SELECT * FROM thread_follows WHERE conversation_id=? AND user_id=?',conversation_id,'u1')).toEqual([]);
  });

  it('checks group roles, existing private conversations and the exact argument set', () => {
    const {ctx,db,group,plan,query,excluded,owner} = setup();
    const conversation_id = group();
    const publish = () => plan('set_visibility',{conversation_id,visibility:'public'});
    expect(publish().requiresConfirmation).toBe(true);
    publish().execute();
    expect(plan('set_visibility',{conversation_id,visibility:'private'}).requiresConfirmation).toBe(false);
    db.exec("UPDATE users SET is_company_admin=0 WHERE id='u1'");
    expect(publish).toThrow(/administrator/);
    expect(() => plan('leave',{conversation_id})).toThrow(/creator/);
    expect(() => plan('delete',{conversation_id:'chat'})).toThrow();
    expect(() => plan('set_preferences',{conversation_id,is_read:true})).toThrow();
    expect(() => query('people',{participants:[bob]})).toThrow();
    const direct = plan('create_direct',{participant:bob}).execute().conversation_id as string;
    ctx.messaging.hideConversation(owner,direct);
    excluded.add(direct);
    expect(() => plan('create_direct',{participant:bob})).toThrow();
    expect(ctx.messaging.conversations('u1').some(c=>c.id===direct)).toBe(false);
  });
  it('freezes shared project Work grants and rechecks every source before a node operation commits', async () => {
    const {ctx,db,owner,plan,group,excluded} = setup();
    const projectId = group();
    db.exec("UPDATE agent_profiles SET collaboration_scope='project' WHERE agent_id='design'");
    plan('add_participants',{conversation_id:projectId,participants:[design]}).execute();
    const invite = plan('add_participants',{conversation_id:projectId,participants:[bob]});
    expect(invite.requiresConfirmation).toBe(true);
    expect(invite.impact).toContain('工作记录');
    expect(invite.impact).toContain('记忆');
    invite.execute();
    const removal = plan('remove_participant',{conversation_id:projectId,participant:bob});
    expect(removal.requiresConfirmation).toBe(true);
    removal.execute();
    expect(ctx.messaging.members(projectId).map(m=>m.id)).not.toContain('u2');

    db.exec("UPDATE agent_profiles SET work_mode='single_thread' WHERE agent_id='design'");
    const conversation_id = ctx.messaging.createConversation(owner,{title:'设计',type:'direct',participants:[design]}).id;
    const fork_message_id = ctx.messaging.insertMessage(conversation_id,'a2','agent','已完成').id;
    db.prepare("UPDATE messages SET kernel_message_id='native-id' WHERE id=?").run(fork_message_id);
    ctx.gateway.isOnline=()=>true;
    const args = {conversation_id,fork_message_id};
    const fork = plan('fork',args);
    expect(fork.requiresConfirmation).toBe(true);
    const count = () => one(db,'SELECT count(*) n FROM conversations')!.n;
    const before = count();
    vi.spyOn(ctx.gateway,'request').mockImplementation(async () => {
      excluded.add(conversation_id);
      return {ok:true};
    });
    await expect(fork.executeAsync!(()=>owner)).rejects.toThrow(/source_not_accessible/);
    expect(count()).toBe(before);
    const distill = () => plan('distill',{sources:[{conversation_id,source_agent_id:'design'}],execution_agent_id:'design',target_scope:'agent'});
    expect(distill).toThrow(/source_not_accessible/);
    excluded.clear();
    vi.mocked(ctx.gateway.request).mockResolvedValue({prompt:'draft'});
    const prepared = distill();
    expect(prepared.requiresConfirmation).toBe(true);
    expect(count()).toBe(before);
    const result = await prepared.executeAsync!(()=>owner);
    expect(result).toMatchObject({prompt:'draft'});
    expect(result.impact).toContain('draft');
    const read = () => assertChatReceiptAccess(ctx,owner,'chat.distill',
      {sources:[{conversation_id,source_agent_id:'design'}],execution_agent_id:'design',target_scope:'agent'},result,id=>!excluded.has(id));
    expect(read).not.toThrow();
    excluded.add(conversation_id);
    expect(read).toThrow(/source_not_accessible/);
    expect(count()).toBe(before+1);
  });
});
