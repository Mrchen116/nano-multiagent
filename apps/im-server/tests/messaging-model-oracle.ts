import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { expect, vi } from "vitest";
import { InboxStore } from "@nano/personal-assistant";
import { fixture } from "./control-fixture.js";
import {
  applyCollaborationScopeTransitionInTx,
  cancelChatRelay,
  publishCollaborationScopeTransitionEffects,
} from "../src/collaboration.js";
import { all, one, transaction, type ImContext, type Row } from "../src/context.js";
import { Gateway } from "../src/gateway.js";
import { Messaging } from "../src/messaging.js";
import { PersonalAgents } from "../src/personal-agent.js";

export type Scope = "team" | "owner_only";
export type AgentKey = "pa" | "ga" | "st" | "priv";

const CONVERSATION_TOPOLOGY: Record<string, { type: "direct" | "group"; ownerInternal: boolean; agents: AgentKey[] }> = {
  c_pa: { type: "direct", ownerInternal: true, agents: ["pa"] },
  c_pa_u2: { type: "direct", ownerInternal: false, agents: ["pa"] },
  c_obs: { type: "direct", ownerInternal: true, agents: ["st"] },
  c_dm_pa_st: { type: "direct", ownerInternal: true, agents: ["pa", "st"] },
  c_dm_pa_priv: { type: "direct", ownerInternal: true, agents: ["pa", "priv"] },
  c_grp: { type: "group", ownerInternal: true, agents: ["ga", "st"] },
  c_ext_grp: { type: "group", ownerInternal: false, agents: ["pa", "ga"] },
};

export interface TrackedMessage {
  id: string;
  conversationId: string;
  senderType: "user" | "agent" | "system";
  senderAgentId?: AgentKey;
  initialPending: boolean;
  expectObservation: "none" | "exact_one";
  expectedRelayAgents: Set<string>;
}

export interface OracleModel {
  scopes: Record<AgentKey, Scope>;
  blockedUsers: Set<string>;
  removedExtGroupMembers: Set<string>;
  messages: Map<string, TrackedMessage>;
  seq: number;
}

export class RealMessagingSUT {
  readonly db: ReturnType<typeof fixture>["db"];
  readonly ctx: ImContext;
  readonly conn: any;
  readonly dir: string;
  readonly inbox: InboxStore;
  readonly deliveredFrames: Row[] = [];
  readonly now = new Date().toISOString();
  private closed = false;

  constructor() {
    const base = fixture();
    this.db = base.db;
    this.ctx = base.ctx;
    this.dir = mkdtempSync(join(tmpdir(), "im-model-"));
    this.ctx.dbPath = join(this.dir, "im.sqlite3");
    mkdirSync(join(this.dir, "message-images"), { recursive: true });
    this.inbox = new InboxStore(":memory:");
    this.ctx.gateway = new Gateway(this.ctx);
    this.ctx.messaging = new Messaging(this.ctx);
    this.ctx.personal = new PersonalAgents(this.ctx);
    // Recreate Gateway after Messaging & PersonalAgents are attached so ChatStreaming receives real ports.
    this.ctx.gateway = new Gateway(this.ctx);
    this.ctx.gateway.broadcast = vi.fn();
    this.ctx.personal.wake = vi.fn();

    this.db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('o1','owner-binding','Owner','o1',datetime('now'),'active')").run();
    this.db.prepare("INSERT OR IGNORE INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('n','o1',1)").run();
    // Seed 4 agents on node 'n': pa (global PA), ga (global team), st (single_thread team), priv (global owner_only)
    const agents: Array<[string, AgentKey, string, "global" | "single_thread", Scope]> = [
      ["u_pa", "pa", "PA", "global", "team"],
      ["u_ga", "ga", "GlobalA", "global", "team"],
      ["u_st", "st", "SingleT", "single_thread", "team"],
      ["u_priv", "priv", "PrivA", "global", "owner_only"],
    ];
    for (const [uid, aid, name, mode, scope] of agents) {
      this.db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES(?,?,?,?,?,'active')").run(uid, `agent:${aid}`, name, "o1", this.now);
      this.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").run(aid, "o1", "n", name, mode, scope, this.now, this.now);
    }
    const convs: Array<[string, string, "direct" | "group", string, string, string[]]> = [
      ["c_pa", "PA", "direct", "o1", "u1", ["u1", "u_pa"]],
      ["c_pa_u2", "PA-Bob", "direct", "o1", "u_pa", ["u2", "u_pa"]],
      ["c_obs", "ObsST", "direct", "o1", "u1", ["u1", "u_st"]],
      ["c_dm_pa_st", "PA-ST", "direct", "o1", "u_pa", ["u_pa", "u_st"]],
      ["c_dm_pa_priv", "PA-Priv", "direct", "o1", "u_pa", ["u_pa", "u_priv"]],
      ["c_grp", "OwnerGrp", "group", "o1", "u1", ["u1", "u_ga", "u_st"]],
      ["c_ext_grp", "ExtGrp", "group", "o2", "u2", ["u1", "u2", "u_pa", "u_ga"]],
    ];
    for (const [cid, title, type, ownerId, creatorId, members] of convs) {
      this.db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at) VALUES(?,?,?,?,?,'company:default','private',?)").run(cid, title, type, ownerId, creatorId, this.now);
      for (const m of members) this.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)").run(cid, m);
    }
    this.db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b1','o1','u1','pa','n',1,'c_pa','PA','req','active',?)").run(this.now);
    this.db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b1',1,'[]')").run();

    this.conn = {
      node_id: "n",
      owner_id: "o1",
      node_epoch: 1,
      socket: {
        readyState: 1,
        send: (raw: string) => {
          const frame = JSON.parse(raw) as Row;
          this.deliveredFrames.push(frame);
          if (frame.type === "relay.message" && frame.payload?.message?.id) {
            this.inbox.receive(frame.payload);
          }
        },
      },
    };
    this.ctx.gateway.nodes.set("n", this.conn);
  }

  seedAttachment(conversationId: string, body: string): { id: string; url: string; sha256: string } {
    const id = `a_${randomUUID().slice(0, 8)}`;
    const buf = Buffer.from(body, "utf8");
    const sha256 = createHash("sha256").update(buf).digest("hex");
    writeFileSync(join(this.dir, "message-images", id), buf);
    this.db.prepare("INSERT INTO message_images(image_id,conversation_id,source_key,sha256,content_type,file_name,byte_size,storage_name) VALUES(?,?,?,?,?,?,?,?)")
      .run(id, conversationId, `file:${id}`, sha256, "text/plain", `${id}.txt`, buf.length, id);
    return { id, url: `/im/v1/conversations/${conversationId}/attachments/${id}`, sha256 };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.ctx.messaging.delivery.stop();
    this.inbox.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export function createInitialModel(): OracleModel {
  return {
    scopes: { pa: "team", ga: "team", st: "team", priv: "owner_only" },
    blockedUsers: new Set(),
    removedExtGroupMembers: new Set(),
    messages: new Map(),
    seq: 0,
  };
}

/** Verify all 5 messaging invariants against real SQLite + InboxStore state. */
export function assertMessagingInvariants(model: OracleModel, sut: RealMessagingSUT): void {
  const { db } = sut;
  for (const [messageId, tracked] of model.messages) {
    const msgRow = one(db, "SELECT id, delivery_status FROM messages WHERE id=?", messageId);
    expect(msgRow, `message ${messageId} must exist`).toBeTruthy();

    // I1: Relay recipient set matches pure Reference Oracle (exact equality: no missing AND no spurious relays)
    const allRelays = all(db, "SELECT relay_task_id, status, receipt_status, payload_json FROM relay_tasks WHERE message_id=?", messageId);
    const activeRelays = allRelays.filter(r => r.status !== "cancelled");
    const activeAgents = activeRelays.map(r => String(JSON.parse(r.payload_json).agent_id));
    expect(new Set(activeAgents).size, `I1 duplicate relay for ${messageId}`).toBe(activeAgents.length);
    const allRelayAgents = [...new Set(allRelays.map(r => String(JSON.parse(r.payload_json).agent_id)))].sort();
    expect(allRelayAgents, `I1 relay recipient set mismatch for ${messageId}`).toEqual([...tracked.expectedRelayAgents].sort());

    // I2: PA observation count matches non-running eligibility (exact single observation per eligible message)
    const obsRows = all(db, "SELECT kind FROM pa_source_events WHERE message_id=?", messageId);
    if (tracked.expectObservation === "exact_one") {
      expect(obsRows.length, `I2 expected single observation for ${messageId}`).toBe(1);
    } else {
      expect(obsRows.length, `I2 unexpected observation for ${messageId}`).toBe(0);
    }

    // I4: Multi-agent delivery_status aggregation monotonicity (global processing failures emit attributed notices instead of regressing sender status)
    if (activeRelays.length === 0) {
      if (tracked.initialPending) {
        expect(msgRow!.delivery_status, `I4 empty-relays status for ${messageId}`).toBe("completed");
      }
    } else if (activeRelays.every(r => r.receipt_status !== null)) {
      const failedGlobalNotices = new Set(
        all(db, "SELECT relay_task_id FROM agent_failure_notices WHERE source_message_id=?", messageId)
          .map(row => String(row.relay_task_id)),
      );
      const globalAgents = new Set(
        all(db, "SELECT agent_id FROM agent_profiles WHERE work_mode='global'")
          .map(row => String(row.agent_id)),
      );
      const regressingFailure = activeRelays.some((r) => {
        const agentId = String(JSON.parse(r.payload_json).agent_id ?? "");
        return r.status === "failed" && !failedGlobalNotices.has(String(r.relay_task_id)) && !globalAgents.has(agentId);
      });
      const expectedStatus = regressingFailure ? "failed" : "completed";
      expect(msgRow!.delivery_status, `I4 settled status for ${messageId}`).toBe(expectedStatus);
    } else if (tracked.initialPending) {
      expect(msgRow!.delivery_status, `I4 unsettled status for ${messageId}`).toBe("pending");
    }
  }

  // I1/InboxStore parity: every relay frame written to node socket is durably present in InboxStore
  for (const frame of sut.deliveredFrames) {
    if (frame.type === "relay.message" && frame.payload?.message?.id) {
      expect(sut.inbox.input(frame.payload.agent_id, frame.payload.message.id), "InboxStore must store delivered relay").toBeTruthy();
    }
  }
}

/** Compute expected relay recipients purely from OracleModel and static fixture topology. */
function eligibleCandidates(model: Readonly<OracleModel>, conversationId: string, senderAgentId?: AgentKey, senderUserId?: string): Set<string> {
  const topo = CONVERSATION_TOPOLOGY[conversationId];
  if (!topo) return new Set();
  const expected = new Set<string>();
  for (const aid of topo.agents) {
    if (senderAgentId && aid === senderAgentId) continue;
    if (conversationId === "c_ext_grp" && model.removedExtGroupMembers.has(`u_${aid}`)) continue;
    if (model.scopes[aid] === "owner_only" && !topo.ownerInternal) continue;
    if (aid === "pa" && topo.type === "direct" && senderUserId && model.blockedUsers.has(senderUserId)) continue;
    expected.add(aid);
  }
  return expected;
}

class SendUserMessageCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  constructor(readonly conversationId: "c_pa" | "c_pa_u2" | "c_obs" | "c_grp" | "c_ext_grp", readonly sender: "u1" | "u2", readonly pureAttachment: boolean) {}
  check(model: Readonly<OracleModel>): boolean {
    if (this.conversationId === "c_pa_u2") return this.sender === "u2" && model.scopes.pa === "team";
    return this.sender === "u1" || this.conversationId === "c_ext_grp";
  }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    const seq = ++model.seq;
    const attachments = this.pureAttachment ? [{ ...sut.seedAttachment(this.conversationId, `body-${seq}`), file_name: `f${seq}.txt`, content_type: "text/plain" }] : [];
    const expected = eligibleCandidates(model, this.conversationId, undefined, this.sender);
    const msg = await sut.ctx.messaging.sendMessage({
      headers: { "x-user": this.sender },
      params: { conversation_id: this.conversationId },
      query: {},
      body: {
        content: this.pureAttachment ? "" : `user-msg-${seq}`,
        attachments: attachments as any,
        sender: { type: "user", id: this.sender },
      },
    } as any);
    model.messages.set(msg.id, {
      id: msg.id,
      conversationId: this.conversationId,
      senderType: "user",
      initialPending: expected.size > 0,
      expectObservation: this.conversationId !== "c_pa" && this.conversationId !== "c_pa_u2" ? "exact_one" : "none",
      expectedRelayAgents: expected,
    });
    assertMessagingInvariants(model, sut);
  }
  toString() { return `SendUser(${this.conversationId},${this.sender},att=${this.pureAttachment})`; }
}

class StreamSingleThreadCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  constructor(readonly conversationId: "c_obs" | "c_dm_pa_st") {}
  check(): boolean { return true; }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    const seq = ++model.seq;
    const start = sut.ctx.gateway.streaming(sut.conn, {
      kind: "turn_start",
      agent_id: "st",
      conversation_id: this.conversationId,
      run_id: `run-${seq}`,
      lifecycle_revision: 1,
    });
    // I2 immediate running check: zero pa_source_events while delivery_status='running'
    expect(one(sut.db, "SELECT count(*) n FROM pa_source_events WHERE message_id=?", start.message_id), "I2 running observation poisoning").toEqual({ n: 0 });
    sut.ctx.gateway.streaming(sut.conn, {
      kind: "message_completed",
      message_id: start.message_id!,
      run_id: `run-${seq}`,
      final_content: `stream-reply-${seq}`,
      lifecycle_revision: 1,
    });
    const expected = eligibleCandidates(model, this.conversationId, "st");
    model.messages.set(start.message_id!, {
      id: start.message_id!,
      conversationId: this.conversationId,
      senderType: "agent",
      senderAgentId: "st",
      initialPending: false,
      expectObservation: this.conversationId === "c_obs" ? "exact_one" : "none",
      expectedRelayAgents: expected,
    });
    assertMessagingInvariants(model, sut);
  }
  toString() { return `StreamST(${this.conversationId})`; }
}

class PublishAgentCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  constructor(
    readonly conversationId: "c_grp" | "c_ext_grp" | "c_dm_pa_priv",
    readonly agentId: "ga" | "priv",
    readonly mode: "text" | "pure_attachment" | "no_reply",
  ) {}
  check(model: Readonly<OracleModel>): boolean {
    if (this.agentId === "priv") return this.conversationId === "c_dm_pa_priv";
    if (this.conversationId === "c_dm_pa_priv") return false;
    if (this.conversationId === "c_ext_grp" && (model.scopes.ga === "owner_only" || model.removedExtGroupMembers.has("u_ga"))) return false;
    return true;
  }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    const seq = ++model.seq;
    const attachments = this.mode === "pure_attachment" ? [{ url: sut.seedAttachment(this.conversationId, `att-${seq}`).url, file_name: `a${seq}.txt`, content_type: "text/plain" }] : [];
    const content = this.mode === "no_reply" ? "NO_REPLY" : this.mode === "pure_attachment" ? "" : `agent-msg-${seq}`;
    const gatewayPrincipal = { kind: "gateway" as const, node_id: "n", owner_id: "o1", node_epoch: 1 };
    const receipt = sut.ctx.messaging.publishAgent(gatewayPrincipal, this.agentId, `op-pub-${seq}`, {
      to: this.conversationId,
      text: content,
      attachments: attachments as any,
    });
    const expected = this.mode === "no_reply" ? new Set<string>() : eligibleCandidates(model, this.conversationId, this.agentId);
    model.messages.set(receipt.message_id, {
      id: receipt.message_id,
      conversationId: this.conversationId,
      senderType: "agent",
      senderAgentId: this.agentId,
      initialPending: false,
      expectObservation: this.conversationId !== "c_dm_pa_priv" && this.conversationId !== "c_pa" ? "exact_one" : "none",
      expectedRelayAgents: expected,
    });
    assertMessagingInvariants(model, sut);
  }
  toString() { return `PublishAgent(${this.conversationId},${this.agentId},${this.mode})`; }
}

export class SwitchScopeAndDrainCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  constructor(readonly agentId: "pa" | "ga", readonly nextScope: Scope) {}
  check(model: Readonly<OracleModel>): boolean { return model.scopes[this.agentId] !== this.nextScope; }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    const seq = ++model.seq;
    const prev = model.scopes[this.agentId];
    // When tightening PA to owner_only, first persist a task_context notice in c_ext_grp so drain exercises HOL liveness.
    let validOwnerMsgId: string | undefined;
    let revokedTaskMsgId: string | undefined;
    const queueNotice = sut.ctx.messaging.queueTaskNotice.bind(sut.ctx.messaging);
    if (this.agentId === "pa" && this.nextScope === "owner_only" && !model.removedExtGroupMembers.has("u_pa")) {
      const taskMsg = sut.ctx.messaging.persistTaskNotice("c_ext_grp", "u2", `task-notice-${seq}`, { kind: "task_graph", attention_actor_ids: ["pa"] });
      sut.ctx.messaging.publishMessages([taskMsg], { deferDelivery: true });
      revokedTaskMsgId = taskMsg.id;
      transaction(sut.db, () => {
        const effects = applyCollaborationScopeTransitionInTx(sut.db, "pa", prev, "owner_only", "u1", undefined, queueNotice);
        publishCollaborationScopeTransitionEffects(sut.ctx, "pa", `op-scope-${seq}`, effects);
      });
      model.removedExtGroupMembers.add("u_pa");
      const ownerMsg = sut.ctx.messaging.insertMessage("c_pa", "u1", "user", `owner-after-scope-${seq}`, [], null, "pending", { publish: false });
      sut.ctx.messaging.dispatchMessageRelays(ownerMsg, { deferDelivery: true });
      validOwnerMsgId = ownerMsg.id;
      model.messages.set(ownerMsg.id, {
        id: ownerMsg.id,
        conversationId: "c_pa",
        senderType: "user",
        initialPending: true,
        expectObservation: "none",
        expectedRelayAgents: new Set(["pa"]),
      });
    } else {
      transaction(sut.db, () => {
        const effects = applyCollaborationScopeTransitionInTx(sut.db, this.agentId, prev, this.nextScope, "u1", undefined, queueNotice);
        publishCollaborationScopeTransitionEffects(sut.ctx, this.agentId, `op-scope-${seq}`, effects);
      });
      if (this.nextScope === "owner_only") {
        model.removedExtGroupMembers.add(`u_${this.agentId}`);
      }
    }
    model.scopes[this.agentId] = this.nextScope;
    sut.ctx.messaging.delivery.drain("n");
    if (revokedTaskMsgId && validOwnerMsgId) {
      // I3: revoked task_context relay MUST be cancelled and valid owner message behind it MUST be sent
      expect(one(sut.db, "SELECT status FROM relay_tasks WHERE message_id=? AND json_extract(payload_json,'$.agent_id')='pa'", revokedTaskMsgId)?.status, "I3 revoked task_context relay must be cancelled").toBe("cancelled");
      expect(one(sut.db, "SELECT status FROM relay_tasks WHERE message_id=?", validOwnerMsgId)?.status, "I3 HOL drain wedge").toBe("sent");
    }
    assertMessagingInvariants(model, sut);
  }
  toString() { return `SwitchScope(${this.agentId}->${this.nextScope})`; }
}

class SettleOrCancelRelayCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  constructor(readonly action: "accepted" | "completed" | "failed" | "cancel", readonly pickIndex: number) {}
  check(): boolean { return true; }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    const relays = all(sut.db, "SELECT * FROM relay_tasks WHERE status IN ('queued','sent','accepted') ORDER BY created_at, relay_task_id");
    if (!relays.length) return;
    const relay = relays[this.pickIndex % relays.length]!;
    if (this.action === "cancel") {
      cancelChatRelay(sut.db, relay, String(JSON.parse(relay.payload_json).agent_id));
    } else {
      await sut.ctx.gateway.handle(sut.conn, "node.delivery_receipt", {
        node_id: "n",
        request_id: `rcpt-${++model.seq}`,
        relay_task_id: relay.relay_task_id,
        delivery_status: this.action,
        ...(this.action === "failed" ? { detail: "simulated_failure" } : {}),
      });
    }
    assertMessagingInvariants(model, sut);
  }
  toString() { return `SettleRelay(${this.action},${this.pickIndex})`; }
}

class DrainRelaysCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  check(): boolean { return true; }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    sut.ctx.messaging.delivery.drain("n");
    // I3: No eligible queued relay may remain stuck in 'queued' when node 'n' is online and under the 32-flight cap
    const stuck = all(sut.db, "SELECT * FROM relay_tasks WHERE target_node_id='n' AND status='queued'");
    const inFlight = all(sut.db, "SELECT count(*) n FROM relay_tasks WHERE target_node_id='n' AND status='sent' AND receipt_status IS NULL")[0]!.n;
    if (inFlight < 32) {
      expect(stuck, "I3 no queued relay may remain stuck (eligible must be sent, ineligible must be cancelled)").toHaveLength(0);
    }
    assertMessagingInvariants(model, sut);
  }
  toString() { return "Drain(n)"; }
}

class ToggleContactBlockCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  check(): boolean { return true; }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    if (model.blockedUsers.has("u2")) {
      sut.db.prepare("DELETE FROM pa_contact_blocks WHERE binding_id='b1' AND actor_id='u2'").run();
      model.blockedUsers.delete("u2");
    } else {
      sut.db.prepare("INSERT OR IGNORE INTO pa_contact_blocks(binding_id,actor_id) VALUES('b1','u2')").run();
      model.blockedUsers.add("u2");
    }
    assertMessagingInvariants(model, sut);
  }
  toString() { return "ToggleBlock(u2)"; }
}

class RemoveGroupMemberCmd implements fc.AsyncCommand<OracleModel, RealMessagingSUT> {
  check(model: Readonly<OracleModel>): boolean { return !model.removedExtGroupMembers.has("u_ga"); }
  async run(model: OracleModel, sut: RealMessagingSUT): Promise<void> {
    sut.db.prepare("DELETE FROM conversation_participants WHERE conversation_id='c_ext_grp' AND user_id='u_ga'").run();
    model.removedExtGroupMembers.add("u_ga");
    sut.ctx.messaging.delivery.drain("n");
    assertMessagingInvariants(model, sut);
  }
  toString() { return "RemoveMember(c_ext_grp,u_ga)"; }
}

export function messagingCommands(): fc.Arbitrary<fc.AsyncCommand<OracleModel, RealMessagingSUT>>[] {
  return [
    fc.record({
      conversationId: fc.constantFrom<"c_pa" | "c_pa_u2" | "c_obs" | "c_grp" | "c_ext_grp">("c_pa", "c_pa_u2", "c_obs", "c_grp", "c_ext_grp"),
      sender: fc.constantFrom<"u1" | "u2">("u1", "u2"),
      pureAttachment: fc.boolean(),
    }).map(x => new SendUserMessageCmd(x.conversationId, x.sender, x.pureAttachment)),
    fc.constantFrom<"c_obs" | "c_dm_pa_st">("c_obs", "c_dm_pa_st").map(cid => new StreamSingleThreadCmd(cid)),
    fc.record({
      conversationId: fc.constantFrom<"c_grp" | "c_ext_grp" | "c_dm_pa_priv">("c_grp", "c_ext_grp", "c_dm_pa_priv"),
      agentId: fc.constantFrom<"ga" | "priv">("ga", "priv"),
      mode: fc.constantFrom<"text" | "pure_attachment" | "no_reply">("text", "pure_attachment", "no_reply"),
    }).map(x => new PublishAgentCmd(x.conversationId, x.agentId, x.mode)),
    fc.record({
      agentId: fc.constantFrom<"pa" | "ga">("pa", "ga"),
      nextScope: fc.constantFrom<Scope>("team", "owner_only"),
    }).map(x => new SwitchScopeAndDrainCmd(x.agentId, x.nextScope)),
    fc.constant(new ToggleContactBlockCmd()),
    fc.constant(new RemoveGroupMemberCmd()),
    fc.record({
      action: fc.constantFrom<"accepted" | "completed" | "failed" | "cancel">("accepted", "completed", "failed", "cancel"),
      pickIndex: fc.integer({ min: 0, max: 5 }),
    }).map(x => new SettleOrCancelRelayCmd(x.action, x.pickIndex)),
    fc.constant(new DrainRelaysCmd()),
  ];
}
