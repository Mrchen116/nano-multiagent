import { spawnSync } from 'node:child_process';
import { rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export type WindowsPrivateKind = 'secret' | 'export' | 'archive';

// Windows PowerShell 5.1 exposes the .NET Framework CreateNew overload with a
// security descriptor. Restricting the file after creation would leave inherited handles open.
// Exit codes:
//   0   -> success (or competing creator on 'secret')
//   5   -> real access denied on local NTFS/ReFS (EACCES, never silently downgraded)
//   50  -> volume/filesystem does not support NTFS private ACL (EACLUNSUPPORTED)
//   112 -> disk full (ENOSPC)
//   183 -> target already exists on 'archive'/'export' (EEXIST, never deletes existing file)
//   1   -> unexpected failure
const privateAcl = `
$ErrorActionPreference = 'Stop'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$kind = $env:IM_PRIVATE_KIND
$rawPath = $env:IM_PRIVATE_PATH
$exporting = $kind -eq 'export'
$archiving = $kind -eq 'archive'
$createdDir = $false
$createdFile = $false
$succeeded = $false
$dirPath = $null
$filePath = $rawPath
$file = $null

function Assert-PrivateAcl($actual, $inheritance) {
  $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
  if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or
      $rules[0].IdentityReference -ne $user -or $rules[0].AccessControlType -ne 'Allow' -or
      $rules[0].InheritanceFlags -ne $inheritance) {
    throw 'Expected private IM ACL'
  }
}

function Test-NonNtfsOrNetworkPath([string]$targetPath) {
  try {
    $normalized = $targetPath
    if ($normalized.StartsWith('\\\\?\\UNC\\', [StringComparison]::OrdinalIgnoreCase)) {
      return $true
    }
    if ($normalized.StartsWith('\\\\?\\') -and $normalized.Length -ge 6 -and $normalized[5] -eq ':') {
      $normalized = $normalized.Substring(4)
    }
    if ($normalized.StartsWith('\\\\') -or $normalized.StartsWith('//')) {
      return $true
    }
    $root = [IO.Path]::GetPathRoot($normalized)
    if ([string]::IsNullOrWhiteSpace($root)) { return $false }
    if ($root.StartsWith('\\\\')) { return $true }
    $drive = [IO.DriveInfo]::new($root)
    if ($drive.DriveType -eq [IO.DriveType]::Network) { return $true }
    $fmt = $drive.DriveFormat
    if (![string]::IsNullOrWhiteSpace($fmt) -and ($fmt -notin @('NTFS', 'ReFS'))) {
      return $true
    }
  } catch {
    return $false
  }
  return $false
}

function Resolve-ExitCode($errRecord) {
  $ex = $errRecord.Exception
  $base = $ex.GetBaseException()
  $hr = $base.HResult
  $isWin32 = (($hr -band -65536) -eq -2147024896)
  $win32 = $hr -band 65535
  if ($isWin32 -and ($win32 -in 39, 112)) { return 112 }
  if ($isWin32 -and ($win32 -in 80, 183)) { return 183 }
  if ($ex.Message -eq 'Expected private IM ACL' -or $base.Message -eq 'Expected private IM ACL') { return 50 }
  if ($base -is [PlatformNotSupportedException] -or $base -is [NotSupportedException]) { return 50 }
  if ($isWin32 -and ($win32 -in 1, 50, 1332, 1338)) { return 50 }
  if ($base -is [InvalidOperationException] -and (Test-NonNtfsOrNetworkPath $rawPath)) { return 50 }
  if ($base -is [UnauthorizedAccessException] -or ($isWin32 -and $win32 -eq 5)) {
    if (Test-NonNtfsOrNetworkPath $rawPath) { return 50 }
    return 5
  }
  return 1
}

try {
  if ($exporting) {
    $dirPath = $rawPath
    $flags = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
    $dirAcl = [Security.AccessControl.DirectorySecurity]::new()
    $dirAcl.SetAccessRuleProtection($true, $false)
    $dirAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', $flags, 'None', 'Allow'))
    $dir = [IO.Directory]::CreateDirectory($dirPath, $dirAcl)
    $createdDir = $true
    Assert-PrivateAcl ($dir.GetAccessControl()) $flags
    # Protect the published file from subsequent changes to its parent's ACL.
    $filePath = [IO.Path]::Combine($dirPath, 'archive.tmp')
  }
  $acl = [Security.AccessControl.FileSecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
  try {
    $file = [IO.FileStream]::new($filePath, 'CreateNew',
      [Security.AccessControl.FileSystemRights]::FullControl, 'None', 4096, 'None', $acl)
    $createdFile = $true
  } catch {
    $base = $_.Exception.GetBaseException()
    $hr = $base.HResult
    $isWin32 = (($hr -band -65536) -eq -2147024896)
    $win32 = $hr -band 65535
    # Only a competing creator on 'secret' may send us back to the existing-file read.
    if (!$exporting -and !$archiving -and $isWin32 -and ($win32 -in 80, 183)) {
      $succeeded = $true
      exit 0
    }
    throw
  }
  Assert-PrivateAcl ($file.GetAccessControl()) 'None'
  if ($exporting -or $archiving) {
    $succeeded = $true
    exit 0
  }
  $bytes = [byte[]]::new(32)
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $secret = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
  $data = [Text.Encoding]::ASCII.GetBytes($secret + [char]10)
  $file.Write($data, 0, $data.Length)
  $succeeded = $true
} catch {
  $code = Resolve-ExitCode $_
  exit $code
} finally {
  if ($null -ne $file) {
    try { $file.Dispose() } catch {}
    $file = $null
  }
  if (!$succeeded) {
    if ($createdFile -and ![string]::IsNullOrWhiteSpace($filePath)) {
      try { if ([IO.File]::Exists($filePath)) { [IO.File]::Delete($filePath) } } catch {}
    }
    if ($createdDir -and ![string]::IsNullOrWhiteSpace($dirPath)) {
      try { if ([IO.Directory]::Exists($dirPath)) { [IO.Directory]::Delete($dirPath, $true) } } catch {}
    }
  }
}
`;

const WINDOWS_TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Resolve the Windows system root directory with case-insensitive lookup and safe fallbacks. */
export function resolveWindowsSystemRoot(env: NodeJS.ProcessEnv = process.env): string {
  const find = (target: string) => {
    const key = Object.keys(env).find((k) => k.toUpperCase() === target);
    return key ? env[key]?.trim() : undefined;
  };
  return find('SYSTEMROOT') || find('WINDIR') || 'C:\\Windows';
}

/** Map a `createWindowsPrivate` PowerShell exit code to a structured Node-style error. */
export function mapWindowsPrivateExitCode(
  status: number | null,
  kind: WindowsPrivateKind,
): NodeJS.ErrnoException | null {
  if (status === 0) return null;
  if (status === 112) {
    return Object.assign(new Error('Windows disk full'), { code: 'ENOSPC' });
  }
  if (status === 183) {
    return Object.assign(new Error(`Windows private ${kind} path already exists`), { code: 'EEXIST' });
  }
  if (status === 50) {
    return Object.assign(new Error(`Target volume does not support Windows private ACL for ${kind}`), {
      code: 'EACLUNSUPPORTED',
    });
  }
  if (status === 5) {
    return Object.assign(new Error(`Access denied creating Windows private ${kind}`), { code: 'EACCES' });
  }
  return new Error(`Windows private ${kind} creation failed`);
}

/** Rename a file with bounded backoff on transient Windows antivirus/indexer locks. */
export async function renameWithRetry(
  source: string,
  destination: string,
  options: { platform?: NodeJS.Platform; renameFn?: typeof rename; maxRetries?: number; baseDelayMs?: number } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const renameFn = options.renameFn ?? rename;
  const maxRetries = options.maxRetries ?? 6;
  const baseDelayMs = options.baseDelayMs ?? 25;
  for (let attempt = 0; ; attempt++) {
    try {
      return await renameFn(source, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (platform !== 'win32' || attempt >= maxRetries || !WINDOWS_TRANSIENT_LOCK_CODES.has(code)) {
        throw error;
      }
      await delay(baseDelayMs * 2 ** attempt);
    }
  }
}

/** Unlink a file tolerating ENOENT and transient Windows file locks. */
export async function unlinkWithRetry(
  target: string,
  options: { platform?: NodeJS.Platform; unlinkFn?: typeof unlink; maxRetries?: number; baseDelayMs?: number } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const unlinkFn = options.unlinkFn ?? unlink;
  const maxRetries = options.maxRetries ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 25;
  for (let attempt = 0; ; attempt++) {
    try {
      return await unlinkFn(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') return;
      if (platform !== 'win32' || attempt >= maxRetries || !WINDOWS_TRANSIENT_LOCK_CODES.has(code)) {
        throw error;
      }
      await delay(baseDelayMs * 2 ** attempt);
    }
  }
}

/** Create a signing key, a private export staging directory, or a single private archive file. */
export function createWindowsPrivate(path: string, kind: WindowsPrivateKind): void {
  const powershell = join(resolveWindowsSystemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', privateAcl], {
    env: { ...process.env, IM_PRIVATE_PATH: path, IM_PRIVATE_KIND: kind },
    stdio: 'ignore',
    windowsHide: true,
  });
  const mapped = mapWindowsPrivateExitCode(result.status, kind);
  if (mapped) throw mapped;
}
