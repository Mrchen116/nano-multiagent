import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it('invokes System32 whoami and icacls with user-only inheritance-stripped grants and refuses symlinks/wrong kinds', async () => {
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

      const calls: Array<{ file: string; args: readonly string[] }> = [];
      const fakeExec = vi.fn(async (exe: string, args: readonly string[]) => {
        calls.push({ file: exe, args });
        if (exe.toLowerCase().endsWith('whoami.exe')) {
          return { stdout: '"HOST\\Alice","S-1-5-21-111-222-333-1001"\r\n', stderr: '' };
        }
        return { stdout: 'processed 1 files', stderr: '' };
      });
      const fakeExecSync = vi.fn((exe: string, args: readonly string[]) => {
        calls.push({ file: exe, args });
        if (exe.toLowerCase().endsWith('whoami.exe')) {
          return '"HOST\\Alice","S-1-5-21-111-222-333-1001"\r\n';
        }
        return 'processed 1 files';
      });
      const env = { SystemRoot: 'C:\\Windows' };

      await protectWindowsPrivateDirectory(dir, { platform: 'win32', env, execFile: fakeExec });
      await protectWindowsPrivateFile(file, { platform: 'win32', env, execFile: fakeExec });
      protectWindowsPrivateDirectorySync(dir, { platform: 'win32', env, execFileSync: fakeExecSync });
      protectWindowsPrivateFileSync(file, { platform: 'win32', env, execFileSync: fakeExecSync });

      const icaclsCalls = calls.filter(c => c.file.toLowerCase().endsWith('icacls.exe'));
      expect(icaclsCalls).toHaveLength(4);
      expect(icaclsCalls[0]!.args.slice(1)).toEqual(['/inheritance:r', '/grant:r', '*S-1-5-21-111-222-333-1001:(OI)(CI)(F)']);
      expect(icaclsCalls[1]!.args.slice(1)).toEqual(['/inheritance:r', '/grant:r', '*S-1-5-21-111-222-333-1001:(F)']);
      expect(icaclsCalls[2]!.args.slice(1)).toEqual(['/inheritance:r', '/grant:r', '*S-1-5-21-111-222-333-1001:(OI)(CI)(F)']);
      expect(icaclsCalls[3]!.args.slice(1)).toEqual(['/inheritance:r', '/grant:r', '*S-1-5-21-111-222-333-1001:(F)']);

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

  it('strips inherited Windows TEMP ACEs on directories, files (preserved across rename), and HostCredentialVault', async () => {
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

      // 2. File hardening strips inherited TEMP ACEs and survives same-volume atomic rename.
      const tmpFile = join(root, 'atomic.tmp');
      const finalFile = join(root, 'final.yaml');
      await writeFile(tmpFile, '');
      await protectWindowsPrivateFile(tmpFile);
      await writeFile(tmpFile, 'key: secret\n');
      await rename(tmpFile, finalFile);
      const fileAcl = readWindowsAllowSids(finalFile, false);
      expect(fileAcl.grants).toEqual([fileAcl.user]);

      // 3. Sync file hardening + rename.
      const tmpSync = join(root, 'sync.tmp');
      const finalSync = join(root, 'sync.key');
      writeFileSync(tmpSync, '');
      protectWindowsPrivateFileSync(tmpSync);
      writeFileSync(tmpSync, 'master-key');
      renameSync(tmpSync, finalSync);
      const syncAcl = readWindowsAllowSids(finalSync, false);
      expect(syncAcl.grants).toEqual([syncAcl.user]);

      // 4. HostCredentialVault hardens credentials dir and vault.key under TEMP.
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
