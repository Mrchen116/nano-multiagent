/** Shared POSIX service PATH construction for launchd, Gateway startup, and CLI worker probing. */

import { mergeCliEnvironment } from '@nano/cli-runtime';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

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
  /** Target platform override for cross-platform tests. */
  platform?: NodeJS.Platform;
  /** Directory existence predicate override for deterministic unit tests. */
  exists?: (dir: string) => boolean;
}

/** Build a deduplicated POSIX PATH combining configured PATH, ambient PATH, system dirs, and existing user CLI dirs.
 *
 * Args:
 *   options: Optional overrides for configured PATH, base PATH, home directory, platform, and existence check.
 *
 * Returns:
 *   Colon-separated POSIX PATH string (or raw configured/base PATH on Windows).
 */
export function buildServicePath(options: BuildServicePathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') {
    return options.configuredPath ?? options.basePath ?? process.env.PATH ?? '';
  }
  const sep = ':';
  const home = options.homeDir ?? homedir();
  const checkExists = options.exists ?? existsSync;
  const userCliDirs = home
    ? DEFAULT_POSIX_USER_CLI_REL_DIRS
      .map(rel => join(home, rel))
      .filter(dir => {
        try {
          return checkExists(dir);
        } catch {
          return false;
        }
      })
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
 *   Merged environment object with unified PATH on POSIX.
 */
export function buildWorkerProbeEnv(
  environment?: Record<string, string>,
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: Omit<BuildServicePathOptions, 'configuredPath' | 'basePath'> = {},
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const { NANO_OWNER_CONFIG_ROOT: _ownerRoot, ...userEnvironment } = environment ?? {};
  const merged = mergeCliEnvironment(baseEnv, userEnvironment, platform);
  if (platform !== 'win32') {
    merged.PATH = buildServicePath({
      ...options,
      platform,
      configuredPath: configuredWorkerPath(environment, platform),
      basePath: baseEnv.PATH,
    });
  }
  return merged;
}

/** Split a resolved PATH string into deduplicated non-empty directory segments. */
export function splitServicePath(pathValue: string, platform: NodeJS.Platform = process.platform): string[] {
  const sep = platform === 'win32' ? delimiter : ':';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of pathValue.split(sep)) {
    const trimmed = segment.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}
