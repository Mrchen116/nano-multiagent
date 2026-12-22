import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect } from 'vitest';

/** Inspect the actual credential file. Windows stat mode cannot distinguish its readers. */
export function expectPrivateWindowsFile(file: string) {
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const output = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $acl = [System.IO.File]::GetAccessControl($env:FIXTURE_MCP_PATH)
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $trusted = @($user, 'S-1-5-18', 'S-1-5-32-544') # User, SYSTEM, Administrators
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$rules.Count) { throw 'Missing access rules' }
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted) {
        $rule.IdentityReference.Value
      }
    }
  `], { encoding: 'utf8', env: { ...process.env, FIXTURE_MCP_PATH: file } });
  expect(output.trim()).toBe('');
}
