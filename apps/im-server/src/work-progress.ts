import type {AgentWait,NodeProgress,WorkProgress} from '@nano/product-contracts';
import {all,one,type ImContext} from './context.js';
import type {Connection} from './gateway.js';
import {canViewAgentWork} from './identity.js';
import {readAgentStatusSignals} from './agent-status.js';

const quietAfter=60_000;
type Observation={connection:Connection; value:NodeProgress; timer?:NodeJS.Timeout; visible?:'ordinary'|AgentWait['kind']};

/** A volatile projection. The durable main turn and its message links always win. */
export class LiveWork {
  private current=new Map<string,Observation>();
  private revisions=new WeakMap<Connection,Map<string,number>>();
  constructor(private ctx:ImContext,private confirmed:(root:string,connection:Connection,session:string)=>boolean,
    private changed:(root:string,node:string)=>void) {}

  receive(connection:Connection,root:string,value:NodeProgress|{revision:number}) {
    if (this.ctx.gateway.nodes.get(connection.node_id)!==connection) return;
    let revisions=this.revisions.get(connection);
    if (!revisions) this.revisions.set(connection,revisions=new Map());
    if ((revisions.get(root)??-1)>=value.revision) return;
    revisions.set(root,value.revision);
    const old=this.current.get(root);
    const same=old && 'session_id' in value && old.value.session_id===value.session_id && old.value.turn_id===value.turn_id;
    if (old && !same) this.remove(root,old);
    if (!('session_id' in value)) return;
    if (old) clearTimeout(old.timer);
    this.current.set(root,{connection,value,visible:same?old?.visible:undefined});
    this.refresh(root,true);
  }

  sync(connection:Connection) {
    for (const [root,entry] of this.current) if (entry.connection===connection) this.refresh(root);
  }

  disconnect(connection:Connection) {
    for (const [root,entry] of this.current) if (entry.connection===connection) this.remove(root,entry);
  }

  private remove(root:string,entry:Observation) {
    clearTimeout(entry.timer);
    this.current.delete(root);
    if (entry.visible) this.changed(root,entry.connection.node_id);
    if (entry.visible && entry.visible!=='ordinary') this.receipts(entry.value);
  }

  private receipts({session_id,turn_id}:NodeProgress) {
    const rows=all(this.ctx.db,`SELECT DISTINCT m.conversation_id,m.sender_user_id FROM direct_message_turns d
      JOIN messages m ON m.id=d.message_id WHERE d.session_id=? AND d.turn_id=? AND d.replied=0`,session_id,turn_id);
    for (const {conversation_id,sender_user_id} of rows) this.ctx.gateway.broadcast([sender_user_id],{
      op:'event',event_type:'message.receipts_changed',conversation_id,data:{conversation_id},
    });
  }

  refresh(root:string,updated=false) {
    const entry=this.current.get(root);
    if (!entry) return;
    const state=this.read(root);
    const kind=!state?undefined:state.retry?'retrying':state.quiet?'quiet':'ordinary';
    const previous=entry.visible;
    entry.visible=kind;
    if (kind!==previous || (updated && kind)) this.changed(root,entry.connection.node_id);
    if (kind!==previous && (kind==='quiet'||kind==='retrying'||previous==='quiet'||previous==='retrying'))
      this.receipts(entry.value);
    clearTimeout(entry.timer);
    if (state && kind==='ordinary') {
      entry.timer=setTimeout(()=>this.refresh(root),quietAfter-(state.server_ms-state.since_ms)).unref();
    }
  }

  read(root:string,owner=false):WorkProgress|undefined {
    const entry=this.current.get(root);
    if (!entry) return;
    const {value,connection}=entry;
    const {session_id,turn_id,native_turn,phase,since_ms,retry}=value;
    if (!this.confirmed(root,connection,session_id)) return;
    const turn=one(this.ctx.db,`SELECT turn_id,json_extract(payload,'$.status') AS status
      FROM agent_work_turns WHERE session_id=? ORDER BY seq DESC LIMIT 1`,session_id);
    if (turn?.turn_id!==turn_id || turn.status!=='running') return;
    const {lifecycle_disabled,lifecycle_stopping}=readAgentStatusSignals(this.ctx.db,root);
    if (lifecycle_disabled||lifecycle_stopping) return;
    if (retry && one(this.ctx.db,"SELECT 1 FROM agent_work_events WHERE event_id=?",session_id+':retry:'+retry.segment_id)) return;
    const server_ms=Date.now();
    const stop_target=owner && retry && phase==='retrying' ?
      {session_id,turn_id,native_turn,segment_id:retry.segment_id,node_epoch:connection.node_epoch}:undefined;
    return {session_id,turn_id,phase,since_ms,server_ms,quiet:!retry && server_ms-since_ms>=quietAfter,retry,stop_target};
  }

  agentWait(root:string,session_id:string,turn_id:string,viewer:string):AgentWait|undefined {
    const active=this.read(root);
    if (!active || active.session_id!==session_id || active.turn_id!==turn_id || !(active.quiet||active.retry)) return;
    const profile=one(this.ctx.db,'SELECT * FROM agent_profiles WHERE agent_id=?',root);
    const allowed=canViewAgentWork(this.ctx.db,this.ctx.identity.user(viewer),profile);
    return {kind:active.retry?'retrying':'quiet',since_ms:active.since_ms,server_ms:active.server_ms,
      ...(active.retry && {reason:active.retry.reason}),...(allowed && {session_id,turn_id})};
  }
}
