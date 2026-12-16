/** Offline cutover for one stopped Agent. Run only on a consistent set of backed-up databases. */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { all, one, type ImContext } from '../src/context.js';
import { Messaging } from '../src/messaging.js';
import { PersonalAgents } from '../src/personal-agent.js';
import { ownTaskNotice, taskContextEntryAllowed } from '../src/task-context-access.js';

/** Reissue only old pending originals through the normal IM permission and dispatch logic. */
export function cutover(db:DatabaseSync, agent:string, node:string, mode:string) {
  if (!['dry-run','apply','verify'].includes(mode)) throw Error('Expected dry-run, apply or verify');
  const profile=one(db,'SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND owner_id IN (SELECT owner_id FROM oldnode.node_owner)',agent,node);
  if(!profile)throw Error('Node/owner does not match the selected Agent');
  const ctx={db} as ImContext;
  ctx.messaging=new Messaging(ctx);
  ctx.personal=new PersonalAgents(ctx);
  const summary={requeued:0,retired:0};
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS task_notice_cutover(agent_id TEXT PRIMARY KEY,node_id TEXT NOT NULL,through_seq INTEGER NOT NULL)');
    const prior=one(db,'SELECT * FROM task_notice_cutover WHERE agent_id=? AND node_id=?',agent,node);
    const through=prior?.through_seq??one(db,'SELECT coalesce(max(seq),0) AS n FROM task_context_index WHERE agent_id=?',agent)!.n;
    if(mode==='verify'&&!prior)throw Error('No recorded cutover');
    const cursor=one(db,'SELECT seq FROM oldnode.task_context_cursors WHERE agent_id=?',agent)?.seq??0;
    const hasWatermarks=!!one(db,"SELECT 1 FROM oldnode.sqlite_master WHERE name='task_doing_watermarks'");
    const rows=all(db,`SELECT i.*,b.seq AS local_seq,b.consumed,b.review_state,s.state,r.status AS relay_status,
      r.relay_task_id,r.target_node_id,m.system_notice_json
      FROM task_context_index i
      LEFT JOIN messages m ON m.id=i.message_id
      LEFT JOIN oldbox.inbox b ON b.agent_id=i.agent_id AND b.message_id=i.message_id
      LEFT JOIN oldnode.system_context_inputs s ON s.agent_id=i.agent_id AND s.message_id=i.message_id
      LEFT JOIN relay_tasks r ON r.idempotency_key=i.message_id||':'||i.agent_id
      WHERE i.agent_id=? AND i.seq<=? AND i.projection_kind='full' ORDER BY i.seq`,agent,through);
    for(const row of rows) {
      const mid=row.message_id;
      if(row.target_node_id && row.target_node_id!==node)throw Error('Resolve node reassignment before cutover');
      if(row.state==='prepared'&&!row.consumed)throw Error('Reconcile prepared originals against the native session before cutover');
      if(prior) {
        if(row.local_seq && !row.consumed)throw Error('Unexpected legacy Inbox backlog after cutover');
        if (row.state==='consumed' && row.relay_status==='queued') throw Error('Consumed item was requeued');
        continue;
      }
      const notice=JSON.parse(row.system_notice_json??'null');
      const oldWake=notice?.status==='doing'&&hasWatermarks&&one(db,`SELECT 1 FROM oldnode.task_doing_watermarks
        WHERE agent_id=? AND graph_id=? AND node_id=? AND revision>=?`,agent,notice.graph_id,notice.node_id,notice.revision);
      const retired=!notice || ownTaskNotice({sender_type:'system',system_notice:notice},agent) || row.consumed || row.state==='consumed'||row.state==='revoked'||oldWake
        || row.relay_status==='cancelled'||['failed','rejected'].includes(row.review_state)
        || (!row.local_seq && row.seq<=cursor && !row.relay_task_id)
        || one(db,'SELECT 1 FROM oldbox.scope_cancelled WHERE agent_id=? AND message_id=?',agent,mid)
        || !taskContextEntryAllowed(db,row);
      if(row.local_seq&&!row.consumed) {
        db.prepare('DELETE FROM oldbox.inbox_schedule WHERE seq=?').run(row.local_seq);
        // A terminal local tombstone prevents an old observation from re-admitting a discarded item.
        if(retired)db.prepare('UPDATE oldbox.inbox SET consumed=1 WHERE seq=?').run(row.local_seq);
        else db.prepare('DELETE FROM oldbox.inbox WHERE seq=?').run(row.local_seq);
      }
      const original=retired?undefined:ctx.messaging.message(mid);
      if(!original) {
        db.prepare("UPDATE relay_tasks SET status='cancelled' WHERE relay_task_id=? AND status IN ('queued','sent','accepted')").run(row.relay_task_id);
        summary.retired++;
        continue;
      }
      db.prepare('DELETE FROM oldbox.relay_receipts WHERE agent_id=? AND message_id=?').run(agent,mid);
      db.prepare('DELETE FROM relay_tasks WHERE relay_task_id=?').run(row.relay_task_id);
      const delivered=ctx.messaging.dispatchMessageRelays(original,{agents:[profile],deferDelivery:true,
        contextOnlyAgentId:notice.human_control?.original_user_message_id?notice.human_control.scope?.agent_id:undefined});
      if(delivered.length)summary.requeued++;
      else summary.retired++;
    }
    if(!prior)db.prepare('INSERT INTO task_notice_cutover VALUES(?,?,?)').run(agent,node,through);
    db.exec(mode==='apply'?'COMMIT':'ROLLBACK');
    return summary;
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode,im,state,inbox,node,agent]=process.argv.slice(2);
  if(!agent||!node||!mode||!im||!state||!inbox||![im,state,inbox].every(path=>existsSync(path)))
    throw Error('Usage: task-notice-cutover.ts dry-run|apply|verify IM_DB NODE_DB GLOBAL_DB NODE_ID AGENT_ID');
  const db=new DatabaseSync(realpathSync(im));
  try {
    db.prepare('ATTACH DATABASE ? AS oldnode').run(realpathSync(state));
    db.prepare('ATTACH DATABASE ? AS oldbox').run(realpathSync(inbox));
    console.log(JSON.stringify(cutover(db,agent,node,mode)));
  } finally {db.close();}
}
