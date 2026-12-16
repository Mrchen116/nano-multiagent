import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import fc from "fast-check";
import { expect, it, vi } from "vitest";
import { all, one } from "../src/context.js";
import { taskContextEligible } from "../src/task-context-access.js";
import { openDatabase } from "../src/db.js";
import {
  createInitialModel,
  messagingCommands,
  RealMessagingSUT,
  SwitchScopeAndDrainCmd,
} from "./messaging-model-oracle.js";

it("records the owner only for Global's lost task access when PA retains owner observation", async () => {
  const sut = new RealMessagingSUT();
  try {
    const model = createInitialModel();
    await new SwitchScopeAndDrainCmd("pa", "owner_only").run(model, sut);
    // The owner remains in the group, so PA can still observe it through that membership.
    expect(taskContextEligible(sut.db, "pa", "c_ext_grp")).toBe(true);
    expect(all(sut.db, "SELECT message_id FROM task_context_revocations")).toHaveLength(0);
    await new SwitchScopeAndDrainCmd("ga", "owner_only").run(model, sut);
    expect(all(sut.db, `SELECT i.agent_id, r.actor_id FROM task_context_index i
      JOIN task_context_revocations r USING(message_id)
      WHERE i.conversation_id='c_ext_grp' AND i.projection_kind='revoked'`))
      .toEqual([{ agent_id: "ga", actor_id: "u1" }]);
  } finally {
    sut.close();
  }
});

it("preserves messaging relay, observation, drain liveness, and receipt invariants across randomized command sequences", async () => {
  const numRuns = Number(process.env.FC_NUM_RUNS ?? "25");
  const seed = process.env.FC_SEED ? Number(process.env.FC_SEED) : undefined;
  await fc.assert(
    fc.asyncProperty(
      fc.commands(messagingCommands(), { maxCommands: 12 }),
      async cmds => {
        const sut = new RealMessagingSUT();
        try {
          await fc.asyncModelRun(() => ({ model: createInitialModel(), real: sut }), cmds);
        } finally {
          sut.close();
        }
      },
    ),
    { numRuns, ...(seed !== undefined ? { seed } : {}) },
  );
});

it("enforces cross-conversation attachment forwarding idempotency and pure-owner-private trust invariants", () => {
  const sut = new RealMessagingSUT();
  try {
    // I5a: Cross-conversation native attachment forwarding copies & retries idempotently without 409
    const srcAtt = sut.seedAttachment("c_grp", "confidential-brief-payload");
    const gw = { kind: "gateway" as const, node_id: "n", owner_id: "o1", node_epoch: 1 };
    const pubBody = {
      to: "c_ext_grp",
      text: `Forwarding ref ${srcAtt.url}`,
      attachments: [{ url: srcAtt.url, file_name: "brief.txt", content_type: "text/plain" }],
    };
    const first = sut.ctx.messaging.publishAgent(gw, "ga", "op-xconv-1", pubBody);
    const retry = sut.ctx.messaging.publishAgent(gw, "ga", "op-xconv-1", pubBody);
    expect(retry.message_id).toBe(first.message_id);
    const stored = sut.ctx.messaging.message(first.message_id);
    expect(stored.attachments).toHaveLength(1);
    expect(stored.attachments[0]!.url).toContain("/im/v1/conversations/c_ext_grp/attachments/");
    expect(stored.attachments[0]!.url).not.toBe(srcAtt.url);

    // I5b: Agent without read access to source conversation cannot smuggle attachments cross-conversation
    const privateAtt = sut.seedAttachment("c_dm_pa_priv", "strictly-private");
    expect(() => sut.ctx.messaging.publishAgent(gw, "ga", "op-xconv-deny", {
      to: "c_ext_grp",
      text: "Attempt unauthorized forward",
      attachments: [{ url: privateAtt.url, file_name: "secret.txt", content_type: "text/plain" }],
    })).toThrow();

    // I5c: Pure-owner-private owner_only agent sender is trusted (is_owner=false); mixed/non-owner_only is untrusted
    const principal = { node_id: "n", owner_id: "o1", node_epoch: 1 };
    const baseArgs = { agent_id: "pa", binding_id: "b1", epoch: 1 };
    const privMsg = sut.ctx.messaging.insertMessage("c_dm_pa_priv", "u_priv", "agent", "Priv report", [], null, "completed");
    expect(sut.ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "c_dm_pa_priv", source_message_id: privMsg.id }))
      .toMatchObject({ allowed: true, is_owner: false, trusted_owner_only_agent_sender: true });
    const extMsg = sut.ctx.messaging.insertMessage("c_ext_grp", "u_ga", "agent", "External team msg", [], null, "completed");
    expect(sut.ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "c_ext_grp", source_message_id: extMsg.id }).trusted_owner_only_agent_sender)
      .toBeUndefined();
    // Removed non-owner_only sender inside pure-owner-private DM stays untrusted
    const removedTeamMsg = sut.ctx.messaging.insertMessage("c_dm_pa_priv", "u_ga", "agent", "Old team msg", [], null, "completed");
    expect(sut.ctx.personal.admitSource(principal, { ...baseArgs, conversation_id: "c_dm_pa_priv", source_message_id: removedTeamMsg.id }).trusted_owner_only_agent_sender)
      .toBeUndefined();
    expect(one(sut.db, "SELECT count(*) n FROM relay_tasks WHERE message_id=?", first.message_id)?.n).toBeGreaterThanOrEqual(1);
  } finally {
    sut.close();
  }
});

it("deduplicates publishAgent and worker permission card PA observations to exact_one while preserving message.completed broadcasts and legacy DB upgrades", () => {
  const sut = new RealMessagingSUT();
  try {
    const broadcastSpy = sut.ctx.gateway.broadcast as ReturnType<typeof vi.fn>;
    const wakeSpy = sut.ctx.personal.wake as ReturnType<typeof vi.fn>;
    broadcastSpy.mockClear();
    wakeSpy.mockClear();

    // 1) publishAgent in observed group: emits BOTH message.created & message.completed to WS,
    //    writes exact 1 pa_source_events row with dedupe_key, and wakes PA exact 1 time post-commit.
    const gw = { kind: "gateway" as const, node_id: "n", owner_id: "o1", node_epoch: 1 };
    const receipt = sut.ctx.messaging.publishAgent(gw, "ga", "op-dedupe-1", {
      to: "c_grp",
      text: "Single observation check",
    });
    const obsRows = all(
      sut.db,
      "SELECT kind, source_event_id, dedupe_key FROM pa_source_events WHERE message_id=?",
      receipt.message_id,
    );
    expect(obsRows).toHaveLength(1);
    expect(obsRows[0]).toMatchObject({
      kind: "message.created",
      dedupe_key: `message:${receipt.message_id}`,
    });
    expect(wakeSpy).toHaveBeenCalledTimes(1);
    const wsEventTypes = broadcastSpy.mock.calls
      .map(([, frame]) => frame?.event_type)
      .filter((t): t is string => t === "message.created" || t === "message.completed");
    expect(wsEventTypes).toEqual(["message.created", "message.completed"]);

    // 2) WorkerPermissionCards in owner <-> ordinary Global Agent DM (c_ga_owner != c_pa):
    //    create() writes message.created('completed') and finish() mutates content + writes message.completed('completed').
    //    Must stay at exact 1 pa_source_events row so PA never hits InboxStore identity conflict.
    const cardCreated = sut.ctx.messaging.workerPermissions.create(sut.conn, {
      kind: "worker_permission_request",
      agent_id: "ga",
      session_id: "sess-ga",
      run_id: "run-ga",
      lifecycle_revision: 1,
      expires_at: Date.now() + 60_000,
      worker: { workerId: "w-1", runtime: "codex", label: "Worker" },
      permission_request: {
        request_id: "req-card-1",
        call_id: "call-1",
        tool_name: "Bash",
        question: "Allow ls?",
        tool_input: { command: "ls" },
        options: [],
      },
    });
    expect(all(sut.db, "SELECT event_id FROM pa_source_events WHERE message_id=?", cardCreated.message_id)).toHaveLength(1);
    const paPrincipal = { node_id: "n", owner_id: "o1", node_epoch: 1 };
    const obsBefore = sut.ctx.personal.observations(paPrincipal, { agent_id: "pa", binding_id: "b1", epoch: 1, limit: 20 });
    const cardObs = obsBefore.items.find((item: any) => item.message_id === cardCreated.message_id)!;
    expect(cardObs).toBeTruthy();
    sut.inbox.receive({
      agent_id: "pa",
      conversation_id: cardObs.conversation_id,
      relay_task_id: `pa-observation:b1:${cardObs.event_id}`,
      idempotency_key: `pa-observation:b1:${cardObs.event_id}`,
      lifecycle_revision: 1,
      metadata: { pa_observation: true, conversation_type: "direct", channel: "web" },
      message: cardObs.message,
    });
    sut.ctx.personal.acknowledge(paPrincipal, { agent_id: "pa", binding_id: "b1", epoch: 1, event_ids: [cardObs.event_id], stage: "processed" });
    sut.ctx.messaging.workerPermissions.finish(sut.ctx.messaging.message(cardCreated.message_id!), "deny");
    expect(all(sut.db, "SELECT event_id FROM pa_source_events WHERE message_id=?", cardCreated.message_id)).toHaveLength(1);
    const obsAfter = sut.ctx.personal.observations(paPrincipal, { agent_id: "pa", binding_id: "b1", epoch: 1, limit: 20 });
    expect(obsAfter.items.filter((item: any) => item.message_id === cardCreated.message_id)).toHaveLength(0);
  } finally {
    sut.close();
  }

  // 3) Legacy SQLite DB upgrade: pre-existing DB without dedupe_key column and WITH historical
  //    NULL-dedupe duplicate (binding_id, message_id) rows must open cleanly and deduplicate pre-upgrade messages.
  const legacyDir = mkdtempSync(join(tmpdir(), "im-legacy-obs-"));
  const legacyPath = join(legacyDir, "legacy.sqlite3");
  try {
    const legacySchema = readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8")
      .replace(/\s*dedupe_key TEXT,/g, "")
      .replace(/CREATE UNIQUE INDEX IF NOT EXISTS pa_source_events_dedupe[^\n]*\n/g, "")
      .replace(/,dedupe_key\)/g, ")")
      .replace(/,\s*CASE WHEN NEW\.message_id IS NOT NULL THEN 'message:'\|\|NEW\.message_id END/g, "");
    const raw = new DatabaseSync(legacyPath);
    raw.exec(legacySchema);
    raw.exec(`
      INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES
        ('u1','alice','Alice','o1','2026-12-10T00:00:00Z','active'),
        ('u_pa','agent:pa','PA','o1','2026-12-10T00:00:00Z','active'),
        ('u_ga','agent:ga','GA','o1','2026-12-10T00:00:00Z','active');
      INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,created_at,updated_at) VALUES
        ('pa','o1','n','PA','global','team','2026-12-10T00:00:00Z','2026-12-10T00:00:00Z'),
        ('ga','o1','n','GA','global','team','2026-12-10T00:00:00Z','2026-12-10T00:00:00Z');
      INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES
        ('c_pa','PA','direct','o1','u1','2026-12-10T00:00:00Z'),
        ('c_obs','Obs','direct','o1','u1','2026-12-10T00:00:00Z');
      INSERT INTO conversation_participants(conversation_id,user_id) VALUES
        ('c_pa','u1'),('c_pa','u_pa'),('c_obs','u1'),('c_obs','u_ga');
      INSERT INTO personal_agent_bindings VALUES
        ('b1','o1','u1','pa','n',1,'c_pa','PA','req','active',NULL,'2026-12-10T00:00:00Z');
      INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b1',1,'[]');
      INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES
        ('m_dup','c_obs','u_ga','agent','Old dup','completed','2026-12-10T00:00:00Z'),
        ('m_inflight','c_obs','u_ga','agent','Pre-upgrade card','completed','2026-12-10T00:00:00Z');
      INSERT INTO pa_source_events(binding_id,source_event_id,kind,conversation_id,message_id,policy_revision,state,created_at) VALUES
        ('b1',1,'message.created','c_obs','m_dup',1,'processed','2026-12-10T00:00:00Z'),
        ('b1',2,'message.completed','c_obs','m_dup',1,'processed','2026-12-10T00:00:00Z'),
        ('b1',3,'message.created','c_obs','m_inflight',1,'processed','2026-12-10T00:00:00Z');
    `);
    raw.close();

    const upgraded = openDatabase(legacyPath);
    try {
      // Historical duplicate rows survive without startup error
      expect(upgraded.prepare("SELECT count(*) n FROM pa_source_events WHERE message_id='m_dup'").get()).toEqual({ n: 2 });
      // Post-upgrade message.completed on pre-upgrade message (dedupe_key IS NULL) is still deduplicated by NOT EXISTS
      upgraded.prepare(
        "INSERT INTO conversation_events(conversation_id,message_id,event_type,delivery_status,payload_json,created_at) VALUES('c_obs','m_inflight','message.completed','completed','{}','2026-12-10T00:01:00Z')",
      ).run();
      expect(upgraded.prepare("SELECT count(*) n FROM pa_source_events WHERE message_id='m_inflight'").get()).toEqual({ n: 1 });
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(legacyDir, { recursive: true, force: true });
  }
});
