import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  HostCredentialVault,
  protectWindowsPrivateDirectory,
  protectWindowsPrivateDirectorySync,
  protectWindowsPrivateFile,
  protectWindowsPrivateFileSync,
} from '../src/index.js';

function readWindowsAllowSids(targetPath: string, isDirectory: boolean): { user: string; grants: string[] } {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const ps = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = isDirectory
    ? `
      $ErrorActionPreference = 'Stop'
      $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $acl = [IO.Directory]::GetAccessControl($env:NANO_ACL_TARGET)
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      $user
      foreach ($r in $rules) { if ($r.AccessControlType -eq 'Allow') { $r.IdentityReference.Value } }
    `
    : `
      $ErrorActionPreference = 'Stop'
      $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $acl = [IO.File]::GetAccessControl($env:NANO_ACL_TARGET)
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      $user
      foreach ($r in $rules) { if ($r.AccessControlType -eq 'Allow') { $r.IdentityReference.Value } }
    `;
  const out = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, NANO_ACL_TARGET: targetPath },
    windowsHide: true,
    timeout: 10_000,
  });
  const [user, ...grants] = out.trim().split(/\r?\n/).filter(Boolean);
  return { user: user!, grants };
}

function decodeUtf16LeWithBom(raw: Buffer): string {
  expect(raw[0]).toBe(0xff);
  expect(raw[1]).toBe(0xfe);
  return raw.subarray(2).toString('utf16le');
}

describe('windows-acl private file and directory hardening', () => {
  it('is a no-op on non-Windows platforms', async () => {
    const execFile = vi.fn();
    const execFileSyncMock = vi.fn();
    await protectWindowsPrivateDirectory('/nonexistent', { platform: 'darwin', execFile });
    await protectWindowsPrivateFile('/nonexistent', { platform: 'linux', execFile });
    protectWindowsPrivateDirectorySync('/nonexistent', { platform: 'darwin', execFileSync: execFileSyncMock });
    protectWindowsPrivateFileSync('/nonexistent', { platform: 'linux', execFileSync: execFileSyncMock });
    expect(execFile).not.toHaveBeenCalled();
    expect(execFileSyncMock).not.toHaveBeenCalled();
  });

  it('invokes System32 whoami and atomic icacls /restore SDDL and refuses symlinks/wrong kinds', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-winacl-unit-'));
    const dir = join(root, 'dir');
    const file = join(root, 'secret.tmp');
    const linkFile = join(root, 'link.tmp');
    const linkDir = join(root, 'link-dir');
    try {
      await mkdir(dir);
      await writeFile(file, '');
      await symlink(file, linkFile);
      await symlink(dir, linkDir, 'dir');

      const restores: Array<{ parent: string; sddlText: string }> = [];
      const fakeExec = vi.fn(async (exe: string, args: readonly string[]) => {
        if (exe.toLowerCase().endsWith('whoami.exe')) {
          return { stdout: '"HOST\\Alice","S-1-5-21-111-222-333-1001"\r\n', stderr: '' };
        }
        expect(exe.toLowerCase()).toMatch(/system32[\\/]icacls\.exe$/);
        expect(args[1]).toBe('/restore');
        restores.push({ parent: args[0]!, sddlText: decodeUtf16LeWithBom(readFileSync(args[2]!)) });
        return { stdout: 'processed 1 files', stderr: '' };
      });
      const fakeExecSync = vi.fn((exe: string, args: readonly string[]) => {
        if (exe.toLowerCase().endsWith('whoami.exe')) {
          return '"HOST\\Alice","S-1-5-21-111-222-333-1001"\r\n';
        }
        expect(exe.toLowerCase()).toMatch(/system32[\\/]icacls\.exe$/);
        expect(args[1]).toBe('/restore');
        restores.push({ parent: args[0]!, sddlText: decodeUtf16LeWithBom(readFileSync(args[2]!)) });
        return 'processed 1 files';
      });
      const env = { SystemRoot: 'C:\\Windows' };

      await protectWindowsPrivateDirectory(dir, { platform: 'win32', env, execFile: fakeExec });
      await protectWindowsPrivateFile(file, { platform: 'win32', env, execFile: fakeExec });
      protectWindowsPrivateDirectorySync(dir, { platform: 'win32', env, execFileSync: fakeExecSync });
      protectWindowsPrivateFileSync(file, { platform: 'win32', env, execFileSync: fakeExecSync });

      expect(restores).toEqual([
        { parent: dirname(dir), sddlText: `${basename(dir)}\r\nD:P(A;OICI;FA;;;S-1-5-21-111-222-333-1001)\r\n` },
        { parent: dirname(file), sddlText: `${basename(file)}\r\nD:P(A;;FA;;;S-1-5-21-111-222-333-1001)\r\n` },
        { parent: dirname(dir), sddlText: `${basename(dir)}\r\nD:P(A;OICI;FA;;;S-1-5-21-111-222-333-1001)\r\n` },
        { parent: dirname(file), sddlText: `${basename(file)}\r\nD:P(A;;FA;;;S-1-5-21-111-222-333-1001)\r\n` },
      ]);

      await expect(protectWindowsPrivateFile(linkFile, { platform: 'win32', env, execFile: fakeExec })).rejects.toThrow(/linked private file/);
      await expect(protectWindowsPrivateDirectory(linkDir, { platform: 'win32', env, execFile: fakeExec })).rejects.toThrow(/linked private directory/);
      await expect(protectWindowsPrivateFile(dir, { platform: 'win32', env, execFile: fakeExec })).rejects.toThrow(/Expected private file/);
      await expect(protectWindowsPrivateDirectory(file, { platform: 'win32', env, execFile: fakeExec })).rejects.toThrow(/Expected private directory/);
      expect(() => protectWindowsPrivateFileSync(linkFile, { platform: 'win32', env, execFileSync: fakeExecSync })).toThrow(/linked private file/);
      expect(() => protectWindowsPrivateDirectorySync(linkDir, { platform: 'win32', env, execFileSync: fakeExecSync })).toThrow(/linked private directory/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('strips inherited and explicit non-owner ACEs (including Default DACL and Everyone) on live Windows NTFS', async () => {
    if (process.platform !== 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'nano-winacl-live-中文 '));
    let vault: HostCredentialVault | undefined;
    try {
      // 1. Directory hardening strips inherited TEMP ACEs and new child files inherit only the current user.
      const privDir = join(root, 'private dir');
      await mkdir(privDir);
      await protectWindowsPrivateDirectory(privDir);
      const childFile = join(privDir, 'mcp.json');
      await writeFile(childFile, '{"secret":"token"}', { mode: 0o600 });
      const dirAcl = readWindowsAllowSids(privDir, true);
      expect(dirAcl.grants).toEqual([dirAcl.user]);
      const childAcl = readWindowsAllowSids(childFile, false);
      expect(childAcl.grants).toEqual([childAcl.user]);

      // 2. Non-inheritable parent directory -> new file gets explicit Default DACL ACEs -> stripped cleanly.
      const nonInhParent = join(root, 'non-inh-parent');
      await mkdir(nonInhParent);
      execFileSync('icacls.exe', [nonInhParent, '/inheritance:r', '/grant:r', `*${dirAcl.user}:(F)`], { windowsHide: true });
      const defaultDaclFile = join(nonInhParent, 'from-default-dacl.tmp');
      await writeFile(defaultDaclFile, '');
      await protectWindowsPrivateFile(defaultDaclFile);
      const strippedDefaultAcl = readWindowsAllowSids(defaultDaclFile, false);
      expect(strippedDefaultAcl.grants).toEqual([strippedDefaultAcl.user]);

      // 3. Pre-existing directory with explicit Everyone:(OI)(CI)(R) and existing child -> stripped atomically.
      const existingDir = join(root, 'pre-existing-vault');
      await mkdir(existingDir);
      const existingSecret = join(existingDir, 'vault.key');
      await writeFile(existingSecret, 'secret');
      execFileSync('icacls.exe', [existingDir, '/grant', '*S-1-1-0:(OI)(CI)(R)'], { windowsHide: true });
      protectWindowsPrivateDirectorySync(existingDir);
      expect(readWindowsAllowSids(existingDir, true).grants).toEqual([dirAcl.user]);
      expect(readWindowsAllowSids(existingSecret, false).grants).toEqual([dirAcl.user]);

      // 4. File hardening strips inherited TEMP ACEs and survives same-volume atomic rename.
      const tmpFile = join(root, 'atomic.tmp');
      const finalFile = join(root, 'final.yaml');
      await writeFile(tmpFile, '');
      await protectWindowsPrivateFile(tmpFile);
      await writeFile(tmpFile, 'key: secret\n');
      await rename(tmpFile, finalFile);
      const fileAcl = readWindowsAllowSids(finalFile, false);
      expect(fileAcl.grants).toEqual([fileAcl.user]);

      // 5. Sync file hardening + rename.
      const tmpSync = join(root, 'sync.tmp');
      const finalSync = join(root, 'sync.key');
      writeFileSync(tmpSync, '');
      protectWindowsPrivateFileSync(tmpSync);
      writeFileSync(tmpSync, 'master-key');
      renameSync(tmpSync, finalSync);
      const syncAcl = readWindowsAllowSids(finalSync, false);
      expect(syncAcl.grants).toEqual([syncAcl.user]);

      // 6. HostCredentialVault hardens credentials dir and vault.key under TEMP.
      const nodeStateDir = join(root, 'node-state');
      vault = new HostCredentialVault({ nodeStateDir });
      const vaultDirAcl = readWindowsAllowSids(vault.credentialsDir, true);
      expect(vaultDirAcl.grants).toEqual([vaultDirAcl.user]);
      const vaultKeyAcl = readWindowsAllowSids(join(vault.credentialsDir, 'vault.key'), false);
      expect(vaultKeyAcl.grants).toEqual([vaultKeyAcl.user]);
    } finally {
      vault?.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});
