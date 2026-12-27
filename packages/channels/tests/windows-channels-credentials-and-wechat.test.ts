import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelKey } from '../src/channel-credentials.js';
import { sanitizeWeChatFileName } from '../src/wechat/inbound.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Unit 5: ChannelKey Windows ACL/dedup and WeChat Windows filename hardening', () => {
  it('deduplicates concurrent ChannelKey.load() case-insensitively on win32, hardens temp file before writing/renaming, and rolls back on ACL failure', async () => {
    const dir = await makeTempDir('nano-chkey-win-');
    const events: string[] = [];
    const protectSpy = vi.fn(async (targetPath: string) => {
      const content = await readFile(targetPath, 'utf8');
      events.push(`protect:${targetPath.endsWith('.tmp') ? 'tmp' : 'final'}:len=${content.length}`);
    });
    const renameSpy = vi.fn(async (src: Parameters<typeof rename>[0], dst: Parameters<typeof rename>[1]) => {
      events.push('rename');
      return rename(src, dst);
    });
    const lowerPath = join(dir, 'channel-key.pem');
    const upperPath = join(dir, 'CHANNEL-KEY.PEM');

    const [k1, k2] = await Promise.all([
      ChannelKey.load(lowerPath, { platform: 'win32', protectWindowsKey: protectSpy, rename: renameSpy }),
      ChannelKey.load(upperPath, { platform: 'win32', protectWindowsKey: protectSpy, rename: renameSpy }),
    ]);
    expect(k1).toBe(k2);
    expect(k1.registration.credential_key_id).toBe(k2.registration.credential_key_id);
    // ACL hardening ran on the empty `.tmp` file BEFORE key bytes were written or renamed into place.
    expect(events).toEqual(['protect:tmp:len=0', 'rename']);

    // Reloading an existing key repairs ACL on the final path.
    await ChannelKey.load(lowerPath, { platform: 'win32', protectWindowsKey: protectSpy });
    expect(protectSpy).toHaveBeenCalledWith(lowerPath);

    // If ACL hardening fails on creation, no unprotected key is committed and temp file is removed.
    const failedPath = join(dir, 'failed-key.pem');
    await expect(
      ChannelKey.load(failedPath, {
        platform: 'win32',
        protectWindowsKey: async () => { throw new Error('ACL denied'); },
      }),
    ).rejects.toThrow('ACL denied');
    expect(existsSync(failedPath)).toBe(false);
    expect((await readdir(dir)).filter(name => name.startsWith('failed-key.pem'))).toEqual([]);
  });

  it('neutralizes Windows reserved device names (including compound extensions) and post-truncation trailing dots/spaces', () => {
    expect(sanitizeWeChatFileName('CON.txt', 'file.bin')).toBe('_CON.txt');
    expect(sanitizeWeChatFileName('CON.tar.gz', 'file.bin')).toBe('_CON.tar.gz');
    expect(sanitizeWeChatFileName('CON .tar.gz', 'file.bin')).toBe('_CON .tar.gz');
    expect(sanitizeWeChatFileName('NUL.backup.zip', 'file.bin')).toBe('_NUL.backup.zip');
    expect(sanitizeWeChatFileName('nul', 'file.bin')).toBe('_nul');
    expect(sanitizeWeChatFileName('LPT1.pdf', 'file.bin')).toBe('_LPT1.pdf');
    expect(sanitizeWeChatFileName('COM9.log', 'file.bin')).toBe('_COM9.log');
    expect(sanitizeWeChatFileName('report. .', 'file.bin')).toBe('report');
    expect(sanitizeWeChatFileName('...  ', 'file.bin')).toBe('file.bin');
    expect(sanitizeWeChatFileName(`${'a'.repeat(79)} report`, 'file.bin')).toBe('a'.repeat(79));
    expect(sanitizeWeChatFileName('doc.abcdefghijklmn p', 'file.bin')).toBe('doc.abcdefghijklmn');
    expect(sanitizeWeChatFileName('invoice.pdf', 'file.bin')).toBe('invoice.pdf');
  });
});
