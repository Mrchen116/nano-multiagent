import { afterEach, expect, test, vi } from 'vitest';
import { createServer, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { InboxStore } from '../src/inbox.js';
import type { WorkDraft } from '@nano/product-contracts';
import { WorkSync } from '../src/work-sync.js';

interface Call { method: string; path: string; body: any; bytes: number; authorization?: string; produced?: string; processing?: string }
const cleanups: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const json = (response: ServerResponse, data: unknown) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(data)); };
const event = (index: number, text = 'small'): WorkDraft => ({ event_id: `event-${index}`, root_agent_id: 'root', session_id: 'session', type: 'recording_degraded', payload: { text } });

async function fixture(handler: (call: Call, response: ServerResponse) => void | Promise<void>, options: { available?: () => boolean; edgeRelay?: () => boolean; boundPayloads?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'work-uploader-')), path = join(dir, 'inbox.db');
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const inbox = new InboxStore(path, undefined, { boundPayloads: options.boundPayloads ?? false }); cleanups.push(() => inbox.close());
  const calls: Call[] = [], errors: unknown[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks), call = { method: request.method!, path: request.url!, body: body.length ? JSON.parse(body.toString()) : undefined,
      bytes: body.length, authorization: request.headers.authorization, produced: request.headers['x-work-produced-seq'] as string | undefined, processing: request.headers['x-work-processing-pending'] as string | undefined };
    calls.push(call);
    await handler(call, response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve, reject) => { server.closeAllConnections(); server.close(error => error ? reject(error) : resolve()); }));
  const address = server.address() as { port: number };
  const make = () => new WorkSync({ nodeId: 'node', inbox, url: `http://127.0.0.1:${address.port}`, credentials: () => 'persistent-runtime-secret',
    available: options.available, edgeRelay: options.edgeRelay, onError: error => errors.push(error) });
  const sync = make(); cleanups.push(() => sync.stop());
  return { inbox, sync, make, calls, errors, path };
}

test('capability-gated lazy batches advance a lagging ACK and replay retained history after center recovery', async () => {
  let remote = 200, available = false;
  const f = await fixture((call, response) => {
    if (call.method === 'POST') {
      expect(call.body.from_seq).toBe(remote + 1);
      remote = call.body.events.at(-1).seq;
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  }, { available: () => available });
  for (let index = 1; index <= 250; index++) f.inbox.append(event(index));
  f.inbox.acknowledge(190);
  f.sync.start(); f.sync.signal();
  await new Promise(resolve => setImmediate(resolve)); expect(f.calls).toEqual([]);
  available = true; f.sync.signal();
  await expect.poll(() => f.inbox.throughSeq).toBe(250);
  expect(f.calls.find(call => call.method === 'POST')!.body.from_seq).toBe(201);
  expect(f.calls.every(call => !call.path.includes('secret') && call.authorization === 'Bearer persistent-runtime-secret')).toBe(true);
  await f.sync.stop();
  remote = 0;
  const recovered = f.make(); cleanups.push(() => recovered.stop()); recovered.start();
  await expect.poll(() => remote).toBe(250);
  expect(f.inbox.throughSeq).toBe(250); expect(f.inbox.journalSeq).toBe(250);
  for (const call of f.calls.filter(call => call.method === 'POST')) {
    expect(call.bytes).toBeLessThanOrEqual(32 * 1024); expect(call.body.events.length).toBeLessThanOrEqual(100);
  }
  expect(f.errors).toEqual([]);
});

test('a 4 MiB event resumes only missing parts after an uncertain HTTP result and preserves the full body', async () => {
  let remote = 0, failedOnce = false, identity: any, restored: any;
  const received = new Map<number, Buffer>();
  const f = await fixture((call, response) => {
    const part = call.method === 'PUT' ? Number(call.path.split('/').at(-1)) : undefined;
    if (part !== undefined) {
      identity ??= call.body;
      expect(call.body.sha256).toBe(identity.sha256);
      const raw = Buffer.from(call.body.data, 'base64');
      expect(raw.length).toBeLessThanOrEqual(16 * 1024); expect(sha(raw)).toBe(call.body.part_sha256);
      received.set(part, raw);
      if (part === 2 && !failedOnce) { failedOnce = true; response.destroy(); return; }
      if (received.size === identity.total_parts) {
        const rawEvent = Buffer.concat([...received].sort(([a], [b]) => a - b).map(([, bytes]) => bytes));
        expect(sha(rawEvent)).toBe(identity.sha256); expect(rawEvent.length).toBe(identity.total_bytes);
        restored = JSON.parse(rawEvent.toString()); remote = 1;
      }
    }
    json(response, { through_seq: remote, expected_seq: remote + 1, ...(received.size && !remote ? { pending_event: {
      seq: 1, event_id: identity.event_id, sha256: identity.sha256, total_parts: identity.total_parts, received_parts: [...received.keys()],
    } } : {}) });
  });
  const original = event(1, '文'.repeat(Math.ceil(4 * 1024 * 1024 / 3)));
  f.inbox.append(original); f.sync.start();
  await expect.poll(() => f.inbox.throughSeq, { timeout: 12000 }).toBe(1);
  expect(restored).toEqual({ ...original, seq: 1 });
  expect(f.calls.filter(call => call.method === 'PUT' && call.path.endsWith('/parts/2'))).toHaveLength(1);
  expect(f.calls.filter(call => call.method === 'GET').length).toBeGreaterThanOrEqual(2);
  expect(f.calls.filter(call => call.method === 'PUT').every(call => call.bytes <= 64 * 1024)).toBe(true);
  expect(f.errors).toHaveLength(1);
});

test('cursor corruption or a missing local interval pauses without skipping source events', async () => {
  let cursor = 4;
  const f = await fixture((_call, response) => json(response, { through_seq: cursor, expected_seq: cursor + 1 }));
  for (let index = 1; index <= 3; index++) f.inbox.append(event(index));
  f.sync.start();
  await expect.poll(() => f.errors.length).toBe(1);
  expect(f.sync.diagnostic).toBe('paused');
  f.sync.signal();
  expect(f.sync.diagnostic).toBe('paused');
  expect(String(f.errors[0])).toContain('invalid_cursor'); expect(f.inbox.throughSeq).toBe(0);
  await f.sync.stop(); cursor = 1;
  const database = new DatabaseSync(f.path); database.prepare('DELETE FROM journal WHERE seq=2').run(); database.close();
  const recovered = f.make(); cleanups.push(() => recovered.stop()); recovered.start();
  await expect.poll(() => f.errors.length).toBe(2);
  expect(String(f.errors[1])).toContain('local_journal_gap'); expect(f.inbox.throughSeq).toBe(1);
  expect(f.calls.every(call => call.method === 'GET')).toBe(true);
});

test('events beyond 16 MiB remain local and pause Work rather than creating an oversized upload', async () => {
  const f = await fixture((_call, response) => json(response, { through_seq: 0, expected_seq: 1 }));
  f.inbox.append(event(1, 'x'.repeat(16 * 1024 * 1024)));
  f.sync.start();
  await expect.poll(() => f.errors.length).toBe(1);
  f.sync.signal(); await new Promise(resolve => setImmediate(resolve));
  expect(String(f.errors[0])).toContain('event_too_large');
  expect(f.calls.map(call => call.method)).toEqual(['GET']);
  expect(f.inbox.throughSeq).toBe(0); expect(f.inbox.journalSeq).toBe(1);
});

test('stop cancels a pending HTTP response promptly and never acknowledges its unconfirmed event', async () => {
  const f = await fixture(() => {});
  f.inbox.append(event(1)); f.sync.start();
  await expect.poll(() => f.calls.length).toBe(1);
  const started = Date.now(); await f.sync.stop();
  expect(Date.now() - started).toBeLessThan(500);
  expect(f.inbox.throughSeq).toBe(0); expect(f.errors).toEqual([]);
});

test('all parts durable before a center crash still finalize on restart',async()=>{
 let committed=false;
 const f=await fixture((call,response)=>{
  const event=f.inbox.journal(0,1)[0]!,raw=Buffer.from(JSON.stringify(event)),total=Math.ceil(raw.length/16384);
  if(call.method==='PUT') {expect(call.path.endsWith(`/parts/${total-1}`)).toBe(true);committed=true;}
  json(response,{through_seq:committed?1:0,expected_seq:committed?2:1,...(committed?{}:{pending_event:{seq:1,event_id:event.event_id,sha256:sha(raw),total_parts:total,received_parts:Array.from({length:total},(_,i)=>i)}})});
 });
 f.inbox.append(event(1,'x'.repeat(106*1024)));f.sync.start();
 await expect.poll(()=>f.inbox.throughSeq).toBe(1);expect(f.calls.filter(c=>c.method==='PUT')).toHaveLength(1);expect(f.errors).toEqual([]);
});
test('a busy center Retry-After remains a minimum even during the first jittered retry',async()=>{
 const times:number[]=[];
 let available=true;
 const f=await fixture((_call,response)=>{
  times.push(Date.now());
  if(times.length===1){response.statusCode=429;response.setHeader('retry-after','2');json(response,{detail:'work_sync_busy'});}
  else json(response,{through_seq:0,expected_seq:1});
 }, {available:()=>available});
 const clock = vi.spyOn(performance,'now').mockReturnValue(50);
 try {
  f.sync.start();await expect.poll(()=>f.errors.length).toBe(1);
  clock.mockReturnValue(10_049);
  expect(f.sync.diagnostic).toBeUndefined();
  clock.mockReturnValue(10_050);f.sync.signal();
  expect(f.sync.diagnostic).toBe('retrying');
  available=false; f.sync.signal();
  expect(f.sync.diagnostic).toBe('waiting');
  available=true;
  expect(f.sync.diagnostic).toBe('retrying');
  await expect.poll(()=>f.calls.length,{timeout:5000}).toBe(2);
  await expect.poll(()=>f.sync.diagnostic).toBeUndefined();
 } finally {clock.mockRestore();}
 expect(times[1]!-times[0]!).toBeGreaterThanOrEqual(2000);expect(f.errors).toHaveLength(1);
});


test('reports processing separately from upload ACK, including completion with no new events', async () => {
  let remote=0;
  const f=await fixture((call,response)=>{if(call.method==='POST')remote=call.body.events.at(-1).seq;json(response,{through_seq:remote,expected_seq:remote+1});});
  f.inbox.workPending('main',true);f.inbox.append(event(1));f.sync.start();
  await expect.poll(()=>f.inbox.throughSeq).toBe(1);
  expect(f.calls.at(-1)).toMatchObject({produced:'1',processing:'true'});
  f.inbox.workPending('main',false);f.sync.signal();
  await expect.poll(()=>f.calls.at(-1)?.processing).toBe('false');
  expect(f.calls.at(-1)).toMatchObject({method:'GET',produced:'1'});
  expect(f.inbox.journalSeq).toBe(1);expect(f.errors).toEqual([]);
});

test('redaction refreshes a stale partial cursor and preserves a following peer event', async () => {
  let receivedGet!: () => void, replyGet!: () => void;
  const getStarted = new Promise<void>(resolve => { receivedGet = resolve; });
  const releaseGet = new Promise<void>(resolve => { replyGet = resolve; });
  let remote = 0, oldCursor = true;
  const target = event(1, 'private'.repeat(6000));
  const peer = { ...event(2, 'still working'), root_agent_id: 'peer' };
  const f = await fixture(async (call, response) => {
    if (call.method === 'GET' && oldCursor) {
      oldCursor = false;
      const raw = Buffer.from(JSON.stringify({ ...target, seq: 1 }));
      receivedGet();
      await releaseGet;
      json(response, { through_seq: 0, expected_seq: 1, pending_event: {
        seq: 1, event_id: target.event_id, sha256: sha(raw),
        total_parts: Math.ceil(raw.length / 16384), received_parts: [0],
      } });
      return;
    }
    if (call.method === 'POST') {
      expect(call.body.events).toEqual([
        { seq: 1, event_id: target.event_id, root_agent_id: 'root', session_id: 'redacted', type: 'work_redacted', payload: {} },
        { ...peer, seq: 2 },
      ]);
      remote = 2;
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append(target);
  f.inbox.append(peer);
  f.sync.start();
  await getStarted;
  try {
    expect(f.inbox.deletionWork('root')).toEqual({ journal_id: f.inbox.journalId, entries: [{ seq: 1, event_id: target.event_id }] });
    f.inbox.append(event(3, 'late target'));
    f.inbox.purgeAgent('root', ['session']);
    f.sync.redacted();
  } finally { replyGet(); }
  await expect.poll(() => f.inbox.throughSeq).toBe(2);
  expect(f.inbox.journalSeq).toBe(2);
  expect(f.calls.slice(0, 3).map(call => call.method)).toEqual(['GET', 'GET', 'POST']);
  expect(f.errors).toEqual([]);
});

test('only settled execution scopes are announced while local Work remains pending', async () => {
  const f = await fixture((_call, response) => json(response, {through_seq:0}));
  const agents = ['root', 'peer'];
  const ready = () => f.inbox.readyWorkAgents(agents, session => session === 'main' ? 'root' : undefined);
  f.inbox.append(event(1));
  f.inbox.append({...event(2), root_agent_id:'peer'});
  f.inbox.workPending('main', true);
  expect(ready()).toEqual({peer:2});
  f.inbox.workPending('main', true, true);
  expect(ready()).toEqual({root:{main:1},peer:2});
  f.inbox.appendAfterWork({...event(3), root_agent_id:'peer'}, 5);
  expect(ready()).toEqual({root:{main:1}});
  f.inbox.workPending('main', false);
  expect(ready()).toEqual({root:1});
  f.inbox.workPending('unbound', true);
  expect(ready()).toEqual({});
});

test('write side rejects malformed drafts in append and appendAfterWork before persistence', async () => {
  const f = await fixture((_call, response) => json(response, { through_seq: 0, expected_seq: 1 }));
  const badRegistration = {
    event_id: 'undefined:registered',
    root_agent_id: 'root',
    session_id: undefined as unknown as string,
    type: 'session_registered',
    payload: { scope: 'global_main', title: 'root' },
  } as WorkDraft;
  expect(() => f.inbox.append(badRegistration)).toThrow('invalid_sequence');
  expect(() => f.inbox.append({ ...event(1), session_id: '' })).toThrow('invalid_sequence');
  expect(() => f.inbox.append({
    event_id: 'bad-number',
    root_agent_id: 'root',
    session_id: 'session',
    type: 'tool_end',
    payload: { tool_name: 'read', duration_ms: Number.NaN },
  })).toThrow('invalid_event');
  // Deferred waiting facts must fail fast instead of poisoning later recordWork() transactions.
  expect(() => f.inbox.appendAfterWork(badRegistration, 5)).toThrow('invalid_sequence');
  expect(f.inbox.journalSeq).toBe(0);
});

test('quarantines a corrupt historical journal row and rolls over so peer agents keep syncing', async () => {
  const remoteByJournal = new Map<string, number>();
  const delivered: any[] = [];
  const f = await fixture((call, response) => {
    const journalId = /\/journals\/([^/]+)/.exec(call.path)![1]!;
    let remote = remoteByJournal.get(journalId) ?? 0;
    if (call.method === 'POST') {
      expect(call.body.from_seq).toBe(remote + 1);
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
      remoteByJournal.set(journalId, remote);
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({
    event_id: 'main:registered',
    root_agent_id: 'root',
    session_id: 'main',
    type: 'session_registered',
    payload: { scope: 'global_main', title: 'root' },
  });
  f.inbox.append({
    event_id: 'peer-main:registered',
    root_agent_id: 'peer',
    session_id: 'peer-main',
    type: 'session_registered',
    payload: { scope: 'global_main', title: 'peer' },
  });
  f.sync.start();
  await expect.poll(() => f.inbox.throughSeq).toBe(2);
  await f.sync.stop();

  const oldJournalId = f.inbox.journalId;
  const corruptBody = JSON.stringify({
    seq: 3,
    event_id: 'undefined:registered',
    root_agent_id: 'root',
    type: 'session_registered',
    payload: { scope: 'global_main', title: 'root' },
  });
  const raw = new DatabaseSync(f.path);
  raw.prepare('INSERT INTO journal(seq,event_id,event) VALUES(3,?,?)').run('undefined:registered', corruptBody);
  raw.close();
  f.inbox.append({ ...event(4, 'peer-work'), root_agent_id: 'peer', session_id: 'peer-main' });
  f.inbox.append({ ...event(5, 'root-work'), root_agent_id: 'root', session_id: 'main' });

  const recovered = f.make();
  cleanups.push(() => recovered.stop());
  recovered.start();
  await expect.poll(() => delivered.some(ev => ev.event_id === 'event-5')).toBe(true);
  expect(f.inbox.journalId).not.toBe(oldJournalId);
  expect(f.inbox.throughSeq).toBe(f.inbox.journalSeq);
  expect(delivered.map(ev => ev.event_id)).toEqual(expect.arrayContaining(['event-4', 'event-5']));
  expect(delivered.some(ev => ev.event_id === 'undefined:registered')).toBe(false);
  expect(f.inbox.quarantinedCount).toBe(f.inbox.quarantinedJournalEvents().length);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([
    expect.objectContaining({
      journal_id: oldJournalId,
      seq: 3,
      event_id: 'undefined:registered',
      raw_event: corruptBody,
    }),
  ]);
  expect(f.errors.some(err => String(err).includes('seq=3') && String(err).includes('undefined:registered'))).toBe(true);
});

test('isolates a single server-rejected 400 event in a batch without stalling other agents', async () => {
  const remoteByJournal = new Map<string, number>();
  const delivered: any[] = [];
  const f = await fixture((call, response) => {
    const journalId = /\/journals\/([^/]+)/.exec(call.path)![1]!;
    let remote = remoteByJournal.get(journalId) ?? 0;
    if (call.method === 'POST') {
      if (call.body.events.some((ev: any) => ev.event_id === 'event-2')) {
        response.statusCode = 400;
        json(response, { detail: 'invalid_event' });
        return;
      }
      expect(call.body.from_seq).toBe(remote + 1);
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
      remoteByJournal.set(journalId, remote);
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({ ...event(1, 'before'), root_agent_id: 'peer' });
  f.inbox.append({ ...event(2, 'bad-on-server'), root_agent_id: 'root' });
  f.inbox.append({ ...event(3, 'after'), root_agent_id: 'peer' });
  f.sync.start();
  await expect.poll(() => delivered.some(ev => ev.event_id === 'event-3')).toBe(true);
  expect(f.inbox.throughSeq).toBe(f.inbox.journalSeq);
  expect(delivered.map(ev => ev.event_id)).toEqual(['event-1', 'event-3']);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([
    expect.objectContaining({ seq: 2, event_id: 'event-2', reason: 'invalid_event' }),
  ]);
});

test('retries a transient 403 scope_not_allowed and delivers without quarantining', async () => {
  let remote = 0;
  let postAttempts = 0;
  const delivered: any[] = [];
  const f = await fixture((call, response) => {
    if (call.method === 'POST') {
      postAttempts++;
      if (postAttempts === 1) {
        response.statusCode = 403;
        json(response, { detail: 'scope_not_allowed' });
        return;
      }
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({ ...event(1, 'just-created'), root_agent_id: 'new-agent' });
  f.sync.start();
  await expect.poll(() => f.inbox.throughSeq, { timeout: 5000 }).toBe(1);
  expect(postAttempts).toBe(2);
  expect(delivered.map(ev => ev.event_id)).toEqual(['event-1']);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([]);
  expect(f.errors.some(err => String(err).includes('WARN work_sync_forbidden_retry') && String(err).includes('status=403'))).toBe(true);
});

test('binary-shrinks and quarantines a persistent 403 poison event in a mixed batch so peer agents sync immediately', async () => {
  const remoteByJournal = new Map<string, number>();
  const delivered: any[] = [];
  const postEvents: string[][] = [];
  const f = await fixture((call, response) => {
    const journalId = /\/journals\/([^/]+)/.exec(call.path)![1]!;
    let remote = remoteByJournal.get(journalId) ?? 0;
    if (call.method === 'POST') {
      postEvents.push(call.body.events.map((ev: any) => ev.event_id));
      if (call.body.events.some((ev: any) => ev.event_id === 'event-2')) {
        response.statusCode = 403;
        json(response, { detail: 'scope_not_allowed' });
        return;
      }
      expect(call.body.from_seq).toBe(remote + 1);
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
      remoteByJournal.set(journalId, remote);
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({ ...event(1, 'peer-before'), root_agent_id: 'peer' });
  f.inbox.append({ ...event(2, 'forbidden-poison'), root_agent_id: 'ghost' });
  f.inbox.append({ ...event(3, 'peer-after-1'), root_agent_id: 'peer' });
  f.inbox.append({ ...event(4, 'peer-after-2'), root_agent_id: 'peer' });
  f.sync.start();
  await expect.poll(() => delivered.some(ev => ev.event_id === 'event-4'), { timeout: 15000 }).toBe(true);
  expect(f.inbox.throughSeq).toBe(f.inbox.journalSeq);
  expect(delivered.map(ev => ev.event_id)).toEqual(['event-1', 'event-3', 'event-4']);
  // 1 initial + 3 grace retries on the full batch before binary shrink isolates event-2.
  expect(postEvents.slice(0, 4)).toEqual([
    ['event-1', 'event-2', 'event-3', 'event-4'],
    ['event-1', 'event-2', 'event-3', 'event-4'],
    ['event-1', 'event-2', 'event-3', 'event-4'],
    ['event-1', 'event-2', 'event-3', 'event-4'],
  ]);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([
    expect.objectContaining({ seq: 2, event_id: 'event-2', reason: 'scope_not_allowed' }),
  ]);
  expect(f.errors.some(err => String(err).includes('WARN work_sync_forbidden_quarantined') && String(err).includes('seq=2') && String(err).includes('event-2'))).toBe(true);
}, 15000);

test('does not re-seed a permanently 403-rejected session_registered across journal rollover', async () => {
  const remoteByJournal = new Map<string, number>();
  const delivered: any[] = [];
  const f = await fixture((call, response) => {
    const journalId = /\/journals\/([^/]+)/.exec(call.path)![1]!;
    let remote = remoteByJournal.get(journalId) ?? 0;
    if (call.method === 'POST') {
      if (call.body.events.some((ev: any) => ev.root_agent_id === 'ghost')) {
        response.statusCode = 403;
        json(response, { detail: 'scope_not_allowed' });
        return;
      }
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
      remoteByJournal.set(journalId, remote);
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  const ghostReg: WorkDraft = {
    event_id: 'ghost-main:registered',
    root_agent_id: 'ghost',
    session_id: 'ghost-main',
    type: 'session_registered',
    payload: { scope: 'global_main', title: 'ghost' },
  };
  f.inbox.append(ghostReg);
  // Ensure node_work_sessions holds the ghost registration before rollover so the test proves it is not re-seeded.
  const raw = new DatabaseSync(f.path);
  raw.prepare('INSERT OR REPLACE INTO node_work_sessions(session_id,root_agent_id,scope,payload,updated_at) VALUES(?,?,?,?,?)')
    .run('ghost-main', 'ghost', 'global_main', JSON.stringify({ scope: 'global_main', title: 'ghost' }), '2026-01-01T00:00:00.000Z');
  raw.close();
  f.inbox.append({ ...event(2, 'peer-work'), root_agent_id: 'peer', session_id: 'peer-main' });
  f.sync.start();
  await expect.poll(() => delivered.some(ev => ev.event_id === 'event-2'), { timeout: 15000 }).toBe(true);
  expect(f.inbox.throughSeq).toBe(f.inbox.journalSeq);
  expect(delivered.some(ev => ev.root_agent_id === 'ghost')).toBe(false);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([
    expect.objectContaining({ event_id: 'ghost-main:registered', reason: 'scope_not_allowed' }),
  ]);
}, 15000);

test('delivers a transient 403 event without quarantining if it heals during lone-suspect confirmation', async () => {
  const remoteByJournal = new Map<string, number>();
  const delivered: any[] = [];
  let badAttempts = 0;
  const f = await fixture((call, response) => {
    const journalId = /\/journals\/([^/]+)/.exec(call.path)![1]!;
    let remote = remoteByJournal.get(journalId) ?? 0;
    if (call.method === 'POST') {
      if (call.body.events.some((ev: any) => ev.event_id === 'event-2')) {
        badAttempts++;
        if (badAttempts <= 4) {
          response.statusCode = 403;
          json(response, { detail: 'scope_not_allowed' });
          return;
        }
      }
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
      remoteByJournal.set(journalId, remote);
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({ ...event(1, 'peer-before'), root_agent_id: 'peer' });
  f.inbox.append({ ...event(2, 'slow-create'), root_agent_id: 'new-agent' });
  f.sync.start();
  await expect.poll(() => f.inbox.throughSeq, { timeout: 15000 }).toBe(2);
  expect(delivered.map(ev => ev.event_id)).toEqual(['event-1', 'event-2']);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([]);
}, 15000);

test('does not quarantine local events on non-event-level 403 errors', async () => {
  let postAttempts = 0;
  const f = await fixture((call, response) => {
    if (call.method === 'POST') {
      postAttempts++;
      if (postAttempts <= 4) {
        response.statusCode = 403;
        json(response, { detail: 'node_not_registered' });
        return;
      }
      json(response, { through_seq: call.body.events.at(-1).seq, expected_seq: call.body.events.at(-1).seq + 1 });
      return;
    }
    json(response, { through_seq: 0, expected_seq: 1 });
  });
  f.inbox.append({ ...event(1, 'healthy'), root_agent_id: 'peer' });
  f.sync.start();
  await expect.poll(() => postAttempts, { timeout: 25000 }).toBe(4);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([]);
  await expect.poll(() => f.inbox.throughSeq, { timeout: 30000 }).toBe(1);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([]);
}, 40000);

test('gives a newly appended transient 403 event its own grace retries after the batch head heals', async () => {
  let remote = 0;
  let event1Fails = 0;
  let event2Fails = 0;
  const delivered: any[] = [];
  const f = await fixture((call, response) => {
    if (call.method === 'POST') {
      const ids = call.body.events.map((ev: any) => ev.event_id);
      if (ids.includes('event-1') && event1Fails < 3) {
        event1Fails++;
        if (event1Fails === 3) {
          // Append event-2 during the final grace retry window of event-1 while event-1 heals.
          f.inbox.append({ ...event(2, 'brand-new-agent'), root_agent_id: 'new-agent-b' });
        }
        response.statusCode = 403;
        json(response, { detail: 'scope_not_allowed' });
        return;
      }
      if (ids.includes('event-2') && event2Fails < 2) {
        event2Fails++;
        response.statusCode = 403;
        json(response, { detail: 'scope_not_allowed' });
        return;
      }
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({ ...event(1, 'slow-agent-a'), root_agent_id: 'new-agent-a' });
  f.sync.start();
  await expect.poll(() => f.inbox.throughSeq, { timeout: 15000 }).toBe(2);
  expect(delivered.map(ev => ev.event_id)).toEqual(['event-1', 'event-2']);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([]);
  expect(event2Fails).toBe(2);
}, 20000);

test('does not quarantine local events when GET cursor returns 403', async () => {
  let getAttempts = 0;
  let remote = 0;
  const f = await fixture((call, response) => {
    if (call.method === 'GET') {
      getAttempts++;
      if (getAttempts <= 2) {
        response.statusCode = 403;
        json(response, { detail: 'scope_not_allowed' });
        return;
      }
    }
    if (call.method === 'POST') remote = call.body.events.at(-1).seq;
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({ ...event(1, 'healthy'), root_agent_id: 'peer' });
  f.sync.start();
  await expect.poll(() => f.inbox.throughSeq, { timeout: 10000 }).toBe(1);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([]);
}, 15000);

test('quarantines a persistently 403-rejected chunked event after grace retries and delivers peer events', async () => {
  const remoteByJournal = new Map<string, number>();
  const delivered: any[] = [];
  let putRejects = 0;
  const f = await fixture((call, response) => {
    const journalId = /\/journals\/([^/]+)/.exec(call.path)![1]!;
    let remote = remoteByJournal.get(journalId) ?? 0;
    if (call.method === 'PUT') {
      const part = Number(call.path.split('/').at(-1));
      if (part === call.body.total_parts - 1) {
        putRejects++;
        response.statusCode = 403;
        json(response, { detail: 'scope_not_allowed' });
        return;
      }
      json(response, {
        through_seq: remote,
        expected_seq: remote + 1,
        pending_event: {
          seq: Number(call.path.split('/').at(-3)),
          event_id: call.body.event_id,
          sha256: call.body.sha256,
          total_parts: call.body.total_parts,
          received_parts: Array.from({ length: part + 1 }, (_, i) => i),
        },
      });
      return;
    }
    if (call.method === 'POST') {
      delivered.push(...call.body.events);
      remote = call.body.events.at(-1).seq;
      remoteByJournal.set(journalId, remote);
    }
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append({ ...event(1, 'x'.repeat(40 * 1024)), root_agent_id: 'ghost' });
  f.inbox.append({ ...event(2, 'peer-after-chunked'), root_agent_id: 'peer' });
  f.sync.start();
  // The server observes the POST before the client commits its acknowledgement.
  await expect.poll(() => delivered.some(ev => ev.event_id === 'event-2') && f.inbox.throughSeq === f.inbox.journalSeq, { timeout: 15000 }).toBe(true);
  expect(delivered.some(ev => ev.event_id === 'event-2')).toBe(true);
  expect(putRejects).toBe(4);
  expect(f.inbox.throughSeq).toBe(f.inbox.journalSeq);
  expect(f.inbox.quarantinedJournalEvents()).toEqual([
    expect.objectContaining({ seq: 1, event_id: 'event-1', reason: 'scope_not_allowed' }),
  ]);
}, 15000);

test('treats Cloudflare HTML 502/522/530 and 200 non-JSON responses as retryable SyncError and throttles repeated outage logs', async () => {
  let attempt = 0;
  let remote = 0;
  const f = await fixture((call, response) => {
    attempt++;
    if (attempt <= 2) {
      response.statusCode = 502;
      response.setHeader('content-type', 'text/html; charset=UTF-8');
      response.end('<!doctype html><html><head><title>502 Bad Gateway</title></head><body>Cloudflare</body></html>');
      return;
    }
    if (attempt === 3) {
      response.statusCode = 200;
      response.setHeader('content-type', 'text/html; charset=UTF-8');
      response.end('<!doctype html><html><body>Captive portal</body></html>');
      return;
    }
    if (call.method === 'POST') remote = call.body.events.at(-1).seq;
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  f.inbox.append(event(1, 'after-outage'));
  f.sync.start();
  await expect.poll(() => f.inbox.throughSeq, { timeout: 15000 }).toBe(1);
  // Two identical 502 HTML errors within the throttle window produce only 1 logged error, plus 1 distinct 200 non-JSON error.
  expect(f.errors).toHaveLength(2);
  expect(f.errors.every(err => !(err instanceof SyntaxError))).toBe(true);
  expect(String(f.errors[0])).toContain('work_sync_http_502');
  expect(String(f.errors[1])).toContain('work_sync_http_200');
  expect(f.sync.diagnostic).toBeUndefined();
}, 15000);

test('reconnect() wakes an active backoff delay immediately and reports suppressed outage count after the throttle window', async () => {
  let fail = true;
  let remote = 0;
  let nowMs = 1_000;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  const f = await fixture((call, response) => {
    if (fail) {
      response.statusCode = 502;
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html>502');
      return;
    }
    if (call.method === 'POST') remote = call.body.events.at(-1).seq;
    json(response, { through_seq: remote, expected_seq: remote + 1 });
  });
  try {
    f.inbox.append(event(1, 'wake-me'));
    f.sync.start();
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(1);
    expect(f.errors).toHaveLength(1);
    // Second 502 within 60s is suppressed; reconnect() wakes immediately without waiting full backoff.
    f.sync.reconnect();
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(2);
    // Reconnect reset lastLoggedOutage so error 2 logged; now trigger 2 more 502s with 1 suppressed and then advance past 60s.
    await expect.poll(() => f.calls.length, { timeout: 5000 }).toBe(3);
    expect(f.errors).toHaveLength(2);
    nowMs += 65_000;
    await expect.poll(() => f.calls.length, { timeout: 8000 }).toBe(4);
    expect(f.errors).toHaveLength(3);
    expect(String(f.errors[2])).toContain('1 similar errors suppressed');
    // Now recover and call reconnect() to wake backoff immediately.
    fail = false;
    const before = Date.now();
    f.sync.reconnect();
    await expect.poll(() => f.inbox.throughSeq, { timeout: 3000 }).toBe(1);
    expect(Date.now() - before).toBeLessThan(1500);
  } finally {
    clock.mockRestore();
  }
}, 20000);
