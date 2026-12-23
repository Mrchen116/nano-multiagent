import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// Windows PowerShell 5.1 exposes the .NET Framework CreateNew overload with a
// security descriptor. Restricting the file after creation would leave inherited handles open.
const createPrivateSecret = `
$ErrorActionPreference = 'Stop'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
try {
  $file = [IO.FileStream]::new($env:IM_NEW_SECRET_PATH, 'CreateNew',
    [Security.AccessControl.FileSystemRights]::FullControl, 'None', 4096, 'None', $acl)
} catch {
  # Only a competing creator may send us back to the existing-file read.
  if (($_.Exception.GetBaseException().HResult -band 65535) -in 80,183) { exit 0 }
  throw
}
try {
  $actual = $file.GetAccessControl()
  $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or
      $rules[0].IdentityReference -ne $user -or $rules[0].AccessControlType -ne 'Allow') {
    throw 'Expected private IM secret ACL'
  }
  $bytes = [byte[]]::new(32)
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $secret = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
  $data = [Text.Encoding]::ASCII.GetBytes($secret + [char]10)
  $file.Write($data, 0, $data.Length)
} finally {
  $file.Dispose()
}
`;

/** Create a Windows signing key without passing its contents across the process boundary. */
export function createWindowsSecret(path: string): void {
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', createPrivateSecret], {
      env: { ...process.env, IM_NEW_SECRET_PATH: path }, stdio: 'ignore', windowsHide: true,
    });
  } catch {
    throw Error('Windows private file creation failed');
  }
}
