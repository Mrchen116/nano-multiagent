import {execFileSync} from 'node:child_process';
import {statSync} from 'node:fs';
import {expect} from 'vitest';

/** Check the generated file itself. Windows stat reports synthetic group/world bits. */
export function expectPrivateFile(path: string, protectedAcl = false) {
  if (process.platform !== 'win32') {
    expect(statSync(path).mode & 0o777).toBe(0o600);
    return;
  }
  const grants = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $acl = [IO.File]::GetAccessControl($env:IM_TEST_PRIVATE_FILE)
    if ($env:IM_TEST_PROTECTED -eq '1' -and !$acl.AreAccessRulesProtected) { throw 'ACL inheritance enabled' }
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -eq 'Allow') {
        if ($rule.IdentityReference.Value -eq $current) { 'current' }
        else { $rule.IdentityReference.Value }
      }
    }
  `], {encoding:'utf8',env:{...process.env,IM_TEST_PRIVATE_FILE:path,IM_TEST_PROTECTED:protectedAcl ? "1" : "0"}}).trim().split(/\r?\n/);
  // Files in a user profile may also grant SYSTEM and local Administrators access.
  expect(grants).toContain('current');
  expect(grants.filter(sid => !['current','S-1-5-18','S-1-5-32-544'].includes(sid))).toEqual([]);
}

/** Grant read access only on descendants of a fresh, synthetic test directory. */
export function grantInheritedGuestRead(dir: string) {
  execFileSync('icacls.exe', [dir, '/grant', '*S-1-5-32-546:(OI)(CI)(IO)R']);
}

/** Prove that a control file really inherited the extra grant. */
export function expectInheritedGuestRead(path: string) {
  const grants = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $acl = [IO.File]::GetAccessControl($env:IM_TEST_CONTROL)
        $acl.GetAccessRules($false, $true, [Security.Principal.SecurityIdentifier]) |
          Where-Object { $_.IdentityReference.Value -eq 'S-1-5-32-546' -and $_.AccessControlType -eq 'Allow' } |
          ForEach-Object { 'inherited' }
      `,
  ], { encoding: 'utf8', env: { ...process.env, IM_TEST_CONTROL: path } }).trim();
  expect(grants).toContain('inherited');
}
