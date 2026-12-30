import { decodeChatStream, type ChatEvent, type ChatStreamFact, type ChatStreamReceipt } from '@nano/product-contracts';
import type { WorkerPermissionCards } from './worker-permission-cards.js';
import type { DatabaseSync } from 'node:sqlite';
import { MessageRecords, withHumanApproval, type MessageEventFrame, type StreamMessageIdentity } from './message-records.js';
import { lifecycle, requireLifecycle } from './agent-lifecycle.js';
import { threadRootOrFail } from './threads.js';
import { fail, transaction } from './context.js';
import { ChatCommits } from './chat-commits.js';

export interface ChatConnection {node_id:string; owner_id:string; node_epoch:number}
interface Ports<C extends ChatConnection> {
  observeStart?(agent:string,message:string,source?:string,run?:string):void;
  observeEnd?(agent:string,message:string,outcome?:string,category?:string,elapsed?:number|null):void;
  workerPermissions: Pick<WorkerPermissionCards, 'create' | 'finish'>;
  directWriter?(connection:C,id:string,conversationId:string):boolean;
  requireAgent(connection:C,id:string):{agent_id:string;work_mode?:string};
  requirePersonalConversation(agentId:string,conversationId:string):void;
  agentUserId(agentId:string):string;
  resolveTarget(agentId:string,target:string):string;
  access(connection:C,conversationId:string,agentId:string):void;
  groupReply(messageId:string, options?:{deferDelivery?:boolean}):Array<{relay_task_id:string;target_node_id:string;payload_json:string;conversation_id:string}>|void;
  /** Broadcast a frame whose durable event already committed. */
  publishCommitted(frame:MessageEventFrame):void;
  /** Broadcast post-commit `conversation.unhidden` notices to awakened users. */
  publishUnhidden?(conversationId:string, userIds:string[]):void;
  /** Wake active PA bindings after a committed non-delta event. */
  wakePersonalEvent?(eventId:number):void;
  /** Notify thread title distiller after a committed completed thread reply. */
  onThreadReply?(messageId:string):void;
  /** Drain committed relay tasks to online nodes after transaction commit. */
  deliverRelays?(relays:Array<{relay_task_id:string;target_node_id:string;payload_json:string;conversation_id:string}>):void;
}
/** Apply authenticated stream facts without owning transport or the application container. */
export class ChatStreaming<C extends ChatConnection> {
  constructor(private readonly db:DatabaseSync,private readonly records:MessageRecords,private readonly ports:Ports<C>,
    private readonly commits = new ChatCommits(db)) {}

  /** Preserve frame order when leaving a stream or shutting down the gateway. */
  flush(): void {
    this.commits.flush();
  }

  /** Stop shared batching after settling already accepted writes. */
  shutdown(): void {
    this.commits.shutdown();
  }

  /** Decode before queueing, but check the node and writer inside the actual transaction. */
  enqueueDelta(c: C, value: unknown, validateConnection: () => void, bytes?: number): Promise<ChatStreamReceipt> {
    const p = this.decode(value);
    if (p.kind !== 'message_delta') fail(400, 'invalid_message');
    return this.commits.enqueue(bytes ?? Buffer.byteLength(JSON.stringify(value)), () => {
      validateConnection();
      const frame = this.append(c, p);
      return () => {
        if (frame) this.ports.publishCommitted(frame);
        return {kind:p.kind,run_id:p.run_id,message_id:p.message_id};
      };
    });
  }

  private append(c: C, p: Extract<ChatStreamFact,{kind:'message_delta'}>): MessageEventFrame | undefined {
    const identity = this.records.streamIdentity(p.message_id);
    this.requireStreamWriter(c,identity,p.lifecycle_revision);
    if (identity.delivery_status !== 'running') return;
    const text = p.delta_text ?? '';
    const offset = this.records.appendDelta(identity.id,text,p.idempotency_key);
    if (offset === null) return;
    return this.records.chatEvent(identity.conversation_id,identity.id,{
      type:'message.delta',data:{delta:text,delta_text:text,offset,idempotency_key:p.idempotency_key},
    },p.delivery_status??identity.delivery_status,false);
  }

  private decode(value: unknown): ChatStreamFact {
    try { return decodeChatStream(value); } catch (error) { fail(400,(error as Error).message); }
  }
  /** Reject malformed stable fields before consuming a retry key or writing any projection. */
  receive(connection:C,value:unknown):ChatStreamReceipt {
    this.flush();
    return this.apply(connection,this.decode(value));
  }
  private apply(c:C,p:ChatStreamFact):ChatStreamReceipt {
    const records=this.records,ports=this.ports;
    if(p.kind==='worker_permission_request') {
      ports.requireAgent(c,p.agent_id);
      requireLifecycle(this.db,p.agent_id,p.lifecycle_revision);
      return ports.workerPermissions.create(c,p);
    }
    if(p.kind==='turn_start') {
      const agent=ports.requireAgent(c,p.agent_id);
      requireLifecycle(this.db,agent.agent_id,p.lifecycle_revision);
      if(p.agent_user_id&&p.agent_user_id!==ports.agentUserId(agent.agent_id))fail(403,'agent_user_id does not match source Agent');
      const cid=p.conversation_id??ports.resolveTarget(agent.agent_id,p.to_user_id!);
      ports.requirePersonalConversation(agent.agent_id,cid);ports.access(c,cid,agent.agent_id);
      const transition=p.reply_process_transition;
      if(transition?.predecessor_message_id) {
        const previous=records.message(transition.predecessor_message_id);
        if(previous.conversation_id!==cid||previous.sender.id!==agent.agent_id)fail(403,'reply process predecessor must belong to source Agent');
      }
      if(p.thread_root_message_id)threadRootOrFail(this.db,cid,p.thread_root_message_id);
      const message=records.insert(cid,ports.agentUserId(agent.agent_id),'agent','',[],p.shadow_message_id??p.idempotency_key??null,'running',p.thread_root_message_id?{thread_root_id:p.thread_root_message_id}:{});
      if(p.background_returns)records.background(message.id,p.background_returns);
      if(transition) {
        if(transition.predecessor_message_id&&transition.include_handoff)this.apply(c,{kind:'reply_process',lifecycle_revision:p.lifecycle_revision,message_id:transition.predecessor_message_id,item:{item_id:`handoff:${transition.run_id}:${message.id}`,kind:'segment_handoff',run_id:transition.run_id,successor_message_id:message.id}});
        this.apply(c,{kind:'reply_process',lifecycle_revision:p.lifecycle_revision,message_id:message.id,item:{item_id:`revalidation:${transition.run_id}:${message.id}`,kind:'revalidation',run_id:transition.run_id,source_messages:transition.source_messages??[],predecessor_message_id:transition.predecessor_message_id??null,status:'running'}});
      }
      ports.observeStart?.(agent.agent_id,message.id,p.source_message_id,p.run_id);
      return {kind:p.kind,run_id:p.run_id,message_id:message.id,conversation_id:cid};
    }
    if(p.kind==='run_terminal_reconcile')return {kind:p.kind,run_id:p.run_id};
    if(p.kind==='message_delta') {
      const frame=transaction(this.db,()=>this.append(c,p));
      if(!frame)return {message_id:p.message_id};
      ports.publishCommitted(frame);
      return {kind:p.kind,run_id:p.run_id,message_id:p.message_id};
    }
    const m=records.message(p.message_id);
    this.requireStreamWriter(c,m,p.lifecycle_revision);
    const workerCard=m.permission_requests[0];
    if(workerCard?.worker) {
      if(p.kind!=='permission_resolved' || p.permission_request?.request_id!==workerCard.request_id ||
        p.session_id!==workerCard.session_id || p.run_id!==workerCard.run_id || p.agent_id!==workerCard.agent_id ||
        c.node_epoch!==workerCard.node_epoch || !p.decision) fail(409,'worker_request_identity_conflict');
      ports.workerPermissions.finish(m,p.decision);
      return {kind:p.kind,run_id:p.run_id,message_id:m.id};
    }
    let event:ChatEvent;
    switch(p.kind) {
      case 'message_completed': {
        const { frame, relays, unhiddenUserIds } = transaction(this.db, () => {
          const unhidden = records.complete(m, p);
          const completed = records.message(m.id);
          const completionEvent: ChatEvent = { type: 'message.completed', data: { ...completed, content: p.final_content ?? m.content } };
          const committedFrame = records.chatEvent(m.conversation_id, m.id, completionEvent, p.delivery_status ?? 'completed', false);
          const enqueued = completed.delivery_status === 'completed'
            ? (ports.groupReply(m.id, { deferDelivery: true }) ?? [])
            : [];
          return { frame: committedFrame, relays: enqueued, unhiddenUserIds: unhidden };
        });
        ports.observeEnd?.(m.sender.id,m.id,p.execution_outcome,p.execution_error,p.elapsed_ms);
        ports.publishCommitted(frame);
        if (unhiddenUserIds.length) ports.publishUnhidden?.(m.conversation_id, unhiddenUserIds);
        ports.wakePersonalEvent?.(frame.event_id);
        if (m.thread_root_message_id && (p.delivery_status ?? 'completed') === 'completed') {
          ports.onThreadReply?.(m.id);
        }
        if (relays.length) ports.deliverRelays?.(relays);
        return { kind: p.kind, run_id: p.run_id, message_id: m.id };
      }
      case 'message_discarded': {
        // The contract makes one committed fact of the row deletion, the replayable
        // tombstone and the projection rollback; the online broadcast follows the commit
        // so a rolled-back discard is never announced.
        const tombstone=transaction(this.db,()=>{
          records.discard(m.id);
          return records.chatEvent(m.conversation_id,null,{type:'message.discarded',data:{message_id:m.id,reason:p.reason,...(m.thread_root_message_id?{thread_root_message_id:m.thread_root_message_id}:{})}},'completed',false);
        });
        ports.publishCommitted(tombstone);
        return {message_id:m.id};
      }
      case 'thinking_segment': {
        const items=m.thinking,item={seq:p.process_seq??items.length,text:p.text??''};
        if(!items.some(existing=>existing.seq===item.seq))items.push(item);
        records.thinking(m.id,items);event={type:'thinking.segment',data:{segment:item,...item}};break;
      }
      case 'tool_call_upserted':case 'tool_call_completed': {
        const items=m.tool_calls,item=withHumanApproval({...p.tool_call,...(p.process_seq!==undefined?{seq:p.process_seq}:{})},m.permission_requests);
        const index=items.findIndex(existing=>existing.id===item.id);
        if(index<0)items.push(item);else {item.seq=items[index].seq??item.seq;items[index]={...items[index],...item};}
        records.tools(m.id,items);event={type:p.kind==='tool_call_completed'?'tool_call.completed':'tool_call.upserted',data:{tool_call:item}};break;
      }
      case 'permission_request':case 'permission_resolved': {
        const items=m.permission_requests,item=p.permission_request??p,id=item.request_id??p.request_id;
        let entry=items.find(existing=>existing.request_id===id);
        if(!entry){entry={...item,request_id:id};items.push(entry);}
        if(p.kind==='permission_request') {
          if(['submitted','resolved'].includes(entry.status??''))return {message_id:m.id};
          const agent=ports.requireAgent(c,m.sender.id);
          if(agent.work_mode!=='single_thread')fail(400,'global Agent does not expose chat permission cards');
          Object.assign(entry,{status:'pending',conversation_id:m.conversation_id,message_id:m.id,agent_id:agent.agent_id,node_id:c.node_id,node_epoch:c.node_epoch,lifecycle_revision:lifecycle(this.db,agent.agent_id).revision,run_id:p.run_id});
        }else Object.assign(entry,{status:'resolved',decision:p.decision});
        records.permissions(m.id,items,p.kind==='permission_request');event={type:p.kind==='permission_request'?'permission.request':'permission.resolved',data:{...entry,permission_request:entry}};break;
      }
      case 'reply_process': {
        const items=m.reply_process,index=items.findIndex(existing=>existing.item_id===p.item.item_id);
        if(index<0)items.push(p.item);else items[index]=p.item;
        records.process(m.id,items);event={type:'reply_process.upserted',data:{item:p.item}};break;
      }
      case 'run_heartbeat':
        if(m.awaiting_permission_at)records.heartbeat(m.id);
        event={type:'run.heartbeat',data:{source:p.source}};break;
    }
    records.chatEvent(m.conversation_id,m.id,event,p.delivery_status??m.delivery_status);
    return {kind:p.kind,run_id:p.run_id,message_id:m.id};
  }

  private requireStreamWriter(c:C,message:StreamMessageIdentity,revision:unknown):void {
    if(message.sender_type!=='agent')fail(403,'streaming message must belong to an Agent');
    const agentId=message.sender.id;
    if (this.ports.directWriter?.(c,agentId,message.conversation_id)) {
      requireLifecycle(this.db,agentId,revision,message.lifecycle_revision);
      return;
    }
    this.ports.requireAgent(c,agentId);
    requireLifecycle(this.db,agentId,revision,message.lifecycle_revision);
    this.ports.requirePersonalConversation(agentId,message.conversation_id);
    this.ports.access(c,message.conversation_id,agentId);
  }
}
