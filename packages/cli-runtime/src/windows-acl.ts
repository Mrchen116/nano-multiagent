import { execFile as execFileCb, execFileSync as execFileSyncDefault } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFileCb);
const ACL_COMMAND_TIMEOUT_MS = 10_000;
const SID_RE = /\b(S-1-\d+(?:-\d+)+)\b/;
const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);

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

type ExecFileFn = NonNullable<WindowsAclHooks['execFile']>;
type ExecFileSyncFn = NonNullable<WindowsAclHooks['execFileSync']>;

let cachedUserSid: string | undefined;
let inflightUserSid: Promise<string> | undefined;
let cachedSddlDir: string | undefined;
let exitHookRegistered = false;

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

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { encoding: 'utf8'; windowsHide: true; timeout: number },
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(file, [...args], options);
}

function defaultExecFileSync(
  file: string,
  args: readonly string[],
  options: { encoding: 'utf8'; windowsHide: true; timeout: number },
): string {
  return execFileSyncDefault(file, [...args], options);
}

function resolveCurrentWindowsUserSidSync(hooks?: WindowsAclHooks): string {
  const useCache = !hooks?.execFileSync && !hooks?.env;
  if (useCache && cachedUserSid) return cachedUserSid;
  const run: ExecFileSyncFn = hooks?.execFileSync ?? defaultExecFileSync;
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
  const run: ExecFileFn = hooks?.execFile ?? defaultExecFile;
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

function registerScratchExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once('exit', () => {
    if (cachedSddlDir) {
      try {
        rmSync(cachedSddlDir, { recursive: true, force: true });
      } catch {
        // Best-effort process-exit cleanup.
      }
      cachedSddlDir = undefined;
    }
  });
}

function ensurePrivateSddlScratchDirSync(sid: string, hooks?: WindowsAclHooks): { dir: string; ephemeral: boolean } {
  if (hooks?.execFileSync || hooks?.execFile || hooks?.env) {
    return { dir: mkdtempSync(join(tmpdir(), 'nano-winacl-sddl-')), ephemeral: true };
  }
  if (cachedSddlDir && existsSync(cachedSddlDir)) {
    return { dir: cachedSddlDir, ephemeral: false };
  }
  const dir = mkdtempSync(join(tmpdir(), 'nano-winacl-sddl-'));
  try {
    // Lock the empty scratch dir to the current user once per process so no sandbox user can tamper with SDDL files.
    const icacls = system32Executable('icacls.exe');
    const opts = { encoding: 'utf8' as const, windowsHide: true as const, timeout: ACL_COMMAND_TIMEOUT_MS };
    defaultExecFileSync(icacls, [dir, '/reset'], opts);
    defaultExecFileSync(icacls, [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)(F)`], opts);
    cachedSddlDir = dir;
    registerScratchExitCleanup();
    return { dir, ephemeral: false };
  } catch (error) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* Best-effort cleanup. */ }
    throw error;
  }
}

function validateRestoreTarget(resolved: string): { parent: string; leaf: string } {
  if (/[\r\n\0]/.test(resolved)) {
    throw new Error(`Invalid control character in private path: ${resolved}`);
  }
  const parent = dirname(resolved);
  const leaf = basename(resolved);
  if (!leaf || parent === resolved) {
    throw new Error(`Refusing to modify ACL on filesystem root: ${resolved}`);
  }
  return { parent, leaf };
}

function encodeIcaclsRestoreSddl(leaf: string, sid: string, isDirectory: boolean): Buffer {
  // D:P sets SE_DACL_PROTECTED (stripping all inherited ACEs) and replaces the entire DACL
  // atomically in one SetNamedSecurityInfo call so explicit non-owner ACEs are also removed.
  const sddl = isDirectory ? `D:P(A;OICI;FA;;;${sid})` : `D:P(A;;FA;;;${sid})`;
  return Buffer.concat([UTF16LE_BOM, Buffer.from(`${leaf}\r\n${sddl}\r\n`, 'utf16le')]);
}

async function applyOwnerOnlyDacl(
  resolved: string,
  isDirectory: boolean,
  hooks?: WindowsAclHooks,
): Promise<void> {
  const { parent, leaf } = validateRestoreTarget(resolved);
  const sid = await resolveCurrentWindowsUserSid(hooks);
  const scratch = ensurePrivateSddlScratchDirSync(sid, hooks);
  const sddlFile = join(scratch.dir, `${randomUUID()}.sddl`);
  const run: ExecFileFn = hooks?.execFile ?? defaultExecFile;
  try {
    await writeFile(sddlFile, encodeIcaclsRestoreSddl(leaf, sid, isDirectory));
    await run(
      system32Executable('icacls.exe', hooks?.env),
      [parent, '/restore', sddlFile],
      { encoding: 'utf8', windowsHide: true, timeout: ACL_COMMAND_TIMEOUT_MS },
    );
  } finally {
    if (scratch.ephemeral) {
      await rm(scratch.dir, { recursive: true, force: true }).catch(() => {});
    } else {
      await rm(sddlFile, { force: true }).catch(() => {});
    }
  }
}

function applyOwnerOnlyDaclSync(
  resolved: string,
  isDirectory: boolean,
  hooks?: WindowsAclHooks,
): void {
  const { parent, leaf } = validateRestoreTarget(resolved);
  const sid = resolveCurrentWindowsUserSidSync(hooks);
  const scratch = ensurePrivateSddlScratchDirSync(sid, hooks);
  const sddlFile = join(scratch.dir, `${randomUUID()}.sddl`);
  const run: ExecFileSyncFn = hooks?.execFileSync ?? defaultExecFileSync;
  try {
    writeFileSync(sddlFile, encodeIcaclsRestoreSddl(leaf, sid, isDirectory));
    run(
      system32Executable('icacls.exe', hooks?.env),
      [parent, '/restore', sddlFile],
      { encoding: 'utf8', windowsHide: true, timeout: ACL_COMMAND_TIMEOUT_MS },
    );
  } finally {
    if (scratch.ephemeral) {
      try { rmSync(scratch.dir, { recursive: true, force: true }); } catch { /* Best-effort cleanup. */ }
    } else {
      try { rmSync(sddlFile, { force: true }); } catch { /* Best-effort cleanup. */ }
    }
  }
}

/**
 * Atomically replace a Windows private directory's NTFS DACL with protected current-user-only FullControl.
 *
 * Strips both inherited ACEs and any pre-existing explicit non-owner ACEs without opening a temporary
 * inheritance window. Refuses symbolic links/reparse points, filesystem roots, and non-directories.
 * No-op on non-Windows platforms.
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
  await applyOwnerOnlyDacl(resolved, true, hooks);
}

/**
 * Synchronously and atomically replace a Windows private directory's NTFS DACL with protected current-user-only FullControl.
 *
 * Strips both inherited ACEs and any pre-existing explicit non-owner ACEs without opening a temporary
 * inheritance window. Refuses symbolic links/reparse points, filesystem roots, and non-directories.
 * No-op on non-Windows platforms.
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
  applyOwnerOnlyDaclSync(resolved, true, hooks);
}

/**
 * Atomically replace a Windows private file's NTFS DACL with protected current-user-only FullControl.
 *
 * Call this on a freshly created empty temp file before writing secret bytes so plaintext never lands
 * on disk with inherited or Default-DACL permissions. Strips both inherited and explicit non-owner ACEs.
 * Refuses symbolic links/reparse points and non-regular files. No-op on non-Windows platforms.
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
  await applyOwnerOnlyDacl(resolved, false, hooks);
}

/**
 * Synchronously and atomically replace a Windows private file's NTFS DACL with protected current-user-only FullControl.
 *
 * Call this on a freshly created empty temp file before writing secret bytes so plaintext never lands
 * on disk with inherited or Default-DACL permissions. Strips both inherited and explicit non-owner ACEs.
 * Refuses symbolic links/reparse points and non-regular files. No-op on non-Windows platforms.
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
  applyOwnerOnlyDaclSync(resolved, false, hooks);
}
