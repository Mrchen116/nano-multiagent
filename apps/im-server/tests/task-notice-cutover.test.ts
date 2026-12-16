import {expect,it} from 'vitest';
import {fixture} from './control-fixture.js';
import {Messaging} from '../src/messaging.js';
import {cutover} from '../scripts/task-notice-cutover.js';

it('requeues an old unconsumed Task exactly once while keeping confirmed and self actions quiet',()=>{
  const {db,ctx}=fixture();
  ctx.messaging=new Messaging(ctx);
  db.exec(`
    ATTACH ':memory:' AS oldnode;
    ATTACH ':memory:' AS oldbox;
    CREATE TABLE oldnode.node_owner(owner_id TEXT);
    INSERT INTO oldnode.node_owner VALUES ('o1');
    CREATE TABLE oldnode.task_doing_watermarks(agent_id,graph_id,node_id,revision);
    CREATE TABLE oldnode.system_context_inputs(agent_id,message_id,state);
    CREATE TABLE oldnode.task_context_cursors(agent_id,seq);
    CREATE TABLE oldbox.inbox(seq INTEGER PRIMARY KEY,agent_id,message_id,consumed,review_state,payload);
    CREATE TABLE oldbox.inbox_schedule(seq);
    CREATE TABLE oldbox.scope_cancelled(agent_id,message_id);
    CREATE TABLE oldbox.relay_receipts(agent_id,message_id);
  `);
  const make=(id:string)=>ctx.messaging.persistTaskNotice('chat','u1','old notification',{
    kind:'task_graph',graph_id:id,node_id:'n1',revision:1,change_kinds:['status'],status:'doing',
    actor:{type:'user',id:'u1'},attention_actor_ids:['a'],
  }).id;
  const pending=make('pending'),done=make('done'),self=make('self');
  db.prepare("UPDATE messages SET system_notice_json=json_set(system_notice_json,'$.actor.type','agent','$.actor.id','a') WHERE id=?").run(self);
  db.prepare("INSERT INTO oldnode.task_doing_watermarks VALUES('a','done','n1',1)").run();
  db.prepare("INSERT INTO oldnode.system_context_inputs VALUES('a',?,'prepared')").run(pending);
  db.exec("UPDATE relay_tasks SET status='completed'");
  expect(()=>cutover(db,'a','n','apply')).toThrow(/prepared/);
  expect(db.prepare("SELECT count(*) n FROM relay_tasks WHERE status='queued'").get()?.n).toBe(0);
  db.exec("DELETE FROM oldnode.system_context_inputs");
  expect(cutover(db,'a','n','dry-run')).toMatchObject({requeued:1,retired:2});
  expect(db.prepare("SELECT count(*) n FROM relay_tasks WHERE status='queued'").get()?.n).toBe(0);
  expect(cutover(db,'a','n','apply')).toMatchObject({requeued:1,retired:2});
  expect(cutover(db,'a','n','apply')).toMatchObject({requeued:0,retired:0});
  expect(cutover(db,'a','n','verify')).toMatchObject({requeued:0,retired:0});
  expect(db.prepare("SELECT message_id FROM relay_tasks WHERE status='queued'").all()).toEqual([{message_id:pending}]);
  expect(db.prepare("SELECT COUNT(*) n FROM messages WHERE id IN (?,?,?)").get(pending,done,self)?.n).toBe(3);
});
