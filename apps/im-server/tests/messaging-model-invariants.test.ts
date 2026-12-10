import fc from "fast-check";
import { expect, it } from "vitest";
import { one } from "../src/context.js";
import {
  createInitialModel,
  messagingCommands,
  RealMessagingSUT,
} from "./messaging-model-oracle.js";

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
