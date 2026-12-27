import { submitOwnerText } from './helpers/native-session.js';
import { createServer } from 'node:http';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { createServer as createTcpServer } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aroundEach, describe, expect, it, vi } from 'vitest';
import { prepareProfile, RuntimeClient, terminateRuntimeTree } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';
import {childProbe, nativeChildren} from './helpers/native-child-probe.js';

type ModelApi = 'anthropic-messages' | 'openai-completions' | 'openai-responses';

function configureProvider(home: string, baseURL: string, api: ModelApi, observer?: string, streamIdleTimeoutMs?: number) {
  return prepareProfile(home, [{ id: 'llm-pi-ai', config: { providers: { fixture: {
    api, baseURL, apiKeyEnv: 'NANO_TEST_KEY', streamIdleTimeoutMs,
    models: [{ id: 'fixture', contextWindow: 100000 }],
    retryPolicy: { mode: 'normal', maxRetries: 1, backoff: { initialDelayMs: 5, maxDelayMs: 5, jitterRatio: 0 } },
  } } } }, {insert:[childProbe]}, ...(observer ? [{ insert: [{ id: 'connection-observer', name: observer }] }] : [])]);
}

async function ensureRoot(client: RuntimeClient, home: string, toolAllowlist: string[] = []) {
  registerNoopTaskHosts(client);
  const config = { agentId: 'a', revision: '1', mode: 'global', workspace: home, provider: 'fixture', model: 'fixture',
    toolAllowlist, features: { dreaming: false }, approval: { dangerouslySkipPermissions: true } };
  const binding = { sessionId: 'root', agentId: 'a', revision: '1', ownerId: 'owner', cwd: home };
  await client.rpc.request('initialize', { protocol: 1, agents: [config], bindings: [binding] });
  await client.rpc.request('session.ensure', binding);
}

async function observeRoot(client: RuntimeClient) {
  return await client.rpc.request('session.observe', { sessionId: 'root' }) as {
    status: string;
    events: { type: string; data: any }[];
  };
}

function submit(client: RuntimeClient, inputId: string) {
  return submitOwnerText(client, 'root', inputId, inputId);
}

// Submission acknowledges admission. Read the durable result only after this input's turn ends.
async function submitAndWaitForEnd(client: RuntimeClient, inputId: string) {
  const ended = Promise.withResolvers<void>();
  let consumedSeq: number | undefined;
  const unsubscribe = client.rpc.onNotification((method, data) => {
    if (method !== 'session.event' || data.sessionId !== 'root') return;
    if (data.event.type === 'user/message' && data.event.data.id === inputId) consumedSeq = data.event.seq;
    if (consumedSeq !== undefined && data.event.type === 'turn/end' && data.event.seq > consumedSeq) ended.resolve();
  });
  try {
    expect(await submit(client, inputId), inputId).toMatchObject({ accepted: true });
    const timer = setTimeout(() => ended.reject(new Error(`No turn/end for ${inputId} (consumedSeq=${consumedSeq})`)), 5000);
    try { await ended.promise; } finally { clearTimeout(timer); }
    const receipt = await client.rpc.request('session.lookup', { sessionId: 'root', inputId });
    expect(receipt, inputId).toMatchObject({ accepted: true, pending: false, consumedSeq, turn: expect.any(Number), terminal: expect.any(Object) });
    return receipt;
  } finally {
    unsubscribe();
  }
}

it.each(['closed', 'stalled'] as const)('keeps parent and nested turns through %s connections and resumes original work', async fault => {
  const home = await mkdtemp(join(tmpdir(), 'nano-model-connection-'));
  let client: RuntimeClient | undefined;
  let logs = '';
  let phase: 'delegate' | 'proxy-offline' | 'recovered' | 'cancel' | 'incomplete' | 'server-error' = 'delegate';
  let child: string | undefined;
  let rootDelegated = false;
  const ordinaryRequests: string[] = [];
  const cancelledInput = 'Cancel during connection wait';
  const parked = new Set<string>();
  const recovered = new Map<string, any[]>();
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const session = String(req.headers['x-agent-session-id']);
    // A late child completion can start a separate root turn after idle.
    // Only drop the request that actually consumed the cancellation probe.
    if (phase === 'cancel' && session === 'root' && JSON.stringify(messages).includes(cancelledInput)) {
      res.destroy();
      return;
    }
    if (phase === 'incomplete' || phase === 'server-error') ordinaryRequests.push(session);
    const firstChild = session !== 'root' && child === undefined;
    if (firstChild) child = session;
    const delegate = phase === 'delegate' && (firstChild || (session === 'root' && !rootDelegated));
    if (delegate && session === 'root') rootDelegated = true;
    if (phase === 'delegate' && !delegate) {
      parked.add(session);
      if (session !== 'root') {
        const reply = beginAnthropicReply(res, 'unfinished');
        reply.event('content_block_start', { index: 0,
          content_block: { type: 'tool_use', id: 'unfinished', name: 'subagent', input: {} },
        });
      }
      return;
    }
    if (phase === 'proxy-offline' || phase === 'server-error') {
      const error = phase === 'proxy-offline'
        ? { type: 'upstream_connection_error', message: 'ConnectError: controlled offline route' }
        : { type: 'upstream_http_error', message: 'Upstream service error' };
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error }));
      return;
    }
    if (phase === 'recovered' && !recovered.has(session)) recovered.set(session, messages);
    const reply = beginAnthropicReply(res, 'fixture');
    if (phase === 'incomplete') { res.end(); return; }
    if (delegate) reply.blocks([{ type: 'tool_use', id: `delegate-${session}`,
      name: session === 'root' ? 'delegate_worker' : 'subagent',
      input: session === 'root' ? {action:'start',label:'fixture delegation',message:'Complete delegated work from root'} : {
        prompt: `Complete delegated work from ${session}`, description: 'fixture delegation', run_in_background: true,
      },
    }]);
    else reply.text('Completed original work.');
    reply.finish(delegate ? 'tool_use' : 'end_turn', 5);
  });
  const listen = (port: number) => new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  const close = () => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  const observeAll = async () => {
    const root = await observeRoot(client!);
    const descendants = await nativeChildren(home);
    return new Map([['root', root.events], ...descendants.map(({ id, events }) => [id, events] as const)]);
  };
  try {
    await listen(0);
    const port = (server.address() as { port: number }).port;
    // Windows has no SIGSTOP. Pause this runtime's event loop across the 1500 ms idle deadline.
    const pause = fault === 'stalled' && process.platform === 'win32' ? join(home,'pause.mjs') : undefined;
    if (pause) await writeFile(pause, `import fs from 'node:fs';
export function apply() {
  const marker = process.env.DSH_HOME+'/pause';
  const timer = setInterval(() => {
    if (!fs.existsSync(marker)) return;
    clearInterval(timer);
    const start = Date.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1800);
    fs.writeFileSync(marker+'.done',String(Date.now()-start));
  },10);
  timer.unref();
}`);
    await configureProvider(home, `http://127.0.0.1:${port}/v1`, 'anthropic-messages', pause, 1500);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' }, onLog: text => { logs += text; } });
    await ensureRoot(client, home, ['subagent']);
    const pid = client.process.pid;
    await submit(client, 'Start nested work');
    await expect.poll(() => parked.size, { timeout: 7000 }).toBe(3);
    const sessions = [...parked];
    if (fault === 'closed') await close();
    else if (pause) {
      await writeFile(join(home,'pause'),'');
      await expect.poll(async()=>Number(await readFile(join(home,'pause.done'),'utf8')),{timeout:3000}).toBeGreaterThan(1500);
    } else {
      // Suspend only this isolated DSH process while all three model streams are pending.
      client.process.kill('SIGSTOP');
      await new Promise(resolve => setTimeout(resolve, 1800));
      client.process.kill('SIGCONT');
    }

    const retryEvents = (events: Awaited<ReturnType<typeof observeRoot>>['events']) => events.filter(event => event.type === 'llm/retry');
    await expect.poll(async () => {
      const all = await observeAll();
      return sessions.map(id => retryEvents(all.get(id) ?? []).map(event => event.data.mode));
    }, { timeout: 5000 }).toEqual(sessions.map(() => ['always']));
    if (fault === 'stalled') {
      await expect.poll(async () => {
        const all = await observeAll();
        return sessions.map(id => retryEvents(all.get(id) ?? []).map(event => event.data.failure.code));
      }, { timeout: 9000 }).toEqual(sessions.map(() => ['TIMEOUT', 'TIMEOUT']));
    }
    expect((await observeRoot(client!)).status).toBe('running');
    const live = await client.rpc.request('session.work.root', {sessionId: 'root'});
    expect(live).toMatchObject({progress:{phase:'retrying',native_turn:1,retry_seq:expect.any(Number)}});
    for (const events of (await observeAll()).values()) {
      expect(events.filter(event => event.type === 'turn/end')).toHaveLength(0);
    }

    // Air's local LLM proxy can answer while its upstream connection is still down.
    phase = 'proxy-offline';
    if (fault === 'closed') await listen(port);
    const expectedRetries = fault === 'stalled' ? 3 : 2;
    await expect.poll(async () => {
      const all = await observeAll();
      return sessions.map(id => retryEvents(all.get(id) ?? []).map(event => event.data.mode));
    }, { timeout: 14000 }).toEqual(sessions.map(() => Array(expectedRetries).fill('always')));
    for (const events of (await observeAll()).values()) {
      const retries = retryEvents(events);
      const first = retries[0]!.data;
      for (const [index, retry] of retries.entries()) {
        expect(retry.data).toMatchObject({ turn: first.turn, step: first.step, retry: index + 1, delayMs: 5000 * 2 ** index });
      }
    }

    phase = 'recovered';
    await expect.poll(async () => {
      const all = await observeAll();
      return sessions.map(id => all.get(id)?.find(event => event.type === 'turn/end' && event.data.turn === 1)?.data.reason.kind);
    }, { timeout: 24000 }).toEqual(sessions.map(() => 'completed'));
    expect(client.process.pid).toBe(pid);
    for (const events of (await observeAll()).values()) {
      expect(events.filter(event => event.type === 'tool/call' && event.data.callId === 'unfinished')).toHaveLength(0);
    }
    for (const id of ['root', child!]) {
      const result = recovered.get(id)?.flatMap(message => message.content)
        .filter(block => block.type === 'tool_result' && block.tool_use_id === `delegate-${id}`);
      expect(result).toHaveLength(1);
    }

    await expect.poll(async () => (await observeRoot(client!)).status).toBe('idle');
    // Drop the actual request without leaving an OS connect attempt in flight at cancellation.
    phase = 'cancel';
    const previousRetries = retryEvents((await observeRoot(client!)).events).length;
    expect(await submit(client, cancelledInput)).toMatchObject({ accepted: true });
    await expect.poll(async () => retryEvents((await observeRoot(client!)).events).slice(previousRetries)
      .map(event => event.data.mode)).toEqual(['always']);
    await client.rpc.request('session.cancel', { sessionId: 'root' });
    const cancelled = (await observeRoot(client!)).events.filter(event => event.type === 'turn/end').at(-1);
    expect(cancelled?.data.reason.kind).toBe('aborted');

    expect(await client.rpc.request('session.lookup', { sessionId: 'root', inputId: cancelledInput }))
      .toMatchObject({ pending: false, turn: cancelled?.data.turn, terminal: { kind: 'aborted' } });
    await expect.poll(async () => (await observeRoot(client!)).status).toBe('idle');
    for (const failure of ['incomplete', 'server-error'] as const) {
      phase = failure;
      const previousRetries = retryEvents((await observeRoot(client!)).events).length;
      ordinaryRequests.length = 0;
      expect(await submitAndWaitForEnd(client, failure), failure).toMatchObject({ terminal: { kind: 'error' } });
      expect(ordinaryRequests, failure).toEqual(['root', 'root']);
      expect(retryEvents((await observeRoot(client!)).events).slice(previousRetries).map(event => event.data.mode))
        .toEqual(['normal']);
    }
    await client.shutdown();
    client = undefined;
  } catch (error) {
    throw new Error(`${error}\n${logs}`, { cause: error });
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    await close();
    await rm(home, { recursive: true, force: true });
  }
}, 65000);

it.each(['openai-completions', 'openai-responses'] as const)('waits for a typed upstream 502 on %s', async api => {
  const home = await mkdtemp(join(tmpdir(), 'nano-model-proxy-'));
  let client: RuntimeClient | undefined;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {}
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { type: 'upstream_connection_error', message: 'ConnectTimeout: upstream is unreachable' } }));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await configureProvider(home, `http://127.0.0.1:${port}/v1`, api);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    await ensureRoot(client, home);
    await submit(client, 'Wait for the proxy upstream');
    await expect.poll(async () => {
      const { events } = await observeRoot(client!);
      return events.find(event => event.type === 'llm/retry')?.data;
    }).toMatchObject({ mode: 'always', retry: 1 });
    await client.rpc.request('session.cancel', { sessionId: 'root' });
    await client.shutdown();
    client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 15000);

it('claims only the selected live retry and keeps admission fenced without cancelling a later turn',async()=>{
  const home=await mkdtemp(join(tmpdir(),'nano-retry-stop-'));
  let recovered=false;
  const server=createServer(async(req,res)=>{
    for await(const _ of req){}
    if(recovered){
      // Hold the response open so the original turn is still running after its retry segment ends.
      beginAnthropicReply(res,'recover').text('Recovered',true);
      return;
    }
    res.writeHead(502,{'content-type':'application/json'});
    res.end(JSON.stringify({error:{type:'upstream_connection_error',message:'ConnectError: controlled offline route'}}));
  });
  let client:RuntimeClient|undefined;
  try {
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const port=(server.address() as {port:number}).port;
    await configureProvider(home,`http://127.0.0.1:${port}/v1`,'anthropic-messages');
    client=new RuntimeClient({home,cwd:home,env:{NANO_TEST_KEY:'fixture'}});
    await ensureRoot(client,home);
    await submit(client,'first');
    const retry=async()=> (await client!.rpc.request('session.observe',{sessionId:'root'}) as {events:{type:string;seq:number;data:{turn:number}}[]}).events.findLast(e=>e.type==='llm/retry');
    await expect.poll(async()=>(await retry())?.data.turn).toBe(1);
    const target={session_id:'root',turn_id:'1',native_turn:1,segment_id:String((await retry())!.seq),node_epoch:1};
    const request={sessionId:'root',agentId:'a',target,operationId:'chosen',stoppedAt:new Date().toISOString(),lifecycle_revision:1};
    for(const changed of [{segment_id:'invalid'},{turn_id:'2'},{native_turn:2}])
      expect(await client.rpc.request('session.cancelRetry',{...request,target:{...target,...changed}})).toEqual({claimed:false});
    expect((await observeRoot(client)).status).toBe('running');
    expect(await client.rpc.request('session.cancelRetry',request)).toEqual({claimed:true});
    expect(await submit(client,'other')).toMatchObject({accepted:false,busy:true});
    await client.rpc.request('session.settleRetryStop',{sessionId:'root',operationId:'chosen'});
    expect((await observeRoot(client)).events.findLast(e=>e.type==='turn/end')?.data.reason.kind).toBe('aborted');
    await client.rpc.request('task.execution.block',{sessionId:'root',blocked:false});
    expect(await submit(client,'other')).toMatchObject({accepted:false,busy:true});
    await client.rpc.request('task.execution.block',{sessionId:'root',blocked:false,workOperationId:'chosen'});
    await submit(client,'other');
    await expect.poll(async()=>(await retry())?.data.turn).toBe(2);
    expect(await client.rpc.request('session.cancelRetry',request)).toEqual({claimed:false});
    const second={...target,turn_id:'2',native_turn:2,segment_id:String((await retry())!.seq)};
    recovered=true;
    await expect.poll(()=>client!.rpc.request('session.work.root',{sessionId:'root'}),{timeout:9500})
      .toMatchObject({progress:{phase:'generating',native_turn:2}});
    expect(await client.rpc.request('session.cancelRetry',{...request,operationId:'late',target:second})).toEqual({claimed:false});
    expect((await observeRoot(client)).status).toBe('running');
    await client.rpc.request('session.cancel',{sessionId:'root'});
    await client.shutdown();
    client=undefined;
  }finally{
    if(client){client.process.kill('SIGKILL');await client.exited;}
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(home,{recursive:true,force:true});
  }
},30000);

it('waits when the TLS peer closes before the connection is established', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-model-tls-'));
  let client: RuntimeClient | undefined;
  const server = createTcpServer(socket => socket.once('data', () => socket.end()));
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await configureProvider(home, `https://127.0.0.1:${port}/v1`, 'anthropic-messages');
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    await ensureRoot(client, home);
    await submit(client, 'Wait for TLS');
    await expect.poll(async () => {
      const { events } = await observeRoot(client!);
      return events.find(event => event.type === 'llm/retry')?.data;
    }).toMatchObject({ mode: 'always', retry: 1 });
    await client.rpc.request('session.cancel', { sessionId: 'root' });
    await client.shutdown();
    client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 15000);

it('keeps Dreaming on its original step through connection loss and permits cancellation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dreaming-connection-'));
  let client: RuntimeClient | undefined;
  let inputId = 'experience';
  let phase: 'offline' | 'recovered' | 'server-error' = 'offline';
  const children = new Map<string, string>();
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const session = String(req.headers['x-agent-session-id']);
    const blocks = messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []);
    const hasResult = (id: string) => blocks.some((block: any) => block.type === 'tool_result' && block.tool_use_id === id);
    let call: { name: string; input: object; id: string } | undefined;
    if (session === 'root') {
      if (inputId !== 'experience' && !hasResult(inputId)) {
        call = { name: 'memory_maintenance', input: { action: 'run', request_ref: inputId }, id: inputId };
      }
    } else {
      children.set(inputId, session);
      if (inputId === 'maintain' && !hasResult('save-once')) {
        call = { name: 'bash', id: 'save-once', input: {
          description: 'Save and commit a lesson before the connection fails',
          command: process.platform === 'win32' ?
            "if ($env:DSH_NANO_WORKER_ENV_ORIGINALS) { throw 'carrier leaked' }; " +
            "[IO.File]::AppendAllText((Join-Path $PWD 'recovery.md'), \"Remember once`n\"); " +
            "git add -- recovery.md && git -c user.name=Nano -c user.email=memory@localhost commit -m recovery" :
            'test -z "$DSH_NANO_WORKER_ENV_ORIGINALS" && ' +
            "printf 'Remember once\\n' >> recovery.md && git add -- recovery.md && git -c user.name=Nano -c user.email=memory@localhost commit -m recovery",
        } };
      } else if (phase !== 'recovered') {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: phase === 'offline'
          ? { type: 'upstream_connection_error', message: inputId === 'cancel-maintain' ? 'ConnectError: controlled cancel route' : 'ConnectError: controlled offline route' }
          : { type: 'upstream_http_error', message: 'Upstream service error' } }));
        return;
      }
    }
    const reply = beginAnthropicReply(res, 'fixture');
    if (call) reply.blocks([{ type: 'tool_use', id: call.id, name: call.name, input: call.input }]);
    else reply.text('Completed original work.');
    reply.finish(call ? 'tool_use' : 'end_turn', 5);
  });
  const observeChild = async () => ({ events: (await readFile(join(home, 'events.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line)).filter(row => row.sessionId === children.get(inputId)).map(row => row.event) as Awaited<ReturnType<typeof observeRoot>>['events'] });
  const reviews = async () => (await client!.rpc.request('knowledge.facts', {}) as any).reviews;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const observer = join(home, 'observer.mjs');
    await writeFile(observer, `import {appendFileSync} from 'node:fs';
export const inject = ['agents'];
export function apply(ctx) { ctx.on('session/event', (session, event) => {
  appendFileSync(process.env.DSH_HOME+'/events.jsonl', JSON.stringify({sessionId:session.id,event})+'\\n');
  if (event.type === 'llm/retry' && event.data.failure.message.includes('controlled cancel route')) {
    setTimeout(() => ctx.agents.get(session.id)?.cancel({kind:'hook',reason:'test cancellation'}), 100);
  }
}); }`);
    await configureProvider(home, `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, 'anthropic-messages', observer);
    // Simulate a launcher with valid, process-scoped Git configuration.
    vi.stubEnv('GIT_CONFIG_COUNT', '1').stubEnv('GIT_CONFIG_KEY_0', 'nano.fixture').stubEnv('GIT_CONFIG_VALUE_0', 'fixture');
    try {
      client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    } finally {
      vi.unstubAllEnvs();
    }
    await ensureRoot(client, home, ['memory_maintenance']);
    expect(await submitAndWaitForEnd(client, inputId)).toMatchObject({ terminal: { kind: 'completed' } });
    inputId = 'maintain';
    await submit(client, inputId);
    await expect.poll(async () => (await observeChild()).events.filter(e => e.type === 'llm/retry').map(e => e.data.mode), { timeout: 8000 }).toEqual(['always', 'always']);
    const waiting = await observeChild();
    const retries = waiting.events.filter(e => e.type === 'llm/retry');
    expect(retries.map(e => e.data)).toEqual([
      expect.objectContaining({ turn: 1, step: 2, retry: 1, delayMs: 5000 }),
      expect.objectContaining({ turn: 1, step: 2, retry: 2, delayMs: 10000 }),
    ]);
    expect(waiting.events.filter(e => e.type === 'turn/end')).toHaveLength(0);
    phase = 'recovered';
    await expect.poll(async () => (await reviews()).map((r: any) => r.status), { timeout: 13000 }).toEqual(['completed']);
    expect(await readFile(join(home, '.nanoassistant/memory/recovery.md'), 'utf8')).toBe('Remember once\n');
    await expect.poll(async () => (await observeRoot(client!)).status).toBe('idle');

    inputId = 'cancel-maintain'; phase = 'offline';
    expect(await submitAndWaitForEnd(client, inputId)).toMatchObject({ terminal: { kind: 'completed' } });
    const cancelled = await observeChild();
    expect(cancelled.events.find(e => e.type === 'llm/retry')?.data.mode).toBe('always');
    expect(cancelled.events.find(e => e.type === 'turn/end')?.data.reason.kind).toBe('aborted');
    await expect.poll(async () => (await observeRoot(client!)).status).toBe('idle');

    inputId = 'server-error'; phase = 'server-error';
    expect(await submitAndWaitForEnd(client, inputId)).toMatchObject({ terminal: { kind: 'completed' } });
    expect((await reviews()).find((r: any) => r.childSessionId === children.get(inputId))?.status).toBe('failed');
    await client.shutdown(); client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 35000);

describe.each(['model', 'tool'])('', phase => {
  let home: string;
  let client: RuntimeClient | undefined;
  const tool = process.platform === 'win32' ? 'pwsh' : 'bash';
  let restarting = false, parked = false, closed = false, recovery = '';
  let startedAt: number;
  const mark = (stage: string) => console.log('shutdown recovery', phase, stage, Date.now() - startedAt);
  const launch = () => new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });

  // A Vitest deadline alone does not unblock a pending native RPC.
  const bounded = async (runtime: RuntimeClient, label: string, ms: number, operation: Promise<void>) => {
    const timeout = Promise.withResolvers<never>();
    const timer = setTimeout(() => timeout.reject(new Error(`${label} exceeded ${ms}ms`)), ms);
    try {
      await Promise.race([operation, timeout.promise]);
    } catch (error) {
      const child = runtime.process;
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        await terminateRuntimeTree(child.pid);
        await runtime.exited;
      }
      throw error;
    } finally { clearTimeout(timer); }
  };
  const stop = (runtime: RuntimeClient) => bounded(runtime, 'shutdown', 5000, runtime.shutdown());

  // Keep both the first cold boot and fixture cleanup out of the 20s recovery deadline.
  aroundEach(async run => {
    startedAt = Date.now();
    home = await mkdtemp(join(tmpdir(), 'nano-quit-'));
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const reply = beginAnthropicReply(res, 'quit');
      if (restarting) {
        recovery = JSON.stringify(JSON.parse(raw).messages);
        reply.text('Checked the action.');
        reply.finish('end_turn', 5);
      } else if (!raw.includes('tool_result')) {
        const command = tool === 'pwsh'
          ? "[IO.File]::AppendAllText((Join-Path $PWD 'actions'), 'x')" + (phase === 'tool' ? '; Start-Sleep 60' : '')
          : 'printf x >> actions' + (phase === 'tool' ? ' && sleep 60' : '');
        reply.blocks([{ type: 'tool_use', id: 'write-once', name: tool, input: {
          description: 'Save progress', command,
        } }]);
        reply.finish('tool_use', 10);
      } else {
        parked = true;
        res.on('close', () => { closed = true; });
      }
    });
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      await configureProvider(home, 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1', 'anthropic-messages');
      client = launch();
      await bounded(client, 'initial startup', 20000, ensureRoot(client, home, [tool]));
      mark('ready');
      await run();
    } finally {
      try {
        if (client && client.process.exitCode === null && client.process.signalCode === null) await stop(client);
      } finally {
        const closedServer = new Promise<void>(resolve => server.close(() => resolve()));
        server.closeAllConnections();
        await closedServer;
        await rm(home, { recursive: true, force: true });
        mark('cleaned');
      }
    }
  }, 35000); // Allow teardown after the 20s startup limit, even if shutdown and tree cleanup each need 5s.

  it(`recovers a Global after host shutdown during a ${phase} without repeating its action`, async ({ signal }) => {
    await submit(client!, 'Save progress once');
    await expect.poll(async () => (phase === 'tool' || parked) && await readFile(join(home, 'actions'), 'utf8').catch(() => ''), {timeout:5000}).toBe('x');
    mark('written');
    const started = Date.now();
    await stop(client!);
    expect(Date.now() - started).toBeLessThan(5000);
    mark('stopped');
    if (phase === 'model') await expect.poll(() => closed).toBe(true);
    signal.throwIfAborted();
    restarting = true;
    client = launch();
    await ensureRoot(client, home, [tool]);
    mark('restarted');
    const {events} = await observeRoot(client);
    expect(events.find(e => e.type === 'turn/end')?.data.reason).toMatchObject({
      kind: 'aborted', reason: {kind: 'hook', reason: 'nano-node-shutdown'},
    });
    await expect.poll(() => recovery, {timeout:5000}).toContain('inspect its actual state before repeating any side effect');
    expect(recovery).toContain('write-once');
    expect(await readFile(join(home, 'actions'), 'utf8')).toBe('x');
    mark('recovered');
  }, 20000);
});
