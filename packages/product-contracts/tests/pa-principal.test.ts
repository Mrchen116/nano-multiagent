import {expect, it} from 'vitest';
import {decodeRelayInput} from '../src/im-chat-http.js';
import {gatewayBusinessResult} from '../src/im-gateway-results.js';

const principal = {id:'u1',name:'Alice'};
const malformed = {name:'Alice'};
const result = (method:string) => gatewayBusinessResult(method,{action:'read'})!;
it('validates thread attribution on delivery, PA admission and observation', () => {
  const relay = {agent_id:'a',relay_task_id:'r',conversation_id:'c',idempotency_key:'k',
    message:{id:'m',content:'hello',sender_type:'agent',sender_user_id:'u2',attachments:[]}};
  const event = {event_id:1,kind:'message',policy_revision:1,payload:{},created_at:'now',lifecycle_revision:1,channel:'web',message:null};
  const admission = {allowed:true,policy_revision:1,is_owner:false,delivery:'participant',conversation_type:'group',channel:'web',
    owner_direct:false,owner_internal:false,addressed_to_agent:true,addressed_to_owner:false,explicit_mentioned_agent_ids:[]};
  for (const metadata of [{}, {thread_root_represents:principal,thread_earlier:[{represents:principal}]},
    {thread_root_represents:malformed}, {thread_earlier:[{represents:malformed}]}]) {
    const valid = metadata.thread_root_represents === principal || !Object.keys(metadata).length;
    const input = {...relay,metadata};
    if (valid) expect(decodeRelayInput(input)).toBe(input);
    else expect(()=>decodeRelayInput(input)).toThrow('Invalid relay.message');
    expect(result('pa.source.admit').safeParse({...admission,...metadata}).success).toBe(valid);
    expect(result('pa.observations.read').safeParse({policy_revision:1,items:[{...event,...metadata}]}).success).toBe(valid);
  }
});

it('validates the original authors of history quotes and thread roots independently', () => {
  const sender={kind:'agent',name:'PA',represents:principal};
  const root={message_id:'root',sender,source_time:'now',content:[],source:{channel:'web',conversation_id:'c',target:'c',name:'C',url:'url'}};
  const part={...root,message_id:'reply',part_key:'0',total_parts:1,complete_message:true};
  const read=result('conversation.query');
  const page={has_more:false,next_cursor:null,channel:'web',history_scope:'im_history',thread_root:root,messages:[part]};
  expect(read.safeParse(page).success).toBe(true);
  const bad={...sender,represents:malformed};
  expect(read.safeParse({...page,thread_root:{...root,sender:bad}}).success).toBe(false);
  expect(read.safeParse({...page,messages:[{...part,reply_to:{sender:bad}}]}).success).toBe(false);
});
