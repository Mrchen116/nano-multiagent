import { describe, expect, it } from 'vitest';
import { changeMember, publishApplications } from '../src/team-administration.js';
import { personalFixture } from './personal-fixture.js';

function createFixture(startMs = Date.parse('2026-12-30T10:00:00.000Z')) {
  let clockMs = startMs;
  const f = personalFixture();
  f.ctx.now = () => clockMs;
  f.ctx.publicUrl = 'https://im.example.test';
  // Insert a second worker computer node owned by the same owner (`o1`) plus an agent bound to it.
  f.db.prepare(
    `INSERT INTO nodes(node_id, owner_id, alias, node_name, status, created_at)
     VALUES('n_worker', 'o1', 'Office Mac', 'office-mac.local', 'online', ?)`,
  ).run(new Date(clockMs).toISOString());
  f.db.prepare(
    `INSERT INTO agent_profiles(agent_id, owner_id, node_id, display_name, work_mode, space_id, is_stale, profile_version, created_at, updated_at)
     VALUES('a_worker', 'o1', 'n_worker', 'Writer Bot', 'global', 'company:default', 0, 1, ?, ?)`,
  ).run(new Date(clockMs).toISOString(), new Date(clockMs).toISOString());
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json='[\"crewden\",\"task_graph\"]' WHERE agent_id='a'").run();

  const wakes: unknown[] = [];
  let paOnline = true;
  f.ctx.gateway.send = (nodeId: string, frame: any) => {
    if (!paOnline) return false;
    if (frame?.type === 'pa.observations.available') wakes.push({ nodeId, frame });
    return true;
  };
  f.ctx.gateway.closeUser = f.ctx.gateway.closeUser ?? (() => {});
  f.ctx.gateway.revokeOwner = f.ctx.gateway.revokeOwner ?? (() => {});

  const readSignals = () => f.service.handle(f.principal, 'pa.product_signals.read', { ...f.args });
  const ackSignals = (receipts: Array<{ object_key: string; signal_version: number }>) =>
    f.service.handle(f.principal, 'pa.product_signals.ack', { ...f.args, receipts });
  const setNodeStatus = (nodeId: string, status: string, extra: { reason?: string; observedAtMs?: number } = {}) => {
    f.db.prepare('UPDATE nodes SET status=? WHERE node_id=?').run(status, nodeId);
    f.service.productSignals.recordNodeStatus('o1', nodeId, status, extra);
  };
  const insertTask = (
    graphId: string,
    nodeId: string,
    task: {
      title: string;
      status: string;
      assigneeAgentId?: string;
      expiresAt?: string;
      nextCheckAt?: string;
      scheduleId?: string;
      conversationId?: string;
    },
  ) => {
    const convId = task.conversationId ?? 'chat';
    const doc = {
      graph_id: graphId,
      conversation_id: convId,
      root_node_id: nodeId,
      nodes: [
        {
          id: nodeId,
          title: task.title,
          status: task.status,
          assignee: { type: 'agent', id: task.assigneeAgentId ?? 'a_worker' },
          ...(task.expiresAt || task.nextCheckAt || task.scheduleId
            ? {
                wait: {
                  kind: 'scheduled',
                  ...(task.expiresAt ? { expires_at: task.expiresAt } : {}),
                  ...(task.nextCheckAt ? { next_check_at: task.nextCheckAt } : {}),
                  ...(task.scheduleId ? { schedule_id: task.scheduleId } : {}),
                },
              }
            : {}),
        },
      ],
    };
    const iso = new Date(clockMs).toISOString();
    f.db
      .prepare(
        `INSERT OR REPLACE INTO task_graphs(graph_id, conversation_id, owner_id, space_id, root_title, revision, document_json, created_at, updated_at, updated_by)
         VALUES(?,?,'o1','company:default',?,1,?,?,?,'u1')`,
      )
      .run(graphId, convId, task.title, JSON.stringify(doc), iso, iso);
  };

  return {
    ...f,
    wakes,
    setPaOnline: (online: boolean) => { paOnline = online; },
    now: () => clockMs,
    advance: (ms: number) => { clockMs += ms; },
    readSignals,
    ackSignals,
    setNodeStatus,
    insertTask,
  };
}

describe('PaProductSignals (IM server)', () => {
  it('handles 3-way node offline: transient recovery silent, sustained no-impact silent, sustained deadline-impact urgent 1x', async () => {
    const f = createFixture();

    // Case 1: Transient disconnect with an active doing task, recovers within 5m grace -> 0 delivered clues.
    f.insertTask('g1', 't1', { title: '今晚交稿', status: 'doing' });
    f.setNodeStatus('n_worker', 'offline');
    expect(f.wakes).toHaveLength(1);
    const beforeGrace = await f.readSignals();
    expect(beforeGrace.signals).toHaveLength(0);
    expect(beforeGrace.next_eligible_at).toBe(new Date(f.now() + 5 * 60_000).toISOString());

    // Heartbeat during grace must NOT spam pa.observations.available.
    f.advance(2 * 60_000);
    f.service.retryObservations(f.principal);
    expect(f.wakes).toHaveLength(1);

    // Recovers at +3m (inside grace): signal resolves silently.
    f.advance(60_000);
    f.setNodeStatus('n_worker', 'online');
    f.advance(3 * 60_000);
    const afterRecovery = await f.readSignals();
    expect(afterRecovery.signals).toHaveLength(0);
    expect(afterRecovery.resolved_object_keys).toContain('node:n_worker');

    // Case 2: Sustained offline (>5m) with only todo / far-future waiting (>24h) -> 0 wakes & 0 signals.
    f.db.prepare('DELETE FROM task_graphs').run();
    f.insertTask('g2', 't2', { title: '普通待办', status: 'todo' });
    f.insertTask('g3', 't3', {
      title: '下周交付',
      status: 'waiting',
      expiresAt: new Date(f.now() + 72 * 60 * 60_000).toISOString(),
    });
    const wakesBeforeNoImpact = f.wakes.length;
    f.setNodeStatus('n_worker', 'offline');
    expect(f.wakes).toHaveLength(wakesBeforeNoImpact);
    f.advance(10 * 60_000);
    const noImpact = await f.readSignals();
    expect(noImpact.signals).toHaveLength(0);

    // Case 3: Late-assigned imminent waiting task on already-offline node promotes to urgent and wakes PA.
    f.insertTask('g4', 't4', {
      title: '两小时内发周报',
      status: 'waiting',
      expiresAt: new Date(f.now() + 2 * 60 * 60_000).toISOString(),
    });
    f.service.productSignals.onTasksChanged(['a_worker']);
    expect(f.wakes).toHaveLength(wakesBeforeNoImpact + 1);
    const urgent = await f.readSignals();
    expect(urgent.signals).toHaveLength(1);
    expect(urgent.signals[0]).toMatchObject({
      object_key: 'node:n_worker',
      signal_type: 'node.offline',
      wake_policy: 'urgent',
      computer_node_id: 'n_worker',
      computer_name: 'Office Mac',
    });
    const offlineSig = urgent.signals[0]!;
    if (offlineSig.signal_type === 'node.offline') {
      expect(offlineSig.impacted_tasks).toHaveLength(1);
      expect(offlineSig.impacted_tasks[0]).toMatchObject({ ref: 'g4:t4', title: '两小时内发周报', status: 'waiting' });
    }

    // Acking advances acked_version monotonically; re-reading same version returns empty.
    await f.ackSignals([{ object_key: 'node:n_worker', signal_version: offlineSig.signal_version }]);
    expect((await f.readSignals()).signals).toHaveLength(0);

    // Multi-episode: online -> offline starts a brand-new episode_id with higher signal_version.
    const ep1 = offlineSig.signal_type === 'node.offline' ? offlineSig.episode_id : '';
    f.advance(60_000);
    f.setNodeStatus('n_worker', 'online');
    f.advance(60_000);
    f.setNodeStatus('n_worker', 'offline');
    f.advance(6 * 60_000);
    const ep2Read = await f.readSignals();
    expect(ep2Read.signals).toHaveLength(1);
    const ep2Sig = ep2Read.signals[0]!;
    expect(ep2Sig.signal_version).toBeGreaterThan(offlineSig.signal_version);
    if (ep2Sig.signal_type === 'node.offline') {
      expect(ep2Sig.episode_id).not.toBe(ep1);
    }
  });

  it('excludes PA own node, revoked nodes, degraded status, disabled agents, and disabled PA', async () => {
    const f = createFixture();
    f.insertTask('g1', 't1', { title: '进行中', status: 'doing' });

    // PA's own node (`n`) never triggers node.offline.
    f.setNodeStatus('n', 'offline');
    expect(f.wakes).toHaveLength(0);

    // Degraded status never triggers node.offline.
    f.setNodeStatus('n_worker', 'degraded');
    expect(f.wakes).toHaveLength(0);

    // Disabled worker agent on offline node has 0 work impact.
    f.db.prepare("INSERT OR REPLACE INTO agent_lifecycle(agent_id, desired, revision, actor_user_id, requested_at) VALUES('a_worker','disabled',2,'u1',datetime('now'))").run();
    f.setNodeStatus('n_worker', 'offline');
    f.advance(6 * 60_000);
    expect((await f.readSignals()).signals).toHaveLength(0);

    // Re-enable worker agent, verify authority_revoked resolves immediately.
    f.db.prepare("UPDATE agent_lifecycle SET desired='enabled' WHERE agent_id='a_worker'").run();
    f.service.productSignals.onTasksChanged(['a_worker']);
    expect((await f.readSignals()).signals).toHaveLength(1);
    f.advance(1_000);
    f.service.productSignals.recordNodeStatus('o1', 'n_worker', 'offline', { reason: 'authority_revoked' });
    const afterRevoke = await f.readSignals();
    expect(afterRevoke.signals).toHaveLength(0);
    expect(afterRevoke.resolved_object_keys).toContain('node:n_worker');

    // Disabled PA is never woken and read returns empty.
    f.advance(1_000);
    f.setNodeStatus('n_worker', 'online');
    f.advance(1_000);
    f.db.prepare("INSERT OR REPLACE INTO agent_lifecycle(agent_id, desired, revision, actor_user_id, requested_at) VALUES('a','disabled',3,'u1',datetime('now'))").run();
    const wakesBefore = f.wakes.length;
    f.setNodeStatus('n_worker', 'offline');
    expect(f.wakes).toHaveLength(wakesBefore);
    f.advance(6 * 60_000);
    expect((await f.readSignals()).signals).toHaveLength(0);
  });

  it('coalesces team join requests without extra wakes, resolves when handled, and revokes on admin loss', async () => {
    const f = createFixture();
    // No pending applicants -> publishApplications is a no-op with 0 wakes.
    publishApplications(f.ctx);
    expect(f.wakes).toHaveLength(0);
    expect((await f.readSignals()).signals).toHaveLength(0);

    // Three pending applicants arrive rapidly -> coalesced into 1 piggyback clue, 0 extra wakes.
    const addPending = (id: string, username: string) => {
      f.db
        .prepare(
          `INSERT INTO users(id, username, display_name, owner_id, password_hash, membership_status, is_company_admin, created_at)
           VALUES(?, ?, ?, ?, 'test-hash', 'pending', 0, datetime('now'))`,
        )
        .run(id, username, username, `owner_${id}`);
      f.advance(1_000);
      publishApplications(f.ctx);
    };
    addPending('u_p1', 'applicant1');
    addPending('u_p2', 'applicant2');
    addPending('u_p3', 'applicant3');
    expect(f.wakes).toHaveLength(0);

    const first = await f.readSignals();
    expect(first.signals).toHaveLength(1);
    expect(first.signals[0]).toMatchObject({
      object_key: 'team:join_requests',
      signal_type: 'team.join_requests',
      wake_policy: 'piggyback',
      pending_count: 3,
      coalesced_changes: 3,
    });
    const v1 = first.signals[0]!.signal_version;
    await f.ackSignals([{ object_key: 'team:join_requests', signal_version: v1 }]);

    // Duplicate publishApplications with unchanged pending set is a no-op.
    f.advance(1_000);
    publishApplications(f.ctx);
    expect((await f.readSignals()).signals).toHaveLength(0);

    // Applicant swap (u_p1 approved + u_p4 applies -> count still 3, fingerprint changed) bumps version!
    f.db.prepare("UPDATE users SET membership_status='active' WHERE id='u_p1'").run();
    addPending('u_p4', 'applicant4');
    const swapped = await f.readSignals();
    expect(swapped.signals).toHaveLength(1);
    expect(swapped.signals[0]!.signal_version).toBeGreaterThan(v1);

    // Another admin handles all remaining pending requests -> auto-resolved silently!
    f.db.prepare("UPDATE users SET membership_status='active' WHERE membership_status='pending'").run();
    f.advance(1_000);
    publishApplications(f.ctx);
    const resolved = await f.readSignals();
    expect(resolved.signals).toHaveLength(0);
    expect(resolved.resolved_object_keys).toContain('team:join_requests');

    // New pending request arrives, then owner loses admin role -> row purged + revoked_object_keys returned.
    addPending('u_p5', 'applicant5');
    expect((await f.readSignals()).signals).toHaveLength(1);
    f.db.prepare("UPDATE users SET is_company_admin=0 WHERE id='u1'").run();
    const afterDemote = await f.readSignals();
    expect(afterDemote.signals).toHaveLength(0);
    expect(afterDemote.revoked_object_keys).toContain('team:join_requests');
    expect(f.db.prepare("SELECT 1 FROM pa_product_signals WHERE object_key='team:join_requests'").get()).toBeUndefined();
  });

  it('rejects out-of-order node events, preserves monotonic acks, and cleans up on suspend', async () => {
    const f = createFixture();
    f.insertTask('g1', 't1', { title: '交稿', status: 'doing' });
    const t0 = f.now();
    f.setNodeStatus('n_worker', 'offline', { observedAtMs: t0 + 10_000 });
    // Late out-of-order online event from earlier timestamp must NOT resolve current offline episode.
    f.service.productSignals.recordNodeStatus('o1', 'n_worker', 'online', { observedAtMs: t0 + 5_000 });
    f.advance(6 * 60_000);
    const read = await f.readSignals();
    expect(read.signals).toHaveLength(1);

    // Out-of-order ack with lower version cannot roll back acked_version.
    const ver = read.signals[0]!.signal_version;
    await f.ackSignals([{ object_key: 'node:n_worker', signal_version: ver }]);
    await f.ackSignals([{ object_key: 'node:n_worker', signal_version: 1 }]);
    expect((await f.readSignals()).signals).toHaveLength(0);

    // Eager revokeAdminForUser via real changeMember(..., 'suspend') deletes team:join_requests immediately.
    f.db.prepare("UPDATE users SET password_hash='test-hash' WHERE id='u1'").run();
    f.db.prepare("INSERT INTO users(id,username,display_name,owner_id,password_hash,membership_status,is_company_admin,created_at) VALUES('u_admin2','admin2','Admin2','o2','test-hash','active',1,datetime('now'))").run();
    f.db.prepare("INSERT INTO users(id,username,display_name,owner_id,password_hash,membership_status,is_company_admin,created_at) VALUES('u_p9','p9','P9','o9','test-hash','pending',0,datetime('now'))").run();
    f.advance(1_000);
    publishApplications(f.ctx);
    expect(f.db.prepare("SELECT 1 FROM pa_product_signals WHERE object_key='team:join_requests'").get()).toBeDefined();
    await changeMember(f.ctx, 'u_admin2', 'u1', 'suspend');
    expect(f.db.prepare("SELECT 1 FROM pa_product_signals WHERE object_key='team:join_requests'").get()).toBeUndefined();
  });

  it('prevents heartbeat wake storms, preserves offline PA wake, resolves offline revoke, and cascades on PA delete', async () => {
    const f = createFixture();
    f.insertTask('g1', 't1', { title: '交稿1', status: 'doing' });
    // PA node offline at t0: wake returns false -> notified_version stays 0.
    f.setPaOnline(false);
    f.setNodeStatus('n_worker', 'offline');
    expect(f.wakes).toHaveLength(0);
    const rowOffline = f.db.prepare("SELECT notified_version FROM pa_product_signals WHERE object_key='node:n_worker'").get() as { notified_version: number };
    expect(rowOffline.notified_version).toBe(0);

    // PA reconnects inside 5m grace -> retryObservations sends 1 wake and marks notified_version=1.
    f.setPaOnline(true);
    f.advance(60_000);
    f.service.retryObservations(f.principal);
    expect(f.wakes).toHaveLength(1);
    // Subsequent heartbeat before eligible_at does NOT spam wakes.
    f.service.retryObservations(f.principal);
    expect(f.wakes).toHaveLength(1);

    // Past 5m grace -> read + ack ep-1. Then task mutation on still-offline node bumps v2 without heartbeat storm!
    f.advance(5 * 60_000);
    const first = await f.readSignals();
    expect(first.signals).toHaveLength(1);
    await f.ackSignals([{ object_key: 'node:n_worker', signal_version: first.signals[0]!.signal_version }]);
    const binding = f.db.prepare('SELECT * FROM personal_agent_bindings LIMIT 1').get() as Record<string, unknown>;
    f.insertTask('g1', 't2', { title: '交稿2', status: 'doing' });
    f.service.productSignals.onTasksChanged(['a_worker']);
    expect(f.service.productSignals.hasPendingUrgentWake(binding)).toBe(false);
    // v2 is still available for piggyback reads, downgraded to wake_policy='piggyback' since ep-1 was already acked!
    const v2Read = await f.readSignals();
    expect(v2Read.signals).toHaveLength(1);
    expect(v2Read.signals[0]!.wake_policy).toBe('piggyback');

    // Revoking an already-offline node resolves open signal immediately, and resolved key is echoed only once.
    // First verify G4-R2-W1: a late out-of-order ack from ep-1 after online -> ep-2 cannot suppress ep-2's urgent wake!
    f.advance(1_000);
    f.setNodeStatus('n_worker', 'online');
    f.advance(1_000);
    f.setNodeStatus('n_worker', 'offline');
    await f.ackSignals([{ object_key: 'node:n_worker', signal_version: first.signals[0]!.signal_version }]);
    f.advance(6 * 60_000);
    expect(f.service.productSignals.hasPendingUrgentWake(binding)).toBe(true);
    // S4: After markNotified, immediate heartbeat polls within 5 minutes are throttled; after 5 minutes it re-enables.
    const dueKeys = f.service.productSignals.pendingUrgentWakeKeys(binding);
    expect(dueKeys).toHaveLength(1);
    f.service.productSignals.markNotified(binding, dueKeys);
    expect(f.service.productSignals.hasPendingUrgentWake(binding)).toBe(false);
    f.advance(5 * 60_000 + 1_000);
    expect(f.service.productSignals.hasPendingUrgentWake(binding)).toBe(true);

    f.db.prepare("UPDATE nodes SET revoked_at=datetime('now') WHERE node_id='n_worker'").run();
    f.service.productSignals.recordNodeRevoked('n_worker');
    expect(f.service.productSignals.hasPendingUrgentWake(binding)).toBe(false);
    expect((await f.readSignals()).resolved_object_keys).toContain('node:n_worker');
    expect((await f.readSignals()).resolved_object_keys).toEqual([]);

    // ON DELETE CASCADE cleans pa_product_signals when PA binding is removed (without touching pa_product_signals directly).
    for (const tbl of ['pa_policies', 'pa_source_events', 'pa_source_reads', 'pa_contact_rules', 'pa_incidents', 'pa_outbound_deliveries', 'pa_contact_violations']) {
      try { f.db.prepare(`DELETE FROM ${tbl} WHERE binding_id=?`).run(binding.binding_id); } catch { /* optional table */ }
    }
    f.db.prepare('DELETE FROM personal_agent_bindings WHERE binding_id=?').run(binding.binding_id);
    expect(f.db.prepare('SELECT count(*) AS c FROM pa_product_signals').get()).toEqual({ c: 0 });
  });
});
