import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Windows PowerShell 5.1 exposes the .NET Framework CreateNew overload with a
// security descriptor. Restricting the file after creation would leave inherited handles open.
const privateAcl = `
$ErrorActionPreference = 'Stop'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
function Assert-PrivateAcl($actual, $inheritance) {
  $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or
      $rules[0].IdentityReference -ne $user -or $rules[0].AccessControlType -ne 'Allow' -or
      $rules[0].InheritanceFlags -ne $inheritance) {
    throw 'Expected private IM ACL'
  }
}
trap {
  if (($_.Exception.GetBaseException().HResult -band 65535) -in 39,112) { exit 112 }
  exit 1
}
$path = $env:IM_PRIVATE_PATH
$exporting = $env:IM_PRIVATE_KIND -eq 'export'
if ($exporting) {
  $flags = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', $flags, 'None', 'Allow'))
  $dir = [IO.Directory]::CreateDirectory($path, $acl)
  Assert-PrivateAcl ($dir.GetAccessControl()) $flags
  # Protect the published file from subsequent changes to its parent's ACL.
  $path = [IO.Path]::Combine($path, 'archive.tmp')
}
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
try {
  $file = [IO.FileStream]::new($path, 'CreateNew',
    [Security.AccessControl.FileSystemRights]::FullControl, 'None', 4096, 'None', $acl)
} catch {
  # Only a competing creator may send us back to the existing-file read.
  if (!$exporting -and ($_.Exception.GetBaseException().HResult -band 65535) -in 80,183) { exit 0 }
  throw
}
try {
  Assert-PrivateAcl ($file.GetAccessControl()) 'None'
  if ($exporting) { return }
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

/** Create a signing key or prepare a private export directory and empty archive. */
export function createWindowsPrivate(path: string, kind: 'secret' | 'export'): void {
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', privateAcl], {
    env: { ...process.env, IM_PRIVATE_PATH: path, IM_PRIVATE_KIND: kind },
    stdio: 'ignore', windowsHide: true,
  });
  if (result.status === 112) throw Object.assign(Error('Windows disk full'), { code: 'ENOSPC' });
  if (result.status !== 0) throw Error('Windows private file creation failed');
}
