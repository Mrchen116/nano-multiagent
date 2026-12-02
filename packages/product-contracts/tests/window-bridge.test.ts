import {once} from 'node:events';
import {BroadcastChannel, MessageChannel} from 'node:worker_threads';
import {expect,it} from 'vitest';
import {decodeWKReply, receiveSessionChanges, sendSessionChange, viewerRequest, viewerResult, wkOperations} from '../src/window-bridge.js';

it('delivers only recognized session transitions across real independent channels', async () => {
  const name = 'im-session-contract-' + crypto.randomUUID();
  const source = new BroadcastChannel(name), target = new BroadcastChannel(name);
  try {
    const received: string[] = [];
    const done = new Promise<void>(resolve=>receiveSessionChanges(target as unknown as globalThis.BroadcastChannel, change=>{
      received.push(change); if (change === 'logout') resolve();
    }));
    source.postMessage({login:true});
    sendSessionChange(source as unknown as globalThis.BroadcastChannel,'login');
    sendSessionChange(source as unknown as globalThis.BroadcastChannel,'logout');
    await done;
    expect(received).toEqual(['login','logout']);
  } finally {source.close();target.close();}
});

it('rejects an uncorrelated port request and a WK reply for a different operation', async () => {
  const {port1,port2} = new MessageChannel();
  try {
    const arrival = once(port2,'message');
    port1.postMessage({type:'call',method:'session/list'});
    expect(viewerRequest.safeParse((await arrival)[0]).success).toBe(false);
    expect(viewerResult.safeParse({type:'error',requestId:'r',message:'missing code'}).success).toBe(false);
    expect(wkOperations.height.request.safeParse({type:'height',height:'200'}).success).toBe(false);
    expect(()=>decodeWKReply({type:'tool',name:'conversation_messages',args:{}},{message_id:'wrong',delivery_status:'completed'})).toThrow();
    expect(()=>decodeWKReply({type:'ready'},{state:{},disabled:false})).toThrow();
  } finally {port1.close();port2.close();}
});
