import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect } from 'vitest';

/** Check the final file, including inherited grants. Managed connections have a user-only DACL. */
export async function expectPrivateFile(path: string, scope: 'managed' | 'local' = 'local') {
  if (process.platform !== 'win32') {
    expect((await stat(path)).mode & 0o777, 'unexpected access grants').toBe(0o600);
    return;
  }
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $acl = [IO.File]::GetAccessControl($env:NANO_TEST_FILE)
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $access = [IO.File]::Open($env:NANO_TEST_FILE, 'Open', 'ReadWrite', 'Read')
    $access.Dispose()
    $user
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -eq 'Allow') { $rule.IdentityReference.Value }
    }
  `], { env: { ...process.env, NANO_TEST_FILE: path }, windowsHide: true, timeout: 10000 });
  const [user, ...grants] = stdout.trim().split(/\r?\n/);
  expect(grants).toContain(user);
  // Ordinary temporary workspaces may inherit SYSTEM and local Administrators.
  const allowed = scope === 'managed' ? [user] : [user, 'S-1-5-18', 'S-1-5-32-544'];
  expect(grants.filter(sid => !allowed.includes(sid)), 'unexpected access grants').toEqual([]);
}
