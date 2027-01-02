import { maintenanceRuntimeCases } from '../../../tests/maintenance-runtime-cases.js';
import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentConfigurationFingerprint } from '@nano/product-contracts/configuration';
import { afterEach, expect, it } from 'vitest';
import { candidateFingerprint, normalizeMainRuntimeTransition } from '../src/control.js';
import { createServer } from '../src/server.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function setupServer() {
  const dir = mkdtempSync(join(tmpdir(), 'nano-im-cli-main-'));
  const app = await createServer({
    dbPath: ':memory:', uploadDir: join(dir, 'uploads'),
    publicUrl: 'https://nano.example',
    nodeReleaseDir: dir,
  });
  closers.push(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ownerPair = await registerActiveUser(app.im.identity, 'alice', 'password1', 'Alice');
  app.im.identity.initializeCompany(ownerPair.user.id);
  const owner = ownerPair.user.owner_id;
  const now = new Date().toISOString();
  app.im.db.prepare("UPDATE users SET personal_space_enabled=1, membership_status='active' WHERE id=?").run(ownerPair.user.id);
  app.im.db.prepare(
    "INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version) VALUES('node-1',?,'MacBook','online',?,1,'2.4.0')",
  ).run(owner, now);
  app.im.db.prepare(
    "INSERT INTO node_binding_state(node_id,owner_id,node_epoch,runtime_token_hash) VALUES('node-1',?,1,'hash')",
  ).run(owner);
  app.im.gateway.nodes.set('node-1', {
    node_id: 'node-1',
    owner_id: owner,
    node_epoch: 1,
    socket: { readyState: 1, send: () => {}, close: () => {} },
  } as any);
  return {
    app,
    now,
    owner,
    user: ownerPair.user,
    headers: { authorization: `Bearer ${ownerPair.access_token}` },
  };
}

it('keeps candidateFingerprint bit-identical with agentConfigurationFingerprint for dsh and CLI runtimes', () => {
  const base = {
    display_name: 'Engineer',
    description: 'Builds things',
    features: { heartbeat: false, dreaming: true },
    heartbeat: undefined,
    skills: ['foo'],
    skills_selection_mode: 'explicit_denylist' as const,
    tool_allowlist: ['task_graph'],
    collaboration_scope: 'team' as const,
    default_model: 'gpt-5',
    model_fallbacks: [],
    reasoning_effort: 'high',
    approval_mode: null,
    work_mode: 'global' as const,
    worker_policy: null,
  };
  const dshImplicit = candidateFingerprint({ ...base });
  const dshExplicit = candidateFingerprint({ ...base, main_runtime: 'dsh' });
  expect(dshImplicit).toBe(dshExplicit);
  expect(dshImplicit).toBe(agentConfigurationFingerprint({ ...base, main_runtime: 'dsh' }));

  for (const rt of ['codex', 'claude', 'antigravity'] as const) {
    const cliFp = candidateFingerprint({ ...base, main_runtime: rt });
    expect(cliFp).not.toBe(dshExplicit);
    expect(cliFp).toBe(agentConfigurationFingerprint({ ...base, main_runtime: rt }));
  }
});

it('projects onboarding agents main_runtime and supports refresh_cli setup status with main_runtimes', async () => {
  const { app, now, owner, headers } = await setupServer();
  app.im.db.prepare(
    "INSERT INTO agent_profiles(agent_id,owner_id,space_id,node_id,display_name,work_mode,main_runtime,is_stale,created_at,updated_at) VALUES('cli-agent',?,'company:default','node-1','CLI Eng','global','codex',0,?,?)",
  ).run(owner, now, now);

  let seenSetupPayload: Record<string, unknown> | undefined;
  app.im.gateway.request = (async (_nodeId: string, method: string, payload: Record<string, unknown>) => {
    if (method === 'node.setup.request') {
      seenSetupPayload = payload;
      return {
        revision: 'rev-1',
        services: [],
        models: [],
        catalog: [],
        main_runtimes: [
          {
            runtime: 'codex',
            enabled: true,
            available: true,
            installed: true,
            authenticated: true,
            auth_status: 'authenticated',
            ready_for_main: true,
            resolved_path: '/usr/local/bin/codex',
            detail: 'logged in',
            model_probe_status: 'ready',
            default_model: 'gpt-5.4',
            models: [{ id: 'gpt-5.4', is_default: true, reasoning_efforts: ['medium', 'high'] }],
            checked_at: now,
          },
        ],
        default_model: '',
        workspace_base: '/tmp/ws',
        catalog_error: null,
        operation: null,
        error: null,
      };
    }
    return {};
  }) as any;

  const onboardingRes = await app.inject({ method: 'GET', url: '/im/v1/onboarding', headers });
  expect(onboardingRes.statusCode).toBe(200);
  expect(onboardingRes.json().agents).toEqual([
    expect.objectContaining({ agent_id: 'cli-agent', main_runtime: 'codex' }),
  ]);

  const setupRes = await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/node-1/setup',
    headers,
    payload: { action: 'refresh_cli' },
  });
  expect(setupRes.statusCode).toBe(200);
  expect(seenSetupPayload?.action).toBe('refresh_cli');
  expect(setupRes.json()).toMatchObject({
    default_model: '',
    main_runtimes: [expect.objectContaining({ runtime: 'codex', ready_for_main: true })],
  });
});

it('creates an external CLI personal agent without forcing plugin_management and projects main_runtime', async () => {
  const { app, headers } = await setupServer();
  const capturedAgents: any[] = [];
  app.im.gateway.request = (async (_nodeId: string, method: string, payload: Record<string, any>) => {
    if (method === 'agent.create') {
      capturedAgents.push(payload.agent);
      return {
        status: 'applied',
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
        agent: { ...payload.agent, workspace_root: '/tmp/pa-workspace' },
      };
    }
    if (method === 'node.capabilities.resolve') {
      return {
        status: 'ready',
        capabilities: {
          node_id: 'node-1',
          node_name: 'MacBook',
          node_status: 'online',
          skills: [],
          tools: [],
          model_options: [],
          platform_default_model: null,
          features: [],
          worker_runtimes: [
            {
              runtime: 'codex',
              enabled: true,
              available: true,
              authenticated: true,
              auth_status: 'authenticated',
              ready_for_main: true,
              resolved_path: '/usr/local/bin/codex',
              detail: 'ready',
              model_probe_status: 'ready',
              default_model: 'gpt-5.4',
              models: [{ id: 'gpt-5.4', is_default: true, reasoning_efforts: ['medium', 'high'] }],
              checked_at: new Date().toISOString(),
            },
          ],
        },
      };
    }
    return {};
  }) as any;

  const res = await app.inject({
    method: 'POST',
    url: '/im/v1/personal-agent',
    headers,
    payload: {
      request_key: 'req-pa-cli',
      node_id: 'node-1',
      display_name: 'Codex PA',
      collaboration_scope: 'team',
      main_runtime: 'codex',
      default_model: 'gpt-5.4',
      reasoning_effort: 'high',
    },
  });
  expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
  expect(res.json().binding).toMatchObject({
    display_name: 'Codex PA',
    main_runtime: 'codex',
    status: 'active',
  });
  expect(capturedAgents[0]).toMatchObject({
    main_runtime: 'codex',
    default_model: 'gpt-5.4',
    reasoning_effort: 'high',
  });
  expect(capturedAgents[0]?.features?.plugin_management).toBeUndefined();
  const personal=['crewden','agent_creation','agent_management','node_management'];
  expect(capturedAgents[0].tool_allowlist).toEqual(expect.arrayContaining(personal));
  const saved=normalizeMainRuntimeTransition({...capturedAgents[0],personal_agent:undefined},{previousRuntime:'dsh',personal:true});
  expect(saved.tool_allowlist).toEqual(expect.arrayContaining(personal));
  expect(normalizeMainRuntimeTransition({...saved,tool_allowlist:['read']},{previousRuntime:'codex',personal:true}).tool_allowlist).toEqual(['read']);
  expect(normalizeMainRuntimeTransition(saved,{previousRuntime:'dsh'}).tool_allowlist).not.toContain('crewden');
});

it('validates explicit DSH-only fields on external CLI agents and auto-normalizes on DSH -> CLI hot-switch', async () => {
  const { app, now, owner, headers } = await setupServer();
  app.im.db.prepare(
    `INSERT INTO agent_profiles(
      agent_id, owner_id, space_id, node_id, display_name, description, work_mode, main_runtime,
      default_model, model_fallbacks_json, approval_mode, worker_policy_json, features_json, tool_allowlist_json,
      is_stale, profile_version, created_at, updated_at
    ) VALUES (
      'eng', ?, 'company:default', 'node-1', 'Engineer', '', 'global', 'dsh',
      'gpt-4o', '["gpt-4.1"]', 'cc', '{"allowed_runtimes":["dsh"],"default_runtime":"dsh"}',
      '{"plugin_management":true,"dreaming":true,"task_graph":false,"cron_scheduling":false}', '["plugin_manager"]',
      0, 1, ?, ?
    )`,
  ).run(owner, now, now);

  const appliedAgents: any[] = [];
  app.im.gateway.request = (async (_nodeId: string, method: string, payload: Record<string, any>) => {
    if (method === 'agent.config.apply') {
      appliedAgents.push(payload.agent);
      return {
        status: 'applied',
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
        agent: payload.agent,
      };
    }
    return {};
  }) as any;

  // DSH -> CLI hot-switch auto-normalizes inherited fields when the user chooses dynamic worker inheritance.
  const switchRes = await app.inject({
    method: 'PATCH',
    url: '/im/v1/agents/eng/config',
    headers,
    payload: {
      profile_version: 1,
      display_name: 'Engineer',
      description: '',
      skills: [],
      tool_allowlist: ['plugin_manager'],
      collaboration_scope: 'team',
      main_runtime: 'codex',
      default_model: 'gpt-5.4',
      reasoning_effort: 'medium',
      work_mode: 'global',
      features: { plugin_management: true, dreaming: true, task_graph: false, cron_scheduling: false },
      model_fallbacks: ['gpt-4.1'],
      approval_mode: 'cc',
      worker_policy: null,
    },
  });
  expect(switchRes.statusCode, JSON.stringify(switchRes.json())).toBe(200);
  expect(appliedAgents[0]).toMatchObject({
    main_runtime: 'codex',
    model_fallbacks: [],
    approval_mode: null,
    worker_policy: null,
  });
  expect(appliedAgents[0].features.plugin_management).toBeUndefined();

  // Subsequent explicit edit attempting to set DSH-only fields while already on CLI rejects with 422 unsupported_for_main_runtime.
  const invalidEdit = await app.inject({
    method: 'PATCH',
    url: '/im/v1/agents/eng/config',
    headers,
    payload: {
      profile_version: 2,
      display_name: 'Engineer',
      description: '',
      skills: [],
      tool_allowlist: [],
      collaboration_scope: 'team',
      main_runtime: 'codex',
      default_model: 'gpt-5.4',
      reasoning_effort: 'medium',
      work_mode: 'global',
      features: { dreaming: true, task_graph: false, cron_scheduling: false },
      model_fallbacks: ['gpt-5.3'],
    },
  });
  expect(invalidEdit.statusCode).toBe(422);
  expect(invalidEdit.json()).toMatchObject({
    detail: { code: 'unsupported_for_main_runtime' },
  });
  const back = await app.inject({method:'PATCH',url:'/im/v1/agents/eng/config', headers,
    payload:{profile_version:2, display_name:'Engineer', main_runtime:'dsh', approval_mode:null}});
  expect(back.statusCode,back.body).toBe(200);
  expect(back.json()).toMatchObject({main_runtime:'dsh', approval_mode:null, runtime_mode:null, effective_runtime_mode:'smart'});
});

it('retires ordinary global_main on runtime_switch and returns 409 trajectory_unsupported_for_runtime for CLI sessions while preserving retired DSH trajectories', async () => {
  const { app, now, owner, headers } = await setupServer();
  app.im.db.prepare(
    "INSERT INTO agent_profiles(agent_id,owner_id,space_id,node_id,display_name,work_mode,main_runtime,is_stale,created_at,updated_at) VALUES('g1',?,'company:default','node-1','Global','global','codex',0,?,?)",
  ).run(owner, now, now);

  const ack = app.im.gateway.work.append('node-1', {
    node_id: 'node-1',
    journal_id: 'j1',
    from_seq: 1,
    events: [
      {
        seq: 1,
        event_id: 'ev-1',
        root_agent_id: 'g1',
        session_id: 'sess-dsh-old',
        type: 'session_registered',
        payload: { scope: 'global_main' },
        observed_at: now,
      },
      {
        seq: 2,
        event_id: 'ev-2',
        root_agent_id: 'g1',
        session_id: 'sess-cli-new',
        type: 'session_registered',
        payload: {
          scope: 'global_main',
          runtime: 'codex',
          supersedes_session_id: 'sess-dsh-old',
          retired_reason: 'runtime_switch',
        },
        observed_at: now,
      },
    ],
  });
  expect(ack.through_seq).toBe(2);

  const workView = await app.inject({ method: 'GET', url: '/im/v1/agents/g1/work?view=summary&catalog=separate', headers });
  expect(workView.statusCode).toBe(200);
  expect(workView.json()).toMatchObject({
    main_session_id: 'sess-cli-new',
    main_runtime: 'codex',
    native_trajectory_supported: false,
  });

  const webCli = await app.inject({
    method: 'POST',
    url: '/im/v1/agents/g1/trajectory/prepare',
    headers,
    payload: { session_id: 'sess-cli-new' },
  });
  expect(webCli.statusCode).toBe(409);
  expect(webCli.json()).toMatchObject({
    detail: { code: 'trajectory_unsupported_for_runtime', runtime: 'codex' },
  });

  const desktopCli = await app.inject({
    method: 'POST',
    url: '/im/v1/agents/g1/trajectory/authorize',
    headers,
    payload: { session_id: 'sess-cli-new' },
  });
  expect(desktopCli.statusCode).toBe(409);
  expect(desktopCli.json()).toMatchObject({
    detail: { code: 'trajectory_unsupported_for_runtime', runtime: 'codex' },
  });

  const desktopOldDsh = await app.inject({
    method: 'POST',
    url: '/im/v1/agents/g1/trajectory/authorize',
    headers,
    payload: { session_id: 'sess-dsh-old' },
  });
  expect(desktopOldDsh.statusCode).toBe(200);
  expect(desktopOldDsh.json()).toMatchObject({ authorized: true });
});

it.each(['claude', 'acp:demo', null])('uses the only ready engine %s before binding a PA or creating an ordinary agent',async runtime=>{
  const {app,headers}=await setupServer();
  const sent: string[]=[];
  app.im.gateway.request=async (_,method,p:any)=>{
    if(method==='node.capabilities.resolve') return {capabilities:{models:[],tools:[],worker_runtimes:
      runtime?[{runtime,ready_for_main:true}]:[]}};
    if(method==='agent.create') {
      sent.push(p.agent.main_runtime);
      return {status:'applied',operation_id:p.operation_id,candidate_fingerprint:p.candidate_fingerprint,
        agent:{...p.agent,workspace_root:'/agents/'+p.agent.agent_id,workspace_is_default:true}};
    }
    return {};
  };
  for(const url of ['/im/v1/personal-agent','/im/v1/nodes/node-1/agents']) {
    const payload=url.endsWith('personal-agent')
      ? {request_key:'first',node_id:'node-1',display_name:'PA'}
      : {agent_id:'ordinary',display_name:'Ordinary',description:'private'};
    const rejected=await app.inject({method:'POST',url,headers,payload:{...payload,main_runtime:'dsh'}});
    expect(rejected.statusCode,rejected.body).toBe(422);
    if (runtime) {
      const noWorkers=await app.inject({method:'POST',url,headers,payload:{...payload,execution_mode:'super'}});
      expect(noWorkers.statusCode,noWorkers.body).toBe(422);
      expect(noWorkers.body).toContain('invalid_worker_policy');
    }
    const result=await app.inject({method:'POST',url,headers,payload});
    expect(result.statusCode,result.body).toBe(runtime?201:422);
  }
  expect(sent).toEqual(runtime?[runtime,runtime]:[]);
  expect(app.im.db.prepare('SELECT count(*) n FROM personal_agent_bindings').get()?.n).toBe(runtime?1:0);
  expect(app.im.db.prepare("SELECT 1 FROM agent_signatures s JOIN personal_agent_bindings b USING(agent_id)").get()).toBeUndefined();
});

it('does not widen a dormant DSH-only policy when returning to Super on a CLI', () => {
  const policy = {allowed_runtimes:['dsh' as const], default_runtime:'dsh' as const};
  const candidate = {agent_id:'a', work_mode:'global' as const,main_runtime:'codex' as const,execution_mode:'super' as const,worker_policy:policy};
  expect(() => normalizeMainRuntimeTransition(candidate, {previousRuntime:'codex',previousExecutionMode:'native'})).toThrow(/DSH/);
  expect(() => normalizeMainRuntimeTransition({...candidate,execution_mode:'super'}, {previousRuntime:'dsh'})).toThrow();
  expect(normalizeMainRuntimeTransition({...candidate,execution_mode:'native'}, {previousRuntime:'dsh'}).worker_policy).toEqual(policy);
});

it.each(maintenanceRuntimeCases)('keeps Dreaming authorization and pagination across $old to $current ($parent/$child)', async ({old, current, parent, child, expected}) => {
  const {app, owner, now, headers} = await setupServer();
  app.im.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,space_id,node_id,display_name,work_mode,main_runtime,is_stale,created_at,updated_at) VALUES('g1',?,'company:default','node-1','Global','global',?,0,?,?)").run(owner, old, now, now);
  let seq = 0;
  function add(id: string, runtime: string, predecessor?: string) {
    const child = id + '-dream';
    const events = [
      [id,'session_registered',{scope:'global_main',runtime,...(predecessor ? {supersedes_session_id:predecessor} : {})}],
      [id,'turn_started',{origin:'inbox'},id],
      [id,'session_linked',{child_session_id:child,parent_session_id:id,maintenance_stage:'consolidate',maintenance_kind:'dreaming'}],
      [child,'turn_started',{origin:'dreaming'},child],
    ].map(([session_id,type,payload,turn_id]) => ({seq:++seq,event_id:'event-'+seq,root_agent_id:'g1',session_id,type,payload,turn_id,observed_at:now}));
    expect(app.im.gateway.work.append('node-1',{node_id:'node-1',journal_id:'j1',from_seq:seq-3,events} as any).through_seq).toBe(seq);
  }
  add('old',old);
  app.im.db.prepare("UPDATE agent_profiles SET main_runtime=? WHERE agent_id='g1'").run(current);
  add('new',current,'old');
  const db = app.im.db;
  if (parent !== old) db.prepare("UPDATE agent_work_sessions SET payload=json_patch(payload,json_object('runtime',?)) WHERE session_id='old'").run(parent);
  if (child) db.prepare("UPDATE agent_work_sessions SET payload=json_set(payload,'$.runtime',?) WHERE session_id='old-dream'").run(child);
  const read = async (suffix='') => (await app.inject({method:'GET',url:'/im/v1/agents/g1/work?view=summary&catalog=separate&timeline=combined'+suffix,headers})).json();
  const first = await read('&limit=2');
  expect(first.turns.map((t:any) => t.session_id)).toEqual(['new-dream','new']);
  expect(first.turns[0].native_trajectory_supported).toBe(current === 'dsh');
  const last = await read('&before_seq='+first.next_cursor);
  expect(last.turns).toMatchObject([{session_id:'old-dream',native_trajectory_supported:expected === 'dsh'}]);
  expect(last.next_cursor).toBeNull();
  for (const [id,runtime] of [['old',expected],['new',current]]) {
    for (const op of ['prepare','authorize']) {
      const response = await app.inject({method:'POST',url:'/im/v1/agents/g1/trajectory/'+op,headers,payload:{session_id:id+'-dream'}});
      expect(response.statusCode).toBe(runtime === 'dsh' ? 200 : 409);
      if (runtime !== 'dsh') expect(response.json().detail).toMatchObject({code:'trajectory_unsupported_for_runtime',runtime});
    }
  }
  app.im.db.prepare("UPDATE agent_work_sessions SET node_id='elsewhere' WHERE session_id='old'").run();
  expect((await read()).turns.map((t:any) => t.session_id)).toEqual(['new-dream','new']);
  const authorize = (session_id: string) => app.inject({
    method:'POST', url:'/im/v1/agents/g1/trajectory/authorize', headers, payload:{session_id},
  });
  expect((await authorize('old-dream')).statusCode).toBe(404);
  db.exec("UPDATE agent_work_sessions SET node_id='node-1',root_agent_id='another' WHERE session_id='old'");
  expect((await read()).turns.map((t:any) => t.session_id)).toEqual(['new-dream','new']);
  expect((await authorize('old-dream')).statusCode).toBe(404);
  expect((await authorize('unsynced')).statusCode).toBe(current === 'dsh' ? 200 : 409);
});
