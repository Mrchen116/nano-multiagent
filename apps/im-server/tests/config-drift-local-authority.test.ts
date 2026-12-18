import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { agentConfigurationFingerprint, canonicalAgentConfiguration } from '@nano/product-contracts';
import { all, one, transaction } from '../src/context.js';
import { candidateFingerprint, fromProfile } from '../src/control.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { readAgentProfile } from '../src/configuration-records.js';
import { Gateway } from '../src/gateway.js';
import { Messaging } from '../src/messaging.js';
import { connectFixtureGateway, fixture } from './control-fixture.js';

function gatewayFixture() {
  const f = fixture();
  f.ctx.gateway.broadcast = () => {};
  f.ctx.gateway.send = () => false;
  f.ctx.messaging = new Messaging(f.ctx);
  return f;
}

function makeApp(ctx: ReturnType<typeof fixture>['ctx']) {
  const app = Fastify();
  app.setErrorHandler((error: any, _req, reply) =>
    reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }),
  );
  registerControlRoutes(app, ctx);
  return app;
}

describe('bugfix-1012: local-authoritative config convergence and complete registration seeding', () => {
  it('seeds main_runtime, execution_mode, and worker_policy on first node.register so initial fingerprints match', () => {
    const { db, ctx } = gatewayFixture();
    const gateway = new Gateway(ctx);
    gateway.valid = () => true;
    const conn = {
      node_id: 'n',
      owner_id: 'o1',
      node_epoch: 1,
      socket: { send: () => {}, close: () => {}, readyState: 1 },
      token: 't',
    } as any;
    const nodeConfig = canonicalAgentConfiguration({
      agent_id: 'cli-global',
      display_name: 'Claude Native',
      work_mode: 'global',
      main_runtime: 'claude',
      execution_mode: 'native',
      worker_policy: {
        allowed_runtimes: ['claude', 'codex'],
        default_runtime: 'codex',
        runtime_models: { codex: { default_model: 'gpt-5.4' } },
      },
      workspace_root: '/ws/cli-global',
      collaboration_scope: 'team',
      default_model: 'claude-sonnet-4-6',
      reasoning_effort: 'high',
      skills: ['blocked-skill'],
      skills_selection_mode: 'explicit_denylist',
      tool_allowlist: ['read'],
      features: { dreaming: false, heartbeat: true },
      heartbeat_json: '{"every":"15m"}',
    });

    gateway.register(conn, {
      node_id: 'n',
      agents: ['a', 'cli-global'],
      agent_work_modes: { a: 'single_thread', 'cli-global': 'global' },
      agent_workspaces: { a: '/agent', 'cli-global': '/ws/cli-global' },
      agent_skills: { a: [], 'cli-global': ['blocked-skill'] },
      agent_skills_selection_modes: { a: 'explicit_denylist', 'cli-global': 'explicit_denylist' },
      agent_tool_allowlist: { a: ['task_graph'], 'cli-global': ['read'] },
      agent_configurations: { 'cli-global': nodeConfig },
    });

    const seeded = readAgentProfile(db, 'cli-global')!;
    expect(seeded.profile_version).toBe(1);
    expect(seeded.main_runtime).toBe('claude');
    expect(seeded.execution_mode).toBe('native');
    expect(JSON.parse(seeded.worker_policy_json!)).toEqual(nodeConfig.worker_policy);
    expect(candidateFingerprint(fromProfile(seeded))).toBe(agentConfigurationFingerprint(nodeConfig));
  });

  it('converges IM mirror on clean node.register reconnect, bumps profile_version only on drift, and preserves IM-owned metadata', () => {
    const { db, ctx } = gatewayFixture();
    const gateway = new Gateway(ctx);
    gateway.valid = () => true;
    const conn = {
      node_id: 'n',
      owner_id: 'o1',
      node_epoch: 2,
      socket: { send: () => {}, close: () => {}, readyState: 1 },
      token: 't',
    } as any;

    db.prepare(
      "UPDATE agent_profiles SET work_mode='global', description='IM-owned bio', avatar_variant=11, workspace_is_default=1 WHERE agent_id='a'",
    ).run();
    const initial = readAgentProfile(db, 'a')!;
    const matchingConfig = canonicalAgentConfiguration({
      ...fromProfile(initial),
      agent_id: 'a',
      workspace_root: initial.workspace_root,
    });

    // Clean reconnect with identical config is a no-op (no profile_version bump).
    gateway.register(conn, {
      node_id: 'n',
      agents: ['a'],
      agent_work_modes: { a: 'global' },
      agent_workspaces: { a: initial.workspace_root },
      agent_configurations: { a: matchingConfig },
    });
    expect(readAgentProfile(db, 'a')!.profile_version).toBe(1);

    // Local config.yaml edited on node -> clean reconnect converges IM mirror and bumps version.
    const editedLocal = canonicalAgentConfiguration({
      ...matchingConfig,
      display_name: 'Locally Edited',
      main_runtime: 'codex',
      execution_mode: 'native',
      worker_policy: { allowed_runtimes: ['codex'], default_runtime: 'codex' },
      features: { dreaming: true, heartbeat: true, task_graph: true },
      heartbeat_json: '{"every":"20m"}',
      workspace_root: '/ws/moved-local',
    });
    gateway.register(conn, {
      node_id: 'n',
      agents: ['a'],
      agent_work_modes: { a: 'global' },
      agent_workspaces: { a: '/ws/moved-local' },
      agent_configurations: { a: editedLocal },
    });

    const converged = readAgentProfile(db, 'a')!;
    expect(converged.profile_version).toBe(2);
    expect(converged.display_name).toBe('Locally Edited');
    expect(converged.main_runtime).toBe('codex');
    expect(converged.execution_mode).toBe('native');
    expect(JSON.parse(converged.worker_policy_json!)).toEqual(editedLocal.worker_policy);
    expect(JSON.parse(converged.features_json)).toEqual(editedLocal.features);
    expect(converged.heartbeat_json).toBe(editedLocal.heartbeat_json);
    expect(converged.workspace_root).toBe('/ws/moved-local');
    // IM-owned authority fields remain untouched.
    expect(converged.owner_id).toBe('o1');
    expect(converged.space_id).toBe(initial.space_id);
    expect(converged.description).toBe('IM-owned bio');
    expect(converged.avatar_variant).toBe(11);
    expect(converged.workspace_is_default).toBe(1);
    expect(one(db, "SELECT display_name FROM users WHERE username='agent:a'")?.display_name).toBe('Locally Edited');
    expect(candidateFingerprint(fromProfile(converged))).toBe(agentConfigurationFingerprint(editedLocal));
  });

  it.each(['pending', 'gateway_applied'] as const)(
    'does not overwrite IM profile on reconnect while a %s config operation is active',
    status => {
      const { db, ctx } = gatewayFixture();
      const gateway = new Gateway(ctx);
      gateway.valid = () => true;
      const conn = {
        node_id: 'n',
        owner_id: 'o1',
        node_epoch: 3,
        socket: { send: () => {}, close: () => {}, readyState: 1 },
        token: 't',
      } as any;

      db.prepare(
        "INSERT INTO agent_config_operations(operation_id,root_operation_id,agent_id,owner_id,node_id,operation_kind,status,candidate_json,candidate_fingerprint,expected_profile_version,created_at,updated_at) VALUES('op-active',NULL,'a','o1','n','apply',?,'{}','fp',1,datetime('now'),datetime('now'))",
      ).run(status);

      gateway.register(conn, {
        node_id: 'n',
        agents: ['a'],
        agent_work_modes: { a: 'single_thread' },
        agent_workspaces: { a: '/agent' },
        agent_configurations: {
          a: canonicalAgentConfiguration({
            agent_id: 'a',
            display_name: 'Drifted During Pending Op',
            workspace_root: '/agent',
            skills: [],
            skills_selection_mode: 'explicit_denylist',
          }),
        },
      });

      const after = readAgentProfile(db, 'a')!;
      expect(after.display_name).toBe('Agent');
      expect(after.profile_version).toBe(1);
    },
  );

  it('does not overwrite IM profile on reconnect while registration_seed is active for an in-flight create', () => {
    const { db, ctx } = gatewayFixture();
    const gateway = new Gateway(ctx);
    gateway.valid = () => true;
    const conn = {
      node_id: 'n',
      owner_id: 'o1',
      node_epoch: 4,
      socket: { send: () => {}, close: () => {}, readyState: 1 },
      token: 't',
    } as any;

    db.prepare(
      "UPDATE agent_profiles SET registration_seed=1, pending_create_operation_id='create-op-1' WHERE agent_id='a'",
    ).run();

    gateway.register(conn, {
      node_id: 'n',
      agents: ['a'],
      agent_work_modes: { a: 'single_thread' },
      agent_workspaces: { a: '/agent' },
      agent_configurations: {
        a: canonicalAgentConfiguration({
          agent_id: 'a',
          display_name: 'Should Not Clobber Seed',
          workspace_root: '/agent',
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        }),
      },
    });

    const after = readAgentProfile(db, 'a')!;
    expect(after.display_name).toBe('Agent');
    expect(after.profile_version).toBe(1);
    expect(after.registration_seed).toBe(1);
    expect(after.pending_create_operation_id).toBe('create-op-1');
  });

  it('converges IM mirror on GET /config?source=live including features and heartbeat_json while preserving omitted and IM-owned fields', async () => {
    const f = fixture();
    connectFixtureGateway(f);
    f.db
      .prepare("UPDATE agent_profiles SET work_mode='global', description='Keep bio', avatar_variant=5, heartbeat_json='{\"every\":\"30m\"}' WHERE agent_id='a'")
      .run();
    const driftedNodeConfig = canonicalAgentConfiguration({
      agent_id: 'a',
      display_name: 'Live Local Name',
      work_mode: 'global',
      main_runtime: 'claude',
      execution_mode: 'native',
      worker_policy: { allowed_runtimes: ['claude'], default_runtime: 'claude' },
      workspace_root: '/agent',
      collaboration_scope: 'team',
      default_model: 'claude-sonnet-4-6',
      skills: [],
      skills_selection_mode: 'explicit_denylist',
      tool_allowlist: ['read'],
      features: {
        intelligent_ui: false,
        plugin_management: false,
        task_graph: false,
        proactive_planning: false,
        cron_scheduling: false,
        dreaming: true,
        heartbeat: true,
      },
      heartbeat_json: '{"every":"10m"}',
    });

    f.ctx.gateway.request = async (_node, command, payload: any) => {
      if (command === 'agent.config.get') return { agent_id: 'a', agent: driftedNodeConfig };
      if (command === 'agent.config.apply') {
        expect(payload.expected_previous_fingerprint).toBe(agentConfigurationFingerprint(driftedNodeConfig));
        return {
          status: 'applied',
          operation_id: payload.operation_id,
          candidate_fingerprint: payload.candidate_fingerprint,
          agent: payload.agent,
        };
      }
      return null as any;
    };

    const app = makeApp(f.ctx);
    try {
      const liveRes = await app.inject({
        method: 'GET',
        url: '/im/v1/agents/a/config?source=live',
        headers: { authorization: 'Bearer token' },
      });
      expect(liveRes.statusCode, liveRes.body).toBe(200);
      const liveBody = liveRes.json();
      expect(liveBody).toMatchObject({
        display_name: 'Live Local Name',
        description: 'Keep bio',
        avatar_variant: 5,
        main_runtime: 'claude',
        execution_mode: 'native',
        worker_policy: { allowed_runtimes: ['claude'], default_runtime: 'claude' },
        features: {
          intelligent_ui: false,
          plugin_management: false,
          task_graph: false,
          proactive_planning: false,
          cron_scheduling: false,
          dreaming: true,
          heartbeat: true,
        },
        heartbeat_json: '{"every":"10m"}',
        profile_version: 2,
      });

      // Mirror now matches Node authoritative fingerprint, so PATCH succeeds without 409.
      const patchRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/a/config',
        payload: {
          ...liveBody,
          display_name: 'Saved After Live Converge',
        },
      });
      expect(patchRes.statusCode, patchRes.body).toBe(200);
      expect(patchRes.json()).toMatchObject({
        display_name: 'Saved After Live Converge',
        profile_version: 3,
      });

      // Partial live payload omitting heartbeat_json and features must not wipe persisted values.
      f.ctx.gateway.request = async (_node, command) => {
        if (command === 'agent.config.get') return { agent_id: 'a', agent: { display_name: 'Saved After Live Converge' } };
        return null as any;
      };
      const partialRes = await app.inject({
        method: 'GET',
        url: '/im/v1/agents/a/config?source=live',
        headers: { authorization: 'Bearer token' },
      });
      expect(partialRes.statusCode, partialRes.body).toBe(200);
      expect(partialRes.json()).toMatchObject({
        heartbeat_json: '{"every":"10m"}',
        features: {
          intelligent_ui: false,
          task_graph: false,
          proactive_planning: false,
          cron_scheduling: false,
          dreaming: true,
          heartbeat: true,
        },
        profile_version: 3,
      });
    } finally {
      await app.close();
    }
  });

  it('keeps 409 on operation_conflict while refreshing IM mirror from Node so the next settings retry succeeds', async () => {
    const f = fixture();
    connectFixtureGateway(f);
    const nodeActual = canonicalAgentConfiguration({
      ...fromProfile(readAgentProfile(f.db, 'a')!),
      agent_id: 'a',
      workspace_root: '/agent',
      features: {
        intelligent_ui: false,
        plugin_management: false,
        task_graph: true,
        dreaming: true,
        cron_scheduling: true,
        heartbeat: false,
      },
    });
    let applyCount = 0;
    f.ctx.gateway.request = async (_node, command, payload: any) => {
      if (command === 'agent.config.get') return { agent_id: 'a', agent: nodeActual };
      if (command === 'agent.config.apply') {
        applyCount++;
        if (payload.expected_previous_fingerprint !== agentConfigurationFingerprint(nodeActual)) {
          return {
            status: 'rejected',
            operation_id: payload.operation_id,
            candidate_fingerprint: payload.candidate_fingerprint,
            error_code: 'operation_conflict',
            message: 'Node configuration no longer matches the expected previous state (differing fields: features.dreaming)',
          };
        }
        return {
          status: 'applied',
          operation_id: payload.operation_id,
          candidate_fingerprint: payload.candidate_fingerprint,
          agent: payload.agent,
        };
      }
      return null as any;
    };

    const app = makeApp(f.ctx);
    try {
      // First save fails with 409 because IM mirror lacked dreaming:true.
      const firstSave = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/a/config',
        payload: { display_name: 'Updated Name', collaboration_scope: 'team', profile_version: 1 },
      });
      expect(firstSave.statusCode, firstSave.body).toBe(409);
      expect(firstSave.json().detail).toMatchObject({
        code: 'operation_conflict',
        message: expect.stringContaining('features.dreaming'),
      });

      // Mirror has already converged to Node's authoritative config with bumped profile_version.
      const refreshed = await app.inject({ method: 'GET', url: '/im/v1/agents/a/settings?view=saved' });
      expect(refreshed.statusCode, refreshed.body).toBe(200);
      expect(refreshed.json().config).toMatchObject({
        profile_version: 2,
        features: {
          intelligent_ui: false,
          plugin_management: false,
          task_graph: true,
          dreaming: true,
          cron_scheduling: true,
          heartbeat: false,
        },
      });

      // User retries with the refreshed profile_version -> succeeds!
      const retrySave = await app.inject({
        method: 'PATCH',
        url: '/im/v1/agents/a/config',
        payload: {
          ...refreshed.json().config,
          display_name: 'Updated Name',
        },
      });
      expect(retrySave.statusCode, retrySave.body).toBe(200);
      expect(retrySave.json()).toMatchObject({ display_name: 'Updated Name', profile_version: 3 });
      expect(applyCount).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('produces exactly one task_context_revocations row and one withdrawal message when node.register narrows collaboration_scope', () => {
    const { db, ctx } = gatewayFixture();
    const gateway = new Gateway(ctx);
    gateway.valid = () => true;
    const conn = {
      node_id: 'n',
      owner_id: 'o1',
      node_epoch: 5,
      socket: { send: () => {}, close: () => {}, readyState: 1 },
      token: 't',
    } as any;

    // Initial registration establishes active lifecycle, then a shared group gets a task notice.
    const initialProfile = readAgentProfile(db, 'a')!;
    const initialConfig = canonicalAgentConfiguration({
      ...fromProfile(initialProfile),
      agent_id: 'a',
      workspace_root: initialProfile.workspace_root,
      collaboration_scope: 'team',
    });
    gateway.register(conn, {
      node_id: 'n',
      agents: ['a'],
      agent_work_modes: { a: 'single_thread' },
      agent_workspaces: { a: initialProfile.workspace_root },
      agent_configurations: { a: initialConfig },
    });

    db.prepare("UPDATE conversations SET creator_id='u1', type='group' WHERE id='chat'").run();
    db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    transaction(db, () =>
      ctx.messaging.persistTaskNotice('chat', 'u1', 'Team task update', {
        kind: 'task_graph',
        change_kinds: ['title'],
        attention_actor_ids: ['a'],
        task_refs: [{ graph_id: 'g1', node_id: 'n1' }],
      }),
    );

    const beforeProfile = readAgentProfile(db, 'a')!;
    const narrowed = canonicalAgentConfiguration({
      ...fromProfile(beforeProfile),
      agent_id: 'a',
      workspace_root: beforeProfile.workspace_root,
      collaboration_scope: 'owner_only',
    });

    gateway.register(conn, {
      node_id: 'n',
      agents: ['a'],
      agent_work_modes: { a: 'single_thread' },
      agent_workspaces: { a: beforeProfile.workspace_root },
      agent_configurations: { a: narrowed },
    });

    const revocations = all(db, "SELECT * FROM task_context_revocations WHERE conversation_id='chat'");
    expect(revocations).toHaveLength(1);
    const indexRevocations = all(
      db,
      "SELECT * FROM task_context_index WHERE agent_id='a' AND conversation_id='chat' AND projection_kind='revoked'",
    );
    expect(indexRevocations).toHaveLength(1);
    const withdrawalMessages = all(
      db,
      "SELECT id, system_notice_json FROM messages WHERE conversation_id='chat' AND sender_type='system' AND json_extract(system_notice_json,'$.change_kinds[0]')='access_revoked'",
    );
    expect(withdrawalMessages).toHaveLength(1);
    expect(readAgentProfile(db, 'a')!.collaboration_scope).toBe('owner_only');
  });

  it('syncs PA display_name, pa_binding_scopes, and non-custom conversation titles on local convergence without clobbering binding identity', () => {
    const { db, ctx } = gatewayFixture();
    const gateway = new Gateway(ctx);
    gateway.valid = () => true;
    const conn = {
      node_id: 'n',
      owner_id: 'o1',
      node_epoch: 1,
      socket: { send: () => {}, close: () => {}, readyState: 1 },
      token: 't',
    } as any;

    const stamp = new Date().toISOString();
    db.prepare("UPDATE agent_profiles SET work_mode='global', display_name='Old PA', collaboration_scope='team' WHERE agent_id='a'").run();
    db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n','o1',1)").run();
    db.prepare("UPDATE conversations SET title='Old PA', type='direct', title_is_custom=0 WHERE id='chat'").run();
    db.prepare(
      "INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,initial_goal,created_at) VALUES('pa-bind-1','o1','u1','a','n',1,'chat','Old PA','req-1','active',NULL,?)",
    ).run(stamp);
    db.prepare("INSERT INTO pa_policies(binding_id) VALUES('pa-bind-1')").run();
    db.prepare("INSERT INTO pa_binding_scopes(binding_id,collaboration_scope) VALUES('pa-bind-1','team')").run();
    db.prepare(
      "INSERT INTO conversations(id,title,title_is_custom,type,external_source,config_agent_id,owner_id,created_at) VALUES('ext-auto','Old PA · Feishu DM',0,'direct','feishu','a','o1',?)",
    ).run(stamp);
    db.prepare(
      "INSERT INTO conversations(id,title,title_is_custom,type,external_source,config_agent_id,owner_id,created_at) VALUES('ext-custom','Old PA · Keep Custom',1,'direct','feishu','a','o1',?)",
    ).run(stamp);

    const beforeProfile = readAgentProfile(db, 'a')!;
    const convergedLocal = canonicalAgentConfiguration({
      ...fromProfile(beforeProfile),
      agent_id: 'a',
      workspace_root: beforeProfile.workspace_root,
      display_name: 'New PA',
      collaboration_scope: 'owner_only',
    });

    gateway.register(conn, {
      node_id: 'n',
      agents: ['a'],
      agent_work_modes: { a: 'global' },
      agent_workspaces: { a: beforeProfile.workspace_root },
      agent_configurations: { a: convergedLocal },
    });

    // Mirrored PA projections updated cleanly.
    const binding = one(db, "SELECT * FROM personal_agent_bindings WHERE binding_id='pa-bind-1'")!;
    expect(binding).toMatchObject({
      binding_id: 'pa-bind-1',
      owner_id: 'o1',
      owner_user_id: 'u1',
      agent_id: 'a',
      node_id: 'n',
      node_epoch: 1,
      conversation_id: 'chat',
      display_name: 'New PA',
      request_key: 'req-1',
      status: 'active',
    });
    expect(one(db, "SELECT collaboration_scope FROM pa_binding_scopes WHERE binding_id='pa-bind-1'")?.collaboration_scope).toBe('owner_only');
    expect(one(db, "SELECT display_name FROM users WHERE username='agent:a'")?.display_name).toBe('New PA');
    expect(one(db, "SELECT title FROM conversations WHERE id='chat'")?.title).toBe('New PA');
    expect(one(db, "SELECT title FROM conversations WHERE id='ext-auto'")?.title).toBe('New PA · Feishu DM');
    // Custom titles remain untouched.
    expect(one(db, "SELECT title FROM conversations WHERE id='ext-custom'")?.title).toBe('Old PA · Keep Custom');
  });
});
