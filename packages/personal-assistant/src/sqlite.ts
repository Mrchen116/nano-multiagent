import type { DatabaseSync } from 'node:sqlite';

let savepointCounter = 0;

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
