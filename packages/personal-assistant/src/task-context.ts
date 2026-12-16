import {createHash,randomUUID} from 'node:crypto';
import type {AgentConfiguration,RelayInput,RuntimePort,SessionBinding} from '@nano/product-contracts';
import type {ProtocolFrame} from '@nano/channels';
import type {NodeStore} from './store.js';
import type {InboxStore} from './inbox.js';
const digest=(content:unknown)=>createHash('sha256').update(JSON.stringify(content)).digest('hex');
interface Identity {agentId:string;sessionId:string;ownerId:string}
interface Evidence {inputId:string;content:{type:string;text?:string}[];turn:number;consumedSeq:number}
export interface PendingTaskContextItem {messageId:string;conversationId:string;conversationRef?:string;timeMs:number;text:string}
interface Options {nodeId:string;ownerId:string;agents:AgentConfiguration[];store:NodeStore;inbox:InboxStore;runtime:RuntimePort;
  relay:{request(type:string,payload:Record<string,unknown>):Promise<ProtocolFrame>};refreshSources(agentId:string):Promise<void>;
  settlePersonalInputs?:(agentId:string,sessionId:string)=>Promise<void>}
/** Check only the listed chat IDs. A zero-length cut never pulls or advances the control stream. */
export async function revokedTasks(options:Pick<Options,'nodeId'|'relay'>, agent:string, ids:string[]) {
  const revoked=new Set<string>();
  for(let offset=0;offset<ids.length;offset+=64) {
    const frame=await options.relay.request('task.context.sync',{node_id:options.nodeId,agent_id:agent,
      request_id:randomUUID(),after:0,through:0,limit:1,pending:ids.slice(offset,offset+64)});
    const result=frame.payload.result as {revoked_message_ids?:string[]} | undefined;
    if (!frame.payload.ok || !Array.isArray(result?.revoked_message_ids)) throw Error('Cannot verify task message access');
    for(const id of result.revoked_message_ids)revoked.add(id);
  }
  return revoked;
}

/** Synchronize revocations and control evidence independently from chat consumption. */
export class TaskContext {
  private readonly syncing=new Map<string,{started:boolean;done:Promise<void>}>();
  constructor(private readonly options:Options){
    options.inbox.attachToolReferences(options.store.toolReferences);
  }
  private binding(identity:Identity):SessionBinding {
    const binding=this.options.store.bindingForSession(identity.sessionId);
    if(!binding||binding.agentId!==identity.agentId||binding.ownerId!==identity.ownerId||binding.ownerId!==this.options.ownerId)throw new Error('Task context identity mismatch');
    this.options.store.lifecycle.assert(identity.agentId);return binding;
  }
  /** A delayed Inbox tool call can outlive the last native step's access check. */
  async validateRead(agent:string,target:string):Promise<boolean> {
    const ids=this.options.inbox.taskNotices(agent,target).map(input=>input.message.id);
    let revoked:Set<string>;
    try { revoked=await revokedTasks(this.options,agent,ids); }
    catch { return false; }
    for(const id of revoked)this.options.inbox.revokeSystemContext(agent,id);
    return true;
  }
  private async sync(agentId:string):Promise<void> {
    const previous=this.syncing.get(agentId);
    if(previous && !previous.started)return previous.done;
    const cut={started:false,done:Promise.resolve()};
    cut.done=(previous?.done??Promise.resolve()).catch(()=>{}).then(async()=>{
      cut.started=true;
      await this.options.refreshSources(agentId);
      const revoke=(id:string,cid:string)=>{
        for(const key of [id,'control:'+id]) {
          this.options.store.revokeSystemContext(agentId,key,cid);
          this.options.inbox.revokeSystemContext(agentId,key);
        }
      };
      let after=this.options.store.taskContextCursor(agentId),through:number|undefined;
      do {
        const pending:string[]=[];
        const frame=await this.options.relay.request('task.context.sync',{node_id:this.options.nodeId,agent_id:agentId,request_id:randomUUID(),after,through,limit:32,pending});
        this.options.store.lifecycle.assert(agentId);
        if(!frame.payload.ok)throw new Error('Task context authority unavailable');
        const page=frame.payload.result as {through:number;next:number;items:{message_id:string;conversation_id:string;projection_kind?:string;allowed:boolean;input?:RelayInput}[];revoked_message_ids:string[]};
        if(!Number.isSafeInteger(page.through)||!Number.isSafeInteger(page.next)||page.next<after||page.next>page.through||through!==undefined&&through!==page.through||page.next===after&&page.next!==page.through)throw new Error('Invalid Task context fixed range');
        through=page.through;
        // Chat owns delivery. This cursor only carries authority facts and cannot
        // turn a missed notification or a self-authored change into a new wake.
        for(const item of page.items) {
          if(!item.allowed) {revoke(item.message_id,item.conversation_id);continue;}
          const input=item.input;
          if(!input)continue;
          if(item.projection_kind==='revoked')this.options.inbox.receive(input,false);
          else if(input.message.system_notice?.human_control) {
            const {human_control}=input.message.system_notice;
            this.options.inbox.receive({...input,metadata:{...input.metadata,task_context:true,context_only:true},
              message:{...input.message,id:'control:'+item.message_id,content:'',
                system_notice:{kind:'task_graph',human_control}}},false);
          }
        }
        for(const id of page.revoked_message_ids??[]){const row=this.options.store.systemContextInput(agentId,id);if(row)revoke(id,row.conversation_id);}
        // Inbox writes precede this cursor. A crash retries immutable IDs, never skips originals.
        this.options.store.advanceTaskContext(agentId,page.next);after=page.next;
      }while(after<through);
      // Revalidate every pending original after the fixed cut, not just the first
      // page. A membership change may occur while a large catch-up is paging.
      const origin=(id:string)=>id.replace(/^control:/,'');
      const pending = new Map<string,string>();
      for(const row of this.options.store.systemContextInputs(agentId,'prepared'))pending.set(origin(row.message_id),row.conversation_id);
      for(const message of this.options.inbox.prepareSystemContext(agentId,''))pending.set(origin(message.inputId),message.conversationId);
      for(const input of this.options.inbox.taskNotices(agentId))pending.set(input.message.id,input.conversation_id);
      const ids=[...pending.keys()];
      for(let i=0;i<ids.length;i+=32) {
        const frame=await this.options.relay.request('task.context.sync',{node_id:this.options.nodeId,agent_id:agentId,request_id:randomUUID(),after,through,limit:32,pending:ids.slice(i,i+32)});
        this.options.store.lifecycle.assert(agentId);
        if(!frame.payload.ok)throw new Error('Task context revalidation unavailable');
        const page=frame.payload.result as {through:number;next:number;revoked_message_ids:string[]};
        if(page.through!==through||page.next!==after)throw new Error('Invalid Task context revalidation cut');
        for(const id of page.revoked_message_ids??[]) {
          revoke(id,pending.get(id)??'');
        }
      }
    });
    this.syncing.set(agentId,cut);
    try{await cut.done;}finally{if(this.syncing.get(agentId)===cut)this.syncing.delete(agentId);}
  }
  /** Complete current authority synchronization before any original message is admitted. */
  async prepare(identity:Identity&{evidenceReady?:boolean}):Promise<{messages:ReturnType<InboxStore['prepareSystemContext']>;revoked:string[];unavailable?:boolean;unavailableInputs?:{inputId:string;conversationId:string}[]}> {
    const {agentId,sessionId}=identity;
    const {agents,store,inbox}=this.options;
    const binding=this.binding(identity);
    if(store.taskContextRetired(sessionId))return {messages:[],revoked:[]};
    const config=agents.find(item=>item.agentId===agentId)!;
    const scope=config.mode==='global'?undefined:store.imConversation(agentId,binding.conversationId);
    let authority=true;
    try {
      await this.sync(agentId);
      if(config.personal)await this.options.settlePersonalInputs?.(agentId,sessionId);
    } catch {authority=false;}
    this.binding(identity);
    if(store.taskContextRetired(sessionId))return {messages:[],revoked:[]};
    const revoked=store.systemContextInputs(agentId,'revoked').map(row=>row.input_id);
    const messages=inbox.prepareSystemContext(agentId,sessionId).filter(message=>config.mode==='global'||message.conversationId===scope);
    if(!authority||identity.evidenceReady===false) {
      return {messages:[],revoked,unavailable:true,unavailableInputs:messages.map(({inputId,conversationId})=>({inputId,conversationId}))};
    }
    return {revoked,messages:messages.filter(message=>{
      store.prepareSystemContext(agentId,message.inputId,message.conversationId,sessionId,digest(message.content));
      const row=store.systemContextInput(agentId,message.inputId);
      return row?.state==='prepared'&&row.session_id===sessionId;
    })};
  }

  /** Synchronize Task notices and inspect unconsumed admitted items for Dreaming without mutating consumption state. */
  async peekPendingForDreaming(identity:Identity):Promise<PendingTaskContextItem[]> {
    const {agentId,sessionId}=identity;
    const {agents,store,inbox}=this.options;
    const binding=this.binding(identity);
    if(store.taskContextRetired(sessionId))return [];
    const config=agents.find(item=>item.agentId===agentId);
    if(!config)return [];
    const scope=config.mode==='global'?undefined:store.imConversation(agentId,binding.conversationId);
    await this.sync(agentId);
    if(config.personal)await this.options.settlePersonalInputs?.(agentId,sessionId);
    this.binding(identity);
    if(store.taskContextRetired(sessionId))return [];
    const revoked=new Set(store.systemContextInputs(agentId,'revoked').map(row=>row.input_id));
    return inbox.taskNotices(agentId)
      .filter(input=>(config.mode==='global'||input.conversation_id===scope)&&!revoked.has(input.message.id))
      .map(input=>{
        const message=input.message;
        const parsed=Date.parse(String(message.created_at??message.system_notice?.event_time??''));
        const projected=store.toolReferences.projectMessageRecord(agentId,{
          id:message.id,conversation_id:input.conversation_id,sender_type:'system',system_notice:message.system_notice,
        });
        return {messageId:message.id,conversationId:input.conversation_id,
          conversationRef:store.toolReferences.conversationRef(agentId,input.conversation_id),
          timeMs:Number.isFinite(parsed)?parsed:0,text:JSON.stringify(projected)};
      });
  }

  /** Acknowledge only a matching durable ingestion or a terminally discarded claim. */
  async commit(identity:Identity&{evidence:Evidence[]}) {
    this.binding(identity);
    const {agentId,sessionId}=identity;
    const {store,inbox}=this.options;
    const retired=store.taskContextRetired(sessionId);
    const confirmed:{inputId:string;consumedSeq:number;status:'consumed'|'discarded'}[]=[];
    for(const {inputId,content,turn,consumedSeq} of identity.evidence) {
      if(!Number.isSafeInteger(turn)||!Number.isSafeInteger(consumedSeq)||consumedSeq<0)continue;
      const row=store.systemContextInput(agentId,inputId);
      if(!row||row.digest!==digest(content)||row.state==='consumed'&&row.turn!==turn)continue;
      if(row.session_id!==sessionId&&!retired)continue;
      const ingested=inbox.systemContextIngested(agentId,sessionId,inputId,turn);
      if(ingested || (row.session_id===sessionId && row.state!=='revoked' && !retired &&
        inbox.commitSystemContext(agentId,sessionId,inputId,content,turn))) {
        if(row.state==='prepared')store.commitSystemContext(sessionId,inputId,row.digest,turn);
        confirmed.push({inputId,consumedSeq,status:'consumed'});
      } else if(retired || row.state==='revoked') {
        confirmed.push({inputId,consumedSeq,status:'discarded'});
      }
    }
    return {confirmed};
  }
}
