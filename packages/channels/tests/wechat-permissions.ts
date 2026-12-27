import { execFile } from 'node:child_process';
import { chmod, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';

function stateFiles(path: string) {
  return [path, path + '-wal', path + '-shm'];
}

export async function leaveLegacyState(path: string) {
  // Exit before SQLite's last-close checkpoint, as after a node crash.
  await promisify(execFile)(process.execPath, ['-e', `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA user_version=1');
    process.exit(0);
  `, path]);
  for (const file of stateFiles(path)) {
    if (process.platform === 'win32') {
      await promisify(execFile)('icacls.exe', [file, '/grant', '*S-1-1-0:(R)']);
    } else {
      await chmod(file, 0o644);
    }
  }
}

export async function expectPrivateState(path: string) {
  const files = stateFiles(path);
  if (process.platform !== 'win32') {
    for (const file of files) expect((await stat(file)).mode & 0o777, 'unexpected access').toBe(0o600);
    expect((await stat(dirname(path))).mode & 0o777).toBe(0o700);
    return;
  }
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.SecurityIdentifier]
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $user
    foreach ($path in ($env:STATE_PATHS | ConvertFrom-Json)) {
      $acl = if ([IO.Directory]::Exists($path)) {
        [IO.Directory]::GetAccessControl($path)
      } else {
        [IO.File]::GetAccessControl($path)
      }
      $acl.GetOwner($sid).Value
      foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
        $rule.IdentityReference.Value, $rule.AccessControlType, $rule.FileSystemRights -join ' '
      }
      '---'
    }
  `], { env: { ...process.env, STATE_PATHS: JSON.stringify([...files, dirname(path)]) }, windowsHide: true });
  const [user, ...entries] = stdout.trim().split(/\r?\n/);
  expect(user).toMatch(/^S-1-/);
  expect(entries, 'unexpected access').toEqual([...files, dirname(path)].flatMap(() => [user, `${user} Allow FullControl`, '---']));
}
