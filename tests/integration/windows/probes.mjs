import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const WebSocket = createRequire(join(process.cwd(), 'apps/im-server/package.json'))('ws');

export async function wait(label, check, ms = 45000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const value = await check();
    if (value && Date.now() - start < ms) {
      console.log(label, Date.now() - start, 'ms');
      return value;
    }
    await delay(300);
  }
  throw Error('Timeout: ' + label);
}

export function stream(base, ticket, headers, {rejectOrigin = false, seed = false, onMessage} = {}) {
  assert(ticket);
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/im/ws/user?ticket=' + encodeURIComponent(ticket),
    {headers, handshakeTimeout: 5000});
  const events = [];
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error(seed ? 'seed pong timeout' : 'stream.ready timeout')), 5000);
    ws.on('error', reject);
    ws.on('close', code => {
      if (code === 1008) process.exitCode = 1;
      console.log('WS close', code);
      reject(Error('closed before ready ' + code));
    });
    ws.once('unexpected-response', (_, res) => {
      res.resume();
      if (rejectOrigin && res.statusCode === 403) resolve();
      else reject(Error('WS HTTP ' + res.statusCode));
    });
    ws.once('open', () => {
      if (rejectOrigin) reject(Error('foreign origin upgraded'));
      // The last stable installer predates stream.ready. Require its authenticated pong.
      if (seed) ws.send(JSON.stringify({op:'ping'}));
    });
    ws.on('message', raw => {
      const frame = JSON.parse(raw);
      if (seed ? frame.op === 'pong' : frame.event_type === 'stream.ready') {
        clearTimeout(timeout);
        resolve();
      }
      if (frame.event_type === 'message.created') {
        onMessage?.(frame.data);
        events.push(frame.data);
      }
    });

    ws.once('unexpected-response', () => clearTimeout(timeout));
    ws.once('close', () => clearTimeout(timeout));
  });
  return {ws, events, ready};
}

export const privateIp = () => Object.values(networkInterfaces()).flat().find(i =>
  !i.internal && i.family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))?.address;

export async function lan(root) {
  const {createServer} = await import('../../../apps/im-server/lib/server.js');
  const ip = privateIp();
  assert(ip, 'No private IPv4 address');
  const app = await createServer({publicUrl:'http://localhost', dbPath:join(root,'lan.db'), jwtSecret:crypto.randomUUID()});
  try {
    const user = await app.im.identity.setupInitialAdmin({username:'fixture',password:crypto.randomUUID(),displayName:'Smoke'});
    await app.listen({host:'0.0.0.0',port:0});
    const base = 'http://' + ip + ':' + app.server.address().port;
    const results = await Promise.allSettled([false,true].map(async bad => {
      const ticket = await app.inject({method:'POST',url:'/im/v1/auth/ws-ticket',payload:{},
        headers:{authorization:'Bearer ' + user.access_token}});
      assert.equal(ticket.statusCode,200);
      const socket = stream(base,ticket.json().ticket,{origin:bad ? 'https://bad.invalid' : base},{rejectOrigin:bad});
      try { await socket.ready; console.log(bad ? 'LAN rejected before upgrade 403' : 'LAN stream.ready'); }
      finally { socket.ws.terminate(); }
    }));
    for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
  } finally { await app.close(); }
}

// Drive the PA's real inbox and send_message tools. Only a read of this run's nonce may reply.
export async function model() {
  const state = {};
  const server = createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    const {messages,tools,stream,model} = JSON.parse(body);
    let call;
    const tool = (name,args) => {
      call = {id:'call_' + crypto.randomUUID(), type:'function', function:{name, arguments:JSON.stringify(args)}};
    };
    if (tools?.some(t => t.function.name === 'inbox') && state.pending) {
      if (++state.calls > 6) {
        state.pending = null;
        res.writeHead(500).end();
        return;
      }
      const last = messages.at(-1);
      const content = JSON.stringify(last.content);
      const target = content.match(/\bc_[a-zA-Z0-9_-]+/)?.[0];
      if (last.role === 'tool' && content.includes(state.pending)) {
        console.log('model received nonce', state.turn);
        if (state.hold) { state.blocked = true; state.port = req.socket.remotePort; return; }
        tool('send_message',{target:state.target,text:'SMOKE_OK:' + state.turn});
        state.pending = null;
      } else if (last.role === 'tool' && target) {
        state.target = target;
        tool('inbox',{action:'read',target});
      } else tool('inbox',{action:'check'});
    }
    console.log('model response', call?.function.name ?? 'stop');
    const message = call ? {role:'assistant',tool_calls:[{index:0,...call}]} : {role:'assistant',content:'OK'};
    const finish_reason = call ? 'tool_calls' : 'stop';
    const base = {id:'chatcmpl-' + crypto.randomUUID(), created:Math.floor(Date.now()/1000), model};
    if (stream) {
      res.writeHead(200,{'content-type':'text/event-stream'});
      for (const [delta,reason] of [[message,null],[{},finish_reason]]) {
        res.write('data: ' + JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:reason}]}) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    } else {
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message,finish_reason}]}));
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {state, url:'http://127.0.0.1:' + server.address().port + '/v1',
    close() { server.closeAllConnections(); server.close(); }};
}
