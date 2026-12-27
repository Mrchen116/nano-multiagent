import { execFile } from 'node:child_process';
import { mkdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

// SQLite creates fresh WAL and SHM files itself. Secure their parent before opening
// the database, and replace any explicit grants on files left by earlier versions.
const secureWindowsState = `
  $ErrorActionPreference = 'Stop'
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $root = [IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($env:WECHAT_STATE_DB))
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($user)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $user, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
  if (!$root.Exists) { $root.Create($acl) }
  $items = @($root)
  foreach ($suffix in '', '-wal', '-shm', '-journal') {
    $file = [IO.FileInfo]::new($env:WECHAT_STATE_DB + $suffix)
    if ($file.Exists) { $items += $file }
  }
  foreach ($item in $items) {
    $item.Refresh()
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked WeChat state' }
    if ($item -is [IO.FileInfo]) {
      $acl = [Security.AccessControl.FileSecurity]::new()
      $acl.SetOwner($user)
      $acl.SetAccessRuleProtection($true, $false)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', 'Allow'))
    }
    $item.SetAccessControl($acl)
    $actual = $item.GetAccessControl()
    $sid = [Security.Principal.SecurityIdentifier]
    $rules = $actual.GetAccessRules($true, $true, $sid)
    if ($actual.GetOwner($sid) -ne $user -or $rules.Count -ne 1 -or
        $rules[0].IdentityReference -ne $user -or $rules[0].AccessControlType -ne 'Allow' -or
        $rules[0].FileSystemRights -ne 'FullControl') { throw 'Unprotected WeChat state' }
  }
`;

/** Protect the dedicated WeChat state directory and database before SQLite can write.
 *
 * Args:
 *   path: Per-channel SQLite file under the node's wechat-state directory.
 */
export async function prepareWeChatState(path: string): Promise<void> {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
    const shell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', secureWindowsState], {
      env: { ...process.env, WECHAT_STATE_DB: path }, windowsHide: true, timeout: 10_000,
    });
    return;
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const root = await open(dirname(path), constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await root.chmod(0o700);
  } finally {
    await root.close();
  }
  // SQLite reuses sidecars left by an interrupted writer without changing their modes.
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const flags = constants.O_RDWR | constants.O_NOFOLLOW | (suffix ? 0 : constants.O_CREAT);
    let file;
    try {
      file = await open(path + suffix, flags, 0o600);
    } catch (error) {
      if (suffix && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    try {
      await file.chmod(0o600);
    } finally {
      await file.close();
    }
  }
}
