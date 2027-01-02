import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { canonicalAgentConfiguration, agentConfigurationFingerprint } from '@nano/product-contracts';
import { ConfigurationOperations } from '../src/configuration.js';

it('recovers a persisted configuration after runtime failure without losing the optimistic operation identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-config-'));
  let current = canonicalAgentConfiguration({ agent_id: 'a', workspace_root: directory, display_name: 'old' });
  const next = { ...current, display_name: 'new', features: { task_graph: false } };
  const intent = { operation_id: 'op', expected_previous_fingerprint: agentConfigurationFingerprint(current), candidate_fingerprint: agentConfigurationFingerprint(next), agent: next };
  let verified = 0;
  let fail = true; let applied = 0; let persisted = 0; let prepared = 0; let released = 0;
  const options = { verify: async () => {verified++;}, current: () => current, resolve: async (candidate: typeof current) => candidate,
    prepare: async () => { prepared++; return {ready: true}; },
    release: async () => { released++; },
    persist: async (candidate: typeof current) => { expect(prepared).toBe(1); current = candidate; persisted++; },
    apply: async () => { if (fail) throw new Error('runtime disconnected'); applied++; },
  };
  let operations = new ConfigurationOperations(join(directory, 'ops.sqlite3'), options);
  try {
    await expect(operations.handle('apply', intent)).rejects.toThrow('runtime disconnected');
    expect(operations.status('op').status).toBe('pending');
    expect(operations.pending()).toEqual([{intent, candidate: next}]);
    expect(released).toBe(0);
    expect(operations.busy).toBe(true);
    await operations.close(); fail = false;
    operations = new ConfigurationOperations(join(directory, 'ops.sqlite3'), options);
    await operations.recover();
    expect(operations.status('op').status).toBe('applied');
    expect(operations.busy).toBe(false);
    expect(await operations.handle('apply', intent)).toMatchObject({ status: 'applied' });
    expect(verified).toBe(1);
    expect(await operations.handle('apply',{...intent,operation_id:'late',authorization_deadline:Date.now()-1})).toMatchObject({status:'rejected',error_code:'runtime_verification_expired'});
    expect(await operations.handle('apply',{...intent,operation_id:'late-rel',authorization_deadline:Date.now()+60_000,authorization_timeout_ms:0})).toMatchObject({status:'rejected',error_code:'runtime_verification_expired'});
    expect(await operations.handle('apply',{...intent,operation_id:'skew-ok',authorization_deadline:Date.now()-120_000,authorization_timeout_ms:45_000})).toMatchObject({status:'applied'});
    expect(verified).toBe(2);
    expect([persisted, applied, prepared, released]).toEqual([1, 2, 3, 2]);
    expect(await operations.handle('apply', { ...intent, candidate_fingerprint: 'different' })).toMatchObject({ error_code: 'operation_id_reused' });
    expect(await operations.handle('apply', { ...intent, operation_id: 'stale', agent: { ...next, display_name: 'third' }, candidate_fingerprint: agentConfigurationFingerprint({ ...next, display_name: 'third' }) })).toMatchObject({ error_code: 'operation_conflict' });
  } finally { await operations.close(); await rm(directory, { recursive: true, force: true }); }
});

it('preserves explicit empty denylist selections and heartbeat clearing while matching canonical fingerprints', () => {
  const value = canonicalAgentConfiguration({ agent_id: 'a', display_name: '中文', skills: [], skills_selection_mode: 'explicit_denylist', heartbeat_json: '{}' });
  expect(value.skills).toEqual([]); expect(value.skills_selection_mode).toBe('explicit_denylist');
  expect(value.heartbeat_json).toBe('{}');
  expect(agentConfigurationFingerprint(value)).toBe(agentConfigurationFingerprint({ ...value, heartbeat_json: null }));
});

it('applies another Agent configuration while one Agent waits for its running turn', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-config-independent-'));
  const records = new Map<string, ReturnType<typeof canonicalAgentConfiguration>>();
  let release!: () => void; const busy = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; });
  const operations = new ConfigurationOperations(join(directory, 'ops.sqlite3'), {
    current: id => records.get(id), resolve: async candidate => candidate,
    persist: async candidate => { records.set(candidate.agent_id, candidate); },
    apply: async candidate => { if (candidate.agent_id === 'a') { entered(); await busy; } },
  });
  const create = (id: string) => { const agent = canonicalAgentConfiguration({ agent_id: id }); return operations.handle('create', {
    operation_id: id, agent, candidate_fingerprint: agentConfigurationFingerprint(agent), expected_previous_fingerprint: null,
  }); };
  const a = create('a');
  try {
    await waiting;
    const b = create('b');
    const state = await Promise.race([b, new Promise(resolve => setTimeout(() => resolve({ status: 'blocked' }), 100))]);
    expect(state).toMatchObject({ status: 'applied' });
  } finally { release(); await a; await operations.close(); await rm(directory, { recursive: true, force: true }); }
});


it('recovers a pre-strategy pending receipt without changing its fingerprint or inherited mode', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-config-legacy-'));
  const {approval_mode: _mode, runtime_mode: _runtimeMode, worker_policy: _workerPolicy, main_runtime: _mainRuntime, ...legacy} = canonicalAgentConfiguration({agent_id: 'a', workspace_root: directory, display_name: 'old'});
  const candidate = {...legacy, display_name: 'new'};
  const hash = (value: unknown) => createHash('sha256').update(sortedJsonAscii(value)).digest('hex');
  const intent = {operation_id: 'legacy', candidate_fingerprint: hash(candidate), expected_previous_fingerprint: hash(legacy), agent: candidate};
  const path = join(directory, 'ops.sqlite3');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE operations(id TEXT PRIMARY KEY, receipt TEXT NOT NULL)');
  db.prepare('INSERT INTO operations VALUES(?,?)').run('legacy', JSON.stringify({kind: 'apply', intent, candidate, status: 'pending'}));
  db.close();
  let current = canonicalAgentConfiguration(legacy);
  let applied: unknown;
  const ops = new ConfigurationOperations(path, {
    current: () => current, resolve: async value => value,
    persist: async value => { current = canonicalAgentConfiguration(value); },
    apply: async value => { applied = canonicalAgentConfiguration(value); },
  });
  try {
    await ops.recover();
    expect(ops.status('legacy')).toMatchObject({status: 'applied', candidate_fingerprint: intent.candidate_fingerprint});
    expect(applied).toMatchObject({display_name: 'new', approval_mode: null});
    expect(current.approval_mode).toBeNull();
  } finally { await ops.close(); await rm(directory, {recursive: true, force: true}); }
});

it('rejects capability changes before persistence and preserves structured reasons on replay', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-config-prepare-'));
  const current = canonicalAgentConfiguration({ agent_id: 'a', features: { heartbeat: true } });
  const candidate = { ...current, features: { heartbeat: false } };
  let persisted = false;
  const blocks = [{ code: 'capability_busy' as const, target: { kind: 'feature' as const, name: 'heartbeat' } }];
  const operations = new ConfigurationOperations(join(directory, 'ops.sqlite3'), {
    current: () => current, resolve: async value => value,
    prepare: async () => ({ ready: false, error_code: 'capability_in_use', message: 'Heartbeat is active', blocks }),
    persist: async () => { persisted = true; }, apply: async () => { throw new Error('Must not apply'); },
  });
  const intent = { operation_id: 'blocked', candidate_fingerprint: agentConfigurationFingerprint(candidate), expected_previous_fingerprint: agentConfigurationFingerprint(current), agent: candidate };
  try {
    expect(await operations.handle('apply', intent)).toMatchObject({status: 'rejected', error_code: 'capability_in_use', blocks});
    expect(persisted).toBe(false);
    expect(await operations.handle('apply', intent)).toMatchObject({status: 'rejected', blocks});
  } finally { await operations.close(); await rm(directory, { recursive: true, force: true }); }
});


it('preserves initial ROLE as a creation intent through restart and rejects changed retry identities or later apply', async () => {
  const directory=await mkdtemp(join(tmpdir(),'nano-create-role-'));
  const candidate=canonicalAgentConfiguration({agent_id:'new',workspace_root:directory});
  const intent={operation_id:'create-role',expected_previous_fingerprint:null,candidate_fingerprint:agentConfigurationFingerprint(candidate),agent:candidate,initial_role:'Help the owner design products.'};
  let current:typeof candidate|undefined;
  let failPersist=true;
  const seen:string[]=[];
  const options={current:()=>current,resolve:async (value:typeof candidate)=>value,
    prepare:async (_value:typeof candidate,operation:{initial_role?:string})=>{seen.push(operation.initial_role!);return {ready:true};},
    persist:async (value:typeof candidate)=>{if(failPersist)throw new Error('disk unavailable');current=value;},apply:async()=>{},
  };
  let operations=new ConfigurationOperations(join(directory,'ops.sqlite3'),options);
  try {
    await expect(operations.handle('create',intent)).rejects.toThrow('disk unavailable');
    expect(operations.status(intent.operation_id).status).toBe('pending');
    await operations.close();failPersist=false;
    operations=new ConfigurationOperations(join(directory,'ops.sqlite3'),options);
    expect(await operations.handle('create',{...intent,initial_role:'Different role'})).toMatchObject({status:'rejected',error_code:'operation_id_reused'});
    await operations.recover();
    expect(seen).toEqual([intent.initial_role,intent.initial_role]);
    expect(operations.status(intent.operation_id)).toMatchObject({status:'applied',agent:candidate});
    expect(current).not.toHaveProperty('initial_role');
    expect(await operations.handle('apply',{...intent,operation_id:'edit',expected_previous_fingerprint:intent.candidate_fingerprint})).toMatchObject({status:'rejected',error_code:'invalid_agent_config'});
    expect(await operations.handle('create',{...intent,operation_id:'too-long',initial_role:'😀'.repeat(1001)})).toMatchObject({status:'rejected',error_code:'invalid_agent_config'});
  } finally {await operations.close();await rm(directory,{recursive:true,force:true});}
});

it('keeps creation pending when the initial-role write succeeds but the runtime preparation reply is lost', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-role-reply-lost-'));
  const role = join(directory, 'ROLE.md');
  const candidate = canonicalAgentConfiguration({agent_id: 'new', workspace_root: directory});
  const intent = {operation_id: 'lost-reply', expected_previous_fingerprint: null, candidate_fingerprint: agentConfigurationFingerprint(candidate), agent: candidate, initial_role: 'Coordinate releases.'};
  let current: typeof candidate | undefined;
  let first = true;
  const operations = new ConfigurationOperations(join(directory, 'ops.sqlite3'), {
    current: () => current, resolve: async value => value,
    prepare: async (_candidate, operation) => {
      if (first) { first = false; await writeFile(role, operation.initial_role!); throw new Error('Connection closed; operation outcome may be unknown'); }
      expect(await readFile(role, 'utf8')).toBe(operation.initial_role);
      return {ready: true};
    },
    persist: async value => { current = value; }, apply: async () => {},
  });
  try {
    await expect(operations.handle('create', intent)).rejects.toThrow('outcome may be unknown');
    expect(operations.status(intent.operation_id)).toMatchObject({status: 'pending'});
    expect(current).toBeUndefined();
    expect(await operations.handle('create', intent)).toMatchObject({status: 'applied', agent: candidate});
    expect(await readFile(role, 'utf8')).toBe(intent.initial_role);
  } finally { await operations.close(); await rm(directory, {recursive: true, force: true}); }
});

it('retains the old root identity during a persisted architecture change until recovery finishes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-architecture-'));
  const path = join(dir,'configuration.db');
  let current = canonicalAgentConfiguration({agent_id:'a',work_mode:'global'});
  const candidate = canonicalAgentConfiguration({...current,execution_mode:'native'});
  const intent = {operation_id:'mode',agent:candidate,expected_previous_fingerprint:agentConfigurationFingerprint(current),candidate_fingerprint:agentConfigurationFingerprint(candidate)};
  const transition = {oldSessionId:'root',fromRuntime:'dsh' as const,fromMode:'super' as const};
  const options = {
    current:()=>current, resolve:async(value:typeof current)=>value,
    prepare:async()=>({ready:true,transition:current.execution_mode==='super'?transition:undefined}),
    persist:async(value:typeof current)=>{current=value;},
    apply:async()=>{throw new Error('interrupted');},
  };
  let operations = new ConfigurationOperations(path,options);
  try {
    await expect(operations.handle('apply',intent)).rejects.toThrow('interrupted');
    await operations.close();
    operations = new ConfigurationOperations(path,{...options,apply:async(_c,_i,prior)=>{expect(prior).toEqual(transition);}});
    expect(operations.pending()[0]?.transition).toEqual(transition);
    await operations.recover();
    expect(operations.status('mode').status).toBe('applied');
  } finally { await operations.close(); await rm(dir,{recursive:true,force:true}); }
});

it('reports safe non-secret differing canonical field names on operation_conflict without leaking values', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-config-conflict-diag-'));
  const current = canonicalAgentConfiguration({
    agent_id: 'a',
    workspace_root: dir,
    work_mode: 'global',
    main_runtime: 'claude',
    display_name: 'SecretLocalNameValue',
    features: { dreaming: true, heartbeat: false },
  });
  const staleExpected = canonicalAgentConfiguration({
    agent_id: 'a',
    workspace_root: dir,
    work_mode: 'global',
    main_runtime: 'dsh',
    display_name: 'OldNameValue',
    features: { heartbeat: false },
  });
  const candidate = canonicalAgentConfiguration({
    ...staleExpected,
    display_name: 'CandidateNameValue',
    features: { heartbeat: true },
  });
  const conflicts: Array<{ agent_id: string; operation_id: string; differing_fields: string[] }> = [];
  const operations = new ConfigurationOperations(join(dir, 'ops.sqlite3'), {
    current: () => current,
    resolve: async value => value,
    persist: async () => { throw new Error('must not persist on conflict'); },
    apply: async () => { throw new Error('must not apply on conflict'); },
    onConflict: diagnostic => { conflicts.push(diagnostic); },
  });
  try {
    const reply = await operations.handle('apply', {
      operation_id: 'conflict-diag-op',
      expected_previous_fingerprint: agentConfigurationFingerprint(staleExpected),
      candidate_fingerprint: agentConfigurationFingerprint(candidate),
      agent: candidate,
    });
    expect(reply).toMatchObject({ status: 'rejected', error_code: 'operation_conflict' });
    expect(reply.message).toContain('Node configuration no longer matches the expected previous state');
    expect(reply.message).toContain('display_name');
    expect(reply.message).toContain('features.dreaming');
    expect(reply.message).toContain('features.heartbeat');
    expect(reply.message).toContain('main_runtime');
    expect(reply.message).not.toContain('SecretLocalNameValue');
    expect(reply.message).not.toContain('CandidateNameValue');
    expect(reply.message).not.toContain('claude');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      agent_id: 'a',
      operation_id: 'conflict-diag-op',
      differing_fields: ['display_name', 'features.dreaming', 'features.heartbeat', 'main_runtime'],
    });
  } finally {
    await operations.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('persists rejected operation_conflict receipt even if the onConflict diagnostic hook throws', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-config-conflict-throw-'));
  const current = canonicalAgentConfiguration({ agent_id: 'a', workspace_root: dir, display_name: 'Current' });
  const stale = canonicalAgentConfiguration({ agent_id: 'a', workspace_root: dir, display_name: 'Stale' });
  const candidate = canonicalAgentConfiguration({ agent_id: 'a', workspace_root: dir, display_name: 'Next' });
  const operations = new ConfigurationOperations(join(dir, 'ops.sqlite3'), {
    current: () => current,
    resolve: async value => value,
    persist: async () => { throw new Error('must not persist'); },
    apply: async () => { throw new Error('must not apply'); },
    onConflict: () => { throw new Error('diagnostic sink unavailable'); },
  });
  try {
    const reply = await operations.handle('apply', {
      operation_id: 'conflict-throw-op',
      expected_previous_fingerprint: agentConfigurationFingerprint(stale),
      candidate_fingerprint: agentConfigurationFingerprint(candidate),
      agent: candidate,
    });
    expect(reply).toMatchObject({ status: 'rejected', error_code: 'operation_conflict' });
    expect(operations.status('conflict-throw-op')).toMatchObject({ status: 'rejected', error_code: 'operation_conflict' });
  } finally {
    await operations.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('allows lazy ordinary readiness to recover without waiting for its own pending preparation', async () => {
  const agent = canonicalAgentConfiguration({agent_id:'lazy',workspace_root:'/tmp/lazy',display_name:'lazy'});
  const operations = new ConfigurationOperations(':memory:', {
    current:()=>undefined, resolve:async candidate=>candidate,
    prepare:async()=>{await operations.recover(); return {ready:true};},
    persist:async()=>{}, apply:async()=>{},
  });
  try {
    expect(await operations.handle('create',{agent,expected_previous_fingerprint:null,operation_id:'lazy',candidate_fingerprint:agentConfigurationFingerprint(agent)}))
      .toMatchObject({status:'applied'});
  } finally { await operations.close(); }
});

it('fast-returns pending waiting_idle only after entering apply, deduplicates active retries, and calls onSettled on completion', async () => {
  let current = canonicalAgentConfiguration({ agent_id: 'a', workspace_root: '/tmp/a', display_name: 'A' });
  const candidate = canonicalAgentConfiguration({ ...current, features: { computer_use: true } });
  const intent = {
    operation_id: 'fast-pending-op',
    expected_previous_fingerprint: agentConfigurationFingerprint(current),
    candidate_fingerprint: agentConfigurationFingerprint(candidate),
    agent: candidate,
  };
  let releaseApply!: () => void;
  let applyCalls = 0;
  const settled: Array<{ operation_id?: string; status?: string }> = [];
  const operations = new ConfigurationOperations(':memory:', {
    current: () => current,
    resolve: async value => value,
    persist: async value => { current = value; },
    apply: async () => {
      applyCalls += 1;
      await new Promise<void>(resolve => { releaseApply = resolve; });
    },
    pendingGraceMs: 25,
    onSettled: result => { settled.push(result); },
  });
  try {
    const first = await operations.handle('apply', intent);
    expect(first).toMatchObject({
      operation_id: 'fast-pending-op',
      status: 'pending',
      reason: 'waiting_idle',
    });
    expect(operations.status('fast-pending-op')).toMatchObject({
      operation_id: 'fast-pending-op',
      status: 'pending',
      reason: 'waiting_idle',
    });
    // Same operation_id retried while still executing must deduplicate without re-queuing apply.
    const duplicate = await operations.handle('apply', intent);
    expect(duplicate).toMatchObject({
      operation_id: 'fast-pending-op',
      status: 'pending',
      reason: 'waiting_idle',
    });
    expect(applyCalls).toBe(1);
    expect(settled).toHaveLength(0);
    releaseApply();
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ operation_id: 'fast-pending-op', status: 'applied' });
    expect(operations.status('fast-pending-op')).toMatchObject({ status: 'applied' });
  } finally {
    await operations.close();
  }
});

it('does not arm pendingGraceMs before entering apply so slow prepare rejections still return synchronously', async () => {
  const current = canonicalAgentConfiguration({ agent_id: 'a', workspace_root: '/tmp/a', display_name: 'A' });
  const candidate = canonicalAgentConfiguration({ ...current, features: { computer_use: false } });
  const intent = {
    operation_id: 'slow-prepare-reject',
    expected_previous_fingerprint: agentConfigurationFingerprint(current),
    candidate_fingerprint: agentConfigurationFingerprint(candidate),
    agent: candidate,
  };
  const settled: unknown[] = [];
  const operations = new ConfigurationOperations(':memory:', {
    current: () => current,
    resolve: async value => value,
    prepare: async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return { ready: false, error_code: 'agent_busy', message: 'busy' };
    },
    persist: async () => { throw new Error('must not persist'); },
    apply: async () => { throw new Error('must not apply'); },
    pendingGraceMs: 10,
    onSettled: result => { settled.push(result); },
  });
  try {
    const result = await operations.handle('apply', intent);
    expect(result).toMatchObject({ status: 'rejected', error_code: 'agent_busy' });
    expect(settled).toHaveLength(0);
  } finally {
    await operations.close();
  }
});

it('uses existing directory consent only for initial workspace resolution and never saves it as an agent setting',async()=>{
 const agent={...canonicalAgentConfiguration({agent_id:'confirmed',workspace_root:'/test',display_name:'Assistant'}),confirm_existing_workspace:true};
 const observed:boolean[]=[];
 const operations=new ConfigurationOperations(':memory:',{
  current:()=>undefined,
  resolve:async(candidate,creating,intent)=>{
   observed.push(creating&&intent?.agent.confirm_existing_workspace===true);
   return candidate;
  },
  persist:async candidate=>{expect(candidate).not.toHaveProperty('confirm_existing_workspace');},
  apply:async()=>{},
 });
 try{
  await operations.handle('create',{operation_id:'op',expected_previous_fingerprint:null,candidate_fingerprint:agentConfigurationFingerprint(agent),agent});
  expect(observed).toEqual([true]);
 }finally{await operations.close();}
});
