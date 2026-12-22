import {existsSync} from 'node:fs';
import {openDatabase} from '../../src/db.js';

/** Materialize the empty schema in one write instead of syncing each DDL statement on NTFS. */
export function seedDatabaseFile(path: string, options?: Parameters<typeof openDatabase>[1]) {
  // Upgrade fixtures deliberately supply an older database for createServer to migrate.
  if (existsSync(path)) return path;
  const seed = openDatabase(':memory:', options);
  try {
    seed.prepare('VACUUM INTO ?').run(path);
  } finally {
    seed.close();
  }
  return path;
}
