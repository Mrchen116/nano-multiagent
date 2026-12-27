import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeShellScriptLineEndings } from '../src/install.js';
import { createServer } from '../src/server.js';
import { renameWithRetry, resolveWindowsSystemRoot, unlinkWithRetry } from '../src/windows-private.js';

describe('Unit 1: Windows media/private-file retries, stream error rollback, and LF /install.sh', () => {
  it('retries transient Windows lock codes on renameWithRetry and unlinkWithRetry', async () => {
    let renameAttempts = 0;
    await renameWithRetry('src.tmp', 'dst.bin', {
      platform: 'win32',
      baseDelayMs: 1,
      renameFn: async () => {
        renameAttempts += 1;
        if (renameAttempts < 3) {
          throw Object.assign(new Error('busy'), { code: renameAttempts === 1 ? 'EBUSY' : 'EPERM' });
        }
      },
    });
    expect(renameAttempts).toBe(3);

    let posixAttempts = 0;
    await expect(
      renameWithRetry('src.tmp', 'dst.bin', {
        platform: 'darwin',
        baseDelayMs: 1,
        renameFn: async () => {
          posixAttempts += 1;
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        },
      }),
    ).rejects.toThrow('busy');
    expect(posixAttempts).toBe(1);

    let unlinkAttempts = 0;
    await unlinkWithRetry('temp.tmp', {
      platform: 'win32',
      baseDelayMs: 1,
      unlinkFn: async () => {
        unlinkAttempts += 1;
        if (unlinkAttempts === 1) throw Object.assign(new Error('locked'), { code: 'EACCES' });
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      },
    });
    expect(unlinkAttempts).toBe(2);
  });

  it('resolves Windows SystemRoot case-insensitively with safe fallbacks when stripped from env', () => {
    expect(resolveWindowsSystemRoot({ systemroot: 'D:\\Windows', WINDIR: 'C:\\Windows' })).toBe('D:\\Windows');
    expect(resolveWindowsSystemRoot({ windir: 'E:\\Windows' })).toBe('E:\\Windows');
    expect(resolveWindowsSystemRoot({})).toBe('C:\\Windows');
  });

  it('survives async WriteStream disk errors during slow media upload, waits for close, and rolls back DB/quota/slots', async () => {
    const mediaUrl = new URL('../src/media.ts', import.meta.url).href;
    const schemaUrl = new URL('../src/schema.sql', import.meta.url).href;
    const script = `
      import fs from 'node:fs';
      import fsPromises from 'node:fs/promises';
      import { DatabaseSync } from 'node:sqlite';
      import { PassThrough, Readable } from 'node:stream';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { fileURLToPath } from 'node:url';
      import { registerMediaRoutes } from ${JSON.stringify(mediaUrl)};

      const directory = fs.mkdtempSync(join(tmpdir(), 'nano-media-enospc-'));
      const db = new DatabaseSync(':memory:');
      db.exec(fs.readFileSync(fileURLToPath(${JSON.stringify(schemaUrl)}), 'utf8'));
      db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('chat','Chat','group','2026-01-01')").run();

      const handlers = new Map();
      const app = {
        route({ method, url, handler }) { if (method === 'POST') handlers.set(url, handler); },
        async register(install) { await install(app); },
        removeAllContentTypeParsers() {},
        addContentTypeParser() {},
      };
      const ctx = {
        db,
        dbPath: join(directory, 'im.db'),
        identity: { rateLimit() {} },
        messaging: { principal: (req) => ({ kind: 'user', id: req.owner }), access() {} },
      };
      await registerMediaRoutes(app, ctx);
      const upload = (body) => handlers.get('/im/v1/uploads')(
        {
          body,
          owner: 'owner',
          url: '/im/v1/uploads',
          query: { conversation_id: 'chat', file_name: 'fixture.txt' },
          params: { conversation_id: 'chat' },
          headers: { 'content-type': 'text/plain' },
        },
        { code() { return this; } },
      );

      let injectedStream = null;
      let closeFiredAt = 0;
      const imagesDir = join(directory, 'message-images');
      const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
      const origWrite = fs.WriteStream.prototype.write;
      fs.WriteStream.prototype.write = function patchedWrite(...args) {
        const ok = origWrite.apply(this, args);
        if (!injectedStream) {
          injectedStream = this;
          const origDestroy = this._destroy.bind(this);
          this._destroy = (err, cb) => {
            setTimeout(() => origDestroy(err, cb), 50);
          };
          this.once('close', () => { closeFiredAt = Date.now(); });
          this.once('open', () => {
            if (!isRoot) {
              // Make message-images dir read-only after open so unlink in finally fails with EACCES;
              // DB & quota rollback must still execute cleanly.
              fs.chmodSync(imagesDir, 0o555);
            }
            setTimeout(() => {
              this.destroy(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
            }, 20);
          });
        }
        return ok;
      };

      const slowBody = new PassThrough();
      slowBody.write(Buffer.from('chunk-1'));
      let failedCode = null;
      let closedAtSettle = false;
      let settledAfterClose = false;
      try {
        await upload(slowBody);
      } catch (err) {
        failedCode = err?.code ?? err?.message ?? 'unknown';
        closedAtSettle = Boolean(injectedStream?.closed);
        settledAfterClose = closeFiredAt > 0 && Date.now() >= closeFiredAt;
      } finally {
        if (!isRoot) fs.chmodSync(imagesDir, 0o755);
      }

      const reservedAfterFailure = Number(
        db.prepare("SELECT count(*) n FROM attachment_storage WHERE state='reserved'").get().n,
      );
      const ok = await upload(Readable.from([Buffer.from('recovered-upload')]));
      const storedAfterRecovery = Number(
        db.prepare("SELECT count(*) n FROM attachment_storage WHERE state='stored'").get().n,
      );
      db.close();
      fs.rmSync(directory, { recursive: true, force: true });
      console.log(JSON.stringify({
        failedCode,
        closedAtSettle,
        settledAfterClose,
        reservedAfterFailure,
        storedAfterRecovery,
        recoveredUrl: ok.url,
      }));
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
      reservedAfterFailure: number;
      storedAfterRecovery: number;
      recoveredUrl: string;
    };
    expect(parsed.failedCode).toBe('ENOSPC');
    expect(parsed.closedAtSettle).toBe(true);
    expect(parsed.settledAfterClose).toBe(true);
    expect(parsed.reservedAfterFailure).toBe(0);
    expect(parsed.storedAfterRecovery).toBe(1);
    expect(parsed.recoveredUrl).toContain('/im/v1/conversations/chat/attachments/');
  });

  it('normalizes CRLF templates and serves /install.sh with LF-only line endings', async () => {
    expect(normalizeShellScriptLineEndings('#!/usr/bin/env bash\r\nset -eu\r\necho ok\r\n')).toBe(
      '#!/usr/bin/env bash\nset -eu\necho ok\n',
    );
    const directory = await mkdtemp(join(tmpdir(), 'nano-install-lf-'));
    const app = await createServer({
      dbPath: join(directory, 'im.db'),
      publicUrl: 'http://127.0.0.1',
      nodeReleaseDir: directory,
      jwtSecret: 'test',
    });
    try {
      const manifest = {
        version: '1.2.3',
        source_commit: 'a'.repeat(40),
        sha256: 'b'.repeat(64),
        package: 'nano-node.tgz',
        node_major: 24,
        pnpm_version: '11.7.0',
        updater_protocol: 1,
        data_epoch: 1,
        download_url: 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz',
      };
      await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
      const response = await app.inject({ method: 'GET', url: '/install.sh' });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('\r');
      expect(response.body).toContain('\n');
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
