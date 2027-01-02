import { describe, expect, it } from 'vitest';
import { personalFixture } from './personal-fixture.js';
import { connectFixtureGateway } from './control-fixture.js';
import { configurationOperations } from '../src/configuration-assembly.js';
import { readAgentProfile } from '../src/configuration-records.js';
import { fromProfile } from '../src/control.js';

function setup() {
  const f = personalFixture();
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run(
    JSON.stringify(['crewden', 'agent_creation', 'agent_management']),
  );
  connectFixtureGateway(f);

  const receipts = new Map<string, any>();
  const appliedIntents: any[] = [];
  let nextTiming: 'immediate' | 'next_turn' = 'immediate';

  f.ctx.gateway.request = async (_node, method, args) => {
    if (method === 'node.models.catalog') {
      return {
        models: [{ name: 'model' }],
        platform_default_model: 'model',
        worker_runtimes: [
          {
            runtime: 'dsh',
            enabled: true,
            available: true,
            ready_for_main: true,
            detail: 'ready',
            resolved_path: null,
            model_probe_status: 'ready',
            default_model: 'model',
            models: [],
            checked_at: null,
            default_mode: 'smart',
            available_modes: [
              { id: 'ask', name: '手动确认', risk_tier: 'conservative' },
              { id: 'smart', name: '智能守护（推荐）', risk_tier: 'balanced' },
              { id: 'full-auto', name: '本地全自动', risk_tier: 'elevated' },
            ],
          },
          {
            runtime: 'antigravity',
            enabled: true,
            available: true,
            ready_for_main: true,
            detail: 'ready',
            resolved_path: '/bin/agy',
            model_probe_status: 'ready',
            default_model: 'gemini-4-neon',
            models: [{ id: 'gemini-4-neon', display_name: 'Gemini Neon', is_default: true }],
            checked_at: null,
            default_mode: 'default',
            available_modes: [
              { id: 'default', name: 'Default', risk_tier: 'conservative' },
              { id: 'accept-edits', name: 'Accept edits', risk_tier: 'balanced' },
              { id: 'plan', name: 'Plan', risk_tier: 'conservative' },
            ],
          },
        ],
      };
    }
    if (method === 'node.capabilities.resolve') {
      return {
        capabilities: {
          models: [{ name: 'model' }],
          platform_default_model: 'model',
          skills: [],
          tools: [],
          features: [],
          worker_runtimes: [
            {
              runtime: 'dsh',
              enabled: true,
              available: true,
              ready_for_main: true,
              detail: 'ready',
              resolved_path: null,
              model_probe_status: 'ready',
              default_model: 'model',
              models: [],
              checked_at: null,
              default_mode: 'smart',
              available_modes: [
                { id: 'ask', name: '手动确认', risk_tier: 'conservative' },
                { id: 'smart', name: '智能守护（推荐）', risk_tier: 'balanced' },
                { id: 'full-auto', name: '本地全自动', risk_tier: 'elevated' },
              ],
            },
            {
              runtime: 'codex',
              enabled: true,
              available: true,
              ready_for_main: true,
              detail: 'ready',
              resolved_path: '/bin/codex',
              model_probe_status: 'ready',
              default_model: 'gpt-5.4',
              models: [{ id: 'gpt-5.4', display_name: 'GPT-5.4', is_default: true }],
              checked_at: null,
              default_mode: 'auto-review',
              available_modes: [
                { id: 'read-only', name: 'Read-only', risk_tier: 'conservative' },
                { id: 'on-request', name: 'On-request', risk_tier: 'conservative' },
                { id: 'auto-review', name: 'Auto-review', risk_tier: 'balanced' },
                { id: 'workspace-full-auto', name: 'Workspace Full Auto', risk_tier: 'elevated' },
                { id: 'danger-full-access', name: 'Danger Full Access', risk_tier: 'elevated' },
              ],
            },
          ],
        },
      };
    }
    if (method === 'agent.create' || method === 'agent.config.apply') {
      appliedIntents.push(args);
      const reply = {
        status: 'applied',
        operation_id: args.operation_id,
        candidate_fingerprint: args.candidate_fingerprint,
        mode_apply_timing: nextTiming,
        agent: { ...args.agent, workspace_root: args.agent.workspace_root ?? `/agents/${args.agent.agent_id}` },
      };
      receipts.set(args.operation_id, reply);
      return reply;
    }
    if (method === 'agent.config.operation.status') {
      return receipts.get(args.operation_id) ?? null;
    }
    return null;
  };

  // Seed a managed independent global agent owned by o1.
  f.db.prepare(
    `INSERT INTO agent_profiles(
      agent_id,owner_id,space_id,node_id,display_name,description,collaboration_scope,
      profile_version,default_model,model_fallbacks_json,reasoning_effort,
      skills_json,skills_selection_mode,tool_allowlist_json,features_json,
      approval_mode,runtime_mode,work_mode,main_runtime,execution_mode,workspace_root,created_at,updated_at
    ) VALUES(
      'managed','o1','company:default','n','Managed Helper','','team',
      1,'model','[]',NULL,
      '[]','explicit_denylist','[]','{"intelligent_ui":false,"task_graph":false,"dreaming":false,"cron_scheduling":false,"heartbeat":false,"proactive_planning":false,"plugin_management":false}',
      NULL,NULL,'global','dsh','native','/agents/managed',datetime('now'),datetime('now')
    )`,
  ).run();
  f.db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u-managed','agent:managed','Managed Helper','o1',datetime('now'),'active')").run();
  const ownerDirectId = 'direct-owner-managed';
  f.db.prepare("INSERT INTO conversations(id,title,type,space_id,direct_key,created_at,last_message_at) VALUES(?,'Managed Helper','direct','company:default',?,datetime('now'),datetime('now'))")
    .run(ownerDirectId, `company:default|${['u1', 'u-managed'].sort().join('|')}`);
  f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,'u1'),(?,'u-managed')")
    .run(ownerDirectId, ownerDirectId);

  const ownerMsg = f.ctx.messaging.insertMessage('chat', 'u1', 'user', 'Please manage agent permission modes.', [], 'msg-perm-1', 'completed');
  return {
    ...f,
    ownerDirectId,
    ownerMsg,
    appliedIntents,
    setNextTiming: (t: 'immediate' | 'next_turn') => { nextTiming = t; },
  };
}

describe('IM server unified runtime permission modes (feat-1280)', () => {
  it('updates runtime_mode, writes owner-only DM notice without unread/preview overwrite, and hides it from non-owners', async () => {
    const f = setup();
    const ops = configurationOperations(f.ctx);
    f.setNextTiming('next_turn');

    const beforeProfile = readAgentProfile(f.db, 'managed', 'o1')!;
    const updated = await ops.update(
      beforeProfile,
      { ...fromProfile(beforeProfile), runtime_mode: 'full-auto' },
      'o1',
    );
    expect(updated.runtime_mode).toBe('full-auto');
    expect(updated.mode_apply_timing).toBe('next_turn');

    // Verify owner-only system notice inserted in owner's 1:1 DM with managed agent.
    const row = f.db.prepare("SELECT id, content, system_notice_json FROM messages WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1")
      .get(f.ownerDirectId) as { id: string; content: string; system_notice_json: string } | undefined;
    expect(row).toBeTruthy();
    expect(row!.content).toContain('当前轮次结束后生效');
    const notice = JSON.parse(row!.system_notice_json);
    expect(notice).toMatchObject({
      kind: 'agent_permission_mode_changed',
      runtime: 'dsh',
      runtime_mode: 'full-auto',
      mode_apply_timing: 'next_turn',
      owner_user_id: 'u1',
    });

    // Owner sees it in historyPage; non-owner u2 does NOT see it.
    const ownerHistory = f.ctx.messaging.records.historyPage(f.ownerDirectId, [row!.id], false, 'u1');
    const otherHistory = f.ctx.messaging.records.historyPage(f.ownerDirectId, [row!.id], false, 'u2');
    expect(ownerHistory).toHaveLength(1);
    expect(otherHistory).toHaveLength(0);

    // Unread count for owner was NOT bumped (skipUnread: true).
    const unread = f.db.prepare("SELECT unread_count FROM conversation_participants WHERE conversation_id=? AND user_id='u1'")
      .get(f.ownerDirectId) as { unread_count?: number } | undefined;
    expect(unread?.unread_count ?? 0).toBe(0);

    // Cross-engine switch resets runtime_mode to null.
    const afterModeProfile = readAgentProfile(f.db, 'managed', 'o1')!;
    const switched = await ops.update(
      afterModeProfile,
      { ...fromProfile(afterModeProfile), main_runtime: 'codex', default_model: null, runtime_mode: null },
      'o1',
    );
    expect(switched.main_runtime).toBe('codex');
    expect(switched.runtime_mode).toBeNull();
  });

  it('requires owner approval card for PA runtime_mode changes and blocks PA self runtime_mode mutation', async () => {
    const f = setup();

    // PA agent_management changing runtime_mode requires owner approval card (409 owner_approval_required).
    await expect(
      f.service.handle(f.principal, 'pa.agent.management', {
        ...f.args,
        action: 'update',
        target_agent_id: 'managed',
        source_message_id: f.ownerMsg.id,
        expected_profile_version: 1,
        changes: { runtime_mode: 'full-auto' },
      }),
    ).rejects.toMatchObject({ statusCode: 409, detail: { code: 'owner_approval_required' } });

    // PA agent_creation with non-default runtime_mode requires owner approval card (409 owner_approval_required).
    await expect(
      f.service.handle(f.principal, 'pa.agent.creation', {
        ...f.args,
        action: 'create',
        request_key: 'req-elevated-create',
        source_message_id: f.ownerMsg.id,
        configuration: {
          agent_id: 'elevated-helper',
          display_name: 'Elevated Helper',
          work_mode: 'global',
          collaboration_scope: 'owner_only',
          runtime_mode: 'full-auto',
          skills: [],
          tool_allowlist: [],
          features: { intelligent_ui: false, task_graph: false, dreaming: false, cron_scheduling: false, heartbeat: false },
        },
      }),
    ).rejects.toMatchObject({ statusCode: 409, detail: { code: 'owner_card_required' } });

    // Seed an inheriting antigravity agent to verify cold-cache PA list hydration (REAL-CTX-1).
    f.db.prepare(
      `INSERT INTO agent_profiles(
        agent_id,owner_id,space_id,node_id,display_name,description,collaboration_scope,
        profile_version,default_model,model_fallbacks_json,reasoning_effort,
        skills_json,skills_selection_mode,tool_allowlist_json,features_json,
        approval_mode,runtime_mode,work_mode,main_runtime,execution_mode,workspace_root,created_at,updated_at
      ) VALUES(
        'agy-cold','o1','company:default','n','AGY Cold','','owner_only',
        1,'gemini-4-neon','[]',NULL,
        '[]','explicit_denylist','[]','{"intelligent_ui":false,"task_graph":false,"dreaming":false,"cron_scheduling":false,"heartbeat":false,"proactive_planning":false,"plugin_management":false}',
        NULL,NULL,'global','antigravity','native','/agents/agy-cold',datetime('now'),datetime('now')
      )`,
    ).run();

    // PA agent_management(list) exposes runtime_mode and effective_runtime_mode* reflecting cold-hydrated node defaults (G1-H1 + REAL-CTX-1).
    const listed = await f.service.handle(f.principal, 'pa.agent.management', {
      ...f.args,
      action: 'list',
    });
    const managedSummary = listed.agents.find((a: any) => a.agent_id === 'managed');
    expect(managedSummary).toMatchObject({
      main_runtime: 'dsh',
      runtime_mode: null,
      effective_runtime_mode: 'smart',
      effective_runtime_mode_label: '智能守护（推荐）',
      effective_runtime_mode_risk: 'balanced',
    });
    const agySummary = listed.agents.find((a: any) => a.agent_id === 'agy-cold');
    expect(agySummary).toMatchObject({
      main_runtime: 'antigravity',
      runtime_mode: null,
      effective_runtime_mode: 'default',
      effective_runtime_mode_label: 'Default',
      effective_runtime_mode_risk: 'conservative',
    });

    // PA agent_management(get) also populates effective_runtime_mode from live capabilities.
    const got = await f.service.handle(f.principal, 'pa.agent.management', {
      ...f.args,
      action: 'get',
      target_agent_id: 'managed',
    });
    expect(got.agent).toMatchObject({
      runtime_mode: null,
      effective_runtime_mode: 'smart',
      effective_runtime_mode_risk: 'balanced',
    });

    // PA cannot change its OWN runtime_mode via crewden pa.update (403 personal_permission_change_requires_owner).
    const paProfile = await f.service.handle(f.principal, 'pa.operation', {
      ...f.args,
      action: 'query',
      operation: 'pa.profile',
    });
    await expect(
      f.service.handle(f.principal, 'pa.operation', {
        ...f.args,
        action: 'request',
        operation: 'pa.update',
        request_key: 'pa-self-mode',
        source_message_id: f.ownerMsg.id,
        args: {
          expected_profile_version: paProfile.profile_version,
          changes: { runtime_mode: 'full-auto' },
        },
      }),
    ).rejects.toMatchObject({ statusCode: 403, detail: 'personal_permission_change_requires_owner' });
  });
});
