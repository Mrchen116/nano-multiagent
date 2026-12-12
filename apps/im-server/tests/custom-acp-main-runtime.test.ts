import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function setupServer() {
  const dir = mkdtempSync(join(tmpdir(), 'nano-im-acp-main-'));
  const app = await createServer({
    dbPath: join(dir, 'im.sqlite3'),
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
    socket: { readyState: 1, close: () => {} },
  } as any);
  return {
    app,
    now,
    owner,
    user: ownerPair.user,
    headers: { authorization: `Bearer ${ownerPair.access_token}` },
  };
}

it('creates an agent on acp:<slug>, projects main_runtime_display_name in Work, and returns 409 trajectory with display name', async () => {
  const { app, headers } = await setupServer();

  (app.im.gateway as any).request = async (_nodeId: string, type: string, payload: Record<string, unknown>) => {
    if (type === 'node.capabilities.resolve') {
      return {
        capabilities: {
          models: [],
          platform_default_model: null,
          tools: [{ name: 'task_graph', description: '' }],
          skills: [],
          features: [],
          fixed_tools: ['inbox', 'send_message'],
          worker_runtimes: [
            {
              runtime: 'acp:my-local-acp',
              display_name: 'My Local ACP',
              source: 'custom_acp',
              enabled: true,
              available: true,
              resolved_path: '/usr/local/bin/my-acp',
              detail: 'ready',
              model_probe_status: 'ready',
              default_model: 'acp-v1-pro',
              models: [{ id: 'acp-v1-pro', display_name: 'ACP Pro', is_default: true }],
              checked_at: new Date().toISOString(),
              auth_status: 'authenticated',
              ready_for_main: true,
              unready_reason: null,
              auth_checked_at: new Date().toISOString(),
            },
          ],
          main_runtimes: [
            {
              runtime: 'acp:my-local-acp',
              display_name: 'My Local ACP',
              source: 'custom_acp',
              enabled: true,
              available: true,
              resolved_path: '/usr/local/bin/my-acp',
              detail: 'ready',
              model_probe_status: 'ready',
              default_model: 'acp-v1-pro',
              models: [{ id: 'acp-v1-pro', display_name: 'ACP Pro', is_default: true }],
              checked_at: new Date().toISOString(),
              auth_status: 'authenticated',
              ready_for_main: true,
              unready_reason: null,
              auth_checked_at: new Date().toISOString(),
            },
          ],
        },
      };
    }
    if (type === 'agent.create') {
      const agent = payload.agent as Record<string, unknown>;
      return {
        status: 'applied',
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
        agent: { ...agent, workspace_root: '/tmp/ws/acp-eng' },
      };
    }
    if (type === 'node.acp_workers.delete') {
      return {
        error_code: 'acp_worker_in_use_by_main_agent',
        message: 'Cannot delete custom ACP engine "acp:my-local-acp" because it is used as main_runtime by: ACP Engineer.',
      };
    }
    return {};
  };

  const created = await app.inject({
    method: 'POST',
    url: '/im/v1/nodes/node-1/agents',
    headers,
    payload: {
      agent_id: 'acp-eng',
      display_name: 'ACP Engineer',
      work_mode: 'global',
      main_runtime: 'acp:my-local-acp',
      default_model: 'acp-v1-pro',
      skills: [],
      skills_selection_mode: 'explicit_denylist',
      tool_allowlist: ['task_graph'],
      collaboration_scope: 'team',
    },
  });
  expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
  expect(created.json().main_runtime).toBe('acp:my-local-acp');

  // Register a global_main session for acp:my-local-acp with runtime_display_name.
  app.im.gateway.work.append('node-1', {
    node_id: 'node-1',
    journal_id: 'journal-acp',
    from_seq: 1,
    events: [
      {
        seq: 1,
        event_id: 'ev-reg-acp',
        root_agent_id: 'acp-eng',
        session_id: 'sess-acp-main',
        type: 'session_registered',
        observed_at: new Date().toISOString(),
        payload: {
          scope: 'global_main',
          title: 'acp-eng',
          runtime: 'acp:my-local-acp',
          runtime_display_name: 'My Local ACP',
        },
      },
    ],
  });

  // Simulate a subsequent `agent.session.ensure` re-registration that omits runtime_display_name:
  // WorkRecords.register must preserve the previously recorded runtime_display_name.
  app.im.gateway.work.register('acp-eng', 'sess-acp-main', 'node-1', {
    scope: 'global_main',
    title: 'ACP Engineer',
    runtime: 'acp:my-local-acp',
  });

  const workRes = await app.inject({
    method: 'GET',
    url: '/im/v1/agents/acp-eng/work',
    headers,
  });
  expect(workRes.statusCode).toBe(200);
  const workBody = workRes.json();
  expect(workBody.main_runtime).toBe('acp:my-local-acp');
  expect(workBody.main_runtime_display_name).toBe('My Local ACP');
  expect(workBody.native_trajectory_supported).toBe(false);

  const trajRes = await app.inject({
    method: 'POST',
    url: '/im/v1/agents/acp-eng/trajectory/prepare',
    headers,
    payload: { session_id: 'sess-acp-main' },
  });
  expect(trajRes.statusCode).toBe(409);
  expect(trajRes.json().detail).toMatchObject({
    code: 'trajectory_unsupported_for_runtime',
    runtime: 'acp:my-local-acp',
    runtime_display_name: 'My Local ACP',
  });

  // Also verify the real live ordering where agent.session.ensure runs BEFORE historical WorkSync
  // uploads session_registered with runtime_display_name: WorkRecords.append must merge display name.
  app.im.gateway.work.register('acp-eng', 'sess-acp-live-order', 'node-1', {
    scope: 'global_main',
    title: 'ACP Engineer',
    runtime: 'acp:my-local-acp',
    supersedes_session_id: 'sess-acp-main',
  });
  app.im.gateway.work.append(
    'node-1',
    {
      node_id: 'node-1',
      journal_id: 'journal-acp-live-order',
      from_seq: 1,
      events: [
        {
          seq: 1,
          event_id: 'ev-reg-acp-live-order',
          root_agent_id: 'acp-eng',
          session_id: 'sess-acp-live-order',
          type: 'session_registered',
          observed_at: new Date().toISOString(),
          payload: {
            scope: 'global_main',
            title: 'acp-eng',
            runtime: 'acp:my-local-acp',
            runtime_display_name: 'My Local ACP',
          },
        },
      ],
    },
    true,
  );
  const trajLiveOrder = await app.inject({
    method: 'POST',
    url: '/im/v1/agents/acp-eng/trajectory/prepare',
    headers,
    payload: { session_id: 'sess-acp-live-order' },
  });
  expect(trajLiveOrder.statusCode).toBe(409);
  expect(trajLiveOrder.json().detail).toMatchObject({
    code: 'trajectory_unsupported_for_runtime',
    runtime: 'acp:my-local-acp',
    runtime_display_name: 'My Local ACP',
  });

  // Verify DSH -> CLI hot-switch prunes all DSH built-in tools (bash/edit/subagent/...) and CLI -> DSH restores required DSH tools.
  const { normalizeMainRuntimeTransition } = await import('../src/control.js');
  const toCli = normalizeMainRuntimeTransition(
    {
      agent_id: 'acp-eng',
      display_name: 'ACP Engineer',
      description: '',
      work_mode: 'global',
      main_runtime: 'codex',
      default_model: null,
      model_fallbacks: [],
      reasoning_effort: null,
      approval_mode: null,
      skills: [],
      skills_selection_mode: 'explicit_denylist',
      tool_allowlist: ['task_graph', 'schedule_create', 'bash', 'edit', 'apply_patch', 'subagent', 'web_search', 'plugin_manager', 'read', 'skill'],
      features: { task_graph: true, dreaming: true },
      collaboration_scope: 'team',
      heartbeat: {},
      worker_policy: null,
    } as never,
    { previousRuntime: 'dsh' },
  );
  expect(toCli.tool_allowlist).toEqual(['task_graph', 'schedule_create', 'read', 'skill']);

  const backToDsh = normalizeMainRuntimeTransition(
    { ...toCli, main_runtime: 'dsh' } as never,
    { previousRuntime: 'codex' },
  );
  expect(backToDsh.features.plugin_management).toBe(true);
  expect(backToDsh.tool_allowlist).toEqual(expect.arrayContaining(['task_graph', 'read', 'skill', 'plugin_manager', 'cordis_inspect_list', 'cordis_inspect_query']));

  // Deleting an in-use custom ACP main runtime surfaces HTTP 409 with acp_worker_in_use_by_main_agent.
  const delRes = await app.inject({
    method: 'DELETE',
    url: '/im/v1/nodes/node-1/acp-workers/acp%3Amy-local-acp',
    headers,
  });
  expect(delRes.statusCode).toBe(409);
  expect(delRes.json().detail.code).toBe('acp_worker_in_use_by_main_agent');
});
