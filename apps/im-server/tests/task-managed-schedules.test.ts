import { describe, expect, it, vi } from 'vitest';
import { checkGatewayReply, imToNodeFrame } from '@nano/product-contracts/im-chat-http';
import { fixture } from './control-fixture.js';
import { Messaging } from '../src/messaging.js';
import { PersonalAgents } from '../src/personal-agent.js';
import { TaskGraphService } from '../src/task-graphs.js';

const agentActor = { kind: 'agent' as const, id: 'a', node_id: 'n' };
const humanActor = { kind: 'user' as const, id: 'u1' };

function setup() {
  const { db, ctx } = fixture();
  ctx.gateway.broadcast = vi.fn();
  ctx.messaging = new Messaging(ctx);
  let liveNextCheckAt = new Date(Date.now() + 3600_000).toISOString();
  let inspectShouldFail = false;
  const inspect = vi.fn(async () => {
    if (inspectShouldFail) throw new Error('node offline');
    return {
      valid: true,
      owner_agent_id: 'a',
      session_id: 'session-a',
      next_check_at: liveNextCheckAt,
      checked_at: new Date().toISOString(),
    };
  });
  const changed = vi.fn();
  const runtime = vi.fn(async () => ({ state: 'idle' as const }));
  const tasks = new TaskGraphService(db, ctx.messaging, undefined, { inspect, changed, runtime });
  ctx.gateway.tasks = tasks;
  return {
    db,
    ctx,
    tasks,
    inspect,
    changed,
    setLiveNextCheckAt(next: string) {
      liveNextCheckAt = next;
    },
    setInspectFail(flag: boolean) {
      inspectShouldFail = flag;
    },
  };
}

describe('IM Server task-managed schedules: force refresh, live waitHealth, waiting notices, and PA pure-private/shared commits', () => {
  it('enforces live inspect on forced in-place reschedules and projects live next_check_at on waitHealth detail reads', async () => {
    const { tasks, setLiveNextCheckAt, setInspectFail } = setup();
    const initialNext = new Date(Date.now() + 2 * 3600_000).toISOString();
    setLiveNextCheckAt(initialNext);

    const created = await tasks.executeChecked(agentActor, 'create', {
      title: 'Check report',
      mode: 'none',
      conversation_id: 'chat',
      request_key: 'create-managed-1',
      assignee: { type: 'agent', id: 'a' },
      status: 'waiting',
      wait: { kind: 'scheduled', reason: 'Wait for report', schedule_id: 'sched-1' },
    });

    // Forced in-place reschedule MUST fail when inspect fails instead of silently preserving stale time
    setInspectFail(true);
    await expect(tasks.executeChecked(
      agentActor,
      'apply',
      {
        graph_id: created.graph_id,
        base_revision: 1,
        request_key: 'resched-fail-1',
        change_note: 'Reschedule',
        operations: [{
          op: 'update_task',
          node_id: 'n1',
          // Copy old.wait verbatim (including prior next_check_at/owner_agent_id/session_id) to prove CR-W2 forced check still updates next_check_at.
          patch: { status: 'waiting', wait: { ...created.wait } },
        }],
      },
      ['n1'],
    )).rejects.toMatchObject({ code: 'task_wait_schedule_unavailable' });

    // When inspect succeeds with a newer time, forced reschedule updates persisted next_check_at
    setInspectFail(false);
    const updatedNext = new Date(Date.now() + 4 * 3600_000).toISOString();
    setLiveNextCheckAt(updatedNext);
    await tasks.executeChecked(
      agentActor,
      'apply',
      {
        graph_id: created.graph_id,
        base_revision: 1,
        request_key: 'resched-ok-1',
        change_note: 'Reschedule',
        operations: [{
          op: 'update_task',
          node_id: 'n1',
          // Copy old.wait verbatim (including prior next_check_at/owner_agent_id/session_id) to prove CR-W2 forced check still updates next_check_at.
          patch: { status: 'waiting', wait: { ...created.wait } },
        }],
      },
      ['n1'],
    );
    const afterApply = tasks.execute(humanActor, 'get', { graph_id: created.graph_id, view: 'all' });
    expect(afterApply.nodes[0].wait.next_check_at).toBe(updatedNext);

    // Detail read projects even newer live next_check_at from waitHealth without bumping revision
    const rolledNext = new Date(Date.now() + 6 * 3600_000).toISOString();
    setLiveNextCheckAt(rolledNext);
    const detail = await tasks.executeChecked(humanActor, 'get', { graph_id: created.graph_id, view: 'scope' });
    expect(detail.revision).toBe(2);
    expect(detail.scope.wait.next_check_at).toBe(rolledNext);
    expect(detail.root.wait.next_check_at).toBe(rolledNext);
  });

  it('mentions assignee Agent when human edits waiting substantive fields, stays silent on title-only edits and Agent self-edits', async () => {
    const { db, tasks } = setup();
    const agentUser = db.prepare("SELECT id FROM users WHERE username='agent:a'").get() as { id: string };
    const created = await tasks.executeChecked(agentActor, 'create', {
      title: 'Wait on quote',
      mode: 'none',
      conversation_id: 'chat',
      request_key: 'wait-notif-create',
      assignee: { type: 'agent', id: 'a' },
      status: 'waiting',
      wait: { kind: 'event_cue', reason: 'Waiting for Alice quote', condition: 'Alice sends quote' },
    });

    const latestNotice = () => {
      const row = db.prepare("SELECT content, system_notice_json FROM messages WHERE conversation_id='chat' ORDER BY rowid DESC LIMIT 1").get() as {
        content: string;
        system_notice_json: string;
      };
      return { content: row.content, notice: JSON.parse(row.system_notice_json) as { mentioned_user_ids: string[] } };
    };

    // 1. Human edits ONLY title -> does NOT mention Agent
    await tasks.executeChecked(humanActor, 'apply', {
      graph_id: created.graph_id,
      base_revision: 1,
      request_key: 'title-only',
      change_note: 'Fix typo',
      operations: [{ op: 'update_task', node_id: 'n1', patch: { title: 'Wait on vendor quote' } }],
    });
    expect(latestNotice().notice.mentioned_user_ids).not.toContain(agentUser.id);

    // 2. Human edits waiting condition -> mentions assignee Agent
    await tasks.executeChecked(humanActor, 'apply', {
      graph_id: created.graph_id,
      base_revision: 2,
      request_key: 'cond-edit',
      change_note: 'Switch contact',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { kind: 'event_cue', reason: 'Waiting for Bob quote', condition: 'Bob sends quote' },
        },
      }],
    });
    expect(latestNotice().notice.mentioned_user_ids).toContain(agentUser.id);

    // 3. Human edits description on waiting task -> mentions assignee Agent
    await tasks.executeChecked(humanActor, 'apply', {
      graph_id: created.graph_id,
      base_revision: 3,
      request_key: 'desc-edit',
      change_note: 'Add details',
      operations: [{ op: 'update_task', node_id: 'n1', patch: { description: 'Compare against last quarter quote' } }],
    });
    expect(latestNotice().notice.mentioned_user_ids).toContain(agentUser.id);

    // 4. Agent edits its own waiting condition -> never self-mentions
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: created.graph_id,
      base_revision: 4,
      request_key: 'self-edit',
      change_note: 'Agent update',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { kind: 'event_cue', reason: 'Confirmed Bob quote window', condition: 'Bob replies by Friday' },
        },
      }],
    });
    expect(latestNotice().notice.mentioned_user_ids).not.toContain(agentUser.id);
  });

  it('supports PA pure_owner_private_allowed (idempotent + audience_changed guard) and shared-group resolved_managed_schedules / null stripping', async () => {
    const { db, ctx } = setup();
    const pa = new PersonalAgents(ctx);
    ctx.personal = pa;
    const nowIso = new Date().toISOString();
    const agentUser = db.prepare("SELECT id FROM users WHERE username='agent:a'").get() as { id: string };
    // Create owner's PA binding on private DM + an extra pure-owner private group + a shared group with u2
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,visibility,created_at) VALUES('pa-dm','PA DM','direct','o1','company:default','private',?)").run(nowIso);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('pa-dm','u1'),('pa-dm',?)").run(agentUser.id);
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,visibility,created_at) VALUES('priv-group','Owner Private Group','group','o1','company:default','private',?)").run(nowIso);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('priv-group','u1'),('priv-group',?)").run(agentUser.id);
    db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES('u2','u2','Bob','o2','active',?)").run(nowIso);
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,space_id,visibility,created_at) VALUES('shared-group','Shared Team','group','o1','company:default','public',?)").run(nowIso);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('shared-group','u1'),('shared-group','u2'),('shared-group',?)").run(agentUser.id);

    db.prepare("INSERT OR REPLACE INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n','o1',1)").run();
    db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b1','o1','u1','a','n',1,'pa-dm','PA','rk','active',?)").run(nowIso);
    db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b1',1,'[]')").run();

    const principal = { node_id: 'n', owner_id: 'o1', node_epoch: 1 };

    // 1. Pure owner private group with wait.schedule returns pure_owner_private_allowed & passes gateway reply contract
    const privPrep = await pa.actions.prepareChecked(principal, {
      agent_id: 'a',
      request_key: 'pa-priv-1',
      task: {
        action: 'create',
        arguments: {
          conversation_id: 'priv-group',
          request_key: 'pa-priv-1',
          title: 'Private reminder',
          status: 'waiting',
          assignee: { type: 'agent', id: 'a' },
          wait: { kind: 'scheduled', reason: 'Check privately', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      },
    });
    expect(privPrep).toMatchObject({ state: 'pure_owner_private_allowed', conversation_id: 'priv-group' });
    expect(() => checkGatewayReply('pa.action.prepare', imToNodeFrame({ type: 'pa.action.prepare.result', payload: { request_id: 'r-priv-1', ok: true, result: privPrep } }))).not.toThrow();

    // Idempotent retry returns the exact same permit
    const privPrepRetry = await pa.actions.prepareChecked(principal, {
      agent_id: 'a',
      request_key: 'pa-priv-1',
      task: {
        action: 'create',
        arguments: {
          conversation_id: 'priv-group',
          request_key: 'pa-priv-1',
          title: 'Private reminder',
          status: 'waiting',
          assignee: { type: 'agent', id: 'a' },
          wait: { kind: 'scheduled', reason: 'Check privately', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      },
    });
    expect(privPrepRetry).toEqual(privPrep);

    // Commit pure owner private succeeds via validatePureOwnerPrivate (no 409 capability_policy_changed!)
    const privCommit = await pa.actions.commitChecked(principal, {
      agent_id: 'a',
      proposal_ref: privPrep.proposal_ref,
      verdict_ref: privPrep.verdict_ref,
      resolved_managed_schedules: { root: 'sched-priv-1' },
    });
    expect(privCommit).toMatchObject({ state: 'confirmed', conversation_id: 'priv-group' });
    const savedPriv = ctx.gateway.tasks.execute(humanActor, 'get', { graph_id: privCommit.result.graph_id, view: 'all' });
    expect(savedPriv.nodes[0].wait.schedule_id).toBe('sched-priv-1');

    // 2. If a third party joins private group between prepare and commit, commitChecked rejects with audience_changed
    const privPrep2 = await pa.actions.prepareChecked(principal, {
      agent_id: 'a',
      request_key: 'pa-priv-2',
      task: {
        action: 'apply',
        arguments: {
          graph_id: privCommit.result.graph_id,
          base_revision: 1,
          request_key: 'pa-priv-2',
          change_note: 'Cancel timer',
          operations: [{
            op: 'update_task',
            node_id: 'n1',
            patch: { status: 'waiting', wait: { kind: 'human_reply', reason: 'Wait', schedule: null } },
          }],
        },
      },
    });
    expect(privPrep2).toMatchObject({ state: 'pure_owner_private_allowed' });
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('priv-group','u2')").run();
    const privCommit2 = await pa.actions.commitChecked(principal, {
      agent_id: 'a',
      proposal_ref: privPrep2.proposal_ref,
      verdict_ref: privPrep2.verdict_ref,
    });
    expect(privCommit2).toMatchObject({ state: 'not_sent', changed_reason: 'audience_changed' });

    // 3. Shared group: prepare freezes wait.schedule, review allows, commit rejects mismatched binding & succeeds on exact binding + strips wait.schedule=null
    const sharedPrep = await pa.actions.prepareChecked(principal, {
      agent_id: 'a',
      request_key: 'pa-shared-1',
      task: {
        action: 'create',
        arguments: {
          conversation_id: 'shared-group',
          request_key: 'pa-shared-1',
          title: 'Team reminder',
          status: 'waiting',
          assignee: { type: 'agent', id: 'a' },
          wait: { kind: 'scheduled', reason: 'Check team', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      },
    });
    expect(sharedPrep.state).toBe('prepared');
    const reviewReceipt = pa.actions.review(principal, {
      agent_id: 'a',
      proposal_ref: sharedPrep.proposal_ref,
      payload_digest: sharedPrep.payload_digest,
      evidence_digest: sharedPrep.evidence_digest,
      verdict: { decision: 'allow', reason: 'owner authorized' },
    });
    // Missing resolved_managed_schedules rejected
    const badCommit = await pa.actions.commitChecked(principal, {
      agent_id: 'a',
      proposal_ref: sharedPrep.proposal_ref,
      verdict_ref: reviewReceipt.verdict_ref,
    });
    expect(badCommit).toMatchObject({ state: 'not_sent', changed_reason: 'invalid_managed_schedule_binding' });

    // Exact resolved_managed_schedules commits cleanly
    const goodCommit = await pa.actions.commitChecked(principal, {
      agent_id: 'a',
      proposal_ref: sharedPrep.proposal_ref,
      verdict_ref: reviewReceipt.verdict_ref,
      resolved_managed_schedules: { root: 'sched-shared-1' },
    });
    expect(goodCommit).toMatchObject({ state: 'confirmed', conversation_id: 'shared-group' });

    // Shared group wait.schedule = null strips schedule and clears schedule_id
    const cancelPrep = await pa.actions.prepareChecked(principal, {
      agent_id: 'a',
      request_key: 'pa-shared-cancel',
      task: {
        action: 'apply',
        arguments: {
          graph_id: goodCommit.result.graph_id,
          base_revision: 1,
          request_key: 'pa-shared-cancel',
          change_note: 'Cancel timer',
          operations: [{
            op: 'update_task',
            node_id: 'n1',
            patch: { status: 'waiting', wait: { kind: 'event_cue', reason: 'Just watch chat', condition: 'Bob updates', schedule: null } },
          }],
        },
      },
    });
    const cancelReview = pa.actions.review(principal, {
      agent_id: 'a',
      proposal_ref: cancelPrep.proposal_ref,
      payload_digest: cancelPrep.payload_digest,
      evidence_digest: cancelPrep.evidence_digest,
      verdict: { decision: 'allow', reason: 'owner authorized' },
    });
    const cancelCommit = await pa.actions.commitChecked(principal, {
      agent_id: 'a',
      proposal_ref: cancelPrep.proposal_ref,
      verdict_ref: cancelReview.verdict_ref,
    });
    expect(cancelCommit).toMatchObject({ state: 'confirmed' });
    const afterCancel = ctx.gateway.tasks.execute(humanActor, 'get', { graph_id: goodCommit.result.graph_id, view: 'all' });
    expect(afterCancel.nodes[0].wait.schedule_id).toBeUndefined();

    // CR-C1: commitChecked converts TaskGraphError (e.g. version_conflict) into { state: 'not_sent', changed_reason } instead of throwing.
    const conflictPrep = await pa.actions.prepareChecked(principal, {
      agent_id: 'a',
      request_key: 'pa-shared-conflict',
      task: {
        action: 'apply',
        arguments: {
          graph_id: goodCommit.result.graph_id,
          base_revision: 1, // stale (current is 2)
          request_key: 'pa-shared-conflict',
          change_note: 'Stale reschedule',
          operations: [{
            op: 'update_task',
            node_id: 'n1',
            patch: { status: 'waiting', wait: { kind: 'scheduled', reason: 'Retry', schedule: { at: '2026-12-20T05:00:00Z' } } },
          }],
        },
      },
    });
    const conflictReview = pa.actions.review(principal, {
      agent_id: 'a',
      proposal_ref: conflictPrep.proposal_ref,
      payload_digest: conflictPrep.payload_digest,
      evidence_digest: conflictPrep.evidence_digest,
      verdict: { decision: 'allow', reason: 'owner authorized' },
    });
    const conflictCommit = await pa.actions.commitChecked(principal, {
      agent_id: 'a',
      proposal_ref: conflictPrep.proposal_ref,
      verdict_ref: conflictReview.verdict_ref,
      resolved_managed_schedules: { 'op:0': 'sched-shared-1' },
    });
    expect(conflictCommit).toMatchObject({ state: 'not_sent', changed_reason: 'version_conflict' });
  });
});
