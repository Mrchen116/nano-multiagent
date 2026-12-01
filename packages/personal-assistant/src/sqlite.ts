import type { DatabaseSync } from 'node:sqlite';

/** Commit a synchronous update while holding the SQLite write lock. */
export function writeTransaction<T>(db: DatabaseSync, update: () => T): T {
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
