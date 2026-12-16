import {expect,it} from 'vitest';
import {taskNotices} from '../src/task-notifications.js';
const actor=(id:string)=>({type:'agent',id});
const node=(id:string,assignee:string|null=null,container_id:string|null=null)=>({id,title:'Task '+id,container_id,assignee:assignee?actor(assignee):null,status:'doing',description:'private requirements'});
const graph=(nodes:Record<string,unknown>[],dependencies:Record<string,string>[]=[] )=>({graph_id:'g',root_node_id:'root',revision:2,updated_at:'2026-10-30T00:00:00Z',nodes,dependencies});
const notice=(after:ReturnType<typeof graph>,before:ReturnType<typeof graph>)=>taskNotices(after,before,'Operator',ref=>ref?{display_name:'Person '+ref.id,user_id:ref.id}:null,()=>true);
it('states old and new assignment roles while preserving valid-member mentions',()=>{
  const [message]=notice(graph([node('a','new')]),graph([node('a','old')]));
  expect(message!.content).toContain('从 <mention type="user" target_id="old"/> 改派给 <mention type="user" target_id="new"/>');
  expect(message!.content).toContain('target_id="old"');expect(message!.content).toContain('target_id="new"');
  expect(message!.metadata).toMatchObject({
    title:'Task a', actor_display_name:'Operator', mentioned_user_ids:['old','new'], attention_actor_ids:['old','new'],
    previous_assignee:{type:'agent',id:'old',name:'Person old'}, assignee:{type:'agent',id:'new',name:'Person new'},
  });
  expect(message!.content.match(/<mention /g)).toHaveLength(2);
  expect(message!.content).not.toContain('Operator：');
});
it('locates original and new parents and directly affected owners even for an unassigned child',()=>{
  const parents=[node('old-parent','old-owner'),node('new-parent','new-owner')];
  const [message]=notice(graph([...parents,node('child',null,'new-parent')]),graph([...parents,node('child',null,'old-parent')]));
  expect(message!.content).toContain('所属父任务从 [Task old-parent]');expect(message!.content).toContain('变为 [Task new-parent]');
  expect(message!.metadata.task_refs).toEqual(['child','old-parent','new-parent'].map(node_id=>({graph_id:'g',node_id})));
  expect(message!.metadata.attention_actor_ids).toEqual([]);
});
it('identifies both directed dependency endpoints without copying full requirements or unrelated owners',()=>{
  const nodes=[node('a','a-owner'),node('b','b-owner'),node('unrelated','unrelated-owner')];
  const messages=notice(graph(nodes,[{from:'a',to:'b'}]),graph(nodes));expect(messages).toHaveLength(2);
  for(const message of messages){
    expect(message.content).toContain('已新增依赖 [Task a]');expect(message.content).toContain(' → [Task b]');
    expect(message.metadata.task_refs).toEqual(expect.arrayContaining([{graph_id:'g',node_id:'a'},{graph_id:'g',node_id:'b'}]));
    expect(message.metadata.attention_actor_ids).not.toContain('unrelated-owner');
    expect(message.content).not.toContain('private requirements');
  }
  expect(notice(graph(nodes),graph(nodes))).toEqual([]);
});

it('renders nine-status Chinese labels including proposed and backlog without undefined text',()=>{
  for (const [status,label] of [
    ['proposed','待拍板'],
    ['todo','待办'],
    ['doing','开始处理'],
    ['waiting','等待中'],
    ['in_review','提交待确认'],
    ['done','已完成'],
    ['paused','已暂缓'],
    ['backlog','先存着'],
    ['closed','已关闭'],
  ] as const) {
    const [message]=notice(graph([{...node('a','owner'),status}]),graph([{...node('a','owner'),status:status==='todo'?'doing':'todo'}]));
    expect(message!.content).toContain(label);
    expect(message!.content).not.toContain('undefined');
  }
});

it('retains the proposed change on human decisions with previous_status, while keeping creator-agent self-cleanup neutral', () => {
  const createdByPa = { type: 'agent', id: 'pa' };
  const humanAssignee = { type: 'user', id: 'u1' };
  const resolveActor = (ref: Record<string, any> | null) => ref ? { display_name: 'Actor ' + ref.id, user_id: ref.id } : null;

  for (const [nextStatus, expectedPhrase] of [
    ['closed', '未采纳'],
    ['backlog', '先存着'],
    ['todo', '批准了「[Task p1](/tasks/g?scope=root&node=p1)」，列入待办'],
    ['doing', '批准了「[Task p1](/tasks/g?scope=root&node=p1)」，开始处理'],
  ] as const) {
    const beforeDoc = graph([{ ...node('p1', null), assignee: humanAssignee, created_by: createdByPa, status: 'proposed' }]);
    const afterDoc = graph([{ ...node('p1', null), assignee: humanAssignee, created_by: createdByPa, status: nextStatus }]);
    const [msg] = taskNotices(afterDoc, beforeDoc, 'Owner', resolveActor, () => true, { kind: 'user', id: 'u1' });
    expect(msg!.content).toContain(expectedPhrase);
    expect(msg!.metadata).toMatchObject({
      previous_status: 'proposed',
      status: nextStatus,
      attention_actor_ids: [],
    });
  }

  // Human deleting an unassigned proposed card retains previous_status: 'proposed'.
  const [deletedByHuman] = taskNotices(
    graph([]),
    graph([{ ...node('p2', null), assignee: null, created_by: createdByPa, status: 'proposed' }]),
    'Owner',
    resolveActor,
    () => true,
    { kind: 'user', id: 'u1' },
  );
  expect(deletedByHuman!.content).toContain('删除了待拍板的提议「Task p2」，原链接已失效');
  expect(deletedByHuman!.metadata).toMatchObject({
    previous_status: 'proposed',
    status: null,
    attention_actor_ids: [],
  });

  // Ordinary todo -> closed does not label as rejected proposal.
  const [ordinaryClosed] = taskNotices(
    graph([{ ...node('t1', null), assignee: humanAssignee, created_by: createdByPa, status: 'closed' }]),
    graph([{ ...node('t1', null), assignee: humanAssignee, created_by: createdByPa, status: 'todo' }]),
    'Owner',
    resolveActor,
    () => true,
    { kind: 'user', id: 'u1' },
  );
  expect(ordinaryClosed!.content).toContain('已关闭');
  expect(ordinaryClosed!.content).not.toContain('未采纳');
  expect(ordinaryClosed!.metadata).toMatchObject({ previous_status: 'todo', status: 'closed' });

  // Creator Agent closing or deleting its own stale proposed card stays neutral and omits self attention loop.
  const [selfClosed] = taskNotices(
    graph([{ ...node('p3', 'pa'), created_by: createdByPa, status: 'closed' }]),
    graph([{ ...node('p3', 'pa'), created_by: createdByPa, status: 'proposed' }]),
    'Assistant',
    resolveActor,
    () => true,
    { kind: 'agent', id: 'pa' },
  );
  expect(selfClosed!.content).toContain('收起了过期提议');
  expect(selfClosed!.content).not.toContain('未采纳');
  expect(selfClosed!.metadata).toMatchObject({
    previous_status: 'proposed',
    status: 'closed',
    attention_actor_ids: [],
  });

  const [selfDeleted] = taskNotices(
    graph([]),
    graph([{ ...node('p4', 'pa'), created_by: createdByPa, status: 'proposed' }]),
    'Assistant',
    resolveActor,
    () => true,
    { kind: 'agent', id: 'pa' },
  );
  expect(selfDeleted!.content).toContain('删除了过期提议「Task p4」，原链接已失效');
  expect(selfDeleted!.metadata.attention_actor_ids).toEqual([]);
});

it('selects action recipients by the transition, suppressing the operator, duplicates and ineligible members',()=>{
  const parent=node('parent','manager');
  const child={...node('child','worker','parent'),created_by:actor('manager')};
  const changed=(status:string, before:string|null='doing',patch:Record<string,unknown>={}) =>
    notice(graph([parent,{...child,status,...patch}]),graph(before?[parent,{...child,status:before}]:[parent]))[0]!.metadata;
  expect(changed('proposed',null).mentioned_user_ids).toEqual([]);
  expect(changed('proposed',null,{proposed_for_user_id:'human'}).mentioned_user_ids).toEqual(['human']);
  expect(changed('todo',null).mentioned_user_ids).toEqual([]);
  expect(changed('doing',null).mentioned_user_ids).toEqual(['worker']);
  expect(changed('doing','paused').mentioned_user_ids).toEqual(['worker']);
  expect(changed('doing','doing',{title:'new'}).mentioned_user_ids).toEqual([]);
  expect(changed('doing','doing',{description:'new'}).mentioned_user_ids).toEqual(['worker']);
  expect(changed('doing','doing',{assignee:null})).toMatchObject({assignee:null,mentioned_user_ids:['worker']});
  expect(changed('paused').mentioned_user_ids).toEqual(['worker']);
  expect(changed('closed','waiting').mentioned_user_ids).toEqual(['worker']);
  expect(changed('closed','todo').mentioned_user_ids).toEqual([]);
  expect(changed('done').mentioned_user_ids).toEqual(['manager']);
  expect(changed('in_review').mentioned_user_ids).toEqual(['manager']);
  expect(notice(graph([parent]),graph([parent,child]))[0]!.metadata.mentioned_user_ids).toEqual(['worker']);
  const [msg]=taskNotices(graph([node('a','new')]),graph([node('a','old')]),'Worker',ref=>({user_id:ref!.id,display_name:'Same'}),uid=>uid!=='new',{kind:'agent',id:'old'});
  expect(msg!.metadata.mentioned_user_ids).toEqual([]);
  expect(msg!.content).not.toContain('<mention');
});

it('reads as an action by the operator from creation through start and reassignment',()=>{
  const todo={...node('a','zen'),title:'青柠周报986',status:'todo'};
  const active={...todo,status:'doing'};
  const next={...active,assignee:actor('growth')};
  const render=(after:typeof todo,before?:typeof todo)=>taskNotices(graph([after]),before?graph([before]):null,'Test User',
    ref=>ref?{user_id:ref.id,display_name:ref.id==='zen'?'禅':'Nano Growth'}:null,()=>true,{kind:'user',id:'user'})[0]!;
  const title='「[青柠周报986](/tasks/g?scope=root&node=a)」';
  const created=render(todo);
  expect(created.content).toBe('Test User 创建了待办'+title+'，由 禅 负责');
  expect(created.metadata.mentioned_user_ids).toEqual([]);
  expect(render(active,todo).content).toBe('Test User 让 <mention type="user" target_id="zen"/> 开始处理'+title);
  expect(render(next,active).content).toBe('Test User 把'+title+'从 <mention type="user" target_id="zen"/> 改派给 <mention type="user" target_id="growth"/>');
  expect(render(active,{...todo,status:'paused'}).content).toBe('Test User 让 <mention type="user" target_id="zen"/> 继续处理'+title);
});

it('does not ask the operator to start their own work or lose a simultaneous handoff',()=>{
  const own={...node('a','pa'),created_by:actor('pa')};
  const proposal={...own,status:'proposed'};
  const pa={kind:'agent' as const,id:'pa'};
  const resolve=(ref:Record<string,unknown>|null)=>ref?{user_id:ref.id,display_name:ref.id}:null;
  const title='「[Task a](/tasks/g?scope=root&node=a)」';
  const [created]=taskNotices(graph([proposal]),null,'PA',resolve,()=>true,pa);
  expect(created!.content).toBe('PA 提出了'+title+'，待拍板');
  expect(created!.metadata.mentioned_user_ids).toEqual([]);
  const forOwner={...proposal,proposed_for_user_id:'owner'};
  const [mine]=taskNotices(graph([forOwner]),null,'PA',resolve,()=>true,pa);
  const [open]=taskNotices(graph([{...forOwner,assignee:null}]),null,'PA',resolve,()=>true,pa);
  expect(mine!.content).toBe('PA 提议由自己负责'+title+'，待拍板。<mention type="user" target_id="owner"/>');
  expect(open!.content).toBe('PA 提出了'+title+'，待拍板。<mention type="user" target_id="owner"/>');
  expect(mine!.metadata.mentioned_user_ids).toEqual(['owner']);
  const [started]=taskNotices(graph([own]),graph([{...own,status:'todo'}]),'PA',resolve,()=>true,pa);
  expect(started!.content).toBe('PA 开始处理'+title);
  const [approved]=taskNotices(graph([node('a','worker')]),graph([proposal]),'Owner',resolve,()=>true,{kind:'user',id:'user'});
  expect(approved!.content).toBe('Owner 批准了'+title+'，由 <mention type="user" target_id="worker"/> 接替 pa 处理');
  expect(approved!.metadata.mentioned_user_ids).toEqual(['worker']);
});

it('records proposal decision changes even when no other field changes',()=>{
  const proposal={...node('a','worker'),status:'proposed'};
  const first={...proposal,proposed_for_user_id:'one'};
  const second={...proposal,proposed_for_user_id:'two'};
  const changed=notice(graph([second]),graph([first]));
  expect(changed).toHaveLength(1);
  expect(changed[0]!.content).toBe('Operator 把「[Task a](/tasks/g?scope=root&node=a)」的拍板人从 Person one 改为 <mention type="user" target_id="two"/>');
  expect(changed[0]!.metadata).toMatchObject({change_kinds:['proposed_for'],mentioned_user_ids:['two'],
    previous_proposed_for:{type:'user',id:'one'},proposed_for:{type:'user',id:'two'}});
  expect(notice(graph([first]),graph([proposal]))[0]!.metadata.mentioned_user_ids).toEqual(['one']);
  const cleared=notice(graph([proposal]),graph([first]))[0]!;
  expect(cleared.metadata).toMatchObject({proposed_for:null,mentioned_user_ids:[]});
  expect(cleared.content).not.toContain('<mention');
  expect(notice(graph([first]),graph([first]))).toEqual([]);
  const [combined]=notice(graph([{...second,title:'changed'}]),graph([first]));
  expect(combined!.metadata.change_kinds).toEqual(expect.arrayContaining(['title','proposed_for']));
  expect(combined!.content.match(/<mention /g)).toHaveLength(1);
});

it('mentions only the previous worker on doing to todo, including a simultaneous reassignment',()=>{
  const active=node('a','old');
  const todo={...active,status:'todo'};
  const [msg]=notice(graph([todo]),graph([active]));
  expect(msg!.content).toContain('退回待办');
  expect(msg!.metadata).toMatchObject({change_kinds:['status'],previous_status:'doing',status:'todo',mentioned_user_ids:['old']});
  const [both]=notice(graph([{...todo,assignee:actor('new')}]),graph([active]));
  expect(both!.metadata.mentioned_user_ids).toEqual(['old']);
  expect(both!.content).toContain('退回待办');
  expect(both!.content.match(/<mention /g)).toHaveLength(1);
  expect(both!.content).not.toContain('开始处理');
  const [self]=taskNotices(graph([todo]),graph([active]),'Worker',r=>({user_id:r!.id}),()=>true,{kind:'agent',id:'old'});
  expect(self!.metadata.mentioned_user_ids).toEqual([]);
  expect(notice(graph([todo]),graph([{...active,status:'proposed'}]))[0]!.metadata.mentioned_user_ids).toEqual([]);
});
