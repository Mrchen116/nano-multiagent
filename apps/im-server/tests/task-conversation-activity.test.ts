import { describe, expect, it, vi } from 'vitest';
import { fixture } from './control-fixture.js';
import { Messaging } from '../src/messaging.js';
import { TaskGraphService } from '../src/task-graphs.js';

const u1 = { kind: 'user' as const, id: 'u1' };
const u2 = { kind: 'user' as const, id: 'u2' };

function setup() {
  const { db, ctx } = fixture();
  ctx.gateway.broadcast = vi.fn();
  ctx.gateway.groupReply = vi.fn();
  ctx.messaging = new Messaging(ctx);
  // Make chat a public group with both u1 and u2, and add a second group chatB plus a direct agent chat & personal chat.
  db.prepare("UPDATE conversations SET visibility='public' WHERE id='chat'").run();
  db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
  db.prepare(
    "INSERT INTO conversations(id,title,type,owner_id,creator_id,visibility,space_id,created_at) VALUES('chatB','Team B','group','o1','u1','private','company:default','2026-01-01T00:00:00Z')",
  ).run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chatB','u1'),('chatB','u2')").run();
  db.prepare("UPDATE users SET personal_space_enabled=1 WHERE id='u1'").run();
  db.prepare(
    "INSERT INTO conversations(id,title,type,owner_id,creator_id,visibility,space_id,created_at) VALUES('paChat','My PA','direct','o1','u1','private','personal:o1','2026-01-01T00:00:00Z')",
  ).run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('paChat','u1'),('paChat','a1')").run();
  db.prepare(
    "INSERT INTO conversations(id,title,type,owner_id,creator_id,visibility,space_id,created_at) VALUES('agentDm','Agent DM','direct','o1','u1','private','company:default','2026-01-01T00:00:00Z')",
  ).run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('agentDm','u1'),('agentDm','a1')").run();
  db.prepare(
    "INSERT INTO conversations(id,title,type,owner_id,creator_id,visibility,space_id,created_at) VALUES('humanDm','Human DM','direct','o1','u1','private','company:default','2026-01-01T00:00:00Z')",
  ).run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('humanDm','u1'),('humanDm','u2')").run();
  return { db, ctx, service: new TaskGraphService(db, ctx.messaging) };
}

describe('conversation task-activity aggregation', () => {
  it('unions owned graph nodes (including global edits) with cross-chat edited nodes, deduplicates with freshest updated_at, and filters revoked cross-chat sources', () => {
    const { db, service } = setup();

    // Create a multi-node goal in chat and add a child from global /tasks (no conversation_id on apply -> not in task_node_chat_activity).
    const goal = service.execute(u1, 'create', {
      conversation_id: 'chat',
      title: 'Launch v2',
      mode: 'dag',
      status: 'doing',
      request_key: 'create-goal',
    });
    service.execute(u1, 'apply', {
      graph_id: goal.graph_id,
      base_revision: 1,
      request_key: 'add-child-global',
      change_note: '',
      operations: [
        { op: 'add_task', client_ref: 'c1', container_id: 'n1', title: 'Write release notes', status: 'todo', assignee: { type: 'user', id: 'u2' } },
      ],
    });

    // Simulate an older activity timestamp on n1 while n1 has a fresher node.updated_at.
    db.prepare(
      "UPDATE task_node_chat_activity SET updated_at='2020-01-01T00:00:00.000Z' WHERE graph_id=? AND node_id='n1' AND conversation_id='chat'",
    ).run(goal.graph_id);

    // Edit the child from chatB with conversation_id='chatB' -> records cross-chat activity in chatB and sets last_chat_id='chatB'.
    service.execute(u1, 'apply', {
      graph_id: goal.graph_id,
      base_revision: 2,
      conversation_id: 'chatB',
      request_key: 'cross-edit',
      change_note: '',
      operations: [{ op: 'update_task', node_id: 'n2', patch: { status: 'in_review' } }],
    });

    const chatRes = service.execute(u1, 'activity', { conversation_id: 'chat' });
    expect(chatRes.items.map((i: any) => i.node_id).sort()).toEqual(['n1', 'n2']);
    const n1Item = chatRes.items.find((i: any) => i.node_id === 'n1');
    const n2Item = chatRes.items.find((i: any) => i.node_id === 'n2');
    expect(n1Item.updated_at > '2020-01-01T00:00:00.000Z').toBe(true);
    expect(n1Item.is_goal_graph).toBe(true);
    expect(n1Item.child_count).toBe(1);
    expect(n1Item.is_cross_chat).toBe(false);
    expect(n2Item.is_cross_chat).toBe(false);
    expect(n2Item.is_for_me).toBe(true); // u1 created n2 and owns root

    // In chatB, u2 can see the cross-chat edited node n2 (and u2 is assignee of in_review -> is_for_me=true).
    const chatBResU2 = service.execute(u2, 'activity', { conversation_id: 'chatB' });
    expect(chatBResU2.items).toHaveLength(1);
    expect(chatBResU2.items[0]).toMatchObject({
      graph_id: goal.graph_id,
      node_id: 'n2',
      is_cross_chat: true,
      is_for_me: true,
    });

    // Tighten source chat to private and remove u2 -> chatB must not leak n2 to u2!
    db.prepare("UPDATE conversations SET visibility='private' WHERE id='chat'").run();
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='u2'").run();
    const chatBAfterRevoke = service.execute(u2, 'activity', { conversation_id: 'chatB' });
    expect(chatBAfterRevoke.items).toEqual([]);
  });

  it('computes is_for_me strictly by owning conversation, preserves multi-node roots, includes assignee on in_review, and prevents root field leakage onto children', () => {
    const { service } = setup();

    // Multi-node goal in group chat created by u2, root proposed_for_user_id=u2, child n2 assigned to u1 (in_review), child n3 waiting asked u1, child n4 assigned to u2 (doing).
    const goal = service.execute(u2, 'create', {
      conversation_id: 'chat',
      title: 'Team Goal',
      description: 'Propose team goal scope and follow-up plan',
      mode: 'dag',
      status: 'proposed',
      proposed_for_user_id: 'u2',
      request_key: 'team-goal',
    });
    service.execute(u2, 'apply', {
      graph_id: goal.graph_id,
      base_revision: 1,
      conversation_id: 'chat',
      request_key: 'team-children',
      change_note: '',
      operations: [
        { op: 'add_task', client_ref: 'c1', container_id: 'n1', title: 'Assigned in_review', status: 'in_review', assignee: { type: 'user', id: 'u1' } },
        { op: 'add_task', client_ref: 'c2', container_id: 'n1', title: 'Waiting asked u1', status: 'waiting', wait: { reason: 'Confirm spec', asked_user_id: 'u1' }, assignee: { type: 'user', id: 'u2' } },
        { op: 'add_task', client_ref: 'c3', container_id: 'n1', title: 'Other doing', status: 'doing', assignee: { type: 'user', id: 'u2' } },
      ],
    });
    // Cross-edit n4 (u2's team task) from u1's PA chat -> must NOT become is_for_me=true for u1!
    service.execute(u1, 'apply', {
      graph_id: goal.graph_id,
      base_revision: 2,
      conversation_id: 'paChat',
      request_key: 'cross-pa-edit',
      change_note: '',
      operations: [{ op: 'update_task', node_id: 'n4', patch: { description: 'Noted in PA' } }],
    });

    const groupItemsU1 = service.execute(u1, 'activity', { conversation_id: 'chat' }).items;
    const byId = Object.fromEntries(groupItemsU1.map((i: any) => [i.node_id, i]));
    // Multi-node root is NOT hidden and is_for_me=true because child n2 is assigned to u1.
    expect(byId.n1.is_for_me).toBe(true);
    // Child n2 assigned to u1 in in_review -> is_for_me=true, and does NOT inherit root's proposed_for_user_id='u2'.
    expect(byId.n2.is_for_me).toBe(true);
    expect(byId.n2.proposed_for_user_id).toBeNull();
    // Child n3 waiting asked u1 -> is_for_me=true.
    expect(byId.n3.is_for_me).toBe(true);
    // Child n4 owned by u2 in team group -> is_for_me=false for u1.
    expect(byId.n4.is_for_me).toBe(false);

    // In PA chat, cross-edited n4 belongs to team group 'chat', so is_for_me stays false for u1!
    const paItemsU1 = service.execute(u1, 'activity', { conversation_id: 'paChat' }).items;
    const paN4 = paItemsU1.find((i: any) => i.node_id === 'n4');
    expect(paN4).toMatchObject({ is_cross_chat: true, is_for_me: false });

    // Direct 1-on-1 Agent DM & PA personal space owned tasks are always is_for_me=true for u1.
    service.execute(u1, 'create', {
      conversation_id: 'agentDm',
      title: 'Agent DM Task',
      status: 'doing',
      assignee: { type: 'agent', id: 'a' },
      request_key: 'dm-task',
    });
    const dmItems = service.execute(u1, 'activity', { conversation_id: 'agentDm' }).items;
    expect(dmItems).toHaveLength(1);
    expect(dmItems[0]).toMatchObject({ title: 'Agent DM Task', is_for_me: true, is_cross_chat: false });
  });

  it('prevents root.wait leakage onto children, keeps human DM scoped to real relevance, and covers proposed fallback plus paused/backlog/done/closed is_for_me', () => {
    const { service } = setup();

    // Waiting root with a non-waiting child -> child must NOT inherit root.wait.
    const waitGoal = service.execute(u2, 'create', {
      conversation_id: 'chat',
      title: 'Waiting Root',
      mode: 'dag',
      status: 'waiting',
      wait: { reason: 'Root waiting on vendor', asked_user_id: 'u1' },
      request_key: 'wait-root',
    });
    service.execute(u2, 'apply', {
      graph_id: waitGoal.graph_id,
      base_revision: 1,
      conversation_id: 'chat',
      request_key: 'wait-child',
      change_note: '',
      operations: [
        { op: 'add_task', client_ref: 'c1', container_id: 'n1', title: 'Regular child', status: 'todo', assignee: { type: 'user', id: 'u2' } },
      ],
    });
    const waitItems = service.execute(u1, 'activity', { conversation_id: 'chat' }).items;
    const waitChild = waitItems.find((i: any) => i.graph_id === waitGoal.graph_id && i.node_id === 'n2');
    expect(waitChild.wait ?? null).toBeNull();
    expect(waitChild.is_for_me).toBe(false);

    // Human-to-human 1-on-1 DM is NOT treated as own private/agent direct: u2's task is is_for_me=false for u1.
    service.execute(u2, 'create', {
      conversation_id: 'humanDm',
      title: 'Peer solo task',
      status: 'doing',
      assignee: { type: 'user', id: 'u2' },
      request_key: 'human-dm-u2',
    });
    // Proposed without proposed_for_user_id falls back to assignee/creator/root-owner.
    service.execute(u2, 'create', {
      conversation_id: 'humanDm',
      title: 'Peer proposed for u2',
      description: 'Propose review by peer only',
      status: 'proposed',
      assignee: { type: 'user', id: 'u2' },
      request_key: 'human-dm-proposed-u2',
    });
    service.execute(u2, 'create', {
      conversation_id: 'humanDm',
      title: 'Proposed assigned to u1',
      description: 'Propose review by u1',
      status: 'proposed',
      assignee: { type: 'user', id: 'u1' },
      request_key: 'human-dm-proposed-u1',
    });
    // Inactive / terminal statuses: paused/backlog/done/closed created or assigned to u1 vs u2.
    service.execute(u1, 'create', { conversation_id: 'humanDm', title: 'My paused', status: 'paused', request_key: 'st-paused-u1' });
    service.execute(u2, 'create', { conversation_id: 'humanDm', title: 'Peer paused', status: 'paused', assignee: { type: 'user', id: 'u2' }, request_key: 'st-paused-u2' });
    service.execute(u1, 'create', { conversation_id: 'humanDm', title: 'My backlog', status: 'backlog', request_key: 'st-backlog-u1' });
    service.execute(u2, 'create', { conversation_id: 'humanDm', title: 'Peer backlog', status: 'backlog', assignee: { type: 'user', id: 'u2' }, request_key: 'st-backlog-u2' });
    service.execute(u1, 'create', { conversation_id: 'humanDm', title: 'My done', status: 'done', request_key: 'st-done-u1' });
    service.execute(u2, 'create', { conversation_id: 'humanDm', title: 'Peer closed', status: 'closed', assignee: { type: 'user', id: 'u2' }, request_key: 'st-closed-u2' });

    const humanDmItems = service.execute(u1, 'activity', { conversation_id: 'humanDm' }).items;
    const byTitle = Object.fromEntries(humanDmItems.map((i: any) => [i.title, i]));
    expect(byTitle['Peer solo task'].is_for_me).toBe(false);
    expect(byTitle['Peer proposed for u2'].is_for_me).toBe(false);
    expect(byTitle['Proposed assigned to u1'].is_for_me).toBe(true);
    expect(byTitle['My paused'].is_for_me).toBe(true);
    expect(byTitle['Peer paused'].is_for_me).toBe(false);
    expect(byTitle['My backlog'].is_for_me).toBe(true);
    expect(byTitle['Peer backlog'].is_for_me).toBe(false);
    expect(byTitle['My done'].is_for_me).toBe(true);
    expect(byTitle['Peer closed'].is_for_me).toBe(false);
  });

  it('retains active statuses ahead of inactive/terminal statuses when capping at 500 items', () => {
    const { db, service } = setup();
    const g = service.execute(u1, 'create', {
      conversation_id: 'chat',
      title: 'Bulk Graph',
      mode: 'dag',
      status: 'doing',
      request_key: 'bulk-root',
    });
    const row = db.prepare('SELECT document_json FROM task_graphs WHERE graph_id=?').get(g.graph_id) as { document_json: string };
    const doc = JSON.parse(row.document_json);
    // Make root older active task, add 4 more older active tasks, and 502 newer done tasks.
    doc.nodes[0].updated_at = '2025-01-01T00:00:00.000Z';
    for (let i = 2; i <= 5; i++) {
      doc.nodes.push({
        ...doc.nodes[0],
        id: `n${i}`,
        container_id: 'n1',
        title: `Active ${i}`,
        status: 'todo',
        updated_at: `2025-01-01T00:00:0${i}.000Z`,
      });
    }
    for (let i = 6; i <= 507; i++) {
      doc.nodes.push({
        ...doc.nodes[0],
        id: `n${i}`,
        container_id: 'n1',
        title: `Done ${i}`,
        status: 'done',
        updated_at: `2026-06-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
      });
    }
    db.prepare('UPDATE task_graphs SET document_json=? WHERE graph_id=?').run(JSON.stringify(doc), g.graph_id);

    const res = service.execute(u1, 'activity', { conversation_id: 'chat' });
    expect(res.items).toHaveLength(500);
    const activeCount = res.items.filter((i: any) => ['proposed', 'doing', 'waiting', 'in_review', 'todo'].includes(i.status)).length;
    expect(activeCount).toBe(5);
  });
});
