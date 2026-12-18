import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { NodeUpdates, registerNodeUpdateRoutes } from '../src/node-updates.js';
import { Messaging } from '../src/messaging.js';
import { fixture } from './control-fixture.js';
import { createServer } from '../src/server.js';
import { digest } from '../src/identity.js';

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, {recursive:true, force:true}); });
const target = {version:'1.2.3', source_commit:'a'.repeat(40), sha256:'b'.repeat(64), package:'nano-node.tgz',
  node_major:24, pnpm_version:'11.7.0', updater_protocol:1, data_epoch:1,
  download_url:'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz'};
const old = {kind:'managed' as const, version:'1.2.2', source_commit:'c'.repeat(40),sha256:'d'.repeat(64),updater_protocol:1,data_epoch:1};
const id = {node_id:'n',owner_id:'o1',node_epoch:3};
function setup() {
  const f = fixture();
  const dir = mkdtempSync(join(tmpdir(),'nano-update-server-')); homes.push(dir);
  writeFileSync(join(dir,'manifest.json'), JSON.stringify(target));
  f.ctx.publicUrl = 'https://im.test';
  f.db.prepare('INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES(?,?,?)').run('n','o1',3);
  let online = true;
  f.ctx.gateway.isOnline = () => online;
  const sent: any[] = [];
  f.ctx.gateway.send = (node, frame) => {if (frame.type === 'relay.message' && f.ctx.updates?.gate(node)) return false;sent.push(frame);return online;};
  f.ctx.gateway.broadcast = vi.fn();
  f.ctx.messaging = new Messaging(f.ctx);
  const updates = f.ctx.updates = new NodeUpdates(f.ctx,dir);
  updates.register(id,old);
  const start = (request_id='click') => updates.begin('n','o1',{request_id,version:target.version,sha256:target.sha256});
  const progress = (operation_id:string, action:string, state?:string, rest={}) => updates.report(id,{operation_id,action,state,...rest});
  const prepare = () => {const op=start();progress(op.id,'progress','downloading');progress(op.id,'progress','installing');progress(op.id,'prepare');return op;};
  return {...f,dir,updates,sent,start,progress,prepare,offline:()=>{online=false;}};
}
it('checks metadata without dispatch, binds each click to the displayed target and retains request receipts', () => {
  const f=setup();
  expect(f.updates.view({node_id:'n',owner_id:'o1'}).available).toBe(true);
  expect(f.sent).toEqual([]);
  expect(()=>f.updates.begin('n','o1',{request_id:'stale',version:'1.2.4',sha256:target.sha256})).toThrow('Published version changed');
  const a=f.start(); const duplicate=f.start('second-click');expect(duplicate.id).toBe(a.id);
  f.progress(a.id,'terminal','cancelled',{resumed:true});
  expect(f.start('second-click').state).toBe('cancelled');
  expect(f.start('retry').id).not.toBe(a.id);
  expect(()=>f.updates.begin('n','o2',{request_id:'other'})).toThrow('Computer not found');
});
it('selects and snapshots the authenticated computer platform even when Windows and Unix publish the same version', () => {
  const f = setup();
  const view = () => f.updates.view(id);
  const base = target.download_url.slice(0, target.download_url.lastIndexOf('/') + 1);
  const windows = {...target, platform: 'win32-x64', package: 'windows-x64.json', size: 512, sha256: 'e'.repeat(64),
    download_url: base + 'windows-x64.json', installer: {download_url: base + 'Crewden-Setup-x64.exe', size: 4096, sha256: 'f'.repeat(64)}};
  const path = join(f.dir, 'manifest.win32-x64.json');
  f.updates.register(id, {...old, platform: 'win32-x64'});
  expect(view()).toMatchObject({target:null, reason:'unpublished', install_command:''});
  writeFileSync(path, JSON.stringify(windows));
  expect(view().target).toEqual(windows);
  expect(() => f.start()).toThrow('Published version changed');
  const op = f.updates.begin('n', 'o1', {request_id:'windows', version:windows.version, sha256:windows.sha256});
  writeFileSync(path, JSON.stringify({...windows, sha256:'8'.repeat(64)}));
  expect(view().operation?.target).toEqual(op.target);
  f.progress(op.id, 'terminal', 'cancelled');
  f.updates.register(id, {...old, platform:'win32-arm64'});
  expect(view()).toMatchObject({target:null, available:false, install_command:''});
  f.updates.register(id, old);
  expect(view().target).toEqual(target);
});

it('matches desktop platforms and marks shell_protocol mismatches as incompatible', () => {
  const f = setup();
  const view = () => f.updates.view(id);
  const base = target.download_url.slice(0, target.download_url.lastIndexOf('/') + 1);
  const macDesktop = {
    ...target,
    platform: 'desktop-darwin-arm64',
    package: 'desktop-darwin-arm64.json',
    size: 512,
    shell_protocol: 1,
    sha256: '7'.repeat(64),
    download_url: base + 'desktop-darwin-arm64.json',
    installer: { download_url: base + 'Crewden-Desktop-arm64.dmg', size: 8192, sha256: '9'.repeat(64) },
  };
  const winDesktop = {
    ...target,
    platform: 'desktop-win32-x64',
    package: 'desktop-win32-x64.json',
    size: 512,
    shell_protocol: 1,
    sha256: '6'.repeat(64),
    download_url: base + 'desktop-win32-x64.json',
    installer: { download_url: base + 'Crewden-Desktop-Setup-x64.exe', size: 8192, sha256: '5'.repeat(64) },
  };
  writeFileSync(join(f.dir, 'manifest.desktop-darwin-arm64.json'), JSON.stringify(macDesktop));
  writeFileSync(join(f.dir, 'manifest.desktop-win32-x64.json'), JSON.stringify(winDesktop));

  f.updates.register(id, { ...old, platform: 'desktop-darwin-arm64', shell_protocol: 1 });
  expect(view()).toMatchObject({ available: true, reason: 'available', target: macDesktop });

  f.updates.register(id, { ...old, platform: 'desktop-win32-x64', shell_protocol: 1 });
  expect(view()).toMatchObject({ available: true, reason: 'available', target: winDesktop });

  f.updates.register(id, { ...old, platform: 'desktop-darwin-arm64', shell_protocol: 2 });
  expect(view()).toMatchObject({ available: false, reason: 'incompatible' });
});
it('arbitrates cancel and switch and rejects success until the exact release reconnects', () => {
  const f=setup();const a=f.prepare();f.updates.cancel('n','o1',a.id);
  expect(()=>f.progress(a.id,'claim_switch')).toThrow('no longer authorized');
  expect(()=>f.progress(a.id,'terminal','cancelled')).toThrow('must resume');
  f.progress(a.id,'terminal','cancelled',{resumed:true});
  const b=f.start('retry');f.progress(b.id,'progress','downloading');f.progress(b.id,'progress','installing');f.progress(b.id,'prepare');f.progress(b.id,'claim_switch');
  expect(()=>f.updates.cancel('n','o1',b.id)).toThrow('already switching');
  f.progress(b.id,'progress','verifying');
  expect(()=>f.progress(b.id,'terminal','succeeded')).toThrow('has not connected');
  f.updates.register(id,{...old,...target,kind:'managed'});f.progress(b.id,'terminal','succeeded');
  expect(f.updates.view({node_id:'n',owner_id:'o1'}).reason).toBe('current');
});
function preparingWithMessage() {
  const f=setup(); const a=f.prepare();
  f.db.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('message','chat','u1','user','Continue after update','pending',?)").run(new Date().toISOString());
  f.db.prepare("INSERT INTO relay_tasks VALUES('relay','message','chat','n',?,'key','sent',NULL,NULL,?,?)")
    .run(JSON.stringify({agent_id:'a',conversation_id:'chat',idempotency_key:'key',metadata:{node_epoch:3}}),new Date().toISOString(),new Date().toISOString());
  const event=vi.fn();
  f.ctx.messaging.event=event;
  return {...f, a, event};
}
it('holds delivery during busy probes without flashing a switch notice, then shows switching and recovery', () => {
  const f=preparingWithMessage();
  for (let i=0;i<2;i++) {
    expect(f.updates.acceptingQueue('n')).toBe(true);
    expect(f.updates.messageWait('message')).toBeNull();
    f.progress(f.a.id,'resume');
    expect(f.updates.acceptingQueue('n')).toBe(false);
    f.progress(f.a.id,'prepare');
  }
  expect(f.event).not.toHaveBeenCalled();
  f.progress(f.a.id,'claim_switch');
  expect(f.updates.messageWait('message')).toBe('updating');
  f.progress(f.a.id,'progress','verifying');
  f.progress(f.a.id,'terminal','recovery_required');
  expect(f.updates.messageWait('message')).toBe('recovery_required');
  f.updates.reconnect(id);
  expect(f.updates.messageWait('message')).toBeNull();
  expect(f.event.mock.calls.map(call=>call[3].update_wait)).toEqual(['updating','recovery_required',null]);
});
it('replays a sent message when a preparation is cancelled without a reconnect', () => {
  const f=preparingWithMessage(), a=f.a;
  expect(f.updates.acceptingQueue('n')).toBe(true);
  expect(f.updates.messageWait('message')).toBeNull();
  f.updates.cancel('n','o1',a.id);f.progress(a.id,'terminal','cancelled',{resumed:true});
  expect(f.sent.filter(x=>x.type==='relay.message')).toHaveLength(1);
  expect(f.updates.messageWait('message')).toBeNull();
});
it('expires an absent worker truthfully and rejects an obsolete epoch', () => {
  const f=setup();const a=f.prepare();
  f.db.prepare('UPDATE node_update_operations SET updated_at=? WHERE id=?').run('2000-01-01T00:00:00Z',a.id);
  f.updates.sweep();expect(f.updates.gate('n')?.state).toBe('recovery_required');
  expect(f.updates.acceptingQueue('n')).toBe(false);
  f.db.prepare('UPDATE node_binding_state SET node_epoch=4').run();
  expect(()=>f.progress(a.id,'poll')).toThrow('identity changed');expect(f.updates.gate('n')).toBeUndefined();
});
it('keeps rollback gated until the original release is really online', () => {
  const f=setup();const a=f.prepare();f.progress(a.id,'claim_switch');f.progress(a.id,'progress','rolling_back');
  f.offline();expect(()=>f.progress(a.id,'terminal','rolled_back')).toThrow('has not connected');
  expect(f.updates.gate('n')?.state).toBe('rolling_back');
});
it('authenticates the updater report independently of a browser session or live WebSocket', async () => {
  const f=setup();const op=f.start();const app=Fastify();
  f.ctx.identity.authenticateRuntime=(token)=>token==='runtime-token'?id:null;
  registerNodeUpdateRoutes(app,f.ctx,f.dir);
  try {
    expect((await app.inject({method:'POST',url:'/im/v1/node-update/report',headers:{authorization:'Bearer browser-token'},payload:{node_id:'n',operation_id:op.id,action:'poll'}})).statusCode).toBe(401);
    f.offline();
    const result=await app.inject({method:'POST',url:'/im/v1/node-update/report',headers:{authorization:'Bearer runtime-token'},payload:{node_id:'n',operation_id:op.id,action:'poll'}});
    expect(result.statusCode).toBe(200);expect(result.json().operation.id).toBe(op.id);expect(result.json().registered.online).toBe(false);
  } finally {await app.close();}
});
it('preserves runtime authentication through the full server response hooks while disconnected', async () => {
  const dir=mkdtempSync(join(tmpdir(),'nano-update-http-'));homes.push(dir);
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(target));
  const app=await createServer({dbPath:join(dir,'im.db'),publicUrl:'http://localhost',nodeReleaseDir:dir});
  try {
    const {db,updates,gateway}=app.im;
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES('u','owner','Owner','o1','active',datetime('now'))").run();
    db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('n','o1','Laptop','online')").run();
    db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch,runtime_token_hash) VALUES('n','o1',3,?)").run(digest('runtime-token'));
    gateway.isOnline=()=>true;gateway.send=()=>true;
    updates!.register(id,old);
    const op=updates!.begin('n','o1',{request_id:'click',version:target.version,sha256:target.sha256});
    gateway.isOnline=()=>false;
    const result=await app.inject({method:'POST',url:'/im/v1/node-update/report',headers:{authorization:'Bearer runtime-token'},payload:{node_id:'n',operation_id:op.id,action:'poll'}});
    expect(result.statusCode).toBe(200);expect(result.json().operation.id).toBe(op.id);
    expect(result.json().registered.online).toBe(false);
    expect((await app.inject({method:'GET',url:'/im/v1/nodes',headers:{authorization:'Bearer runtime-token'}})).statusCode).toBe(401);
  } finally {await app.close();}
});
