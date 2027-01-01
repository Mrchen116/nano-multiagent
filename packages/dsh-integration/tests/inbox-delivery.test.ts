import { createServer, type ServerResponse } from 'node:http';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

// Windows cold starts dominate this multi-boot case. Keep each wire and receipt deadline unchanged.
it.each(['http-error','empty-block','partial-content'])('confirms actual model content across %s, queueing, cancellation and restart', async failure => {
  const home = await mkdtemp(join(tmpdir(), 'nano-inbox-wire-'));
  const requests: {body: any; response: ServerResponse}[] = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const part of request) body += part;
    requests.push({body:JSON.parse(body),response});
  });
  let client: RuntimeClient | undefined;
  const binding = {sessionId:'root',agentId:'a',revision:'1',ownerId:'owner',cwd:home};
  const start = async () => {
    client = new RuntimeClient({home,cwd:home,env:{NANO_TEST_KEY:'fixture'}});
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', {protocol:1,agents:[{agentId:'a',revision:'1',mode:'global',workspace:home,provider:'fixture',model:'fixture',toolAllowlist:[],features:{dreaming:false},approval:{dangerouslySkipPermissions:true}}],bindings:[binding]});
    await client.rpc.request('session.ensure',binding);
  };
  const submit = (id: string, channel = 'inbox') => client!.rpc.request('session.submit', {
    sessionId:'root',inputId:id,mode:'steer',content:[{type:'text',text:`Notification ${id}`}],
    source:{kind:'system',actorId:'a',channel,messageId:id},
  });
  const observe = async () => await client!.rpc.request('session.observe',{sessionId:'root'}) as {status:string;events:{type:string;data:any}[]};
  const receipts = async () => ((await client!.rpc.request('session.work.root',{sessionId:'root'}) as {inboxDelivered:string[]}).inboxDelivered);
  const confirm = (inputIds:string[]) => client!.rpc.request('session.inbox-delivered.confirm',{sessionId:'root',inputIds});
  const respond = (index: number) => {
    const res = requests[index]!.response;
    const reply = beginAnthropicReply(res, 'reply');
    reply.text('Done.', true);
    reply.finish('end_turn', 2);
  };
  try {
    await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
    await prepareProfile(home,[{id:'llm-pi-ai',config:{providers:{fixture:{api:'anthropic-messages',baseURL:`http://127.0.0.1:${(server.address() as {port:number}).port}`,apiKeyEnv:'NANO_TEST_KEY',models:[{id:'fixture',contextWindow:100000}],retryPolicy:{mode:'normal',maxRetries:0}}}}}]);
    await start();
    await submit('inbox-wake:a:failed');
    await expect.poll(() => requests.length).toBe(1);
    expect(JSON.stringify(requests[0]!.body.messages)).toContain('Notification inbox-wake:a:failed');
    expect(await receipts()).toEqual([]);
    const first = requests[0]!.response;
    if (failure === 'http-error') {
      first.writeHead(500,{'content-type':'application/json'});
      first.end(JSON.stringify({error:{type:'server_error',message:'unavailable'}}));
    } else {
      const reply = beginAnthropicReply(first, 'partial', { stopFields: {} });
      reply.text(failure === 'partial-content' ? 'Seen.' : '', failure === 'partial-content');
      first.end();
    }
    await expect.poll(async () => (await observe()).status).toBe('idle');
    expect(await receipts()).toEqual(failure === 'partial-content' ? ['inbox-wake:a:failed'] : []);
    await confirm(await receipts());

    await submit('inbox-wake:a:cancelled');
    await expect.poll(() => requests.length).toBe(2);
    await client!.rpc.request('session.cancel',{sessionId:'root'});
    expect(await receipts()).toEqual([]);

    if (failure === 'partial-content') {
      const changes = [{sessionId:'root',inputId:'inbox-wake:a:cancelled'}];
      expect(await client!.rpc.request('configuration.restrictChat',{agentId:'a',changes})).toEqual({withdrawn:changes});
    }
    await submit('inbox-wake:a:3:recovery:17');
    await expect.poll(() => requests.length).toBe(3);
    await submit('inbox-background:a:4','inbox-background');
    expect(JSON.stringify(requests[2]!.body.messages)).toContain('Notification inbox-wake:a:3:recovery:17');
    expect(JSON.stringify(requests[2]!.body.messages)).not.toContain('Notification inbox-background:a:4');
    expect(await receipts()).toEqual([]);
    respond(2);
    await expect.poll(receipts).toContain('inbox-wake:a:3:recovery:17');
    expect(await receipts()).not.toContain('inbox-background:a:4');
    await confirm(await receipts());
    await expect.poll(() => requests.length).toBe(4);
    expect(JSON.stringify(requests[3]!.body.messages)).toContain('Notification inbox-background:a:4');
    respond(3);
    await expect.poll(async () => (await observe()).status).toBe('idle');
    expect(await receipts()).toEqual(['inbox-background:a:4']);

    await client!.shutdown(); client = undefined;
    await start();
    expect(await receipts()).toEqual(['inbox-background:a:4']);
    await confirm(await receipts());
    await submit('unrelated-source','other');
    await expect.poll(() => requests.length).toBe(5);
    respond(4);
    await expect.poll(async () => (await observe()).status).toBe('idle');
    expect(await receipts()).toEqual([]);
    if (failure === 'partial-content') {
      const holder = 'inbox-wake:a:held';
      const queued = 'inbox-wake:a:mixed';
      await submit(holder);
      await expect.poll(() => requests.length).toBe(6);
      await submit(queued);
      const edits = [
        {sessionId:'root',inputId:holder},
        {sessionId:'root',inputId:queued,content:[{type:'text',text:'Owner DM only'}]},
      ];
      const pending = client!.rpc.request('configuration.restrictChat',{agentId:'a',changes:edits});
      respond(5);
      expect(await pending).toEqual({withdrawn:edits.slice(1)});
      await expect.poll(() => requests.length).toBe(7);
      const wire = JSON.stringify(requests[6]!.body.messages);
      expect(wire).toContain('Owner DM only');
      expect(wire).toContain('Notification ' + holder);
      expect(wire).not.toContain('Notification ' + queued);
      expect(wire).not.toContain('Notification inbox-wake:a:cancelled');
      respond(6);
      await expect.poll(async () => (await observe()).status).toBe('idle');
      await client!.shutdown();
      await start();
      await submit('owner-followup','other');
      await expect.poll(() => requests.length).toBe(8);
      expect(JSON.stringify(requests[7]!.body.messages)).not.toContain('Notification inbox-wake:a:cancelled');
      respond(7);
      await expect.poll(async () => (await observe()).status).toBe('idle');
    }
    if (failure === 'http-error') {
      await submit('interrupt-now');
      await expect.poll(() => requests.length).toBe(6);
      const live = (await observe()).events.findLast(event=>event.type==='turn/start')!.data.turn;
      const target={sessionId:'root',agentId:'a',ownerId:'owner',turnId:String(live),nodeEpoch:1,lifecycle_revision:1,operationId:'one'};
      expect(await client!.rpc.request('session.interruptTurn',{...target,turnId:String(live+1)})).toEqual({status:'stale'});
      await client!.rpc.request('session.submit',{sessionId:'root',inputId:'queued-next',mode:'followup',
        content:[{type:'text',text:'Keep this queued message'}],source:{kind:'system',channel:'inbox',actorId:'a',messageId:'queued-next'}});
      expect(await client!.rpc.request('session.cancel',{sessionId:'root',expectedTurnId:String(live+1)})).toEqual({stopped:true,wasRunning:false});
      expect(await client!.rpc.request('session.interruptTurn',target)).toEqual({status:'interrupted'});
      await expect.poll(() => requests.length).toBe(7);
      expect(JSON.stringify(requests[6]!.body.messages)).toContain('Keep this queued message');
      expect(await client!.rpc.request('session.interruptTurn',target)).toEqual({status:'stale'});
      respond(6);
      await expect.poll(async ()=>(await observe()).status).toBe('idle');
      const consumed=(await observe()).events.filter(e=>e.type==='user/message').map(e=>e.data.id);
      expect(consumed.filter(id=>id==='queued-next')).toHaveLength(1);
      expect(consumed).not.toContain('interrupt-wake:one');
    }
    await client!.shutdown(); client = undefined;
  } finally {
    if (client) {client.process.kill('SIGKILL');await client.exited;}
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home,{recursive:true,force:true});
  }
}, process.platform === 'win32' ? 45_000 : 30_000);
