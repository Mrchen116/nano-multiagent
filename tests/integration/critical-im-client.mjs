// Exercise the Python driver against this checkout's IM, without booting a model or a node.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createServer } from '../../apps/im-server/lib/server.js';

const dir = await mkdtemp(join(tmpdir(), 'critical-im-wire-'));
try {
  const app = await createServer({
    dbPath: join(dir, 'im.sqlite3'), uploadDir: join(dir, 'uploads'),
    publicUrl: 'http://127.0.0.1', jwtSecret: 'isolated-critical-path-test-only-signing-key', mailer: null,
  });
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    await promisify(execFile)('python', ['-m', 'tests.e2e.critical_paths._wire_check', url], { timeout: 20000 });
  } finally {
    await app.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
