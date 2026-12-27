import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CliMainRuntime,
  computeDreamingNightlyStatus,
  createNodeDocumentFileSystem,
  evaluateDreamingTiming,
  HostEventLedger,
  MemoryDocuments,
  resolveInitialDreamingCycles,
} from '../src/index.js';
import { summarizeAttachments } from '../src/ledger/dreaming-sources.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await chmod(dir, 0o755).catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Unit 2: Windows memory CRLF, dirty retention, cold Dreaming handoff, and ledger sanitization', () => {
  it('pins core.autocrlf=false in new and legacy memory repos so CRLF pages record versions cleanly', async () => {
    const agentHome = await makeTempDir('nano-mem-crlf-');
    const prevCount = process.env.GIT_CONFIG_COUNT;
    const prevKey = process.env.GIT_CONFIG_KEY_0;
    const prevVal = process.env.GIT_CONFIG_VALUE_0;
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_KEY_0 = 'core.autocrlf';
    process.env.GIT_CONFIG_VALUE_0 = 'true';

    let docs: MemoryDocuments | undefined;
    try {
      const fs = createNodeDocumentFileSystem();
      docs = await MemoryDocuments.open(agentHome, 'personal', fs);

      // Local repo config must pin core.autocrlf=false even under global autocrlf=true.
      const localAutocrlf = execFileSync('git', ['config', '--local', '--get', 'core.autocrlf'], {
        cwd: docs.root,
        encoding: 'utf8',
      }).trim();
      expect(localAutocrlf).toBe('false');

      const before = await docs.versions();
      const batch = await docs.batchStart();
      const pagePath = join(docs.root, 'entities', 'win-note.md');
      await mkdir(join(docs.root, 'entities'), { recursive: true });
      const crlfContent = '# Windows Note\r\n\r\nLine 1\r\nLine 2\r\n';
      await writeFile(pagePath, crlfContent, 'utf8');

      // Simulate an agent committing via bare `git add` + `git commit` inside memory/.
      execFileSync('git', ['add', 'entities/win-note.md'], { cwd: docs.root });
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'Add CRLF page'], {
        cwd: docs.root,
      });

      const observed = await docs.observeBatch(before, 'run-crlf', true);
      const receipt = observed.receipts.find(r => r.path === 'entities/win-note.md');
      expect(receipt).toMatchObject({ saved: true, versionRecorded: true });
      expect(await docs.repositoryIssues()).toEqual([]);

      // Rollback must leave repo clean with exact hashes.
      await docs.rollbackBatch(batch);
      expect(await docs.repositoryIssues()).toEqual([]);
      await docs.close();
      docs = undefined;

      // Legacy repo with core.autocrlf=true in .git/config must be migrated to false on open().
      execFileSync('git', ['config', '--local', 'core.autocrlf', 'true'], { cwd: join(agentHome, 'memory') });
      docs = await MemoryDocuments.open(agentHome, 'personal', fs);
      const migratedAutocrlf = execFileSync('git', ['config', '--local', '--get', 'core.autocrlf'], {
        cwd: docs.root,
        encoding: 'utf8',
      }).trim();
      expect(migratedAutocrlf).toBe('false');
    } finally {
      await docs?.close();
      if (prevCount === undefined) delete process.env.GIT_CONFIG_COUNT; else process.env.GIT_CONFIG_COUNT = prevCount;
      if (prevKey === undefined) delete process.env.GIT_CONFIG_KEY_0; else process.env.GIT_CONFIG_KEY_0 = prevKey;
      if (prevVal === undefined) delete process.env.GIT_CONFIG_VALUE_0; else process.env.GIT_CONFIG_VALUE_0 = prevVal;
    }
  });

  it('retains dirty state after transient non-ENOENT read error so next versions() returns updated hash', async () => {
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    if (isRoot) return;

    const agentHome = await makeTempDir('nano-mem-dirty-');
    const docs = await MemoryDocuments.open(agentHome, 'personal', createNodeDocumentFileSystem());
    const pagePath = join(docs.root, 'entities', 'alice.md');
    try {
      await mkdir(join(docs.root, 'entities'), { recursive: true });
      await writeFile(pagePath, '# Alice\n\nold\n', 'utf8');
      await docs.refresh();
      const oldVersions = await docs.versions();
      const oldHash = oldVersions['entities/alice.md'];
      expect(oldHash).toBeTruthy();

      await writeFile(pagePath, '# Alice\n\nnew-content\n', 'utf8');
      await docs.invalidate('entities/alice.md');

      // Block read to simulate transient Windows EBUSY/EACCES.
      await chmod(pagePath, 0o000);
      await expect(docs.versions()).rejects.toThrow();

      // Release lock without touching file again; next versions() MUST re-read and observe new hash.
      await chmod(pagePath, 0o644);
      const nextVersions = await docs.versions();
      expect(nextVersions['entities/alice.md']).toBeTruthy();
      expect(nextVersions['entities/alice.md']).not.toBe(oldHash);
    } finally {
      await chmod(pagePath, 0o644).catch(() => {});
      await docs.close();
    }
  });

  it('preserves missed overnight Dreaming catch-up across cold CLI harness switch while keeping day-0 & warm merge invariants', async () => {
    const nowMs = Date.parse('2026-12-26T04:00:00Z');
    const lastSuccess = Date.parse('2026-12-25T03:05:00Z');
    const incomingMissed = {
      lastCompletedCycle: '2026-12-25',
      lastConsolidatedCycle: '2026-12-25',
      lastSuccessAutomatic: lastSuccess,
      integratedTaskContextIds: ['task-1'],
    };

    // Pure schedule helper checks: cold with history, consolidated-only, and day-0 empty snapshot.
    const coldWithHistory = resolveInitialDreamingCycles({ nowMs, timeZone: 'UTC', anchorHour: 3, handoff: incomingMissed });
    expect(coldWithHistory.lastCompletedCycle).toBe('2026-12-25');
    expect(coldWithHistory.lastConsolidatedCycle).toBe('2026-12-25');
    const coldConsolidatedOnly = resolveInitialDreamingCycles({
      nowMs,
      timeZone: 'UTC',
      anchorHour: 3,
      handoff: { lastConsolidatedCycle: '2026-12-25' },
    });
    expect(coldConsolidatedOnly.lastCompletedCycle).toBe('2026-12-26');
    expect(coldConsolidatedOnly.lastConsolidatedCycle).toBe('2026-12-25');
    const coldEmpty = resolveInitialDreamingCycles({ nowMs, timeZone: 'UTC', anchorHour: 3, handoff: {} });
    expect(coldEmpty.lastCompletedCycle).toBe('2026-12-26');

    // End-to-end CliMainRuntime cold importDreamingHandoff check.
    const agentHome = await makeTempDir('nano-cli-handoff-');
    const runtime = new CliMainRuntime({
      ownerId: 'owner-1',
      ownerTimezone: 'UTC',
      now: () => nowMs,
    } as never);
    try {
      runtime.registerAgent({
        agentId: 'agent-1',
        name: 'PA',
        workspace: agentHome,
        agentHome,
        mainRuntime: 'codex',
        personal: true,
        mode: 'global',
        knowledge: { dreaming: { enabled: true, nightlyHour: 3 } },
      } as never);

      await runtime.importDreamingHandoff('agent-1', incomingMissed);
      const exported = runtime.exportDreamingHandoff('agent-1');
      expect(exported?.lastCompletedCycle).toBe('2026-12-25');
      expect(exported?.lastConsolidatedCycle).toBe('2026-12-25');
      expect(exported?.lastSuccessAutomatic).toBe(lastSuccess);

      const timing = evaluateDreamingTiming({
        settings: { enabled: true, nightlyHour: 3 },
        state: {
          activationAt: lastSuccess,
          lastSuccessAutomatic: lastSuccess,
          lastCompletedCycle: exported!.lastCompletedCycle,
          lastConsolidatedCycle: exported!.lastConsolidatedCycle,
          failures: 0,
        },
        nowMs,
        timeZone: 'UTC',
      });
      expect(timing.dueAt).toBeLessThanOrEqual(nowMs);
      const nightly = computeDreamingNightlyStatus({
        enabled: true,
        active: false,
        settings: { enabled: true, nightlyHour: 3 },
        state: {
          activationAt: lastSuccess,
          lastSuccessAutomatic: lastSuccess,
          lastCompletedCycle: exported!.lastCompletedCycle,
          lastConsolidatedCycle: exported!.lastConsolidatedCycle,
          failures: 0,
        },
        nowMs,
        timeZone: 'UTC',
      });
      expect(nightly.completed).toBe(false);
    } finally {
      await runtime.close?.().catch(() => {});
    }
  });

  it('sanitizes Windows illegal chars in exportTranscript and strips Windows backslash paths in Dreaming attachment summaries', async () => {
    const agentHome = await makeTempDir('nano-ledger-win-');
    const ledger = new HostEventLedger(agentHome);
    try {
      ledger.appendEvent('global:agent-1', 1, 'user/message', { content: 'hello' });
      const outPath = ledger.exportTranscript('global:agent-1');
      expect(basename(outPath)).toBe('global_agent-1.txt');
      expect(await readFile(outPath, 'utf8')).toContain('# Session global:agent-1');

      const reservedPath = ledger.exportTranscript('CON');
      expect(basename(reservedPath)).toBe('_CON.txt');

      const summary = summarizeAttachments({
        files: [
          'C:\\Users\\Alice\\Private\\report.pdf',
          { path: 'D:\\Secret\\folder\\diagram.png', mime_type: 'image/png' },
        ],
      });
      expect(summary).toContain('report.pdf');
      expect(summary).toContain('diagram.png (image/png)');
      expect(summary).not.toContain('C:\\Users\\Alice');
      expect(summary).not.toContain('D:\\Secret');
    } finally {
      ledger.close();
    }
  });
});
