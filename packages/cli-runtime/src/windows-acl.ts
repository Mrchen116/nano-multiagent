import { execFile as execFileCb, execFileSync as execFileSyncDefault } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFileCb);
const ACL_COMMAND_TIMEOUT_MS = 10_000;
const SID_RE = /\b(S-1-\d+(?:-\d+)+)\b/;

export interface WindowsAclHooks {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execFile?: (
    file: string,
    args: readonly string[],
    options: { encoding: 'utf8'; windowsHide: true; timeout: number },
  ) => Promise<{ stdout: string; stderr: string }>;
  execFileSync?: (
    file: string,
    args: readonly string[],
    options: { encoding: 'utf8'; windowsHide: true; timeout: number },
  ) => string;
}

let cachedUserSid: string | undefined;
let inflightUserSid: Promise<string> | undefined;

function system32Executable(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
  return join(systemRoot, 'System32', name);
}

function parseUserSid(output: string): string {
  const match = SID_RE.exec(output);
  if (!match?.[1]) {
    throw new Error('Unable to resolve current Windows user SID for private ACL hardening');
  }
  return match[1];
}

function resolveCurrentWindowsUserSidSync(hooks?: WindowsAclHooks): string {
  const useCache = !hooks?.execFileSync && !hooks?.env;
  if (useCache && cachedUserSid) return cachedUserSid;
  const run = hooks?.execFileSync
    ?? ((file: string, args: readonly string[], options: { encoding: 'utf8'; windowsHide: true; timeout: number }) =>
      execFileSyncDefault(file, [...args], options));
  const stdout = run(system32Executable('whoami.exe', hooks?.env), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: ACL_COMMAND_TIMEOUT_MS,
  });
  const sid = parseUserSid(stdout);
  if (useCache) cachedUserSid = sid;
  return sid;
}

async function resolveCurrentWindowsUserSid(hooks?: WindowsAclHooks): Promise<string> {
  const useCache = !hooks?.execFile && !hooks?.env;
  if (useCache && cachedUserSid) return cachedUserSid;
  if (useCache && inflightUserSid) return inflightUserSid;
  const run = hooks?.execFile
    ?? ((file: string, args: readonly string[], options: { encoding: 'utf8'; windowsHide: true; timeout: number }) =>
      execFileAsync(file, [...args], options));
  const task = run(system32Executable('whoami.exe', hooks?.env), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: ACL_COMMAND_TIMEOUT_MS,
  }).then(({ stdout }) => {
    const sid = parseUserSid(stdout);
    if (useCache) cachedUserSid = sid;
    return sid;
  });
  if (!useCache) return task;
  inflightUserSid = task;
  try {
    return await task;
  } finally {
    if (inflightUserSid === task) inflightUserSid = undefined;
  }
}

/**
 * Strip inherited Windows NTFS ACEs from a private directory and grant FullControl only to the current user.
 *
 * Refuses symbolic links/reparse points and non-directories. No-op on non-Windows platforms.
 *
 * Args:
 *   dirPath: Existing private directory path to harden before creating secret files inside it.
 *   hooks: Optional platform/process overrides for deterministic cross-platform unit tests.
 */
export async function protectWindowsPrivateDirectory(
  dirPath: string,
  hooks?: WindowsAclHooks,
): Promise<void> {
  if ((hooks?.platform ?? process.platform) !== 'win32') return;
  const resolved = resolve(dirPath);
  const stat = await lstat(resolved);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to modify ACL on linked private directory: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Expected private directory for ACL hardening: ${resolved}`);
  }
  const sid = await resolveCurrentWindowsUserSid(hooks);
  const run = hooks?.execFile
    ?? ((file: string, args: readonly string[], options: { encoding: 'utf8'; windowsHide: true; timeout: number }) =>
      execFileAsync(file, [...args], options));
  await run(
    system32Executable('icacls.exe', hooks?.env),
    [resolved, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)(F)`],
    { encoding: 'utf8', windowsHide: true, timeout: ACL_COMMAND_TIMEOUT_MS },
  );
}

/**
 * Synchronously strip inherited Windows NTFS ACEs from a private directory and grant FullControl only to the current user.
 *
 * Refuses symbolic links/reparse points and non-directories. No-op on non-Windows platforms.
 *
 * Args:
 *   dirPath: Existing private directory path to harden before creating secret files inside it.
 *   hooks: Optional platform/process overrides for deterministic cross-platform unit tests.
 */
export function protectWindowsPrivateDirectorySync(
  dirPath: string,
  hooks?: WindowsAclHooks,
): void {
  if ((hooks?.platform ?? process.platform) !== 'win32') return;
  const resolved = resolve(dirPath);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to modify ACL on linked private directory: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Expected private directory for ACL hardening: ${resolved}`);
  }
  const sid = resolveCurrentWindowsUserSidSync(hooks);
  const run = hooks?.execFileSync
    ?? ((file: string, args: readonly string[], options: { encoding: 'utf8'; windowsHide: true; timeout: number }) =>
      execFileSyncDefault(file, [...args], options));
  run(
    system32Executable('icacls.exe', hooks?.env),
    [resolved, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)(F)`],
    { encoding: 'utf8', windowsHide: true, timeout: ACL_COMMAND_TIMEOUT_MS },
  );
}

/**
 * Strip inherited Windows NTFS ACEs from a private file and grant FullControl only to the current user.
 *
 * Call this on a freshly created empty temp file before writing secret bytes so plaintext never lands
 * on disk with inherited permissions. Refuses symbolic links/reparse points and non-regular files.
 * No-op on non-Windows platforms.
 *
 * Args:
 *   filePath: Existing private file path to harden.
 *   hooks: Optional platform/process overrides for deterministic cross-platform unit tests.
 */
export async function protectWindowsPrivateFile(
  filePath: string,
  hooks?: WindowsAclHooks,
): Promise<void> {
  if ((hooks?.platform ?? process.platform) !== 'win32') return;
  const resolved = resolve(filePath);
  const stat = await lstat(resolved);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to modify ACL on linked private file: ${resolved}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Expected private file for ACL hardening: ${resolved}`);
  }
  const sid = await resolveCurrentWindowsUserSid(hooks);
  const run = hooks?.execFile
    ?? ((file: string, args: readonly string[], options: { encoding: 'utf8'; windowsHide: true; timeout: number }) =>
      execFileAsync(file, [...args], options));
  await run(
    system32Executable('icacls.exe', hooks?.env),
    [resolved, '/inheritance:r', '/grant:r', `*${sid}:(F)`],
    { encoding: 'utf8', windowsHide: true, timeout: ACL_COMMAND_TIMEOUT_MS },
  );
}

/**
 * Synchronously strip inherited Windows NTFS ACEs from a private file and grant FullControl only to the current user.
 *
 * Call this on a freshly created empty temp file before writing secret bytes so plaintext never lands
 * on disk with inherited permissions. Refuses symbolic links/reparse points and non-regular files.
 * No-op on non-Windows platforms.
 *
 * Args:
 *   filePath: Existing private file path to harden.
 *   hooks: Optional platform/process overrides for deterministic cross-platform unit tests.
 */
export function protectWindowsPrivateFileSync(
  filePath: string,
  hooks?: WindowsAclHooks,
): void {
  if ((hooks?.platform ?? process.platform) !== 'win32') return;
  const resolved = resolve(filePath);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to modify ACL on linked private file: ${resolved}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Expected private file for ACL hardening: ${resolved}`);
  }
  const sid = resolveCurrentWindowsUserSidSync(hooks);
  const run = hooks?.execFileSync
    ?? ((file: string, args: readonly string[], options: { encoding: 'utf8'; windowsHide: true; timeout: number }) =>
      execFileSyncDefault(file, [...args], options));
  run(
    system32Executable('icacls.exe', hooks?.env),
    [resolved, '/inheritance:r', '/grant:r', `*${sid}:(F)`],
    { encoding: 'utf8', windowsHide: true, timeout: ACL_COMMAND_TIMEOUT_MS },
  );
}
