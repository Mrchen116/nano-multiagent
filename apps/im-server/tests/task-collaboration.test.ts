import { describe, expect, it, vi } from 'vitest';
import { fixture } from './control-fixture.js';
import { TaskGraphService } from '../src/task-graphs.js';
import { Messaging } from '../src/messaging.js';
import { one, all } from '../src/context.js';
const human = {kind:'user' as const,id:'u1'};
const agent = {kind:'agent' as const,id:'a',node_id:'n'};
function setup() {
  const {db,ctx} = fixture();
  ctx.gateway.broadcast = vi.fn();
  ctx.messaging = new Messaging(ctx);
  return {db,ctx,service:new TaskGraphService(db,ctx.messaging)};
}
describe('conversation task collaboration',()=>{
  it('uses real creators, member writes and distinct subtree deletion authority',()=>{
    const {db,service:s}=setup();
    const create={title:'Release',mode:'dag',conversation_id:'chat',request_key:'create'};
    const graph=s.execute(human,'create',create);
    expect(()=>s.execute({kind:'user',id:'u2'},'get',{graph_id:graph.graph_id})).toThrow('not accessible');
    db.prepare("UPDATE conversations SET visibility='public' WHERE id='chat'").run();
    const read=s.execute({kind:'user',id:'u2'},'get',{graph_id:graph.graph_id,view:'all'});
    expect(read.nodes[0]).toMatchObject({created_by:{type:'user',id:'u1'},assignee:null,can_edit:false,can_delete:false});
    expect(()=>s.execute({kind:'user',id:'u2'},'apply',{graph_id:graph.graph_id,base_revision:1,request_key:'outsider',change_note:'',operations:[{op:'claim_task',node_id:'n1'}]})).toThrow('not accessible');
    const edit=s.execute(agent,'apply',{graph_id:graph.graph_id,base_revision:1,request_key:'child',change_note:'',operations:[{op:'add_task',client_ref:'child',container_id:'n1',title:'Build',assignee:{type:'user',id:'u1'}}]});
    expect(()=>s.execute(agent,'delete',{graph_id:graph.graph_id,base_revision:2,request_key:'no'})).toThrow('not accessible');
    expect(s.execute(agent,'get',{graph_id:graph.graph_id,view:'all'}).nodes[1]).toMatchObject({created_by:{type:'agent',id:'a'},assignee:{type:'user',id:'u1'}});
    expect(()=>s.execute(human,'apply',{graph_id:graph.graph_id,base_revision:2,request_key:'fake',change_note:'',operations:[{op:'update_task',node_id:'n1',patch:{created_by:{type:'agent',id:'a'}}}]})).toThrow();
    expect(edit.revision).toBe(2);
    const deleted=s.execute(human,'delete',{graph_id:graph.graph_id,base_revision:2,request_key:'delete'});
    expect(deleted.deleted_ids).toEqual(['n1','n2']);
    expect(s.execute(human,'delete',{graph_id:graph.graph_id,base_revision:2,request_key:'delete'})).toEqual(deleted);
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='u1'").run();
    expect(()=>s.execute(human,'delete',{graph_id:graph.graph_id,base_revision:2,request_key:'delete'})).toThrow('not accessible');
  });
  it('atomically saves assignment, one system message, durable relay and idempotent receipt while offline',()=>{
    const {db,ctx,service:s}=setup();
    // Agent control-plane creation uses a user placeholder; qualification belongs to its active owner.
    db.prepare("UPDATE users SET membership_status='pending',owner_id='' WHERE username='agent:a'").run();
    const args={title:'<mention type="user" target_id="a1"/>',mode:'dag',conversation_id:'chat',assignee:{type:'agent',id:'a'},request_key:'create'};
    expect(()=>s.execute(human,'create',{...args,request_key:'bad-create',assignee:{type:'user',id:'a1'}})).toThrow('actor type');
    const g=s.execute(human,'create',args);
    expect(s.execute(human,'create',args)).toEqual(g);
    for (const operation of [{op:'add_task',client_ref:'bad',container_id:'n1',title:'Bad',assignee:{type:'user',id:'a1'}},{op:'set_assignee',node_id:'n1',assignee:{type:'user',id:'a1'}}]) {
      expect(()=>s.execute(human,'apply',{graph_id:g.graph_id,base_revision:1,request_key:operation.op,change_note:'',operations:[operation]})).toThrow('actor type');
    }
    const messages=all(db,'SELECT * FROM messages');
    expect(messages).toHaveLength(1);
    expect(messages[0].sender_type).toBe('system');
    expect(messages[0].content).not.toContain('(u1)');
    expect(ctx.messaging.mentionedAgents('chat',messages[0].content)).toEqual([]);
    expect(messages[0].content).not.toContain('<mention');
    expect(JSON.parse(messages[0].system_notice_json)).toMatchObject({status:'todo',mentioned_user_ids:[]});
    expect(all(db,'SELECT * FROM relay_tasks')).toHaveLength(1);
    expect(one(db,'SELECT status FROM relay_tasks')?.status).toBe('queued');
    expect(()=>s.execute(human,'apply',{graph_id:g.graph_id,base_revision:1,request_key:'bad',change_note:'',operations:[{op:'set_assignee',node_id:'n1',assignee:{type:'user',id:'u2'}}]})).toThrow();
    expect(all(db,'SELECT * FROM messages')).toHaveLength(1);
    expect(s.execute(human,'get',{graph_id:g.graph_id,view:'all'}).revision).toBe(1);
    db.exec("CREATE TRIGGER fail_notice BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'notice fault'); END;");
    expect(()=>s.execute(human,'apply',{graph_id:g.graph_id,base_revision:1,request_key:'fault',change_note:'',operations:[{op:'set_assignee',node_id:'n1',assignee:null}]})).toThrow('notice fault');
    expect(s.execute(human,'get',{graph_id:g.graph_id,view:'all'}).nodes[0].assignee.id).toBe('a');
    expect(one(db,"SELECT 1 FROM task_graph_mutation_receipts WHERE request_key='fault'")).toBeUndefined();
  });
  it('claims without stealing, counts direct children, filters all matching levels and rechecks cursor ACL',()=>{
    const {db,service:s}=setup();
    const g=s.execute(human,'create',{title:'Root',mode:'dag',conversation_id:'chat',assignee:{type:'user',id:'u1'},request_key:'create'});
    s.execute(human,'apply',{graph_id:g.graph_id,base_revision:1,request_key:'children',change_note:'',operations:[
      {op:'add_task',client_ref:'p',container_id:'n1',title:'Parent',mode:'dag',assignee:{type:'user',id:'u1'}},
      {op:'add_task',client_ref:'c',container_id:'@p',title:'Child',status:'in_review',assignee:{type:'user',id:'u1'}},
    ]});
    expect(()=>s.execute(agent,'apply',{graph_id:g.graph_id,base_revision:2,request_key:'steal',change_note:'',operations:[{op:'claim_task',node_id:'n2'}]})).toThrow('already assigned');
    s.execute(human,'apply',{graph_id:g.graph_id,base_revision:2,request_key:'claim',change_note:'',operations:[{op:'claim_task',node_id:'n2'}]});
    const graph=s.execute(human,'get',{graph_id:g.graph_id,view:'all'});
    expect(graph.nodes[0]).toMatchObject({status:'todo',direct_counts:{doing:1,total:1}});
    expect(graph.nodes[1].status).toBe('doing');
    const first=s.execute(human,'list',{assignee_type:'user',assignee_id:'u1',limit:1});
    expect(first.total).toBe(3);
    expect(first.items[0]).toHaveProperty('parent_path');
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='u1'").run();
    expect(s.execute(human,'list',{assignee_type:'user',assignee_id:'u1',limit:1,cursor:first.next_cursor}).items).toEqual([]);
  });
  it('counts all focus matches before cursor selection, rechecking access on every page', () => {
    const {db,service:s} = setup();
    const create = (title:string,status:string) => s.execute(human, 'create', {
      title, status, conversation_id:'chat', request_key:title, assignee:{type:'user',id:'u1'},
    });
    for (let i=0; i<7; i++) create('Work '+i,'doing');
    create('Finished','done');
    const all = s.execute(human,'focus',{scope:'mine'});
    const options = {scope:'mine',section:'active',limit:2};
    const first = s.execute(human,'focus',options);
    expect(first.counts).toMatchObject({active:7,completed:1});
    expect(first.completed).toEqual([]);
    expect(first.active).toEqual(all.active.slice(0,2));
    const next = {...options,cursor:first.next_cursors.active};
    expect(s.execute(human,'focus',next)).toMatchObject({active:all.active.slice(2,4),counts:first.counts});
    expect(s.execute(human,'focus',{...options,section:'completed'}).completed).toHaveLength(1);
    expect(() => s.execute(human,'focus',{...next,scope:'all'})).toThrow('Invalid cursor');
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='u1'").run();
    expect(s.execute(human,'focus',next)).toMatchObject({active:[],counts:{active:0,completed:0}});
  });

  it('filters each status column before its limit and binds cursors to that status set',()=>{
    const {db,service:s}=setup();
    const create=(title:string,status:string,key:string)=>s.execute(human,'create',{title,status,mode:'dag',conversation_id:'chat',request_key:key,assignee:{type:'user',id:'u1'}});
    const done=create('Column done','done','done');
    create('Column paused','paused','paused');
    for(let i=0;i<3;i++)create('Column todo '+i,'todo','todo'+i);
    s.execute(human,'apply',{graph_id:done.graph_id,base_revision:1,request_key:'deep-done',change_note:'',operations:[{op:'add_task',client_ref:'deep',container_id:'n1',title:'Column deep done',status:'done',assignee:{type:'user',id:'u1'}}]});
    const first=s.execute(human,'list',{query:'Column',statuses:'todo,paused',limit:2});
    expect(first.total).toBe(4);
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).toBeTruthy();
    const next=s.execute(human,'list',{query:'Column',statuses:'paused,todo',limit:2,cursor:first.next_cursor});
    expect(next.total).toBe(4);
    expect(new Set([...first.items,...next.items].map((item:any)=>item.graph_id)).size).toBe(4);
    expect([...first.items,...next.items].some((item:any)=>item.status==='paused')).toBe(true);
    expect(s.execute(human,'list',{statuses:'done',limit:1}).items[0].graph_id).toBe(done.graph_id);
    expect(s.execute(human,'list',{statuses:'done',assignee_type:'user',assignee_id:'u1'}).total).toBe(2);
    expect(()=>s.execute(human,'list',{query:'Column',statuses:'done',cursor:first.next_cursor})).toThrow('Invalid cursor');
    expect(()=>s.execute(human,'list',{statuses:'invented'})).toThrow('statuses');
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='u1'").run();
    expect(s.execute(human,'list',{statuses:'done',assignee_type:'user',assignee_id:'u1'})).toMatchObject({items:[],total:0});
  });

  it('creates single-card roots by default, upgrades in place to goal graphs, routes proposed approvals by dependency, omits doing_wake, and aggregates focus & nodes',()=>{
    const {db,ctx,service:s}=setup();
    // 1. Single-card root (mode defaults to none) with proposed status -> approve lands in doing for unblocked Agent assignee.
    const card=s.execute(agent,'create',{
      conversation_id:'chat',title:'调研自媒体 Bot 平台限制',description:'昨晚日记提到新构想；批准后先做只读调研输出对比文档',status:'proposed',
      assignee:{type:'agent',id:'a'},request_key:'single-proposed',
    });
    expect(card).toMatchObject({mode:'none',status:'proposed'});
    const approvedSingle=s.execute(human,'apply',{
      graph_id:card.graph_id,base_revision:1,request_key:'approve-single',change_note:'批准开工',
      operations:[{op:'approve_task',node_id:'n1'}],
    });
    expect(approvedSingle.status).toBe('doing');
    const snapshotAfterSingle=s.executionSnapshot(agent,'chat').items.find((item:any)=>item.graph_id===card.graph_id);
    expect(snapshotAfterSingle).not.toHaveProperty('doing_wake');
    expect(snapshotAfterSingle).toMatchObject({
      status:'doing',
      root_node_id:'n1',root_title:'调研自媒体 Bot 平台限制',
    });

    // 2. Single-card root upgraded in place to dag with blocked proposed sprout -> approve lands in todo, not doing.
    const goal=s.execute(human,'create',{conversation_id:'chat',title:'把 Nano 打磨成熟并推出去',description:'录出 3 分钟演示并邀请 10 位同路人试用',request_key:'goal-create',assignee:{type:'user',id:'u1'}});
    expect(goal.mode).toBe('none');
    s.execute(human,'apply',{
      graph_id:goal.graph_id,base_revision:1,request_key:'expand-goal',change_note:'展开阶段图',
      operations:[
        {op:'update_task',node_id:'n1',patch:{mode:'dag',status:'doing'}},
        {op:'add_task',client_ref:'demo',container_id:'n1',title:'录 3 分钟真实场景 Demo',status:'doing',assignee:{type:'user',id:'u1'}},
        {op:'add_task',client_ref:'seed',container_id:'n1',title:'整理首批 10 人内测邀请',description:'Demo 之后需要种子反馈；批准后起草邀请文案草稿',status:'proposed',assignee:{type:'agent',id:'a'}},
        {op:'add_dependency',from:'@demo',to:'@seed'},
      ],
    });
    const focusBefore=s.execute(human,'focus',{});
    expect(focusBefore.needs_you.map((n:any)=>n.title)).toContain('整理首批 10 人内测邀请');
    expect(focusBefore.goals.map((g:any)=>g.title)).toContain('把 Nano 打磨成熟并推出去');

    // Approve blocked proposed node -> lands in todo because predecessor @demo is not done yet.
    s.execute(human,'apply',{
      graph_id:goal.graph_id,base_revision:2,request_key:'approve-blocked',change_note:'先立项',
      operations:[{op:'approve_task',node_id:'n3'}],
    });
    expect(s.execute(human,'get',{graph_id:goal.graph_id,view:'all'}).nodes.find((n:any)=>n.id==='n3')).toMatchObject({status:'todo'});
    expect(s.execute(human,'get',{graph_id:goal.graph_id,view:'all'}).nodes.find((n:any)=>n.id==='n3').doing_wake).toBeUndefined();

    // Batch nodes endpoint enforces conversation ACL and returns live node card state.
    const batch=s.execute(human,'nodes',{refs:`${card.graph_id}:n1,${goal.graph_id}:n3`});
    expect(batch.items).toHaveLength(2);
    expect(s.execute({kind:'user',id:'u2'},'nodes',{refs:`${card.graph_id}:n1`}).items).toEqual([]);

    // Top-level ChatMessage.task_cards persists and enforces read ACL.
    const msg=ctx.messaging.publishAgent({kind:'gateway',node_id:'n',owner_id:'o1',node_epoch:1},'a','op-cards',{
      from_session_id:'s1',to:'conversation:chat',text:'早！这是候选提议卡',task_cards:[{graph_id:goal.graph_id,node_id:'n3'}],
    });
    expect(ctx.messaging.message(msg.message_id).task_cards).toEqual([{graph_id:goal.graph_id,node_id:'n3'}]);
    expect(ctx.messaging.records.historySummary('chat',msg.message_id).task_cards).toEqual([{graph_id:goal.graph_id,node_id:'n3'}]);
    void db;
  });

  it('includes both passed base_revision and current_revision in version_conflict error messages across execute and prepareWaits', async () => {
    const { service: s } = setup();
    const g = s.execute(human, 'create', { title: 'Conflict check', mode: 'dag', conversation_id: 'chat', request_key: 'c1' });
    s.execute(human, 'apply', {
      graph_id: g.graph_id,
      base_revision: 1,
      request_key: 'c2',
      change_note: 'bump',
      operations: [{ op: 'update_task', node_id: 'n1', patch: { title: 'Updated' } }],
    });

    const expectConflict = (err: unknown) => {
      expect(err).toMatchObject({
        code: 'version_conflict',
        details: { current_revision: 2 },
      });
      expect((err as Error).message).toContain('base_revision=1');
      expect((err as Error).message).toContain('current_revision=2');
    };

    try {
      s.execute(human, 'apply', {
        graph_id: g.graph_id,
        base_revision: 1,
        request_key: 'stale-apply',
        change_note: '',
        operations: [{ op: 'update_task', node_id: 'n1', patch: { title: 'Stale' } }],
      });
      expect.unreachable('expected version_conflict');
    } catch (err) {
      expectConflict(err);
    }

    await s
      .prepareWaits(human, 'apply', {
        graph_id: g.graph_id,
        base_revision: 1,
        request_key: 'stale-prepare',
        change_note: '',
        operations: [{ op: 'update_task', node_id: 'n1', patch: { title: 'Stale' } }],
      })
      .then(() => expect.unreachable('expected version_conflict'), expectConflict);
  });

});
