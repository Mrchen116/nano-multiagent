import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCurlDownloadArgs,
  CURL_CONNECT_TIMEOUT_SECONDS,
  CURL_DOWNLOAD_EXEC_TIMEOUT_MS,
  CURL_SPEED_LIMIT_BYTES_PER_SEC,
  CURL_SPEED_TIME_SECONDS,
  sha256File,
  WINDOWS_PREPARE_EXEC_TIMEOUT_MS,
} from '../src/update-worker.js';

describe('update-worker streaming hash and timeout alignment', () => {
  it('computes streaming SHA-256 matching crypto digest across empty and multi-chunk files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-sha-stream-'));
    try {
      const emptyPath = join(dir, 'empty.bin');
      await writeFile(emptyPath, Buffer.alloc(0));
      expect(await sha256File(emptyPath)).toBe(createHash('sha256').update(Buffer.alloc(0)).digest('hex'));

      // >256 KiB exercises multiple 64 KiB stream chunks without readFile buffering.
      const largeBuf = Buffer.alloc(300 * 1024, 0x5a);
      largeBuf[0] = 0x01;
      largeBuf[largeBuf.length - 1] = 0xff;
      const largePath = join(dir, 'large.tgz');
      await writeFile(largePath, largeBuf);
      expect(await sha256File(largePath)).toBe(createHash('sha256').update(largeBuf).digest('hex'));

      await expect(sha256File(join(dir, 'missing.tgz'))).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('builds curl download arguments with connect/stall timeouts and protocol guardrails', () => {
    const officialUrl = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.0.0/nano-node.tgz';
    const args = buildCurlDownloadArgs(officialUrl, '/tmp/out.tgz');
    expect(args).toContain('--disable');
    expect(args).toContain('--fail');
    expect(args).toContain('--location');
    expect(args.slice(args.indexOf('--connect-timeout'), args.indexOf('--connect-timeout') + 2)).toEqual([
      '--connect-timeout',
      String(CURL_CONNECT_TIMEOUT_SECONDS),
    ]);
    expect(args.slice(args.indexOf('--speed-time'), args.indexOf('--speed-time') + 2)).toEqual([
      '--speed-time',
      String(CURL_SPEED_TIME_SECONDS),
    ]);
    expect(args.slice(args.indexOf('--speed-limit'), args.indexOf('--speed-limit') + 2)).toEqual([
      '--speed-limit',
      String(CURL_SPEED_LIMIT_BYTES_PER_SEC),
    ]);
    expect(args.slice(args.indexOf('--proto'), args.indexOf('--proto') + 2)).toEqual(['--proto', '=https']);
    expect(args.slice(-3)).toEqual([officialUrl, '-o', '/tmp/out.tgz']);

    const privateUrl = 'http://10.24.8.15:9000/releases/v1.0.0/desktop-app-win32-x64.tar.gz';
    const privateArgs = buildCurlDownloadArgs(privateUrl, '/tmp/app.tar.gz', {
      trustedReleaseBaseUrls: ['http://10.24.8.15:9000/releases/'],
      allowPrivateHttpReleaseBase: true,
    });
    expect(privateArgs.slice(privateArgs.indexOf('--max-redirs'), privateArgs.indexOf('--max-redirs') + 2)).toEqual([
      '--max-redirs',
      '0',
    ]);
  });

  it('keeps exec timeout aligned above Package.cs mutex wait and avoids in-memory archive hashing', async () => {
    expect(CURL_DOWNLOAD_EXEC_TIMEOUT_MS).toBeGreaterThanOrEqual(15 * 60 * 1000);
    expect(WINDOWS_PREPARE_EXEC_TIMEOUT_MS).toBeGreaterThanOrEqual(15 * 60 * 1000);

    const packageCs = await readFile(resolve('packaging/windows/Package.cs'), 'utf8');
    const match = packageCs.match(/PrepareMutexTimeout\s*=\s*TimeSpan\.FromMinutes\((\d+)\)/);
    expect(match).not.toBeNull();
    const mutexTimeoutMs = Number(match![1]) * 60 * 1000;
    expect(mutexTimeoutMs).toBeLessThan(WINDOWS_PREPARE_EXEC_TIMEOUT_MS);

    const workerSource = await readFile(resolve('apps/node/src/update-worker.ts'), 'utf8');
    expect(workerSource).not.toMatch(/createHash\(['"]sha256['"]\)\.update\(\s*await\s+readFile\(/);
  });
});
