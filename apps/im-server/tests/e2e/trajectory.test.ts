import { encodeTrajectoryValue, TrajectoryValueDecoder, TRAJECTORY_MAX_BYTES } from '@nano/product-contracts';
import { MessageChannel } from 'node:worker_threads';
import { createReadonlyTransport } from '../../../../packages/dsh-trajectory-viewer/src/transport.js';
import { bindViewerPort, sendViewerResponse } from '../../../../src/IM/frontend/src/features/settings/agents/trajectory-frame-port.js';
import { expect, it } from 'vitest';
import { once } from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../../src/db.js';
import WebSocket from 'ws';
import { bind, cleanups, Frames, start } from './helpers.js';

it.each([true, false])('pairs a shared Work reader separately from device traffic and revokes both observer ends, compression=%s', async compression => {
  const f = await start(), device = await bind(f);
  expect(device.socket.extensions).toBe('');
  await device.frames.send('agent.work.append', { node_id: device.node, journal_id: 'native-work', from_seq: 1,
    events: [{ seq: 1, event_id: 'register', root_agent_id: 'global', session_id: 'main-native', type: 'session_registered', observed_at: new Date().toISOString(), payload: { scope: 'global_main' } },
      { seq: 2, event_id: 'maintenance-link', root_agent_id: 'global', session_id: 'main-native', type: 'session_linked', observed_at: new Date().toISOString(), payload: { parent_session_id: 'main-native', child_session_id: 'maintenance-native', title: '记忆与技能复盘' } }] });
  const ticket = await f.http('POST', '/im/v1/auth/ws-ticket', {}, f.tokens.bob);
  const browser = new WebSocket(f.base.replace('http:', 'ws:') + `/im/ws/agent-trajectory?ticket=${ticket.body.ticket}&agent_id=global&session_id=maintenance-native`, { origin: 'http://127.0.0.1:8011', perMessageDeflate: compression });
  cleanups.push(() => browser.terminate());
  const browserFrames = new Frames(browser);
  const prepare = await device.frames.next(frame => frame.type === 'trajectory.prepare');
  expect(prepare.payload.scope).toMatchObject({ rootAgentId: 'global', rootSessionId: 'main-native', sessionId: 'maintenance-native', ownerId: 'alice' });
  const url = f.base.replace('http:', 'ws:') + `/im/ws/node-trajectory?ticket=${prepare.payload.ticket}`;
  const node = new WebSocket(url), nodeFrames = new Frames(node);
  cleanups.push(() => node.terminate());
  await once(node, 'open');
  expect(node.extensions).toBe('permessage-deflate');
  node.send(JSON.stringify({ type: 'ready', observerId: prepare.payload.scope.observerId, version: '0.4.0-rc.2' }));
  expect((await browserFrames.next()).type).toBe('ready');
  expect(browser.extensions).toBe(compression ? 'permessage-deflate' : '');
  const reused = new WebSocket(url); cleanups.push(() => reused.terminate());
  expect((await once(reused, 'close'))[0]).toBe(1008);
  browser.send(JSON.stringify({ type: 'call', requestId: 'read', method: 'session/list', params: {}, attachmentAuthorized: true }));
  expect(await nodeFrames.next()).toEqual({ type: 'call', requestId: 'read', method: 'session/list', params: {} });
  browser.send(JSON.stringify({ type: 'open', requestId: 'fast', method: 'session/follow', params: {}, initialBatch: true, attachmentAuthorized: true }));
  expect(await nodeFrames.next()).toEqual({ type: 'open', requestId: 'fast', method: 'session/follow', params: {}, initialBatch: true });
  // An observer waiting for a response cannot block the original heartbeat ACK.
  expect((await device.frames.send('node.heartbeat', { node_id: device.node })).type).toBe('ack');
  node.send(JSON.stringify({ type: 'result', observerId: prepare.payload.scope.observerId, requestId: 'read', value: { ok: true, value: { items: [] } } }));
  expect((await browserFrames.next()).requestId).toBe('read');
  const channel = new MessageChannel();
  const parentPort = channel.port1 as unknown as MessagePort;
  const viewer = createReadonlyTransport(channel.port2 as unknown as MessagePort, {onGenerationChanged:()=>{}});
  cleanups.push(()=>{viewer.dispose(); channel.port1.close(); channel.port2.close();});
  bindViewerPort(parentPort, ()=>browser.readyState === WebSocket.OPEN, req=>browser.send(JSON.stringify(req)));
  const result = viewer.rpc.call('/api','session/events',{});
  const request = await nodeFrames.next(frame=>frame.type==='call' && frame.method==='session/page');
  node.send(JSON.stringify({type:'result',observerId:prepare.payload.scope.observerId,requestId:request.requestId,value:{ok:true,value:{items:['via-real-port']}}}));
  sendViewerResponse(parentPort,await browserFrames.next(frame=>frame.requestId===request.requestId));
  expect(await result).toEqual({ok:true,value:{items:['via-real-port']}});

  const largePage = { ok: true, value: { records: [{ text: '完整轨迹😀"\\'.repeat(150_000) }], hasMore: true } };
  browser.send(JSON.stringify({ type: 'call', requestId: 'large-page', method: 'session/page', params: {} }));
  expect(await nodeFrames.next()).toMatchObject({ requestId: 'large-page', method: 'session/page' });
  for (const part of encodeTrajectoryValue({ type: 'result', observerId: prepare.payload.scope.observerId, requestId: 'large-page', value: largePage })) {
    await new Promise<void>((resolve, reject) => node.send(JSON.stringify(part), error => error ? reject(error) : resolve()));
  }
  const decoder = new TrajectoryValueDecoder();
  let restored;
  while (restored === undefined) {
    const part = await browserFrames.next();
    expect(Buffer.byteLength(JSON.stringify(part))).toBeLessThan(TRAJECTORY_MAX_BYTES);
    restored = decoder.push(part);
  }
  expect(restored).toMatchObject({ requestId: 'large-page', value: largePage });
  decoder.finish();
  browser.send(JSON.stringify({ type: 'call', requestId: 'runs', method: 'trajectory/runs', params: {} }));
  expect(await nodeFrames.next()).toEqual({ type: 'call', requestId: 'runs', method: 'trajectory/runs', params: {} });
  node.send(JSON.stringify({ type: 'result', observerId: prepare.payload.scope.observerId, requestId: 'runs', value: { ok: true, value: [] } }));
  expect(await browserFrames.next()).toMatchObject({ requestId: 'runs', value: { ok: true, value: [] } });
  browser.send(JSON.stringify({ type: 'call', requestId: 'cancel', method: 'session/cancel', params: {} }));
  expect(await browserFrames.next()).toMatchObject({ requestId: 'cancel', code: 'read_only' });
  // Shared Work visibility does not grant access to another user's private chat images.
  for (const shared of [false, true]) {
    const chat = await f.http('POST', '/im/v1/conversations', { title: 'Image provenance', type: shared ? 'group' : 'direct', participants: [{ type: 'agent', id: 'assistant' }, ...(shared ? [{ type: 'user', id: 'bob' }] : [])] }, f.tokens.alice);
    expect(chat.status, chat.body).toBe(201);
    const upload = await f.http('POST', `/im/v1/conversations/${chat.body.id}/images?file_name=proof.png`, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAABNklEQVR4nO3ZwQmAMBQFwVRjY5ZtB9qD2ILkILgZ+PdJ2OMb235N33He08f9xh2rfXg1V+C4K3DcFTjuChx3BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrvjj4/mvj+B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBxV+C4K3DcFTjuChx37cFxV+C4K3DcFTjuChx3BY67AsddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx117cNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdwWOuwLHXYHjrsBx1x4cdwWOuwLHXYHjrsBxV+C4K3DcFTjuChx3BY67AsddgeOuwHFX4LgrcNy1B8ddgeOuwHFX4LgrcNwVOO4KHHcFjrsCx12B467AcVfguCtw3BU47gocdx+RTJHLcoVInQAAAABJRU5ErkJggg==', 'base64'), f.tokens.alice, { 'content-type': 'image/png', 'Idempotency-Key': 'proof' });
    expect(upload.status, upload.body).toBe(201);
    const message = await f.http('POST', `/im/v1/conversations/${chat.body.id}/messages`, { sender_user_id: 'alice', content: 'Image', attachments: [upload.body] }, f.tokens.alice);
    expect(message.status, message.body).toBe(201);
    const requestId = `image-${shared}`;
    browser.send(JSON.stringify({ type: 'call', requestId, method: 'session/attachment', params: { args: { request: { attachmentId: 'native-image' } } }, attachmentAuthorized: true }));
    expect((await nodeFrames.next()).method).toBe('trajectory/attachment-source');
    // Fragmented provenance must still be intercepted and authorized before any bytes reach the reader.
    for (const part of encodeTrajectoryValue({ type: 'result', observerId: prepare.payload.scope.observerId, requestId, value: { ok: true, value: { sources: [{ kind: 'chat', conversationId: chat.body.id, messageId: message.body.id, url: upload.body.url }], padding: 'x'.repeat(1_300_000) } } })) {
      await new Promise<void>((resolve, reject) => node.send(JSON.stringify(part), error => error ? reject(error) : resolve()));
    }
    if (!shared) expect(await browserFrames.next()).toMatchObject({ type: 'error', requestId, code: 'attachment_forbidden' });
    else {
      expect(await nodeFrames.next()).toMatchObject({ type: 'call', method: 'session/attachment', requestId, attachmentAuthorized: true });
      node.send(JSON.stringify({ type: 'result', observerId: prepare.payload.scope.observerId, requestId, value: { ok: true, value: { data: 'authorized-bytes' } } }));
      expect((await browserFrames.next()).value.value.data).toBe('authorized-bytes');
    }
  }
  const browserClosed = once(browser, 'close'), nodeClosed = once(node, 'close');
  device.socket.terminate();
  expect((await browserClosed)[0]).toBe(1011);
  expect((await nodeClosed)[0]).toBe(1011);
}, 30_000);

it('rejects an execution outside the selected Work before asking the node', async () => {
  const f = await start(); await bind(f);
  const ticket = await f.http('POST', '/im/v1/auth/ws-ticket', {}, f.tokens.bob);
  const socket = new WebSocket(f.base.replace('http:', 'ws:') + `/im/ws/agent-trajectory?ticket=${ticket.body.ticket}&agent_id=global&session_id=not-this-agent`, { origin: 'http://127.0.0.1:8011' });
  cleanups.push(() => socket.terminate());
  const frames = new Frames(socket);
  expect((await frames.next()).type).toBe('failed');
  expect((await once(socket, 'close'))[0]).toBe(1008);
}, 30_000);

async function registeredMain(f: Awaited<ReturnType<typeof start>>) {
  const device = await bind(f);
  await device.frames.send('agent.work.append', { node_id: device.node, journal_id: 'prepared-work', from_seq: 1,
    events: [{seq:1,event_id:'register-prepared',root_agent_id:'global',session_id:'prepared-main',type:'session_registered',observed_at:new Date().toISOString(),payload:{scope:'global_main'}}] });
  return device;
}

it('admits same-origin LAN chat and authorized trajectory without spending the ticket on rejected origins', async () => {
  const f = await start(), device = await registeredMain(f);
  const port = new URL(f.base).port, host = `192.168.1.50:${port}`;
  const base = f.base.replace('http:', 'ws:');
  const lan = { origin: `http://${host}`, headers: { Host: host } };
  const ticket = await f.http('POST', '/im/v1/auth/ws-ticket', {}, f.tokens.bob);
  expect(ticket.status).toBe(200);
  const chat = new WebSocket(`${base}/im/ws/user?ticket=${ticket.body.ticket}`, lan);
  cleanups.push(() => chat.terminate());
  expect(await new Frames(chat).next()).toMatchObject({ event_type: 'stream.ready' });

  const grant = await f.http('POST', '/im/v1/agents/global/trajectory/prepare', { session_id: 'prepared-main' }, f.tokens.bob);
  expect(grant.status).toBe(200);
  const prepare = await device.frames.next(frame => frame.type === 'trajectory.prepare');
  const url = `${base}/im/ws/agent-trajectory?ticket=${grant.body.ticket}&agent_id=global&session_id=prepared-main`;
  const reject = async (origin?: string, Host = host) => {
    const socket = new WebSocket(url, { origin, headers: { Host } });
    cleanups.push(() => socket.terminate());
    expect((await once(socket, 'close'))[0], origin).toBe(1008);
  };
  await reject();
  await reject(`http://192.168.1.51:${port}`);
  await reject('http://192.168.1.50:81');
  await reject(`https://${host}`);
  await reject(`http://team.example:${port}`, `team.example:${port}`);

  const node = new WebSocket(`${base}/im/ws/node-trajectory?ticket=${prepare.payload.ticket}`);
  cleanups.push(() => node.terminate());
  await once(node, 'open');
  const observerId = prepare.payload.scope.observerId;
  node.send(JSON.stringify({ type: 'ready', observerId, version: '0.4.0-rc.2' }));
  const browser = new WebSocket(url, lan);
  cleanups.push(() => browser.terminate());
  expect(await new Frames(browser).next()).toMatchObject({ type: 'ready', observerId });
  await reject(lan.origin);
});

it.each([false,true])('pairs an authorized prepared reader without repeating node preparation, nodeFirst=%s', async nodeFirst => {
  const f = await start(), device = await registeredMain(f);
  const grant = await f.http('POST','/im/v1/agents/global/trajectory/prepare',{session_id:'prepared-main'},f.tokens.bob);
  expect(grant.status,grant.body).toBe(200);
  expect(grant.body.expires_at).toBeGreaterThan(Date.now());
  const prepare = await device.frames.next(frame=>frame.type==='trajectory.prepare');
  let node: WebSocket | undefined;
  const pairNode = async () => {
    node = new WebSocket(f.base.replace('http:','ws:')+`/im/ws/node-trajectory?ticket=${prepare.payload.ticket}`);
    cleanups.push(()=>node!.terminate());
    await once(node,'open');
    node.send(JSON.stringify({type:'ready',observerId:prepare.payload.scope.observerId,version:'0.4.0-rc.2'}));
  };
  if(nodeFirst) await pairNode();
  const url=f.base.replace('http:','ws:')+`/im/ws/agent-trajectory?ticket=${grant.body.ticket}&agent_id=global&session_id=prepared-main`;
  const browser=new WebSocket(url,{origin:'http://127.0.0.1:8011'}), frames=new Frames(browser);
  cleanups.push(()=>browser.terminate());
  await once(browser,'open');
  if(!nodeFirst) await pairNode();
  expect(await frames.next()).toMatchObject({type:'ready',observerId:prepare.payload.scope.observerId});
  const reused=new WebSocket(url,{origin:'http://127.0.0.1:8011'});cleanups.push(()=>reused.terminate());
  expect((await once(reused,'close'))[0]).toBe(1008);
  expect((await device.frames.send('node.heartbeat',{node_id:device.node})).type).toBe('ack');
  expect(device.frames.queue.filter(frame=>frame.type==='trajectory.prepare')).toHaveLength(0);
});

it('refuses to retarget a prepared ticket and releases its node observation',async()=>{
  const f=await start(),device=await registeredMain(f);
  expect((await f.http('POST','/im/v1/agents/global/trajectory/prepare',{session_id:'outside'},f.tokens.bob)).status).toBe(404);
  const grant=await f.http('POST','/im/v1/agents/global/trajectory/prepare',{session_id:'prepared-main'},f.tokens.bob);
  const prepare=await device.frames.next(frame=>frame.type==='trajectory.prepare');
  const node=new WebSocket(f.base.replace('http:','ws:')+`/im/ws/node-trajectory?ticket=${prepare.payload.ticket}`);cleanups.push(()=>node.terminate());await once(node,'open');
  const closed=once(node,'close');
  const browser=new WebSocket(f.base.replace('http:','ws:')+`/im/ws/agent-trajectory?ticket=${grant.body.ticket}&agent_id=global&session_id=outside`,{origin:'http://127.0.0.1:8011'});cleanups.push(()=>browser.terminate());
  expect((await once(browser,'close'))[0]).toBe(1008);
  expect((await closed)[0]).toBe(1008);
});

it('expires an unclaimed prepared reader even when the node has already paired',async()=>{
  const f=await start(),device=await registeredMain(f);
  const grant=await f.http('POST','/im/v1/agents/global/trajectory/prepare',{session_id:'prepared-main'},f.tokens.bob);
  const prepare=await device.frames.next(frame=>frame.type==='trajectory.prepare');
  const node=new WebSocket(f.base.replace('http:','ws:')+`/im/ws/node-trajectory?ticket=${prepare.payload.ticket}`);cleanups.push(()=>node.terminate());await once(node,'open');
  node.send(JSON.stringify({type:'ready',observerId:prepare.payload.scope.observerId,version:'0.4.0-rc.2'}));
  // Bound the real expiry separately from process startup and password hashing in the fixture.
  const remaining = Math.max(0,grant.body.expires_at - Date.now());
  expect(grant.body.expires_in).toBe(15);
  expect((await once(node,'close',{signal:AbortSignal.timeout(remaining + 3000)}))[0]).toBe(1013);
  expect(Date.now()).toBeGreaterThanOrEqual(grant.body.expires_at);
  const browser=new WebSocket(f.base.replace('http:','ws:')+`/im/ws/agent-trajectory?ticket=${grant.body.ticket}&agent_id=global&session_id=prepared-main`,{origin:'http://127.0.0.1:8011'});cleanups.push(()=>browser.terminate());
  expect((await once(browser,'close'))[0]).toBe(1008);
},30000);


it('embeds a scoped prepared capability in authenticated HTML and starts the node before browser admission',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'trajectory-html-'));
  cleanups.push(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'index.html'),'<html><body><div id="root"></div></body></html>');
  const f=await start(undefined,{IM_FRONTEND_DIST_DIR:dir}),device=await registeredMain(f);
  const policy=openDatabase(f.dbPath);policy.exec('UPDATE team_settings SET public_application_enabled=1');policy.close();
  const registered=await f.http('POST','/im/v1/auth/register',{username:'html-reader',password:'secret-password',display_name:'Reader'},undefined,{'x-im-session':'browser',origin:'http://127.0.0.1:8011'});
  expect(registered.status).toBe(201);
  const db=openDatabase(f.dbPath);db.prepare("UPDATE users SET membership_status='active' WHERE id=?").run(registered.body.user.id);db.close();
  const page=await f.http('GET','/settings/agents/global?view=work&work_view=trajectory&execution=prepared-main',undefined,undefined,{cookie:registered.headers.get('set-cookie')!.split(';')[0]});
  expect(page.status).toBe(200);
  expect(page.headers.get('cache-control')).toContain('no-store');
  const bootstrap=JSON.parse(page.body.match(/<script id="nano-page-bootstrap" type="application\/json">(.*?)<\/script>/)[1]);
  const capability=bootstrap.data['/im/v1/agents/global/trajectory/prepare?session_id=prepared-main'];
  expect(capability.ticket).toEqual(expect.any(String));expect(capability.expires_at).toBeGreaterThan(Date.now());
  const prepare=await device.frames.next(frame=>frame.type==='trajectory.prepare');
  expect(prepare.payload.scope.sessionId).toBe('prepared-main');
  // Logout must tear down even an unclaimed observation.
  const node=new WebSocket(f.base.replace('http:','ws:')+`/im/ws/node-trajectory?ticket=${prepare.payload.ticket}`);cleanups.push(()=>node.terminate());await once(node,'open');
  const closed=once(node,'close');
  const logout=await f.http('POST','/im/v1/auth/logout',{},undefined,{'x-im-session':'browser',origin:'http://127.0.0.1:8011',cookie:registered.headers.get('set-cookie')!.split(';')[0]});
  expect(logout.status).toBe(200);expect((await closed)[0]).toBe(1008);
  const browser=new WebSocket(f.base.replace('http:','ws:')+`/im/ws/agent-trajectory?ticket=${capability.ticket}&agent_id=global&session_id=prepared-main`,{origin:'http://127.0.0.1:8011'});cleanups.push(()=>browser.terminate());
  expect((await once(browser,'close'))[0]).toBe(1008);
});

it('bounds first-frame preparation in either pairing order and keeps successful retries open', async () => {
  const f = await start(), device = await registeredMain(f);
  const connect = async (nodeFirst: boolean) => {
    const grant = await f.http('POST', '/im/v1/agents/global/trajectory/prepare', { session_id: 'prepared-main' }, f.tokens.bob);
    expect(grant.status, grant.body).toBe(200);
    const prepare = await device.frames.next(frame => frame.type === 'trajectory.prepare');
    const browserUrl = f.base.replace('http:', 'ws:') + `/im/ws/agent-trajectory?ticket=${grant.body.ticket}&agent_id=global&session_id=prepared-main`;
    const nodeUrl = f.base.replace('http:', 'ws:') + `/im/ws/node-trajectory?ticket=${prepare.payload.ticket}`;
    const first = new WebSocket(nodeFirst ? nodeUrl : browserUrl, { origin: 'http://127.0.0.1:8011' });
    cleanups.push(() => first.terminate());
    await once(first, 'open');
    const second = new WebSocket(nodeFirst ? browserUrl : nodeUrl, { origin: 'http://127.0.0.1:8011' });
    cleanups.push(() => second.terminate());
    const browser = nodeFirst ? second : first, node = nodeFirst ? first : second;
    const frames = new Frames(browser);
    await once(second, 'open');
    return { browser, node, frames, observerId: prepare.payload.scope.observerId };
  };
  const stalled = await Promise.all([connect(false), connect(true)]);
  const deadline = AbortSignal.timeout(35_000);
  const closed = stalled.map(async ({ browser, node }) => {
    const [browserClose, nodeClose] = await Promise.all([
      once(browser, 'close', { signal: deadline }), once(node, 'close', { signal: deadline }),
    ]);
    expect(browserClose[0]).toBe(1013);
    expect(browserClose[1].toString()).toContain('超时');
    expect(nodeClose[0]).toBe(1013);
  });
  // A stalled observer must not interfere with business ACKs.
  expect((await device.frames.send('node.heartbeat', { node_id: device.node })).type).toBe('ack');
  await Promise.all(closed);
  for (const reader of stalled) {
    expect(await device.frames.next(frame => frame.type === 'trajectory.close' && frame.payload.observer_id === reader.observerId)).toBeDefined();
  }
  const retry = await connect(false);
  expect(stalled.map(reader => reader.observerId)).not.toContain(retry.observerId);
  retry.node.send(JSON.stringify({ type: 'ready', observerId: retry.observerId, version: '0.4.0-rc.2' }));
  expect(await retry.frames.next()).toMatchObject({ type: 'ready', observerId: retry.observerId });
  // The readiness deadline must not become a limit on quiet, established readers.
  await new Promise(resolve => setTimeout(resolve, 31_000));
  expect(retry.browser.readyState).toBe(WebSocket.OPEN);
  expect(retry.node.readyState).toBe(WebSocket.OPEN);
  retry.browser.send(JSON.stringify({ type: 'call', requestId: 'after-deadline', method: 'session/list', params: {} }));
  const nodeFrames = new Frames(retry.node);
  expect(await nodeFrames.next()).toMatchObject({ requestId: 'after-deadline' });
}, 75_000);
