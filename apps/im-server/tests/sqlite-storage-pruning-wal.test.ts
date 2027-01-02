import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db.js";
import { PersonalActions } from "../src/personal-actions.js";
import { createServer } from "../src/server.js";
import {
  COMPACTED_PA_EVIDENCE_JSON,
  PA_OPERATION_EVIDENCE_TTL_MS,
  SQLITE_JOURNAL_SIZE_LIMIT_BYTES,
  SQLITE_RECLAIM_MIN_INTERVAL_MS,
  compactExpiredPaOperations,
  reclaimSqliteSpace,
} from "../src/sqlite-maintenance.js";
import { formatStartupError } from "../src/startup-error.js";
import { WorkRecords, pruneWorkSyncRedactions } from "../src/work-records.js";
import { WORK_STORAGE_BOUNDS } from "@nano/product-contracts/work-payload-bounds";

describe("IM SQLite storage pruning, WAL bounds & startup error logging (bugfix-1281)", () => {
  it("opens new DB with auto_vacuum=INCREMENTAL and journal_size_limit=64MiB, and drops retired usage zombie tables", () => {
    const dir = mkdtempSync(join(tmpdir(), "im-1281-db-"));
    const freshPath = join(dir, "fresh.sqlite3");
    const legacyPath = join(dir, "legacy.sqlite3");
    try {
      const fresh = openDatabase(freshPath);
      try {
        expect((fresh.prepare("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum).toBe(2);
        expect((fresh.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
        expect(
          (fresh.prepare("PRAGMA journal_size_limit").get() as { journal_size_limit: number }).journal_size_limit,
        ).toBe(SQLITE_JOURNAL_SIZE_LIMIT_BYTES);
      } finally {
        fresh.close();
      }

      // Seed legacy DB with retired usage_metrics & usage_receipts tables before openDatabase().
      const raw = new DatabaseSync(legacyPath);
      raw.exec(`
        CREATE TABLE usage_metrics(metric_id INTEGER PRIMARY KEY AUTOINCREMENT, total_tokens INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE usage_receipts(node_id TEXT NOT NULL, run_id TEXT NOT NULL, PRIMARY KEY(node_id, run_id));
        INSERT INTO usage_metrics(total_tokens) VALUES(42);
        INSERT INTO usage_receipts VALUES('n1', 'r1');
      `);
      raw.close();

      const upgraded = openDatabase(legacyPath);
      try {
        const remaining = upgraded
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('usage_metrics','usage_receipts')")
          .all();
        expect(remaining).toEqual([]);
        expect(
          (upgraded.prepare("PRAGMA journal_size_limit").get() as { journal_size_limit: number }).journal_size_limit,
        ).toBe(SQLITE_JOURNAL_SIZE_LIMIT_BYTES);
      } finally {
        upgraded.close();
      }
      // Idempotent second open.
      const reopened = openDatabase(legacyPath);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prunes superseded work_sync_redactions below receipt floor and on rolled-over journals while protecting active deletions", () => {
    const db = openDatabase(":memory:");
    try {
      new WorkRecords(db);
      const keep = WORK_STORAGE_BOUNDS.imWorkSyncReceiptsKeep;
      const throughSeq = keep + 50;

      // j0 is an older rolled-over journal; j1 is the node's current active journal.
      db.prepare("INSERT INTO agent_work_journals(node_id,journal_id,through_seq) VALUES(?,?,?)").run("n1", "j0", 5);
      db.prepare("INSERT INTO agent_work_journals(node_id,journal_id,through_seq) VALUES(?,?,?)").run("n1", "j1", throughSeq);
      db.prepare(
        `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at)
         VALUES('a-done','u1','n1','Done','global','2026-01-01','2026-01-01'),
               ('a-active','u1','n1','Active','global','2026-01-01','2026-01-01'),
               ('a-old-j','u1','n1','OldJ','global','2026-01-01','2026-01-01')`,
      ).run();
      db.prepare(
        `INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state)
         VALUES('a-done','op-done','r1','u1','n1',1,1,1,'deleted'),
               ('a-active','op-active','r2','u1','n1',1,1,1,'deleting'),
               ('a-old-j','op-old-j','r3','u1','n1',1,1,1,'deleted')`,
      ).run();

      const insertRedaction = db.prepare(
        "INSERT INTO work_sync_redactions(node_id,journal_id,seq,event_id,root_agent_id,operation_id) VALUES(?,?,?,?,?,?)",
      );
      // seq 10 <= throughSeq - keep (50): completed deletion -> prunable
      insertRedaction.run("n1", "j1", 10, "ev-done-old", "a-done", "op-done");
      // seq 20 <= throughSeq - keep (50): in-flight deletion -> MUST stay protected
      insertRedaction.run("n1", "j1", 20, "ev-active-old", "a-active", "op-active");
      // seq 60 > throughSeq - keep (50): within active retry window -> MUST stay protected
      insertRedaction.run("n1", "j1", 60, "ev-done-recent", "a-done", "op-done");
      // Superseded older journal j0 with completed deletion -> prunable on global sweep
      insertRedaction.run("n1", "j0", 1, "ev-superseded", "a-old-j", "op-old-j");

      // Scoped prune on (n1, j1) only deletes seq 10.
      expect(pruneWorkSyncRedactions(db, { nodeId: "n1", journalId: "j1", throughSeq })).toBe(1);
      const afterScoped = (db.prepare("SELECT event_id FROM work_sync_redactions ORDER BY event_id").all() as { event_id: string }[]).map(
        r => r.event_id,
      );
      expect(afterScoped).toEqual(["ev-active-old", "ev-done-recent", "ev-superseded"]);

      // Global sweep removes superseded j0 tombstone too while still protecting active deletion & recent window.
      expect(pruneWorkSyncRedactions(db)).toBe(1);
      const afterGlobal = (db.prepare("SELECT event_id FROM work_sync_redactions ORDER BY event_id").all() as { event_id: string }[]).map(
        r => r.event_id,
      );
      expect(afterGlobal).toEqual(["ev-active-old", "ev-done-recent"]);
    } finally {
      db.close();
    }
  });

  it("preserves redaction tombstones for a rolled-over journal not yet synced so WorkRecords.append accepts work_redacted", () => {
    const db = openDatabase(":memory:");
    try {
      const records = new WorkRecords(db);
      // Node previously synced old journal j0.
      db.prepare("INSERT INTO agent_work_journals(node_id,journal_id,through_seq) VALUES(?,?,?)").run("n1", "j0", 100);
      db.prepare(
        `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at)
         VALUES('a-new-j','u1','n1','NewJ','global','2026-01-01','2026-01-01')`,
      ).run();
      db.prepare(
        `INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state)
         VALUES('a-new-j','op-new-j','r-new','u1','n1',1,1,1,'deleted')`,
      ).run();
      // Node rolled over to fresh journal j1 (not yet in agent_work_journals) and registered redactions before j1's first sync.
      db.prepare(
        "INSERT INTO work_sync_redactions(node_id,journal_id,seq,event_id,root_agent_id,operation_id) VALUES(?,?,?,?,?,?)",
      ).run("n1", "j1", 1, "ev-j1-redacted", "a-new-j", "op-new-j");

      // Background sweep MUST NOT delete j1's tombstone (or j0's while j1 has through_seq=0).
      expect(pruneWorkSyncRedactions(db)).toBe(0);
      db.prepare("INSERT INTO agent_work_journals(node_id,journal_id,through_seq) VALUES(?,?,?)").run("n1", "j1", 0);
      expect(pruneWorkSyncRedactions(db)).toBe(0);
      expect(
        db.prepare("SELECT event_id FROM work_sync_redactions WHERE journal_id='j1'").all(),
      ).toEqual([{ event_id: "ev-j1-redacted" }]);

      // Subsequent first sync of j1 carrying work_redacted succeeds instead of throwing 409 work_redaction_required.
      const appended = records.append("n1", {
        journal_id: "j1",
        from_seq: 1,
        events: [
          {
            seq: 1,
            event_id: "ev-j1-redacted",
            root_agent_id: "a-new-j",
            session_id: "redacted",
            type: "work_redacted",
            payload: {},
          },
        ],
      });
      expect(appended.ack).toEqual({ journal_id: "j1", through_seq: 1 });

      // Once j1 has through_seq > 0, older j0 redactions can be pruned in bounded batches while j1 stays intact.
      const ins = db.prepare(
        "INSERT INTO work_sync_redactions(node_id,journal_id,seq,event_id,root_agent_id,operation_id) VALUES(?,?,?,?,?,?)",
      );
      ins.run("n1", "j0", 1, "ev-j0-1", "a-new-j", "op-new-j");
      ins.run("n1", "j0", 2, "ev-j0-2", "a-new-j", "op-new-j");
      ins.run("n1", "j0", 3, "ev-j0-3", "a-new-j", "op-new-j");
      expect(pruneWorkSyncRedactions(db, undefined, 2)).toBe(2);
      expect(pruneWorkSyncRedactions(db, undefined, 2)).toBe(1);
      expect(
        db.prepare("SELECT event_id FROM work_sync_redactions ORDER BY event_id").all(),
      ).toEqual([{ event_id: "ev-j1-redacted" }]);
    } finally {
      db.close();
    }
  });

  it("uses pa_operations_compaction partial index, throttles reclaimSqliteSpace, and defers hot-path ring-buffer reclaim", () => {
    const dir = mkdtempSync(join(tmpdir(), "im-1281-throttle-"));
    const dbPath = join(dir, "im.sqlite3");
    const db = openDatabase(dbPath);
    try {
      const plan = db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT operation_id FROM pa_operations
           WHERE evidence_json != '${COMPACTED_PA_EVIDENCE_JSON}'
             AND state IN ('confirmed','invalidated','not_sent')
             AND octet_length(evidence_json) > ?
             AND (datetime(created_at) < datetime(?) OR (state IN ('invalidated','not_sent') AND expires_at IS NOT NULL AND datetime(expires_at) < datetime(?)))
           LIMIT ?`,
        )
        .all(128, "2026-12-13T00:00:00.000Z", "2026-12-20T00:00:00.000Z", 200) as Array<{ detail: string }>;
      expect(plan.some(step => step.detail.includes("pa_operations_compaction"))).toBe(true);

      const t0 = 1_700_000_000_000;
      expect(reclaimSqliteSpace(db, { nowMs: t0 })).toBe(true);
      expect(reclaimSqliteSpace(db, { nowMs: t0 + 1_000 })).toBe(false);
      expect(reclaimSqliteSpace(db, { nowMs: t0 + SQLITE_RECLAIM_MIN_INTERVAL_MS })).toBe(true);
      expect(reclaimSqliteSpace(db, { nowMs: t0 + SQLITE_RECLAIM_MIN_INTERVAL_MS + 1, force: true })).toBe(true);

      const records = new WorkRecords(db);
      db.prepare(
        "INSERT INTO agent_work_sessions VALUES('s1','a1','n1','global_main',NULL,'{\"scope\":\"global_main\"}')",
      ).run();
      for (let i = 1; i <= 5; i++) {
        db.prepare("INSERT INTO agent_work_turns VALUES('s1',?,?,?)").run(
          `t-${i}`,
          i,
          JSON.stringify({ status: "completed", started_at: "2026-01-01T00:00:00.000Z", finished_at: "2026-01-01T00:00:01.000Z" }),
        );
      }
      const pruned = records.pruneAgentRingBuffer("a1", { maxTurns: 1, mainTurns: 1 });
      expect(pruned.evictedTurns).toBe(4);
      // Hot-path prune defers WAL/freelist reclamation to periodic maintenance instead of fsyncing inline.
      expect(records.consumeReclaimPending()).toBe(true);
      expect(records.consumeReclaimPending()).toBe(false);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("compacts bulky evidence_json on expired terminal pa_operations while preserving idempotent prepare/review retries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "im-1281-pa-"));
    const dbPath = join(dir, "im.sqlite3");
    const app = await createServer({ dbPath, publicUrl: "http://127.0.0.1:8080" });
    try {
      const db = app.im.db;
      const nowMs = Date.parse("2026-12-20T00:00:00Z");
      const oldIso = new Date(nowMs - PA_OPERATION_EVIDENCE_TTL_MS - 60_000).toISOString();
      const freshIso = new Date(nowMs - 60_000).toISOString();
      const bulkyEvidence = JSON.stringify({
        recipient: { name: "Group", members: [] },
        payload: { content: "hello", attachment_snapshots: [] },
        padding: "E".repeat(4_096),
      });
      const payloadJson = JSON.stringify({ representation: "self", content: "hello", attachments: [], attachment_snapshots: [] });

      const ins = db.prepare(
        `INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,message_id,expires_at,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      // 1) Old confirmed -> compact
      ins.run("op-old-confirmed", "b1", "rk-1", 1, 0, "c1", "[]", payloadJson, "dig-1", bulkyEvidence, "confirmed", "msg-1", null, oldIso);
      // 2) Fresh confirmed (<7d) -> keep intact
      ins.run("op-fresh-confirmed", "b1", "rk-2", 1, 0, "c1", "[]", payloadJson, "dig-2", bulkyEvidence, "confirmed", "msg-2", null, freshIso);
      // 3) Old prepared (non-terminal) -> keep intact
      ins.run("op-old-prepared", "b1", "rk-3", 1, 0, "c1", "[]", payloadJson, "dig-3", bulkyEvidence, "prepared", null, null, oldIso);
      // 4) Expired invalidated -> compact
      ins.run("op-exp-invalidated", "b1", "rk-4", 1, 0, "c1", "[]", payloadJson, "dig-4", bulkyEvidence, "invalidated", null, freshIso, freshIso);

      const compacted = compactExpiredPaOperations(db, { nowMs });
      expect(compacted).toBe(2);

      const rows = new Map(
        (db.prepare("SELECT operation_id, evidence_json, payload_digest, message_id FROM pa_operations").all() as Array<{
          operation_id: string;
          evidence_json: string;
          payload_digest: string;
          message_id: string | null;
        }>).map(r => [r.operation_id, r]),
      );
      expect(rows.get("op-old-confirmed")?.evidence_json).toBe(COMPACTED_PA_EVIDENCE_JSON);
      expect(rows.get("op-old-confirmed")?.payload_digest).toBe("dig-1");
      expect(rows.get("op-old-confirmed")?.message_id).toBe("msg-1");
      expect(rows.get("op-exp-invalidated")?.evidence_json).toBe(COMPACTED_PA_EVIDENCE_JSON);
      expect(rows.get("op-fresh-confirmed")?.evidence_json).toBe(bulkyEvidence);
      expect(rows.get("op-old-prepared")?.evidence_json).toBe(bulkyEvidence);

      // PersonalActions.project() safely handles compacted evidence without crashing on attachment_snapshots.
      const actions = new PersonalActions(app.im.personal!);
      const compactedRow = db.prepare("SELECT * FROM pa_operations WHERE operation_id='op-old-confirmed'").get() as Record<string, unknown>;
      const projected = actions.project(compactedRow);
      expect(projected.state).toBe("confirmed");
      expect(projected.evidence).toEqual({ compacted: true });

      // slimLegacyBatch also reclaims WAL cleanly after compacting rows.
      const walPath = `${dbPath}-wal`;
      db.prepare("UPDATE pa_operations SET created_at=? WHERE operation_id='op-fresh-confirmed'").run(oldIso);
      const slimmed = app.im.gateway.work.slimLegacyBatch(10);
      expect(slimmed).toBeGreaterThanOrEqual(1);
      expect(existsSync(walPath) ? statSync(walPath).size : 0).toBe(0);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("formats IM server startup errors with timestamp, SQLite errcode/code, message, and stack trace", () => {
    const sqliteErr = Object.assign(new Error("database or disk is full"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 13,
      errstr: "database or disk is full",
    });
    const formatted = formatStartupError(sqliteErr, "2026-12-20T01:02:03.000Z");
    expect(formatted).toContain("[2026-12-20T01:02:03.000Z]");
    expect(formatted).toContain("code=ERR_SQLITE_ERROR");
    expect(formatted).toContain("errcode=13");
    expect(formatted).toContain("errstr=database or disk is full");
    expect(formatted).toContain("database or disk is full");
    expect(formatted).toContain("Error: database or disk is full");

    const nonError = formatStartupError("unexpected crash", "2026-12-20T01:02:03.000Z");
    expect(nonError).toBe("[2026-12-20T01:02:03.000Z] IM server startup failed: unexpected crash");
  });
});
