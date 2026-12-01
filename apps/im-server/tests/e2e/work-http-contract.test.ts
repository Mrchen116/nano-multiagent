import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { workHttp, workReads, type WorkRead } from '@nano/product-contracts/im-work-http';
import { start, bind } from './helpers.js';

it('round-trips Work summary, preview and detail through the Web encoder and scoped IM projections', async () => {
  const center = await start(), gateway = await bind(center);
  const session = 'session / 1', turn = 'turn # 1', target = {agent_id:'global',session_id:session,turn_id:turn};
  const events = [
    {type:'session_registered',payload:{scope:'global_main'}},
    {type:'turn_start',turn_id:turn,payload:{origin:'inbox'}},
    {type:'tool_start',turn_id:turn,payload:{call_id:'test-call',name:'read'}},
    {type:'turn_end',turn_id:turn,payload:{completed:true,usage:{output:12}}},
  ].map((event,index)=>({...event, event_id:'test-'+index,seq:index+1,session_id:session,root_agent_id:'global'}));
  const receipt = await gateway.frames.send('agent.work.append',{node_id:gateway.node,journal_id:'test',from_seq:1,events});
  expect(receipt.payload.through_seq).toBe(4);
  function send<T>(request:WorkRead<T>,token=center.tokens.alice) {
    const headers=new Headers(request.init.headers);
    headers.set('Authorization','Bearer '+token);
    return fetch(center.base+request.path,{...request.init,headers});
  }
  async function read<T>(request:WorkRead<T>) {
    const result=await send(request);
    expect(result.status,request.path).toBe(200);
    return request.decode(await result.json());
  }
  const overview=await read(workReads.view('global',{view:'summary',catalog:'separate',timeline:'combined'}));
  expect(overview).toMatchObject({main_session_id:session,turns:[{turn_id:turn,items_deferred:true}]});
  expect((await read(workReads.activity('global'))).main_session_id).toBe(session);
  expect((await read(workReads.delegation('global',{window:'2h',limit:8}))).window).toBe('2h');
  expect((await read(workReads.catalog('global',{}))).sessions).toBeDefined();
  expect((await read(workReads.session('global',session))).scope).toBe('global_main');
  expect((await read(workReads.turns('global',session,{view:'summary',catalog:'separate'}))).turns[0]?.status).toBe('completed');
  expect((await read(workReads.turn('global',session,turn))).turn.turn_id).toBe(turn);
  expect((await read(workReads.controls('global',session,0))).items).toEqual([]);
  expect((await read(workReads.focus('global','missing',true))).focus).toBeNull();
  const rows=await read(workReads.items(target,{view:'preview',after_seq:0,limit:1}));
  expect(rows.items[0]).toMatchObject({kind:'tool',payload:{name:'read'}});
  const detail=await read(workReads.item(target,rows.items[0]!.item_id));
  expect(detail.item_id).toBe(rows.items[0]!.item_id);
  expect((await send(workHttp.permission.request({params:{agent_id:'global',request_id:'missing'},body:{decision:'deny'}}))).status).toBe(409);

  // Corrupt one disposable persisted projection. The handler must reject it before the client receives a successful response.
  const db = new DatabaseSync(center.dbPath);
  try {
    db.prepare("UPDATE agent_work_turns SET payload=json_set(payload,'$.status',314) WHERE session_id=? AND turn_id=?").run(session,turn);
    expect((await send(workReads.turn('global',session,turn))).status).toBe(500);
  } finally {db.close();}
},45_000);
