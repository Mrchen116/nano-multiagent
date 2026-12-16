/** Offline cutover for one stopped Agent. Run only on a consistent set of backed-up databases. */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { all, one, type ImContext } from '../src/context.js';
import { Messaging } from '../src/messaging.js';
import { PersonalAgents } from '../src/personal-agent.js';
import { ownTaskNotice, taskContextEntryAllowed, taskContextEligible } from '../src/task-context-access.js';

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
    // Legacy versions indexed only attention recipients. Include actual pending
    // Relay/Inbox recipients, never the current group roster or unrelated history.
    if (!prior) {
      db.prepare(`INSERT OR IGNORE INTO task_context_index(agent_id,message_id,conversation_id,projection_kind)
        SELECT ?,m.id,m.conversation_id,'full' FROM messages m JOIN (
          SELECT message_id FROM relay_tasks WHERE target_node_id=? AND status IN ('queued','sent','accepted')
            AND json_extract(payload_json,'$.agent_id')=?
          UNION SELECT message_id FROM oldbox.inbox WHERE agent_id=? AND consumed=0
          UNION SELECT message_id FROM oldnode.system_context_inputs WHERE agent_id=? AND state='prepared'
        ) recipient ON recipient.message_id=m.id
        WHERE m.sender_type='system' AND json_extract(m.system_notice_json,'$.kind')='task_graph'
          AND NOT EXISTS (SELECT 1 FROM task_context_index i WHERE i.agent_id=? AND i.message_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM task_context_revocations v JOIN task_context_index i ON v.message_id=i.message_id
            WHERE i.agent_id=? AND i.conversation_id=m.conversation_id AND v.created_at>=m.created_at)
        ORDER BY m.rowid`).run(agent,node,agent,agent,agent,agent,agent);
    }
    const through=prior?.through_seq??one(db,'SELECT coalesce(max(seq),0) AS n FROM task_context_index WHERE agent_id=?',agent)!.n;
    if(mode==='verify'&&!prior)throw Error('No recorded cutover');
    if(prior && one(db,`SELECT 1 FROM relay_tasks r JOIN messages m ON m.id=r.message_id
      WHERE r.target_node_id=? AND json_extract(r.payload_json,'$.agent_id')=?
      AND r.status IN ('queued','sent','accepted') AND m.sender_type='system' AND json_extract(m.system_notice_json,'$.kind')='task_graph'
      AND NOT EXISTS(SELECT 1 FROM task_context_index i WHERE i.agent_id=? AND i.message_id=m.id)`,node,agent,agent))
      throw Error('Unindexed pending Task relay remains');
    const cursor=one(db,'SELECT seq FROM oldnode.task_context_cursors WHERE agent_id=?',agent)?.seq??0;
    const hasWatermarks=!!one(db,"SELECT 1 FROM oldnode.sqlite_master WHERE name='task_doing_watermarks'");
    const rows=all(db,`SELECT i.*,b.seq AS local_seq,b.consumed,b.review_state,s.state,r.status AS relay_status,
      r.relay_task_id,r.target_node_id,m.system_notice_json,m.thread_root_id,m.content,m.created_at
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
        if (row.relay_status==='queued') {
          const relay=one(db,'SELECT * FROM relay_tasks WHERE relay_task_id=?',row.relay_task_id)!;
          const payload=JSON.parse(relay.payload_json);
          if(!ctx.messaging.relayEligible(relay,payload))throw Error('Ineligible relay after cutover');
          const expected=ctx.messaging.messageMentionedAgents(ctx.messaging.message(mid)).includes(agent);
          if(payload.metadata.explicit_mentioned_agent_ids?.includes(agent)!==expected)throw Error('Lost mention after cutover');
        }
        if (row.state==='consumed' && row.relay_status==='queued') throw Error('Consumed item was requeued');
        continue;
      }
      const notice=JSON.parse(row.system_notice_json??'null');
      const oldWake=notice?.status==='doing'&&hasWatermarks&&one(db,`SELECT 1 FROM oldnode.task_doing_watermarks
        WHERE agent_id=? AND graph_id=? AND node_id=? AND revision>=?`,agent,notice.graph_id,notice.node_id,notice.revision);
      // Before structured mentions, IM froze both the action IDs and escaped XML tokens.
      // Neither a title nor being named only in the old attention list is an @.
      const retired=!notice || ownTaskNotice({sender_type:'system',system_notice:notice},agent) || row.consumed || row.state==='consumed'||row.state==='revoked'||oldWake
        || row.relay_status==='cancelled'||['failed','rejected'].includes(row.review_state)
        || (!row.local_seq && row.seq<=cursor && !row.relay_task_id)
        || one(db,'SELECT 1 FROM oldbox.scope_cancelled WHERE agent_id=? AND message_id=?',agent,mid)
        || !taskContextEligible(db,agent,row.conversation_id)
        || one(db,"SELECT 1 FROM task_context_index WHERE agent_id=? AND conversation_id=? AND projection_kind='revoked' AND seq>?",agent,row.conversation_id,row.seq);
      if (!retired && !Array.isArray(notice.mentioned_user_ids)) {
        const verified = ctx.messaging.mentionedUsers(row.conversation_id,row.content).filter(user=>{
          const id=user.username.startsWith('agent:')?user.username.slice(6):user.id;
          return notice.attention_actor_ids?.includes(id);
        });
        // Add the verified projection for PA admission and historical lookup; leave content intact.
        db.prepare("UPDATE messages SET system_notice_json=json_set(system_notice_json,'$.mentioned_user_ids',json(?)) WHERE id=?")
          .run(JSON.stringify(verified.map(user=>user.id)),mid);
      }
      if(!retired && row.thread_root_id) {
        const user=one(db,"SELECT id FROM users WHERE username=?", "agent:"+agent);
        const ids=one(db,"SELECT json_extract(system_notice_json,'$.mentioned_user_ids') AS ids FROM messages WHERE id=?",mid)?.ids;
        if(user && ids && JSON.parse(ids).includes(user.id)) {
          // Never override an explicit unfollow that may postdate the historical assignment.
          db.prepare(`INSERT OR IGNORE INTO thread_follows(conversation_id,root_message_id,user_id,following,followed_at)
            SELECT ?,?,?,1,? WHERE EXISTS (SELECT 1 FROM conversation_participants WHERE conversation_id=? AND user_id=?)`)
            .run(row.conversation_id,row.thread_root_id,user.id,row.created_at,row.conversation_id,user.id);
        }
      }
      const discard=retired || !taskContextEntryAllowed(db,row);
      if(row.local_seq&&!row.consumed) {
        db.prepare('DELETE FROM oldbox.inbox_schedule WHERE seq=?').run(row.local_seq);
        // A terminal local tombstone prevents an old observation from re-admitting a discarded item.
        if(discard)db.prepare('UPDATE oldbox.inbox SET consumed=1 WHERE seq=?').run(row.local_seq);
        else db.prepare('DELETE FROM oldbox.inbox WHERE seq=?').run(row.local_seq);
      }
      const original=discard?undefined:ctx.messaging.message(mid);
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
