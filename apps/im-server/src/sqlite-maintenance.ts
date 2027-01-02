import type { DatabaseSync } from "node:sqlite";
import { all, transaction } from "./context.js";

/** Upper bound (64 MiB) for SQLite WAL truncation after checkpoints. */
export const SQLITE_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;
/** Bounded freelist page count reclaimed per incremental vacuum pass. */
export const SQLITE_INCREMENTAL_VACUUM_PAGES = 1_000;
/** Retention window (7 days) before stripping bulky review evidence from terminal PA operations. */
export const PA_OPERATION_EVIDENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Compact sentinel persisted in `pa_operations.evidence_json` after terminal compaction. */
export const COMPACTED_PA_EVIDENCE_JSON = '{"compacted":true}';
const PA_EVIDENCE_COMPACT_MIN_BYTES = 128;

/** Reclaim bounded freelist pages and non-blockingly truncate WAL after a prune batch.
 *
 * Must run outside any open write transaction. Temporarily sets `busy_timeout=0` so a
 * concurrent external reader never stalls the event loop waiting for a WAL lock.
 */
export function reclaimSqliteSpace(
  db: DatabaseSync,
  pages = SQLITE_INCREMENTAL_VACUUM_PAGES,
): void {
  if (db.isTransaction) return;
  let prevTimeout = 5000;
  try {
    const row = db.prepare("PRAGMA busy_timeout").get() as { timeout?: number } | undefined;
    if (typeof row?.timeout === "number" && Number.isFinite(row.timeout)) {
      prevTimeout = row.timeout;
    }
    db.exec("PRAGMA busy_timeout=0");
  } catch {
    return;
  }
  try {
    try {
      const mode = (db.prepare("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | undefined)?.auto_vacuum;
      if (mode === 2) {
        db.exec(`PRAGMA incremental_vacuum(${Math.max(1, Math.floor(pages))})`);
      }
    } catch {
      // Best-effort freelist reclamation; never fail a completed maintenance batch.
    }
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // Best-effort WAL truncation; auto-checkpoint and journal_size_limit still bound growth.
    }
  } finally {
    try {
      db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(prevTimeout))}`);
    } catch {
      // Connection closed.
    }
  }
}

/** Compact bulky `evidence_json` payloads on terminal/expired PA operations while preserving
 * idempotency keys, `payload_json`, `payload_digest`, and delivery receipts.
 */
export function compactExpiredPaOperations(
  db: DatabaseSync,
  options?: { nowMs?: number; ttlMs?: number; limit?: number },
): number {
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? PA_OPERATION_EVIDENCE_TTL_MS;
  const limit = Math.max(1, options?.limit ?? 200);
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - ttlMs).toISOString();
  const candidates = all(
    db,
    `SELECT operation_id FROM pa_operations
     WHERE evidence_json != ?
       AND octet_length(evidence_json) > ?
       AND (
         (state IN ('confirmed','invalidated','not_sent') AND datetime(created_at) < datetime(?))
         OR (state IN ('invalidated','not_sent') AND expires_at IS NOT NULL AND datetime(expires_at) < datetime(?))
       )
     LIMIT ?`,
    COMPACTED_PA_EVIDENCE_JSON,
    PA_EVIDENCE_COMPACT_MIN_BYTES,
    cutoffIso,
    nowIso,
    limit,
  ) as Array<{ operation_id: string }>;
  if (candidates.length === 0) return 0;
  transaction(db, () => {
    const update = db.prepare("UPDATE pa_operations SET evidence_json=? WHERE operation_id=?");
    for (const row of candidates) {
      update.run(COMPACTED_PA_EVIDENCE_JSON, row.operation_id);
    }
  });
  return candidates.length;
}
