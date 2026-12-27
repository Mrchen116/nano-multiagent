import { createServer } from 'node:http';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { downloadAttachment } from '../src/file-transfer.js';
import { migrateAgentHomes } from '../src/agent-home-migration.js';
import { reapDeadProcessLock } from '../src/lifecycle.js';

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

describe('Unit 1: Windows file I/O, stream error handling, and atomic skill migration', () => {
  it('survives async WriteStream disk errors during slow attachment download and waits for close before temp cleanup', async () => {
    const dir = await makeTempDir('nano-ft-enospc-');
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === '/im/v1/conversations/conv_1/attachments/att_slow') {
        res.writeHead(200, {
          'content-type': 'text/plain',
          'content-disposition': 'attachment; filename="report.txt"',
        });
        res.write('first-chunk-');
        setTimeout(() => {
          if (!res.writableEnded) res.end('second-chunk');
        }, 250);
        return;
      }
      if (pathname === '/im/v1/conversations/conv_1/attachments/att_ok') {
        res.writeHead(200, {
          'content-type': 'text/plain',
          'content-disposition': 'attachment; filename="ok.txt"',
        });
        res.end('healthy-download-bytes');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      const moduleUrl = new URL('../src/file-transfer.ts', import.meta.url).href;
      const script = `
        import fs from 'node:fs';
        import { downloadAttachment } from ${JSON.stringify(moduleUrl)};
        const origWrite = fs.WriteStream.prototype.write;
        let injectedStream = null;
        let closeFiredAt = 0;
        fs.WriteStream.prototype.write = function patchedWrite(...wArgs) {
          const ok = origWrite.apply(this, wArgs);
          if (!injectedStream) {
            injectedStream = this;
            const origDestroy = this._destroy.bind(this);
            this._destroy = (err, cb) => {
              // Delay fd close after error to mirror async Windows handle teardown.
              setTimeout(() => origDestroy(err, cb), 50);
            };
            this.once('close', () => { closeFiredAt = Date.now(); });
            setTimeout(() => {
              this.destroy(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
            }, 20);
          }
          return ok;
        };
        const config = {
          baseUrl: ${JSON.stringify(`http://127.0.0.1:${port}`)},
          token: () => 'tok',
          nodeHome: ${JSON.stringify(dir)},
        };
        let failedCode = null;
        let closedAtSettle = null;
        let settledAfterClose = false;
        try {
          await downloadAttachment(config, {
            attachmentId: 'att_slow',
            url: '/im/v1/conversations/conv_1/attachments/att_slow',
            agentId: 'agent_1',
            workspace: ${JSON.stringify(dir)},
            signal: new AbortController().signal,
          });
        } catch (err) {
          failedCode = err?.code ?? err?.message ?? 'unknown';
          closedAtSettle = Boolean(injectedStream?.closed);
          settledAfterClose = closeFiredAt > 0 && Date.now() >= closeFiredAt;
        }
        const ok = await downloadAttachment(config, {
          attachmentId: 'att_ok',
          url: '/im/v1/conversations/conv_1/attachments/att_ok',
          agentId: 'agent_1',
          workspace: ${JSON.stringify(dir)},
          signal: new AbortController().signal,
        });
        console.log(JSON.stringify({ failedCode, closedAtSettle, settledAfterClose, okSize: ok.byte_size, okPath: ok.local_path }));
      `;

      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk.toString(); });
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      const exitCode = await new Promise<number | null>(resolve => child.on('close', resolve));

      expect(exitCode, `child stderr: ${stderr}`).toBe(0);
      const parsed = JSON.parse(stdout.trim()) as {
        failedCode: string;
        closedAtSettle: boolean;
        settledAfterClose: boolean;
        okSize: number;
        okPath: string;
      };
      expect(parsed.failedCode).toBe('ENOSPC');
      expect(parsed.closedAtSettle).toBe(true);
      expect(parsed.settledAfterClose).toBe(true);
      expect(parsed.okSize).toBe('healthy-download-bytes'.length);
      expect(existsSync(parsed.okPath)).toBe(true);
      const entries = await readdir(join(dir, '.nano-downloads'));
      expect(entries.filter(name => name.endsWith('.tmp'))).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('sanitizes Windows reserved device filenames (including multi-dot) and trailing dots on download', async () => {
    const dir = await makeTempDir('nano-ft-reserved-');
    let count = 0;
    const server = createServer((_req, res) => {
      count += 1;
      const filename = count === 1 ? 'CON.txt.' : 'CON.tar.gz';
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-disposition': `attachment; filename="${filename}"`,
      });
      res.end('safe-body');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      const cfg = { baseUrl: `http://127.0.0.1:${port}`, token: () => 'tok', nodeHome: dir };
      const first = await downloadAttachment(cfg, {
        attachmentId: 'att_res1',
        url: '/im/v1/conversations/conv_1/attachments/att_res1',
        agentId: 'agent_1',
        workspace: dir,
        signal: new AbortController().signal,
      });
      expect(first.file_name).toBe('_CON.txt');
      expect(await readFile(first.local_path, 'utf8')).toBe('safe-body');

      const second = await downloadAttachment(cfg, {
        attachmentId: 'att_res2',
        url: '/im/v1/conversations/conv_1/attachments/att_res2',
        agentId: 'agent_1',
        workspace: dir,
        signal: new AbortController().signal,
      });
      expect(second.file_name).toBe('_CON.tar.gz');
    } finally {
      server.close();
    }
  });

  it('recovers cleanly from interrupted skill migration without skipping partial targets and preserves relative symlinks', async () => {
    const root = await makeTempDir('nano-mig-atomic-');
    const ownerRoot = join(root, 'owner');
    const workspace = join(root, 'ws');
    const legacySkill = join(workspace, '.nanoassistant', 'skills', 'custom-skill');
    const blockedFile = join(legacySkill, 'references', 'data.md');
    await mkdir(join(legacySkill, 'references'), { recursive: true });
    await writeFile(join(legacySkill, 'SKILL.md'), '---\nname: custom-skill\ndescription: test\n---\nbody\n', 'utf8');
    await writeFile(blockedFile, 'important reference data', 'utf8');
    await symlink('../SKILL.md', join(legacySkill, 'references', 'parent-link.md'));

    const existingSkill = join(workspace, '.agents', 'skills', 'keep-mine');
    await mkdir(existingSkill, { recursive: true });
    await writeFile(join(existingSkill, 'SKILL.md'), 'user-owned-skill', 'utf8');
    const legacyExisting = join(workspace, '.nanoassistant', 'skills', 'keep-mine');
    await mkdir(legacyExisting, { recursive: true });
    await writeFile(join(legacyExisting, 'SKILL.md'), 'legacy-duplicate', 'utf8');

    const staleStaging = join(workspace, '.agents', 'skills', '.custom-skill.migrating-deadbeef');
    await mkdir(staleStaging, { recursive: true });
    await writeFile(join(staleStaging, 'partial.txt'), 'stale', 'utf8');

    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    if (!isRoot) {
      await chmod(blockedFile, 0o000);
      await expect(
        migrateAgentHomes({
          ownerRoot,
          agents: [{ agent_id: 'agent_1', workspace_root: workspace }],
          userGlobalSkillsDir: join(root, 'global-skills'),
          log: () => {},
        }),
      ).rejects.toThrow();

      expect(existsSync(join(workspace, '.agents', 'skills', 'custom-skill'))).toBe(false);
      expect(existsSync(join(workspace, '.nanoassistant'))).toBe(true);
      expect(existsSync(staleStaging)).toBe(false);

      await chmod(blockedFile, 0o644);
    }

    const summary = await migrateAgentHomes({
      ownerRoot,
      agents: [{ agent_id: 'agent_1', workspace_root: workspace }],
      userGlobalSkillsDir: join(root, 'global-skills'),
      log: () => {},
    });

    expect(summary.migratedAgents).toEqual(['agent_1']);
    expect(existsSync(join(workspace, '.nanoassistant'))).toBe(false);
    const migratedSkill = join(workspace, '.agents', 'skills', 'custom-skill');
    expect(await readFile(join(migratedSkill, 'references', 'data.md'), 'utf8')).toBe('important reference data');
    expect(await readFile(join(existingSkill, 'SKILL.md'), 'utf8')).toBe('user-owned-skill');

    const linkPath = join(migratedSkill, 'references', 'parent-link.md');
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await readlink(linkPath)).toBe('../SKILL.md');
    expect(await readFile(linkPath, 'utf8')).toContain('name: custom-skill');
  });

  it('preserves lock owner metadata when lockDir eviction rename fails', async () => {
    const root = await makeTempDir('nano-lock-reap-');
    const guarded = join(root, 'locked-parent');
    const lockDir = join(guarded, 'gateway.lock');
    const ownerDir = join(guarded, '.gateway-owner');
    const ownerPath = join(ownerDir, 'gateway.lock.json');
    await mkdir(lockDir, { recursive: true });
    await mkdir(ownerDir, { recursive: true });
    await writeFile(ownerPath, JSON.stringify({ pid: 999_999, process_start: 'stale' }), 'utf8');

    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    if (!isRoot) {
      await chmod(guarded, 0o555);
      try {
        const reaped = await reapDeadProcessLock(lockDir, { isAlive: async () => false });
        expect(reaped).toBe(false);
        expect(existsSync(ownerPath)).toBe(true);
        expect(existsSync(lockDir)).toBe(true);
      } finally {
        await chmod(guarded, 0o755);
      }
    }

    const reaped = await reapDeadProcessLock(lockDir, { isAlive: async () => false });
    expect(reaped).toBe(true);
    expect(existsSync(lockDir)).toBe(false);
    expect(existsSync(ownerPath)).toBe(false);
  });
});
