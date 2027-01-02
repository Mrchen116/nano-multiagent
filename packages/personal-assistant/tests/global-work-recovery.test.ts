import { agentSessionStores, agentStores, createGlobalAgent, testAgent } from './global-agent-fixture.js';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import { expect, it } from 'vitest';
import type { RelayInput } from '@nano/product-contracts';
import { NodeStore } from '../src/store.js';
import { InboxStore } from '../src/inbox.js';
import { logicalEvents } from '../src/presentation.js';
import { projectWorkEvent } from '../src/work-projection.js';

it('reconciles only the changed Global execution after initial recovery', async () => {
  const { store, inbox } = agentSessionStores();
  let notify!: (method: string, value: unknown) => void;
  const calls: string[] = [];
  const errors: unknown[] = [];
  let failNext=false;
  const changed = {kind:'child',id:'child',parentId:'main',throughSeq:4,modelVersion:'done'};
  const product = createGlobalAgent({agents:[testAgent('global')],store,inbox,
    runtime:{onNotification:listener=>{notify=listener;return ()=>{};},request:async(method)=>{
      calls.push(method);
      if(method==='session.work.children')return {children:[]};
      if(method==='session.work.targets') {
        if(failNext) {failNext=false;throw Error('parent flush failed');}
        return {children:[changed]};
      }
      return {durable:true,events:[],throughSeq:4,modelVersion:'done',modelRuns:[]};
    }},relay:{ready:false,request:async()=>({type:'ack',payload:{}})},onError:error=>errors.push(error)});
  try {
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    calls.length=0;
    notify('session.event',{sessionId:'main',rootSessionId:'main',event:{seq:5,type:'step/start'}});
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    expect(calls).toEqual(['session.work.root']);
    calls.length=0;
    notify('session.work.changed',{sessionId:'main',rootSessionId:'main',childId:'child'});
    await expect.poll(()=>inbox.workCut('child')).toMatchObject({throughSeq:4});
    expect(calls).toEqual(['session.work.targets','session.work.child']);
    calls.length=0;failNext=true;
    notify('session.work.changed',{sessionId:'main',rootSessionId:'main',childId:'child'});
    await expect.poll(()=>errors).toHaveLength(1);
    notify('session.event',{sessionId:'main',rootSessionId:'main',event:{seq:6,type:'step/start'}});
    await expect.poll(()=>calls.includes('session.work.root')).toBe(true);
    expect(inbox.workProcessingPending).toBe(true);
    await expect.poll(()=>inbox.workProcessingPending,{timeout:3000}).toBe(false);
    expect(calls).toEqual(['session.work.targets','session.work.root','session.work.targets']);
  } finally {await product.stop();inbox.close();store.close();}
});

it('retains child processing positions when the GlobalAgent is recreated, without treating Work ACK as processing', async () => {
  const { store, inbox } = agentSessionStores();
  const calls:any[]=[];
  const events=[{seq:1,time:1,type:'turn/start',data:{turn:1}},
    {seq:2,time:2,type:'user/message',data:{source:{kind:'subagent'}}},
    {seq:3,time:3,type:'assistant/message',data:{turn:1,message:{id:'reply',content:[{type:'text',text:'done'}]},usage:{inputTokens:10,outputTokens:3,cacheReadTokens:2}}},
    {seq:4,time:4,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}];
  const create=()=>createGlobalAgent({agents:[testAgent('global')],store,inbox,
    runtime:{request:async(method,args:any)=>{
      if(method==='session.work.children')return {children:[{kind:'child',id:'child',parentId:'main',throughSeq:4,modelVersion:'done'}]};
      if(method==='session.work.child'){calls.push(structuredClone(args));return {durable:true,events,throughSeq:4,modelVersion:'done',modelRuns:[]};}
      return {events:[],durable:true,status:'idle'};
    }},relay:{ready:false,request:async()=>({type:'ack',payload:{}})}});
  let product=create();
  try {
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    await product.stop(); product=create();
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    expect(calls).toHaveLength(1);
    expect(inbox.workCheckpoints('main').child).toMatchObject({throughSeq:4,modelVersion:'done'});
    expect(inbox.throughSeq).toBe(0);
    expect(inbox.journal(0).filter(event=>event.type==='turn_end')).toHaveLength(1);
    expect(inbox.journal(0).find(event=>event.type==='turn_end')).toMatchObject({payload:{usage:{context_used:12,output:3,cache_read_tokens:2}}});
  }finally{await product.stop();inbox.close();store.close();}
});

it.each(['settled','changed-child','active-child','historical-launch'])('uses metadata recovery for %s without hydrating completed root history', async state=>{
  const { store, inbox } = agentSessionStores();
  inbox.commitWork('main',{rootSessionId:'main',throughSeq:5,replayFrom:6,modelVersion:'m'},[]);
  inbox.commitWork('child',{rootSessionId:'main',throughSeq:3,replayFrom:4,modelVersion:'m'},[]);
  const calls:string[]=[];
  const product=createGlobalAgent({agents:[testAgent('global')],store,inbox,
    runtime:{request:async(method,args:any)=>{
      calls.push(method);
      if(method==='session.work.check')return {rootSettled:state!=='active-child'};
      if(method==='session.work.children')return {children:[{kind:'child',id:'child',parentId:'main',throughSeq:['settled','historical-launch'].includes(state)?3:5,modelVersion:'m',hasRecordedLaunches:state==='historical-launch'}]};
      if(method==='session.work.child' && args.launchHistoryCursor === 0) return {durable:true,throughSeq:3,more:false,modelVersion:'m',
        events:[],modelRuns:[],toolLaunches:[{runId:'saved-start',callId:'launch',turn:2}]};
      if(method==='session.work.child')return {durable:true,throughSeq:5,modelVersion:'m',events:[],modelRuns:[]};
      return {events:[],durable:true,status:'idle',throughSeq:5,modelVersion:'m'};
    }},relay:{request:async()=>({type:'ack',payload:{}})}});
  try {
    expect(inbox.workProcessingPending).toBe(true);
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    expect(calls.includes('session.ensure')).toBe(state==='active-child');
    expect(calls.includes('session.work.root')).toBe(state==='active-child');
    expect(calls.includes('session.work.child')).toBe(state!=='settled');
    if(state==='historical-launch') {
      expect(inbox.journal(0).filter(event=>event.type==='session_linked')).toMatchObject([{payload:{parent_tool_call_id:'launch',child_turn_id:'2'}}]);
      expect(inbox.workCut('child')).toMatchObject({throughSeq:3,launchHistoryChecked:true});
      await product.recover();
      await expect.poll(()=>inbox.workProcessingPending).toBe(false);
      expect(calls.filter(method=>method==='session.work.child')).toHaveLength(1);
    }
    expect(inbox.workProcessingPending).toBe(false);
  }finally{await product.stop();inbox.close();store.close();}
});

it('repairs a root projection crash after native receipt and preserves open-turn pairing across restart',async()=>{
  const { store, inbox } = agentSessionStores();
  const source:any[]=[
    {seq:0,time:0,type:'request/header',data:{header:{config:{model:'retained-model'}}}},
    {seq:1,time:1,type:'request/context',data:{contextWindow:8192}},
    {seq:2,time:2,type:'turn/start',data:{turn:1}},
    {seq:3,time:3,type:'user/message',data:{turn:1,source:{kind:'human'},content:[]}},
    {seq:4,time:4,type:'tool/call',data:{turn:1,callId:'read',name:'read',arguments:'{"path":"file"}'}},
    {seq:5,time:5,type:'assistant/message',data:{turn:1,message:{id:'reply',content:[]},usage:{inputTokens:10,outputTokens:3,cacheReadTokens:2}}},
  ];
  const errors:unknown[]=[];
  const create=()=>createGlobalAgent({agents:[testAgent('global')],store,inbox,
    runtime:{request:async(method,args:any)=>method==='session.work.children'?{children:[]}:{events:source.filter(event=>event.seq>(args.afterSeq??-1)),durable:true,status:'idle',throughSeq:source.at(-1).seq}},
    relay:{request:async()=>({type:'ack',payload:{}})},onError:error=>{errors.push(error);}});
  const commit=inbox.commitWork.bind(inbox);let fail=true;
  inbox.commitWork=(...args)=>{if(fail){fail=false;throw new Error('simulated local projection crash');}commit(...args);};
  let product=create();
  try {
    await product.recover();
    expect(errors).toHaveLength(1);expect(store.cursor('main')).toBe(5);expect(inbox.workCheckpoints('main')).toEqual({});expect(inbox.workProcessingPending).toBe(true);
    await product.stop();product=create();await product.recover();
    expect(inbox.workCheckpoints('main').main).toMatchObject({throughSeq:5,replayFrom:2,model:'retained-model',contextWindow:8192});
    source.push({seq:6,time:8,type:'tool/result',data:{turn:1,message:{toolCallId:'read',content:[{type:'text',text:'result'}],isError:false}}},
      {seq:7,time:9,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}});
    await product.stop();product=create();await product.recover();
    expect(inbox.journal(0).filter(event=>event.type==='tool_start')).toHaveLength(1);
    expect(inbox.journal(0).find(event=>event.type==='tool_end')).toMatchObject({payload:{tool_name:'read',duration_ms:4,arguments:{path:'file'}}});
    expect(inbox.journal(0).find(event=>event.type==='turn_end')).toMatchObject({payload:{usage:{context_used:12,output:3,context_window:8192},elapsed_ms:7}});
    expect(inbox.workCheckpoints('main').main).toMatchObject({throughSeq:7,replayFrom:8});
    source.push({seq:8,time:10,type:'turn/start',data:{turn:2}},{seq:9,time:11,type:'user/message',data:{turn:2,source:{kind:'human'},content:[]}});
    await product.recover();
    expect(inbox.journal(0).find(event=>event.type==='turn_started'&&event.turn_id==='2')).toMatchObject({payload:{model:'retained-model'}});
  }finally{await product.stop();inbox.close();store.close();}
});

it('excludes only the inherited fork closer from Work, even on a page without the seed', () => {
  const endings = ['forked', 'error', 'interrupted', 'completed'].map((kind, seq) => ({
    seq, time: seq, type: 'turn/end', data: {turn: seq + 1, reason: {kind}},
  }));
  const events = logicalEvents(endings, [], true);
  expect(events.map(event => projectWorkEvent('child', event, events, true)?.payload.status))
    .toEqual(['failed', 'interrupted', 'completed']);
  expect(endings).toHaveLength(4);
});

it('projects an observed cold interruption even when its native fallback run never resumed', () => {
  const start={seq:7,time:1,type:'turn/start',data:{turn:1}};
  const stale={seq:13,time:2,type:'turn/end',data:{turn:1,reason:{kind:'error'}}};
  const interrupted={seq:17,time:3,type:'turn/end',data:{turn:2,reason:{kind:'interrupted'}}};
  const events=logicalEvents([start,stale,interrupted],[{id:'child:1',sessionId:'child',turn:1,state:'running',
    attempts:[{turn:1,route:{provider:'p',model:'primary'}},{turn:2,route:{provider:'p',model:'backup'}}]}],true);
  expect(events.map(event=>event.seq)).toEqual([7,17]);
  expect(projectWorkEvent('child',events[1]!,events,true)).toMatchObject({type:'turn_end',turn:1,payload:{status:'interrupted',stop_reason:'interrupted'}});
});

it('does not mark the root current when only a child hint succeeds after a root read failure', async()=>{
  const { store, inbox } = agentSessionStores();
  let notify!:(method:string,value:unknown)=>void;
  const errors:unknown[]=[];
  const product=createGlobalAgent({store,inbox,onError:error=>errors.push(error),
    agents:[testAgent('global')],
    relay:{request:async()=>({type:'ack',payload:{}})},
    runtime:{onNotification:listener=>{notify=listener;return ()=>{};},request:async method=>{
      if(method==='session.work.root')throw new Error('no root barrier');
      if(method==='session.work.children')return {children:[]};
      throw new Error(method);
    }}});
  try {
    notify('session.event',{sessionId:'main'});
    await expect.poll(()=>errors.length).toBe(1);
    expect(inbox.workProcessingPending).toBe(true);
    notify('session.event',{sessionId:'child',rootSessionId:'main'});
    await expect.poll(()=>errors.length).toBe(2);
    expect(inbox.workProcessingPending).toBe(true);
    expect(inbox.workCut('main')).toBeUndefined();
  } finally {await product.stop();inbox.close();store.close();}
});


it('reconciles a durable Inbox read before concurrent Relay can wake the same root, without waiting for child Work', async () => {
  const { store, inbox } = agentSessionStores();
  const input: RelayInput = {agent_id:'a',conversation_id:'c',relay_task_id:'relay',idempotency_key:'key',
    metadata:{conversation_type:'direct'},message:{id:'message',content:'original',sender_type:'user',sender_user_id:'owner',attachments:[]}};
  inbox.acceptRelay(input,true);
  inbox.admitWake('a',1);
  const read = inbox.read('a','main','read',{target:'c'});
  const events = [
    {seq:0,time:0,type:'turn/start',data:{turn:1}},
    {seq:1,time:1,type:'tool/result',data:{turn:1,message:{toolCallId:'read',isError:false,content:[{type:'text',text:JSON.stringify(read)}]}}},
    {seq:2,time:2,type:'turn/end',data:{turn:1,reason:{kind:'interrupted'}}},
  ];
  const root = Promise.withResolvers<void>(), rootStarted = Promise.withResolvers<void>();
  const child = Promise.withResolvers<void>(), childStarted = Promise.withResolvers<void>();
  const submitted: string[] = [], receipts: string[] = [];
  const product = createGlobalAgent({store,inbox,
    agents:[testAgent('global')],
    relay:{request:async(type,payload)=>{
      if(type==='node.delivery_receipt')receipts.push(String(payload.delivery_status));
      return {type:'ack',payload:{}};
    }},
    runtime:{request:async(method,args:any)=>{
      if(method==='session.work.root'){
        rootStarted.resolve();
        await root.promise;
        return {durable:true,throughSeq:2,events:events.filter(event=>event.seq>(args.afterSeq??-1))};
      }
      if(method==='session.work.children'){
        childStarted.resolve();
        await child.promise;
        return {children:[]};
      }
      if(method==='session.lookup')return {accepted:true,acceptedSeq:0,terminal:{kind:'interrupted'}};
      if(method==='session.submit')submitted.push(args.inputId);
      return {};
    }},
  });
  const recovery = product.recover();
  let redelivery: Promise<void> | undefined;
  try {
    await rootStarted.promise;
    redelivery = product.receive(input);
    root.resolve();
    await childStarted.promise;
    await Promise.all([recovery, redelivery]);
    expect(submitted).toEqual([]);
    expect(receipts).toContain('failed');
    expect(inbox.unreadAttention('a')).toBeUndefined();
    expect(inbox.workProcessingPending).toBe(true);
    child.resolve();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
  } finally {
    root.resolve();
    child.resolve();
    await Promise.allSettled([recovery, redelivery]);
    await product.stop();
    inbox.close();
    store.close();
  }
});

it('projects model delivery sidecars before acknowledging them and replays a lost acknowledgement', async () => {
  const { store, inbox } = agentSessionStores();
  let notify!: (method:string,value:unknown) => void;
  const submitted: string[] = [], receipts: {id:string;status:string}[] = [], errors:unknown[] = [];
  let delivered:string[] = [], failAck = true, acknowledgements = 0;
  const product = createGlobalAgent({store,inbox,onError:error=>errors.push(error),
    agents:[testAgent('global')],
    runtime:{onNotification:listener=>{notify=listener;return ()=>{};},request:async(method,args:any)=>{
      if(method==='session.submit'){submitted.push(args.inputId);return {accepted:true,durable:true};}
      if(method==='session.lookup')return {accepted:false};
      if(method==='session.work.root')return {durable:true,events:[],throughSeq:-1,inboxDelivered:delivered};
      if(method==='session.work.children')return {children:[]};
      if(method==='session.inbox-delivered.confirm'){
        acknowledgements++;
        expect(inbox.pendingRelays().every(row=>row.status!=='accepted')).toBe(true);
        if(failAck){failAck=false;throw Error('acknowledgement lost');}
        delivered=[];
      }
      return {status:'idle'};
    }},
    relay:{request:async(type,payload:any)=>{
      if(type==='node.delivery_receipt')receipts.push({id:payload.relay_task_id,status:payload.delivery_status});
      return {type:'ack',payload:type==='conversation.query'?{ok:true,result:{conversations:payload.targets.map((target:string)=>({target,name:target}))}}:{}};
    }},
  });
  const input=(id:string):RelayInput=>({agent_id:'a',conversation_id:'c',relay_task_id:id,idempotency_key:id,metadata:{conversation_type:'direct',agent_receipt:true},message:{id,content:id,sender_type:'user',sender_user_id:'owner',attachments:[]}});
  try {
    await product.receive(input('first'));
    await expect.poll(()=>receipts).toEqual([{id:'first',status:'accepted'}]);
    await product.receive(input('later'));
    await expect.poll(()=>receipts.length).toBe(2);
    expect(receipts.every(row=>row.status==='accepted')).toBe(true);
    delivered=[submitted[0]!];
    notify('session.event',{sessionId:'main'});
    await expect.poll(()=>errors.length).toBe(1);
    notify('session.event',{sessionId:'main'});
    await expect.poll(()=>acknowledgements).toBeGreaterThanOrEqual(2);
    await expect.poll(()=>receipts.filter(row=>row.status==='sent')).toEqual([{id:'first',status:'sent'}]);
    expect(receipts.filter(row=>row.id==='later')).toEqual([{id:'later',status:'accepted'}]);
  } finally {await product.stop();inbox.close();store.close();}
});


it.each(['interrupted','error','aborted'])('retains a migrated non-attention wake through %s until model receipt',async terminal=>{
  const home=mkdtempSync(join(tmpdir(),'nano-legacy-wake-')),path=join(home,'inbox.db');
  const store=new NodeStore(':memory:','owner');let inbox=new InboxStore(path);
  const input:RelayInput={agent_id:'a',conversation_id:'group',relay_task_id:'legacy',idempotency_key:'legacy',metadata:{conversation_type:'group',agent_receipt:true},message:{id:'legacy',content:'original',sender_type:'user',sender_user_id:'owner',attachments:[]}};
  inbox.acceptRelay(input,false);inbox.close();
  const db=new DatabaseSync(path);db.exec("UPDATE relay_receipts SET status='sent',confirmed=1");db.close();
  const pythonBin=process.platform==='win32'?'python':'python3';
  execFileSync(pythonBin,['scripts/migrate_model_delivery_receipts.py','apply','--kind','inbox','--database',path,'--writers-stopped']);
  inbox=new InboxStore(path);store.bind({agentId:'a',sessionId:'main',conversationId:'global:a',ownerId:'owner',cwd:'/tmp',revision:'1'});
  const admitted=new Map<string,any>(),submitted:string[]=[];let delivered:string[]=[];let notify!:(method:string,args:any)=>void;
  const product=createGlobalAgent({store,inbox,agents:[testAgent('global')],
    runtime:{onNotification:listener=>{notify=listener;return()=>{};},request:async(method,args:any)=>{
      if(method==='session.lookup')return admitted.get(args.inputId)??{accepted:false};
      if(method==='session.submit'){submitted.push(args.inputId);admitted.set(args.inputId,{accepted:true,acceptedSeq:10});return{accepted:true,durable:true};}
      if(method==='session.work.children')return{children:[]};
      if(method==='session.work.root')return{durable:true,events:[],throughSeq:-1,inboxDelivered:delivered};
      if(method==='session.inbox-delivered.confirm'){delivered=[];return{};}
      return{status:'idle'};
    }},relay:{request:async(type,args:any)=>({type:'ack',payload:type==='conversation.query'?{ok:true,result:{conversations:args.targets.map((target:string)=>({target,name:target}))}}:{}})}});
  try{
    await product.recover();expect(submitted).toEqual(['inbox-wake:a:1:delivery-recovery']);expect(inbox.legacyReceiptWake('a')).toBe(1);
    admitted.set(submitted[0]!,{accepted:true,acceptedSeq:10,terminal:{kind:terminal}});
    product.runtimeUnavailable(['a']);await product.recover();
    if(terminal==='aborted'){expect(submitted).toHaveLength(1);return;}
    expect(submitted).toEqual(['inbox-wake:a:1:delivery-recovery','inbox-wake:a:1:delivery-recovery:recovery:10']);
    expect(inbox.legacyReceiptWake('a')).toBe(1);
    delivered=[submitted[1]!];notify('session.event',{sessionId:'main'});
    await expect.poll(()=>inbox.legacyReceiptWake('a')).toBeUndefined();
  }finally{await product.stop();inbox.close();store.close();rmSync(home,{recursive:true,force:true});}
});

it('settles another cold Agent while a peer is waiting for its historical child page', async () => {
  const { store, inbox } = agentStores();
  const agents = ['slow','peer'].map(agentId => ({agentId, workspace:'/tmp',revision:'1',provider:'p',model:'m',mode:'global' as const}));
  for (const {agentId} of agents) store.bind({agentId,sessionId:agentId,conversationId:'global:'+agentId,ownerId:'owner',revision:'1'});
  let release!: () => void;
  const hold = new Promise<void>(resolve => {release = resolve;});
  const errors: unknown[] = [];
  const product = createGlobalAgent({agents,store,inbox,onError:e=>errors.push(e),
    runtime:{request:async(method,args:any)=>{
      if(method==='session.work.children') {
        if(args.sessionId==='slow') await hold;
        return {children:[]};
      }
      return {durable:true,events:[],throughSeq:0,modelVersion:'done',modelRuns:[]};
    }},relay:{ready:false,request:async()=>({type:'ack',payload:{}})}});
  try {
    await product.recover();
    await expect.poll(() => typeof inbox.readyWorkAgents(['slow','peer'], id=>id).peer).toBe('number');
    expect(inbox.workProcessingPending).toBe(true);
    expect(errors).toEqual([]);
  } finally {release(); await product.stop(); inbox.close(); store.close();}
});

it('projects only the dedicated CLI session reconstruction notice into Work', () => {
  const event={seq:3,time:1,type:'system/notice',data:{kind:'session_rehydrated',message:'已新建引擎会话。'}};
  expect(projectWorkEvent('main',event,[event])).toMatchObject({type:'message',payload:{role:'system',text:event.data.message}});
  expect(projectWorkEvent('main',{...event,data:{message:'private details'}},[])).toBeUndefined();
});

it.each([10,100000])('archives one Work fact for %i retries after durable page recovery',async count=>{
  const {store,inbox}=agentSessionStores();
  let terminal=false;
  const end=count*2+4;
  const event=(seq:number)=>{
    const type=seq===0?'turn/start':seq===1?'user/message':seq===2?'step/start':seq===end?'turn/end':
      seq%2?'llm/retry':'llm/retry-started';
    return {type,seq,time:1000+seq,data:{turn:25,step:2,...(seq===1 && {source:{kind:'subagent'}}),
      ...(type==='llm/retry' && {failure:{code:'TIMEOUT'}}),...(seq===end && {reason:{kind:'completed'}})}};
  };
  const errors:unknown[]=[];
  const create=()=>createGlobalAgent({agents:[testAgent('global')],store,inbox,onError:e=>errors.push(e),
    runtime:{request:async(method,args:any)=>{
      if(method==='session.work.children') return {children:[]};
      if(method==='session.work.check') return {rootSettled:false};
      if(method!=='session.work.root')return {durable:true,events:[],status:'idle'};
      const after=args.afterSeq??-1;
      const head=terminal?end:end-1;
      const throughSeq=Math.min(after+256,head);
      return {durable:true,throughSeq,more:throughSeq<head,modelVersion:'m',modelRuns:[],
        events:Array.from({length:throughSeq-after},(_,i)=>event(after+1+i))};
    }},relay:{ready:false,request:async()=>({type:'ack',payload:{}})}});
  let product=create();
  try {
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending,{timeout:20000}).toBe(false);
    expect(errors).toEqual([]);
    expect(inbox.workCut('main')?.retryState?.retry).toMatchObject({retry_count:count,segment_id:'3'});
    const summaries=()=>inbox.journal(0).filter(item=>item.type==='retry_summary');
    expect(summaries()).toHaveLength(0);
    expect(inbox.journal(0).map(item=>item.type)).toEqual(['session_registered','turn_started']);
    await product.stop();
    terminal=true;
    product=create();
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending,{timeout:20000}).toBe(false);
    expect(errors).toEqual([]);
    expect(summaries()).toMatchObject([{event_id:'main:retry:3',turn_id:'25',payload:{retry_count:count,outcome:'recovered'}}]);
    expect(inbox.workCut('main')?.retryState).toBeUndefined();
  } finally {await product.stop();inbox.close();store.close();}
},45000);

it('keeps a confirmed retry visible during counter updates and withdraws readiness for a real turn change',async()=>{
  const {store,inbox}=agentSessionStores();
  let notify!:(name:string,payload:unknown)=>void;
  const reports:boolean[]=[];
  let seq=0;
  const product=createGlobalAgent({agents:[testAgent('global')],store,inbox,
    onWork:()=>reports.push(inbox.workProcessingPending),
    runtime:{onNotification:fn=>{notify=fn;return ()=>{};},request:async method=>{
      if(method==='session.work.children')return {children:[]};
      if (method!=='session.work.root') return {durable:true,events:[],status:'idle'};
      const events=seq===0?['turn/start','step/start','llm/retry']:seq===3?['llm/retry-started']:seq===4?['assistant/attempt','llm/retry']:['turn/end'];
      return {durable:true,throughSeq:seq+events.length,modelVersion:'m',modelRuns:[],
        events:events.map(type=>({type,seq:++seq,time:seq,data:{turn:1,step:1,reason:{kind:'completed'}}}))};
    }},relay:{ready:false,request:async()=>({type:'ack',payload:{}})}});
  try {
    await product.recover();
    await expect.poll(()=>inbox.workCut('main')?.throughSeq).toBe(3);
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    reports.length=0;
    for(const [type,end] of [['llm/retry-started',4],['llm/retry',6]] as const){
      notify('session.event',{sessionId:'main',event:{seq:end,type}});
      await expect.poll(()=>inbox.workCut('main')?.throughSeq).toBe(end);
      expect(reports).not.toContain(true);
    }
    expect(inbox.workCut('main')?.retryState?.retry?.retry_count).toBe(1);
    notify('session.event',{sessionId:'main',event:{seq:7,type:'turn/end'}});
    expect(reports).toContain(true);
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
  }finally{await product.stop();inbox.close();store.close();}
});
