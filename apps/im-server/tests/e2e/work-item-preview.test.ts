import {DatabaseSync} from 'node:sqlite';
import {expect, it} from 'vitest';
import {bind, start} from './helpers.js';

it('bounds visible and changed Work item previews while keeping authorized exact bodies available', async () => {
  const f = await start();
  const g = await bind(f, 'work-preview-node');
  const main = 'preview-main';
  const turn = 'first';
  const path = `/im/v1/agents/global/work/sessions/${main}/turns/${turn}/items`;
  const large = '工具结果\n'.repeat(14000);
  const read = (suffix: string, token = f.tokens.bob) => f.http('GET', path + suffix, undefined, token);
  let seq = 0;
  async function append(facts: Array<[type: string, payload: object, turnId?: string]>) {
    const events = facts.map(([type, payload, turn_id]) => {
      const position = ++seq;
      return {seq: position, event_id: `preview-${position}`, root_agent_id: 'global', session_id: main, type, payload, turn_id};
    });
    const response = await g.frames.send('agent.work.append', {
      node_id: g.node, journal_id: 'preview', from_seq: events[0]!.seq, events,
    });
    expect(response.payload.through_seq).toBe(seq);
  }
  await append([
    ['session_registered', {scope: 'global_main'}],
    ['turn_started', {origin: 'inbox'}, turn],
    ['tool_start', {call_id: 'tool/with:separator', name: 'read'}, turn],
    ['tool_end', {call_id: 'tool/with:separator', name: 'read', presentation: {summary: large}}, turn],
    ['tool_start', {call_id: 'running', name: 'bash'}, turn],
    ...Array.from({length: 19}, (_, index): [string, object, string] => ['message', {message_id: `short-${index}`, text: 'small'}, turn]),
    ['session_linked', {parent_session_id: main, child_session_id: 'legacy-child', parent_tool_call_id: 'legacy'}],
  ]);
  const legacyId = 'tool:legacy';
  const db = new DatabaseSync(f.dbPath);
  try {
    db.prepare("UPDATE agent_work_items SET item_id=?,kind='tool',payload=? WHERE session_id=? AND turn_id=? AND item_id='message:short-18'")
      .run(legacyId, JSON.stringify({id: 'legacy', name: 'skill', status: 'completed', duration_ms: 52, output: large}), main, turn);
    db.exec("UPDATE users SET membership_status='pending',personal_space_enabled=1 WHERE id='outsider'");
  } finally { db.close(); }

  const first = (await read('?view=preview&limit=200')).body;
  expect(first.items).toHaveLength(20);
  const item = first.items[0];
  expect(item).toMatchObject({item_id: 'tool:tool/with:separator', detail_deferred: true, payload: {name: 'read', status: 'completed'}});
  expect(item.payload.output.length).toBeLessThan(large.length);
  expect(first.items[1]).toMatchObject({item_id: 'tool:running', payload: {name: 'bash', status: 'running'}});
  expect(first.items[1]).not.toHaveProperty('detail_deferred');
  expect(first.items.every((preview: unknown) => Buffer.byteLength(JSON.stringify(preview)) <= 4096)).toBe(true);

  const next = (await read(`?view=preview&after_seq=${first.next_cursor}`)).body;
  expect(next.items).toEqual([expect.objectContaining({item_id: legacyId, payload: expect.objectContaining({name: "skill", status: "completed", duration_ms: 52}), detail_deferred: true, has_exact_child: true})]);
  expect(next.items[0].payload.output).toBe(large.slice(0, 320));
  const currentDetail = '/' + encodeURIComponent(item.item_id);
  expect((await read(currentDetail)).body).toMatchObject({item_id: item.item_id, payload: {output: large}});
  expect((await read('/' + encodeURIComponent(legacyId))).body).toMatchObject({item_id: legacyId, payload: {output: large}});
  expect((await read('?limit=1')).body.items[0]).toMatchObject({payload: {output: large}});
  expect((await read(currentDetail, f.tokens.outsider)).status).toBe(403);
  expect((await read('?view=preview', f.tokens.outsider)).status).toBe(403);
  expect((await read('/not-in-turn')).status).toBe(404);

  // A replacement revision must preserve the item's original position, even with a large body.
  await append([['tool_end', {call_id: 'running', name: 'bash', presentation: {summary: large}}, turn]]);
  const changes = (await read(`?view=preview&after_revision=${first.revision}`)).body;
  expect(changes.items[0]).toMatchObject({
    item_id: 'tool:running', seq: first.items[1].seq, detail_deferred: true, payload: {status: 'completed'},
  });
  expect(changes.items.every((preview: unknown) => Buffer.byteLength(JSON.stringify(preview)) <= 4096)).toBe(true);
});

it('links each recorded launch or existing execution only once a corresponding trace is readable', async () => {
  const f = await start();
  const gateway = await bind(f, 'work-link-node');
  const base = '/im/v1/agents/global/work/sessions';
  const parent = 'origin';
  const items = `${base}/${parent}/turns/one/items`;
  let seq = 0;
  const append = async (facts: Array<[string, string, object, string?]>) => {
    const events = facts.map(([session_id, type, payload, turn_id]) => ({
      seq:++seq, event_id:`link-${seq}`, root_agent_id:'global', session_id, type, payload, turn_id,
    }));
    const res = await gateway.frames.send('agent.work.append', {node_id:gateway.node, journal_id:'links', from_seq:events[0]!.seq, events});
    expect(res.payload.through_seq).toBe(seq);
  };
  const result = (name: string, call_id: string, arguments_: object, extra = {}): [string,string,object,string] =>
    [parent,'tool_end',{name,call_id,arguments:arguments_,...extra},'one'];
  const linked = (session: string, call: string, turn: string): [string,string,object] => [parent,'session_linked',{
    parent_session_id:parent, child_session_id:session, workflow_run_id:'flow', title:session, parent_tool_call_id:call, child_turn_id:turn,
  }];
  const read = async (suffix: string) => (await f.http('GET',items+suffix,undefined,f.tokens.alice)).body;
  await append([
    [parent,'session_registered',{scope:'global_main'}],
    result('agent_creation','failed',{action:'create',agent_id:'step1'},{is_error:true}),
    result('agent_creation','created',{action:'create'}, {presentation:{detail:{status:'created',agent:{agent_id:'new-agent'},urls:{settings:'/settings/agents/new-agent'},note:'A'.repeat(6000)}}}),
    result('workflow','launch',{action:'launch'}),
    result('workflow','resume',{action:'control',control:'resume'}),
    result('workflow','list',{action:'list',agent_id:'step1'}),
    result('send_message','wake',{agent:'step1'}, {related_session_ids:['step1']}),
    result('interrupt_agent','stop',{agent:'step1'}, {related_session_ids:['step1'],presentation:{summary:'big '.repeat(2000)}}),
    result('anything','spoof',{agent_id:'step1'}, {presentation:{detail:{child_session_id:'step1',agent_id:'step1'}}}),
    linked('step1','launch','first'), linked('step2','launch','start'),
  ]);
  expect((await read('/tool:launch')).execution_links).toBeUndefined();
  const resume = await read('/tool:resume');
  expect(resume.execution_links_pending).toBe(true);
  expect(resume.execution_links).toBeUndefined();
  await append([
    ...['step1','step2'].map((step): [string,string,object] => [step,'session_registered',{
      scope:'workflow',parent_session_id:parent,workflow_run_id:'flow',child_agent_id:step,title:step,
    }]),
    ['step1','turn_started',{origin:'task'},'first'], ['step2','turn_started',{origin:'task'},'start'],
    linked('step1','wake','second'),
  ]);
  // A pre-existing first turn cannot stand in for a newly recorded wake.
  expect((await read('/tool:wake')).execution_links).toBeUndefined();
  await append([['step1','turn_started',{origin:'followup'},'second']]);
  const expected = {
    'tool:launch':[{kind:'child',session_id:'step1',turn_id:'first',title:'step1'},{kind:'child',session_id:'step2',turn_id:'start',title:'step2'}],
    'tool:wake':[{kind:'child',session_id:'step1',turn_id:'second',title:'step1'}],
    'tool:stop':[{kind:'related',session_id:'step1',title:'step1'}],
  };
  for (const suffix of ['?view=preview', '']) {
    const page = await read(suffix);
    const actual = Object.fromEntries(page.items.filter((i: any) => i.execution_links).map((i: any) => [i.item_id,i.execution_links]));
    expect(actual).toEqual(expected);
    expect(page.items.find((i: any) => i.item_id === 'tool:created').payload.created_agent_id).toBe('new-agent');
  }
  await append([linked('step2','resume','resumed'), ['step2','turn_started',{origin:'task'},'resumed']]);
  expect((await read('/tool:resume')).execution_links).toEqual([{kind:'child',session_id:'step2',turn_id:'resumed',title:'step2'}]);
  const dispatch = {parent_session_id:parent, call_id:'legacy-start', title:'Legacy worker', runtime:'codex', status:'running'};
  await append([
    result('delegate_worker','legacy-start',{action:'start'}),
    ['old-worker','worker_state',{...dispatch,turn_usage:{turn_id:'stats-only',total_tokens:12}}],
    ['old-worker','turn_started',{},'later-detailed'],
  ]);
  expect((await read('/tool:legacy-start')).execution_links).toBeUndefined();
  const focus = await f.http('GET',base+'/step1/turns/first',undefined,f.tokens.alice);
  expect(focus.body).toMatchObject({turn:{turn_id:'first',items:[],items_deferred:true},newer_turn_id:'second',older_turn_id:null});
  expect((await f.http('GET',base+'/step1/turns/missing',undefined,f.tokens.alice)).status).toBe(404);
});
