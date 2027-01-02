import type { DatabaseSync } from 'node:sqlite';

let savepointCounter = 0;

/** Upper bound (64 MiB) for SQLite WAL truncation after checkpoints. */
export const SQLITE_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;
/** Bounded freelist page count reclaimed per incremental vacuum pass. */
export const SQLITE_INCREMENTAL_VACUUM_PAGES = 1_000;
/** Minimum interval (5 minutes) between automatic space reclaims on the same SQLite handle. */
export const SQLITE_RECLAIM_MIN_INTERVAL_MS = 5 * 60 * 1000;

const lastReclaimAt = new WeakMap<DatabaseSync, number>();

/** Controls bounded freelist vacuum and WAL truncation throttling on a SQLite connection. */
export interface ReclaimSqliteSpaceOptions {
  pages?: number;
  /** Bypass the per-connection throttle window (for one-time migrations, periodic sweeps, or tests). */
  force?: boolean;
  /** Minimum interval in milliseconds between automatic reclaims on the same handle. */
  minIntervalMs?: number;
  /** Injectable wall-clock timestamp in milliseconds (defaults to `Date.now()`). */
  nowMs?: number;
}

/** Apply WAL, incremental auto_vacuum, and journal_size_limit pragmas on open.
 *
 * `auto_vacuum=INCREMENTAL` must run before `journal_mode=WAL` so brand-new databases
 * initialize page 1 with `auto_vacuum=2`; on existing `auto_vacuum=0` databases it is a
 * harmless no-op until a one-time offline `VACUUM` runs.
 */
export function configureSqliteWalPragmas(
  db: DatabaseSync,
  options: { synchronous?: 'FULL' | 'NORMAL'; foreignKeys?: boolean } = {},
): void {
  const pragmas = [
    'PRAGMA busy_timeout=5000',
    'PRAGMA auto_vacuum=INCREMENTAL',
    'PRAGMA journal_mode=WAL',
    `PRAGMA journal_size_limit=${SQLITE_JOURNAL_SIZE_LIMIT_BYTES}`,
  ];
  if (options.synchronous) pragmas.push(`PRAGMA synchronous=${options.synchronous}`);
  if (options.foreignKeys) pragmas.push('PRAGMA foreign_keys=ON');
  db.exec(`${pragmas.join('; ')};`);
}

/** Reclaim bounded freelist pages and non-blockingly truncate WAL after a prune batch.
 *
 * Must run outside any open write transaction. Throttles automatic calls per `DatabaseSync`
 * handle (`SQLITE_RECLAIM_MIN_INTERVAL_MS`) so hot paths do not trigger repeated fsyncs, and
 * temporarily sets `busy_timeout=0` so a concurrent external reader never stalls the event loop.
 *
 * Returns `true` when reclamation ran, or `false` when skipped due to an active transaction,
 * throttle window, or closed connection.
 */
export function reclaimSqliteSpace(
  db: DatabaseSync,
  pagesOrOptions: number | ReclaimSqliteSpaceOptions = SQLITE_INCREMENTAL_VACUUM_PAGES,
): boolean {
  if (db.isTransaction) return false;
  const opts = typeof pagesOrOptions === 'number' ? { pages: pagesOrOptions } : pagesOrOptions;
  const pages = opts.pages ?? SQLITE_INCREMENTAL_VACUUM_PAGES;
  const force = opts.force === true;
  const minIntervalMs = opts.minIntervalMs ?? SQLITE_RECLAIM_MIN_INTERVAL_MS;
  const nowMs = opts.nowMs ?? Date.now();
  if (!force) {
    const prev = lastReclaimAt.get(db);
    if (prev !== undefined && nowMs - prev < minIntervalMs) return false;
  }
  let prevTimeout = 5000;
  try {
    const row = db.prepare('PRAGMA busy_timeout').get() as { timeout?: number } | undefined;
    if (typeof row?.timeout === 'number' && Number.isFinite(row.timeout)) {
      prevTimeout = row.timeout;
    }
    db.exec('PRAGMA busy_timeout=0');
  } catch {
    return false;
  }
  lastReclaimAt.set(db, nowMs);
  try {
    try {
      const mode = (db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum?: number } | undefined)?.auto_vacuum;
      if (mode === 2) {
        db.exec(`PRAGMA incremental_vacuum(${Math.max(1, Math.floor(pages))})`);
      }
    } catch {
      // Best-effort freelist reclamation; never fail a completed prune on transient busy locks.
    }
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // Best-effort WAL truncation; auto-checkpoint and journal_size_limit still bound growth.
    }
    return true;
  } finally {
    try {
      db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(prevTimeout))}`);
    } catch {
      // Connection closed.
    }
  }
}

/** Commit a synchronous update while holding the SQLite write lock (reentrant via SAVEPOINT). */
export function writeTransaction<T>(db: DatabaseSync, update: () => T): T {
  if (db.isTransaction) {
    const sp = `nano_sp_${++savepointCounter}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const result = update();
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (error) {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
      throw error;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = update();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
