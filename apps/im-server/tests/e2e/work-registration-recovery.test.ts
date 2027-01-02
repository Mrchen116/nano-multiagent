import { expect, it } from 'vitest';
import { copyFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { start, bind, cleanups } from './helpers.js';
import { NodeStore } from '../../../../packages/personal-assistant/src/store.js';
import { InboxStore } from '../../../../packages/personal-assistant/src/inbox.js';
import { WorkSync } from '../../../../packages/personal-assistant/src/work-sync.js';

it('restores the original binding and drains both agents through 3228 without skipping registration', async () => {
  const center = await start(), node = await bind(center);
  const home = center.dir, local = join(home, 'node.sqlite3'), path = join(home, 'global.sqlite3');
  // The separate IM process can still be committing the newly bound node.
  const db = new DatabaseSync(center.dbPath, {timeout: 5000});
  cleanups.push(() => db.close());
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES('peer','alice',?,'Peer','global','2026-01-01','2026-01-01')").run(node.node);
  let store = new NodeStore(local, 'alice');
  const original = {agentId:'global', sessionId:'main', conversationId:'global:global', ownerId:'alice', cwd:home, revision:'1'};
  store.bind(original);
  store.close();
  const state = new DatabaseSync(local);
  state.exec("UPDATE sessions SET binding=json_remove(binding,'$.sessionId')");
  state.close();
  store = new NodeStore(local, 'alice');
  cleanups.push(() => store.close());
  expect(store.bindings()).toEqual([original]);
  expect(store.bindingForSession('main')).toEqual(original);
  expect(() => store.bind({...original,sessionId:''})).toThrow();

  let inbox = new InboxStore(path), closed = false;
  const errors: unknown[] = [];
  const uploader = () => new WorkSync({nodeId:node.node, inbox, url:center.base, credentials:()=>node.runtime, onError:e=>errors.push(e)});
  let sync = uploader();
  cleanups.push(async () => {await sync.stop(); if (!closed) inbox.close();});
  const registration = {type:'session_registered', payload:{scope:'global_main',title:'global',runtime:'dsh'},
    root_agent_id:'global',session_id:'main',event_id:'main:registered'} as const;
  const bad = {...registration,session_id:undefined,event_id:'undefined:registered'};
  expect(() => inbox.append(bad as unknown as typeof registration)).toThrow('invalid_sequence');
  expect(inbox.journalSeq).toBe(0);
  const ensure = (agent_id:string,session_id:string) => node.frames.send('agent.session.ensure',{node_id:node.node,agent_id,session_id,request_id:session_id});
  expect(await ensure('global','main')).toMatchObject({type:'ack'});
  expect(await ensure('peer','second')).toMatchObject({type:'ack'});
  inbox.append(registration);
  inbox.append({...registration,root_agent_id:'peer',session_id:'second',event_id:'second:registered',payload:{scope:'global_main'}});
  const fact = (i:number) => ({root_agent_id:i%2?'peer':'global',session_id:i%2?'second':'main',
    event_id:'fact-'+i,type:'recording_degraded' as const,payload:{text:String(i)}});
  const append = (i:number) => inbox.append(fact(i));
  // Seed the long acknowledged prefix through real per-session transactions. The corrupt
  // boundary and all alternating events after it still commit one at a time.
  // Keep both agents in each full upload batch.
  for (let start=3; start<=3205; start+=20) {
    const block = Array.from({length:Math.min(20,3206-start)}, (_, i) => fact(start+i));
    for (const session of ['second','main']) {
      const events = block.filter(event => event.session_id === session);
      const throughSeq = (inbox.workCut(session)?.throughSeq ?? 0) + events.length;
      inbox.commitWork(session, {rootSessionId:session, throughSeq, replayFrom:throughSeq+1, modelVersion:'none'}, events);
    }
  }
  expect(inbox.journalSeq).toBe(3205);
  sync.start();
  await expect.poll(()=>inbox.throughSeq,{timeout:15000}).toBe(3205);
  await sync.stop();
  // Exercise the offline runbook against a consistent snapshot, including its stop condition.
  const snapshot = join(home,'pre-reset.sqlite3');
  const frozen = {journal:inbox.journalId,seq:inbox.journalSeq,ack:inbox.throughSeq};
  const reset = new DatabaseSync(local);
  reset.prepare('VACUUM INTO ?').run(snapshot);
  reset.exec("UPDATE sessions SET session_id='manual-reset',binding=json_set(binding,'$.sessionId','manual-reset')");
  reset.close();
  const conflict = await ensure('global',store.bindingFor('global','global:global')!.sessionId);
  expect(JSON.stringify(conflict)).toContain('main_session_conflict');
  const restore = () => {
    if (inbox.journalId !== frozen.journal || inbox.journalSeq !== frozen.seq || inbox.throughSeq !== frozen.ack)
      throw new Error('Work changed since snapshot');
    store.close();
    copyFileSync(snapshot,local);
    store = new NodeStore(local,'alice');
  };
  restore();
  expect(store.bindings()).toEqual([original]);
  expect(await ensure('global',store.bindingFor('global','global:global')!.sessionId)).toMatchObject({type:'ack'});
  expect(db.prepare("SELECT session_id FROM agent_work_sessions WHERE root_agent_id='global'").all()).toEqual([{session_id:'main'}]);
  const raw = new DatabaseSync(path);
  const before = JSON.stringify({...bad,seq:3206});
  raw.prepare('INSERT INTO journal(seq,event_id,event) VALUES(3206,?,?)').run(bad.event_id,before);
  raw.close();
  for(let i=3207;i<=3228;i++) append(i);
  expect(restore).toThrow('Work changed since snapshot');
  expect(inbox.journalSeq).toBe(3228);
  // First verify the offline in-place repair tool against an unrepaired journal snapshot.
  const journal = inbox.journalId;
  inbox.close(); closed = true;
  const repair = (id:string,...args:string[]) => spawnSync(process.execPath,
    ['scripts/repair-work-registration.mjs',home,journal,'global','3206',id,...args],{encoding:'utf8'});
  expect(repair('second','--apply').status).not.toBe(0);
  const probe = new DatabaseSync(path);
  probe.prepare("UPDATE journal SET event=json_set(event,'$.session_id','other') WHERE seq=1").run();
  expect(repair('main','--apply').stderr).toContain('Ambiguous main session history');
  probe.prepare("UPDATE journal SET event=json_set(event,'$.session_id','main') WHERE seq=1").run();
  probe.close();
  expect(repair('main').stdout).toContain('preview');
  const applied = repair('main','--apply');
  expect(applied.stdout,applied.stderr).toContain('repaired');
  expect(repair('main','--apply').stdout).toContain('already repaired');
  const audit = new DatabaseSync(path,{readOnly:true});
  expect(audit.prepare('SELECT original FROM work_registration_repairs').all()).toEqual([{original:before}]);
  audit.close();
  inbox = new InboxStore(path); closed = false;
  expect(inbox.throughSeq).toBe(3205);
  errors.length=0;
  for(let pass=0;pass<2;pass++) {
    if (pass) {
      inbox.close();
      inbox = new InboxStore(path);
      append(3229);
    }
    sync=uploader(); sync.start();
    await expect.poll(()=>inbox.throughSeq).toBe(3228+pass);
    const work = async (agent:string) => (await center.http('GET','/im/v1/agents/'+agent+'/work',undefined,center.tokens.alice)).body;
    await expect.poll(()=>work('global')).toMatchObject({main_session_id:'main',record_sync_state:'current'});
    expect(await work('peer')).toMatchObject({main_session_id:'second',record_sync_state:'current'});
    await sync.stop();
  }
  expect(errors).toEqual([]);
  expect(db.prepare('SELECT count(*) n FROM agent_work_events WHERE journal_id=?').get(journal)).toMatchObject({n:3229});
  expect(db.prepare('SELECT root_agent_id,count(*) n FROM agent_work_events WHERE seq BETWEEN 3207 AND 3228 GROUP BY root_agent_id ORDER BY root_agent_id').all())
    .toEqual([{root_agent_id:'global',n:11},{root_agent_id:'peer',n:11}]);

  // Also verify online resilience: an unrepaired corrupt historical row is quarantined and rolled over
  // cleanly so both agents' subsequent events still reach IM without stalling the node.
  const corruptRaw = new DatabaseSync(path);
  corruptRaw.prepare('INSERT INTO journal(seq,event_id,event) VALUES(3230,?,?)').run('undefined:registered:late', JSON.stringify({...bad, event_id:'undefined:registered:late', seq:3230}));
  corruptRaw.close();
  append(3231);
  append(3232);
  sync=uploader(); sync.start();
  await expect.poll(()=>inbox.journalId !== journal && inbox.throughSeq === inbox.journalSeq, {timeout:15000}).toBe(true);
  expect(errors.some(err => String(err).includes('3230'))).toBe(true);
  expect(inbox.quarantinedJournalEvents()).toEqual([expect.objectContaining({seq:3230, event_id:'undefined:registered:late'})]);
  const work = async (agent:string) => (await center.http('GET','/im/v1/agents/'+agent+'/work',undefined,center.tokens.alice)).body;
  await expect.poll(()=>work('global')).toMatchObject({main_session_id:'main',record_sync_state:'current'});
  expect(await work('peer')).toMatchObject({main_session_id:'second',record_sync_state:'current'});
  expect(db.prepare("SELECT event_id FROM agent_work_events WHERE event_id IN ('fact-3231','fact-3232') ORDER BY event_id").all())
    .toEqual([{event_id:'fact-3231'},{event_id:'fact-3232'}]);
  await sync.stop();
}, 60_000); // Two separate 15s drains plus real startup, offline repair processes and restart.

it('quarantines a chunked 403 ghost event on real IM and delivers a subsequent peer chunked event', async () => {
  const center = await start(), node = await bind(center);
  const path = join(center.dir, 'chunked-403.sqlite3');
  const db = new DatabaseSync(center.dbPath, { timeout: 5000 });
  cleanups.push(() => db.close());
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES('peer','alice',?,'Peer','global','2026-01-01','2026-01-01')").run(node.node);
  const inbox = new InboxStore(path, undefined, { boundPayloads: false });
  const errors: unknown[] = [];
  const sync = new WorkSync({ nodeId: node.node, inbox, url: center.base, credentials: () => node.runtime, onError: e => errors.push(e) });
  cleanups.push(async () => { await sync.stop(); inbox.close(); });

  const oldJournal = inbox.journalId;
  inbox.append({ event_id: 'peer-main:registered', root_agent_id: 'peer', session_id: 'peer-main', type: 'session_registered', payload: { scope: 'global_main' } });
  inbox.append({ event_id: 'ghost-chunked', root_agent_id: 'ghost', session_id: 'ghost-main', type: 'recording_degraded', payload: { text: 'g'.repeat(40 * 1024) } });
  inbox.append({ event_id: 'peer-chunked', root_agent_id: 'peer', session_id: 'peer-main', type: 'recording_degraded', payload: { text: 'p'.repeat(40 * 1024) } });

  sync.start();
  await expect.poll(() => inbox.journalId !== oldJournal && inbox.throughSeq === inbox.journalSeq, { timeout: 20000 }).toBe(true);
  expect(inbox.quarantinedJournalEvents()).toEqual([
    expect.objectContaining({ event_id: 'ghost-chunked', reason: 'scope_not_allowed' }),
  ]);
  expect(db.prepare("SELECT event_id FROM agent_work_events WHERE event_id='peer-chunked'").get()).toEqual({ event_id: 'peer-chunked' });
  expect(db.prepare('SELECT count(*) n FROM work_sync_uploads WHERE committed=0').get()).toMatchObject({ n: 0 });
  expect(errors.some(err => String(err).includes('WARN work_sync_forbidden_quarantined'))).toBe(true);
}, 30000);
