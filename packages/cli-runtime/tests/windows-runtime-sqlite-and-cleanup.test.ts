import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HostCredentialVault,
  HostEventLedger,
  HostScheduler,
  MemoryDocuments,
  RuntimeHandoffStore,
  createNodeDocumentFileSystem,
  recordCheck,
  requiresRepair,
  resolveBrowserUploadFile,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  delete process.env.NANO_BROWSER_PAIRING_FILE;
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
  }
});

describe('Unit 1213: Windows SQLite busy_timeout, 8.3 short-path upload guard, and watcher cleanup', () => {
  it('configures PRAGMA busy_timeout = 5000 on all four cli-runtime SQLite WAL databases', async () => {
    const dir = await makeTempDir('nano-sqlite-busy-');

    const vault = new HostCredentialVault({ nodeStateDir: join(dir, 'vault-state') });
    const ledger = new HostEventLedger(join(dir, 'agent-ledger'));
    const handoffs = new RuntimeHandoffStore(join(dir, 'handoff-state'));
    const scheduler = new HostScheduler({
      resolveAgentHome: agentId => join(dir, 'sched', agentId),
      onTrigger: async () => ({ status: 'delivered' as const }),
    });

    try {
      const vaultDb = (vault as unknown as { db: DatabaseSync }).db;
      const ledgerDb = (ledger as unknown as { db: DatabaseSync }).db;
      const handoffDb = (handoffs as unknown as { db: DatabaseSync }).db;

      expect(vaultDb.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
      expect(ledgerDb.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
      expect(handoffDb.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });

      // Trigger per-agent scheduler DB initialization and verify its busy_timeout.
      expect((await scheduler.list('agent-busy')).items).toEqual([]);
      const schedDb = (scheduler as unknown as { dbs: Map<string, DatabaseSync> }).dbs.get('agent-busy');
      expect(schedDb).toBeDefined();
      expect(schedDb!.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });

      // Verify HostEventLedger.deletionSessionIds (read-only connection) works with PRAGMA busy_timeout = 5000.
      ledger.ensureSession({
        sessionId: 'sess-ro-1',
        agentId: 'agent-ro',
        conversationId: 'conv-1',
        mainRuntime: 'codex_cli',
        revision: 'rev-1',
        cwd: dir,
        ownerId: 'owner-1',
      });
      expect(HostEventLedger.deletionSessionIds(join(dir, 'agent-ledger'), 'agent-ro')).toEqual(['sess-ro-1']);
    } finally {
      vault.close();
      ledger.close();
      handoffs.close();
      scheduler.stop();
    }
  });

  it('blocks browser uploadFile bypass via Windows 8.3 short paths using canonical native resolution', async () => {
    const dir = await makeTempDir('nano-upload-83-');
    const privateDir = join(dir, 'NanoBrowserPrivate');
    await mkdir(privateDir, { recursive: true });
    const pairingFile = join(privateDir, 'pairing.json');
    const allowedFile = join(dir, 'allowed.txt');
    await writeFile(pairingFile, '{"id":"pair-1","profile":"Default","token":"abcdefghijklmnopqrst"}', 'utf8');
    await writeFile(allowedFile, 'safe content', 'utf8');

    // Legitimate workspace file outside the private pairing directory succeeds (expanding real 8.3 paths on Windows).
    const resolvedAllowed = await resolveBrowserUploadFile(dir, 'allowed.txt', { privateFile: pairingFile });
    const expectedAllowed = (process.platform === 'win32' ? realpathSync.native(allowedFile) : allowedFile).replace(
      /^\\\\\?\\/,
      '',
    );
    expect(resolvedAllowed.toLowerCase()).toBe(expectedAllowed.toLowerCase());

    // Direct access to the pairing file (even with mismatched casing on Windows) is blocked.
    const directInput =
      process.platform === 'win32'
        ? join('nanobrowserprivate', 'PAIRING.JSON')
        : join('NanoBrowserPrivate', 'pairing.json');
    await expect(
      resolveBrowserUploadFile(dir, directInput, { privateFile: pairingFile }),
    ).rejects.toThrow('Node-private browser data cannot be uploaded.');

    // Simulate a Windows 8.3 short path (`NANOBR~1\pairing.json`) that realpath.native expands
    // to `\\?\<dir>\NanoBrowserPrivate\pairing.json`.
    const shortInput = join(dir, 'NANOBR~1', 'pairing.json');
    await expect(
      resolveBrowserUploadFile(dir, shortInput, {
        privateFile: pairingFile,
        platform: 'win32',
        canonicalize: async target => {
          if (target.includes('NANOBR~1')) {
            return '\\\\?\\' + pairingFile;
          }
          return target;
        },
      }),
    ).rejects.toThrow('Node-private browser data cannot be uploaded.');
  });

  it('waits for the recursive fs.watch handle to close in MemoryDocuments.close() so immediate rm succeeds without EBUSY', async () => {
    const workspace = await makeTempDir('nano-memdoc-close-');
    const fs = createNodeDocumentFileSystem();
    const docs = await MemoryDocuments.open(workspace, 'personal', fs);

    await docs.apply({
      operationId: 'win-close-test',
      path: 'knowledge/note.md',
      beforeHash: null,
      content: 'Close cleanly on Windows.',
    });
    await docs.close();

    // Immediately remove the watched directory with zero retries; a lingering watcher handle causes EBUSY on Windows.
    await rm(workspace, { recursive: true });
  });

  it('persists browser pairing status via recordCheck with Windows retryable atomic rename', async () => {
    const dir = await makeTempDir('nano-record-check-');
    const pairingFile = join(dir, 'pairing.json');
    process.env.NANO_BROWSER_PAIRING_FILE = pairingFile;

    await recordCheck('conn-1', 'reconnect');
    expect(await requiresRepair('conn-1')).toBe(true);
    await recordCheck('conn-1', 'verified');
    expect(await requiresRepair('conn-1')).toBe(false);
  });
});
