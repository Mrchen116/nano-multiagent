import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { canonicalAgentConfiguration, agentConfigurationFingerprint } from '@nano/product-contracts';
import {candidateFingerprint, gatewayCandidate} from '../src/control.js';
import {registerControlRoutes} from '../src/control-routes.js';
import { fixture, connectFixtureGateway } from './control-fixture.js';

it('defaults new DSH agents to unified smart mode and preserves legacy approval strategies through the API', async () => {
  const {ctx, db} = fixture(); connectFixtureGateway({ctx,db});
  const app = Fastify();
  app.setErrorHandler((error: any, _req, reply) => reply.code(error.statusCode ?? 500).send({detail: error.message}));
  registerControlRoutes(app, ctx);
  ctx.gateway.request = async (_node, action, payload) => action === 'node.capabilities.resolve' ? {capabilities:{models:['model']}} : ({status: 'applied', operation_id: payload.operation_id, candidate_fingerprint: payload.candidate_fingerprint, agent: payload.agent});
  const patch = (profile_version: number, fields: Record<string, unknown>) => app.inject({method: 'PATCH', url: '/im/v1/agents/a/config', payload: {display_name: 'Agent', collaboration_scope: 'team', profile_version, ...fields}});
  try {
    const create = (approval_mode: string | null) => app.inject({method: 'POST', url: '/im/v1/nodes/n/agents',
      payload: {agent_id:'b', display_name:'Second', workspace_root:'/b', collaboration_scope:'team', skills:[], approval_mode}});
    expect((await create('cc')).statusCode).toBe(422);
    const created=await create(null);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({approval_mode: null, runtime_mode: null, effective_runtime_mode: 'smart'});
    for (const mode of ['cc', 'codex']) {
      const rejected=await app.inject({method:'PATCH',url:'/im/v1/agents/b/config',
        payload:{display_name:'Updated',profile_version:1,approval_mode:mode}});
      expect(rejected.statusCode).toBe(422);
    }
    expect((await patch(1,{approval_mode:'cc'})).statusCode).toBe(422);
    expect((await patch(1,{})).json().approval_mode).toBeNull();
    db.prepare("UPDATE agent_profiles SET approval_mode='cc' WHERE agent_id='a'").run();
    expect((await patch(2,{approval_mode:'codex'})).statusCode).toBe(422);
    expect((await patch(2,{approval_mode:null})).statusCode).toBe(422);
    expect((await patch(2,{approval_mode:'cc'})).json().approval_mode).toBe('cc');
    expect((await patch(3,{})).json().approval_mode).toBe('cc');
    expect((await patch(4,{approval_mode:'nano'})).statusCode).toBe(422);
    const before = db.prepare("SELECT * FROM agent_profiles WHERE agent_id='a'").get();
    ctx.gateway.request = async () => null as any;
    expect((await patch(4, {})).statusCode).toBe(503);
    expect(db.prepare("SELECT * FROM agent_profiles WHERE agent_id='a'").get()).toEqual(before);
  } finally { await app.close(); }
});

it('uses the same fingerprints on IM and Node including explicit strategy changes', () => {
  const base = {agent_id: 'a', display_name: '中文', skills: []};
  for (const approval_mode of [undefined, null, 'cc', 'codex']) {
    const payload = {...base, approval_mode};
    expect(candidateFingerprint(payload)).toBe(agentConfigurationFingerprint(payload));
    expect(canonicalAgentConfiguration(payload).approval_mode).toBe(approval_mode ?? null);
  }
  expect(candidateFingerprint(base)).toBe(candidateFingerprint({...base, approval_mode: null}));
  expect(candidateFingerprint({...base, approval_mode: 'cc'})).not.toBe(candidateFingerprint({...base, approval_mode: 'codex'}));
});


it('upgrades existing profiles to inherited mode without rewriting their saved settings', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nano-approval-schema-'));
  const path = join(directory, 'im.db');
  let db = openDatabase(path);
  try {
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,display_name,created_at,updated_at) VALUES('legacy','owner','Original','then','then')").run();
    db.exec("ALTER TABLE agent_profiles DROP COLUMN approval_mode; DELETE FROM schema_migrations WHERE version='agent-approval-mode-v1'");
    db.close();
    db = openDatabase(path);
    expect(db.prepare("SELECT display_name,approval_mode,profile_version FROM agent_profiles WHERE agent_id='legacy'").get()).toEqual({display_name: 'Original', approval_mode: null, profile_version: 1});
    db.prepare("UPDATE agent_profiles SET approval_mode='codex'").run();
    db.close();
    db = openDatabase(path);
    expect(db.prepare("SELECT approval_mode FROM agent_profiles WHERE agent_id='legacy'").get()?.approval_mode).toBe('codex');
  } finally { db.close(); rmSync(directory, {recursive: true, force: true}); }
});

it('keeps Unicode configuration fingerprints deterministic for node and IM projections', () => {
  const configuration = {agent_id:'agent',display_name:'中文😀',heartbeat_json:JSON.stringify({z:'等待😀',a:{b:2,a:1}}),skills:[],skills_selection_mode:'explicit_denylist'};
  expect(candidateFingerprint(configuration)).toBe(agentConfigurationFingerprint(configuration));
  expect(candidateFingerprint({...configuration,initial_role:'角色'})).toBe(candidateFingerprint(configuration));
  expect(JSON.parse(gatewayCandidate(configuration).heartbeat_json!)).toEqual({a:{a:1,b:2},z:'等待😀'});
});
