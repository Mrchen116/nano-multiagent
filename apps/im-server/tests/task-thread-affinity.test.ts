import { describe, expect, it, vi } from 'vitest';
import { fixture } from './control-fixture.js';
import { personalFixture } from './personal-fixture.js';
import { TaskGraphService } from '../src/task-graphs.js';
import { Messaging } from '../src/messaging.js';
import { one, all } from '../src/context.js';

const human = { kind: 'user' as const, id: 'u1' };
const agent = { kind: 'agent' as const, id: 'a', node_id: 'n' };

function setup() {
  const { db, ctx } = fixture();
  ctx.gateway.broadcast = vi.fn();
  ctx.messaging = new Messaging(ctx);
  const service = new TaskGraphService(db, ctx.messaging);
  return { db, ctx, service };
}

function insertMessage(
  db: any,
  {
    id,
    conversation_id = 'chat',
    sender_user_id = 'u1',
    sender_type = 'user',
    content = 'Hello thread',
    thread_root_id = null,
    delivery_status = 'sent',
  }: {
    id: string;
    conversation_id?: string;
    sender_user_id?: string;
    sender_type?: string;
    content?: string;
    thread_root_id?: string | null;
    delivery_status?: string;
  },
) {
  db.prepare(
    `INSERT INTO messages(id, conversation_id, sender_user_id, sender_type, content, thread_root_id, delivery_status, created_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, conversation_id, sender_user_id, sender_type, content, thread_root_id, delivery_status, '2026-12-06T00:00:00.000Z');
}

describe('task graph lightweight thread affinity', () => {
  it('persists live thread_root_id across reads/snapshots/feedback and posts notices into that thread without polluting main preview', () => {
    const { db, service } = setup();
    insertMessage(db, { id: 'msg_root_1', content: 'Main topic root' });
    db.prepare("UPDATE conversations SET last_message_preview='Main topic root', last_message_at='2026-12-06T00:00:00.000Z' WHERE id='chat'").run();

    const created = service.execute(human, 'create', {
      conversation_id: 'chat',
      thread_root_id: 'msg_root_1',
      title: 'Investigate thread issue',
      status: 'doing',
      assignee: { type: 'agent', id: 'a' },
      request_key: 'create-thread-task',
    });
    expect(created).toMatchObject({
      conversation_id: 'chat',
      thread_root_id: 'msg_root_1',
    });

    // Stored in document_json (schema_version 2)
    const row = one(db, 'SELECT document_json FROM task_graphs WHERE graph_id=?', created.graph_id)!;
    expect(JSON.parse(String(row.document_json)).thread_root_id).toBe('msg_root_1');

    // System notice for creation landed inside msg_root_1 and did NOT overwrite main preview
    const noticesAfterCreate = all(db, "SELECT * FROM messages WHERE sender_type='system'");
    expect(noticesAfterCreate).toHaveLength(1);
    expect(noticesAfterCreate[0].thread_root_id).toBe('msg_root_1');
    const conv = one(db, "SELECT last_message_preview FROM conversations WHERE id='chat'")!;
    expect(conv.last_message_preview).toBe('Main topic root');

    // get(view="all"), get(view="scope"), list, focus, batchNodes, executionSnapshot all return thread_root_id
    expect(service.execute(human, 'get', { graph_id: created.graph_id, view: 'all' }).thread_root_id).toBe('msg_root_1');
    expect(service.execute(human, 'get', { graph_id: created.graph_id, view: 'scope' }).thread_root_id).toBe('msg_root_1');
    expect(service.execute(human, 'list', { conversation_id: 'chat' }).items[0].thread_root_id).toBe('msg_root_1');
    expect(service.execute(human, 'focus', { scope: 'all', conversation_id: 'chat' }).active[0].thread_root_id).toBe('msg_root_1');
    expect(service.execute(human, 'nodes', { refs: `${created.graph_id}:n1` }).items[0].thread_root_id).toBe('msg_root_1');
    expect(service.executionSnapshot(agent, 'chat').items[0].thread_root_id).toBe('msg_root_1');

    // apply feedback and notice carry thread_root_id and land in the thread
    const applied = service.execute(agent, 'apply', {
      graph_id: created.graph_id,
      base_revision: 1,
      request_key: 'apply-review',
      change_note: 'Ready for review',
      operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'in_review', result: 'Done' } }],
    });
    expect(applied.thread_root_id).toBe('msg_root_1');
    expect(applied.feedback).toMatchObject({
      conversation_id: 'chat',
      thread_root_id: 'msg_root_1',
    });
    const noticesAfterApply = all(db, "SELECT * FROM messages WHERE sender_type='system' ORDER BY rowid");
    expect(noticesAfterApply).toHaveLength(2);
    expect(noticesAfterApply[1].thread_root_id).toBe('msg_root_1');

    // pauseExecution notice also lands in the thread
    service.execute(human, 'apply', {
      graph_id: created.graph_id,
      base_revision: 2,
      request_key: 'reopen-doing',
      change_note: 'Continue',
      operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'doing' } }],
    });
    const paused = service.pauseExecution(agent, 'chat', 'u1');
    expect(paused.paused).toBe(1);
    const noticesAfterPause = all(db, "SELECT * FROM messages WHERE sender_type='system' ORDER BY rowid");
    expect(noticesAfterPause.at(-1)!.thread_root_id).toBe('msg_root_1');
  });

  it('rejects invalid, cross-conversation, reply-message, and external thread_root_id on create and prepareWaits', async () => {
    const { db, service } = setup();
    db.prepare("INSERT INTO conversations(id, type, title, created_at) VALUES('other_chat', 'group', 'Other', '2026-12-06T00:00:00.000Z')").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id, user_id) VALUES('other_chat', 'u1')").run();
    insertMessage(db, { id: 'msg_other', conversation_id: 'other_chat', content: 'Other root' });
    insertMessage(db, { id: 'msg_root', conversation_id: 'chat', content: 'Valid root' });
    insertMessage(db, { id: 'msg_reply', conversation_id: 'chat', thread_root_id: 'msg_root', content: 'Reply' });
    insertMessage(db, { id: 'msg_sys', conversation_id: 'chat', sender_type: 'system', content: 'System root' });

    for (const bad of ['missing_msg', 'msg_other', 'msg_reply', 'msg_sys', '   ']) {
      expect(() =>
        service.execute(human, 'create', {
          conversation_id: 'chat',
          thread_root_id: bad,
          title: 'Bad thread',
          request_key: `bad-${bad}`,
        }),
      ).toThrow();
    }

    // prepareWaits validates thread_root_id before scheduling waits
    await expect(
      service.prepareWaits(human, 'create', {
        conversation_id: 'chat',
        thread_root_id: 'msg_reply',
        title: 'Bad wait',
        status: 'waiting',
        wait: { reason: 'Check later' },
        request_key: 'bad-wait',
      }),
    ).rejects.toThrow();

    await expect(
      service.prepareWaits(human, 'create', {
        conversation_id: 'chat',
        thread_root_id: 'msg_root',
        title: 'Good wait',
        status: 'waiting',
        wait: { reason: 'Check later' },
        request_key: 'good-wait',
      }),
    ).resolves.toBeDefined();

    // External conversation rejects thread_root_id
    db.prepare("INSERT INTO conversations(id, type, title, external_source, external_chat_id, created_at) VALUES('ext_chat', 'direct', 'Ext', 'feishu', 'oc_1', '2026-12-06T00:00:00.000Z')").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id, user_id) VALUES('ext_chat', 'u1')").run();
    insertMessage(db, { id: 'msg_ext_root', conversation_id: 'ext_chat', content: 'External root' });
    expect(() =>
      service.execute(human, 'create', {
        conversation_id: 'ext_chat',
        thread_root_id: 'msg_ext_root',
        title: 'External thread task',
        request_key: 'ext-thread',
      }),
    ).toThrow('external chats');
  });

  it('delivers group thread task notices to attention agents without forcing addressed_to_agent=true and syncs thread_root_message_id', () => {
    const { db, ctx, service } = setup();
    // Ensure chat is a group and agent 'a' has NOT followed or participated in msg_group_root
    db.prepare("UPDATE conversations SET type='group' WHERE id='chat'").run();
    insertMessage(db, { id: 'msg_group_root', conversation_id: 'chat', content: 'Group discussion root' });

    const created = service.execute(human, 'create', {
      conversation_id: 'chat',
      thread_root_id: 'msg_group_root',
      title: 'Group thread task',
      status: 'doing',
      assignee: { type: 'agent', id: 'a' },
      request_key: 'group-thread-create',
    });

    // Update task by human without mentioning agent 'a' directly in user text, only task attention_actor_ids
    service.execute(human, 'apply', {
      graph_id: created.graph_id,
      base_revision: 1,
      request_key: 'group-thread-update',
      change_note: 'Clarified scope',
      operations: [{ op: 'update_task', node_id: 'n1', patch: { description: 'Updated detail' } }],
    });

    // Also create an unassigned task in the same thread after agent 'a' follows the thread:
    // the system notice must still have thread_root_message_id and MUST NOT force addressed_to_agent=true.
    const agentUserId = one(db, "SELECT id FROM users WHERE username='agent:a'")!.id;
    db.prepare(
      "INSERT OR IGNORE INTO thread_follows(conversation_id, root_message_id, user_id, followed_at) VALUES('chat', 'msg_group_root', ?, '2026-12-06T00:00:00.000Z')",
    ).run(agentUserId);
    service.execute(human, 'create', {
      conversation_id: 'chat',
      thread_root_id: 'msg_group_root',
      title: 'Unassigned group thread task',
      status: 'todo',
      request_key: 'group-thread-unassigned',
    });

    // Agent 'a' receives relays for the assigned thread task notices (even before following)
    // AND the unassigned thread task notice does NOT force addressed_to_agent=true.
    const relays = all(db, 'SELECT * FROM relay_tasks ORDER BY rowid')
      .map(r => JSON.parse(String(r.payload_json)))
      .filter(p => p.agent_id === 'a');
    expect(relays).toHaveLength(3);
    for (const relay of relays) {
      expect(relay.metadata.thread_root_message_id).toBe('msg_group_root');
    }
    expect(relays[2].metadata.addressed_to_agent).toBe(false);

    expect(relays.map(r=>r.metadata.addressed_to_agent)).toEqual([true,true,false]);
    // All deliveries are revalidated by original ID, without repeating the chat body.
    const synced = ctx.messaging.syncTaskContext('a', 0, undefined, 32);
    expect(synced.items.map((item:any)=>item.message_id)).toEqual(relays.map(r=>r.message.id));
    expect(synced.items.every((item:any)=>item.allowed && !item.input)).toBe(true);
  });

  it('degrades gracefully to main timeline when associated thread root is deleted', () => {
    const { db, service } = setup();
    insertMessage(db, { id: 'msg_ephemeral', conversation_id: 'chat', content: 'Soon deleted' });

    const created = service.execute(human, 'create', {
      conversation_id: 'chat',
      thread_root_id: 'msg_ephemeral',
      title: 'Ephemeral thread task',
      status: 'doing',
      assignee: { type: 'agent', id: 'a' },
      request_key: 'ephemeral-create',
    });
    expect(created.thread_root_id).toBe('msg_ephemeral');

    // Mark the thread root discarded (and later delete after clearing replies) to test stale degradation
    db.prepare("UPDATE messages SET delivery_status='discarded' WHERE id=?").run('msg_ephemeral');

    // All read surfaces project thread_root_id as null
    expect(service.execute(human, 'get', { graph_id: created.graph_id, view: 'all' }).thread_root_id).toBeNull();
    expect(service.execute(human, 'get', { graph_id: created.graph_id, view: 'scope' }).thread_root_id).toBeNull();
    expect(service.execute(human, 'list', { conversation_id: 'chat' }).items[0].thread_root_id).toBeNull();
    expect(service.execute(human, 'focus', { scope: 'all', conversation_id: 'chat' }).active[0].thread_root_id).toBeNull();
    expect(service.execute(human, 'nodes', { refs: `${created.graph_id}:n1` }).items[0].thread_root_id).toBeNull();
    expect(service.executionSnapshot(agent, 'chat').items[0].thread_root_id).toBeNull();

    // Also delete the replies + root completely and confirm subsequent apply/feedback degrade cleanly to main timeline
    db.prepare('DELETE FROM messages WHERE thread_root_id=?').run('msg_ephemeral');
    db.prepare('DELETE FROM messages WHERE id=?').run('msg_ephemeral');

    // Subsequent apply & feedback succeed and notice lands on main timeline (thread_root_id IS NULL)
    const applied = service.execute(agent, 'apply', {
      graph_id: created.graph_id,
      base_revision: 1,
      request_key: 'ephemeral-apply',
      change_note: 'Finished anyway',
      operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'in_review', result: 'Delivered' } }],
    });
    expect(applied.thread_root_id).toBeNull();
    expect(applied.feedback.thread_root_id ?? null).toBeNull();
    const lastNotice = all(db, "SELECT * FROM messages WHERE sender_type='system' ORDER BY rowid").at(-1)!;
    expect(lastNotice.thread_root_id).toBeNull();
  });

  it('preserves and validates thread_root_id through PA shared-group approval (prepareChecked -> review -> commitChecked -> executeDelegated)', async () => {
    const { db, ctx, service, principal, args } = personalFixture();
    ctx.gateway.tasks = new TaskGraphService(db, ctx.messaging);
    db.prepare("UPDATE conversations SET type='group' WHERE id='peer'").run();
    db.prepare("UPDATE agent_profiles SET collaboration_scope='team' WHERE agent_id='a'").run();
    db.prepare("INSERT OR REPLACE INTO pa_binding_scopes(binding_id,collaboration_scope) VALUES('binding','team')").run();
    insertMessage(db, { id: 'peer_root_1', conversation_id: 'peer', sender_user_id: 'u2', content: 'Peer thread root' });
    insertMessage(db, { id: 'chat_other_root', conversation_id: 'chat', sender_user_id: 'u1', content: 'Owner DM root' });

    // 1. Valid thread_root_id in shared group passes approval and persists thread_root_id + thread-scoped notice.
    const proposal = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'pa-shared-thread-create',
      task: {
        action: 'create',
        arguments: {
          conversation_id: 'peer',
          thread_root_id: 'peer_root_1',
          title: 'Shared group thread task',
          status: 'todo',
          request_key: 'pa-shared-thread-create',
        },
      },
    });
    expect(proposal.state).toBe('prepared');
    const verdict = service.actions.review(principal, {
      ...args,
      proposal_ref: proposal.proposal_ref,
      payload_digest: proposal.payload_digest,
      evidence_digest: proposal.evidence_digest,
      verdict: { decision: 'allow', reason: 'Owner approved shared thread task creation' },
    });
    const committed = await service.actions.commitChecked(principal, {
      ...args,
      proposal_ref: proposal.proposal_ref,
      verdict_ref: verdict.verdict_ref,
    });
    expect(committed).toMatchObject({
      state: 'confirmed',
      result: expect.objectContaining({
        conversation_id: 'peer',
        thread_root_id: 'peer_root_1',
      }),
    });
    const peerNotices = all(db, "SELECT * FROM messages WHERE conversation_id='peer' AND sender_type='system'");
    expect(peerNotices).toHaveLength(1);
    expect(peerNotices[0].thread_root_id).toBe('peer_root_1');

    // 2. Cross-conversation thread_root_id is rejected on the delegated PA path without creating a graph.
    const badProposal = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'pa-shared-bad-thread',
      task: {
        action: 'create',
        arguments: {
          conversation_id: 'peer',
          thread_root_id: 'chat_other_root',
          title: 'Bad cross-chat thread task',
          status: 'todo',
          request_key: 'pa-shared-bad-thread',
        },
      },
    });
    const badVerdict = service.actions.review(principal, {
      ...args,
      proposal_ref: badProposal.proposal_ref,
      payload_digest: badProposal.payload_digest,
      evidence_digest: badProposal.evidence_digest,
      verdict: { decision: 'allow', reason: 'Allow to verify server thread validation' },
    });
    await expect(
      service.actions.commitChecked(principal, {
        ...args,
        proposal_ref: badProposal.proposal_ref,
        verdict_ref: badVerdict.verdict_ref,
      }),
    ).rejects.toThrow('thread_root_id');
    expect(all(db, "SELECT * FROM task_graphs WHERE conversation_id='peer'")).toHaveLength(1);
  });
});

it('delivers a Task to an owner-following PA as observer until explicitly mentioned, then treats further changes as background',()=>{
  const {db,ctx,service,principal,args}=personalFixture();
  db.prepare("UPDATE conversations SET type='group',creator_id='u2' WHERE id='peer'").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('peer','a1')").run();
  insertMessage(db,{id:'topic',conversation_id:'peer',sender_user_id:'u2'});
  const send=(userIds:string[])=>ctx.messaging.persistTaskNotice('peer','u2','<mention type="user" target_id="a1"/>',{
    kind:'task_graph',actor:{type:'user',id:'u2'},mentioned_user_ids:userIds,attention_actor_ids:['a'],
  },undefined,'topic');
  const first=send([]);
  expect(all(db,'SELECT * FROM relay_tasks WHERE message_id=?',first.id)).toHaveLength(0);
  expect(all(db,'SELECT * FROM pa_source_events WHERE message_id=?',first.id)).toHaveLength(0);
  db.prepare("INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following) VALUES('peer','topic','u1',1)").run();
  const observed=send([]);
  const admit=(id:string)=>service.admitSource(principal,{...args,conversation_id:'peer',source_message_id:id});
  expect(admit(observed.id)).toMatchObject({delivery:'observer',trusted_system_notice:true,addressed_to_agent:false});
  expect(all(db,'SELECT * FROM relay_tasks WHERE message_id=?',observed.id)).toHaveLength(0);
  const named=send(['a1']);
  expect(admit(named.id)).toMatchObject({delivery:'participant',addressed_to_agent:true,explicit_mentioned_agent_ids:['a']});
  const background=send([]);
  expect(admit(background.id)).toMatchObject({delivery:'participant',addressed_to_agent:false,explicit_mentioned_agent_ids:[]});
  expect(all(db,'SELECT * FROM task_context_index WHERE message_id=?',background.id)).toHaveLength(1);
  expect(all(db,'SELECT payload_json FROM relay_tasks').map(row=>JSON.parse(row.payload_json).metadata.addressed_to_agent)).toEqual([true,false]);
});
