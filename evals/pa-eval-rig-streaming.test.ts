import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportSandboxArchive, forEachJsonlRow } from './pa-eval-rig.js';
import { countWaitingRefreshes } from './triggerbench/service.js';

describe('evals streaming JSONL helpers', () => {
  it('streams JSONL rows via forEachJsonlRow and skips blank or malformed lines by default', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pa-rig-stream-'));
    try {
      const missingPath = join(root, 'does-not-exist.jsonl');
      const seenMissing: unknown[] = [];
      await forEachJsonlRow(missingPath, row => {
        seenMissing.push(row);
      });
      expect(seenMissing).toEqual([]);

      const jsonlPath = join(root, 'requests.jsonl');
      await writeFile(
        jsonlPath,
        [
          JSON.stringify({ sessionId: 's1', n: 1 }),
          '',
          '   ',
          '{"sessionId":"truncated',
          JSON.stringify([1, 2, 3]),
          JSON.stringify({ sessionId: 's2', n: 2 }),
        ].join('\n'),
        'utf8',
      );

      const rows: Array<Record<string, unknown>> = [];
      await forEachJsonlRow(jsonlPath, row => {
        rows.push(row);
      });
      expect(rows).toEqual([
        { sessionId: 's1', n: 1 },
        { sessionId: 's2', n: 2 },
      ]);

      await expect(
        forEachJsonlRow(jsonlPath, () => {}, { ignoreMalformed: false }),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('streams audit/requests.jsonl in exportSandboxArchive and tolerates malformed trailing lines', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pa-rig-archive-'));
    try {
      const sandboxDir = join(root, 'sandbox');
      const archiveDir = join(root, 'archive');
      await mkdir(join(sandboxDir, 'audit'), { recursive: true });
      await mkdir(join(sandboxDir, 'workspace', '.nanoassistant', 'memory'), { recursive: true });
      await writeFile(join(sandboxDir, 'im.sqlite'), 'sqlite-stub', 'utf8');
      await writeFile(
        join(sandboxDir, 'workspace', '.nanoassistant', 'memory', 'MEMORY.md'),
        '# Personal memory\n',
        'utf8',
      );
      await writeFile(
        join(sandboxDir, 'audit', 'requests.jsonl'),
        [
          JSON.stringify({ sessionId: 'sess-root', isDream: false }),
          JSON.stringify({ sessionId: 'sess-root', isDream: false }),
          JSON.stringify({ sessionId: 'dreaming-001', isDream: true }),
          JSON.stringify({ sessionId: 'sub-worker-1', isDream: false }),
          '{"sessionId":"partial-crash-line',
        ].join('\n'),
        'utf8',
      );

      const exported = await exportSandboxArchive({
        archiveDir,
        sandboxDir,
        identity: {
          agentId: 'pa_tb_001',
          ownerId: 'owner_tb_001',
          conversationId: 'conv_tb_001',
          rootSessionId: 'sess-root',
        },
        stage: 'lifecycle',
        timezone: 'UTC',
        taskId: 'tb_001',
      });
      expect(exported).toBe(archiveDir);

      const manifest = JSON.parse(await readFile(join(archiveDir, 'archive.json'), 'utf8')) as {
        sessions: Array<{ sessionId: string; kind: string; modelCalls: number }>;
      };
      expect(manifest.sessions).toEqual([
        expect.objectContaining({ sessionId: 'sess-root', kind: 'root', modelCalls: 2 }),
        expect.objectContaining({ sessionId: 'dreaming-001', kind: 'dreaming', modelCalls: 1 }),
        expect.objectContaining({ sessionId: 'sub-worker-1', kind: 'subagent', modelCalls: 1 }),
      ]);
      expect(await readFile(join(archiveDir, 'im.sqlite'), 'utf8')).toBe('sqlite-stub');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('streams audit/requests.jsonl in countWaitingRefreshes with deduplication and malformed-line tolerance', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tb-refresh-stream-'));
    try {
      const auditDir = join(root, 'audit');
      await mkdir(auditDir, { recursive: true });
      await writeFile(
        join(auditDir, 'requests.jsonl'),
        [
          JSON.stringify({
            sessionId: 's1',
            isDream: false,
            isApproval: false,
            messages: [
              {
                id: 'm1',
                role: 'user',
                content: '<active-task-checklist trigger="waiting-refresh">\n- item 1\n</active-task-checklist>',
              },
            ],
          }),
          '{"truncated":',
          JSON.stringify({
            sessionId: 's1',
            isDream: false,
            isApproval: false,
            messages: [
              {
                id: 'm1',
                role: 'user',
                content: '<active-task-checklist trigger="waiting-refresh">\n- item 1\n</active-task-checklist>',
              },
              {
                id: 'm2',
                role: 'user',
                content: '<active-task-checklist trigger="waiting-refresh">\n- item 2\n</active-task-checklist>',
              },
            ],
          }),
        ].join('\n'),
        'utf8',
      );
      expect(await countWaitingRefreshes(auditDir)).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
