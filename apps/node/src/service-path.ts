/** Shared service PATH construction for launchd, Windows Task Scheduler, Gateway startup, and CLI worker probing. */

import { cliEnvironmentKey, mergeCliEnvironment } from '@nano/cli-runtime';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

export const DEFAULT_POSIX_SYSTEM_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
] as const;

export const DEFAULT_POSIX_USER_CLI_REL_DIRS = [
  '.local/bin',
  '.npm-global/bin',
  '.cargo/bin',
] as const;

export interface BuildServicePathOptions {
  /** User-configured PATH from gateway.environment (highest precedence). */
  configuredPath?: string;
  /** Ambient process PATH to preserve after configuredPath. */
  basePath?: string;
  /** User home directory used to resolve standard user-level CLI directories. */
  homeDir?: string;
  /** Optional environment map used to resolve Windows SystemRoot / APPDATA / LOCALAPPDATA. */
  env?: NodeJS.ProcessEnv;
  /** Target platform override for cross-platform tests. */
  platform?: NodeJS.Platform;
  /** Directory existence predicate override for deterministic unit tests. */
  exists?: (dir: string) => boolean;
}

function readEnvValue(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  const value = env[cliEnvironmentKey(env, name, platform)]?.trim();
  return value ? value : undefined;
}

function normalizePathKey(segment: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return segment;
  const unquoted = segment.replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '');
  return (unquoted || segment).replace(/\//g, '\\').toLowerCase();
}

function safeExists(checkExists: (dir: string) => boolean, dir: string): boolean {
  try {
    return checkExists(dir);
  } catch {
    return false;
  }
}

/** Build a deduplicated service PATH combining configured PATH, ambient PATH, system dirs, and existing user CLI dirs.
 *
 * Args:
 *   options: Optional overrides for configured PATH, base PATH, home directory, environment, platform, and existence check.
 *
 * Returns:
 *   Platform-delimited (`:` on POSIX, `;` on Windows) deduplicated PATH string.
 */
export function buildServicePath(options: BuildServicePathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const checkExists = options.exists ?? existsSync;

  if (platform === 'win32') {
    const sep = ';';
    const env = options.env ?? process.env;
    const systemRoot = readEnvValue(env, 'SystemRoot', 'win32') ?? 'C:\\Windows';
    const home =
      options.homeDir ??
      readEnvValue(env, 'USERPROFILE', 'win32') ??
      (process.platform === 'win32' ? homedir() : undefined);
    const appData =
      readEnvValue(env, 'APPDATA', 'win32') ??
      (home ? win32.join(home, 'AppData', 'Roaming') : undefined);
    const localAppData =
      readEnvValue(env, 'LOCALAPPDATA', 'win32') ??
      (home ? win32.join(home, 'AppData', 'Local') : undefined);

    const systemDirs = [
      win32.join(systemRoot, 'System32'),
      systemRoot,
      win32.join(systemRoot, 'System32', 'Wbem'),
      win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
    ];
    const candidateUserCliDirs = [
      appData ? win32.join(appData, 'npm') : undefined,
      localAppData ? win32.join(localAppData, 'pnpm') : undefined,
      home ? win32.join(home, '.local', 'bin') : undefined,
      localAppData ? win32.join(localAppData, 'Programs', 'Antigravity', 'bin') : undefined,
      home ? win32.join(home, '.cargo', 'bin') : undefined,
    ].filter((dir): dir is string => Boolean(dir) && safeExists(checkExists, dir!));

    const fallbackBase =
      options.basePath !== undefined
        ? options.basePath
        : options.configuredPath === undefined
          ? (readEnvValue(env, 'PATH', 'win32') ?? '')
          : '';

    const rawSegments = [
      ...(options.configuredPath ? options.configuredPath.split(sep) : []),
      ...(fallbackBase ? fallbackBase.split(sep) : []),
      ...systemDirs,
      ...candidateUserCliDirs,
    ];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const segment of rawSegments) {
      const trimmed = segment.trim().replace(/^"(.*)"$/, '$1').trim();
      if (!trimmed) continue;
      const key = normalizePathKey(trimmed, 'win32');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }
    return out.join(sep);
  }

  const sep = ':';
  const home = options.homeDir ?? homedir();
  const userCliDirs = home
    ? DEFAULT_POSIX_USER_CLI_REL_DIRS
      .map(rel => posix.join(home, rel))
      .filter(dir => safeExists(checkExists, dir))
    : [];
  const rawSegments = [
    ...(options.configuredPath ? options.configuredPath.split(sep) : []),
    ...(options.basePath ? options.basePath.split(sep) : []),
    ...DEFAULT_POSIX_SYSTEM_DIRS,
    ...userCliDirs,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of rawSegments) {
    const trimmed = segment.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.join(sep);
}

/** Extract configured PATH from gateway.environment respecting Windows case-insensitivity. */
export function configuredWorkerPath(
  environment?: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!environment) return undefined;
  if (platform === 'win32') {
    return Object.entries(environment).findLast(([key]) => key.toUpperCase() === 'PATH')?.[1];
  }
  return environment.PATH;
}

/** Build a subprocess environment for CLI model probing without letting custom PATH strip system or user CLI dirs.
 *
 * Args:
 *   environment: Optional gateway.environment overrides from node config.
 *   baseEnv: Base environment (defaults to process.env).
 *   options: Optional overrides forwarded to buildServicePath.
 *
 * Returns:
 *   Merged environment object with unified PATH across POSIX and Windows.
 */
export function buildWorkerProbeEnv(
  environment?: Record<string, string>,
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: Omit<BuildServicePathOptions, 'configuredPath' | 'basePath'> = {},
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const { NANO_OWNER_CONFIG_ROOT: _ownerRoot, ...userEnvironment } = environment ?? {};
  const merged = mergeCliEnvironment(baseEnv, userEnvironment, platform);
  const pathKey = cliEnvironmentKey(merged, 'PATH', platform);
  merged[pathKey] = buildServicePath({
    ...options,
    env: options.env ?? baseEnv,
    platform,
    configuredPath: configuredWorkerPath(environment, platform),
    basePath: baseEnv[cliEnvironmentKey(baseEnv, 'PATH', platform)],
  });
  return merged;
}

/** Split a resolved PATH string into deduplicated non-empty directory segments. */
export function splitServicePath(pathValue: string, platform: NodeJS.Platform = process.platform): string[] {
  const sep = platform === 'win32' ? ';' : ':';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of pathValue.split(sep)) {
    const trimmed =
      platform === 'win32'
        ? segment.trim().replace(/^"(.*)"$/, '$1').trim()
        : segment.trim();
    if (!trimmed) continue;
    const key = normalizePathKey(trimmed, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}
