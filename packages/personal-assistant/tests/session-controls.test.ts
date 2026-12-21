import { expect, it } from 'vitest';
import type { AgentConfiguration, RelayInput, SessionBinding } from '@nano/product-contracts';
import { NodeStore } from '../src/store.js';
import { controlText } from '../src/attention.js';
import { SessionControls, sessionControl } from '../src/session-controls.js';

it('reserves command order and recovers the same result after delivery failed', async () => {
  const store = new NodeStore(':memory:', 'owner'); const binding: SessionBinding = { agentId:'a', sessionId:'s', conversationId:'chat', cwd:'/tmp', revision:'1', ownerId:'owner' }; store.bind(binding);
  const input: RelayInput = { agent_id:'a',conversation_id:'chat',relay_task_id:'relay',idempotency_key:'input',metadata:{conversation_type:'direct'},message:{id:'input',content:'/compact focus',sender_type:'user',sender_user_id:'owner',attachments:[]} };
  let release!: () => void; const gate = new Promise<void>(resolve=>{release=resolve;}); let commands=0; let fail=true;
  const frames: Record<string,unknown>[]=[];
  const options={nodeId:'node',store,runtime:{onNotification:()=>()=>{},request:async(method:string)=>{if(method==='session.command'){commands++;await gate;return{text:'Compacted original context'};}return{};}},relay:{request:async(_type:string,payload:Record<string,unknown>)=>{frames.push(payload);if(fail)throw new Error('offline');return{type:'ack',payload:{message_id:'result'}};}}};
  let controls=new SessionControls(options);
  try {
    const pending=controls.run(binding,input,'compact','focus'); const rejected=expect(pending).rejects.toThrow('offline');
    expect(controls.busy).toBe(true);
    let later=false; const next=controls.wait('s').then(()=>{later=true;});await Promise.resolve();expect(later).toBe(false);
    release();await rejected;await next;expect(commands).toBe(1);await controls.stop();
    controls=new SessionControls(options);expect(controls.busy).toBe(true);fail=false;await controls.recover('a');expect(commands).toBe(1);
    expect(controls.busy).toBe(false);
    expect(store.control('a:input')).toMatchObject({text:'Compacted original context',delivered:true});
    expect(frames.filter(frame=>frame.kind==='turn_start').map(frame=>frame.idempotency_key)).toEqual(['command:a:input','command:a:input']);
  }finally{release();await controls.stop();store.close();}
});

it('requires group addressing even under ALWAYS and preserves original command text', () => {
  const config: AgentConfiguration={agentId:'a',revision:'1',workspace:'/tmp',mode:'single_thread',provider:'p',model:'m',collaborationScope:'team'};
  const input: RelayInput={agent_id:'a',conversation_id:'group',relay_task_id:'r',idempotency_key:'r',metadata:{conversation_type:'group',mentioned_agent_ids:[]},message:{id:'r',content:'/compact 保留认证方案',sender_type:'user',sender_user_id:'u',attachments:[]}};
  expect(sessionControl(input,config)).toBeUndefined();
  input.metadata.mentioned_agent_ids=['a'];expect(sessionControl(input,config)).toEqual({action:'compact',argument:'保留认证方案'});
  input.message.sender_type='agent';expect(sessionControl(input,config)).toBeUndefined();
});

it('recognizes a directed stop only after or before the host-resolved target Agent mention and supports Feishu @Bot commands', () => {
  const input = {
    agent_id: 'a',
    metadata: {},
    participants: [{ type: 'agent', id: 'a', user_id: 'agent-user', display_name: 'A' }],
    message: { content: '<mention type="user" target_id="agent-user"/> /stop' },
  } as unknown as RelayInput;
  expect(controlText(input)).toBe('/stop');
  expect(controlText({ ...input, message: { ...input.message, content: '/stop <mention type="user" target_id="agent-user"/>' } })).toBe('/stop');
  expect(controlText({ ...input, message: { ...input.message, pa_agent_id: 'pa' } })).toBe('');
  expect(controlText({ ...input, message: { ...input.message, content: '<mention type="user" target_id="other"/> /stop' } })).not.toBe('/stop');
  expect(controlText({ ...input, message: { ...input.message, content: '/stop <mention type="user" target_id="other"/>' } })).not.toBe('/stop');

  const config: AgentConfiguration = {
    agentId: 'a',
    revision: '1',
    workspace: '/tmp',
    mode: 'single_thread',
    provider: 'p',
    model: 'm',
    collaborationScope: 'team',
  };
  const feishuGroupBase = {
    agent_id: 'a',
    conversation_id: 'external:a:feishu:app:group:oc_1',
    relay_task_id: 'r1',
    idempotency_key: 'r1',
    metadata: {
      channel: 'feishu',
      conversation_type: 'group',
      mentioned_agent_ids: ['a'],
      explicit_mentioned_agent_ids: ['a'],
      addressed_to_agent: true,
      bot_mentions: ['@Nano Assistant'],
    },
    message: {
      id: 'r1',
      content: '@Nano Assistant /stop',
      sender_type: 'user',
      sender_user_id: 'ou_1',
      attachments: [],
    },
  } as unknown as RelayInput;

  expect(controlText(feishuGroupBase)).toBe('/stop');
  expect(feishuGroupBase.message.content).toBe('@Nano Assistant /stop');
  expect(controlText({ ...feishuGroupBase, message: { ...feishuGroupBase.message, content: '/stop @Nano Assistant' } })).toBe('/stop');
  expect(controlText({ ...feishuGroupBase, message: { ...feishuGroupBase.message, content: '@Nano Assistant /new' } })).toBe('/new');
  const feishuCompact = { ...feishuGroupBase, message: { ...feishuGroupBase.message, content: '@Nano Assistant /compact 保留方案与 @Alice 结论' } };
  expect(sessionControl(feishuCompact, config)).toEqual({ action: 'compact', argument: '保留方案与 @Alice 结论' });

  // Prefix collision (@Nano AssistantHelper) or unmentioned plain text must NOT trigger control commands.
  expect(controlText({ ...feishuGroupBase, message: { ...feishuGroupBase.message, content: '@Nano AssistantHelper /stop' } })).not.toBe('/stop');
  const unmentionedFeishu = {
    ...feishuGroupBase,
    metadata: { channel: 'feishu', conversation_type: 'group', mentioned_agent_ids: [], explicit_mentioned_agent_ids: [], addressed_to_agent: false },
    message: { ...feishuGroupBase.message, content: '@Nano Assistant /new' },
  };
  expect(controlText(unmentionedFeishu)).toBe('@Nano Assistant /new');
  expect(sessionControl(unmentionedFeishu, config)).toBeUndefined();
});

it('drops both an ensuring command and one queued behind it when scope narrows',async()=>{
  const store=new NodeStore(':memory:','owner');
  const binding={agentId:'a',sessionId:'s',conversationId:'group',cwd:'/tmp',revision:'1',ownerId:'owner'};
  store.bind(binding);
  const calls:string[]=[];
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const controls=new SessionControls({store,nodeId:'n',runtime:{onNotification:()=>()=>{},request:async(method)=>{
    calls.push(method);if(method==='session.ensure')await gate;return {};
  }},relay:{request:async(type)=>{calls.push(type);return {type:'ack',payload:{}};}}});
  try {
    const submits=['one','two'].map(id=>controls.run(binding,{agent_id:'a',conversation_id:'group',relay_task_id:id,idempotency_key:id,
      metadata:{conversation_type:'group'},message:{id,content:'/compact',sender_user_id:'peer',sender_type:'user',attachments:[]}},'compact',''));
    await expect.poll(()=>calls).toContain('session.ensure');
    store.restrictControls('a',()=>true);
    release();await Promise.all(submits);await controls.recover('a');
    expect(calls).toEqual(['session.ensure']);
  } finally {release();await controls.stop();store.close();}
});
