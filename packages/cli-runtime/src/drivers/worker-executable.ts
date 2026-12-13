import { access, constants, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve, win32 } from 'node:path';

const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat'] as const;

async function isFile(candidate: string): Promise<boolean> {
  return stat(candidate).then(entry => entry.isFile(), () => false);
}

async function isExecutablePosix(candidate: string): Promise<boolean> {
  if (!(await isFile(candidate))) return false;
  return access(candidate, constants.X_OK).then(() => true, () => false);
}

function hasPathSeparator(binary: string): boolean {
  return isAbsolute(binary) || binary.includes('/') || binary.includes('\\');
}

function hasWindowsExtension(binary: string): boolean {
  return /\.(exe|cmd|bat)$/i.test(binary);
}

/** Find a Windows Worker entry point (explicit path or PATH search) in deterministic order.
 *
 * Args:
 *   binary: Executable name or explicit absolute/relative path.
 *   searchPath: Windows PATH environment string.
 * Returns:
 *   Resolved file path, or null if not found.
 */
export async function findWindowsWorker(binary: string, searchPath: string): Promise<string | null> {
  const trimmed = binary.trim().replace(/^"(.*)"$/, '$1');
  if (!trimmed) return null;
  if (hasPathSeparator(trimmed)) {
    const resolved = resolve(trimmed);
    if (await isFile(resolved)) return resolved;
    if (!hasWindowsExtension(resolved)) {
      for (const extension of WINDOWS_EXTENSIONS) {
        const candidate = resolved + extension;
        if (await isFile(candidate)) return candidate;
      }
    }
    return null;
  }
  const suffixes = hasWindowsExtension(trimmed) ? [''] : [...WINDOWS_EXTENSIONS];
  for (const segment of searchPath.split(delimiter)) {
    const directory = segment.trim().replace(/^"(.*)"$/, '$1');
    if (!directory) continue;
    for (const extension of suffixes) {
      const candidate = resolve(directory, trimmed + extension);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** Resolve any worker executable (built-in or custom ACP) across POSIX and Windows without shell expansion.
 *
 * Args:
 *   command: Executable name or explicit path.
 *   searchPath: PATH environment string.
 *   platform: Optional target platform override.
 * Returns:
 *   Resolved executable file path, or null when not found / not executable.
 */
export async function resolveWorkerExecutable(
  command: string,
  searchPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  const trimmed = command.trim();
  if (!trimmed) return null;
  if (platform === 'win32') {
    return findWindowsWorker(trimmed, searchPath);
  }
  if (hasPathSeparator(trimmed)) {
    const resolved = resolve(trimmed);
    return (await isExecutablePosix(resolved)) ? resolved : null;
  }
  for (const segment of searchPath.split(':')) {
    const directory = segment.trim();
    if (!directory) continue;
    const candidate = resolve(directory, trimmed);
    if (await isExecutablePosix(candidate)) return candidate;
  }
  return null;
}

export const isWindowsBatch = (file: string, platform: NodeJS.Platform = process.platform) =>
  platform === 'win32' && /\.(cmd|bat)$/i.test(file);

/** Build a non-shell (`shell: false`) spawn command for Windows `.cmd`/`.bat` wrappers.
 *
 * Values are expanded once inside double quotes via a dedicated env variable; characters
 * that can break batch quoting (`"`, CR, LF, NUL) are rejected up front.
 *
 * Args:
 *   executable: Target `.cmd`/`.bat` file path.
 *   args: Literal arguments to pass verbatim.
 *   env: Process environment map to mutate/copy.
 *   systemRoot: Optional SystemRoot override for tests.
 * Returns:
 *   Safe spawn tuple (`command`, `args`, `env`, `windowsVerbatimArguments`).
 */
export function buildSafeWindowsBatchSpawn(
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  systemRoot = process.env.SystemRoot ?? 'C:\\Windows',
): {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  windowsVerbatimArguments: boolean;
} {
  const nextEnv: NodeJS.ProcessEnv = { ...env };
  let key = 'NANO_CLI_COMMAND';
  const names = new Set(Object.keys(env).map(name => name.toUpperCase()));
  while (names.has(key)) key += '_';
  nextEnv[key] = [executable, ...args]
    .map(value => {
      if (/["\r\n\0]/.test(value)) {
        throw new Error('Invalid Windows batch worker argument');
      }
      return `"${value}"`;
    })
    .join(' ');
  return {
    command: win32.join(systemRoot, 'System32', 'cmd.exe'),
    // cmd expands the whole line before executing it. Drop the bridge variable before the shim runs.
    args: ['/d', '/v:off', '/s', '/c', `"set "${key}="&%${key}%"`],
    env: nextEnv,
    windowsVerbatimArguments: true,
  };
}
