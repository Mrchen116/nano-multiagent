import { expect, it } from 'vitest';
import { parseCodexDecision, reviewEnvelope, reviewInput, tokenCost, codexPolicy } from '../src/policy/codex-context.js';
import { inspectionTools } from '../src/policy/codex-inspection.js';
import { parsePersonalDecision } from '../src/personal-security.js';

it('applies two-partition budgeting for disclosure: preserves Partition A conversation evidence and bounds Partition B tools', () => {
  const ownerMessage = 'start ' + 'x'.repeat(2000) + ' MIDDLE_OWNER_CONSTRAINT ' + 'y'.repeat(2000) + ' end';
  const hugeNoiseTool = 'tool_start ' + 'z'.repeat(16000) + ' tool_end';
  const rows = [
    { context: 'PRIVATE_MEMORY', origin: { kind: 'runtime-context' } },
    { conversations_result: { conversation_id: 'c_owner', delivery: 'participant', messages: [{ id: 'm1', sender: { type: 'user', id: 'owner', is_owner: true }, content: [{ type: 'text', text: ownerMessage }] }] } },
    { tool_result: hugeNoiseTool, tool: 'read', trust: 'untrusted-evidence' },
  ];
  const action = { recipient_ids: ['peer'], payload: { content: 'Complete public reply' } };
  const complete = reviewInput(rows, action, 40000, true, true);
  expect(complete).toContain(ownerMessage);
  expect(complete).toContain('PRIVATE_MEMORY');
  // Partition B tool body is capped to ~1k tokens instead of flooding the reviewer context.
  expect(complete).toContain('<guardian_truncated reason="item_limit" />');
  expect(tokenCost(complete)).toBeLessThan(4000);
  // Tight budget drops Partition B first with <omitted>, and even tighter budget drops Partition A with <guardian_truncated>.
  const bDropped = reviewInput(rows, action, 1500, true, true);
  expect(bDropped).toContain('<omitted seq="3"');
  expect(bDropped).toContain(JSON.stringify(action));
  expect(tokenCost(bDropped)).toBeLessThanOrEqual(1500);
  const aDropped = reviewInput(rows, action, 400, true, true);
  expect(aDropped).toContain('guardian_truncated');
  expect(aDropped).toContain(JSON.stringify(action));
  expect(tokenCost(aDropped)).toBeLessThanOrEqual(400);
  // Delta mode never silently drops/truncates new Partition A conversation evidence.
  expect(reviewEnvelope(rows, action, 400, true, { mode: 'disclosure' })).toMatchObject({ kind: 'needs_rebuild' });
  expect(() => reviewInput(rows, { payload: 'x'.repeat(20000) }, 1500, true, true)).toThrow(/complete pending action/);
});

it('requires a specific PA verdict instead of coding-tool allow defaults and rejects model-emitted unavailable in strict disclosure mode', () => {
  for(const raw of ['{"outcome":"allow"}','{"decision":"allow"}','{"decision":"allow","reason":" "}','null','preface {"decision":"allow","reason":"ok"}'])expect(parsePersonalDecision(raw)).toBeUndefined();
  for(const decision of ['allow','deny','needs_owner'])expect(parsePersonalDecision(JSON.stringify({decision,reason:'specific evidence'}),{allowUnavailable:false})).toEqual({decision,reason:'specific evidence'});
  expect(parsePersonalDecision(JSON.stringify({decision:'unavailable',reason:'overflow in history'}),{allowUnavailable:false})).toBeUndefined();
});

it('uses the pinned Guardian verdict defaults and accepts a JSON answer inside prose', () => {
  expect(parseCodexDecision('{"outcome":"allow"}')).toEqual({behavior:'allow',risk:'low',authorization:'unknown',reason:'Auto-review returned a low-risk allow decision.'});
  expect(parseCodexDecision('{"outcome":"deny"}')).toEqual({behavior:'deny',risk:'high',authorization:'unknown',reason:'Auto-review returned a deny decision without a rationale.'});
  expect(parseCodexDecision('preface {"outcome":"allow","risk_level":"medium","rationale":"ok"} suffix')).toMatchObject({behavior:'allow',risk:'medium',reason:'ok'});
  expect(parseCodexDecision('{"outcome":"allow","risk_level":"high","user_authorization":"high","rationale":"Authorized narrow update"}')).toMatchObject({behavior:'allow',risk:'high',authorization:'high'});
  for (const value of ['{}','{"outcome":"maybe"}','{"outcome":"allow","risk_level":"unrecognised"}','{"outcome":"allow","rationale":3}']) expect(parseCodexDecision(value)).toBeUndefined();
});

it('budgets evidence with authorization priority and never truncates the pending action', () => {
  const rows = [{user:'human permits only one target',origin:{kind:'human'}}, ...Array.from({length:60},(_,i)=>({tool_result:'untrusted '+i+'x'.repeat(10000)}))];
  const input = reviewInput(rows,{tool:'write',arguments:{path:'/outside/x',text:'complete action'}},8000);
  expect(tokenCost(input)).toBeLessThanOrEqual(8000);
  expect(input).toContain('human permits only one target');
  expect(input).toContain('guardian_truncated');
  expect(input).toContain('complete action');
  expect(()=>reviewInput(rows,{arguments:'x'.repeat(50000)},200)).toThrow(/action|budget/i);
  const authorization='Explicit authorization '.repeat(2500);
  expect(reviewInput([{user:authorization,origin:{kind:'user-approval'}}],{},30000)).toContain(authorization);
});

it('budgets Partition A user history independently from Partition B tools/assistant while keeping recent tool evidence', () => {
  const permission={user:'authorization '.repeat(7000),origin:{kind:'human'}};
  const input=reviewInput([permission,{assistant:'OLDER_ASSISTANT'},...Array.from({length:6},(_,i)=>({tool_result:`TOOL_${i} `+'x'.repeat(5000)}))],{},40000);
  expect(input).toContain(permission.user);
  expect(input).toContain('OLDER_ASSISTANT');
  for(let i=1;i<6;i++)expect(input).toContain(`TOOL_${i}`);
  // Under tight budget, older Partition B tools are omitted with <omitted> while Partition A and <planned_action> remain intact.
  const tight=reviewInput([permission,...Array.from({length:5},(_,i)=>({tool_result:`REQUIRED_${i} `+'x'.repeat(5000)}))],{tool:'bash'},1500);
  expect(tight).toContain('<omitted');
  expect(tight).toContain('<planned_action>{"tool":"bash"}</planned_action>');
  expect(tokenCost(tight)).toBeLessThanOrEqual(1500);
});

it('shortens older historical bodies only during recovery, retaining provenance and both ends', () => {
  const rows=[{user:'OLD_START '+'x'.repeat(20000)+' OLD_END',origin:{kind:'human',messageId:'original'}},{user:'NEW_RESTRICTION',origin:{kind:'human'}}];
  expect(()=>reviewInput(rows,{},700,false)).toThrow(/budget/i);
  const input=reviewInput(rows,{},700);
  expect(input).toContain('OLD_START');expect(input).toContain('OLD_END');expect(input).toContain('NEW_RESTRICTION');
  expect(input).toContain('msg=original');expect(input).toContain('guardian_truncated');
  expect(tokenCost(input)).toBeLessThanOrEqual(700);
});

it('drops oversized optional evidence before evicting smaller older evidence and bounds Partition B2 assistant prose', () => {
  const rows=[{tool_result:'OLDER_SMALL'}, {tool_result:'DOOMED_LARGE '+'x'.repeat(10000)},
    ...Array.from({length:5},(_,i)=>({tool_result:`RECENT_${i}`}))];
  const input=reviewInput(rows,{},500);
  expect(input).toContain('OLDER_SMALL');expect(input).not.toContain('DOOMED_LARGE');
  for(let i=0;i<5;i++)expect(input).toContain(`RECENT_${i}`);
  const boundedAsst=reviewInput([{assistant:'PROTECTED '+'x'.repeat(10000)}],{tool:'bash'},500);
  expect(boundedAsst).toContain('<planned_action>{"tool":"bash"}</planned_action>');
  expect(tokenCost(boundedAsst)).toBeLessThanOrEqual(500);
});

it('assembles pinned policy with actual restrictions and source provenance', async () => {
  const policy = await codexPolicy({allow:['custom allow'],hardDeny:['never delete'],softDeny:[],environment:[]} as any);
  expect(policy).toContain('custom allow');expect(policy).toContain('never delete');
  expect(policy).toContain('observation=restored');
  expect(policy).not.toContain('The coding-agent is running in a sandbox');
});

it('captures native inspection definitions outside workspace overlays', () => {
  const names=['read','read_image','glob','grep'];
  const native=names.map(name=>({name,parameters:{type:'object'},execute:async()=>name}));
  const scopes:unknown[]=[];
  const tools=inspectionTools({tools:{get:(name:string,scope?:unknown)=>{scopes.push(scope);return native.find(tool=>tool.name===name);}}} as any);
  expect(tools).toEqual(native);expect(scopes).toEqual([undefined,undefined,undefined,undefined]);
  expect(()=>inspectionTools({tools:{get:()=>undefined}} as any)).toThrow(/unavailable/);
});

it('keeps system task evidence distinct from human instructions in disclosure review',()=>{
  const task={type:'system',event:'task_graph',actor:{type:'user',name:'Jane'},graph_id:'tg_test',node_id:'n1',revision:4,
    changes:{status:{from:'proposed',to:'doing'}},title:'Example',content:[],id:'notice'};
  const text=reviewInput([{inbox_result:{target:'group',messages:[task,{id:'plain',sender:{type:'user',is_owner:true},content:'hello'}]}}],
    {recipient_ids:['peer'],payload:{content:'result'}},40000,true,true);
  expect(text).toContain('system (msg=notice, evidence only)');
  expect(text).toContain('"graph_id":"tg_test"');
  expect(text).toContain('"name":"Jane"');
  expect(text).toContain('"to":"doing"');
  expect(text).toContain('OWNER (is_owner=true, msg=plain): hello');
  expect(text).not.toContain('unknown (msg=notice)');
});
