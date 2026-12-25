import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { fixture, connectFixtureGateway } from "./control-fixture.js";
import { ChatStreaming } from "../src/chat-streaming.js";
import { conversationAccess, readableConversationIds } from "../src/conversation-access.js";
import { EventSourceService } from "../src/event-sources.js";
import { Gateway } from "../src/gateway.js";
import { Messaging } from "../src/messaging.js";
import { PersonalAgents } from "../src/personal-agent.js";
import { Work } from "../src/work.js";
import { applyCollaborationScopeTransitionInTx, cancelChatRelay, publishCollaborationScopeTransitionEffects } from "../src/collaboration.js";
import { one, transaction } from "../src/context.js";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fullImSetup() {
  const { db, ctx } = fixture();
  const dir = mkdtempSync(join(tmpdir(), "im-pipeline-"));
  tempDirs.push(dir);
  ctx.dbPath = join(dir, "im.sqlite3");
  mkdirSync(join(dir, "message-images"), { recursive: true });
  ctx.gateway = new Gateway(ctx);
  ctx.messaging = new Messaging(ctx);
  ctx.personal = new PersonalAgents(ctx);
  ctx.gateway.broadcast = vi.fn();
  ctx.personal.wake = vi.fn();
  db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('o1','owner-binding','Owner','o1',datetime('now'),'active')").run();
  db.prepare("INSERT OR IGNORE INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n','o1',1)").run();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u_pa','agent:pa','PA','o1',?,'active')").run(now);
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,created_at,updated_at) VALUES('pa','o1','n','PA','global','team',?,?)").run(now, now);
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('c_pa','PA','direct','o1','u1','company:default',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_pa','u1'),('c_pa','u_pa')").run();
  db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b1','o1','u1','pa','n',1,'c_pa','PA','req','active',?)").run(now);
  db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b1',1,'[]')").run();
  const conn = { node_id: "n", owner_id: "o1", node_epoch: 1, socket: { readyState: 1, send: vi.fn() } } as any;
  ctx.gateway.nodes.set("n", conn);
  return { db, ctx, dir, conn, now };
}

it("relays Single-Thread streamed replies in agent-to-agent DMs and skips running PA observations", () => {
  const { db, ctx, conn, now } = fullImSetup();
  // Create PA <-> Single-Thread agent ('a') DM without owner
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('dm_pa_st','ST','direct','o1','u_pa','company:default',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm_pa_st','u_pa'),('dm_pa_st','a1')").run();
  // Create Owner + Single-Thread agent ('a') DM for observer PA streaming check
  const streaming = new ChatStreaming(db, ctx.messaging.records, {
    workerPermissions: ctx.messaging.workerPermissions,
    requireAgent: (_c, id) => one(db, "SELECT * FROM agent_profiles WHERE agent_id=?", id)!,
    requirePersonalConversation: () => {},
    agentUserId: id => ctx.messaging.agentUser(id).id,
    resolveTarget: (id, target) => ctx.messaging.resolveTarget(id, target),
    access: (c, cid, id) => ctx.messaging.access({ ...c, kind: "gateway" }, cid, id, "write"),
    groupReply: (id, options) => ctx.gateway.groupReply(id, options),
    publishCommitted: frame => ctx.messaging.publishCommitted(frame),
    wakePersonalEvent: eventId => ctx.messaging.wakePersonalEvent(eventId),
    deliverRelays: relays => ctx.messaging.deliverRelays(relays),
  });

  // 1) Observer PA chat ('chat' has u1 + a1): turn_start must NOT insert pa_source_events
  const obsStart = streaming.receive(conn, { kind: "turn_start", agent_id: "a", conversation_id: "chat", run_id: "r1", lifecycle_revision: 1 });
  expect(one(db, "SELECT count(*) n FROM pa_source_events WHERE message_id=?", obsStart.message_id)).toEqual({ n: 0 });
  streaming.receive(conn, { kind: "message_completed", message_id: obsStart.message_id, run_id: "r1", final_content: "Final streamed answer", lifecycle_revision: 1 });
  expect(one(db, "SELECT count(*) n FROM pa_source_events WHERE message_id=? AND kind='message.completed'", obsStart.message_id)).toEqual({ n: 1 });

  // 2) Single-Thread agent replying in agent-to-agent DM ('dm_pa_st') MUST relay to PA ('pa')
  const dmStart = streaming.receive(conn, { kind: "turn_start", agent_id: "a", conversation_id: "dm_pa_st", run_id: "r2", lifecycle_revision: 1 });
  streaming.receive(conn, { kind: "message_completed", message_id: dmStart.message_id, run_id: "r2", final_content: "Done archiving!", lifecycle_revision: 1 });
  const dmRelays = db.prepare("SELECT * FROM relay_tasks WHERE message_id=?").all(dmStart.message_id) as any[];
  expect(dmRelays).toHaveLength(1);
  expect(dmRelays[0].idempotency_key).toBe(`agent-dm:${dmStart.message_id}:pa`);
  expect(JSON.parse(dmRelays[0].payload_json).message.content).toBe("Done archiving!");
  // Non-owner PA DM stays on relay_tasks without duplicating pa_source_events
  expect(one(db, "SELECT count(*) n FROM pa_source_events WHERE message_id=?", dmStart.message_id)).toEqual({ n: 0 });
});

it("relays group attachment-only agent messages and lets observer PA see owner-followed group threads", () => {
  const { db, ctx, now } = fullImSetup();
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('a2','agent:b','AgentB','o1',?,'active')").run(now);
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,created_at,updated_at) VALUES('b','o1','n','AgentB','global','team',?,?)").run(now, now);
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at) VALUES('grp','Group','group','o1','u1','company:default','private',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('grp','u1'),('grp','a1'),('grp','a2')").run();
  const bytes = Buffer.from("hello file");
  const sha = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(ctx.dbPath!, "..", "message-images", "f1"), bytes);
  db.prepare("INSERT INTO message_images VALUES('img1','grp','k1',?,'text/plain','note.txt',?,'f1')").run(sha, bytes.length);

  // 1) Attachment-only agent message in group MUST relay to peer agent 'a'
  const pub = ctx.messaging.publishAgent({ kind: "gateway", node_id: "n", owner_id: "o1", node_epoch: 1 }, "b", "op-att-only", {
    to: "grp",
    text: "",
    attachments: [{ url: "/im/v1/conversations/grp/attachments/img1" }],
  });
  const relays = db.prepare("SELECT * FROM relay_tasks WHERE message_id=?").all(pub.message_id) as any[];
  expect(relays).toHaveLength(1);
  expect(JSON.parse(relays[0].payload_json).agent_id).toBe("a");

  // 2) Observer PA ('pa' not in grp, owner 'u1' in grp): owner-followed thread triggers pa_source_events
  const root = ctx.messaging.insertMessage("grp", "u1", "user", "Root thread");
  const reply = ctx.messaging.insertMessage("grp", "a1", "agent", "Thread reply", [], null, "completed", { thread_root_id: root.id });
  expect(one(db, "SELECT count(*) n FROM pa_source_events WHERE message_id=?", reply.id)).toEqual({ n: 1 });
  // Unfollowed thread started by another user does NOT enter PA observations
  const otherRoot = ctx.messaging.insertMessage("grp", "a1", "agent", "Other thread");
  const otherReply = ctx.messaging.insertMessage("grp", "a2", "agent", "Other reply", [], null, "completed", { thread_root_id: otherRoot.id });
  expect(one(db, "SELECT count(*) n FROM pa_source_events WHERE message_id=?", otherReply.id)).toEqual({ n: 0 });
});

it("forwards cross-conversation native IM attachments via publishAgent idempotently", () => {
  const { db, ctx, now } = fullImSetup();
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('c_src','Source','group','o1','u1','company:default',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_src','u1'),('c_src','u_pa')").run();
  const bytes = Buffer.from("zip-bytes");
  const sha = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(ctx.dbPath!, "..", "message-images", "src1"), bytes);
  db.prepare("INSERT INTO message_images VALUES('src_att','c_src','k_src',?,'application/zip','archive.zip',?,'src1')").run(sha, bytes.length);

  // PA forwards native IM attachment from c_src into owner private DM c_pa
  const principal = { kind: "gateway" as const, node_id: "n", owner_id: "o1", node_epoch: 1 };
  const payload = {
    to: "c_pa",
    text: "See /im/v1/conversations/c_src/attachments/src_att",
    attachments: [{ url: "/im/v1/conversations/c_src/attachments/src_att" }],
  };
  const first = ctx.messaging.publishAgent(principal, "pa", "op-fwd-1", payload);
  const saved = ctx.messaging.message(first.message_id);
  expect(saved.attachments).toHaveLength(1);
  expect(saved.attachments[0]!.url).toMatch(/^\/im\/v1\/conversations\/c_pa\/attachments\//);
  expect(saved.content).toContain(saved.attachments[0]!.url);

  // Same operationId retry with original cross-conv URLs must succeed idempotently (no 409)
  const retry = ctx.messaging.publishAgent(principal, "pa", "op-fwd-1", payload);
  expect(retry.message_id).toBe(first.message_id);
});

it("prevents RelayDelivery.drain head-of-line wedge and aggregates multi-agent group receipts", async () => {
  const { db, ctx, conn, now } = fullImSetup();
  // 1) Team PA has task_context relay in external group, then switches to owner_only
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at) VALUES('ext_grp','Ext','group','o2','u2','company:default','private',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ext_grp','u1'),('ext_grp','u2'),('ext_grp','u_pa')").run();
  const taskMsg = ctx.messaging.persistTaskNotice("ext_grp", "u2", "Task update", { kind: "task_graph", attention_actor_ids: ["pa"] });
  ctx.messaging.publishMessages([taskMsg], { deferDelivery: true });
  transaction(db, () => {
    const effects = applyCollaborationScopeTransitionInTx(db, "pa", "team", "owner_only", "u1", undefined, m => ctx.messaging.queueTaskNotice(m));
    publishCollaborationScopeTransitionEffects(ctx, "pa", "op-scope", effects);
  });
  // Queue a legitimate message in owner DM c_pa on the same node 'n'
  const validMsg = ctx.messaging.insertMessage("c_pa", "u1", "user", "Valid owner message", [], null, "pending", { publish: false });
  ctx.messaging.dispatchMessageRelays(validMsg, { deferDelivery: true });
  ctx.messaging.delivery.drain("n");
  expect(one(db, "SELECT status FROM relay_tasks WHERE message_id=?", taskMsg.id)?.status).toBe("cancelled");
  expect(one(db, "SELECT status FROM relay_tasks WHERE message_id=?", validMsg.id)?.status).toBe("sent");

  // 2) Multi-agent group delivery_status aggregation (Global 'accepted' + single_thread peer 'failed' / 'completed')
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('a2','agent:b','AgentB','o1',?,'active')").run(now);
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,created_at,updated_at) VALUES('b','o1','n','AgentB','single_thread','team',?,?)").run(now, now);
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at) VALUES('g2','G2','group','o1','u1','company:default','private',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('g2','u1'),('g2','a1'),('g2','a2')").run();
  const grpMsg = ctx.messaging.insertMessage("g2", "u1", "user", "Hello both", [], null, "pending", { publish: false });
  const grpRelays = ctx.messaging.dispatchMessageRelays(grpMsg, { deferDelivery: true });
  expect(grpRelays).toHaveLength(2);
  const [rA, rB] = grpRelays;
  await ctx.gateway.handle(conn, "node.delivery_receipt", { node_id: "n", request_id: "rq1", relay_task_id: rA!.relay_task_id, delivery_status: "accepted" });
  expect(one(db, "SELECT delivery_status FROM messages WHERE id=?", grpMsg.id)?.delivery_status).toBe("pending");
  await ctx.gateway.handle(conn, "node.delivery_receipt", { node_id: "n", request_id: "rq2", relay_task_id: rB!.relay_task_id, delivery_status: "failed", detail: "err" });
  expect(one(db, "SELECT delivery_status FROM messages WHERE id=?", grpMsg.id)?.delivery_status).toBe("failed");
  // Later receipt from first agent must NOT overwrite 'failed' back to 'completed'
  await ctx.gateway.handle(conn, "node.delivery_receipt", { node_id: "n", request_id: "rq3", relay_task_id: rA!.relay_task_id, delivery_status: "completed" });
  expect(one(db, "SELECT delivery_status FROM messages WHERE id=?", grpMsg.id)?.delivery_status).toBe("failed");

  // 3) Reconcile message status when one peer reported and another peer's relay is cancelled (cancelChatRelay / drain)
  const grpMsg2 = ctx.messaging.insertMessage("g2", "u1", "user", "Second multi-peer", [], null, "pending", { publish: false });
  const grpRelays2 = ctx.messaging.dispatchMessageRelays(grpMsg2, { deferDelivery: true });
  expect(grpRelays2).toHaveLength(2);
  await ctx.gateway.handle(conn, "node.delivery_receipt", { node_id: "n", request_id: "rq4", relay_task_id: grpRelays2[0]!.relay_task_id, delivery_status: "completed" });
  expect(one(db, "SELECT delivery_status FROM messages WHERE id=?", grpMsg2.id)?.delivery_status).toBe("pending");
  const r2Row = one(db, "SELECT * FROM relay_tasks WHERE relay_task_id=?", grpRelays2[1]!.relay_task_id)!;
  cancelChatRelay(db, r2Row, JSON.parse(r2Row.payload_json).agent_id);
  expect(one(db, "SELECT delivery_status FROM messages WHERE id=?", grpMsg2.id)?.delivery_status).toBe("completed");
});

it("computes server-authoritative trusted_owner_only_agent_sender strictly for pure-owner-private active owner_only agents", () => {
  const { db, ctx, now } = fullImSetup();
  const principal = { node_id: "n", owner_id: "o1", node_epoch: 1 };
  const baseArgs = { agent_id: "pa", binding_id: "b1", epoch: 1 };
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u_priv','agent:a_priv','PrivAgent','o1',?,'active')").run(now);
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,created_at,updated_at) VALUES('a_priv','o1','n','PrivAgent','global','owner_only',?,?)").run(now, now);
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('dm_priv','PrivDM','direct','o1','u_pa','company:default',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm_priv','u_pa'),('dm_priv','u_priv')").run();

  // 1) Pure-owner-private DM + active same-owner owner_only agent -> trusted=true, is_owner=false
  const privMsg = ctx.messaging.insertMessage("dm_priv", "u_priv", "agent", "Report", [], null, "completed");
  const admitted = ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "dm_priv", source_message_id: privMsg.id });
  expect(admitted).toMatchObject({ allowed: true, is_owner: false, trusted_owner_only_agent_sender: true });

  // 2) Historical message authored by a removed team agent inside pure-owner-private DM -> untrusted
  const removedTeamMsg = ctx.messaging.insertMessage("dm_priv", "a1", "agent", "Legacy team msg", [], null, "completed");
  const removedRes = ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "dm_priv", source_message_id: removedTeamMsg.id });
  expect(removedRes.trusted_owner_only_agent_sender).toBeUndefined();

  // 3) Chat containing a non-owner_only (team) agent -> untrusted
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at) VALUES('grp_mix','Mix','group','o1','u1','company:default','private',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('grp_mix','u1'),('grp_mix','u_pa'),('grp_mix','u_priv'),('grp_mix','a1')").run();
  const mixMsg = ctx.messaging.insertMessage("grp_mix", "u_priv", "agent", "In mixed group", [], null, "completed");
  expect(ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "grp_mix", source_message_id: mixMsg.id }).trusted_owner_only_agent_sender).toBeUndefined();

  // 4) Stale or upgraded-to-team sender -> untrusted
  db.prepare("UPDATE agent_profiles SET is_stale=1 WHERE agent_id='a_priv'").run();
  expect(ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "dm_priv", source_message_id: privMsg.id }).trusted_owner_only_agent_sender).toBeUndefined();
  db.prepare("UPDATE agent_profiles SET is_stale=0, collaboration_scope='team' WHERE agent_id='a_priv'").run();
  expect(ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "dm_priv", source_message_id: privMsg.id }).trusted_owner_only_agent_sender).toBeUndefined();
});

it("fixes personal-space cross-owner observation, external shadow owner_direct, resolve_target, task_cards reads, patch images, and event-source broadcast", async () => {
  const { db, ctx, now } = fullImSetup();
  // 1) Cross-owner dual-agent DM observable by both personal-space company owners (human id === owner_id in production)
  db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status,personal_space_enabled) VALUES('o2','bob-owner','BobOwner','o2',?,'active',1)").run(now);
  db.prepare("UPDATE users SET personal_space_enabled=1 WHERE owner_id IN ('o1','o2')").run();
  db.prepare("UPDATE agent_profiles SET space_id='company:default' WHERE agent_id='a'").run();
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('b1','agent:b_ext','BobAgent','o2',?,'active')").run(now);
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,space_id,work_mode,collaboration_scope,created_at,updated_at) VALUES('b_ext','o2','n','BobAgent','company:default','global','team',?,?)").run(now, now);
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('dm_cross','Cross','direct','o1','a1','company:default',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm_cross','a1'),('dm_cross','b1')").run();
  expect(readableConversationIds(db, ctx.identity.user("o1")!).has("dm_cross")).toBe(true);
  expect(readableConversationIds(db, ctx.identity.user("o2")!).has("dm_cross")).toBe(true);
  expect(conversationAccess(db, "dm_cross", "o1")?.is_observer).toBe(true);
  expect(conversationAccess(db, "dm_cross", "o2")?.is_observer).toBe(true);

  // 2) owner_direct_agent_messages excludes external colleague shadow DM but keeps bound owner Feishu shadow DM
  db.prepare("INSERT INTO agent_channels(channel_id,owner_id,node_id,agent_id,provider,config_json,provider_runtime_json,provider_identity_fingerprint,provider_identity_revision,credential_envelope_json,credential_key_id,credential_revision,enabled,channel_revision,created_at,updated_at) VALUES('ch1','o1','n','a','feishu',?,?,'fp1',1,'{}','ck1',1,1,1,?,?)")
    .run(JSON.stringify({ app_id: "app1" }), JSON.stringify({ owner_open_id: "ou_owner" }), now, now);
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,external_source,external_chat_id,config_agent_id,created_at) VALUES('sh_owner','OwnerFeishu','direct','o1','u1','company:default','feishu','feishu:app1:dm:ou_owner','a',?)").run(now);
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,external_source,external_chat_id,config_agent_id,created_at) VALUES('sh_peer','PeerFeishu','direct','o1','u1','company:default','feishu','feishu:app1:dm:ou_colleague','a',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('sh_owner','u1'),('sh_owner','a1'),('sh_peer','u1'),('sh_peer','a1')").run();
  const mOwnerShadow = ctx.messaging.insertMessage("sh_owner", "u1", "user", "Web msg in owner shadow");
  const mPeerShadow = ctx.messaging.insertMessage("sh_peer", "u1", "user", "Web msg in peer shadow");
  expect(one(db, "SELECT 1 AS ok FROM owner_direct_agent_messages WHERE message_id=? AND agent_id='a'", mOwnerShadow.id)).toEqual({ ok: 1 });
  expect(one(db, "SELECT 1 AS ok FROM owner_direct_agent_messages WHERE message_id=? AND agent_id='a'", mPeerShadow.id)).toBeUndefined();

  // 3) resolve_target read-only vs create:true & disambiguation when owner-DM + PA-DM both exist & self-DM 422
  const work = new Work(ctx);
  work.register("pa", "s_pa", "n", { scope: "global_main", title: "PA" });
  expect(() => ctx.messaging.resolveTarget("a", "agent:a")).toThrow(/self/);
  const readOnly = work.query({ node_id: "n", owner_id: "o1", node_epoch: 1 } as any, { action: "resolve_target", agent_id: "pa", session_id: "s_pa", target: "agent:a" });
  expect(readOnly.target).toBeNull();
  const createdDm = work.query({ node_id: "n", owner_id: "o1", node_epoch: 1 } as any, { action: "resolve_target", agent_id: "pa", session_id: "s_pa", target: "agent:a", create: true });
  expect(typeof createdDm.target).toBe("string");
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('dm_u1_u2','Bob','direct','o1','u1','company:default',?),('dm_pa_u2','Bob','direct','o1','u_pa','company:default',?)").run(now, now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm_u1_u2','u1'),('dm_u1_u2','u2'),('dm_pa_u2','u_pa'),('dm_pa_u2','u2')").run();
  const disambiguated = work.query({ node_id: "n", owner_id: "o1", node_epoch: 1 } as any, { action: "resolve_target", agent_id: "pa", session_id: "s_pa", target: "u2" });
  expect(disambiguated.target).toBe("dm_pa_u2");

  // 4) read_messages preserves task-card-only messages
  db.prepare("INSERT INTO task_graphs(graph_id,conversation_id,owner_id,space_id,root_title,revision,document_json,created_at,updated_at,updated_by) VALUES('g_1','chat','o1','company:default','Root',1,?,?,?,'u1')")
    .run(JSON.stringify({ nodes: [{ id: "n1", title: "Card", status: "doing" }] }), now, now);
  const cardOnly = ctx.messaging.insertMessage("chat", "a1", "agent", "", [], null, "completed", { task_cards: [{ graph_id: "g_1", node_id: "n1" }] });
  const readRes = work.query({ node_id: "n", owner_id: "o1", node_epoch: 1 } as any, { action: "read", agent_id: "pa", session_id: "s_pa", target: "chat", message_id: cardOnly.id });
  expect(readRes.messages).toHaveLength(1);
  expect(readRes.messages[0].task_cards).toEqual([{ graph_id: "g_1", node_id: "n1" }]);

  // 5) PA interactive patch with existing raster image passes prepareChecked
  const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  const pngSha = createHash("sha256").update(png).digest("hex");
  writeFileSync(join(ctx.dbPath!, "..", "message-images", "p1"), png);
  db.prepare("INSERT INTO message_images VALUES('pimg1','dm_pa_u2','pk1',?,'image/png','pic.png',?,'p1')").run(pngSha, png.length);
  const origCard = ctx.messaging.insertMessage("dm_pa_u2", "u_pa", "agent", "", [], null, "completed", {
    interactive: { format: "openui", catalog_version: "nano-iui-1", source: 'img = Image("/im/v1/conversations/dm_pa_u2/images/pimg1", "Pic")\nnote = Text("v1")\nroot = Col([img, note])' },
  });
  const prepared = await ctx.personal.actions.prepareChecked({ node_id: "n", owner_id: "o1", node_epoch: 1 }, {
    agent_id: "pa",
    conversation_id: "dm_pa_u2",
    request_key: "patch-img-1",
    content: "",
    interactive: { format: "openui", catalog_version: "nano-iui-1", source_mode: "patch", supersedes_message_id: origCard.id, source: 'note = Text("v2")' },
  });
  expect(prepared.state).toBe("prepared");

  // 6) event-sources recordStatus broadcasts status change for settings UI without emitting a chat message.created alert
  const broadcastSpy = ctx.gateway.broadcast as ReturnType<typeof vi.fn>;
  broadcastSpy.mockClear();
  db.prepare("INSERT INTO agent_event_sources(source_id,owner_id,node_id,agent_id,source_type,display_name,enabled,config_json,created_at,updated_at) VALUES('es1','o1','n','a','gmail','Mail',1,'{}',?,?)").run(now, now);
  const es = new EventSourceService(ctx);
  es.recordStatus("n", {
    source_id: "es1",
    agent_id: "a",
    observed_revision: 1,
    runtime_incarnation: "inc-1",
    status_sequence: 1,
    runtime_state: "auth_expired",
    error_code: "invalid_grant",
    error_message: "token expired",
  });
  const createdBroadcasts = broadcastSpy.mock.calls.filter(call => call[1]?.event_type === "message.created");
  expect(createdBroadcasts).toHaveLength(0);
  const statusBroadcasts = broadcastSpy.mock.calls.filter(call => call[1]?.event_type === "agent.event_source.status_changed");
  expect(statusBroadcasts).toHaveLength(1);
});

it("creates a PA-owned direct chat when only the owner's observed chat matches the peer", () => {
  const { db, ctx, now } = fullImSetup();
  const work = new Work(ctx);
  work.register("pa", "s_pa", "n", { scope: "global_main", title: "PA" });
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('dm_u1_u2','Bob','direct','o1','u1','company:default',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm_u1_u2','u1'),('dm_u1_u2','u2')").run();
  db.prepare("INSERT OR IGNORE INTO conversation_participation_history(conversation_id,user_id) VALUES('dm_u1_u2','u1')").run();
  // A title matching the explicit user ID must not change the audience.
  db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,created_at) VALUES('trap','u2','group','o1','u1','company:default',?)").run(now);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('trap','u_pa'),('trap','u1')").run();
  const resolveUser = () => work.query({ node_id:"n",owner_id:"o1",node_epoch:1 } as any,
    {action:"resolve_target",agent_id:"pa",session_id:"s_pa",target:"user:u2",create:true});
  db.prepare("UPDATE agent_profiles SET collaboration_scope='owner_only' WHERE agent_id='pa'").run();
  expect(resolveUser).toThrow("collaboration_scope_restricted");
  db.prepare("UPDATE agent_profiles SET collaboration_scope='team' WHERE agent_id='pa'").run();
  const selfDm = resolveUser();
  expect(selfDm.target).toBeTruthy();
  expect(selfDm.target).not.toBe('dm_u1_u2');
  expect(one(db,"SELECT type FROM conversations WHERE id=?",selfDm.target)).toEqual({type:'direct'});
  expect(one(db,"SELECT user_id FROM conversation_participants WHERE conversation_id=? AND user_id='u2'",selfDm.target)).toBeTruthy();
  expect(one(db,"SELECT user_id FROM conversation_participants WHERE conversation_id=? AND user_id='u_pa'",selfDm.target)).toBeTruthy();
});
